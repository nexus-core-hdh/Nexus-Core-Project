// Production TNA — pure rules (production-tna.calc.ts): grid validation, schedule, actual duration, status mapping.
// Run: npm run test:production-tna
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  average, cleanMilestone, cleanTnaLines, milestoneLabel, scheduleTna, sheetCellText, sheetColumns, sheetOrderStatus, tnaLineActual, tnaMilestoneActual, tnaProgress,
  workingDaysBetween,
} from '../../src/modules/legacy-erp/production-tna.calc';
import { makeStage } from '../../src/modules/legacy-erp/production-tracking.calc';

const ALL = [0, 1, 2, 3, 4, 5, 6];
const SUN_OFF = [1, 2, 3, 4, 5, 6];
const row = (processId: number, extra: Record<string, unknown> = {}) => ({ processId, durationDays: 2, ...extra });

describe('Process Details validation', () => {
  test('Item No = position; defaults; text trimmed', () => {
    const l = cleanTnaLines([row(8, { activityExplanation: '  Knitting ' }), row(11, { previousOrderNo: '1', capacity: '5.5' })]);
    assert.deepEqual(l.map((x) => [x.itemNo, x.processId, x.previousOrderNo, x.inUse]), [[1, 8, null, true], [2, 11, '1', true]]);
    assert.equal(l[0].activityExplanation, 'Knitting');
    assert.equal(l[1].capacity, 5.5);
  });
  test('mandatory Process, whole non-negative Duration, Capacity ≥ 0', () => {
    assert.throws(() => cleanTnaLines([{ durationDays: 1 }]), /Row 1: Process is required/);
    assert.throws(() => cleanTnaLines([row(1, { durationDays: -1 })]), /Duration/);
    assert.throws(() => cleanTnaLines([row(1, { durationDays: 1.5 })]), /Duration/);
    assert.throws(() => cleanTnaLines([row(1, { capacity: -2 })]), /Capacity/);
    assert.throws(() => cleanTnaLines([]), /at least one process row/);
  });
  test('Previous Order No must name another row; In Use rows cannot follow a disabled row', () => {
    assert.throws(() => cleanTnaLines([row(1, { previousOrderNo: 'x' })]), /Item No\. of another row/);
    assert.throws(() => cleanTnaLines([row(1, { previousOrderNo: '1' })]), /cannot follow itself/);
    assert.throws(() => cleanTnaLines([row(1, { previousOrderNo: '3' })]), /not a row of this TNA/);
    assert.throws(() => cleanTnaLines([row(1, { inUse: false }), row(2, { previousOrderNo: '1' })]), /not In Use/);
  });
  test('circular dependency refused', () => {
    assert.throws(() => cleanTnaLines([row(1, { previousOrderNo: '2' }), row(2, { previousOrderNo: '1' })]), /Circular/);
  });
  test('an In Use Process only once (the Production Plan is per process); a disabled duplicate is fine', () => {
    assert.throws(() => cleanTnaLines([row(5), row(5)]), /already on row 1/);
    assert.equal(cleanTnaLines([row(5), row(5, { inUse: false })]).length, 2);
    assert.throws(() => cleanTnaLines([row(5, { inUse: false })]), /must be In Use/);
  });
});

describe('Schedule (Sampling Flow rule on working days)', () => {
  test('roots start on the Start Date; a follower starts the first working day after its predecessor ends', () => {
    const lines = cleanTnaLines([row(1, { durationDays: 2 }), row(2, { durationDays: 3, previousOrderNo: '1' }), row(3, { durationDays: 0 }), row(4, { inUse: false, durationDays: 9 })]);
    const s = scheduleTna(lines, '2026-12-14', SUN_OFF); // a Monday
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.dates.get(1), { start: '2026-12-14', end: '2026-12-16' });
    assert.deepEqual(s.dates.get(2), { start: '2026-12-17', end: '2026-12-21' }, 'Sunday 20th skipped');
    assert.deepEqual(s.dates.get(3), { start: '2026-12-14', end: '2026-12-14' }, 'Duration 0 = same day');
    assert.equal(s.dates.has(4), false, 'a row not In Use is not planned');
    assert.equal(s.finishDate, '2026-12-21');
  });
  test('an off-day start moves to the next working day', () => {
    const s = scheduleTna(cleanTnaLines([row(1, { durationDays: 1 })]), '2026-12-13', SUN_OFF); // Sunday
    assert.deepEqual(s.dates.get(1), { start: '2026-12-14', end: '2026-12-15' });
  });
});

describe('Actuals', () => {
  test('working days between actual start and end, End − Start convention', () => {
    assert.equal(workingDaysBetween('2026-12-14', '2026-12-14', ALL), 0);
    assert.equal(workingDaysBetween('2026-12-14', '2026-12-21', SUN_OFF), 6);
    assert.equal(workingDaysBetween('2026-12-14', '2026-12-21', ALL), 7);
    assert.equal(workingDaysBetween(null, '2026-12-21', ALL), null);
    assert.equal(workingDaysBetween('2026-12-21', '2026-12-14', ALL), null);
  });
  const today = '2026-12-20';
  const stage = (planned: number, completed: number, plan: { start: string; end: string } | null, actualStart: string | null, actualEnd: string | null) =>
    makeStage({ key: 'process:1', group: 'process', name: 'Sewing', unit: 'Pcs', plannedSource: 'order', planned, completed, plan: plan ? { ...plan, quantity: null } : null, actualStart, actualEnd, today });

  test('completed: actual dates + duration; finished late → delay days', () => {
    const a = tnaLineActual(stage(100, 100, { start: '2026-12-10', end: '2026-12-12' }, '2026-12-10', '2026-12-15'), false, ALL);
    assert.deepEqual([a.status, a.actualStart, a.actualEnd, a.actualDuration, a.delayDays, a.completion], ['completed', '2026-12-10', '2026-12-15', 5, 3, 100]);
  });
  test('open past its planned end → Delayed (days counted); partial → In Progress; nothing → Not Started (due)', () => {
    const d = tnaLineActual(stage(100, 40, { start: '2026-12-10', end: '2026-12-15' }, '2026-12-11', '2026-12-12'), false, ALL);
    assert.deepEqual([d.status, d.delayDays, d.actualEnd, d.actualDuration, d.completion], ['delayed', 5, null, null, 40], 'no actual end until completed — never invented');
    const p = tnaLineActual(stage(100, 40, { start: '2026-12-18', end: '2026-12-25' }, '2026-12-18', null), false, ALL);
    assert.equal(p.status, 'in-progress');
    const n = tnaLineActual(stage(100, 0, { start: '2026-12-19', end: '2026-12-25' }, null, null), false, ALL);
    assert.deepEqual([n.status, n.due, n.actualStart], ['not-started', true, null]);
    const f = tnaLineActual(stage(100, 0, { start: '2026-12-22', end: '2026-12-25' }, null, null), false, ALL);
    assert.deepEqual([f.status, f.due], ['not-started', false]);
    const none = tnaLineActual(undefined, false, ALL);
    assert.deepEqual([none.status, none.completion, none.delayDays], ['not-started', null, null]);
  });
  test('On Hold wins over everything except Completed', () => {
    assert.equal(tnaLineActual(stage(100, 40, { start: '2026-12-10', end: '2026-12-15' }, '2026-12-11', null), true, ALL).status, 'on-hold');
    assert.equal(tnaLineActual(stage(100, 100, { start: '2026-12-10', end: '2026-12-15' }, '2026-12-11', '2026-12-12'), true, ALL).status, 'completed');
  });
  test('progress: average completion capped at 100; averages ignore unknowns', () => {
    assert.equal(tnaProgress([{ completion: 150 }, { completion: 50 }, { completion: null }]), 75);
    assert.equal(tnaProgress([{ completion: null }]), null);
    assert.equal(average([2, 3, null]), 2.5);
    assert.equal(average([null]), null);
  });
});

describe('TNA Sheet milestones (hand-recorded, no production entry)', () => {
  const TODAY = '2026-12-12';
  const SIX = [1, 2, 3, 4, 5, 6];
  const plan = { start: '2026-12-01', end: '2026-12-05' };
  test('validation: status list, round 1–20, real past dates, Approved / Received need their date, order of dates', () => {
    assert.throws(() => cleanMilestone({ status: 'done' }, TODAY), /Status is not valid/);
    assert.throws(() => cleanMilestone({ status: 'submitted', round: 0 }, TODAY), /Round/);
    assert.throws(() => cleanMilestone({ status: 'submitted', submittedAt: '2026-02-30' }, TODAY), /not a valid date/);
    assert.throws(() => cleanMilestone({ status: 'submitted', submittedAt: '2026-12-13' }, TODAY), /future/);
    assert.throws(() => cleanMilestone({ status: 'received' }, TODAY), /Enter the Received date/);
    assert.throws(() => cleanMilestone({ status: 'wip', doneAt: '2026-12-01' }, TODAY), /needs the status Approved or Received/);
    assert.throws(() => cleanMilestone({ status: 'approved', submittedAt: '2026-12-05', doneAt: '2026-12-04' }, TODAY), /before the Submit date/);
    assert.deepEqual(cleanMilestone({ status: 'approved', round: '2', submittedAt: '2026-12-01', doneAt: '2026-12-04', remarks: ' ok ' }, TODAY),
      { status: 'approved', round: 2, submittedAt: '2026-12-01', doneAt: '2026-12-04', remarks: 'ok' });
    assert.deepEqual(cleanMilestone({ status: 'not-required', round: 3, submittedAt: '2026-12-01' }, TODAY), { status: 'not-required', round: null, submittedAt: null, doneAt: null, remarks: null });
    assert.deepEqual(cleanMilestone({ status: 'wip', round: 3 }, TODAY).round, null, 'only submitted / approved / rejected / dispatched carry a round');
    assert.deepEqual(cleanMilestone({ status: '' }, TODAY).status, null, 'empty status clears');
  });
  test('labels as on the sheet', () => {
    assert.equal(milestoneLabel('approved', 3), 'V-3 Approved');
    assert.equal(milestoneLabel('not-required', null), 'Not Required');
    assert.equal(milestoneLabel('fabric-so', null), 'Fabric S/O');
    assert.equal(milestoneLabel(null, null), null);
  });
  test('figures: approved late / on time, open past target = delayed, pending before start, not applicable, on hold', () => {
    const late = tnaMilestoneActual({ status: 'approved', submittedAt: '2026-12-02', doneAt: '2026-12-08' }, plan, TODAY, false, SIX);
    assert.deepEqual(late, { status: 'completed', due: false, actualStart: '2026-12-02', actualEnd: '2026-12-08', actualDuration: 5, delayDays: 3, completion: 100 });
    const onTime = tnaMilestoneActual({ status: 'received', submittedAt: null, doneAt: '2026-12-04' }, plan, TODAY, true, SIX);
    assert.deepEqual([onTime.status, onTime.actualStart, onTime.delayDays], ['completed', '2026-12-04', null], 'done beats On Hold; received without submit starts on its date');
    const open = tnaMilestoneActual({ status: 'submitted', submittedAt: '2026-12-03', doneAt: null }, plan, TODAY, false, SIX);
    assert.deepEqual([open.status, open.actualEnd, open.delayDays, open.completion], ['delayed', null, 7, 0]);
    const future = { start: '2026-12-10', end: '2026-12-20' };
    assert.deepEqual([tnaMilestoneActual({ status: 'pending', submittedAt: null, doneAt: null }, future, TODAY, false, SIX).status, tnaMilestoneActual({ status: 'pending', submittedAt: null, doneAt: null }, future, TODAY, false, SIX).due], ['not-started', true]);
    assert.equal(tnaMilestoneActual({ status: 'wip', submittedAt: null, doneAt: null }, future, TODAY, false, SIX).status, 'in-progress');
    assert.equal(tnaMilestoneActual({ status: 'rejected', submittedAt: '2026-12-11', doneAt: null }, future, TODAY, true, SIX).status, 'on-hold');
    assert.deepEqual(tnaMilestoneActual({ status: 'repeat', submittedAt: null, doneAt: null }, plan, TODAY, false, SIX),
      { status: 'completed', due: false, actualStart: null, actualEnd: null, actualDuration: null, delayDays: null, completion: null });
  });
  test('sheet: process columns in TNA row order across orders; overall status; cell text', () => {
    const L = (processId: number, itemNo: number) => ({ processId, itemNo, processCode: null, processName: `P${processId}` });
    assert.deepEqual(sheetColumns([{ lines: [L(5, 1), L(7, 3)] }, { lines: [L(9, 2), L(7, 3)] }]).map((c) => c.processId), [5, 9, 7]);
    assert.equal(sheetOrderStatus([{ status: 'completed' }, { status: 'completed' }]), 'ready');
    assert.equal(sheetOrderStatus([{ status: 'completed' }, { status: 'delayed' }, { status: 'on-hold' }]), 'overdue');
    assert.equal(sheetOrderStatus([{ status: 'not-started' }, { status: 'on-hold' }]), 'on-hold');
    assert.equal(sheetOrderStatus([{ status: 'not-started' }, { status: 'completed' }]), 'in-progress');
    assert.equal(sheetOrderStatus([{ status: 'not-started' }]), 'not-started');
    const m = (label: string | null) => ({ label });
    assert.equal(sheetCellText({ status: 'completed', completion: 100, delayDays: 3, source: 'milestone', milestone: m('V-2 Approved') }), 'V-2 Approved (+3 d)');
    assert.equal(sheetCellText({ status: 'delayed', completion: 40, delayDays: 6, source: 'production', milestone: m(null) }), 'Delayed 40% (+6 d)');
    assert.equal(sheetCellText({ status: 'not-started', completion: 0, delayDays: null, source: null, milestone: m(null) }), 'Not Started');
  });
});
