// Sampling Flow scheduling — pure, dependency-free. The SAME file is kept at
// frontend/lib/plm/sample-flow-schedule.ts (the Request Tasks grid recalculates live with it); the backend
// recomputes with this copy before anything is saved, so the server is the authority.
// test/sample-flow/schedule-parity.test.ts proves the two copies give identical results.
//
// Rules (confirmed by the user 2026-12-01 from the reference screenshot):
//   • Item No = the task's PLM Template detail row number (the "Item" column: row position, 1-based).
//   • Previous Order No names the Item No this task follows. Blank → a root task.
//   • A root task starts on its own start date (default: the flow's Start Date).
//   • A dependent task starts the day after its predecessor ends:  start = predecessor start + duration + 1.
//   • A task ends on start + duration (end is the day before its successors may start).
//   • Delivery Date = the day after the last task ends = max(start + duration) + 1, over every task.
// Company working days (2026-12-03, working-days.ts): every "day" above is a WORKING day of the company's
// weekly calendar. A root task starting on an off-day starts on the next working day; Duration advances that
// many working days (end = start + duration working days); a dependent task starts on the first working day
// after its predecessor's end; Delivery Date = the first working day after the last end. With every weekday
// working (ALL_DAYS, the default when no calendar is given) this is exactly the calendar-day rule above.
// Weekly off-days only — public / company holidays are a separate, later feature.
// Manual start of a dependent task (user decision 2026-12-10): a task that follows another may be given its own
// start date. It must not be before the earliest start the rule gives (the first working day after its
// predecessor's end) — an earlier date is an error, never silently moved. An off-day moves to the next working day.
// Its successors are dated from it as usual.
// Dates are "YYYY-MM-DD" calendar days computed in UTC, so no time zone can shift the chosen day.
// A task whose predecessor is missing, has no date, or sits in a cycle gets NO date and an error —
// never an invented one; a schedule with any error has no Delivery Date and cannot be confirmed.

export interface ScheduleTaskInput {
  /** Stable key (template line id). */
  key: string;
  itemNo: number;
  previousOrderNo?: string | null;
  /** Days; null/undefined = not set yet (an error). */
  duration?: number | null;
  /** Its own start date ("YYYY-MM-DD"). Root task: defaults to the flow's start date. Dependent task: a manual start,
   *  on or after the earliest the rule gives; omitted = that earliest start. */
  start?: string | null;
}

export interface ScheduledTask {
  key: string;
  itemNo: number;
  /** The Item No this task follows (resolved from Previous Order No), or null for a root task. */
  predecessorItemNo: number | null;
  start: string | null;
  end: string | null;
  /** Why this task has no date / cannot be scheduled. */
  error: string | null;
}

export interface ScheduleResult {
  /** In dependency order: a task always comes after the task it follows (ties: earlier start, then Item No). */
  tasks: ScheduledTask[];
  deliveryDate: string | null;
  errors: string[];
}

import { ALL_DAYS, addWorkingDays, nextWorkingDay, parseWorkingDays } from "./working-days";

const DAY = 86_400_000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "YYYY-MM-DD" → epoch-day number (UTC), or null when not a real calendar day. */
export function toDayNumber(value: string | null | undefined): number | null {
  const m = ISO.exec(String(value ?? "").trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round(t / DAY);
}

export function fromDayNumber(n: number): string {
  return new Date(n * DAY).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string | null {
  const n = toDayNumber(date);
  return n == null ? null : fromDayNumber(n + days);
}

/** Previous Order No → the Item No it names; null for blank; NaN when it is not an Item No. */
export function parsePreviousOrderNo(value: string | null | undefined): number | null {
  const v = String(value ?? "").trim();
  if (!v) return null;
  return /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : NaN;
}

/** `workingDays`: the company's working weekdays (0 = Sunday … 6 = Saturday); omitted = every day. */
export function computeSchedule(input: ScheduleTaskInput[], flowStart: string, workingDays: readonly number[] = ALL_DAYS): ScheduleResult {
  const errors: string[] = [];
  const cal = parseWorkingDays(workingDays as number[]);
  if (!cal) return { tasks: [], deliveryDate: null, errors: ["The company has no working days set."] };
  const byItem = new Map<number, ScheduleTaskInput>();
  for (const t of input) {
    if (byItem.has(t.itemNo)) errors.push(`Item ${t.itemNo} appears twice.`);
    byItem.set(t.itemNo, t);
  }
  const startDay = toDayNumber(flowStart);
  if (startDay == null) errors.push("Enter a valid Start Date.");

  const out = new Map<string, ScheduledTask>();
  const pred = new Map<string, number | null>();
  for (const t of input) {
    const p = parsePreviousOrderNo(t.previousOrderNo);
    let error: string | null = null;
    if (Number.isNaN(p)) error = `Previous Order No "${String(t.previousOrderNo).trim()}" is not an Item No.`;
    else if (p != null && p === t.itemNo) error = `Item ${t.itemNo} cannot follow itself.`;
    else if (p != null && !byItem.has(p)) error = `Follows Item ${p}, which is not part of this flow.`;
    // Only a usable predecessor (an existing other item) takes part in cycle detection and dating.
    pred.set(t.key, Number.isNaN(p) || p === t.itemNo || (p != null && !byItem.has(p)) ? null : p);
    out.set(t.key, { key: t.key, itemNo: t.itemNo, predecessorItemNo: Number.isNaN(p) ? null : p, start: null, end: null, error });
  }

  // Cycles: follow each chain of predecessors; a chain that returns to a task already on it is circular.
  const state = new Map<number, "visiting" | "done">();
  const cyclic = new Set<number>();
  for (const t of input) {
    const path: number[] = [];
    let cur: number | null = t.itemNo;
    while (cur != null && byItem.has(cur) && state.get(cur) !== "done") {
      if (state.get(cur) === "visiting") {
        const loop = path.slice(path.indexOf(cur));
        loop.forEach((n) => cyclic.add(n));
        break;
      }
      state.set(cur, "visiting");
      path.push(cur);
      const p: number | null | undefined = pred.get(byItem.get(cur)!.key);
      cur = p == null || Number.isNaN(p) ? null : p;
    }
    path.forEach((n) => state.set(n, "done"));
  }
  if (cyclic.size) {
    const items = [...cyclic].sort((a, b) => a - b);
    errors.push(`Circular Previous Order No between Items ${items.join(", ")}.`);
    for (const n of items) out.get(byItem.get(n)!.key)!.error = `Circular dependency (Items ${items.join(", ")}).`;
  }

  // Dates, resolved recursively along each predecessor chain (memoised; cycles already excluded).
  const resolving = new Set<string>();
  const resolve = (t: ScheduleTaskInput): ScheduledTask => {
    const r = out.get(t.key)!;
    if (r.start != null || r.error || resolving.has(t.key)) return r;
    resolving.add(t.key);
    const p = pred.get(t.key);
    let start: number | null = null;
    if (p == null) {
      start = t.start ? toDayNumber(t.start) : startDay;
      if (start == null) r.error = t.start ? `Start date "${t.start}" is not a valid date.` : r.error;
      else start = nextWorkingDay(start, cal);
    } else {
      const before = resolve(byItem.get(p)!);
      if (before.end == null) r.error = `Waiting for Item ${p}, which has no date.`;
      else {
        const earliest = addWorkingDays(toDayNumber(before.end)!, 1, cal);
        if (!t.start) start = earliest;
        else {
          const own = toDayNumber(t.start);
          if (own == null) r.error = `Start date "${t.start}" is not a valid date.`;
          else if (nextWorkingDay(own, cal) < earliest) r.error = `Start date ${t.start} is before Item ${p} ends (${before.end}); the earliest start is ${fromDayNumber(earliest)}.`;
          else start = nextWorkingDay(own, cal);
        }
      }
    }
    if (start != null) {
      r.start = fromDayNumber(start);
      const d = t.duration;
      if (d == null || !Number.isInteger(d) || d < 0) r.error = "Enter a Duration (whole days, 0 or more).";
      else r.end = fromDayNumber(addWorkingDays(start, d, cal));
    }
    resolving.delete(t.key);
    return r;
  };
  for (const t of input) resolve(t);

  for (const r of out.values()) if (r.error && !cyclic.has(r.itemNo)) errors.push(`Item ${r.itemNo}: ${r.error}`);

  // Dependency order: Kahn's algorithm, ready tasks taken by (start, Item No); undatable ones last.
  const children = new Map<number, ScheduledTask[]>();
  const roots: ScheduledTask[] = [];
  for (const r of out.values()) {
    const p = r.predecessorItemNo;
    if (p != null && p !== r.itemNo && byItem.has(p) && !cyclic.has(r.itemNo)) {
      if (!children.has(p)) children.set(p, []);
      children.get(p)!.push(r);
    } else roots.push(r);
  }
  const rank = (r: ScheduledTask) => [r.start == null ? Number.MAX_SAFE_INTEGER : toDayNumber(r.start)!, r.itemNo];
  const cmp = (a: ScheduledTask, b: ScheduledTask) => { const [x1, y1] = rank(a); const [x2, y2] = rank(b); return x1 - x2 || y1 - y2; };
  const ready = [...roots].sort(cmp);
  const ordered: ScheduledTask[] = [];
  while (ready.length) {
    const r = ready.shift()!;
    ordered.push(r);
    const next = children.get(r.itemNo) || [];
    for (const c of next) { ready.push(c); }
    ready.sort(cmp);
  }

  const ends = ordered.map((r) => (r.end ? toDayNumber(r.end)! : null));
  const deliveryDate = errors.length || !ordered.length || ends.some((e) => e == null)
    ? null
    : fromDayNumber(addWorkingDays(Math.max(...(ends as number[])), 1, cal));
  return { tasks: ordered, deliveryDate, errors };
}

/**
 * Dependency order of SAVED tasks (a saved flow's own dates — never recalculated): a task always comes after
 * the task it follows; ready tasks by their saved start, then Item No. Used to show / step through a saved flow,
 * so a later change of the company's calendar can't reorder it.
 */
export function orderSavedTasks<T extends { itemNo: number; previousItemNo: number | null; plannedStart: string | null }>(tasks: T[]): T[] {
  const byItem = new Map(tasks.map((t) => [t.itemNo, t]));
  const children = new Map<number, T[]>();
  const ready: T[] = [];
  for (const t of tasks) {
    const p = t.previousItemNo;
    if (p != null && p !== t.itemNo && byItem.has(p)) (children.get(p) ?? children.set(p, []).get(p)!).push(t);
    else ready.push(t);
  }
  const day = (t: T) => toDayNumber(t.plannedStart) ?? Number.MAX_SAFE_INTEGER;
  const cmp = (a: T, b: T) => day(a) - day(b) || a.itemNo - b.itemNo;
  ready.sort(cmp);
  const out: T[] = [];
  const seen = new Set<number>();
  while (ready.length) {
    const t = ready.shift()!;
    if (seen.has(t.itemNo)) continue;
    seen.add(t.itemNo);
    out.push(t);
    ready.push(...(children.get(t.itemNo) || []));
    ready.sort(cmp);
  }
  // Anything left (a saved cycle) keeps its Item No order at the end — never dropped.
  return [...out, ...tasks.filter((t) => !seen.has(t.itemNo)).sort((a, b) => a.itemNo - b.itemNo)];
}

/** The earliest start of a task that follows a task ending on `predecessorEnd` (the first working day after it). */
export function earliestStartAfter(predecessorEnd: string, workingDays: readonly number[] = ALL_DAYS): string | null {
  const end = toDayNumber(predecessorEnd);
  const cal = parseWorkingDays(workingDays as number[]);
  return end == null || !cal ? null : fromDayNumber(addWorkingDays(end, 1, cal));
}

export interface FlowRowForShift {
  key: string;
  itemNo: number;
  previousOrderNo?: string | null;
  /** Ticked Delete in Request Tasks: the task is left out of this flow. */
  removed: boolean;
}

export interface DependencyShift {
  key: string;
  itemNo: number;
  /** The removed Item No the task named. */
  from: number;
  /** The Item No it now follows; null = it became a root task (starts on its own / the flow's Start Date). */
  to: number | null;
}

/**
 * Auto-shift past removed tasks (user request 2026-12-09; rule confirmed by the user 2026-12-10): a kept task whose
 * Previous Order No names a removed task now follows the NEAREST EARLIER KEPT row by Item No (O) — the closest row
 * before the removed one that is still in the flow, whatever its Sample Type (never the task itself). With no kept
 * row before it the task becomes a root (its own / the flow's Start Date). E.g. 4 Printing, 5 Finishing (removed),
 * 6 Packing (P 5) → Packing follows 4. Computed from the final set of removed rows only, so the order Delete was
 * ticked in does not matter, and un-ticking Delete gives back the rows' own values (they are never overwritten).
 * A shift that closes a loop is not hidden: computeSchedule reports it as circular.
 * Returns the Previous Order No to use for every KEPT task (by key) and the shifts made.
 */
export function shiftPastRemoved(rows: FlowRowForShift[]): { previousOrderNo: Map<string, string | null>; shifts: DependencyShift[] } {
  const byItem = new Map<number, FlowRowForShift>();
  for (const r of rows) if (!byItem.has(r.itemNo)) byItem.set(r.itemNo, r);
  const keptItems = [...new Set(rows.filter((r) => !r.removed).map((r) => r.itemNo))].sort((x, y) => x - y);
  const previousOrderNo = new Map<string, string | null>();
  const shifts: DependencyShift[] = [];
  for (const r of rows) {
    if (r.removed) continue;
    const own = String(r.previousOrderNo ?? "").trim() || null;
    previousOrderNo.set(r.key, own);
    const p = parsePreviousOrderNo(own);
    if (p == null || Number.isNaN(p) || !byItem.get(p)?.removed) continue;
    let to: number | null = null;
    for (let i = keptItems.length - 1; i >= 0; i--) {
      const n = keptItems[i];
      if (n < p && n !== r.itemNo) { to = n; break; }
    }
    previousOrderNo.set(r.key, to == null ? null : String(to));
    shifts.push({ key: r.key, itemNo: r.itemNo, from: p, to });
  }
  shifts.sort((a, b) => a.itemNo - b.itemNo);
  return { previousOrderNo, shifts };
}
