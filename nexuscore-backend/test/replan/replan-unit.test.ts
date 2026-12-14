// "Re-plan following processes" — the shared rule (src/modules/plm/replan-followers.ts). December 2026, Sunday off:
// 05 Sat, 06 Sun, 07 Mon … 10 Thu (today), 11 Fri, 12 Sat, 13 Sun, 14 Mon.
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { replanFollowers, replanVersion, type ReplanTask } from '../../src/modules/plm/replan-followers';

const SIX = [1, 2, 3, 4, 5, 6];
const TODAY = '2026-12-10';
const T = (itemNo: number, previousItemNo: number | null, start: string, end: string, x: Partial<ReplanTask> = {}): ReplanTask => ({
  key: `t${itemNo}`, itemNo, previousItemNo, plannedStart: start, plannedEnd: end, actualStart: null, actualEnd: null, completed: false, editable: true, ...x,
});

describe('re-plan following processes', () => {
  test('a late running process pushes the chain after it, each keeping its working-day duration', () => {
    const r = replanFollowers([
      T(1, null, '2026-12-01', '2026-12-03', { actualStart: '2026-12-01' }), // running, planned end passed → ends today at the earliest
      T(2, 1, '2026-12-04', '2026-12-07'), // 2 working days (Sat 05, Mon 07)
      T(3, 2, '2026-12-08', '2026-12-09'), // 1 working day
      T(4, null, '2026-12-20', '2026-12-22'), // independent: untouched
    ], TODAY, SIX);
    assert.deepEqual(r.changes.map((c) => [c.itemNo, c.after, c.to.start, c.to.end, c.shiftDays]), [
      [2, 1, '2026-12-11', '2026-12-14', 7], // first working day after today; Sun 13 skipped
      [3, 2, '2026-12-15', '2026-12-16', 7],
    ]);
    assert.deepEqual(r.changes[0].from, { start: '2026-12-04', end: '2026-12-07' });
    assert.equal(r.projectedFinish, '2026-12-22');
  });

  test('nothing moves when everything is on time; never earlier; started / completed processes keep their dates', () => {
    assert.deepEqual(replanFollowers([T(1, null, '2026-12-10', '2026-12-11'), T(2, 1, '2026-12-14', '2026-12-15')], TODAY, SIX).changes, []);
    // Finished early: the follower is NOT pulled forward.
    assert.deepEqual(replanFollowers([T(1, null, '2026-12-01', '2026-12-09', { completed: true, actualStart: '2026-12-01', actualEnd: '2026-12-02' }), T(2, 1, '2026-12-11', '2026-12-12')], TODAY, SIX).changes, []);
    // Finished late: the follower moves after the actual end.
    const late = replanFollowers([T(1, null, '2026-12-01', '2026-12-03', { completed: true, actualStart: '2026-12-01', actualEnd: '2026-12-09' }), T(2, 1, '2026-12-04', '2026-12-05')], TODAY, SIX);
    assert.deepEqual(late.changes.map((c) => [c.itemNo, c.to.start, c.to.end]), [[2, '2026-12-10', '2026-12-11']]);
    // A follower that already started keeps its planned dates; its own followers use its projected end.
    const started = replanFollowers([
      T(1, null, '2026-12-01', '2026-12-03', { actualStart: '2026-12-01' }), T(2, 1, '2026-12-04', '2026-12-05', { actualStart: '2026-12-04' }), T(3, 2, '2026-12-07', '2026-12-08'),
    ], TODAY, SIX);
    assert.deepEqual(started.changes.map((c) => [c.itemNo, c.to.start, c.to.end]), [[3, '2026-12-11', '2026-12-12']]);
  });

  test('a late process that has not started is not re-dated itself (its delay stays), but what follows it moves', () => {
    const r = replanFollowers([T(1, null, '2026-12-01', '2026-12-03'), T(2, 1, '2026-12-04', '2026-12-05')], TODAY, SIX);
    // 1 (2 working days) can start today at the earliest → ends Sat 12 → 2 starts Mon 14 (1 working day → Tue 15).
    assert.deepEqual(r.changes.map((c) => [c.itemNo, c.to.start, c.to.end]), [[2, '2026-12-14', '2026-12-15']]);
  });

  test('a process that may not be re-dated still pushes its followers', () => {
    const r = replanFollowers([
      T(1, null, '2026-12-01', '2026-12-03', { actualStart: '2026-12-01' }), T(2, 1, '2026-12-04', '2026-12-05', { editable: false }), T(3, 2, '2026-12-07', '2026-12-08'),
    ], TODAY, SIX);
    assert.deepEqual(r.changes.map((c) => [c.itemNo, c.to.start, c.to.end]), [[3, '2026-12-14', '2026-12-15']]); // 2 ends Sat 12 at the earliest
  });

  test('a missing or circular predecessor is a root; the version token follows every date', () => {
    assert.deepEqual(replanFollowers([T(1, 9, '2026-12-11', '2026-12-12'), T(2, 3, '2026-12-11', '2026-12-12'), T(3, 2, '2026-12-11', '2026-12-12')], TODAY, SIX).changes, []);
    const a = [T(1, null, '2026-12-01', '2026-12-03')];
    assert.equal(replanVersion(a), replanVersion([T(1, null, '2026-12-01', '2026-12-03')]));
    assert.notEqual(replanVersion(a), replanVersion([T(1, null, '2026-12-01', '2026-12-04')]));
    assert.notEqual(replanVersion(a), replanVersion([T(1, null, '2026-12-01', '2026-12-03', { actualStart: '2026-12-02' })]));
  });
});
