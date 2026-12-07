// PLM → Critical Path Chart → Style Card Chart: pure helpers (dates, schedule variance, filtering, sorting).
// The data is GET plm/critical-path-chart: the saved Sampling Flows (DATE columns, sent as "YYYY-MM-DD").
// Nothing here changes a schedule — it only reads and formats what the Sampling Flow saved.
import { toDayNumber } from "./sample-flow-schedule";

export interface ChartTask {
  id: string;
  itemNo: number;
  previousItemNo: number | null;
  explanation: string | null;
  mandatory: boolean;
  duration: number;
  plannedStart: unknown;
  plannedEnd: unknown;
  actualStart: unknown;
  actualEnd: unknown;
  status: string;
  critical: boolean;
  plmTask: { id: string; taskNumber: string; status: string } | null;
}
export interface ChartProcess { key: string; processId: string | null; code: string | null; name: string }
export interface ChartRow {
  flowId: string;
  version: number;
  stage: string;
  startDate: unknown;
  deliveryDate: unknown;
  sampleTypes: string[];
  /** The flow's Colorway — each Colorway of a Sample Card has its own flow (its own row); null = a flow without one. */
  colorway?: { id: string; name: string } | null;
  sampleCard: { id: string; sampleNumber: string; title: string };
  styleCard: { id: string; styleNumber: string; title: string } | null;
  department: { code: string; name: string } | null;
  customerStyle: string | null;
  explanation: string | null;
  picture: { url: string; name: string } | null;
  cells: Record<string, ChartTask[]>;
}
export interface ChartData { available: boolean; message: string | null; processes: ChartProcess[]; rows: ChartRow[]; truncated: boolean }

// ── dates ──
export type ChartDate =
  | { kind: "ok"; iso: string; text: string }
  | { kind: "missing" }
  | { kind: "invalid"; raw: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE_PART = /^(\d{4}-\d{2}-\d{2})(?:$|T)/;

/** "2026-12-01" → "01 Dec 2026" (no Date object, so no timezone can move the day). */
export function formatIsoDay(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

/**
 * A schedule date as the API sends it: "YYYY-MM-DD" (DATE columns), or an ISO timestamp whose date part is the
 * stored day (a DATE serialised at UTC midnight), or a Date at UTC midnight. Missing (null / "" / undefined)
 * stays missing — never today or any default. Anything else is reported as invalid, with the raw value.
 */
export function parseChartDate(value: unknown): ChartDate {
  if (value == null || (typeof value === "string" && value.trim() === "")) return { kind: "missing" };
  let iso: string | null = null;
  if (value instanceof Date) iso = Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  else if (typeof value === "string") iso = DATE_PART.exec(value.trim())?.[1] ?? null;
  if (iso && toDayNumber(iso) != null) return { kind: "ok", iso, text: formatIsoDay(iso) };
  return { kind: "invalid", raw: value instanceof Date ? "Invalid Date" : String(value) };
}

const isoOf = (v: unknown) => { const d = parseChartDate(v); return d.kind === "ok" ? d.iso : null; };

/** b − a in calendar days, or null when either is not a valid date. */
export function dayDiff(a: unknown, b: unknown): number | null {
  const x = isoOf(a); const y = isoOf(b);
  return x && y ? toDayNumber(y)! - toDayNumber(x)! : null;
}

// ── schedule variance ──
export type Timing =
  | { kind: "late"; days: number; label: string; detail: string }
  | { kind: "early"; days: number; label: string; detail: string }
  | { kind: "on-time"; days: 0; label: string; detail: string }
  | { kind: "overdue"; days: number; label: string; detail: string };

const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/**
 * Finished tasks: Actual End − Planned End (positive = finished late, negative = finished early).
 * Unfinished tasks: overdue only when today is AFTER the Planned End (days past it). Otherwise no variance —
 * a task that is not due yet is never shown as behind. Invalid or missing dates give no variance.
 */
export function taskTiming(task: Pick<ChartTask, "status" | "plannedEnd" | "actualEnd">, today: string): Timing | null {
  if (task.status === "completed") {
    const d = dayDiff(task.plannedEnd, task.actualEnd);
    if (d == null) return null;
    if (d > 0) return { kind: "late", days: d, label: `+${d} d late`, detail: `Finished ${plural(d)} after the planned end` };
    if (d < 0) return { kind: "early", days: -d, label: `−${-d} d early`, detail: `Finished ${plural(-d)} before the planned end` };
    return { kind: "on-time", days: 0, label: "On time", detail: "Finished on the planned end" };
  }
  const d = dayDiff(task.plannedEnd, today);
  return d != null && d > 0 ? { kind: "overdue", days: d, label: `+${d} d overdue`, detail: `Not finished; ${plural(d)} past the planned end` } : null;
}

// ── statuses ──
export const STATUS_LABEL: Record<string, string> = { planned: "Planned", started: "Started", completed: "Completed" };
export type StatusFilter = "all" | "planned" | "started" | "completed" | "overdue" | "late" | "critical";
export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "planned", label: "Planned" },
  { value: "started", label: "Started" },
  { value: "completed", label: "Completed" },
  { value: "overdue", label: "Overdue" },
  { value: "late", label: "Finished late" },
  { value: "critical", label: "Critical path" },
];

export function taskMatchesStatus(task: ChartTask, status: StatusFilter, today: string): boolean {
  if (status === "all") return true;
  if (status === "critical") return task.critical;
  if (status === "overdue" || status === "late") return taskTiming(task, today)?.kind === status;
  return task.status === status;
}

// ── filtering / sorting ──
export interface ChartFilters { search: string; department: string; process: string; status: StatusFilter }
export type ChartSort = "style" | "start" | "delivery" | "department";
export const SORTS: { value: ChartSort; label: string }[] = [
  { value: "style", label: "Style Code" },
  { value: "start", label: "Start Date" },
  { value: "delivery", label: "Delivery Date" },
  { value: "department", label: "Department" },
];

export const rowStyleCode = (r: ChartRow) => r.styleCard?.styleNumber ?? r.sampleCard.sampleNumber;
export const rowStyleName = (r: ChartRow) => r.styleCard?.title ?? r.sampleCard.title;

/** Process columns to show: all, or the one chosen. */
export function visibleProcesses(processes: ChartProcess[], process: string): ChartProcess[] {
  return process && process !== "all" ? processes.filter((p) => p.key === process) : processes;
}

export function filterRows(rows: ChartRow[], f: ChartFilters, columns: ChartProcess[], today: string): ChartRow[] {
  const q = f.search.trim().toLowerCase();
  const keys = columns.map((c) => c.key);
  return rows.filter((r) => {
    if (q && ![rowStyleCode(r), rowStyleName(r), r.sampleCard.sampleNumber, r.sampleCard.title, r.colorway?.name].some((s) => s?.toLowerCase().includes(q))) return false;
    if (f.department && f.department !== "all" && (r.department?.code ?? "") !== f.department) return false;
    const tasks = keys.flatMap((k) => r.cells[k] ?? []);
    if (f.process && f.process !== "all" && !tasks.length) return false;
    if (f.status !== "all" && !tasks.some((t) => taskMatchesStatus(t, f.status, today))) return false;
    return true;
  });
}

/** Sorted copy; rows without the sort date go last. Ties keep the server's order (start date). */
export function sortRows(rows: ChartRow[], sort: ChartSort): ChartRow[] {
  const key = (r: ChartRow): string | null =>
    sort === "style" ? rowStyleCode(r).toLowerCase()
      : sort === "department" ? (r.department?.name ?? "").toLowerCase() || null
        : isoOf(sort === "start" ? r.startDate : r.deliveryDate);
  return rows
    .map((r, i) => ({ r, i, k: key(r) }))
    .sort((a, b) => (a.k == null ? 1 : 0) - (b.k == null ? 1 : 0) || (a.k ?? "").localeCompare(b.k ?? "", undefined, { numeric: true }) || a.i - b.i)
    .map((x) => x.r);
}

/** Local calendar day "YYYY-MM-DD" (the user's today; the schedule's dates are calendar days too). */
export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
