// Production Tracking — the API's shapes (backend: legacy-erp/production-tracking.service.ts) and the
// small display helpers every page shares. Nothing here calculates a quantity: every figure is the
// backend's, read from the ERP's own transactions.

export type StageStatus = "completed" | "in-progress" | "pending" | "delayed" | "attention" | "no-data";
export type OrderStatus = "completed" | "in-progress" | "pending" | "delayed";
export type StageGroup = "yarn" | "fabric" | "cutting" | "process" | "outside" | "packing" | "dispatch";

export interface Stage {
  key: string;
  group: StageGroup;
  name: string;
  unit: string | null;
  plannedSource: "plan" | "order" | "requirement" | "will-be-cut" | "sent" | null;
  planned: number | null;
  completed: number;
  remaining: number | null;
  percent: number | null;
  status: StageStatus;
  plan: { start: string | null; end: string | null; quantity: number | null } | null;
  actualStart: string | null;
  actualEnd: string | null;
  delayDays: number | null;
  extra?: Record<string, number | null>;
  note?: string | null;
}

export interface OrderSnapshot {
  id: number;
  workOrderNo: string | null;
  orderDate: string | null;
  deliveryDate: string | null;
  customerOrderNo: string | null;
  customer: { id: number | null; code: string | null; name: string | null };
  style: { code: string | null; name: string | null };
  closed: boolean;
  orderQty: number;
  orderQtySource: "manufacturing" | "header" | "none";
  stages: Stage[];
  status: OrderStatus;
  completion: number | null;
  warnings: string[];
}

export interface StageColumn { key: string; name: string; group: StageGroup; unit: string | null }

export interface TrackingFilters {
  orderDateFrom?: string;
  orderDateTo?: string;
  deliveryDateFrom?: string;
  deliveryDateTo?: string;
  customerId?: number;
  customerName?: string;
  search?: string;
  orderNo?: string;
  style?: string;
  status?: OrderStatus | "";
  orderState?: "open" | "closed" | "";
  stage?: string;
}

/** The filters as API query params (display-only fields left out). */
export function filterParams(f: TrackingFilters): Record<string, string | number | undefined> {
  const { customerName: _n, ...rest } = f;
  return rest as Record<string, string | number | undefined>;
}

export const STATUS_LABEL: Record<StageStatus, string> = {
  completed: "Completed", "in-progress": "In Progress", pending: "Pending", delayed: "Delayed", attention: "Attention", "no-data": "No data",
};
export const ORDER_STATUSES: OrderStatus[] = ["completed", "in-progress", "pending", "delayed"];

/** Status colours (spec): completed green, in progress blue, pending grey, delayed red, attention orange. */
export const STATUS_TONE: Record<StageStatus, { text: string; bar: string; soft: string; ring: string; dot: string; hex: string }> = {
  completed: { text: "text-emerald-700 dark:text-emerald-300", bar: "bg-emerald-500", soft: "bg-emerald-50 dark:bg-emerald-950/40", ring: "ring-emerald-500/30", dot: "bg-emerald-500", hex: "#10b981" },
  "in-progress": { text: "text-blue-700 dark:text-blue-300", bar: "bg-blue-500", soft: "bg-blue-50 dark:bg-blue-950/40", ring: "ring-blue-500/30", dot: "bg-blue-500", hex: "#3b82f6" },
  pending: { text: "text-slate-600 dark:text-slate-300", bar: "bg-slate-400", soft: "bg-slate-50 dark:bg-slate-900/50", ring: "ring-slate-400/30", dot: "bg-slate-400", hex: "#94a3b8" },
  delayed: { text: "text-red-700 dark:text-red-300", bar: "bg-red-500", soft: "bg-red-50 dark:bg-red-950/40", ring: "ring-red-500/30", dot: "bg-red-500", hex: "#ef4444" },
  attention: { text: "text-orange-700 dark:text-orange-300", bar: "bg-orange-500", soft: "bg-orange-50 dark:bg-orange-950/40", ring: "ring-orange-500/30", dot: "bg-orange-500", hex: "#f97316" },
  "no-data": { text: "text-muted-foreground", bar: "bg-muted-foreground/30", soft: "bg-muted/40", ring: "ring-border", dot: "bg-muted-foreground/40", hex: "#cbd5e1" },
};

export const PLANNED_FROM: Record<NonNullable<Stage["plannedSource"]>, string> = {
  plan: "Production Plan", order: "Order quantity", requirement: "Material requirement", "will-be-cut": "Will Be Cut (order + extra cutting %)", sent: "Quantity sent to the subcontractor",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "YYYY-MM-DD" → "01 Dec 2026" (calendar day, never shifted by the browser's time zone). */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d} ${MONTHS[Number(m) - 1]} ${y}` : iso;
}
export function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [, m, d] = iso.slice(0, 10).split("-");
  return m && d ? `${d} ${MONTHS[Number(m) - 1]}` : iso;
}
export function fmtQty(n: number | null | undefined): string {
  if (n == null) return "—";
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
}
/** Compact: 10000 → 10K. */
export function fmtCompact(n: number | null | undefined): string {
  if (n == null) return "—";
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}
export const qtyWithUnit = (n: number | null | undefined, unit: string | null) => `${fmtQty(n)}${unit ? ` ${unit}` : ""}`;
