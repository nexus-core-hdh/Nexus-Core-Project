import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  WorkingCalendar, findCycle, parsePredecessorList, processSpan, resolveDependencies, scheduleNetwork, skipProcesses, validateGraph,
  type ScheduleNode,
} from '../../src/modules/legacy-erp/line-tna-schedule';
import { computeSchedule } from '../../src/modules/plm/sample-flow-schedule';

const MON_SAT = [1, 2, 3, 4, 5, 6];
const node = (itemNo: number, span: number, deps: [number, string?, number?][] = [], condition: 'AND' | 'OR' = 'AND'): ScheduleNode => ({
  key: String(itemNo), itemNo, span, condition, deps: deps.map(([i, t, l]) => ({ itemNo: i, type: (t ?? 'FS') as any, lagDays: l ?? 0 })),
});
const at = (r: ReturnType<typeof scheduleNetwork>, i: number) => r.nodes.find((n) => n.itemNo === i)!;

describe('Line-wise TNA engine: Previous Order No. parsing', () => {
  it('accepts one or several Item Nos and rejects anything else', () => {
    assert.deepEqual(parsePredecessorList(''), []);
    assert.deepEqual(parsePredecessorList('5'), [5]);
    assert.deepEqual(parsePredecessorList('5, 6'), [5, 6]);
    assert.deepEqual(parsePredecessorList('5;6 7'), [5, 6, 7]);
    assert.throws(() => parsePredecessorList('5, x'), /not an Item No/);
    assert.throws(() => parsePredecessorList('0'), /not an Item No/);
    assert.throws(() => parsePredecessorList('5,5'), /named twice/);
  });
  it('details come from the editor; a predecessor without details is FS + 0', () => {
    assert.deepEqual(resolveDependencies('5, 6', [{ itemNo: 6, type: 'ss', lagDays: 2 }], 'Row 7'), [
      { itemNo: 5, type: 'FS', lagDays: 0 }, { itemNo: 6, type: 'SS', lagDays: 2 },
    ]);
    // Details for an Item No no longer in the text are dropped (the text is the source).
    assert.deepEqual(resolveDependencies('5', [{ itemNo: 6, type: 'SS' }], 'Row 7'), [{ itemNo: 5, type: 'FS', lagDays: 0 }]);
    assert.throws(() => resolveDependencies('5', [{ itemNo: 5, type: 'XX' }], 'Row 7'), /FS, SS, FF or SF/);
    assert.throws(() => resolveDependencies('5', [{ itemNo: 5, lagDays: 1.5 }], 'Row 7'), /whole number/);
  });
});

describe('Line-wise TNA engine: graph validation', () => {
  const g = (itemNo: number, deps: number[], inUse = true, parallelGroup: string | null = null) =>
    ({ itemNo, inUse, parallelGroup, deps: deps.map((i) => ({ itemNo: i, type: 'FS' as const, lagDays: 0 })) });
  it('rejects self, unknown, inactive predecessors and circular chains', () => {
    assert.throws(() => validateGraph([g(1, [1])]), /cannot follow itself/);
    assert.throws(() => validateGraph([g(1, []), g(2, [9])]), /9 is not a row/);
    assert.throws(() => validateGraph([g(1, [], false), g(2, [1])]), /not In Use/);
    assert.throws(() => validateGraph([g(1, [3]), g(2, [1]), g(3, [2])]), /Circular dependency: 1 → 3 → 2 → 1/);
    assert.throws(() => validateGraph([g(1, []), g(2, [1], true, 'P'), g(3, [2], true, 'P')]), /same parallel group/);
    assert.doesNotThrow(() => validateGraph([g(1, []), g(2, [1], true, 'P'), g(3, [1], true, 'P'), g(4, [2, 3])]));
    assert.equal(findCycle([g(1, []), g(2, [1])]), null);
  });
});

describe('Line-wise TNA engine: calendar index', () => {
  it('round-trips working days and skips Sundays', () => {
    const cal = new WorkingCalendar(MON_SAT);
    const sat = cal.indexOfDate('2026-01-10')!; // Saturday
    assert.equal(cal.dateOf(sat + 1), '2026-01-12'); // Monday, Sunday skipped
    assert.equal(cal.dateOf(cal.indexOfDate('2026-01-11')!), '2026-01-12'); // a Sunday snaps forward
    for (let d = 0; d < 40; d++) {
      const date = new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
      const back = cal.dateOf(cal.indexOfDate(date)!);
      assert.ok(back >= date && new Date(back).getUTCDay() !== 0);
    }
  });
});

describe('Line-wise TNA engine: durations', () => {
  it('quantity ÷ daily capacity, rounded up to whole production days', () => {
    assert.deepEqual(processSpan({ rule: 'quantity', durationDays: 0, quantity: 8000, dailyCapacity: 800 }), { span: 9, days: 10, error: null });
    assert.deepEqual(processSpan({ rule: 'line', durationDays: 0, quantity: 7000, dailyCapacity: 800 }), { span: 8, days: 9, error: null });
    assert.deepEqual(processSpan({ rule: 'fixed', durationDays: 3 }), { span: 3, days: 4, error: null });
    assert.match(processSpan({ rule: 'quantity', durationDays: 0, quantity: 10, dailyCapacity: null }).error!, /Daily Capacity/);
    assert.match(processSpan({ rule: 'line', durationDays: 0, quantity: 10, dailyCapacity: 0 }).error!, /production line/);
  });
});

describe('Line-wise TNA engine: schedule', () => {
  it('single FS chains give exactly the existing Production TNA dates (computeSchedule)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      let x = seed * 7919;
      const rnd = (n: number) => { x = (x * 48271) % 2147483647; return x % n; };
      const count = 2 + rnd(8);
      const rows = Array.from({ length: count }, (_, i) => ({ itemNo: i + 1, prev: i === 0 || rnd(4) === 0 ? null : 1 + rnd(i), dur: rnd(6) }));
      const start = `2026-0${1 + rnd(9)}-1${rnd(9)}`;
      const old = computeSchedule(rows.map((r) => ({ key: String(r.itemNo), itemNo: r.itemNo, previousOrderNo: r.prev ? String(r.prev) : null, duration: r.dur })), start, MON_SAT);
      const neu = scheduleNetwork(rows.map((r) => node(r.itemNo, r.dur, r.prev ? [[r.prev]] : [])), start, MON_SAT);
      for (const t of old.tasks) {
        assert.equal(at(neu, t.itemNo).earliestStart, t.start, `seed ${seed} item ${t.itemNo} start`);
        assert.equal(at(neu, t.itemNo).earliestFinish, t.end, `seed ${seed} item ${t.itemNo} end`);
      }
    }
  });

  it('multiple predecessors (AND) wait for the latest; OR takes the earliest', () => {
    // 1 Yarn (2) → 2 Knit (5); 1 → 3 Accessories (1); 4 Stitch follows 2 AND 3.
    const and = scheduleNetwork([node(1, 2), node(2, 5, [[1]]), node(3, 1, [[1]]), node(4, 3, [[2], [3]])], '2026-01-05', MON_SAT);
    assert.equal(at(and, 2).earliestFinish, '2026-01-14');
    assert.equal(at(and, 4).earliestStart, '2026-01-15');
    const or = scheduleNetwork([node(1, 2), node(2, 5, [[1]]), node(3, 1, [[1]]), node(4, 3, [[2], [3]], 'OR')], '2026-01-05', MON_SAT);
    assert.equal(at(or, 3).earliestFinish, '2026-01-09');
    assert.equal(at(or, 4).earliestStart, '2026-01-10');
  });

  it('SS, FF, SF and lag / lead', () => {
    const r = scheduleNetwork([node(1, 4), node(2, 4, [[1, 'SS', 2]]), node(3, 1, [[1, 'FF', 0]]), node(4, 2, [[1, 'FS', -2]]), node(5, 1, [[1, 'SF', 3]])], '2026-01-05', MON_SAT);
    assert.equal(at(r, 1).earliestFinish, '2026-01-09');
    assert.equal(at(r, 2).earliestStart, '2026-01-07'); // SS + 2
    assert.equal(at(r, 3).earliestFinish, '2026-01-09'); // FF: ends with 1
    assert.equal(at(r, 3).earliestStart, '2026-01-08');
    assert.equal(at(r, 4).earliestStart, '2026-01-08'); // lead of 2 overlaps
    assert.equal(at(r, 5).earliestFinish, '2026-01-08'); // SF: ends ≥ 1's start + 3
    // Nothing starts before the schedule start, whatever the lead.
    const lead = scheduleNetwork([node(1, 0), node(2, 0, [[1, 'SS', -5]])], '2026-01-05', MON_SAT);
    assert.equal(at(lead, 2).earliestStart, '2026-01-05');
  });

  it('parallel processes share the predecessor; float and the critical path', () => {
    const r = scheduleNetwork([node(1, 1), node(2, 5, [[1]]), node(3, 1, [[1]]), node(4, 2, [[2], [3]])], '2026-01-05', MON_SAT);
    assert.equal(at(r, 2).earliestStart, at(r, 3).earliestStart);
    assert.deepEqual(r.nodes.filter((n) => n.critical).map((n) => n.itemNo), [1, 2, 4]);
    assert.equal(at(r, 3).floatDays, 4);
    assert.equal(at(r, 3).latestFinish, at(r, 2).earliestFinish);
  });

  it('a target before the finish is a delay, never a squeezed schedule', () => {
    const r = scheduleNetwork([node(1, 9)], '2026-01-05', MON_SAT, '2026-01-12');
    assert.equal(r.finish, '2026-01-15');
    assert.equal(r.delayDays, 3);
    assert.equal(scheduleNetwork([node(1, 9)], '2026-01-05', MON_SAT, '2026-01-20').delayDays, 0);
  });

  it('cycles and unknown predecessors are errors with no dates', () => {
    assert.match(scheduleNetwork([node(1, 1, [[2]]), node(2, 1, [[1]])], '2026-01-05', MON_SAT).errors[0], /Circular/);
    assert.match(scheduleNetwork([node(1, 1, [[7]])], '2026-01-05', MON_SAT).errors[0], /not part of this schedule/);
  });

  it('skipping an optional process passes its dependencies through', () => {
    const nodes = [node(1, 1), node(2, 1, [[1, 'FS', 2]]), node(3, 1, [[2]])];
    const kept = skipProcesses(nodes, new Set([2]));
    assert.deepEqual(kept.map((n) => n.itemNo), [1, 3]);
    assert.deepEqual(kept[1].deps, [{ itemNo: 1, type: 'FS', lagDays: 2 }]);
    // OR: the skipped alternative is dropped; only when every alternative is skipped does it pass through.
    const or = skipProcesses([node(1, 1), node(2, 1, [[1]]), node(3, 1, [[1]]), node(4, 1, [[2], [3]], 'OR')], new Set([3]));
    assert.deepEqual(or.find((n) => n.itemNo === 4)!.deps.map((d) => d.itemNo), [2]);
    const allSkipped = skipProcesses([node(1, 1), node(2, 1, [[1]]), node(4, 1, [[2]], 'OR')], new Set([2]));
    assert.deepEqual(allSkipped.find((n) => n.itemNo === 4)!.deps.map((d) => d.itemNo), [1]);
  });
});
