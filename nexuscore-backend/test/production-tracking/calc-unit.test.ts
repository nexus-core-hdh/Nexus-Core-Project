// Production Tracking — the pure status / progress rules (production-tracking.calc.ts). No database.
// Run: node --test -r ts-node/register/transpile-only test/production-tracking/calc-unit.test.ts
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  daysBetween, delayDays, makeStage, orderCompletion, orderStatus, progressPercent, remainingQty, stageStatus, totalsByUnit,
} from '../../src/modules/legacy-erp/production-tracking.calc';

const T = '2026-12-09';
const stage = (o: Partial<Parameters<typeof makeStage>[0]> = {}) => makeStage({
  key: 'process:1', group: 'process', name: 'Sewing', unit: 'Pcs', plannedSource: 'order', planned: 1000, completed: 0,
  plan: null, actualStart: null, actualEnd: null, today: T, ...o,
});

describe('Production Tracking calculation rules', () => {
  test('progress and remaining: zero / null planned never divides by zero; over-delivery shows above 100 % with 0 remaining', () => {
    assert.equal(progressPercent(1100, 850), 77.27);
    assert.equal(progressPercent(0, 10), null);
    assert.equal(progressPercent(null, 10), null);
    assert.equal(progressPercent(1000, 1200), 120);
    assert.equal(remainingQty(1000, 1200), 0);
    assert.equal(remainingQty(1050, 700), 350);
    assert.equal(remainingQty(null, 5), null);
  });

  test('stage status: completed / in progress / pending / no data', () => {
    assert.equal(stageStatus({ planned: 100, completed: 100, today: T }), 'completed');
    assert.equal(stageStatus({ planned: 100, completed: 40, today: T }), 'in-progress');
    assert.equal(stageStatus({ planned: 100, completed: 0, today: T }), 'pending');
    assert.equal(stageStatus({ planned: null, completed: 0, today: T }), 'no-data');
    assert.equal(stageStatus({ planned: 0, completed: 5, today: T }), 'in-progress', 'work done without a plan is never hidden');
  });

  test('a past planned end delays an open stage; it never completes it; a future end never delays', () => {
    assert.equal(stageStatus({ planned: 100, completed: 40, planEnd: '2026-12-01', today: T }), 'delayed');
    assert.equal(stageStatus({ planned: 100, completed: 0, planEnd: '2026-12-01', today: T }), 'delayed');
    assert.equal(stageStatus({ planned: 100, completed: 100, planEnd: '2026-12-01', today: T }), 'completed');
    assert.equal(stageStatus({ planned: 100, completed: 40, planEnd: '2026-12-30', today: T }), 'in-progress');
    assert.equal(stageStatus({ planned: 100, completed: 0, planEnd: T, today: T }), 'attention', 'due today: not late yet');
    assert.equal(stageStatus({ planned: 100, completed: 0, planStart: '2026-12-05', planEnd: '2026-12-20', today: T }), 'attention', 'should have started');
    assert.equal(stageStatus({ planned: 100, completed: 0, planStart: '2026-12-15', planEnd: '2026-12-20', today: T }), 'pending');
  });

  test('delay days: open past its end → today − end; finished late → actual end − end; on time → none', () => {
    assert.equal(daysBetween('2026-12-01', T), 8);
    assert.equal(delayDays('delayed', '2026-12-01', null, T), 8);
    assert.equal(delayDays('completed', '2026-12-01', '2026-12-04', T), 3);
    assert.equal(delayDays('completed', '2026-12-05', '2026-12-04', T), null);
    assert.equal(delayDays('in-progress', null, null, T), null);
    const s = stage({ completed: 450, plan: { start: '2026-11-20', end: '2026-12-05', quantity: null } });
    assert.deepEqual([s.status, s.delayDays, s.remaining, s.percent, s.actualEnd], ['delayed', 4, 550, 45, null]);
  });

  test('Dispatch: a past Dispatch Target makes an open dispatch late; a future one does not', () => {
    const d = (deadline: string, completed: number) => makeStage({ key: 'dispatch', group: 'dispatch', name: 'Dispatch', unit: 'Pcs', plannedSource: 'order', planned: 10000, completed, plan: null, actualStart: null, actualEnd: null, today: T, deadline });
    assert.equal(d('2026-12-30', 7000).status, 'in-progress');
    assert.equal(d('2026-12-01', 7000).status, 'delayed');
    assert.equal(d('2026-12-01', 10000).status, 'completed');
  });

  test('order status and completion', () => {
    const done = stage({ completed: 1000 });
    const half = stage({ completed: 500 });
    const late = stage({ completed: 100, plan: { start: null, end: '2026-12-01', quantity: null } });
    const dispatchDone = { ...stage({ completed: 1000 }), group: 'dispatch' as const, key: 'dispatch' };
    const nothing = stage();
    assert.equal(orderStatus([done, half, dispatchDone]), 'completed');
    assert.equal(orderStatus([done, late]), 'delayed');
    assert.equal(orderStatus([half, nothing]), 'in-progress');
    assert.equal(orderStatus([nothing, nothing]), 'pending');
    assert.equal(orderCompletion([done, half]), 75);
    assert.equal(orderCompletion([stage({ completed: 1500 }), nothing]), 50, 'an over-delivered stage counts as 100 % at most');
    assert.equal(orderCompletion([stage({ planned: null })]), null);
  });

  test('units are never added together', () => {
    const t = totalsByUnit([
      { unit: 'Kg', planned: 1100, completed: 850 }, { unit: 'Pcs', planned: 10000, completed: 6000 },
      { unit: 'Kg', planned: 1050, completed: 700 }, { unit: null, planned: 5, completed: 1 },
    ]);
    assert.deepEqual(t, [
      { unit: 'Kg', planned: 2150, completed: 1550 }, { unit: 'Pcs', planned: 10000, completed: 6000 }, { unit: '—', planned: 5, completed: 1 },
    ]);
  });
});
