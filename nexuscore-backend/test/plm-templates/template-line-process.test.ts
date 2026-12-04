// PLM Templates → Detail → PROCESS — the REAL PlmDefinitionsService on the throwaway test database (which
// has migration 20261123000000_plm_template_line_process applied by prepare-test-db). Checks:
// the process list is the whole ProcessCard master (no page limit); a line's Process is saved and read
// back with its code / name (and through the Prisma model itself); it survives re-saving, copying and
// clearing; an unknown process is refused before anything is written.
// Run: npm run test:plm-templates (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PLM_LINE_PROCESS_MIGRATION, plmLineProcessReady, resetPlmLineProcessCache } from '../../src/modules/plm/plm-template-line-process';

let prisma: PrismaService;
let svc: PlmDefinitionsService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new PlmDefinitionsService(prisma);
  resetPlmLineProcessCache();
});
after(async () => { resetPlmLineProcessCache(); await prisma.$disconnect(); });

const processCard = (name: string, isActive = true) => prisma.processCard.create({ data: { code: uniq('P'), name: `${name} ${RUN}`, isActive } });
const template = () => svc.createTemplate({ code: uniq('T'), name: `Template ${RUN}`, type: 'style-card', structure: {} }, 'plm-test');
const line = (extra: any = {}) => ({ previousOrderNo: null, sampleTypeId: null, activityTypeId: null, mandatory: false, selectSampleType: false, duration: null, resourceEmployeeId: null, quantity: null, explanation: null, specialCode: null, inUse: true, ...extra });
const lineState = async (templateId: string) =>
  (await prisma.$queryRawUnsafe<any[]>(`SELECT "sequence", "explanation", "processId" FROM "PlmTemplateLine" WHERE "templateId" = $1 ORDER BY "sequence"`, templateId));

describe('PLM Template line Process (test database, migration applied)', () => {
  test('the column exists here', async () => {
    assert.equal(await plmLineProcessReady(prisma), true, `${PLM_LINE_PROCESS_MIGRATION} applied to the test database`);
    assert.deepEqual(await svc.templateLineProcessStatus(), { available: true });
  });

  test('the dropdown source is the whole ProcessCard master — more than 50 processes, active and inactive, none cut off', async () => {
    const made: { id: string; name: string }[] = [];
    for (let i = 0; i < 55; i++) made.push(await processCard(`Bulk ${String(i).padStart(2, '0')}`));
    const inactive = await processCard('Retired', false);
    const list = await svc.listProcessCards();
    const ids = new Set(list.map((p: any) => p.id));
    for (const p of [...made, inactive]) assert.ok(ids.has(p.id), `listed: ${p.name}`);
    assert.equal(list.length, await prisma.processCard.count(), 'every card in the master');
    const r = list.find((p: any) => p.id === inactive.id) as any;
    assert.deepEqual([r.code, r.name, r.isActive], [inactive.code, inactive.name, false], 'id, code, name and active flag as stored');
  });

  test('a chosen process is saved on its line and comes back (id, code, name) on reopen; other lines unaffected', async () => {
    const sewing = await processCard('SEWING');
    const knitting = await processCard('KNITTING');
    const t = await template();
    const saved: any = await svc.upsertTemplateLines(t.id, [
      line({ sequence: 0, explanation: 'first', processId: sewing.id }),
      line({ sequence: 1, explanation: 'second' }),
      line({ sequence: 2, explanation: 'third', processId: knitting.id }),
    ]);
    const reopened: any = await svc.getTemplate(t.id);
    for (const r of [saved, reopened]) {
      assert.deepEqual(r.lines.map((l: any) => [l.explanation, l.processId, l.process?.code ?? null, l.process?.name ?? null]), [
        ['first', sewing.id, sewing.code, sewing.name],
        ['second', null, null, null],
        ['third', knitting.id, knitting.code, knitting.name],
      ]);
    }
    assert.deepEqual((await lineState(t.id)).map((l) => l.processId), [sewing.id, null, knitting.id], 'stored as the ProcessCard id');

    // Re-saving (the screen rewrites the whole list) keeps / changes / clears exactly as submitted.
    await svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'first', processId: knitting.id }), line({ sequence: 1, explanation: 'second', processId: null })]);
    assert.deepEqual((await lineState(t.id)).map((l) => [l.explanation, l.processId]), [['first', knitting.id], ['second', null]]);
  });

  test('Duplicate keeps each line\'s process', async () => {
    const cutting = await processCard('CUTTING');
    const t = await template();
    await svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'a', processId: cutting.id }), line({ sequence: 1, explanation: 'b' })]);
    const copy: any = await svc.duplicateTemplate(t.id, 'plm-test');
    assert.notEqual(copy.id, t.id);
    assert.deepEqual(copy.lines.map((l: any) => [l.explanation, l.processId]), [['a', cutting.id], ['b', null]]);
  });

  test('Duplicate keeps every line\'s Previous Order No (the dependency chain), and saving the copy\'s lines again keeps it too', async () => {
    const t = await template();
    // 1 ← 2 ← 3 ← 5 ← 6; 4 and 7 independent (the SFTEST reference template's pattern).
    const prev = [null, '1', '2', null, '3', '5', null];
    await svc.upsertTemplateLines(t.id, prev.map((p, i) => line({ sequence: i, explanation: `step ${i + 1}`, previousOrderNo: p, duration: i + 1 })));
    const copy: any = await svc.duplicateTemplate(t.id, 'plm-test');
    assert.deepEqual(copy.lines.map((l: any) => l.previousOrderNo), prev);
    // The template form re-saves the copy's lines exactly as it loaded them.
    await svc.upsertTemplateLines(copy.id, copy.lines.map((l: any, i: number) => line({ sequence: i, explanation: l.explanation, previousOrderNo: l.previousOrderNo || null, duration: l.duration })));
    assert.deepEqual((await svc.getTemplate(copy.id) as any).lines.map((l: any) => l.previousOrderNo), prev);
    assert.deepEqual((await svc.getTemplate(t.id) as any).lines.map((l: any) => l.previousOrderNo), prev, 'the original is untouched');
  });

  test('an unknown process is refused before anything is written', async () => {
    const p = await processCard('PACKING');
    const t = await template();
    await svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'kept', processId: p.id })]);
    await assert.rejects(svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'new', processId: 'no-such-process' })]), /no longer exists/);
    assert.deepEqual((await lineState(t.id)).map((l) => [l.explanation, l.processId]), [['kept', p.id]], 'the saved lines are untouched');
  });

  test('deleting a process clears it from lines (ON DELETE SET NULL), never deletes the line', async () => {
    const p = await processCard('TEMP');
    const t = await template();
    await svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'stays', processId: p.id })]);
    await prisma.processCard.delete({ where: { id: p.id } });
    assert.deepEqual((await lineState(t.id)).map((l) => [l.explanation, l.processId]), [['stays', null]]);
  });
});

describe('PLM Template line Process — promoted to the Prisma model (migration applied)', () => {
  test('the PlmTemplateLine model itself carries processId, matching what the screen reads', async () => {
    const p = await processCard('DYEING');
    const t = await template();
    await svc.upsertTemplateLines(t.id, [line({ sequence: 0, explanation: 'with', processId: p.id }), line({ sequence: 1, explanation: 'without' })]);
    const viaModel = await prisma.plmTemplateLine.findMany({ where: { templateId: t.id }, orderBy: { sequence: 'asc' }, include: { process: { select: { id: true, code: true } } } });
    assert.deepEqual(viaModel.map((l) => [l.explanation, l.processId, l.process?.code ?? null]), [['with', p.id, p.code], ['without', null, null]]);
    const viaScreen: any = await svc.getTemplate(t.id);
    assert.deepEqual(viaScreen.lines.map((l: any) => l.processId), viaModel.map((l) => l.processId));
  });
});
