// Company Working Days in the Sampling Flow schedule: the shared working-day arithmetic (working-days.ts), the
// scheduler with a calendar, the frontend copies, and the server (Start Sampling Flow / Confirm / reopen / revise)
// using the COMPANY's saved calendar — on the throwaway test database. Expected dates come from an independent
// oracle that walks real calendar days with Date (getUTCDay), not from the code under test.
// Run: npm run test:sample-flow
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { SampleFlowController } from '../../src/modules/plm/sample-flow.controller';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import * as be from '../../src/modules/plm/sample-flow-schedule';
import * as wd from '../../src/modules/plm/working-days';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fe = require('../../../frontend/lib/plm/sample-flow-schedule') as typeof be;

const MON_SAT = [1, 2, 3, 4, 5, 6];
const MON_FRI = [1, 2, 3, 4, 5];

// ── independent oracle: walk real days ──
const plus = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const works = (iso: string, days: number[]) => days.includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
const nextWork = (iso: string, days: number[]) => { let d = iso; while (!works(d, days)) d = plus(d, 1); return d; };
const addWork = (iso: string, n: number, days: number[]) => { let d = iso; for (let i = 0; i < n; i++) d = nextWork(plus(d, 1), days); return d; };
type L = { item: number; prev: number | null; dur: number };
function oracle(lines: L[], start: string, days: number[]) {
  const by = new Map(lines.map((l) => [l.item, l]));
  const s = new Map<number, string>();
  const st = (l: L): string => s.get(l.item) ?? (s.set(l.item, l.prev == null ? nextWork(start, days) : addWork(addWork(st(by.get(l.prev)!), by.get(l.prev)!.dur, days), 1, days)), s.get(l.item)!);
  const dates = Object.fromEntries(lines.map((l) => [l.item, [st(l), addWork(st(l), l.dur, days)]])) as Record<number, [string, string]>;
  const last = Object.values(dates).map((x) => x[1]).sort().pop()!;
  return { dates, delivery: addWork(last, 1, days) };
}
const sched = (lines: L[], start: string, days?: readonly number[]) =>
  be.computeSchedule(lines.map((l) => ({ key: `k${l.item}`, itemNo: l.item, previousOrderNo: l.prev == null ? null : String(l.prev), duration: l.dur })), start, days);
const datesOf = (r: be.ScheduleResult) => Object.fromEntries(r.tasks.map((t) => [t.itemNo, [t.start, t.end]]));

describe('Working days — the shared arithmetic', () => {
  const n = (iso: string) => be.toDayNumber(iso)!;
  test('weekdays match the real calendar; next working day and adding working days skip off-days', () => {
    for (const iso of ['1970-01-01', '2026-12-06', '2027-01-01', '2028-02-29', '1999-12-31']) assert.equal(wd.weekdayOf(n(iso)), new Date(`${iso}T00:00:00Z`).getUTCDay(), iso);
    assert.equal(be.fromDayNumber(wd.nextWorkingDay(n('2026-12-06'), MON_SAT)), '2026-12-07', 'a Sunday → Monday');
    assert.equal(be.fromDayNumber(wd.nextWorkingDay(n('2026-12-07'), MON_SAT)), '2026-12-07', 'a working day stays');
    assert.equal(be.fromDayNumber(wd.addWorkingDays(n('2026-12-05'), 1, MON_SAT)), '2026-12-07', 'Saturday + 1 working day skips Sunday');
    assert.equal(be.fromDayNumber(wd.addWorkingDays(n('2026-12-04'), 1, MON_FRI)), '2026-12-07', 'Friday + 1 (Mon–Fri) → Monday');
    assert.equal(be.fromDayNumber(wd.addWorkingDays(n('2026-12-31'), 3, MON_SAT)), '2027-01-04', 'across the year end');
    assert.equal(be.fromDayNumber(wd.addWorkingDays(n('2028-02-26'), 2, MON_SAT)), '2028-02-29', 'leap day');
    assert.equal(be.fromDayNumber(wd.addWorkingDays(n('2026-12-02'), 0, MON_SAT)), '2026-12-02');
  });
  test('calendars: parsed and defaulted (never "every day" by accident), described for display', () => {
    assert.deepEqual(wd.parseWorkingDays([6, 1, 1]), [1, 6]);
    for (const bad of [[], [7], ['1'], null, 'x', [1.5]]) assert.equal(wd.parseWorkingDays(bad), null);
    assert.deepEqual(wd.workingDaysOrDefault(undefined), [1, 2, 3, 4, 5, 6]);
    assert.equal(wd.describeWorkingDays(MON_SAT), 'Mon–Sat');
    assert.equal(wd.describeWorkingDays(MON_FRI), 'Mon–Fri');
    assert.equal(wd.describeWorkingDays([1, 3, 5]), 'Mon, Wed, Fri');
    assert.equal(wd.describeWorkingDays(wd.ALL_DAYS), 'Every day');
  });
  test('the frontend copies are the same files', () => {
    for (const f of ['working-days.ts', 'sample-flow-schedule.ts']) {
      const a = readFileSync(path.join(__dirname, '../../src/modules/plm', f), 'utf8').replace(/\r\n/g, '\n');
      const b = readFileSync(path.join(__dirname, '../../../frontend/lib/plm', f), 'utf8').replace(/\r\n/g, '\n');
      assert.equal(b, a, `frontend/lib/plm/${f} must stay identical to the backend copy`);
    }
  });
});

describe('Working days — the scheduler', () => {
  const chain8: L[] = [5, 2, 3, 0, 3, 2, 2, 1].map((dur, i) => ({ item: i + 1, prev: i ? i : null, dur }));
  test('no calendar / every day = the calendar-day rule, unchanged (300 random templates)', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 300; k++) {
      const size = 1 + Math.floor(rnd() * 20);
      const lines: L[] = Array.from({ length: size }, (_, i) => ({ item: i + 1, prev: i && rnd() < 0.7 ? 1 + Math.floor(rnd() * i) : null, dur: Math.floor(rnd() * 6) }));
      const start = plus('2026-01-01', Math.floor(rnd() * 700));
      const old = oracle(lines, start, [0, 1, 2, 3, 4, 5, 6]);
      assert.deepEqual(datesOf(sched(lines, start)), old.dates);
      assert.deepEqual(datesOf(sched(lines, start, wd.ALL_DAYS)), old.dates);
      assert.equal(sched(lines, start).deliveryDate, old.delivery);
    }
  });
  test('Mon–Sat: an 8-step chain from Wed 02 Dec 2026 skips the Sundays (6, 13, 20, 27 Dec)', () => {
    const r = sched(chain8, '2026-12-02', MON_SAT);
    const o = oracle(chain8, '2026-12-02', MON_SAT);
    assert.deepEqual(datesOf(r), o.dates);
    assert.equal(r.deliveryDate, o.delivery);
    assert.deepEqual(r.tasks.map((t) => t.start), ['2026-12-02', '2026-12-09', '2026-12-12', '2026-12-17', '2026-12-18', '2026-12-23', '2026-12-26', '2026-12-30']);
    assert.equal(r.deliveryDate, '2027-01-01', 'last end Thu 31 Dec → the next working day');
    assert.ok(r.tasks.every((t) => works(t.start!, MON_SAT) && works(t.end!, MON_SAT)) && works(r.deliveryDate!, MON_SAT), 'no date on a Sunday');
  });
  test('a Start Date on an off-day starts on the next working day; root tasks with their own start too; branches share the calendar', () => {
    const lines: L[] = [{ item: 1, prev: null, dur: 2 }, { item: 2, prev: 1, dur: 1 }, { item: 3, prev: null, dur: 4 }, { item: 4, prev: 3, dur: 0 }, { item: 5, prev: 1, dur: 3 }];
    for (const days of [MON_SAT, MON_FRI, [2, 4], [0]]) {
      const start = '2026-12-06'; // a Sunday
      assert.deepEqual(datesOf(sched(lines, start, days)), oracle(lines, start, days).dates, `calendar ${days}`);
    }
    const own = be.computeSchedule([{ key: 'a', itemNo: 1, duration: 1, start: '2026-12-13' }], '2026-12-07', MON_SAT);
    assert.equal(own.tasks[0].start, '2026-12-14', 'a root task\'s own Sunday start moves to Monday');
  });
  test('changing a Previous Order No / Duration / Start Date re-dates the affected tasks on the calendar; errors still block', () => {
    const base: L[] = [{ item: 1, prev: null, dur: 5 }, { item: 2, prev: 1, dur: 3 }, { item: 3, prev: 2, dur: 2 }, { item: 4, prev: null, dur: 1 }];
    for (const v of [base, base.map((l) => (l.item === 2 ? { ...l, prev: null } : l)), base.map((l) => (l.item === 2 ? { ...l, prev: 4 } : l)), base.map((l) => (l.item === 1 ? { ...l, dur: 9 } : l))]) {
      for (const start of ['2026-12-02', '2026-12-26', '2027-02-27']) assert.deepEqual(datesOf(sched(v, start, MON_SAT)), oracle(v, start, MON_SAT).dates);
    }
    const loop = sched([{ item: 1, prev: 2, dur: 1 }, { item: 2, prev: 1, dur: 1 }], '2026-12-02', MON_SAT);
    assert.match(loop.errors.join(' '), /Circular/);
    assert.equal(loop.deliveryDate, null);
    assert.match(sched([{ item: 1, prev: 9, dur: 1 }], '2026-12-02', MON_SAT).errors.join(' '), /Follows Item 9/);
    assert.match(be.computeSchedule([], '2026-12-02', []).errors.join(' '), /no working days/);
  });
  test('the frontend scheduler gives identical results with a calendar', () => {
    for (const days of [MON_SAT, MON_FRI, [3]]) {
      const input = chain8.map((l) => ({ key: `k${l.item}`, itemNo: l.item, previousOrderNo: l.prev == null ? null : String(l.prev), duration: l.dur }));
      assert.deepEqual(fe.computeSchedule(input, '2026-12-02', days), be.computeSchedule(input, '2026-12-02', days));
    }
  });
  test('saved tasks are ordered by their SAVED dates (no calendar involved)', () => {
    const saved = [{ itemNo: 1, previousItemNo: null, plannedStart: '2026-12-02' }, { itemNo: 2, previousItemNo: 3, plannedStart: '2026-12-20' }, { itemNo: 3, previousItemNo: null, plannedStart: '2026-12-01' }, { itemNo: 4, previousItemNo: 1, plannedStart: '2026-12-09' }];
    assert.deepEqual(be.orderSavedTasks(saved).map((t) => t.itemNo), [3, 1, 4, 2]);
  });
});

describe('Working days — the Sampling Flow uses the company\'s saved calendar', () => {
  let prisma: PrismaService;
  let ctrl: SampleFlowController;
  let calendar: CompanyCalendarService;
  const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  let seq = 0;
  const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
  type U = { id: string; companyId: string; branchId: string };
  const setup: { A?: U; B?: U; tplA?: string; tplB?: string; deptA?: string; deptB?: string; st?: string; lines?: string[] } = {};

  before(async () => {
    prisma = new PrismaService();
    const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assertSafeTestDatabase(db);
    assert.notEqual(db, DEV_DATABASE_NAME);
    calendar = new CompanyCalendarService(prisma);
    const defs = new PlmDefinitionsService(prisma);
    const ops = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
    ctrl = new SampleFlowController(new SampleFlowService(prisma, defs, ops, calendar));
    const mk = async (): Promise<U> => {
      const companyId = (await prisma.company.create({ data: { name: uniq('Co') } })).id;
      const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
      return { id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId };
    };
    setup.A = await mk(); setup.B = await mk();
    setup.st = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
    const tpl = async (u: U) => {
      const dept = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Dev', branchId: u.branchId } })).id;
      const t: any = await defs.createTemplate({ code: uniq('T'), name: 'Chain', type: 'style-card', structure: {}, departmentId: dept, isActive: true } as any, u.id, u.branchId);
      await defs.upsertTemplateLines(t.id, chain.map((l, i) => ({ sequence: i, previousOrderNo: l.prev == null ? null : String(l.prev), sampleTypeId: i ? null : setup.st, processId: null, activityTypeId: null,
        mandatory: false, selectSampleType: false, duration: l.dur, resourceEmployeeId: null, quantity: null, explanation: `step ${i + 1}`, specialCode: null, inUse: true })) as any);
      return { t: t.id as string, dept };
    };
    const a = await tpl(setup.A); setup.tplA = a.t; setup.deptA = a.dept;
    const b = await tpl(setup.B); setup.tplB = b.t; setup.deptB = b.dept;
    setup.lines = (await prisma.plmTemplateLine.findMany({ where: { templateId: setup.tplA }, orderBy: { sequence: 'asc' } })).map((l) => l.id);
    await calendar.setWorkingDays(setup.B.companyId, MON_FRI); // company B: Monday–Friday; company A: the default (Mon–Sat)
  });
  after(async () => { await prisma.$disconnect(); });
  const chain: L[] = [{ item: 1, prev: null, dur: 5 }, { item: 2, prev: 1, dur: 2 }, { item: 3, prev: 2, dur: 3 }, { item: 4, prev: null, dur: 4 }, { item: 5, prev: 3, dur: 1 }];
  const card = async (u: U, dept: string) => (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: setup.st!, title: 'C', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId: dept, branchId: u.branchId, createdBy: u.id } })).id;
  let keyN = 0;
  const confirm = (u: U, cardId: string, tplId: string, extra: any = {}) =>
    ctrl.createFlow(cardId, { requestKey: `wd-${RUN}-${++keyN}`, templateId: tplId, sampleTypeIds: [setup.st!], startDate: '2026-12-05', sampleQuantity: 1, colorwayId: 'CW-1', ...extra }, u) as Promise<any>;
  const byItem = (f: any) => Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, [t.plannedStart, t.plannedEnd]]));

  test('Start Sampling Flow gives the grid the company\'s calendar; Confirm schedules with it; each company its own', async () => {
    const { A, B } = setup as Required<typeof setup>;
    const cA = await card(A, setup.deptA!);
    assert.deepEqual(((await ctrl.templateForFlow(cA, setup.tplA!, A)) as any).workingDays, MON_SAT, 'company A has no saved setting → the default');
    const fA = await confirm(A, cA, setup.tplA!);
    const oA = oracle(chain, '2026-12-05', MON_SAT);
    assert.deepEqual(byItem(fA), oA.dates);
    assert.equal(fA.deliveryDate, oA.delivery);
    const cB = await card(B, setup.deptB!);
    assert.deepEqual(((await ctrl.templateForFlow(cB, setup.tplB!, B)) as any).workingDays, MON_FRI);
    const fB = await confirm(B, cB, setup.tplB!);
    assert.deepEqual(byItem(fB), oracle(chain, '2026-12-05', MON_FRI).dates, 'Saturday 05 Dec is an off-day for B: it starts Monday 07 Dec');
    assert.notDeepEqual(byItem(fA), byItem(fB));
    // The browser's preview with the calendar it was given = what Confirm saved.
    const input = chain.map((l, i) => ({ key: setup.lines![i], itemNo: l.item, previousOrderNo: l.prev == null ? null : String(l.prev), duration: l.dur }));
    const preview = fe.computeSchedule(input, '2026-12-05', MON_SAT);
    assert.deepEqual(Object.fromEntries(preview.tasks.map((t) => [t.itemNo, [t.start, t.end]])), byItem(fA));
    assert.equal(preview.deliveryDate, fA.deliveryDate);
  });

  test('a saved flow keeps its dates when the company\'s calendar changes (reopen reads them; nothing is rewritten); Revise uses the new calendar and keeps the old version', async () => {
    const { A } = setup as Required<typeof setup>;
    const c = await card(A, setup.deptA!);
    const f = await confirm(A, c, setup.tplA!, { tasks: [{ key: setup.lines![1], previousOrderNo: null }] });
    const savedRows = JSON.stringify(await prisma.sampleFlowTask.findMany({ where: { flowId: f.id }, orderBy: { itemNo: 'asc' } }));
    await calendar.setWorkingDays(A.companyId, [1, 3, 5]);
    try {
      const reopened: any = await ctrl.getCardFlow(c, A);
      assert.deepEqual(byItem(reopened.flow), byItem(f), 'shown as saved');
      assert.deepEqual(reopened.flow.tasks.map((t: any) => t.itemNo), f.tasks.map((t: any) => t.itemNo), 'same execution order');
      assert.equal(JSON.stringify(await prisma.sampleFlowTask.findMany({ where: { flowId: f.id }, orderBy: { itemNo: 'asc' } })), savedRows, 'nothing rewritten');
      const v2: any = await ctrl.createFlow(c, { requestKey: `wd-${RUN}-rev`, templateId: setup.tplA!, sampleTypeIds: [setup.st!], startDate: '2026-12-05', sampleQuantity: 1, colorwayId: 'CW-1', previousFlowId: f.id, tasks: [{ key: setup.lines![1], previousOrderNo: null }] }, A);
      const edited = chain.map((l) => (l.item === 2 ? { ...l, prev: null } : l));
      assert.deepEqual(byItem(v2), oracle(edited, '2026-12-05', [1, 3, 5]).dates, 'the revision uses the current calendar');
      assert.equal(v2.version, 2);
      assert.equal((await prisma.sampleFlow.findUniqueOrThrow({ where: { id: f.id } })).status, 'revised', 'the old version is kept');
      assert.equal(JSON.stringify(await prisma.sampleFlowTask.findMany({ where: { flowId: f.id }, orderBy: { itemNo: 'asc' } })), savedRows, 'its tasks untouched');
    } finally {
      await calendar.setWorkingDays(A.companyId, MON_SAT);
    }
  });

  test('invalid dependencies are still refused on a calendar, and write nothing', async () => {
    const { A } = setup as Required<typeof setup>;
    const c = await card(A, setup.deptA!);
    await assert.rejects(confirm(A, c, setup.tplA!, { tasks: [{ key: setup.lines![0], previousOrderNo: '3' }] }), /Circular Previous Order No/);
    await assert.rejects(confirm(A, c, setup.tplA!, { tasks: [{ key: setup.lines![0], previousOrderNo: '9' }] }), /Follows Item 9/);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 0);
  });
});
