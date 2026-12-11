// Sample Production — the pure quantity / status rules (sample-production.calc.ts), no database.
// Run: npm run test:sample-production
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  summarizeTasks, flowOverview, qty, checkEntry, checkReversal, checkHandover, checkReceive, checkComplete, isPieceUnit,
  type TaskRow, type EntryRow, type HandoverRow, type InspectionRow,
} from '../../src/modules/plm/sample-production.calc';

const task = (id: string, itemNo: number, previousItemNo: number | null, over: Partial<TaskRow> = {}): TaskRow => ({
  id, itemNo, previousItemNo, status: 'planned', plannedQty: 10, unitCode: 'Pcs', inspectionRequired: false,
  plannedStart: '2026-12-01', plannedEnd: '2026-12-05', actualStart: null, actualEnd: null, closeReason: null, ...over,
});
const e = (taskId: string, input: number, good: number, rejected = 0, rework = 0): EntryRow => ({ taskId, inputQty: input, goodQty: good, rejectedQty: rejected, reworkQty: rework });
const h = (fromTaskId: string, toTaskId: string, qty: number, status = 'issued', acceptedQty: number | null = null, rejectedQty: number | null = null): HandoverRow =>
  ({ fromTaskId, toTaskId, qty, status, receivedQty: acceptedQty == null ? null : acceptedQty + (rejectedQty ?? 0), acceptedQty, rejectedQty });
const i = (taskId: string, result: 'pass' | 'fail', createdAt: string): InspectionRow => ({ taskId, result, createdAt });
const sums = (tasks: TaskRow[], entries: EntryRow[] = [], handovers: HandoverRow[] = [], inspections: InspectionRow[] = [], today = '2026-12-03') =>
  summarizeTasks(tasks, entries, handovers, inspections, today);

describe('Sample Production calc — quantities', () => {
  test('qty: required / optional, > 0 or ≥ 0, at most 3 decimals, numbers only', () => {
    assert.equal(qty('2.125', 'Q'), 2.125);
    assert.equal(qty(0, 'Q'), 0);
    assert.equal(qty('', 'Q', { optional: true }), null);
    assert.throws(() => qty('', 'Q'), /Q is required/);
    assert.throws(() => qty(0, 'Q', { positive: true }), /more than 0/);
    assert.throws(() => qty(-1, 'Q'), /0 or more/);
    assert.throws(() => qty('1.0001', 'Q'), /at most 3 decimals/);
    assert.throws(() => qty('abc', 'Q'), /must be a number/);
    assert.throws(() => qty(Infinity, 'Q'), /must be a number/);
    assert.throws(() => qty(1e12, 'Q'), /too large/);
  });

  test('summaries: rework returns to the same process; a follower uses only accepted receipts; pending = Planned − Good', () => {
    const T = [task('a', 1, null), task('b', 2, 1, { unitCode: 'Kg', plannedQty: 5 })];
    const s = sums(T, [e('a', 10, 7, 1, 2), e('a', 2, 2), e('b', 3, 2, 0, 1)], [h('a', 'b', 6, 'received', 3, 0.2), h('a', 'b', 2, 'issued'), h('a', 'b', 1, 'cancelled')]);
    const a = s.get('a')!; const b = s.get('b')!;
    assert.deepEqual([a.input, a.good, a.rejected, a.rework, a.pending, a.handedOver, a.handoverable, a.available, a.isFirst], [12, 9, 1, 2, 1, 8, 1, null, true]);
    assert.deepEqual([b.received, b.receiptRejected, b.awaitingReceipt, b.available, b.pending, b.isFirst], [3, 0.2, 2, 1, 3, false]);
    assert.equal(a.progress, 0.9);
    // A predecessor that isn't part of the flow makes the task a first process (not gated).
    assert.equal(sums([task('x', 4, 3)]).get('x')!.available, null);
  });

  test('state, delay and the QC gate', () => {
    const T = [task('a', 1, null, { inspectionRequired: true }), task('b', 2, 1), task('c', 3, 2, { status: 'completed', actualEnd: '2026-12-07' })];
    let s = sums(T, [e('a', 1, 1)], [], [], '2026-12-08');
    assert.deepEqual([s.get('a')!.state, s.get('a')!.gateOpen, s.get('a')!.delayed, s.get('a')!.delayDays], ['in-progress', false, true, 3]);
    assert.deepEqual([s.get('b')!.state, s.get('c')!.state, s.get('c')!.delayed, s.get('c')!.delayDays], ['planned', 'completed', false, 2]);
    s = sums(T, [], [], [i('a', 'pass', '2026-12-02T01:00:00Z'), i('a', 'fail', '2026-12-02T02:00:00Z')]);
    assert.deepEqual([s.get('a')!.latestInspection, s.get('a')!.state, s.get('a')!.gateOpen], ['fail', 'blocked', false]);
    s = sums(T, [], [], [i('a', 'fail', '2026-12-02T01:00:00Z'), i('a', 'pass', '2026-12-02T02:00:00Z')]);
    assert.deepEqual([s.get('a')!.latestInspection, s.get('a')!.gateOpen], ['pass', true]);
    // A completed process short of Planned is not 100 %.
    assert.equal(sums([task('d', 1, null, { status: 'completed' })], [e('d', 5, 5)]).get('d')!.progress, 0.5);
  });

  test('flow overview: status, progress, current process, awaiting receipt', () => {
    const T = [task('a', 1, null), task('b', 2, 1, { plannedStart: '2026-12-06' })];
    assert.equal(flowOverview(T, sums(T)).status, 'not-started');
    assert.equal(flowOverview(T, sums(T)).currentTaskId, 'a');
    const s = sums(T, [e('a', 10, 10)], [h('a', 'b', 4)]);
    const o = flowOverview(T, s);
    assert.deepEqual([o.status, o.progress, o.awaitingReceipt, o.currentTaskId], ['in-production', 0.5, true, 'a']);
    const done = T.map((t) => ({ ...t, status: 'completed' }));
    assert.equal(flowOverview(done, sums(done)).status, 'completed');
  });
});

describe('Sample Production calc — checks', () => {
  const A = task('a', 1, null); const B = task('b', 2, 1, { unitCode: 'Kg' }); const C = task('c', 3, 2);
  test('entry: needs Unit + Planned; Input = Good + Rejected + Rework; within what is available', () => {
    const s = sums([A, B], [], [h('a', 'b', 6, 'received', 3)]);
    assert.doesNotThrow(() => checkEntry(A, s.get('a')!, { input: 100, good: 100, rejected: 0, rework: 0 }));
    assert.throws(() => checkEntry(B, s.get('b')!, { input: 3.5, good: 3.5, rejected: 0, rework: 0 }), /Only 3 Kg is available/);
    assert.doesNotThrow(() => checkEntry(B, s.get('b')!, { input: 3, good: 1, rejected: 1, rework: 1 }));
    assert.throws(() => checkEntry(B, s.get('b')!, { input: 3, good: 1, rejected: 1, rework: 0 }), /must equal the Input Qty/);
    assert.throws(() => checkEntry({ ...A, unitCode: null }, s.get('a')!, { input: 1, good: 1, rejected: 0, rework: 0 }), /Unit and Planned Qty first/);
    assert.throws(() => checkEntry({ ...A, status: 'completed' }, s.get('a')!, { input: 1, good: 1, rejected: 0, rework: 0 }), /reopen it/);
    // Floating sums within the tolerance.
    assert.doesNotThrow(() => checkEntry(A, s.get('a')!, { input: 0.3, good: 0.1, rejected: 0.2, rework: 0 }));
  });

  test('handover: only to the direct follower, within the good output left, behind the QC gate', () => {
    const qcA = { ...A, inspectionRequired: true };
    const s = sums([qcA, B, C], [e('a', 5, 5)], [h('a', 'b', 2)]);
    assert.throws(() => checkHandover(qcA, s.get('a')!, C, 1), /does not follow Item 1/);
    assert.throws(() => checkHandover(qcA, s.get('a')!, B, 1), /needs a passing inspection/);
    const ok = sums([qcA, B, C], [e('a', 5, 5)], [h('a', 'b', 2)], [i('a', 'pass', '2026-12-02T00:00:00Z')]);
    assert.throws(() => checkHandover(qcA, ok.get('a')!, B, 3.5), /Only 3 Pcs of good output/);
    assert.doesNotThrow(() => checkHandover(qcA, ok.get('a')!, B, 3));
    assert.throws(() => checkHandover(qcA, ok.get('a')!, { ...B, status: 'completed' }, 1), /Item 2 is completed/);
  });

  test('receive: same unit ≤ issued; different units take the receiver\'s count; accepted + rejected = received', () => {
    const issued = { ...h('a', 'b', 4), fromUnitCode: 'PCS' };
    assert.throws(() => checkReceive(issued, { ...B, unitCode: 'pcs' }, { received: 5, accepted: 5, rejected: 0 }), /Only 4 pcs was handed over/);
    assert.doesNotThrow(() => checkReceive(issued, B, { received: 7.5, accepted: 7, rejected: 0.5 }));
    assert.throws(() => checkReceive(issued, B, { received: 7.5, accepted: 7, rejected: 0 }), /must equal the Received Qty/);
    assert.throws(() => checkReceive({ ...issued, status: 'received' }, B, { received: 1, accepted: 1, rejected: 0 }), /already received/);
    assert.throws(() => checkReceive({ ...issued, status: 'cancelled' }, B, { received: 1, accepted: 1, rejected: 0 }), /cancelled/);
    assert.throws(() => checkReceive(issued, { ...B, unitCode: null }, { received: 1, accepted: 1, rejected: 0 }), /receiving process's Unit/);
  });

  test('reversal: not below what was handed over; not when its rework was already used', () => {
    const s = sums([A, B], [e('a', 5, 5), e('a', 3, 3)], [h('a', 'b', 4)]);
    assert.throws(() => checkReversal(A, s.get('a')!, { input: 5, good: 5, rejected: 0, rework: 0 }), /already handed over/);
    assert.doesNotThrow(() => checkReversal(A, s.get('a')!, { input: 3, good: 3, rejected: 0, rework: 0 }));
    // B received 3, used 3 with 1 rework, then reused that rework: reversing the first entry would go below 0.
    const sb = sums([A, B], [e('b', 3, 2, 0, 1), e('b', 1, 1)], [h('a', 'b', 3, 'received', 3)]);
    assert.equal(sb.get('b')!.available, 0);
    assert.doesNotThrow(() => checkReversal(B, sb.get('b')!, { input: 1, good: 1, rejected: 0, rework: 0 }));
  });

  test('complete: QC passed, nothing awaiting receipt, a reason when short', () => {
    const s = sums([A, B], [e('a', 9, 9)], [h('a', 'b', 2)]);
    assert.throws(() => checkComplete(A, s.get('a')!, null), /short of Planned/);
    assert.doesNotThrow(() => checkComplete(A, s.get('a')!, 'archive piece'));
    assert.throws(() => checkComplete(B, s.get('b')!, 'x'), /still waiting to be received/);
    assert.throws(() => checkComplete({ ...A, inspectionRequired: true }, s.get('a')!, 'x'), /needs a passing inspection/);
    assert.throws(() => checkComplete({ ...A, plannedQty: null }, s.get('a')!, 'x'), /Unit and Planned Qty first/);
    const full = sums([A], [e('a', 10, 10)]);
    assert.doesNotThrow(() => checkComplete(A, full.get('a')!, null));
  });

  test('piece units', () => {
    for (const u of ['Pcs', 'PCS', 'pc', 'Piece', 'pieces', 'Nos', 'no']) assert.equal(isPieceUnit(u), true, u);
    for (const u of ['Kg', 'Mtr', 'Yds', '', null]) assert.equal(isPieceUnit(u), false, String(u));
  });
});
