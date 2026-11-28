// Existing upload module + the AI-file marker: AI Chat documents are downloadable by their owner
// only; every other stored file keeps its existing behaviour; the marker cannot be forged through
// the ordinary upload route. In-memory Prisma stub — no database.
// Run: npm run test:ai-assistant
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { NotFoundException } from '@nestjs/common';
import { UploadService } from '../../src/modules/upload/upload.service';
import { UploadController } from '../../src/modules/upload/upload.controller';
import { AI_FILE_MIME_SUFFIX, isAiFileMime, markAiFileMime } from '../../src/common/security/ai-file-marker';
import { createPrismaStub } from './prisma-stub';

const OWNER = 'owner-user';
const OTHER = 'other-user';

function setup() {
  const prisma = createPrismaStub();
  const svc = new UploadService(prisma as any);
  return { prisma, svc, ctl: new UploadController(svc) };
}

function fakeRes() {
  const res: any = { headers: {} as Record<string, string>, body: null as Buffer | null };
  res.set = (h: Record<string, string>) => Object.assign(res.headers, h);
  res.send = (b: Buffer) => (res.body = b);
  return res;
}

test('download of an AI document: owner gets it; any other user or a missing requester gets 404', async () => {
  const { prisma, ctl } = setup();
  const row = await prisma.uploadedFile.create({ data: { fileName: 'po.txt', mimeType: markAiFileMime('text/plain'), data: Buffer.from('PO-7781'), createdBy: OWNER } });
  const res = fakeRes();
  await ctl.content(row.id, OWNER, res);
  assert.equal(res.body.toString(), 'PO-7781');
  assert.equal(res.headers['Content-Type'], 'text/plain', 'served type is derived from content, marker never reaches the browser');
  await assert.rejects(ctl.content(row.id, OTHER, fakeRes()), NotFoundException);
  await assert.rejects(ctl.content(row.id, undefined as any, fakeRes()), NotFoundException);
});

test('download of an ordinary attachment is unchanged: any authenticated user holding the link', async () => {
  const { prisma, ctl } = setup();
  const row = await prisma.uploadedFile.create({ data: { fileName: 'card.pdf', mimeType: 'application/pdf', data: Buffer.from('%PDF-1.4 sample'), createdBy: OWNER } });
  const res = fakeRes();
  await ctl.content(row.id, OTHER, res);
  assert.equal(res.body.toString(), '%PDF-1.4 sample');
  const legacy = await prisma.uploadedFile.create({ data: { fileName: 'old.txt', mimeType: 'text/plain', data: Buffer.from('legacy'), createdBy: null } });
  await ctl.content(legacy.id, OTHER, fakeRes());
  await assert.rejects(ctl.content('00000000-0000-4000-8000-000000000000', OWNER, fakeRes()), NotFoundException);
});

test('the marker cannot be forged through the ordinary upload route (stored MIME comes from the server allow-list)', async () => {
  const { prisma, svc } = setup();
  for (const name of [`evil${AI_FILE_MIME_SUFFIX}.txt`, 'x.txt; nexus-purpose=ai-assistant', 'nexus-purpose=ai-assistant.txt']) {
    const ext = name.split('.').pop();
    if (ext !== 'txt') continue; // only allowed extensions get stored at all
    const saved = await svc.save({ originalname: name, mimetype: `text/plain${AI_FILE_MIME_SUFFIX}`, buffer: Buffer.from('hello') }, OWNER);
    const row = prisma.files.get(saved.relativePath.split('/')[1])!;
    assert.equal(row.mimeType, 'text/plain', name);
    assert.equal(isAiFileMime(row.mimeType), false, name);
  }
  await assert.rejects(svc.save({ originalname: 'x.txt; nexus-purpose=ai-assistant', mimetype: 'text/plain', buffer: Buffer.from('hello') }, OWNER));
});
