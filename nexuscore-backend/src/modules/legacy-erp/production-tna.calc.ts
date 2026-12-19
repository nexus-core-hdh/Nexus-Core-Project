// Production TNA — the pure rules (no database), unit-tested in test/production-tna/calc-unit.test.ts.
//
// Rules (user decisions 2026-12-12, memory production-tna-decisions; dates reuse the user-confirmed Sampling Flow
// schedule rule, sample-flow-schedule.ts, on the company's working days):
//   • Item No = the row's position (1-based). Previous Order No names the Item No a row follows; blank → the row
//     starts on the TNA Start Date. A following row starts on the first working day after its predecessor ends.
//   • End = Start + Duration working days (Duration 0 → ends the day it starts).
//   • Only rows In Use are planned. An In Use row may not follow a row that is not In Use, and an In Use Process may
//     appear only once (the Work Order's Production Plan holds one row per Process).
//   • Actual Start / End come ONLY from Production Tracking (Order Manufacturing Entry): never invented. Actual
//     Duration = working days from Actual Start to Actual End by the same convention as planned (End − Start),
//     known only once the process is completed.
//   • Status of an order's TNA process:
//       On Hold      — manually put on hold (with a reason) and not completed
//       Completed    — Production Tracking's stage is completed
//       Delayed      — not completed and its planned end has passed
//       In Progress  — something done, not completed
//       Not Started  — nothing done yet (`due` when its planned start has come)
//     Delay Days, Completion % are Production Tracking's own figures for the stage (same rules everywhere).
import { toDayNumber } from '../plm/sample-flow-schedule';
import {
  DEP_CONDITIONS, DURATION_RULES, formatPredecessors, resolveDependencies, scheduleNetwork, validateGraph,
  type DepCondition, type Dependency, type DurationRule,
} from './line-tna-schedule';
import { isWorkingDay } from '../plm/working-days';
import { daysBetween, type Stage } from './production-tracking.calc';

export type TnaStatus = 'not-started' | 'in-progress' | 'completed' | 'delayed' | 'on-hold';
export const TNA_STATUSES: TnaStatus[] = ['not-started', 'in-progress', 'completed', 'delayed', 'on-hold'];

export interface TnaLineInput {
  id?: number | null;
  previousOrderNo?: string | null;
  sampleTypeId?: string | null;
  processId?: number | string | null;
  activityExplanation?: string | null;
  durationDays?: number | string | null;
  resourceId?: number | string | null;
  capacity?: number | string | null;
  explanation?: string | null;
  specialCode?: string | null;
  inUse?: boolean | null;
  // Line-wise TNA (2026-12-19, line-tna-schedule.ts):
  /** Type / lag per predecessor named in Previous Order No. (omitted → FS + 0). */
  dependencies?: { itemNo?: unknown; type?: unknown; lagDays?: unknown }[] | null;
  dependencyCondition?: string | null;
  parallelGroup?: string | null;
  durationRule?: string | null;
  quantityBasis?: string | null;
  unitId?: number | string | null;
  dailyCapacity?: number | string | null;
  departmentCardId?: string | null;
  supervisorEmployeeId?: string | null;
  teamId?: number | string | null;
  mandatory?: boolean | null;
}

export const QUANTITY_BASES = ['allocation', 'manual'] as const;
export type QuantityBasis = (typeof QUANTITY_BASES)[number];

export interface CleanTnaLine {
  id: number | null;
  itemNo: number;
  previousOrderNo: string | null;
  sampleTypeId: string | null;
  processId: number;
  activityExplanation: string | null;
  durationDays: number;
  resourceId: number | null;
  capacity: number | null;
  explanation: string | null;
  specialCode: string | null;
  inUse: boolean;
  deps: Dependency[];
  dependencyCondition: DepCondition;
  parallelGroup: string | null;
  durationRule: DurationRule;
  quantityBasis: QuantityBasis;
  unitId: number | null;
  dailyCapacity: number | null;
  departmentCardId: string | null;
  supervisorEmployeeId: string | null;
  teamId: number | null;
  mandatory: boolean;
}

export const MAX_TNA_LINES = 200;
export const MAX_DURATION_DAYS = 3650;

const txt = (v: unknown, max: number, label: string, at: string): string | null => {
  const s = v == null ? '' : String(v).trim();
  if (!s) return null;
  if (s.length > max) throw new Error(`${at}: ${label} is ${s.length} characters — at most ${max}`);
  return s;
};
const posInt = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : NaN;
};

/** Validates the Process Details grid (throws Error with a user-facing message). Item No = position. */
export function cleanTnaLines(input: unknown): CleanTnaLine[] {
  if (!Array.isArray(input)) throw new Error('Process Details must be a list');
  if (!input.length) throw new Error('Add at least one process row');
  if (input.length > MAX_TNA_LINES) throw new Error(`At most ${MAX_TNA_LINES} process rows`);
  const lines = input.map((raw: TnaLineInput, i): CleanTnaLine => {
    const at = `Row ${i + 1}`;
    const r = (raw ?? {}) as TnaLineInput;
    const processId = posInt(r.processId);
    if (processId == null) throw new Error(`${at}: Process is required`);
    if (Number.isNaN(processId)) throw new Error(`${at}: Process is not valid`);
    const d = r.durationDays == null || r.durationDays === '' ? 0 : Number(r.durationDays);
    if (!Number.isInteger(d) || d < 0 || d > MAX_DURATION_DAYS) throw new Error(`${at}: Duration (Days) must be a whole number from 0 to ${MAX_DURATION_DAYS}`);
    const resourceId = posInt(r.resourceId);
    if (Number.isNaN(resourceId)) throw new Error(`${at}: Resource is not valid`);
    let capacity: number | null = null;
    if (r.capacity != null && String(r.capacity).trim() !== '') {
      capacity = Number(r.capacity);
      if (!Number.isFinite(capacity) || capacity < 0 || capacity > 1e12) throw new Error(`${at}: Capacity must be 0 or more`);
    }
    const deps = resolveDependencies(txt(r.previousOrderNo, 100, 'Previous Order No.', at), r.dependencies, at);
    const cond = String(r.dependencyCondition ?? 'AND').toUpperCase() as DepCondition;
    if (!DEP_CONDITIONS.includes(cond)) throw new Error(`${at}: Dependency Condition must be AND or OR`);
    const rule = String(r.durationRule ?? 'fixed').toLowerCase() as DurationRule;
    if (!DURATION_RULES.includes(rule)) throw new Error(`${at}: Duration Rule must be fixed, quantity or line`);
    const basis = String(r.quantityBasis ?? 'allocation').toLowerCase() as QuantityBasis;
    if (!QUANTITY_BASES.includes(basis)) throw new Error(`${at}: Quantity Basis must be allocation or manual`);
    let dailyCapacity: number | null = null;
    if (r.dailyCapacity != null && String(r.dailyCapacity).trim() !== '') {
      dailyCapacity = Number(r.dailyCapacity);
      if (!Number.isFinite(dailyCapacity) || dailyCapacity < 0 || dailyCapacity > 1e12) throw new Error(`${at}: Daily Capacity must be 0 or more`);
    }
    if (rule === 'quantity' && !(dailyCapacity && dailyCapacity > 0)) throw new Error(`${at}: a quantity-based duration needs a Daily Capacity`);
    const unitId = posInt(r.unitId);
    if (Number.isNaN(unitId)) throw new Error(`${at}: Unit is not valid`);
    const teamId = posInt(r.teamId);
    if (Number.isNaN(teamId)) throw new Error(`${at}: Team is not valid`);
    const parallelGroup = txt(r.parallelGroup, 20, 'Parallel Group', at);
    const id = posInt(r.id);
    return {
      id: id != null && !Number.isNaN(id) ? id : null,
      itemNo: i + 1,
      previousOrderNo: deps.length ? formatPredecessors(deps.map((d) => d.itemNo)) : null,
      sampleTypeId: txt(r.sampleTypeId, 64, 'Sample Type', at),
      processId,
      activityExplanation: txt(r.activityExplanation, 200, 'Activity Explanation', at),
      durationDays: d,
      resourceId,
      capacity,
      explanation: txt(r.explanation, 500, 'Explanation', at),
      specialCode: txt(r.specialCode, 50, 'Special Code', at),
      inUse: r.inUse !== false,
      deps,
      dependencyCondition: cond,
      parallelGroup,
      durationRule: rule,
      quantityBasis: basis,
      unitId,
      dailyCapacity,
      departmentCardId: txt(r.departmentCardId, 64, 'Department', at),
      supervisorEmployeeId: txt(r.supervisorEmployeeId, 64, 'Supervisor', at),
      teamId,
      mandatory: r.mandatory !== false,
    };
  });
  // Self / unknown / inactive predecessors, circular chains, parallel-group members following each other.
  validateGraph(lines.map((l) => ({ itemNo: l.itemNo, inUse: l.inUse, deps: l.deps, parallelGroup: l.parallelGroup })));
  const seenProcess = new Map<number, number>();
  for (const l of lines) {
    if (l.inUse) {
      const other = seenProcess.get(l.processId);
      if (other) throw new Error(`Row ${l.itemNo}: this Process is already on row ${other} — a Production Plan holds each Process once`);
      seenProcess.set(l.processId, l.itemNo);
    }
  }
  if (!lines.some((l) => l.inUse)) throw new Error('At least one process row must be In Use');
  return lines;
}

/**
 * Planned Start / End of each In Use line from the TNA Start Date (order level, before line allocation): the
 * dependency engine (line-tna-schedule.ts) with each row's Duration. A row with a single Finish-to-Start predecessor
 * dates exactly as before (the Sampling Flow rule). Quantity / line-capacity durations apply per production line.
 */
export function scheduleTna(
  lines: (Pick<CleanTnaLine, 'itemNo' | 'durationDays' | 'inUse'> & { deps?: Dependency[]; dependencyCondition?: DepCondition })[],
  startDate: string, workingDays: readonly number[],
) {
  const used = lines.filter((l) => l.inUse);
  const res = scheduleNetwork(used.map((l) => ({
    key: String(l.itemNo), itemNo: l.itemNo, span: l.durationDays, deps: l.deps ?? [], condition: l.dependencyCondition ?? 'AND',
  })), startDate, workingDays);
  const byItem = new Map(res.nodes.map((t) => [t.itemNo, t]));
  return {
    errors: res.errors,
    finishDate: res.finish,
    dates: new Map(used.map((l) => [l.itemNo, { start: byItem.get(l.itemNo)?.earliestStart ?? null, end: byItem.get(l.itemNo)?.earliestFinish ?? null }])),
  };
}

/** Working days from `start` to `end` (End − Start, the planned-duration convention); null without both dates. */
export function workingDaysBetween(start: string | null, end: string | null, workingDays: readonly number[]): number | null {
  const a = toDayNumber(start);
  const b = toDayNumber(end);
  if (a == null || b == null || b < a) return null;
  let n = 0;
  for (let d = a + 1; d <= b; d++) if (isWorkingDay(d, workingDays)) n++;
  return n;
}

export interface TnaLineActual {
  status: TnaStatus;
  /** Planned start has come and nothing is done yet (shown with Not Started). */
  due: boolean;
  actualStart: string | null;
  actualEnd: string | null;
  actualDuration: number | null;
  delayDays: number | null;
  completion: number | null;
}

/** The order's TNA process figures from its Production Tracking stage (undefined → nothing known yet). */
export function tnaLineActual(stage: Stage | undefined, onHold: boolean, workingDays: readonly number[]): TnaLineActual {
  const s = stage?.status ?? 'no-data';
  const completed = s === 'completed';
  const actualStart = stage?.actualStart ?? null;
  const actualEnd = completed ? stage?.actualEnd ?? null : null;
  const status: TnaStatus = onHold && !completed ? 'on-hold'
    : completed ? 'completed'
      : s === 'delayed' ? 'delayed'
        : s === 'in-progress' ? 'in-progress'
          : 'not-started';
  return {
    status,
    due: status === 'not-started' && s === 'attention',
    actualStart,
    actualEnd,
    actualDuration: completed ? workingDaysBetween(actualStart, actualEnd, workingDays) : null,
    delayDays: stage?.delayDays ?? null,
    completion: stage?.percent ?? null,
  };
}

// ── Merchandising milestones (TNA Sheet) ─────────────────────────────────────────────────────────────────────────
// A process with no Order Manufacturing Entry (Lab Dip, Size Set, PPS approval, Testing, Photo Shoot …) is recorded by
// hand, as on the "TNA SHEET MERCH" workbook: a status (with its round V-1, V-2 …), the Submit date and the Approved /
// Received date. Only what was recorded is shown: no date is filled in for the user.

export const MILESTONE_STATUSES = ['pending', 'wip', 'submitted', 'approved', 'rejected', 'repeat', 'not-required', 'in-transit', 'fabric-so', 'received', 'dispatched'] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];
/** Achieved: needs its Approved / Received date. */
export const MILESTONE_DONE: readonly MilestoneStatus[] = ['approved', 'received'];
/** Nothing to do for this order (counted as complete, no dates). */
export const MILESTONE_NOT_APPLICABLE: readonly MilestoneStatus[] = ['not-required', 'repeat'];
/** Statuses that may carry a round (V-1, V-2 …). */
export const MILESTONE_ROUNDED: readonly MilestoneStatus[] = ['submitted', 'approved', 'rejected', 'dispatched'];

export interface MilestoneInput { status: MilestoneStatus | null; round: number | null; submittedAt: string | null; doneAt: string | null; remarks: string | null }

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validIso = (v: string) => ISO.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** Validates a milestone entry (throws Error with the message to show). Status null clears the entry. */
export function cleanMilestone(body: unknown, today: string): MilestoneInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
  const status = str(b.status) as MilestoneStatus | null;
  if (status && !MILESTONE_STATUSES.includes(status)) throw new Error('Status is not valid');
  const remarks = str(b.remarks);
  if (remarks && remarks.length > 500) throw new Error('Remarks are at most 500 characters');
  if (!status) return { status: null, round: null, submittedAt: null, doneAt: null, remarks };
  const date = (v: unknown, label: string) => {
    const d = str(v);
    if (!d) return null;
    if (!validIso(d)) throw new Error(`${label} is not a valid date`);
    if (d > today) throw new Error(`${label} can't be in the future`);
    return d;
  };
  let submittedAt = date(b.submittedAt, 'Submit date');
  let doneAt = date(b.doneAt, status === 'received' ? 'Received date' : 'Approved date');
  const roundRaw = str(b.round);
  let round: number | null = null;
  if (roundRaw != null) {
    round = Number(roundRaw);
    if (!Number.isInteger(round) || round < 1 || round > 20) throw new Error('Round must be a whole number from 1 to 20');
  }
  if (MILESTONE_NOT_APPLICABLE.includes(status)) { submittedAt = null; doneAt = null; round = null; }
  if (!MILESTONE_ROUNDED.includes(status)) round = null;
  if (MILESTONE_DONE.includes(status) && !doneAt) throw new Error(status === 'received' ? 'Enter the Received date' : 'Enter the Approved date');
  if (!MILESTONE_DONE.includes(status) && doneAt) throw new Error('An Approved / Received date needs the status Approved or Received');
  if (submittedAt && doneAt && doneAt < submittedAt) throw new Error("The Approved / Received date can't be before the Submit date");
  return { status, round, submittedAt, doneAt, remarks };
}

/** Status label as on the sheet: "V-2 Approved", "Not Required" … */
export function milestoneLabel(status: MilestoneStatus | null, round: number | null): string | null {
  if (!status) return null;
  const name: Record<MilestoneStatus, string> = {
    pending: 'Pending', wip: 'WIP', submitted: 'Submitted', approved: 'Approved', rejected: 'Rejected', repeat: 'Repeat', 'not-required': 'Not Required',
    'in-transit': 'In Transit', 'fabric-so': 'Fabric S/O', received: 'Received', dispatched: 'Dispatched',
  };
  return round ? `V-${round} ${name[status]}` : name[status];
}

/** A hand-recorded milestone's figures, in the same shape as a production process (calendar-day delays, like Production Tracking). */
export function tnaMilestoneActual(
  m: { status: MilestoneStatus; submittedAt: string | null; doneAt: string | null },
  plan: { start: string | null; end: string | null }, today: string, onHold: boolean, workingDays: readonly number[],
): TnaLineActual {
  if (MILESTONE_NOT_APPLICABLE.includes(m.status)) {
    return { status: 'completed', due: false, actualStart: null, actualEnd: null, actualDuration: null, delayDays: null, completion: null };
  }
  const done = MILESTONE_DONE.includes(m.status);
  const actualStart = m.submittedAt ?? (done ? m.doneAt : null);
  const actualEnd = done ? m.doneAt : null;
  const late = !done && !!plan.end && plan.end < today;
  const started = actualStart != null || m.status !== 'pending';
  const status: TnaStatus = done ? 'completed' : onHold ? 'on-hold' : late ? 'delayed' : started ? 'in-progress' : 'not-started';
  const delayDays = !plan.end ? null
    : done ? (actualEnd && actualEnd > plan.end ? daysBetween(plan.end, actualEnd) : null)
      : late ? Math.max(0, daysBetween(plan.end, today)) : null;
  return {
    status,
    due: status === 'not-started' && !!plan.start && plan.start <= today,
    actualStart,
    actualEnd,
    actualDuration: done && actualStart && actualEnd ? workingDaysBetween(actualStart, actualEnd, workingDays) : null,
    delayDays,
    completion: done ? 100 : 0,
  };
}

/** Overall progress of an order's TNA: average completion of its processes (each capped at 100 %), null when none is measurable. */
export function tnaProgress(lines: { completion: number | null }[]): number | null {
  const counted = lines.filter((l) => l.completion != null);
  if (!counted.length) return null;
  return Math.round((counted.reduce((t, l) => t + Math.min(100, l.completion!), 0) / counted.length) * 100) / 100;
}

/** Average of the known values (2 decimals), null when none. */
export function average(values: (number | null)[]): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null;
}

// ── TNA Sheet (merchandising tracker layout: one row per order, a column group per process) ────────────────────────

/** The sheet's process columns: every process of the shown orders, in TNA row order (first appearance breaks ties). */
export function sheetColumns<L extends { processId: number; itemNo: number; processCode: string | null; processName: string }>(orders: { lines: L[] }[]) {
  const seen = new Map<number, { processId: number; processCode: string | null; processName: string; rank: number; first: number }>();
  let n = 0;
  for (const o of orders) for (const l of o.lines) {
    const cur = seen.get(l.processId);
    if (!cur) seen.set(l.processId, { processId: l.processId, processCode: l.processCode, processName: l.processName, rank: l.itemNo, first: n++ });
    else cur.rank = Math.min(cur.rank, l.itemNo);
  }
  return [...seen.values()].sort((a, b) => a.rank - b.rank || a.first - b.first).map(({ processId, processCode, processName }) => ({ processId, processCode, processName }));
}

export type SheetOrderStatus = 'ready' | 'overdue' | 'on-hold' | 'in-progress' | 'not-started';
export const SHEET_ORDER_STATUS_LABEL: Record<SheetOrderStatus, string> = {
  ready: '✓ Production Ready', overdue: '⚠ Overdue', 'on-hold': '❚❚ On Hold', 'in-progress': '● In Progress', 'not-started': '○ Not Started',
};
/** The order's overall TNA status, as the workbook's "Day for Production" column: all done → Ready; any late → Overdue. */
export function sheetOrderStatus(lines: { status: TnaStatus }[]): SheetOrderStatus {
  if (lines.length && lines.every((l) => l.status === 'completed')) return 'ready';
  if (lines.some((l) => l.status === 'delayed')) return 'overdue';
  if (lines.some((l) => l.status === 'on-hold')) return 'on-hold';
  if (lines.some((l) => l.status !== 'not-started')) return 'in-progress';
  return 'not-started';
}

const TNA_STATUS_TEXT: Record<TnaStatus, string> = { 'not-started': 'Not Started', 'in-progress': 'In Progress', completed: 'Completed', delayed: 'Delayed', 'on-hold': 'On Hold' };
/** A process cell's status text: the milestone as recorded ("V-2 Approved"), else the production status with its %; "+N d" when late. */
export function sheetCellText(l: { status: TnaStatus; completion: number | null; delayDays: number | null; source: 'production' | 'milestone' | null; milestone: { label: string | null } }): string {
  const base = l.source === 'milestone' && l.milestone.label ? l.milestone.label
    : l.status === 'in-progress' || l.status === 'delayed' ? `${TNA_STATUS_TEXT[l.status]}${l.completion != null ? ` ${Math.round(l.completion)}%` : ''}`
      : TNA_STATUS_TEXT[l.status];
  return l.delayDays ? `${base} (+${l.delayDays} d)` : base;
}
