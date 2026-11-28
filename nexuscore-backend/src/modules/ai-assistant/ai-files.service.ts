import { Injectable, NotFoundException, UnauthorizedException, UnsupportedMediaTypeException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { validateUpload } from '../../common/security/file-safety';
import { AI_FILE_MIME_SUFFIX, baseFileMime, markAiFileMime } from '../../common/security/ai-file-marker';
import { AI_DOCUMENT_EXTENSIONS, AiDocumentKind, ExtractedDocument } from './document-text.extract';
import { DocumentTextService } from './document-text.service';

// AI Chat documents: stored in the existing UploadedFile table (no migration), tagged with the
// server-side marker from ai-file-marker.ts, and readable/deletable by their uploader only.
// Every query here filters on BOTH createdBy = the caller AND the marker, so:
//   - another user's AI file is indistinguishable from a missing one (404);
//   - an ordinary attachment (no marker) can never be read or deleted through these routes,
//     even by the user who uploaded it.
// Files never expire; the owner deletes them explicitly (DELETE /ai-assistant/files/:id).

export const UNSUPPORTED_AI_FILE_MESSAGE =
  'This file type is not supported by the AI assistant. Supported: PDF (with selectable text), Word (.docx), Excel (.xlsx), CSV and TXT. ' +
  'Scanned images, old Office formats (.doc, .xls, .ppt) and PowerPoint are not supported yet.';

const KIND_BY_EXT: Record<string, AiDocumentKind> = Object.fromEntries(AI_DOCUMENT_EXTENSIONS.map((k) => [k, k]));

export const aiKindOf = (fileName: string): AiDocumentKind | null => {
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  return KIND_BY_EXT[ext] ?? null;
};

export interface AiFileInfo {
  id: string;
  fileName: string;
  mimeType: string;
  kind: AiDocumentKind | null;
  createdAt: Date;
  sizeBytes?: number;
  pageCount?: number;
  sheetCount?: number;
  chars?: number;
  sourceTruncated?: boolean;
  warnings?: string[];
}

const CACHE_MAX_DOCS = 16;
const CACHE_MAX_CHARS = 8_000_000;

@Injectable()
export class AiFilesService {
  // Extracted text of recently used documents (in memory only, never persisted), so a summary
  // followed by an extraction does not re-parse the file — or even re-read its bytes from the
  // database. Keyed by file id; entries are only reachable after the owner check below. Stored
  // files are never modified in place (only uploaded or deleted), and delete evicts the entry.
  private readonly cache = new Map<string, { doc: ExtractedDocument; sizeBytes: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly text: DocumentTextService,
  ) {}

  private ownedWhere(userId: string, id?: string) {
    if (!userId) throw new UnauthorizedException('Authentication required');
    return { ...(id ? { id } : {}), createdBy: userId, mimeType: { endsWith: AI_FILE_MIME_SUFFIX } };
  }

  async upload(file: { originalname: string; buffer: Buffer }, userId: string, signal?: AbortSignal): Promise<AiFileInfo> {
    if (!userId) throw new UnauthorizedException('Authentication required');
    // Size, extension allow-list and content-vs-extension check (shared with every upload route).
    const { mimeType } = validateUpload(file.originalname, file.buffer);
    const kind = aiKindOf(file.originalname);
    if (!kind) throw new UnsupportedMediaTypeException(UNSUPPORTED_AI_FILE_MESSAGE);
    // Read the text BEFORE storing: unreadable/scanned/encrypted files are rejected and never kept.
    const doc = await this.text.extract(kind, file.buffer, signal);
    const saved = await this.prisma.uploadedFile.create({
      data: { fileName: file.originalname, mimeType: markAiFileMime(mimeType), data: file.buffer, createdBy: userId },
      select: { id: true, fileName: true, mimeType: true, createdAt: true },
    });
    this.remember(saved.id, doc, file.buffer.length);
    return { ...this.info(saved), sizeBytes: file.buffer.length, ...this.docInfo(doc) };
  }

  async list(userId: string): Promise<AiFileInfo[]> {
    const rows = await this.prisma.uploadedFile.findMany({
      where: this.ownedWhere(userId),
      select: { id: true, fileName: true, mimeType: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((r) => this.info(r));
  }

  async get(userId: string, id: string): Promise<AiFileInfo> {
    const row = await this.prisma.uploadedFile.findFirst({
      where: this.ownedWhere(userId, id),
      select: { id: true, fileName: true, mimeType: true, createdAt: true },
    });
    if (!row) throw new NotFoundException('File not found');
    const cached = this.cache.get(id);
    return { ...this.info(row), ...(cached ? this.docInfo(cached.doc) : {}) };
  }

  /**
   * Owner-checked file plus its extracted text. The owner check runs on every call; the file's bytes
   * are read (owner-checked again) and parsed only when its text is not cached.
   */
  async loadDocument(userId: string, id: string, signal?: AbortSignal): Promise<{ file: AiFileInfo; doc: ExtractedDocument }> {
    const row = await this.prisma.uploadedFile.findFirst({
      where: this.ownedWhere(userId, id),
      select: { id: true, fileName: true, mimeType: true, createdAt: true },
    });
    if (!row) throw new NotFoundException('File not found');
    const file = this.info(row);
    let entry = this.cache.get(id);
    if (entry) {
      this.cache.delete(id); // refresh LRU position
      this.cache.set(id, entry);
    } else {
      if (!file.kind) throw new UnsupportedMediaTypeException(UNSUPPORTED_AI_FILE_MESSAGE);
      const bytes = await this.prisma.uploadedFile.findFirst({ where: this.ownedWhere(userId, id), select: { data: true } });
      if (!bytes) throw new NotFoundException('File not found'); // deleted in between
      const data = Buffer.from(bytes.data as Uint8Array);
      entry = { doc: await this.text.extract(file.kind, data, signal), sizeBytes: data.length };
      this.remember(id, entry.doc, entry.sizeBytes);
    }
    return { file: { ...file, sizeBytes: entry.sizeBytes, ...this.docInfo(entry.doc) }, doc: entry.doc };
  }

  async remove(userId: string, id: string): Promise<{ id: string; deleted: true }> {
    const { count } = await this.prisma.uploadedFile.deleteMany({ where: this.ownedWhere(userId, id) });
    if (!count) throw new NotFoundException('File not found');
    this.cache.delete(id);
    return { id, deleted: true };
  }

  private info(row: { id: string; fileName: string; mimeType: string; createdAt: Date }): AiFileInfo {
    return { id: row.id, fileName: row.fileName, mimeType: baseFileMime(row.mimeType), kind: aiKindOf(row.fileName), createdAt: row.createdAt };
  }

  private docInfo(doc: ExtractedDocument) {
    return {
      pageCount: doc.pageCount,
      sheetCount: doc.sheetCount,
      chars: doc.text.length,
      sourceTruncated: doc.sourceTruncated,
      warnings: doc.warnings,
    };
  }

  private remember(id: string, doc: ExtractedDocument, sizeBytes: number) {
    this.cache.delete(id);
    this.cache.set(id, { doc, sizeBytes });
    let total = 0;
    for (const e of this.cache.values()) total += e.doc.text.length;
    for (const [key, e] of this.cache) {
      if (this.cache.size <= CACHE_MAX_DOCS && total <= CACHE_MAX_CHARS) break;
      if (key === id) continue;
      this.cache.delete(key);
      total -= e.doc.text.length;
    }
  }
}
