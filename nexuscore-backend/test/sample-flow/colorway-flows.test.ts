// Colorway-wise independent Sampling Flows (TNA), through the REAL SampleFlowController / SampleFlowService,
// PlmCardsService and CriticalPathChartService on the throwaway test database (prepare-test-db applies the staged
// migration 20261207000000_sample_flow_colorway there). Every test creates its own companies, cards and templates;
// nothing that already exists is touched.
//
// The core promise checked throughout: changing one Colorway's flow (revise its Start Date, Duration or Previous
// Order No, step it, cancel it) leaves every other Colorway's flow and tasks byte-for-byte unchanged.
// Run: npm run test:sample-flow
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { SampleFlowController } from '../../src/modules/plm/sample-flow.controller';
import { CriticalPathChartService } from '../../src/modules/plm/critical-path-chart.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { sampleFlowColorwayReady, resetSampleFlowColorwayCache } from '../../src/modules/plm/sample-flow-colorway';
import { toDayNumber } from '../../src/modules/plm/sample-flow-schedule';
import { weekdayOf } from '../../src/modules/plm/working-days';
// The browser's copy of the scheduler (the Request Tasks grid preview) — byte-identical to the backend's.
import { computeSchedule as browserSchedule } from '../../../frontend/lib/plm/sample-flow-schedule';

let prisma: PrismaService;
let ctrl: SampleFlowController;
let cards: PlmCardsService;
let chart: CriticalPathChartService;
let calendar: CompanyCalendarService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
type U = { id: string; companyId: string; branchId: string };
let A: U; let B: U;
let dept: string; let deptB: string;
let ST: { proto: string; fit: string };
let tpl: string; let tplB: string;
let lineKey: Record<number, string>;

const MON_FRI = [1, 2, 3, 4, 5];
const COLORWAYS = [
  { swatchCardId: 'CW-RED', colorName: 'Red', pantoneCode: '18-1663' },
  { swatchCardId: 'CW-NAVY', colorName: 'Navy Blue', pantoneCode: '19-3832' },
  { swatchCardId: 'CW-BLACK', colorName: 'Black' },
];

const card = async (u: U, departmentId: string, colorways: any[] = COLORWAYS) =>
  (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: ST.proto, title: 'Colorway card', departmentId, branchId: u.branchId, createdBy: u.id, colorways } })).id;

let keyN = 0;
const key = () => `cw-${RUN}-${++keyN}`;
const start = (cardId: string, colorwayId: string | undefined, extra: any = {}, u: U = A) =>
  ctrl.createFlow(cardId, { requestKey: key(), templateId: tpl, sampleTypeIds: [ST.proto], startDate: '2026-12-07', sampleQuantity: 1, colorwayId, ...extra }, u) as Promise<any>;

/** Everything stored for a flow: its row (incl. the raw Colorway columns) and every task, by Item No. */
async function snapshot(flowId: string) {
  const flow = await prisma.sampleFlow.findUnique({ where: { id: flowId }, include: { tasks: { orderBy: { itemNo: 'asc' } } } });
  const [cw] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "colorwayId", "colorwayName" FROM "SampleFlow" WHERE id = ${flowId}`);
  return JSON.stringify({ flow, cw });
}

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  resetSampleFlowColorwayCache();
  assert.equal(await sampleFlowColorwayReady(prisma), true, 'the staged Colorway migration is applied to the test database');
  const defs = new PlmDefinitionsService(prisma);
  const ops = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
  calendar = new CompanyCalendarService(prisma);
  const svc = new SampleFlowService(prisma, defs, ops, calendar);
  ctrl = new SampleFlowController(svc);
  chart = new CriticalPathChartService(prisma, svc);
  cards = new PlmCardsService(prisma, { publish: async () => {} } as any, { assertDeletable: async () => {} } as any, { recordSafe: async () => {} } as any);

  const company = async () => (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const [ca, cb] = [await company(), await company()];
  // Company A works Monday–Friday: every schedule here skips Saturday and Sunday.
  await calendar.setWorkingDays(ca, MON_FRI);
  const [ba, bb] = [(await prisma.branch.create({ data: { companyId: ca, name: uniq('HQ') } })).id, (await prisma.branch.create({ data: { companyId: cb, name: uniq('HQ') } })).id];
  const user = async (companyId: string, branchId: string): Promise<U> => ({ id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId });
  A = await user(ca, ba); B = await user(cb, bb);
  dept = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId: ba } })).id;
  deptB = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId: bb } })).id;
  const st = async (name: string, sequence: number) => (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name, sequence } })).id;
  ST = { proto: await st('Proto', 1), fit: await st('Fit', 2) };
  const proc = async (name: string) => (await prisma.processCard.create({ data: { code: uniq('P'), name } })).id;
  const P = { yarn: await proc('Yarn'), knit: await proc('Knitting'), lab: await proc('Lab Dip'), pack: await proc('Packing'), wash: await proc('Washing') };
  const template = async (u: U, departmentId: string, lines: any[]) => {
    const t = await prisma.plmTemplate.create({ data: { code: uniq('T'), name: 'Colorway TNA', type: 'style-card', structure: {}, departmentId, isActive: true, branchId: u.branchId, createdBy: u.id } });
    for (const [i, l] of lines.entries()) await prisma.plmTemplateLine.create({ data: { templateId: t.id, sequence: i, ...l } });
    return t.id;
  };
  // Item: 1 yarn(proto)  2 knit(proto, after 1)  3 lab(fit)  4 pack(no type, after 2)  5 wash(fit, after 1 — a cross-type dependency)
  tpl = await template(A, dept, [
    { sampleTypeId: ST.proto, processId: P.yarn, duration: 2, mandatory: true },
    { sampleTypeId: ST.proto, processId: P.knit, duration: 3, previousOrderNo: '1' },
    { sampleTypeId: ST.fit, processId: P.lab, duration: 1 },
    { sampleTypeId: null, processId: P.pack, duration: 1, previousOrderNo: '2' },
    { sampleTypeId: ST.fit, processId: P.wash, duration: 2, previousOrderNo: '1' },
  ]);
  tplB = await template(B, deptB, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1 }]);
  const lines = await prisma.plmTemplateLine.findMany({ where: { templateId: tpl }, orderBy: { sequence: 'asc' } });
  lineKey = Object.fromEntries(lines.map((l, i) => [i + 1, l.id]));
});
after(async () => { await prisma.$disconnect(); });

describe('Colorway flows — independent per Colorway, started by hand', () => {
  test('1. two Colorways of one Sample Card get two independent flows, each with its own Colorway, dates and tasks', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY', { sampleTypeIds: [ST.proto, ST.fit], startDate: '2026-12-14' });
    assert.notEqual(red.id, navy.id);
    assert.deepEqual([red.colorway, navy.colorway], [{ id: 'CW-RED', name: 'Red' }, { id: 'CW-NAVY', name: 'Navy Blue' }]);
    assert.deepEqual([red.startDate, navy.startDate], ['2026-12-07', '2026-12-14']);
    assert.notEqual(red.deliveryDate, navy.deliveryDate);
    const tasks = await prisma.sampleFlowTask.findMany({ where: { flowId: { in: [red.id, navy.id] } } });
    assert.equal(tasks.filter((t) => t.flowId === red.id).length, red.tasks.length);
    assert.equal(tasks.filter((t) => t.flowId === navy.id).length, navy.tasks.length);
    assert.ok(red.tasks.every((t: any) => !navy.tasks.some((n: any) => n.id === t.id)), 'no task is shared');
    const both = await prisma.sampleFlow.findMany({ where: { sampleCardId: c, status: 'active' } });
    assert.equal(both.length, 2);
    assert.deepEqual([red.version, navy.version], [1, 1], 'versions count per Colorway');
  });

  test('2. adding a Colorway to the card (the real Sample Card save) creates no flow; the wizard lists it with no flow yet', async () => {
    const c = await card(A, dept, [COLORWAYS[0]]);
    await start(c, 'CW-RED');
    const before = await prisma.sampleFlow.count({ where: { sampleCardId: c } });
    await cards.updateSampleCard(c, { colorways: [COLORWAYS[0], COLORWAYS[1]] }, A as any);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), before, 'no flow appeared');
    const r: any = await ctrl.getCardFlow(c, A);
    assert.deepEqual(r.colorways.map((x: any) => [x.id, x.name, !!x.flowId]), [['CW-RED', 'Red', true], ['CW-NAVY', 'Navy Blue', false]]);
    assert.equal(r.flows.length, 1);
    // A card with no Colorway: nothing to start, and a Confirm without one is refused.
    const bare = await card(A, dept, []);
    assert.deepEqual((await ctrl.getCardFlow(bare, A) as any).colorways, []);
    await assert.rejects(start(bare, undefined), /Select a Colorway/);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: bare } }), 0);
  });

  test('3. a second ACTIVE flow for the same Colorway is refused (also three at once); after Cancel it can be started again', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    await assert.rejects(start(c, 'CW-RED'), /Colorway Red already has an active sampling flow/);
    const race = await Promise.allSettled([start(c, 'CW-BLACK'), start(c, 'CW-BLACK'), start(c, 'CW-BLACK')]);
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one Black flow');
    for (const r of race) if (r.status === 'rejected') assert.match(String(r.reason?.message), /already has an active sampling flow/);
    const black = (race.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
    const blackBefore = await snapshot(black.id);
    await ctrl.cancel(red.id, A);
    assert.equal(await snapshot(black.id), blackBefore, 'cancelling Red leaves Black untouched');
    const red2 = await start(c, 'CW-RED');
    assert.equal(red2.version, 2);
    assert.equal((await prisma.sampleFlow.findMany({ where: { sampleCardId: c, status: 'active' } })).length, 2);
    // A retried Confirm (same request key) returns the same flow, never a duplicate.
    const body = { requestKey: key(), templateId: tpl, sampleTypeIds: [ST.proto], startDate: '2026-12-07', sampleQuantity: 1, colorwayId: 'CW-NAVY' };
    const [x, y] = await Promise.all([ctrl.createFlow(c, body, A), ctrl.createFlow(c, body, A)]) as any[];
    assert.equal(x.id, y.id);
  });

  test('4. reopening loads each flow with its saved Colorway; a revision keeps it and can\'t change it; renaming the Colorway on the card later never rewrites a flow', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY');
    const r: any = await ctrl.getCardFlow(c, A);
    assert.deepEqual(r.flows.map((f: any) => [f.id, f.colorway.name]), [[red.id, 'Red'], [navy.id, 'Navy Blue']], 'card Colorway order');
    assert.deepEqual(r.flows.map((f: any) => f.tasks.map((t: any) => t.itemNo)), [[1, 2, 4], [1, 2, 4]]);
    assert.deepEqual(r.colorways.map((x: any) => x.flowId), [red.id, navy.id, null]);
    await assert.rejects(start(c, 'CW-NAVY', { previousFlowId: red.id }), /keeps its flow's Colorway/);
    await assert.rejects(start(c, 'CW-BLACK', { previousFlowId: red.id }), /keeps its flow's Colorway/);
    assert.equal((await prisma.sampleFlow.findUnique({ where: { id: red.id } }))!.status, 'active', 'a refused revision changed nothing');
    const red2 = await start(c, undefined, { previousFlowId: red.id, startDate: '2026-12-08' });
    assert.deepEqual([red2.colorway, red2.version], [{ id: 'CW-RED', name: 'Red' }, 2]);
    await cards.updateSampleCard(c, { colorways: [{ ...COLORWAYS[0], colorName: 'Scarlet' }, COLORWAYS[1], COLORWAYS[2]] }, A as any);
    const again: any = await ctrl.getCardFlow(c, A);
    assert.equal(again.flows.find((f: any) => f.id === red2.id).colorway.name, 'Red', 'the flow keeps the name it was started with');
    assert.equal(again.colorways[0].name, 'Scarlet');
  });
});

describe('Colorway flows — one Colorway\'s schedule never changes another\'s', () => {
  test('5. revising Red with a new Start Date leaves Navy\'s flow and every Navy task unchanged', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY');
    const navyBefore = await snapshot(navy.id);
    const red2 = await start(c, undefined, { previousFlowId: red.id, startDate: '2026-12-21' });
    assert.equal(red2.startDate, '2026-12-21');
    assert.notEqual(red2.deliveryDate, red.deliveryDate);
    assert.equal(await snapshot(navy.id), navyBefore);
    assert.equal((await prisma.sampleFlow.findUnique({ where: { id: red.id } }))!.status, 'revised');
  });

  test('6. changing Red\'s Duration and Previous Order No recalculates Red only; Navy is unchanged', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY');
    const navyBefore = await snapshot(navy.id);
    // Item 2 runs 6 days instead of 3; Item 4 follows Item 1 instead of Item 2 (this flow only — the template is untouched).
    const red2 = await start(c, undefined, { previousFlowId: red.id, tasks: [{ key: lineKey[2], duration: 6 }, { key: lineKey[4], previousOrderNo: '1' }] });
    const by = (f: any) => Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, t]));
    assert.equal(by(red2)[2].duration, 6);
    assert.notEqual(by(red2)[2].plannedEnd, by(red)[2].plannedEnd);
    assert.deepEqual([by(red2)[4].previousOrderNo, by(red2)[4].previousItemNo], ['1', 1]);
    assert.equal(await snapshot(navy.id), navyBefore);
    assert.equal((await prisma.plmTemplateLine.findUnique({ where: { id: lineKey[4] } }))!.previousOrderNo, '2', 'template unchanged');
    // Stepping and raising a PLM Task on Red never touches Navy either.
    await ctrl.nextStep(red2.id, { today: '2026-12-07' }, A);
    await ctrl.requestTask(red2.id, by(red2)[1].id, A);
    assert.equal(await snapshot(navy.id), navyBefore);
  });

  test('7. several Sample Types are ONE flow of the Colorway (typed + untyped rows, cross-type dependency kept)', async () => {
    const c = await card(A, dept);
    const navy = await start(c, 'CW-NAVY', { sampleTypeIds: [ST.proto, ST.fit] });
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 1);
    assert.deepEqual(navy.sampleTypes.map((t: any) => t.name), ['Proto', 'Fit']);
    assert.deepEqual(navy.tasks.map((t: any) => t.itemNo).sort(), [1, 2, 3, 4, 5]);
    const t5 = navy.tasks.find((t: any) => t.itemNo === 5);
    assert.equal(t5.previousItemNo, 1, 'the Fit task still follows the Proto task');
  });

  test('8. a predecessor outside the selection, and a circular Previous Order No, block Confirm and write nothing', async () => {
    const c = await card(A, dept);
    // Fit only: Item 5 follows Item 1 (Proto, not selected) and Item 4 follows Item 2 — never silently made independent.
    await assert.rejects(start(c, 'CW-RED', { sampleTypeIds: [ST.fit] }), /which is not part of this flow/);
    await assert.rejects(start(c, 'CW-RED', { tasks: [{ key: lineKey[1], previousOrderNo: '2' }] }), /Circular Previous Order No/);
    await assert.rejects(start(c, 'CW-RED', { tasks: [{ key: lineKey[2], previousOrderNo: '99' }] }), /not part of this flow/);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 0, 'no partial flow');
  });

  test('9. dates follow the company\'s Working Days (Mon–Fri here); a later Working Days change re-dates no saved flow', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED', { startDate: '2026-12-04' }); // a Friday
    for (const t of red.tasks) {
      for (const d of [t.plannedStart]) assert.ok(MON_FRI.includes(weekdayOf(toDayNumber(d)!)), `Item ${t.itemNo} starts on a working day (${d})`);
    }
    const t2 = red.tasks.find((t: any) => t.itemNo === 2);
    assert.equal(t2.plannedStart, '2026-12-09', 'start + duration + 1 working days: Fri 4 → Mon 7, Tue 8 → Item 2 on Wed 9 (the weekend skipped)');
    const redBefore = await snapshot(red.id);
    await calendar.setWorkingDays(A.companyId, [1, 2, 3, 4, 5, 6]);
    try {
      const navy = await start(c, 'CW-NAVY', { startDate: '2026-12-04' });
      assert.equal(navy.tasks.find((t: any) => t.itemNo === 2).plannedStart, '2026-12-08', 'Navy, started after the change, counts Saturday: Sat 5, Mon 7 → Tue 8');
      assert.equal(await snapshot(red.id), redBefore, 'Red keeps its saved dates');
    } finally {
      await calendar.setWorkingDays(A.companyId, MON_FRI);
    }
  });
});

describe('Colorway flows — company scope and flow isolation', () => {
  test('10. another company can\'t see or start flows on the card; a Colorway of another card or company is refused', async () => {
    const c = await card(A, dept);
    await start(c, 'CW-RED');
    await assert.rejects(ctrl.getCardFlow(c, B), /Sample card not found/);
    await assert.rejects(start(c, 'CW-NAVY', {}, B), /Sample card not found/);
    const theirs = await card(B, deptB, [{ swatchCardId: 'CW-THEIRS', colorName: 'Theirs' }]);
    await assert.rejects(start(c, 'CW-THEIRS'), /That Colorway is not on this Sample Card/);
    await assert.rejects(start(theirs, 'CW-THEIRS', { templateId: tplB }), /Sample card not found/);
    const mine = await card(A, dept, [{ swatchCardId: 'CW-ELSEWHERE', colorName: 'Elsewhere' }]);
    await assert.rejects(start(c, 'CW-ELSEWHERE'), /not on this Sample Card/);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: { in: [theirs, mine] } } }), 0);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 1);
  });

  test('11. a flow action can\'t reach another flow\'s task, another card\'s flow, or another company\'s flow', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY');
    const navyBefore = await snapshot(navy.id);
    await assert.rejects(ctrl.requestTask(red.id, navy.tasks[0].id, A), /Task not found on this flow/);
    await assert.rejects(ctrl.nextStep(navy.id, {}, B), /Sampling flow not found/);
    await assert.rejects(ctrl.cancel(navy.id, B), /Sampling flow not found/);
    const other = await card(A, dept);
    await assert.rejects(start(other, 'CW-RED', { previousFlowId: red.id }), /no longer the active flow of this Sample Card/);
    await ctrl.nextStep(red.id, { today: '2026-12-07' }, A);
    assert.equal(await snapshot(navy.id), navyBefore);
  });

  test('12. an older flow without a Colorway is kept as it is, beside new Colorway flows; templates are unchanged', async () => {
    const c = await card(A, dept);
    const tplBefore = JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl }, orderBy: { sequence: 'asc' } }));
    // A flow saved before Colorway flows existed (no Colorway columns set).
    const old = await prisma.sampleFlow.create({ data: { sampleCardId: c, status: 'active', startDate: new Date('2026-11-30T00:00:00Z'), deliveryDate: new Date('2026-12-03T00:00:00Z'), sampleTypeIds: [ST.proto], branchId: A.branchId, createdBy: A.id, templateName: 'Old', version: 1 } });
    await prisma.sampleFlowTask.create({ data: { flowId: old.id, itemNo: 1, duration: 2, plannedStart: new Date('2026-11-30T00:00:00Z'), plannedEnd: new Date('2026-12-02T00:00:00Z') } });
    const oldBefore = await snapshot(old.id);
    const red = await start(c, 'CW-RED');
    const r: any = await ctrl.getCardFlow(c, A);
    assert.deepEqual(r.flows.map((f: any) => [f.id, f.colorway?.name ?? null]), [[red.id, 'Red'], [old.id, null]], 'the no-Colorway flow is listed last');
    assert.equal(await snapshot(old.id), oldBefore, 'never given a Colorway or otherwise changed');
    // Still only one no-Colorway active flow per card (the database refuses a second).
    await assert.rejects(prisma.sampleFlow.create({ data: { sampleCardId: c, status: 'active', startDate: new Date(), sampleTypeIds: [], branchId: A.branchId, createdBy: A.id } }));
    assert.equal(JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl }, orderBy: { sequence: 'asc' } })), tplBefore);
  });

  test('13. the browser preview (the frontend scheduler with the same Working Days) gives exactly the confirmed dates', async () => {
    const c = await card(A, dept);
    const detail: any = await ctrl.templateForFlow(c, tpl, A);
    const chosen = [ST.proto, ST.fit];
    const lines = detail.lines.filter((l: any) => l.sampleTypeId == null || chosen.includes(l.sampleTypeId));
    const edits: Record<string, any> = { [lineKey[2]]: { duration: 4 }, [lineKey[5]]: { previousOrderNo: '3' } };
    const preview = browserSchedule(lines.map((l: any) => ({
      key: l.key, itemNo: l.itemNo, duration: edits[l.key]?.duration ?? l.duration, start: null,
      previousOrderNo: edits[l.key]?.previousOrderNo ?? l.previousOrderNo,
    })), '2026-12-04', detail.workingDays);
    assert.deepEqual(preview.errors, []);
    const navy = await start(c, 'CW-NAVY', { sampleTypeIds: chosen, startDate: '2026-12-04', tasks: Object.entries(edits).map(([k, v]) => ({ key: k, ...v })) });
    const saved = Object.fromEntries(navy.tasks.map((t: any) => [t.templateLineId, [t.plannedStart, t.plannedEnd]]));
    for (const p of preview.tasks) assert.deepEqual(saved[p.key], [p.start, p.end], `line ${p.itemNo}`);
    assert.equal(navy.deliveryDate, preview.deliveryDate);
  });

  test('14. the Critical Path Chart shows one row per Colorway flow, each naming its Colorway (no mixing of tasks)', async () => {
    const c = await card(A, dept);
    const red = await start(c, 'CW-RED');
    const navy = await start(c, 'CW-NAVY', { sampleTypeIds: [ST.proto, ST.fit], startDate: '2026-12-14' });
    const rows = ((await chart.chart(A)) as any).rows.filter((r: any) => r.sampleCard.id === c);
    assert.deepEqual(rows.map((r: any) => [r.flowId, r.colorway?.name]).sort(), [[red.id, 'Red'], [navy.id, 'Navy Blue']].sort());
    for (const r of rows) {
      const own = new Set((r.flowId === red.id ? red : navy).tasks.map((t: any) => t.id));
      const ids = Object.values(r.cells).flat().map((t: any) => t.id);
      assert.ok(ids.length && ids.every((id) => own.has(id)), 'a row only holds its own flow\'s tasks');
    }
    assert.ok(!((await chart.chart(B)) as any).rows.some((r: any) => r.sampleCard.id === c), 'another company sees neither');
  });
});
