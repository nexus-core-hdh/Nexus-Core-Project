// Sample Production Tracking — pure quantity / status rules (no database). Every rule here was decided by the
// user on 2026-12-10 (memory: sample-production-module-decisions):
//   • A process = a Sampling Flow task. Each has its own Unit; units are never added together.
//   • Daily entry: Input = Good + Rejected + Rework. Rework returns to the SAME process's available quantity
//     (it is reprocessed by a later entry) and is never counted as Good. Pending = Planned − Good.
//   • A following process may only take in what was handed over to it and RECEIVED (accepted, in its own
//     unit): available = accepted receipts − input used + rework returned. A first process (no predecessor)
//     draws its material outside this module, so its input is not gated.
//   • Handover: only Good output not yet handed over, only to a process that directly follows, partial
//     handovers allowed, never before a required inspection has passed. Same unit: the receiver can't
//     receive more than was issued; different units: the receiver's own count is recorded as given.
//   • Complete: any time; short of Planned needs a reason (the balance stays on record); a required
//     inspection must have passed; not while a handover to it still waits to be received.
//   • A failed inspection (the latest one) blocks the process's handover / completion until a later pass.
// Quantities are kept to 3 decimals (NUMERIC(14,3)); comparisons use a half-thousandth tolerance.

export const QTY_DECIMALS = 3;
const EPS = 0.0005;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;

export interface TaskRow {
  id: string;
  itemNo: number;
  previousItemNo: number | null;
  status: string; // planned | started | completed
  plannedQty: number | null;
  unitCode: string | null;
  inspectionRequired: boolean;
  plannedStart: string; // YYYY-MM-DD
  plannedEnd: string;
  actualStart: string | null;
  actualEnd: string | null;
  closeReason: string | null;
}
export interface EntryRow { taskId: string; inputQty: number; goodQty: number; rejectedQty: number; reworkQty: number }
export interface HandoverRow { fromTaskId: string; toTaskId: string; qty: number; status: string; receivedQty: number | null; acceptedQty: number | null; rejectedQty: number | null }
export interface InspectionRow { taskId: string; result: 'pass' | 'fail'; createdAt: string }

export type ProcessState = 'planned' | 'in-progress' | 'completed' | 'blocked';

export interface TaskSummary {
  taskId: string;
  itemNo: number;
  isFirst: boolean;
  unitCode: string | null;
  plannedQty: number | null;
  input: number;
  good: number;
  rejected: number;
  rework: number;
  /** Accepted receipts into this process (its own unit). */
  received: number;
  /** Rejected at receipt (its own unit). */
  receiptRejected: number;
  /** Handovers issued to it, not yet received (in the SENDER's unit — see inTransitUnits). */
  awaitingReceipt: number;
  /** What it may still take in (null for a first process: not gated). */
  available: number | null;
  /** Good output handed over (issued or received). */
  handedOver: number;
  /** Good output that may still be handed over. */
  handoverable: number;
  /** Planned − Good (never below 0); null without a Planned Qty. */
  pending: number | null;
  /** 0–1: Good / Planned; a completed process counts as 1 only when it reached Planned. */
  progress: number;
  latestInspection: 'pass' | 'fail' | null;
  /** A required inspection has passed (or none is required) and the latest one did not fail. */
  gateOpen: boolean;
  state: ProcessState;
  delayed: boolean;
  delayDays: number;
}

const withUnit = (n: number, unit: string | null) => (unit ? `${n} ${unit}` : String(n));
const sum = (xs: number[]) => r3(xs.reduce((a, b) => a + b, 0));
const dayNo = (iso: string) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000);

export function summarizeTasks(tasks: TaskRow[], entries: EntryRow[], handovers: HandoverRow[], inspections: InspectionRow[], today: string): Map<string, TaskSummary> {
  const items = new Set(tasks.map((t) => t.itemNo));
  const out = new Map<string, TaskSummary>();
  for (const t of tasks) {
    const mine = entries.filter((e) => e.taskId === t.id);
    const into = handovers.filter((h) => h.toTaskId === t.id);
    const from = handovers.filter((h) => h.fromTaskId === t.id && h.status !== 'cancelled');
    const insp = inspections.filter((i) => i.taskId === t.id).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const isFirst = t.previousItemNo == null || !items.has(t.previousItemNo);
    const input = sum(mine.map((e) => e.inputQty));
    const good = sum(mine.map((e) => e.goodQty));
    const rejected = sum(mine.map((e) => e.rejectedQty));
    const rework = sum(mine.map((e) => e.reworkQty));
    const received = sum(into.filter((h) => h.status === 'received').map((h) => h.acceptedQty ?? 0));
    const receiptRejected = sum(into.filter((h) => h.status === 'received').map((h) => h.rejectedQty ?? 0));
    const awaitingReceipt = sum(into.filter((h) => h.status === 'issued').map((h) => h.qty));
    const handedOver = sum(from.map((h) => h.qty));
    const latestInspection = insp.length ? insp[insp.length - 1].result : null;
    const gateOpen = latestInspection !== 'fail' && (!t.inspectionRequired || latestInspection === 'pass');
    const pending = t.plannedQty == null ? null : r3(Math.max(0, t.plannedQty - good));
    const progress = t.plannedQty ? Math.min(1, good / t.plannedQty) : t.status === 'completed' ? 1 : 0;
    const completed = t.status === 'completed';
    const delayDays = completed ? Math.max(0, t.actualEnd ? dayNo(t.actualEnd) - dayNo(t.plannedEnd) : 0) : Math.max(0, dayNo(today) - dayNo(t.plannedEnd));
    const state: ProcessState = completed ? 'completed' : latestInspection === 'fail' ? 'blocked'
      : t.status === 'started' || mine.length || received > 0 ? 'in-progress' : 'planned';
    out.set(t.id, {
      taskId: t.id, itemNo: t.itemNo, isFirst, unitCode: t.unitCode, plannedQty: t.plannedQty,
      input, good, rejected, rework, received, receiptRejected, awaitingReceipt,
      available: isFirst ? null : r3(received - input + rework),
      handedOver, handoverable: r3(good - handedOver), pending, progress, latestInspection, gateOpen, state,
      delayed: delayDays > 0 && !completed, delayDays,
    });
  }
  return out;
}

/** The flow's overall state and progress (average of its processes' progress). */
export function flowOverview(tasks: TaskRow[], s: Map<string, TaskSummary>) {
  const list = tasks.map((t) => s.get(t.id)!);
  const n = list.length || 1;
  const completed = list.filter((x) => x.state === 'completed').length;
  const inProgress = list.filter((x) => x.state === 'in-progress').length;
  const blocked = list.filter((x) => x.state === 'blocked').length;
  const status = list.length && completed === list.length ? 'completed' : blocked ? 'blocked' : completed || inProgress ? 'in-production' : 'not-started';
  // Current process: the earliest (by planned start, then Item No) not completed one that has started; else
  // the first not completed one.
  const open = tasks.filter((t) => s.get(t.id)!.state !== 'completed').sort((a, b) => a.plannedStart.localeCompare(b.plannedStart) || a.itemNo - b.itemNo);
  const current = open.find((t) => s.get(t.id)!.state !== 'planned') ?? open[0] ?? null;
  return {
    status,
    progress: list.reduce((a, x) => a + x.progress, 0) / n,
    counts: { total: list.length, completed, inProgress, blocked, pending: list.length - completed - inProgress - blocked },
    delayed: list.some((x) => x.delayed),
    maxDelayDays: Math.max(0, ...list.map((x) => (x.delayed ? x.delayDays : 0))),
    awaitingReceipt: list.some((x) => x.awaitingReceipt > 0),
    currentTaskId: current?.id ?? null,
  };
}

// ── validation ──
export class RuleError extends Error {}
const fail = (m: string): never => { throw new RuleError(m); };

/** A quantity from the browser: finite, ≥ 0 (or > 0), at most 3 decimals. */
export function qty(value: unknown, label: string, opts: { positive?: boolean; optional?: boolean } = {}): number | null {
  if (value === undefined || value === null || value === '') {
    if (opts.optional) return null;
    return fail(`${label} is required.`);
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) return fail(`${label} must be a number.`);
  if (n < 0 || (opts.positive && n <= 0)) return fail(`${label} must be ${opts.positive ? 'more than 0' : '0 or more'}.`);
  if (Math.abs(r3(n) - n) > 1e-9) return fail(`${label} can have at most ${QTY_DECIMALS} decimals.`);
  if (n >= 1e11) return fail(`${label} is too large.`);
  return n;
}

export function checkEntry(t: TaskRow, s: TaskSummary, e: { input: number; good: number; rejected: number; rework: number }) {
  if (t.status === 'completed') fail('This process is completed; reopen it before adding production.');
  if (!t.unitCode || t.plannedQty == null) fail('Set this process\'s Unit and Planned Qty first.');
  if (e.input <= 0) fail('Input Qty must be more than 0.');
  if (Math.abs(r3(e.good + e.rejected + e.rework) - e.input) > EPS) fail(`Good + Rejected + Rework (${r3(e.good + e.rejected + e.rework)}) must equal the Input Qty (${e.input}).`);
  if (s.available != null && e.input > s.available + EPS) fail(`Only ${s.available} ${t.unitCode} is available to this process (received and not yet used). Receive a handover first.`);
}

/** Reversing an entry must leave the process consistent: Good still covers what was handed over, and the
 *  available quantity doesn't go below 0. */
export function checkReversal(t: TaskRow, s: TaskSummary, e: { input: number; good: number; rejected: number; rework: number }) {
  if (t.status === 'completed') fail('This process is completed; reopen it before correcting its production.');
  if (s.good - e.good < s.handedOver - EPS) fail(`Can't reverse: ${withUnit(s.handedOver, t.unitCode)} of this process's good output was already handed over.`);
  if (s.available != null && s.available + e.input - e.rework < -EPS) fail('Can\'t reverse: the rework it returned was already used by a later entry.');
}

export function checkHandover(from: TaskRow, fs: TaskSummary, to: TaskRow, q: number) {
  if (to.previousItemNo !== from.itemNo) fail(`Item ${to.itemNo} does not follow Item ${from.itemNo}; hand over only to a process that follows this one.`);
  if (to.status === 'completed') fail(`Item ${to.itemNo} is completed; it can't receive more.`);
  if (fs.latestInspection === 'fail') fail('The latest inspection of this process failed; record a passing inspection before handing over.');
  if (from.inspectionRequired && fs.latestInspection !== 'pass') fail('This process needs a passing inspection before it hands over.');
  if (q > fs.handoverable + EPS) fail(`Only ${withUnit(fs.handoverable, from.unitCode)} of good output is left to hand over.`);
}

export function checkReceive(h: HandoverRow & { fromUnitCode: string | null }, to: TaskRow, r: { received: number; accepted: number; rejected: number }) {
  if (h.status !== 'issued') fail(h.status === 'received' ? 'This handover was already received.' : 'This handover was cancelled.');
  if (to.status === 'completed') fail('The receiving process is completed; reopen it before receiving.');
  if (!to.unitCode) fail('Set the receiving process\'s Unit first.');
  if (r.received <= 0) fail('Received Qty must be more than 0.');
  if (Math.abs(r3(r.accepted + r.rejected) - r.received) > EPS) fail(`Accepted + Rejected (${r3(r.accepted + r.rejected)}) must equal the Received Qty (${r.received}).`);
  const sameUnit = (h.fromUnitCode ?? '').trim().toUpperCase() === (to.unitCode ?? "").trim().toUpperCase();
  if (sameUnit && r.received > h.qty + EPS) fail(`Only ${h.qty} ${to.unitCode} was handed over.`);
}

export function checkComplete(t: TaskRow, s: TaskSummary, reason: string | null) {
  if (t.status === 'completed') fail('This process is already completed.');
  if (!t.unitCode || t.plannedQty == null) fail('Set this process\'s Unit and Planned Qty first.');
  if (s.latestInspection === 'fail') fail('The latest inspection of this process failed; record a passing inspection before completing.');
  if (t.inspectionRequired && s.latestInspection !== 'pass') fail('This process needs a passing inspection before it can be completed.');
  if (s.awaitingReceipt > 0) fail('A handover to this process is still waiting to be received (or cancelled).');
  if ((s.pending ?? 0) > EPS && !(reason ?? '').trim()) fail(`Good (${s.good}) is short of Planned (${s.plannedQty}); give a reason to close it short.`);
}

/** A PCS-like unit code: its Planned Qty defaults to the Sample Quantity. */
export const isPieceUnit = (code: string | null | undefined) => /^(pcs?|pieces?|nos?|pc\.?)$/i.test(String(code ?? '').trim());
