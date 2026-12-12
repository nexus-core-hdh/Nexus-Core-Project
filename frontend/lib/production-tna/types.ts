// Production TNA — the API's shapes (backend: legacy-erp/production-tna.service.ts) and display helpers.
// Every figure is the backend's; actuals come from Production Tracking (Order Manufacturing Entry).

export type TnaStatus = "not-started" | "in-progress" | "completed" | "delayed" | "on-hold";
export const TNA_STATUSES: TnaStatus[] = ["not-started", "in-progress", "completed", "delayed", "on-hold"];
export const TNA_STATUS_LABEL: Record<TnaStatus, string> = {
  "not-started": "Not Started", "in-progress": "In Progress", completed: "Completed", delayed: "Delayed", "on-hold": "On Hold",
};
/** Same palette as Production Tracking (completed green, in progress blue, delayed red); On Hold amber. */
export const TNA_STATUS_TONE: Record<TnaStatus, { text: string; soft: string; ring: string; dot: string; bar: string }> = {
  completed: { text: "text-emerald-700 dark:text-emerald-300", soft: "bg-emerald-50 dark:bg-emerald-950/40", ring: "ring-emerald-500/30", dot: "bg-emerald-500", bar: "bg-emerald-500" },
  "in-progress": { text: "text-blue-700 dark:text-blue-300", soft: "bg-blue-50 dark:bg-blue-950/40", ring: "ring-blue-500/30", dot: "bg-blue-500", bar: "bg-blue-500" },
  "not-started": { text: "text-slate-600 dark:text-slate-300", soft: "bg-slate-50 dark:bg-slate-900/50", ring: "ring-slate-400/30", dot: "bg-slate-400", bar: "bg-slate-400" },
  delayed: { text: "text-red-700 dark:text-red-300", soft: "bg-red-50 dark:bg-red-950/40", ring: "ring-red-500/30", dot: "bg-red-500", bar: "bg-red-500" },
  "on-hold": { text: "text-amber-700 dark:text-amber-300", soft: "bg-amber-50 dark:bg-amber-950/40", ring: "ring-amber-500/30", dot: "bg-amber-500", bar: "bg-amber-500" },
};

export interface TnaAccess { read: boolean; create: boolean; update: boolean; delete: boolean }
export interface RefOption { id: number | string; code?: string | null; name?: string | null; [k: string]: unknown }

export interface TnaLine {
  id?: number | null;
  itemNo?: number;
  previousOrderNo: string | null;
  sampleTypeId: string | null;
  sampleTypeCode?: string | null;
  sampleTypeName?: string | null;
  processId: number | null;
  processCode?: string | null;
  processName?: string | null;
  activityExplanation: string | null;
  durationDays: number | null;
  resourceId: number | null;
  resourceCode?: string | null;
  resourceName?: string | null;
  capacity: number | null;
  explanation: string | null;
  specialCode: string | null;
  inUse: boolean;
}

export interface Tna {
  id: number;
  tnaNo: string;
  explanation: string;
  customerAccountId: number | null;
  customerCode: string | null;
  customerName: string | null;
  styleCardId: string | null;
  styleCode: string | null;
  styleName: string | null;
  styleGroup: string | null;
  brand: string | null;
  styleDepartmentId: string | null;
  styleDepartmentCode: string | null;
  styleDepartmentName: string | null;
  inUse: boolean;
  version: string;
  assignedOrders: number;
  assignmentHistory: number;
  updatedAt: string;
  lines: (TnaLine & { id: number; itemNo: number })[];
}

export interface TnaTrackingLine {
  id: number;
  tnaLineId: number | null;
  itemNo: number;
  previousOrderNo: string | null;
  processId: number;
  processCode: string | null;
  processName: string;
  activityExplanation: string | null;
  sampleTypeName: string | null;
  resourceCode: string | null;
  resourceName: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  inPlan: boolean;
  tnaStart: string | null;
  tnaEnd: string | null;
  plannedDuration: number;
  plannedQty: number | null;
  completedQty: number;
  unit: string | null;
  status: TnaStatus;
  due: boolean;
  actualStart: string | null;
  actualEnd: string | null;
  actualDuration: number | null;
  delayDays: number | null;
  completion: number | null;
  onHold: boolean;
  holdReason: string | null;
  /** Where the actuals come from: production entries, a hand-recorded milestone, or nothing yet. */
  source: "production" | "milestone" | null;
  hasProduction: boolean;
  milestone: { status: MilestoneStatus | null; round: number | null; label: string | null; submittedAt: string | null; doneAt: string | null; remarks: string | null };
}

export interface TnaTrackingOrder {
  assignmentId: number;
  workOrderId: number;
  workOrderNo: string | null;
  customer: string | null;
  style: { code: string | null; name: string | null };
  deliveryDate: string | null;
  orderDate: string | null;
  /** The customer's PO no. */
  customerOrderNo: string | null;
  orderQty: number | null;
  remarks: string | null;
  tnaId: number;
  tnaNo: string;
  tnaExplanation: string | null;
  startDate: string;
  assignedAt: string;
  progress: number | null;
  counts: { total: number; notStarted: number; inProgress: number; completed: number; delayed: number; onHold: number };
  warnings: string[];
  lines: TnaTrackingLine[];
}

export interface TnaTrackingReport {
  today: string;
  truncated: boolean;
  generatedAt: string;
  /** The company's working weekdays (0 = Sunday). */
  workingDays: number[];
  summary: { orders: number; processes: number; completed: number; inProgress: number; notStarted: number; delayed: number; onHold: number; averageProgress: number | null };
  lineAverages: Record<string, number | null>;
  orders: TnaTrackingOrder[];
}

export interface AssignPreview {
  tna: { id: number; tnaNo: string; explanation: string };
  workOrder: { id: number; no: string; orderDate: string | null; closed: boolean; customer: string | null; styleCode: string | null; styleName: string | null };
  startDate: string;
  finishDate: string | null;
  lines: { itemNo: number; processId: number; processCode: string | null; processName: string | null; activityExplanation: string | null; durationDays: number; previousOrderNo: string | null; start: string | null; end: string | null }[];
  existingPlan: { id: number; processId: number; processName: string | null; start: string | null; end: string | null; quantity: number | null }[];
  currentAssignment: { id: number; tnaNo: string; startDate: string; assignedAt: string } | null;
  processesWithProduction: string[];
  errors: string[];
  warnings: string[];
  needsConfirm: boolean;
}

/** Previous Order No. after rows move: `order[i]` = the OLD item no now at position i + 1. Numbers of rows that
 *  were removed are cleared (returned in `cleared`). Free text that is not an item no is kept as is. */
export function remapPreviousOrderNos<T extends { previousOrderNo: string | null }>(rows: T[], oldItemNos: number[]): { rows: T[]; cleared: number[] } {
  const newOf = new Map(oldItemNos.map((old, i) => [old, i + 1]));
  const cleared: number[] = [];
  const out = rows.map((r, i) => {
    const v = String(r.previousOrderNo ?? "").trim();
    if (!/^\d+$/.test(v)) return r;
    const n = newOf.get(Number(v));
    if (n == null) { cleared.push(i + 1); return { ...r, previousOrderNo: null }; }
    return n === Number(v) ? r : { ...r, previousOrderNo: String(n) };
  });
  return { rows: out, cleared };
}

// ── TNA Sheet: merchandising milestones (backend production-tna.calc.ts — same lists and rules) ──────────────────────
export const MILESTONE_STATUSES = ["pending", "wip", "submitted", "approved", "rejected", "repeat", "not-required", "in-transit", "fabric-so", "received", "dispatched"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];
export const MILESTONE_LABEL: Record<MilestoneStatus, string> = {
  pending: "Pending", wip: "WIP", submitted: "Submitted", approved: "Approved", rejected: "Rejected", repeat: "Repeat", "not-required": "Not Required",
  "in-transit": "In Transit", "fabric-so": "Fabric S/O", received: "Received", dispatched: "Dispatched",
};
/** Achieved: need their Approved / Received date. */
export const MILESTONE_DONE: readonly MilestoneStatus[] = ["approved", "received"];
/** Nothing to do for this order. */
export const MILESTONE_NOT_APPLICABLE: readonly MilestoneStatus[] = ["not-required", "repeat"];
/** May carry a round (V-1, V-2 …). */
export const MILESTONE_ROUNDED: readonly MilestoneStatus[] = ["submitted", "approved", "rejected", "dispatched"];

/** Columns of the sheet: every process of the shown orders, in TNA row order. */
export function sheetColumns(orders: TnaTrackingOrder[]) {
  const seen = new Map<number, { processId: number; processCode: string | null; processName: string; rank: number; first: number }>();
  let n = 0;
  for (const o of orders) for (const l of o.lines) {
    const cur = seen.get(l.processId);
    if (!cur) seen.set(l.processId, { processId: l.processId, processCode: l.processCode, processName: l.processName, rank: l.itemNo, first: n++ });
    else cur.rank = Math.min(cur.rank, l.itemNo);
  }
  return [...seen.values()].sort((a, b) => a.rank - b.rank || a.first - b.first);
}

export type SheetOrderStatus = "ready" | "overdue" | "on-hold" | "in-progress" | "not-started";
export const SHEET_ORDER_STATUS_LABEL: Record<SheetOrderStatus, string> = {
  ready: "✓ Production Ready", overdue: "⚠ Overdue", "on-hold": "❚❚ On Hold", "in-progress": "● In Progress", "not-started": "○ Not Started",
};
export function sheetOrderStatus(lines: { status: TnaStatus }[]): SheetOrderStatus {
  if (lines.length && lines.every((l) => l.status === "completed")) return "ready";
  if (lines.some((l) => l.status === "delayed")) return "overdue";
  if (lines.some((l) => l.status === "on-hold")) return "on-hold";
  if (lines.some((l) => l.status !== "not-started")) return "in-progress";
  return "not-started";
}
/** A process cell's status text, as in the Excel export. */
export function sheetCellText(l: TnaTrackingLine): string {
  const base = l.source === "milestone" && l.milestone.label ? l.milestone.label
    : l.status === "in-progress" || l.status === "delayed" ? `${TNA_STATUS_LABEL[l.status]}${l.completion != null ? ` ${Math.round(l.completion)}%` : ""}`
      : TNA_STATUS_LABEL[l.status];
  return l.delayDays ? `${base} (+${l.delayDays} d)` : base;
}
