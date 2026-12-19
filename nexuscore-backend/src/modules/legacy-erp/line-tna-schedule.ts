// Line-wise Production TNA — dependency + scheduling engine (pure, no I/O). Unit-tested in
// test/line-tna/schedule-unit.test.ts. User decisions 2026-12-19 (memory line-wise-tna-decisions).
//
// Previous Order No. stays the user's dependency field: "5" or "5, 6" names the Item No(s) a row follows. Each named
// predecessor may carry a type and a lag in the dependency editor (stored normalized in ProductionTnaDependency, never
// as a free string); a predecessor without details is Finish-to-Start with no lag — exactly the existing single
// Previous Order No. rule, so every existing TNA schedules to the same dates.
//
// Convention (the user-confirmed Sampling Flow / Production TNA rule, on the company's working days):
//   • A process occupies Start … End where End = Start + Span working days (Span = Duration; Duration 0 ends the day
//     it starts).
//   • FS  successor starts on the first working day after the predecessor ends   (+ lag working days)
//   • SS  successor starts no earlier than the predecessor starts                 (+ lag)
//   • FF  successor ends no earlier than the predecessor ends                     (+ lag)
//   • SF  successor ends no earlier than the predecessor starts                   (+ lag)
//   Lag > 0 waits, lag < 0 is a lead (overlap). No process starts before the schedule's start date.
//   • Condition AND (default): every predecessor's constraint must hold (latest wins).
//     Condition OR: the first predecessor to allow it is enough (earliest wins).
//   • Duration rule: fixed = the row's Duration; quantity = ceil(planned quantity ÷ daily capacity) production days
//     (Span = days − 1); line = the same with the production line's daily capacity. A quantity rule with no capacity is
//     an error, never a guessed duration.
//   • Critical path (CPM): forward pass = Earliest Start / Finish (the planned dates); backward pass from the schedule
//     finish = Latest Start / Finish; Float = Latest Start − Earliest Start in working days; Float 0 = critical.
//     OR-condition successors are treated like AND in the backward pass (conservative float).
//   • Target date: a finish after it is a delay (working days), reported as a warning — the schedule is never squeezed
//     to fit.

import { fromDayNumber, toDayNumber } from '../plm/sample-flow-schedule';
import { isWorkingDay, parseWorkingDays } from '../plm/working-days';

export const DEP_TYPES = ['FS', 'SS', 'FF', 'SF'] as const;
export type DepType = (typeof DEP_TYPES)[number];
export const DEP_CONDITIONS = ['AND', 'OR'] as const;
export type DepCondition = (typeof DEP_CONDITIONS)[number];
export const DURATION_RULES = ['fixed', 'quantity', 'line'] as const;
export type DurationRule = (typeof DURATION_RULES)[number];
export const MAX_LAG_DAYS = 365;

export interface Dependency { itemNo: number; type: DepType; lagDays: number }

/** "5", "5, 6", "5;6", "5 6" → [5, 6]. Throws a user-facing message for anything that is not a list of Item Nos. */
export function parsePredecessorList(value: string | null | undefined): number[] {
  const v = String(value ?? '').trim();
  if (!v) return [];
  const parts = v.split(/[\s,;+]+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p) || Number(p) <= 0) throw new Error(`"${p}" is not an Item No.`);
    const n = Number(p);
    if (out.includes(n)) throw new Error(`Item No. ${n} is named twice`);
    out.push(n);
  }
  return out;
}

/** The canonical text of a predecessor list ("5, 6"), as the Previous Order No. column shows it. */
export const formatPredecessors = (items: number[]) => items.join(', ');

/**
 * The row's dependencies: every Item No in Previous Order No., with its details from `details` (type / lag) when given,
 * else FS + 0. The text is the source: details for an Item No no longer in Previous Order No. (the user edited the
 * text after setting them) are dropped, never turned into a dependency.
 */
export function resolveDependencies(previousOrderNo: string | null | undefined, details: unknown, at: string): Dependency[] {
  let items: number[];
  try { items = parsePredecessorList(previousOrderNo); } catch (e: any) { throw new Error(`${at}: Previous Order No. — ${e.message}`); }
  const byItem = new Map<number, { type: DepType; lagDays: number }>();
  if (details != null) {
    if (!Array.isArray(details)) throw new Error(`${at}: dependency details must be a list`);
    for (const d of details as any[]) {
      const itemNo = Number(d?.itemNo);
      if (!Number.isInteger(itemNo) || itemNo <= 0) throw new Error(`${at}: a dependency names no valid Item No.`);
      if (!items.includes(itemNo)) continue;
      const type = String(d?.type ?? 'FS').toUpperCase() as DepType;
      if (!DEP_TYPES.includes(type)) throw new Error(`${at}: dependency type must be FS, SS, FF or SF`);
      const lag = d?.lagDays == null || d.lagDays === '' ? 0 : Number(d.lagDays);
      if (!Number.isInteger(lag) || Math.abs(lag) > MAX_LAG_DAYS) throw new Error(`${at}: lag / lead must be a whole number of days from -${MAX_LAG_DAYS} to ${MAX_LAG_DAYS}`);
      byItem.set(itemNo, { type, lagDays: lag });
    }
  }
  return items.map((itemNo) => ({ itemNo, ...(byItem.get(itemNo) ?? { type: 'FS' as DepType, lagDays: 0 }) }));
}

export interface GraphNode { itemNo: number; inUse: boolean; deps: Dependency[]; parallelGroup?: string | null }

/**
 * Validates the dependency graph of a template: self-dependency, unknown predecessor, an In Use row following a row
 * that is not In Use, circular chains, and members of one parallel group depending on each other. Throws the first
 * problem as a user-facing message.
 */
export function validateGraph(nodes: GraphNode[]): void {
  const byItem = new Map(nodes.map((n) => [n.itemNo, n]));
  for (const n of nodes) {
    for (const d of n.deps) {
      if (d.itemNo === n.itemNo) throw new Error(`Row ${n.itemNo}: a row cannot follow itself`);
      const p = byItem.get(d.itemNo);
      if (!p) throw new Error(`Row ${n.itemNo}: Previous Order No. ${d.itemNo} is not a row of this TNA`);
      if (n.inUse && !p.inUse) throw new Error(`Row ${n.itemNo}: it follows row ${d.itemNo}, which is not In Use`);
      if (n.parallelGroup && p.parallelGroup && n.parallelGroup === p.parallelGroup) {
        throw new Error(`Row ${n.itemNo}: it follows row ${d.itemNo} of the same parallel group "${n.parallelGroup}" — processes of one group run side by side`);
      }
    }
  }
  const cycle = findCycle(nodes.filter((n) => n.inUse));
  if (cycle) throw new Error(`Circular dependency: ${cycle.join(' → ')}`);
}

/** A circular chain of Item Nos (first = last), or null. Only edges between the given nodes count. */
export function findCycle(nodes: { itemNo: number; deps: { itemNo: number }[] }[]): number[] | null {
  const byItem = new Map(nodes.map((n) => [n.itemNo, n]));
  const state = new Map<number, 1 | 2>();
  const stack: number[] = [];
  const visit = (i: number): number[] | null => {
    state.set(i, 1);
    stack.push(i);
    for (const d of byItem.get(i)!.deps) {
      if (!byItem.has(d.itemNo)) continue;
      const s = state.get(d.itemNo);
      if (s === 1) return [...stack.slice(stack.indexOf(d.itemNo)), d.itemNo];
      if (s == null) { const c = visit(d.itemNo); if (c) return c; }
    }
    stack.pop();
    state.set(i, 2);
    return null;
  };
  for (const n of [...nodes].sort((a, b) => a.itemNo - b.itemNo)) {
    if (state.get(n.itemNo) == null) { const c = visit(n.itemNo); if (c) return c; }
  }
  return null;
}

// ── working-day index space ────────────────────────────────────────────────────────────────────────────────────────

/** Maps calendar days to a gap-free index of working days (and back), for the company's weekly calendar. */
export class WorkingCalendar {
  private readonly perWeek: number;
  private readonly offsets: number[]; // the working day offsets 0..6 inside a 7-day block starting at a multiple of 7
  constructor(readonly workingDays: readonly number[]) {
    const wd = parseWorkingDays(workingDays as number[]);
    if (!wd || !wd.length) throw new Error('The company has no working days set.');
    this.offsets = [0, 1, 2, 3, 4, 5, 6].filter((o) => isWorkingDay(o, wd));
    this.perWeek = this.offsets.length;
  }
  /** Index of the first working day on or after calendar day `n`. */
  indexOf(n: number): number {
    const w = Math.floor(n / 7);
    const r = n - w * 7;
    const before = this.offsets.filter((o) => o < r).length;
    return w * this.perWeek + before;
  }
  /** Calendar day of working-day index `i`. */
  dayOf(i: number): number {
    const w = Math.floor(i / this.perWeek);
    return w * 7 + this.offsets[i - w * this.perWeek];
  }
  indexOfDate(date: string): number | null {
    const n = toDayNumber(date);
    return n == null ? null : this.indexOf(n);
  }
  dateOf(i: number): string { return fromDayNumber(this.dayOf(i)); }
}

// ── duration ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DurationInput {
  rule: DurationRule;
  durationDays: number;
  quantity?: number | null;
  /** Units per working day for rule 'quantity' (the template row's) or 'line' (the production line's). */
  dailyCapacity?: number | null;
}

/** Span (End − Start in working days) and the production days, or an error message. */
export function processSpan(d: DurationInput): { span: number; days: number; error: string | null } {
  if (d.rule === 'fixed') return { span: Math.max(0, d.durationDays), days: Math.max(0, d.durationDays) + 1, error: null };
  const qty = Number(d.quantity ?? 0);
  const cap = Number(d.dailyCapacity ?? 0);
  if (!(cap > 0)) {
    return { span: 0, days: 0, error: d.rule === 'line' ? 'the production line has no Daily Capacity' : 'Daily Capacity is not set for a quantity-based duration' };
  }
  if (!(qty > 0)) return { span: 0, days: 1, error: null };
  const days = Math.ceil(qty / cap - 1e-9);
  return { span: days - 1, days, error: null };
}

// ── schedule (CPM) ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ScheduleNode {
  key: string;
  itemNo: number;
  span: number;
  deps: Dependency[];
  condition: DepCondition;
}

export interface ScheduledNode {
  key: string;
  itemNo: number;
  earliestStart: string;
  earliestFinish: string;
  latestStart: string;
  latestFinish: string;
  floatDays: number;
  critical: boolean;
}

export interface ScheduleOutput {
  nodes: ScheduledNode[];
  finish: string | null;
  /** Working days the finish is past the target date (0 when on time / no target). */
  delayDays: number;
  errors: string[];
}

function startFrom(dep: Dependency, pred: { s: number; e: number }, ownSpan: number): number {
  switch (dep.type) {
    case 'FS': return pred.e + 1 + dep.lagDays;
    case 'SS': return pred.s + dep.lagDays;
    case 'FF': return pred.e + dep.lagDays - ownSpan;
    case 'SF': return pred.s + dep.lagDays - ownSpan;
  }
}

/** Latest finish a predecessor may have so that its successor's latest dates still hold. */
function latestFinishFor(dep: Dependency, succ: { ls: number; lf: number }, predSpan: number): number {
  switch (dep.type) {
    case 'FS': return succ.ls - 1 - dep.lagDays;
    case 'SS': return succ.ls - dep.lagDays + predSpan;
    case 'FF': return succ.lf - dep.lagDays;
    case 'SF': return succ.lf - dep.lagDays + predSpan;
  }
}

export function scheduleNetwork(nodes: ScheduleNode[], startDate: string, workingDays: readonly number[], targetDate?: string | null): ScheduleOutput {
  let cal: WorkingCalendar;
  try { cal = new WorkingCalendar(workingDays); } catch (e: any) { return { nodes: [], finish: null, delayDays: 0, errors: [e.message] }; }
  const start = cal.indexOfDate(startDate);
  if (start == null) return { nodes: [], finish: null, delayDays: 0, errors: ['Start date is not a valid date'] };
  const byItem = new Map(nodes.map((n) => [n.itemNo, n]));
  const errors: string[] = [];
  for (const n of nodes) for (const d of n.deps) if (!byItem.has(d.itemNo)) errors.push(`Row ${n.itemNo}: Previous Order No. ${d.itemNo} is not part of this schedule`);
  const cycle = findCycle(nodes);
  if (cycle) errors.push(`Circular dependency: ${cycle.join(' → ')}`);
  if (errors.length) return { nodes: [], finish: null, delayDays: 0, errors };

  // Topological order (Kahn), ties by Item No.
  const indeg = new Map(nodes.map((n) => [n.itemNo, n.deps.length]));
  const succs = new Map<number, ScheduleNode[]>();
  for (const n of nodes) for (const d of n.deps) succs.set(d.itemNo, [...(succs.get(d.itemNo) ?? []), n]);
  const ready = nodes.filter((n) => n.deps.length === 0).map((n) => n.itemNo).sort((a, b) => a - b);
  const order: ScheduleNode[] = [];
  while (ready.length) {
    const i = ready.shift()!;
    order.push(byItem.get(i)!);
    for (const s of succs.get(i) ?? []) {
      indeg.set(s.itemNo, indeg.get(s.itemNo)! - 1);
      if (indeg.get(s.itemNo) === 0) { ready.push(s.itemNo); ready.sort((a, b) => a - b); }
    }
  }

  const es = new Map<number, number>();
  const ef = new Map<number, number>();
  for (const n of order) {
    let s = start;
    if (n.deps.length) {
      const c = n.deps.map((d) => startFrom(d, { s: es.get(d.itemNo)!, e: ef.get(d.itemNo)! }, n.span));
      s = Math.max(start, n.condition === 'OR' ? Math.min(...c) : Math.max(...c));
    }
    es.set(n.itemNo, s);
    ef.set(n.itemNo, s + n.span);
  }
  const finish = Math.max(...[...ef.values()], start);
  const lf = new Map<number, number>();
  const ls = new Map<number, number>();
  for (const n of [...order].reverse()) {
    let f = finish;
    for (const s of succs.get(n.itemNo) ?? []) {
      const d = s.deps.find((x) => x.itemNo === n.itemNo)!;
      f = Math.min(f, latestFinishFor(d, { ls: ls.get(s.itemNo)!, lf: lf.get(s.itemNo)! }, n.span));
    }
    lf.set(n.itemNo, f);
    ls.set(n.itemNo, f - n.span);
  }
  const target = targetDate ? cal.indexOfDate(targetDate) : null;
  return {
    nodes: order.map((n) => {
      const fl = ls.get(n.itemNo)! - es.get(n.itemNo)!;
      return {
        key: n.key, itemNo: n.itemNo,
        earliestStart: cal.dateOf(es.get(n.itemNo)!), earliestFinish: cal.dateOf(ef.get(n.itemNo)!),
        latestStart: cal.dateOf(ls.get(n.itemNo)!), latestFinish: cal.dateOf(lf.get(n.itemNo)!),
        floatDays: fl, critical: fl <= 0,
      };
    }),
    finish: cal.dateOf(finish),
    // A target on an off-day counts from the next working day; finishing ON the target is on time.
    delayDays: target == null ? 0 : Math.max(0, finish - target),
    errors: [],
  };
}

/**
 * Drops optional processes a line does not run, passing their dependencies through: a successor (AND) of a skipped
 * process follows the skipped process's own predecessors (with their type and lag), so the chain stays connected.
 * An OR successor simply loses the skipped alternative (a process that does not run cannot be the one that releases
 * it) — unless every alternative was skipped, then it passes through like AND.
 */
export function skipProcesses<T extends { itemNo: number; deps: Dependency[]; condition?: DepCondition }>(nodes: T[], skip: Set<number>): T[] {
  const byItem = new Map(nodes.map((n) => [n.itemNo, n]));
  const expand = (deps: Dependency[], seen: Set<number>): Dependency[] => deps.flatMap((d) => {
    if (!skip.has(d.itemNo)) return [d];
    if (seen.has(d.itemNo)) return [];
    const s = byItem.get(d.itemNo);
    return s ? expand(s.deps, new Set([...seen, d.itemNo])) : [];
  });
  return nodes.filter((n) => !skip.has(n.itemNo)).map((n) => {
    const kept = n.deps.filter((d) => !skip.has(d.itemNo));
    const deps = n.condition === 'OR' && kept.length ? kept : expand(n.deps, new Set());
    const unique = new Map<number, Dependency>();
    for (const d of deps) if (!unique.has(d.itemNo)) unique.set(d.itemNo, d);
    return { ...n, deps: [...unique.values()] };
  });
}
