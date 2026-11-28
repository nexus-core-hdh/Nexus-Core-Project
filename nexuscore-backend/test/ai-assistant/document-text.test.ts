// AI Chat V2 — document text extraction with synthetic documents generated in the test (pdfmake,
// exceljs, jszip). No real uploads, no database, no model.
// Run: npm run test:ai-assistant
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import {
  assertZipWithinLimits,
  DEFAULT_EXTRACT_LIMITS,
  extractDocumentText,
  ExtractFailure,
} from '../../src/modules/ai-assistant/document-text.extract';
import { DocumentTextService } from '../../src/modules/ai-assistant/document-text.service';

import { makeDocx, makePdf, makeXlsx } from './fixtures';

test('PDF: text per page with page markers and segments', async () => {
  const pdf = await makePdf(['Purchase Order PO-7781', 'Supplier: Acme Textiles Ltd', { text: 'Total: USD 4,200.00', pageBreak: 'before' }]);
  const doc = await extractDocumentText('pdf', pdf);
  assert.equal(doc.kind, 'pdf');
  assert.equal(doc.pageCount, 2);
  assert.match(doc.text, /^\[Page 1\]\nPurchase Order PO-7781/);
  assert.match(doc.text, /\[Page 2\]\nTotal: USD 4,200\.00/);
  assert.deepEqual(doc.segments.map((s) => s.page), [1, 2]);
  assert.equal(doc.sourceTruncated, false);
});

test('PDF: page limit truncates and reports it', async () => {
  const pages = Array.from({ length: 4 }, (_, i) => ({ text: `This is the content of page number ${i + 1}.`, pageBreak: i ? 'before' : undefined }));
  const doc = await extractDocumentText('pdf', await makePdf(pages), { ...DEFAULT_EXTRACT_LIMITS, maxPages: 2 });
  assert.equal(doc.pageCount, 4);
  assert.equal(doc.sourceTruncated, true);
  assert.ok(!doc.text.includes('page number 3'));
  assert.ok(doc.warnings.some((w) => /first 2 of 4 pages/.test(w)));
});

test('PDF without a text layer (scan-like) is rejected as no_text — no OCR', async () => {
  const scan = await makePdf([{ canvas: [{ type: 'rect', x: 0, y: 0, w: 300, h: 400, color: '#888888' }] }]);
  await assert.rejects(extractDocumentText('pdf', scan), (e: any) => e instanceof ExtractFailure && e.code === 'no_text' && /scanned/.test(e.message));
});

test('password-protected PDF is rejected as encrypted', async () => {
  const pdf = await makePdf(['Secret content here for the test.'], { userPassword: 'pw123', ownerPassword: 'owner', permissions: {} });
  await assert.rejects(extractDocumentText('pdf', pdf), (e: any) => e instanceof ExtractFailure && e.code === 'encrypted');
});

test('damaged PDF is rejected as corrupt with a safe message', async () => {
  const bad = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(500, 0x41)]);
  await assert.rejects(extractDocumentText('pdf', bad), (e: any) => e instanceof ExtractFailure && e.code === 'corrupt' && !/at |Error:/.test(e.message));
});

test('DOCX: raw paragraph text', async () => {
  const doc = await extractDocumentText('docx', await makeDocx(['Tech Pack TP-12', 'Fabric: 100% cotton jersey', 'Due: 2026-04-30']));
  assert.match(doc.text, /Tech Pack TP-12/);
  assert.match(doc.text, /Fabric: 100% cotton jersey/);
  assert.equal(doc.kind, 'docx');
});

test('XLSX: every sheet as pipe-separated rows with sheet markers', async () => {
  const doc = await extractDocumentText('xlsx', await makeXlsx({ Lines: [['Item', 'Qty', 'Price'], ['Twill', 1200, 3.5]], Notes: [['Ship by sea']] }));
  assert.match(doc.text, /\[Sheet: Lines\]\nItem \| Qty \| Price\nTwill \| 1200 \| 3\.5/);
  assert.match(doc.text, /\[Sheet: Notes\]\nShip by sea/);
  assert.equal(doc.sheetCount, 2);
});

test('XLSX: row limit is reported as truncation', async () => {
  const rows = Array.from({ length: 30 }, (_, i) => [`row ${i + 1}`]);
  const doc = await extractDocumentText('xlsx', await makeXlsx({ Big: rows }), { ...DEFAULT_EXTRACT_LIMITS, maxRowsPerSheet: 10 });
  assert.equal(doc.sourceTruncated, true);
  assert.ok(doc.text.includes('row 10') && !doc.text.includes('row 11'));
  assert.ok(doc.warnings.some((w) => /first 10 of 30 rows/.test(w)));
});

test('CSV/TXT: normalised text; empty file is no_text; character cap truncates', async () => {
  const csv = await extractDocumentText('csv', Buffer.from('﻿item,qty\r\ntwill,1200\r\n'));
  assert.equal(csv.text, 'item,qty\ntwill,1200');
  await assert.rejects(extractDocumentText('txt', Buffer.from('   \n\n  ')), (e: any) => e.code === 'no_text');
  const long = await extractDocumentText('txt', Buffer.from('a'.repeat(5000)), { ...DEFAULT_EXTRACT_LIMITS, maxChars: 1000 });
  assert.equal(long.text.length, 1000);
  assert.equal(long.sourceTruncated, true);
});

test('zip bomb guard: archives claiming a huge uncompressed size are refused before inflating', async () => {
  const docx = await makeDocx(['hello']);
  const cd = docx.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const bomb = Buffer.from(docx);
  bomb.writeUInt32LE(300 * 1024 * 1024, cd + 24); // claimed uncompressed size of the last entry
  assert.throws(() => assertZipWithinLimits(bomb, DEFAULT_EXTRACT_LIMITS), (e: any) => e.code === 'too_large');
  await assert.rejects(extractDocumentText('docx', bomb), (e: any) => e.code === 'too_large');
  assert.throws(() => assertZipWithinLimits(Buffer.from('not a zip at all, definitely not'), DEFAULT_EXTRACT_LIMITS), (e: any) => e.code === 'corrupt');
});

// ── worker thread path (the one the API uses) ──────────────────────────────────────────────

test('DocumentTextService: extraction runs in a worker thread and returns the text', async () => {
  const svc = new DocumentTextService();
  const doc = await svc.extract('pdf', await makePdf(['Worker extracted this PDF line.']));
  assert.match(doc.text, /Worker extracted this PDF line\./);
});

test('DocumentTextService: failures map to safe HTTP errors (422 scan, 413 bomb)', async () => {
  const svc = new DocumentTextService();
  const scan = await makePdf([{ canvas: [{ type: 'rect', x: 0, y: 0, w: 100, h: 100 }] }]);
  await assert.rejects(svc.extract('pdf', scan), (e: any) => e instanceof HttpException && e.getStatus() === 422);
  const docx = await makeDocx(['hello']);
  const cd = docx.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  docx.writeUInt32LE(300 * 1024 * 1024, cd + 24);
  await assert.rejects(svc.extract('docx', docx), (e: any) => e instanceof HttpException && e.getStatus() === 413);
});

test('DocumentTextService: a worker that exceeds AI_EXTRACT_TIMEOUT_MS is terminated (422, no hang)', async () => {
  const prev = process.env.AI_EXTRACT_TIMEOUT_MS;
  process.env.AI_EXTRACT_TIMEOUT_MS = '1';
  try {
    const started = Date.now();
    await assert.rejects(new DocumentTextService().extract('pdf', await makePdf(['x'.repeat(50)])), (e: any) => e instanceof HttpException && e.getStatus() === 422 && /too long/.test(String(e.message)));
    assert.ok(Date.now() - started < 5000);
  } finally {
    if (prev === undefined) delete process.env.AI_EXTRACT_TIMEOUT_MS;
    else process.env.AI_EXTRACT_TIMEOUT_MS = prev;
  }
});

test('DocumentTextService: a cancelled request stops the worker', async () => {
  const ctl = new AbortController();
  const p = new DocumentTextService().extract('pdf', await makePdf(['cancel me please, this is a test line']), ctl.signal);
  ctl.abort();
  await assert.rejects(p, (e: any) => e instanceof HttpException);
});
