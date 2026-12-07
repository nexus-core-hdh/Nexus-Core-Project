// Sampling Flow with GENERATED PLM Templates (not the SFTEST rows): any number of Detail rows, several Sample Types,
// independent branches, forward references (a row following a LATER row), cross-type dependencies, an excluded
// predecessor, and a template edited after creation then duplicated — through the REAL PlmDefinitionsService +
// SampleFlowController on the throwaway test database. Expected dates come from an independent oracle of the
// agreed rule (dependent start = predecessor start + its duration + 1; end = start + duration; Delivery = last
// end + 1), not from the scheduler under test.
// Run: npm run test:sample-flow
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { ALL_DAYS } from '../../src/modules/plm/working-days';
import { SampleFlowController } from '../../src/modules/plm/sample-flow.controller';
import * as backendSchedule from '../../src/modules/plm/sample-flow-schedule';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const frontendSchedule = require('../../../frontend/lib/plm/sample-flow-schedule') as typeof backendSchedule;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const itemNos = require('../../../frontend/lib/plm/template-item-numbers') as typeof import('../../../frontend/lib/plm/template-item-numbers');

let prisma: PrismaService;
let defs: PlmDefinitionsService;
let ctrl: SampleFlowController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
type U = { id: string; companyId: string; branchId: string };
let A: U;
let dept: string;
let T: Record<'x' | 'y' | 'z', string>;
const START = '2026-03-27'; // crosses a month end within the schedule

// ── independent oracle of the agreed rule ──
const DAY = 86_400_000;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
type OLine = { item: number; prev: number | null; dur: number };
function oracle(lines: OLine[], start: string) {
  const by = new Map(lines.map((l) => [l.item, l]));
  const s = new Map<number, string>();
  const startOf = (l: OLine): string => {
    if (s.has(l.item)) return s.get(l.item)!;
    const v = l.prev == null ? start : addDays(startOf(by.get(l.prev)!), by.get(l.prev)!.dur + 1);
    s.set(l.item, v);
    return v;
  };
  const out = Object.fromEntries(lines.map((l) => [l.item, [startOf(l), addDays(startOf(l), l.dur)]]));
  const last = Object.values(out).map((x) => x[1]).sort().slice(-1)[0];
  return { dates: out as Record<number, [string, string]>, delivery: addDays(last, 1) };
}

let keyN = 0;
const confirm = (cardId: string, templateId: string, sampleTypeIds: string[], extra: any = {}) =>
  ctrl.createFlow(cardId, { requestKey: `gen-${RUN}-${++keyN}`, templateId, sampleTypeIds, startDate: START, sampleQuantity: 1, colorwayId: 'CW-1', ...extra }, A) as Promise<any>;
const card = async () => (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: T.x, title: 'Gen', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId: dept, branchId: A.branchId, createdBy: A.id } })).id;
let procN = 0;
const proc = async () => (await prisma.processCard.create({ data: { code: uniq('P'), name: `Process ${++procN}` } })).id;
/** Creates a template through the real service (header + Detail rows, Item No = row position). */
async function makeTemplate(rows: { type: string | null; prev: number | null; dur: number; mandatory?: boolean }[]) {
  const t: any = await defs.createTemplate({ code: uniq('G'), name: 'Generated', type: 'style-card', structure: {}, departmentId: dept, isActive: true } as any, A.id, A.branchId);
  const processIds = await Promise.all(rows.map(() => proc()));
  await defs.upsertTemplateLines(t.id, rows.map((r, i) => ({
    sequence: i, previousOrderNo: r.prev == null ? null : String(r.prev), sampleTypeId: r.type, processId: processIds[i], activityTypeId: null,
    mandatory: !!r.mandatory, selectSampleType: false, duration: r.dur, resourceEmployeeId: null, quantity: null, explanation: `row ${i + 1}`, specialCode: null, inUse: true,
  })) as any);
  return t.id as string;
}
const linesOf = async (templateId: string) => prisma.plmTemplateLine.findMany({ where: { templateId }, orderBy: { sequence: 'asc' } });
const byItem = (f: any) => Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, [t.plannedStart, t.plannedEnd]]));

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  defs = new PlmDefinitionsService(prisma);
  const ops = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
  ctrl = new SampleFlowController(new SampleFlowService(prisma, defs, ops, new CompanyCalendarService(prisma)));
  const companyId = (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  // Calendar-day baseline (every day working); the company Working Days tests below use their own companies.
  await new CompanyCalendarService(prisma).setWorkingDays(companyId, [...ALL_DAYS]);
  const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  A = { id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId };
  dept = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId } })).id;
  const st = async (name: string, sequence: number) => (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name, sequence } })).id;
  T = { x: await st('Type X', 1), y: await st('Type Y', 2), z: await st('Type Z', 3) };
});
after(async () => { await prisma.$disconnect(); });

describe('Sampling Flow — generated templates', () => {
  test('A: a small one-type chain', async () => {
    const rows = [{ type: T.x, prev: null, dur: 4 }, { type: T.x, prev: 1, dur: 2 }, { type: T.x, prev: 2, dur: 0 }];
    const tplId = await makeTemplate(rows);
    const f = await confirm(await card(), tplId, [T.x]);
    const o = oracle(rows.map((r, i) => ({ item: i + 1, prev: r.prev, dur: r.dur })), START);
    assert.deepEqual(byItem(f), o.dates);
    assert.equal(f.deliveryDate, o.delivery);
  });

  // B: 24 rows, 3 roots, 3 branches built in a shuffled order, so many rows follow a LATER row (display order ≠ dependency order).
  const N = 24;
  const roots = [5, 12, 20];
  const visit = Array.from({ length: N }, (_, i) => i + 1).filter((i) => !roots.includes(i)).sort((a, b) => ((a * 7) % N) - ((b * 7) % N) || a - b);
  const tail = [...roots];
  const prevB = new Map<number, number | null>(roots.map((r) => [r, null]));
  visit.forEach((item, k) => { prevB.set(item, tail[k % 3]); tail[k % 3] = item; });
  const rowsB = Array.from({ length: N }, (_, i) => ({ prev: prevB.get(i + 1)!, dur: (i * 5) % 7 }));
  let tplB: string;

  test('B: 24 rows, several roots and branches, forward references — every row once, in template order, dated by the rule', async () => {
    assert.ok(rowsB.some((r, i) => r.prev != null && r.prev > i + 1), 'the fixture has rows that follow a later row');
    tplB = await makeTemplate(rowsB.map((r) => ({ ...r, type: T.x })));
    const detail: any = await ctrl.templateForFlow(await card(), tplB, A);
    assert.deepEqual(detail.lines.map((l: any) => [l.itemNo, l.previousOrderNo]), rowsB.map((r, i) => [i + 1, r.prev == null ? null : String(r.prev)]), 'the template endpoint gives the rows in their saved order with their own Previous Order No');
    const c = await card();
    const f = await confirm(c, tplB, [T.x]);
    assert.equal(f.tasks.length, N);
    assert.deepEqual(f.tasks.map((t: any) => t.itemNo).sort((a: number, b: number) => a - b), Array.from({ length: N }, (_, i) => i + 1), 'each row exactly once');
    const o = oracle(rowsB.map((r, i) => ({ item: i + 1, prev: r.prev, dur: r.dur })), START);
    assert.deepEqual(byItem(f), o.dates);
    assert.equal(f.deliveryDate, o.delivery);
    // Reopen: the same tasks and dates; a repeated Confirm (same request key) creates nothing new.
    const again: any = await ctrl.getCardFlow(c, A);
    assert.deepEqual(byItem(again.flow), o.dates);
    const before = await prisma.sampleFlowTask.count();
    const replay = await ctrl.createFlow(c, { requestKey: `gen-${RUN}-${keyN}`, templateId: tplB, sampleTypeIds: [T.x], startDate: START, sampleQuantity: 1, colorwayId: 'CW-1' }, A) as any;
    assert.equal(replay.id, f.id);
    assert.equal(await prisma.sampleFlowTask.count(), before);
  });

  test('B: a user-edited Previous Order No re-dates only that branch (backend = frontend scheduler); a loop / unknown item is refused and writes nothing', async () => {
    const lines = await linesOf(tplB);
    const moved = 24; // follow root 5 instead of its own branch
    const f = await confirm(await card(), tplB, [T.x], { tasks: [{ key: lines[moved - 1].id, previousOrderNo: '5' }] });
    const edited = rowsB.map((r, i) => ({ item: i + 1, prev: i + 1 === moved ? 5 : r.prev, dur: r.dur }));
    const o = oracle(edited, START);
    assert.deepEqual(byItem(f), o.dates);
    const input = edited.map((l) => ({ key: `k${l.item}`, itemNo: l.item, previousOrderNo: l.prev == null ? null : String(l.prev), duration: l.dur }));
    assert.deepEqual(frontendSchedule.computeSchedule(input, START), backendSchedule.computeSchedule(input, START), 'the browser preview computes the same');
    const c = await card();
    const loopFrom = rowsB.findIndex((r) => r.prev != null) + 1; // a dependent row; make its predecessor's root follow it
    let root = loopFrom; while (rowsB[root - 1].prev != null) root = rowsB[root - 1].prev!;
    await assert.rejects(confirm(c, tplB, [T.x], { tasks: [{ key: lines[root - 1].id, previousOrderNo: String(loopFrom) }] }), /Circular Previous Order No/);
    await assert.rejects(confirm(c, tplB, [T.x], { tasks: [{ key: lines[0].id, previousOrderNo: String(N + 5) }] }), new RegExp(`Follows Item ${N + 5}, which is not part of this flow`));
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 0);
  });

  // C: three Sample Types + untyped rows, cross-type dependencies; Item 8 (untyped) follows a Y row.
  const rowsC = [
    { type: 'x', prev: null, dur: 2 }, { type: 'x', prev: 1, dur: 3 }, { type: 'y', prev: 1, dur: 1 }, { type: 'y', prev: null, dur: 2 },
    { type: null, prev: 2, dur: 1 }, { type: 'z', prev: null, dur: 4 }, { type: 'z', prev: 6, dur: 1 }, { type: null, prev: 4, dur: 2 },
    { type: 'y', prev: 4, dur: 2 }, { type: 'x', prev: 9, dur: 1 },
  ];
  let tplC: string;
  const typed = () => rowsC.map((r) => ({ ...r, type: r.type ? T[r.type as 'x'] : null }));
  const pick = (types: string[]) => rowsC.map((r, i) => ({ ...r, item: i + 1 })).filter((r) => r.type == null || types.includes(r.type));

  test('C: several Sample Types — each selection gets its rows (+ untyped) once, cross-type dependencies dated; an excluded predecessor is refused, never made a root', async () => {
    tplC = await makeTemplate(typed());
    const detail: any = await ctrl.templateForFlow(await card(), tplC, A);
    assert.deepEqual(detail.sampleTypes.map((t: any) => t.name).sort(), ['Type X', 'Type Y', 'Type Z']);
    for (const sel of [['x', 'y'], ['x', 'y', 'z']]) {
      const f = await confirm(await card(), tplC, sel.map((s) => T[s as 'x']));
      const want = pick(sel);
      assert.deepEqual(f.tasks.map((t: any) => t.itemNo).sort((a: number, b: number) => a - b), want.map((r) => r.item), `selection ${sel}`);
      const o = oracle(want.map((r) => ({ item: r.item, prev: r.prev, dur: r.dur })), START);
      assert.deepEqual(byItem(f), o.dates, `selection ${sel}`);
      assert.equal(f.deliveryDate, o.delivery);
    }
    const c = await card();
    await assert.rejects(confirm(c, tplC, [T.x, T.z]), /Item 8: Follows Item 4, which is not part of this flow/);
    await assert.rejects(confirm(c, tplC, [T.z]), /Item 5: Follows Item 2, which is not part of this flow/);
    assert.equal(await prisma.sampleFlow.count({ where: { sampleCardId: c } }), 0, 'nothing saved');
  });

  test('D: a template edited after creation (row inserted in the middle, a Duration and a Previous Order No changed, a row removed) and then duplicated', async () => {
    const original = [{ type: T.y, prev: null, dur: 2 }, { type: T.y, prev: 1, dur: 3 }, { type: T.y, prev: 2, dur: 1 }, { type: T.y, prev: 3, dur: 2 }];
    const tplD = await makeTemplate(original);
    // The template form's edits, with its own Item No bookkeeping (lib/plm/template-item-numbers.ts):
    let prevs = original.map((r) => (r.prev == null ? '' : String(r.prev)));
    let durs = original.map((r) => r.dur);
    // Copy Line on Item 1 → the copy becomes Item 2; old Items 2–4 become 3–5 and their followers move with them.
    prevs = itemNos.remapPreviousOrderNos([prevs[0], prevs[0], ...prevs.slice(1)], itemNos.afterInsert(2));
    durs = [durs[0], 5, ...durs.slice(1)];
    assert.deepEqual(prevs, ['', '', '1', '3', '4'], 'Sew still follows Garment dyeing (now Item 3), Pack still follows Sew');
    durs[3] = 6; // edit a Duration (Item 4)
    prevs[4] = '2'; // Item 5 now follows the new Item 2
    // Remove Item 1? Items 3 follows it → the form refuses. Remove Item 4 instead (nothing follows it any more).
    assert.deepEqual(itemNos.followersOf(prevs, 1), [3]);
    assert.deepEqual(itemNos.followersOf(prevs, 4), []);
    prevs = itemNos.remapPreviousOrderNos(prevs.filter((_, i) => i !== 3), itemNos.afterRemove(4));
    durs = durs.filter((_, i) => i !== 3);
    assert.deepEqual(prevs, ['', '', '1', '2']);
    await defs.upsertTemplateLines(tplD, prevs.map((p, i) => ({
      sequence: i, previousOrderNo: p || null, sampleTypeId: T.y, processId: null, activityTypeId: null, mandatory: false, selectSampleType: false,
      duration: durs[i], resourceEmployeeId: null, quantity: null, explanation: `row ${i + 1}`, specialCode: null, inUse: true,
    })) as any);
    const copy: any = await defs.duplicateTemplate(tplD, A.id);
    assert.deepEqual(copy.lines.map((l: any) => l.previousOrderNo), [null, null, '1', '2'], 'the duplicate keeps the edited dependencies');
    const before = JSON.stringify(await linesOf(copy.id));
    const f = await confirm(await card(), copy.id, [T.y]);
    const o = oracle(prevs.map((p, i) => ({ item: i + 1, prev: p ? Number(p) : null, dur: durs[i] })), START);
    assert.deepEqual(byItem(f), o.dates);
    assert.equal(f.deliveryDate, o.delivery);
    assert.equal(JSON.stringify(await linesOf(copy.id)), before, 'running a flow never changes its template');
  });

  test('the form\'s Item No bookkeeping: empty rows dropped on save renumber their followers; a row following an empty row is refused', () => {
    assert.deepEqual(itemNos.compactPreviousOrderNos(['', '', '1', '3', 'x'], [true, false, true, true, true]), { ok: true, values: ['', '1', '2', 'x'] });
    assert.deepEqual(itemNos.compactPreviousOrderNos(['', '', '2'], [true, false, true]), { ok: false, item: 3, follows: 2 });
    assert.deepEqual(itemNos.remapPreviousOrderNos(['', '7', '99', 'abc'], itemNos.afterInsert(3)), ['', '8', '100', 'abc']);
  });
});

// ── Automatic default dependencies (frontend/lib/plm/template-default-dependencies.ts) ──
// eslint-disable-next-line @typescript-eslint/no-var-requires
const defaults = require('../../../frontend/lib/plm/template-default-dependencies') as typeof import('../../../frontend/lib/plm/template-default-dependencies');
const autoRows = (types: (string | null)[], extra: Record<number, Partial<{ previousOrderNo: string; auto: boolean; usable: boolean }>> = {}) =>
  types.map((t, i) => ({ sampleTypeId: t, previousOrderNo: '', auto: true, usable: true, ...(extra[i + 1] || {}) }));
const prevsOf = (rows: { previousOrderNo: string }[]) => rows.map((r) => r.previousOrderNo);

describe('Sampling Flow — automatic default dependencies for new template rows', () => {
  test('eight "All" rows default to a sequential Item No chain; a single concrete Sample Type joins that chain', () => {
    assert.deepEqual(prevsOf(defaults.applyAutoDependencies(autoRows(Array(8).fill(null)))), ['', '1', '2', '3', '4', '5', '6', '7']);
    // The user's screenshot shape (row 1 typed, rows 2–8 "All"): with ONE concrete type every flow selects it, so it chains too.
    assert.deepEqual(prevsOf(defaults.applyAutoDependencies(autoRows(['p', null, null, null, null, null, null, null]))), ['', '1', '2', '3', '4', '5', '6', '7']);
  });

  test('several Sample Types: one branch per type (its first row starts independently), "All" rows joining every branch; an "All" row after several types gets no guessed predecessor', () => {
    const rows = defaults.applyAutoDependencies(autoRows(['p', 'p', 'f', 'f', null, 'p', 's', 'f', null]));
    // Items 6 (P), 7 (S), 8 (F) and 9 (All) follow Item 5: an "All" row is in every flow, so any branch may follow it.
    assert.deepEqual(prevsOf(rows), ['', '1', '', '3', '', '5', '5', '5', '5']);
    // Item 5 ("All") follows nothing: rows of two types come before it — the hint explains why.
    assert.match(defaults.defaultNote(rows, 4)!, /rows of several Sample Types come before it/);
    assert.equal(defaults.defaultNote(rows, 0), null, 'a first row needs no hint');
  });

  test('explicit values always win; an explicitly cleared value (an intended independent start) stays blank; unusable rows are never predecessors', () => {
    const rows = defaults.applyAutoDependencies(autoRows([null, null, null, null, null], {
      3: { previousOrderNo: '1', auto: false }, // explicit
      4: { previousOrderNo: '', auto: false }, // explicitly cleared → independent
      2: { usable: false }, // empty / not In Use
    }));
    assert.deepEqual(prevsOf(rows), ['', '1', '1', '', '4']);
    assert.deepEqual(prevsOf(rows), prevsOf(defaults.applyAutoDependencies(rows)), 'stable: recomputing changes nothing');
  });

  test('changing a Sample Type recomputes automatic rows only, and never into another branch', () => {
    const before = defaults.applyAutoDependencies(autoRows(['p', 'p', 'p'], { 3: { previousOrderNo: '2', auto: false } }));
    assert.deepEqual(prevsOf(before), ['', '1', '2']);
    const changed = defaults.applyAutoDependencies(before.map((r, i) => (i === 1 ? { ...r, sampleTypeId: 'f' } : r)));
    assert.deepEqual(prevsOf(changed), ['', '', '2'], 'Item 2 (now Fit) no longer follows the Proto row; Item 3 keeps its explicit value');
    const warn = defaults.dependencyWarnings(changed, (id) => id.toUpperCase());
    assert.match(warn.get(2)!, /Item 3 \(P\) follows Item 2 \(F\)/, 'the explicit cross-type value is flagged, not rewritten');
  });

  test('Fill Prev Order No fills blank rows only (an explicit user action), never an existing value', () => {
    const saved = autoRows([null, null, 'p', 'p', null], { 1: { auto: false }, 2: { auto: false }, 3: { auto: false }, 4: { previousOrderNo: '1', auto: false }, 5: { auto: false } });
    const { rows, filled } = defaults.fillBlankDependencies(saved);
    assert.deepEqual(filled, [2, 3, 5]);
    assert.deepEqual(prevsOf(rows), ['', '1', '2', '1', '4'], 'one concrete type: every flow has it, so the nearest row of any type');
    assert.ok(rows.every((r) => !r.auto));
  });

  test('property: for 300 random templates, the defaults never make ANY Sample Type selection fail, and every non-first row of a branch gets a predecessor', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let n = 0; n < 300; n++) {
      const size = 1 + Math.floor(rnd() * 25);
      const pool = ['a', 'b', 'c', 'd'].slice(0, 1 + Math.floor(rnd() * 4));
      const types = Array.from({ length: size }, () => (rnd() < 0.35 ? null : pool[Math.floor(rnd() * pool.length)]));
      const rows = defaults.applyAutoDependencies(autoRows(types));
      const concrete = [...new Set(types.filter(Boolean))] as string[];
      const selections = concrete.length ? Array.from({ length: (1 << concrete.length) - 1 }, (_, m) => concrete.filter((_, b) => (m + 1) & (1 << b))) : [[]];
      for (const sel of selections) {
        const included = rows.map((r, i) => ({ ...r, item: i + 1 })).filter((r) => !r.sampleTypeId || sel.includes(r.sampleTypeId));
        const res = backendSchedule.computeSchedule(included.map((r) => ({ key: `k${r.item}`, itemNo: r.item, previousOrderNo: r.previousOrderNo, duration: 1 })), START);
        assert.deepEqual(res.errors, [], `template ${JSON.stringify(types)} selection ${sel}`);
      }
      // A typed row with an earlier row of its own type or "All" always gets one (no silent extra roots).
      rows.forEach((r, i) => {
        if (r.sampleTypeId && types.slice(0, i).some((t) => t === r.sampleTypeId || t === null)) assert.notEqual(r.previousOrderNo, '', `row ${i + 1} of ${JSON.stringify(types)}`);
      });
    }
  });

  test('a new template saved with the defaults (8 "All" rows) runs as a dated chain on the server; the frontend preview agrees', async () => {
    const durs = [5, 2, 3, 0, 3, 2, 2, 1];
    const prev = prevsOf(defaults.applyAutoDependencies(autoRows(Array(8).fill(null))));
    // Row 1 carries the template's one Sample Type (a flow needs one to select); rows 2–8 are "All".
    const tpl2 = await makeTemplate([{ type: T.x, prev: null, dur: durs[0] }, ...durs.slice(1).map((d, i) => ({ type: null, prev: Number(prev[i + 1]), dur: d }))]);
    const flow = await confirm(await card(), tpl2, [T.x]);
    const o = oracle(durs.map((d, i) => ({ item: i + 1, prev: prev[i] ? Number(prev[i]) : null, dur: d })), START);
    assert.deepEqual(byItem(flow), o.dates);
    assert.equal(flow.deliveryDate, o.delivery);
    assert.equal(new Set(Object.values(o.dates).map((x) => x[0])).size, 8, 'eight different Start Dates');
    const input = durs.map((d, i) => ({ key: `k${i + 1}`, itemNo: i + 1, previousOrderNo: prev[i] || null, duration: d }));
    assert.deepEqual(frontendSchedule.computeSchedule(input, START), backendSchedule.computeSchedule(input, START));
  });
});

describe('Sampling Flow — a new template with automatic defaults, end to end', () => {
  test('defaults → Save → reopen → Start Sampling Flow → Confirm → Duplicate keep the chain; an explicitly cleared P stays an independent start', async () => {
    // One concrete type on row 1, six "All" rows; row 6's automatic value is cleared by the user (independent start).
    const types = [T.y, null, null, null, null, null, null];
    const auto = defaults.applyAutoDependencies(autoRows(types));
    const edited = auto.map((r, i) => (i === 5 ? { ...r, previousOrderNo: '', auto: false } : r));
    const shown = defaults.applyAutoDependencies(edited);
    assert.deepEqual(prevsOf(shown), ['', '1', '2', '3', '4', '', '6'], 'Item 7 follows the cleared Item 6; Item 6 stays blank');
    const durs = [3, 1, 0, 2, 4, 1, 2];
    const tplId = await makeTemplate(types.map((t, i) => ({ type: t, prev: shown[i].previousOrderNo ? Number(shown[i].previousOrderNo) : null, dur: durs[i] })));
    // Reopen (what the form loads) and the Start Sampling Flow load both carry the saved values.
    assert.deepEqual((await defs.getTemplate(tplId) as any).lines.map((l: any) => l.previousOrderNo), [null, '1', '2', '3', '4', null, '6']);
    const c = await card();
    const detail: any = await ctrl.templateForFlow(c, tplId, A);
    assert.deepEqual(detail.lines.map((l: any) => [l.itemNo, l.previousOrderNo]), [[1, null], [2, '1'], [3, '2'], [4, '3'], [5, '4'], [6, null], [7, '6']]);
    const f = await confirm(c, tplId, [T.y]);
    const o = oracle(durs.map((d, i) => ({ item: i + 1, prev: shown[i].previousOrderNo ? Number(shown[i].previousOrderNo) : null, dur: d })), START);
    assert.deepEqual(byItem(f), o.dates);
    assert.equal(byItem(f)[6][0], START, 'the cleared row starts on the Start Date');
    assert.equal(f.deliveryDate, o.delivery);
    const copy: any = await defs.duplicateTemplate(tplId, A.id);
    assert.deepEqual(copy.lines.map((l: any) => l.previousOrderNo), [null, '1', '2', '3', '4', null, '6']);
  });
});
