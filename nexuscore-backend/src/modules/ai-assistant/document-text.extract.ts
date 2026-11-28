/* eslint-disable @typescript-eslint/no-var-requires */
// Readable-text extraction for AI Chat documents. Runs inside a worker thread (document-text.worker.ts)
// so a slow, huge or malicious file can never block or crash the API process; the worker has its own
// heap limit and is terminated on timeout. Plain functions with no Nest dependencies, so tests can
// also call them directly.
//
// Phase 1 formats: text-layer PDF (pdfjs-dist), DOCX (mammoth raw text), XLSX (exceljs), CSV, TXT.
// No OCR: a PDF whose pages carry no text layer (a scan) is reported as `no_text`.

export const AI_DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'csv', 'txt'] as const;
export type AiDocumentKind = (typeof AI_DOCUMENT_EXTENSIONS)[number];

export interface ExtractLimits {
  maxPages: number;
  /** Hard cap on extracted characters kept in memory (well above what one prompt can use). */
  maxChars: number;
  maxSheets: number;
  maxRowsPerSheet: number;
  /** Zip containers (DOCX/XLSX): total uncompressed bytes and entry count allowed. */
  maxUnzippedBytes: number;
  maxZipEntries: number;
}

export const DEFAULT_EXTRACT_LIMITS: ExtractLimits = {
  maxPages: 50,
  maxChars: 2_000_000,
  maxSheets: 20,
  maxRowsPerSheet: 5000,
  maxUnzippedBytes: 200 * 1024 * 1024,
  maxZipEntries: 10_000,
};

/** Where each page / sheet starts in `text`, so evidence can be traced back to its page. */
export interface TextSegment {
  label: string;
  page?: number;
  offset: number;
}

export interface ExtractedDocument {
  kind: AiDocumentKind;
  text: string;
  segments: TextSegment[];
  pageCount?: number;
  sheetCount?: number;
  /** Part of the source was skipped (page/sheet/row/character limits). */
  sourceTruncated: boolean;
  warnings: string[];
}

export type ExtractFailureCode = 'no_text' | 'encrypted' | 'corrupt' | 'too_large' | 'unsupported' | 'timeout';

export class ExtractFailure extends Error {
  constructor(
    readonly code: ExtractFailureCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExtractFailure';
  }
}

// ── text normalisation ────────────────────────────────────────────────────────────────────────

/** Control characters other than tab/newline, normalised line endings, collapsed blank runs. */
export function normaliseText(raw: string): string {
  return raw
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[ \t ]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const nonSpaceLength = (s: string) => s.replace(/\s+/g, '').length;

class TextBuilder {
  text = '';
  segments: TextSegment[] = [];
  capped = false;
  constructor(private readonly maxChars: number) {}
  add(label: string | null, body: string, page?: number) {
    if (this.capped) return;
    if (label) {
      if (this.text) this.text += '\n\n';
      this.segments.push({ label, page, offset: this.text.length });
      this.text += `[${label}]\n`;
    }
    let chunk = body;
    if (this.text.length + chunk.length > this.maxChars) {
      chunk = chunk.slice(0, Math.max(0, this.maxChars - this.text.length));
      this.capped = true;
    }
    this.text += chunk;
  }
}

// ── zip container safety (DOCX/XLSX) ─────────────────────────────────────────────────────────

/**
 * Reads the zip central directory and rejects archives that would expand beyond the limits (zip
 * bombs) before any library inflates them. ZIP64 archives are refused: a 10 MB Office document
 * never needs them, and their sizes cannot be read from the classic fields.
 */
export function assertZipWithinLimits(buf: Buffer, limits: Pick<ExtractLimits, 'maxUnzippedBytes' | 'maxZipEntries'>): void {
  const EOCD = 0x06054b50;
  const CEN = 0x02014b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ExtractFailure('corrupt', 'The file is damaged or is not a valid Office document.');
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) {
    throw new ExtractFailure('too_large', 'The document is too large to read.');
  }
  if (entries > limits.maxZipEntries) throw new ExtractFailure('too_large', 'The document is too large to read.');
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN) {
      throw new ExtractFailure('corrupt', 'The file is damaged or is not a valid Office document.');
    }
    const uncompressed = buf.readUInt32LE(p + 24);
    if (uncompressed === 0xffffffff) throw new ExtractFailure('too_large', 'The document is too large to read.');
    total += uncompressed;
    if (total > limits.maxUnzippedBytes) throw new ExtractFailure('too_large', 'The document is too large to read.');
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
}

// ── per-format extractors ────────────────────────────────────────────────────────────────────

function extractPlain(kind: 'txt' | 'csv', buf: Buffer, limits: ExtractLimits): ExtractedDocument {
  const b = new TextBuilder(limits.maxChars);
  b.add(null, normaliseText(buf.toString('utf8')));
  if (!nonSpaceLength(b.text)) throw new ExtractFailure('no_text', 'The file contains no readable text.');
  return {
    kind,
    text: b.text,
    segments: [],
    sourceTruncated: b.capped,
    warnings: b.capped ? ['The file is very long; only the beginning was read.'] : [],
  };
}

async function extractDocx(buf: Buffer, limits: ExtractLimits): Promise<ExtractedDocument> {
  assertZipWithinLimits(buf, limits);
  const mammoth = require('mammoth');
  let raw: string;
  try {
    // Raw text only: no HTML conversion, no images. mammoth >= 1.11 never follows external file
    // links by default (CVE-2025-11849); raw-text extraction does not resolve images at all.
    raw = (await mammoth.extractRawText({ buffer: buf })).value ?? '';
  } catch {
    throw new ExtractFailure('corrupt', 'The Word document could not be read. It may be damaged.');
  }
  const b = new TextBuilder(limits.maxChars);
  b.add(null, normaliseText(raw));
  if (!nonSpaceLength(b.text)) throw new ExtractFailure('no_text', 'The Word document contains no readable text.');
  return {
    kind: 'docx',
    text: b.text,
    segments: [],
    sourceTruncated: b.capped,
    warnings: b.capped ? ['The document is very long; only the beginning was read.'] : [],
  };
}

const cellText = (cell: any): string => {
  try {
    return String(cell?.text ?? '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
};

async function extractXlsx(buf: Buffer, limits: ExtractLimits): Promise<ExtractedDocument> {
  assertZipWithinLimits(buf, limits);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf);
  } catch {
    throw new ExtractFailure('corrupt', 'The Excel workbook could not be read. It may be damaged.');
  }
  const b = new TextBuilder(limits.maxChars);
  const warnings: string[] = [];
  let truncated = false;
  const sheets: any[] = wb.worksheets ?? [];
  if (sheets.length > limits.maxSheets) {
    truncated = true;
    warnings.push(`Only the first ${limits.maxSheets} of ${sheets.length} sheets were read.`);
  }
  sheets.slice(0, limits.maxSheets).forEach((ws, i) => {
    const lines: string[] = [];
    let rows = 0;
    ws.eachRow({ includeEmpty: false }, (row: any) => {
      rows++;
      if (rows > limits.maxRowsPerSheet) return;
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell: any) => cells.push(cellText(cell)));
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) lines.push(cells.join(' | '));
    });
    if (rows > limits.maxRowsPerSheet) {
      truncated = true;
      warnings.push(`Sheet "${ws.name}": only the first ${limits.maxRowsPerSheet} of ${rows} rows were read.`);
    }
    b.add(`Sheet: ${ws.name || `Sheet ${i + 1}`}`, normaliseText(lines.join('\n')), i + 1);
  });
  if (b.capped) {
    truncated = true;
    warnings.push('The workbook is very large; only the beginning was read.');
  }
  const body = b.text.replace(/^\[Sheet: [^\]\n]*\]$/gm, '');
  if (!nonSpaceLength(body)) throw new ExtractFailure('no_text', 'The workbook contains no readable cell values.');
  return { kind: 'xlsx', text: b.text, segments: b.segments, sheetCount: sheets.length, sourceTruncated: truncated, warnings };
}

async function extractPdf(buf: Buffer, limits: ExtractLimits): Promise<ExtractedDocument> {
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    // Hardening for untrusted PDFs: no eval-compiled font code (CVE-2024-4367 class), no font
    // loading, no system fonts, no network/range fetching, no XFA, no scripting.
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    enableXfa: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let pdf: any;
  try {
    pdf = await task.promise;
  } catch (e: any) {
    await task.destroy().catch(() => undefined);
    if (e?.name === 'PasswordException') {
      throw new ExtractFailure('encrypted', 'The PDF is password-protected. Remove the password and upload it again.');
    }
    throw new ExtractFailure('corrupt', 'The PDF could not be read. It may be damaged.');
  }
  try {
    const pageCount: number = pdf.numPages;
    const readPages = Math.min(pageCount, limits.maxPages);
    const b = new TextBuilder(limits.maxChars);
    const warnings: string[] = [];
    let emptyPages = 0;
    for (let n = 1; n <= readPages && !b.capped; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const pageText = normaliseText(content.items.map((it: any) => (it.str ?? '') + (it.hasEOL ? '\n' : ' ')).join(''));
      page.cleanup();
      if (!nonSpaceLength(pageText)) emptyPages++;
      b.add(`Page ${n}`, pageText, n);
    }
    const body = b.text.replace(/^\[Page \d+\]$/gm, '');
    if (nonSpaceLength(body) < 20) {
      throw new ExtractFailure(
        'no_text',
        'This PDF has no readable text layer (it looks like a scanned image). Scanned documents are not supported yet.',
      );
    }
    if (emptyPages) warnings.push(`${emptyPages} page(s) had no readable text (scanned images are not read).`);
    const truncated = readPages < pageCount || b.capped;
    if (readPages < pageCount) warnings.push(`Only the first ${readPages} of ${pageCount} pages were read.`);
    else if (b.capped) warnings.push('The PDF is very long; only the beginning was read.');
    return { kind: 'pdf', text: b.text, segments: b.segments, pageCount, sourceTruncated: truncated, warnings };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

export async function extractDocumentText(
  kind: AiDocumentKind,
  buf: Buffer,
  limits: ExtractLimits = DEFAULT_EXTRACT_LIMITS,
): Promise<ExtractedDocument> {
  switch (kind) {
    case 'txt':
    case 'csv':
      return extractPlain(kind, buf, limits);
    case 'docx':
      return extractDocx(buf, limits);
    case 'xlsx':
      return extractXlsx(buf, limits);
    case 'pdf':
      return extractPdf(buf, limits);
    default:
      throw new ExtractFailure('unsupported', 'This file type is not supported.');
  }
}
