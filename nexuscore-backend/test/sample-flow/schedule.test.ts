// Sampling Flow scheduling rules (src/modules/plm/sample-flow-schedule.ts) — pure, no database — and parity with
// the frontend's copy (frontend/lib/plm/sample-flow-schedule.ts), which the Request Tasks grid uses live.
// Rules confirmed by the user 2026-12-01: dependent start = predecessor start + duration + 1; end = start +
// duration; Delivery Date = last end + 1; calendar days, no weekend / holiday calendar yet.
// Run: npm run test:sample-flow
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import * as backend from '../../src/modules/plm/sample-flow-schedule';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const frontend = require('../../../frontend/lib/plm/sample-flow-schedule') as typeof backend;

const { computeSchedule } = backend;
const t = (itemNo: number, previousOrderNo: string | null, duration: number | null, start?: string) => ({ key: `k${itemNo}`, itemNo, previousOrderNo, duration, start });
const dates = (r: backend.ScheduleResult) => Object.fromEntries(r.tasks.map((x) => [x.itemNo, x.start]));

describe('Sampling Flow schedule', () => {
  test('a chain (the reference screenshot\'s first rows, without its Sunday shift): next start = previous start + duration + 1', () => {
    const r = computeSchedule([t(2, null, 5), t(3, '2', 5), t(4, '3', 5), t(5, '4', 3), t(6, '5', 4)], '2026-12-01');
    assert.deepEqual(r.errors, []);
    assert.deepEqual(dates(r), { 2: '2026-12-01', 3: '2026-12-07', 4: '2026-12-13', 5: '2026-12-19', 6: '2026-12-23' });
    assert.equal(r.tasks.find((x) => x.itemNo === 6)!.end, '2026-12-27');
    assert.equal(r.deliveryDate, '2026-12-28', 'the day after the last task ends');
  });

  test('order follows the dependencies, not the row order; two tasks after the same predecessor start the same day', () => {
    const r = computeSchedule([t(1, '3', 2), t(2, '3', 4), t(3, null, 1), t(4, '2', 0)], '2026-01-30');
    assert.deepEqual(r.tasks.map((x) => x.itemNo), [3, 1, 2, 4]);
    assert.deepEqual(dates(r), { 3: '2026-01-30', 1: '2026-02-01', 2: '2026-02-01', 4: '2026-02-06' });
    assert.equal(r.deliveryDate, '2026-02-07', 'max(end)+1 over every branch (item 4 ends 02-06, item 1 ends 02-03)');
  });

  test('changing the Start Date or a Duration moves every later task; a root task can have its own start', () => {
    const base = [t(1, null, 3), t(2, '1', 2), t(3, '2', 1), t(4, null, 1)];
    assert.deepEqual(dates(computeSchedule(base, '2026-03-01')), { 1: '2026-03-01', 2: '2026-03-05', 3: '2026-03-08', 4: '2026-03-01' });
    assert.deepEqual(dates(computeSchedule(base, '2026-03-10')), { 1: '2026-03-10', 2: '2026-03-14', 3: '2026-03-17', 4: '2026-03-10' });
    const longer = base.map((x) => (x.itemNo === 2 ? { ...x, duration: 7 } : x));
    assert.deepEqual(dates(computeSchedule(longer, '2026-03-01')), { 1: '2026-03-01', 2: '2026-03-05', 3: '2026-03-13', 4: '2026-03-01' });
    const ownStart = base.map((x) => (x.itemNo === 4 ? { ...x, start: '2026-03-20' } : x));
    assert.equal(dates(computeSchedule(ownStart, '2026-03-01'))[4], '2026-03-20');
  });

  test('month / year ends and leap days are calendar-exact (no time-zone drift, no off-by-one)', () => {
    const r = computeSchedule([t(1, null, 1), t(2, '1', 0), t(3, '2', 365)], '2028-02-27');
    assert.deepEqual(dates(r), { 1: '2028-02-27', 2: '2028-02-29', 3: '2028-03-01' });
    assert.equal(r.deliveryDate, '2029-03-02');
  });

  test('a missing predecessor, an unknown Previous Order No, a missing Duration and an invalid start give errors — never invented dates', () => {
    const r = computeSchedule([t(1, null, null), t(2, '1', 2), t(3, '9', 1), t(4, 'A1', 1), t(5, null, 1, '2026-02-30')], '2026-05-01');
    const by = Object.fromEntries(r.tasks.map((x) => [x.itemNo, x]));
    assert.equal(by[1].start, '2026-05-01'); assert.equal(by[1].end, null); assert.match(by[1].error!, /Duration/);
    assert.equal(by[2].start, null); assert.match(by[2].error!, /Waiting for Item 1/);
    assert.equal(by[3].start, null); assert.match(by[3].error!, /Item 9, which is not part of this flow/);
    assert.match(by[4].error!, /"A1" is not an Item No/);
    assert.equal(by[5].start, null); assert.match(by[5].error!, /not a valid date/);
    assert.equal(r.deliveryDate, null);
    assert.ok(r.errors.length >= 5);
  });

  test('circular dependencies are reported (no infinite loop); unrelated tasks still get dates', () => {
    const r = computeSchedule([t(1, '3', 1), t(2, '1', 1), t(3, '2', 1), t(4, null, 2), t(5, '5', 1)], '2026-06-01');
    assert.ok(r.errors.some((e) => /Circular Previous Order No between Items 1, 2, 3/.test(e)));
    assert.equal(dates(r)[4], '2026-06-01');
    assert.match(r.tasks.find((x) => x.itemNo === 5)!.error!, /cannot follow itself/);
    assert.equal(r.deliveryDate, null);
    assert.equal(r.tasks.length, 5);
  });

  test('changing or clearing a Previous Order No re-dates that task and everything after it; other branches stay put', () => {
    // 1 (5 d) → 2 (3 d) → 3 (2 d); 4 (1 d) is an unrelated root; 5 also follows 1.
    const base = [t(1, null, 5), t(2, '1', 3), t(3, '2', 2), t(4, null, 1), t(5, '1', 1)];
    const r0 = computeSchedule(base, '2026-02-12');
    assert.deepEqual(dates(r0), { 1: '2026-02-12', 2: '2026-02-18', 3: '2026-02-22', 4: '2026-02-12', 5: '2026-02-18' });
    assert.equal(r0.deliveryDate, '2026-02-25');
    // Item 2 loses its Previous Order No: a root again (the Start Date), and Item 3 follows it.
    const r1 = computeSchedule(base.map((x) => (x.itemNo === 2 ? { ...x, previousOrderNo: '' } : x)), '2026-02-12');
    assert.deepEqual(r1.errors, []);
    assert.deepEqual(dates(r1), { 1: '2026-02-12', 2: '2026-02-12', 3: '2026-02-16', 4: '2026-02-12', 5: '2026-02-18' });
    assert.equal(r1.deliveryDate, '2026-02-20', 'Item 5 (02-18 → 02-19) now ends last');
    // Item 2 now follows Item 4 instead of Item 1.
    const r2 = computeSchedule(base.map((x) => (x.itemNo === 2 ? { ...x, previousOrderNo: '4' } : x)), '2026-02-12');
    assert.deepEqual(dates(r2), { 1: '2026-02-12', 2: '2026-02-14', 3: '2026-02-18', 4: '2026-02-12', 5: '2026-02-18' });
    assert.equal(r2.deliveryDate, '2026-02-21');
    // A Previous Order No that makes a loop, or names a missing item: errors, no invented dates.
    const r3 = computeSchedule(base.map((x) => (x.itemNo === 1 ? { ...x, previousOrderNo: '3' } : x)), '2026-02-12');
    assert.ok(r3.errors.some((e) => /Circular Previous Order No between Items 1, 2, 3/.test(e)));
    assert.equal(r3.deliveryDate, null);
    assert.equal(dates(r3)[4], '2026-02-12', 'the unrelated root keeps its date');
    const r4 = computeSchedule(base.map((x) => (x.itemNo === 2 ? { ...x, previousOrderNo: '9' } : x)), '2026-02-12');
    assert.match(r4.tasks.find((x) => x.itemNo === 2)!.error!, /Follows Item 9, which is not part of this flow/);
    assert.equal(dates(r4)[3], null, 'its follower waits instead of getting a date');
  });

  test('a manual start on a following task (user decision 2026-12-10): on/after the earliest start it is used and its successors follow; before it is an error', () => {
    // 1 (5 d) → 2 (2 d) → 3 (1 d); 2's earliest start is 12-07.
    const auto = computeSchedule([t(1, null, 5), t(2, '1', 2), t(3, '2', 1)], '2026-12-01');
    assert.deepEqual(dates(auto), { 1: '2026-12-01', 2: '2026-12-07', 3: '2026-12-10' });
    const later = computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-09'), t(3, '2', 1)], '2026-12-01');
    assert.deepEqual(later.errors, []);
    assert.deepEqual(dates(later), { 1: '2026-12-01', 2: '2026-12-09', 3: '2026-12-12' }, 'Item 3 follows the manual start');
    assert.equal(later.deliveryDate, '2026-12-14');
    const same = computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-07'), t(3, '2', 1)], '2026-12-01');
    assert.deepEqual(dates(same), dates(auto), 'the earliest day itself is allowed');
    const early = computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-06'), t(3, '2', 1)], '2026-12-01');
    assert.equal(early.deliveryDate, null);
    assert.match(early.errors.join(' '), /Item 2: Start date 2026-12-06 is before Item 1 ends \(2026-12-06\); the earliest start is 2026-12-07\./);
    assert.match(early.tasks.find((x) => x.itemNo === 3)!.error!, /Waiting for Item 2/);
    assert.match(computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-02-30')], '2026-12-01').errors.join(' '), /Start date "2026-02-30" is not a valid date/);
    // Mon–Sat: a manual start on a Sunday (12-13) moves to Monday (12-14), as a root's does.
    const wd = [1, 2, 3, 4, 5, 6];
    const sun = computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-13')], '2026-12-01', wd);
    assert.equal(sun.tasks.find((x) => x.itemNo === 2)!.start, '2026-12-14');
    assert.equal(backend.earliestStartAfter('2026-12-12', wd), '2026-12-14', 'Saturday end → Monday');
    assert.equal(backend.earliestStartAfter('bad', wd), null);
    // Parity with the frontend copy.
    assert.deepEqual(frontend.computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-09'), t(3, '2', 1)], '2026-12-01', wd), backend.computeSchedule([t(1, null, 5), t(2, '1', 2, '2026-12-09'), t(3, '2', 1)], '2026-12-01', wd));
  });

  test('auto-shift past removed tasks: followers move to the nearest earlier kept row by Item No (chains, several followers, roots, any tick order)', () => {
    const { shiftPastRemoved } = backend;
    const r = (itemNo: number, prev: string | null, removed = false) => ({ key: `k${itemNo}`, itemNo, previousOrderNo: prev, removed });
    const run = (rows: ReturnType<typeof r>[]) => { const x = shiftPastRemoved(rows); return { prev: Object.fromEntries(x.previousOrderNo), shifts: x.shifts.map((s) => [s.itemNo, s.from, s.to]) }; };
    // The screenshot: 1 ← 2 ← 3, 4 (P3, removed), 5 (P3), 6 (P5, removed), 7 (P6) → 7 follows 5.
    const shot = [r(1, null), r(2, '1'), r(3, '2'), r(4, '3', true), r(5, '3'), r(6, '5', true), r(7, '6')];
    assert.deepEqual(run(shot), { prev: { k1: null, k2: '1', k3: '2', k5: '3', k7: '5' }, shifts: [[7, 6, 5]] });
    // Nothing follows the removed task: nothing changes.
    assert.deepEqual(run([r(1, null), r(2, '1'), r(3, '1', true)]).shifts, []);
    // Several followers of one removed task.
    assert.deepEqual(run([r(1, null), r(4, '1', true), r(5, '4'), r(6, '4'), r(7, '4')]).shifts, [[5, 4, 1], [6, 4, 1], [7, 4, 1]]);
    // The first task (no P) removed: its followers become roots.
    assert.deepEqual(run([r(1, null, true), r(2, '1'), r(3, '2')]), { prev: { k2: null, k3: '2' }, shifts: [[2, 1, null]] });
    // Consecutive removed tasks: 4 follows 3 → 2 → 1; the result doesn't depend on row order.
    const chain = [r(1, null), r(2, '1', true), r(3, '2', true), r(4, '3')];
    assert.deepEqual(run(chain).prev, { k1: null, k4: '1' });
    assert.deepEqual(run([...chain].reverse()).prev, { k1: null, k4: '1' });
    // Un-ticked (nothing removed): every row keeps its own value.
    assert.deepEqual(run([r(1, null), r(2, '1'), r(3, '2')]), { prev: { k1: null, k2: '1', k3: '2' }, shifts: [] });
    // The user's case (2026-12-10): 4 Printing (P 3), 5 Finishing (P 3, removed), 6 Packing (P 5) → Packing follows 4,
    // the nearest earlier kept row — not Finishing's own P (3) — whatever the Sample Types.
    const user = [r(1, null), r(2, '1'), r(3, '2'), r(4, '3'), r(5, '3', true), r(6, '5'), r(7, '6')];
    assert.deepEqual(run(user), { prev: { k1: null, k2: '1', k3: '2', k4: '3', k6: '4', k7: '6' }, shifts: [[6, 5, 4]] });
    // 4 removed too → 3; the removed rows' own P never matters (a loop / unknown / bad value among them included).
    assert.deepEqual(run([r(1, null), r(2, '1'), r(3, '2'), r(4, '3', true), r(5, '3', true), r(6, '5')]).prev.k6, '3');
    assert.deepEqual(run([r(1, null), r(2, '3', true), r(3, '2', true), r(4, '2')]).prev.k4, '1');
    assert.deepEqual(run([r(1, null), r(2, '9', true), r(3, '2')]).prev.k3, '1');
    assert.deepEqual(run([r(1, null), r(2, 'x', true), r(3, '2')]).prev.k3, '1');
    // Never the task itself: 2 follows removed 3 and is itself the nearest row before 3 → it follows 1.
    assert.deepEqual(run([r(1, null), r(2, '3'), r(3, null, true)]).prev.k2, '1');
    // A missing Item No that is not a removed row is not touched (computeSchedule reports it).
    assert.deepEqual(run([r(1, null), r(3, '2')]), { prev: { k1: null, k3: '2' }, shifts: [] });
    const bad = computeSchedule([t(1, null, 1), t(3, '2', 1)], '2026-12-01');
    assert.match(bad.errors.join(' '), /Item 3: Follows Item 2, which is not part of this flow/);
    // The shifted values schedule cleanly (no reference to a removed task).
    const shifted = run(shot).prev;
    const s = computeSchedule(shot.filter((x) => !x.removed).map((x) => t(x.itemNo, shifted[x.key], 1)), '2026-12-01');
    assert.deepEqual(s.errors, []);
    assert.equal(s.tasks.find((x) => x.itemNo === 7)!.predecessorItemNo, 5);
    // Parity with the frontend copy.
    assert.deepEqual(JSON.stringify([...frontend.shiftPastRemoved(shot).previousOrderNo]), JSON.stringify([...backend.shiftPastRemoved(shot).previousOrderNo]));
  });

  test('the frontend copy is the same file and gives identical results', () => {
    const a = readFileSync(path.join(__dirname, '../../src/modules/plm/sample-flow-schedule.ts'), 'utf8').replace(/\r\n/g, '\n');
    const b = readFileSync(path.join(__dirname, '../../../frontend/lib/plm/sample-flow-schedule.ts'), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(b, a, 'frontend/lib/plm/sample-flow-schedule.ts must stay identical to the backend copy');
    const cases: [backend.ScheduleTaskInput[], string][] = [
      [[t(2, null, 5), t(3, '2', 5), t(4, '3', 3)], '2026-12-01'],
      [[t(1, '3', 1), t(2, '1', 1), t(3, '2', 1), t(4, null, 2)], '2026-06-01'],
      [[t(1, null, null), t(2, '1', 2)], '2026-05-01'],
    ];
    for (const [input, start] of cases) assert.deepEqual(frontend.computeSchedule(input, start), backend.computeSchedule(input, start));
  });
});
