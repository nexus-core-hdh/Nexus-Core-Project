// Production Tracking — the pure calculation rules (no database). production-tracking.service.ts
// collects the figures from the existing screens' services and passes them through these, so every
// rule lives in one place and is unit-tested (test/production-tracking/*.test.ts).
//
// Rules (user-confirmed 2026-12-09; see the service header for where each figure comes from):
//   Remaining  = Planned − Completed (never below 0; an over-delivery shows as > 100 %)
//   Progress % = Completed ÷ Planned × 100 (null when nothing is planned — never a division by 0)
//   Units are never added together: each stage keeps its own unit (Kg, Pcs, …).
//   Stage status:
//     completed  — Completed ≥ Planned (> 0)
//     delayed    — not completed and its planned end (Production Plan, or the Dispatch Target for
//                  Dispatch) is before today
//     attention  — not completed, nothing done yet, and its planned start (or end) is today or earlier
//     in-progress — something done, not completed
//     pending    — nothing done (and nothing overdue)
//     no-data    — nothing planned and nothing done (a stage this order does not use, as far as the ERP knows)
//   A past planned date alone never completes a stage; a future Dispatch Target never makes an order late.

export type StageStatus = 'completed' | 'in-progress' | 'pending' | 'delayed' | 'attention' | 'no-data';
export type OrderStatus = 'completed' | 'in-progress' | 'pending' | 'delayed';
export type StageGroup = 'yarn' | 'fabric' | 'cutting' | 'process' | 'outside' | 'packing' | 'dispatch';

export interface StagePlan { start: string | null; end: string | null; quantity: number | null }

export interface Stage {
  key: string;
  group: StageGroup;
  name: string;
  unit: string | null;
  /** Where Planned comes from: the Production Plan, the order quantity, the material requirement,
   *  the Cutting Card's Will Be Cut, or the quantity sent to the subcontractor. */
  plannedSource: 'plan' | 'order' | 'requirement' | 'will-be-cut' | 'sent' | null;
  planned: number | null;
  completed: number;
  remaining: number | null;
  percent: number | null;
  status: StageStatus;
  plan: StagePlan | null;
  actualStart: string | null;
  actualEnd: string | null;
  /** Days past the planned end: still open (overdue) or finished late. Null when on time / unplanned. */
  delayDays: number | null;
  /** Extra figures shown with the stage (e.g. Sent / Returned of a process). */
  extra?: Record<string, number | null>;
  note?: string | null;
}

export const r4 = (n: number) => Math.round(n * 10000) / 10000;
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));

/** Whole days from `a` to `b` (both "YYYY-MM-DD"); positive when b is later. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

export function progressPercent(planned: number | null, completed: number): number | null {
  if (planned == null || !(planned > 0)) return null;
  return Math.round((completed / planned) * 10000) / 100;
}

export function remainingQty(planned: number | null, completed: number): number | null {
  if (planned == null) return null;
  return r4(Math.max(0, planned - completed));
}

/** Status of one stage (rules in the header). `today` and the dates are "YYYY-MM-DD". */
export function stageStatus(s: { planned: number | null; completed: number; planStart?: string | null; planEnd?: string | null; today: string }): StageStatus {
  const planned = s.planned ?? 0;
  const done = s.completed > 0;
  if (planned > 0 && s.completed >= planned) return 'completed';
  if (!(planned > 0) && !done) return 'no-data';
  if (s.planEnd && s.planEnd < s.today) return 'delayed';
  if (!done && ((s.planStart && s.planStart <= s.today) || (s.planEnd && s.planEnd <= s.today))) return 'attention';
  return done ? 'in-progress' : 'pending';
}

/** Days late: open past its planned end → today − end; finished after it → actual end − end. */
export function delayDays(status: StageStatus, planEnd: string | null, actualEnd: string | null, today: string): number | null {
  if (!planEnd) return null;
  if (status === 'delayed') return Math.max(0, daysBetween(planEnd, today));
  if (status === 'completed' && actualEnd && actualEnd > planEnd) return daysBetween(planEnd, actualEnd);
  return null;
}

/** Builds a stage from its raw figures. */
export function makeStage(input: Omit<Stage, 'remaining' | 'percent' | 'status' | 'delayDays'> & { today: string; deadline?: string | null }): Stage {
  const { today, deadline, ...rest } = input;
  const planned = rest.planned == null ? null : r4(num(rest.planned));
  const completed = r4(Math.max(0, num(rest.completed)));
  const end = rest.plan?.end ?? deadline ?? null;
  const status = stageStatus({ planned, completed, planStart: rest.plan?.start ?? null, planEnd: end, today });
  const actualEnd = status === 'completed' ? rest.actualEnd : null;
  return {
    ...rest, planned, completed, actualEnd,
    remaining: remainingQty(planned, completed),
    percent: progressPercent(planned, completed),
    status,
    delayDays: delayDays(status, end, actualEnd, today),
  };
}

/** Order status from its stages and dispatch:
 *   completed   — Dispatch completed (everything ordered was shipped)
 *   delayed     — any stage delayed (incl. Dispatch past the Dispatch Target)
 *   in-progress — anything done on any stage
 *   pending     — nothing done yet */
export function orderStatus(stages: Stage[]): OrderStatus {
  const dispatch = stages.find((s) => s.group === 'dispatch');
  if (dispatch?.status === 'completed') return 'completed';
  if (stages.some((s) => s.status === 'delayed')) return 'delayed';
  if (stages.some((s) => s.completed > 0)) return 'in-progress';
  return 'pending';
}

/** Average progress of the stages that have something planned (each stage counts once, capped at
 *  100 % so one over-delivered stage can't hide another's shortfall). Null when nothing is planned. */
export function orderCompletion(stages: Stage[]): number | null {
  const counted = stages.filter((s) => s.percent != null);
  if (!counted.length) return null;
  return Math.round((counted.reduce((t, s) => t + Math.min(100, s.percent!), 0) / counted.length) * 100) / 100;
}

/** Group quantities per unit — never adds different units. Missing unit → "—". */
export function totalsByUnit(items: { unit: string | null; planned: number | null; completed: number }[]) {
  const out = new Map<string, { unit: string; planned: number; completed: number }>();
  for (const i of items) {
    const unit = i.unit ?? '—';
    const t = out.get(unit) ?? { unit, planned: 0, completed: 0 };
    t.planned = r4(t.planned + (i.planned ?? 0));
    t.completed = r4(t.completed + i.completed);
    out.set(unit, t);
  }
  return [...out.values()];
}
