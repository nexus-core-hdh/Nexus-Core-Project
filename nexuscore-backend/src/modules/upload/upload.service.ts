import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { validateUpload } from '../../common/security/file-safety';
import { isAiFileMime } from '../../common/security/ai-file-marker';

// Coarse category only — used to build a display-ish "type" in the upload response (the
// PLM attachment record itself stores the browser's own File.type, not this), and to keep
// the response shape parity with what uploadApi.uploadSingle()'s callers already destructure.
const categoryFor = (mimeType: string) => (mimeType.startsWith('image/') ? 'image' : 'document');

@Injectable()
export class UploadService {
  constructor(private readonly prisma: PrismaService) {}

  async save(file: { originalname: string; mimetype: string; buffer: Buffer }, userId?: string) {
    // The stored type comes from the validated extension + content, never from the client.
    const { mimeType } = validateUpload(file.originalname, file.buffer);
    const saved = await this.prisma.uploadedFile.create({
      data: {
        fileName: file.originalname,
        mimeType,
        data: file.buffer,
        createdBy: userId ?? undefined,
      },
      select: { id: true, fileName: true, mimeType: true },
    });
    // relativePath/url — the exact fields general-tab.tsx/attachments-tab.tsx/
    // picture-gallery-tab.tsx already read off this response (see their own uploadFile()),
    // resolved back to the raw bytes via GET /upload/:id (content() below).
    return {
      relativePath: `upload/${saved.id}`,
      url: `upload/${saved.id}`,
      type: categoryFor(saved.mimeType),
      name: saved.fileName,
    };
  }

  async content(id: string, requesterId?: string) {
    const row = await this.prisma.uploadedFile.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('File not found');
    // AI Chat documents (ai-file-marker.ts) are private to the user who uploaded them; anyone else
    // gets the same 404 as a missing file, so their existence is not revealed. Every other stored
    // file keeps its existing behaviour (any authenticated user holding the link).
    if (isAiFileMime(row.mimeType) && (!requesterId || row.createdBy !== requesterId)) {
      throw new NotFoundException('File not found');
    }
    return { fileName: row.fileName, mimeType: row.mimeType, buffer: row.data as Buffer };
  }
}
