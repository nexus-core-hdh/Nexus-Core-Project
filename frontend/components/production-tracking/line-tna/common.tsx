"use client";

// Line-wise Production TNA — shapes of the API (backend legacy-erp/line-tna.service.ts) and the pieces every
// line-TNA screen shares: the line-tna access check and the no-access state.
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { lineTnaApi } from "@/lib/nexuscore-api";
import type { DepCondition, DurationRule, TnaDependency } from "@/lib/production-tna/types";

export interface LineTnaAccess { read: boolean; create: boolean; update: boolean; delete: boolean; approve: boolean }

export interface ProductionLine {
  id: number; code: string; name: string; explanation: string | null; inUse: boolean;
  dailyCapacity: number | null; departmentCardId: string | null; departmentName: string | null;
  supervisorEmployeeId: string | null; supervisorName: string | null; teamId: number | null; teamName: string | null;
  resources: number; allocations: number;
}
export interface ProductionTeam {
  id: number; code: string; name: string; inUse: boolean; departmentCardId: string | null; departmentName: string | null;
  supervisorEmployeeId: string | null; supervisorName: string | null; members: { id: string; name: string; code: string | null }[];
}

export interface OrderProcess {
  id: number; itemNo: number; processId: number; processCode: string | null; processName: string | null; activityExplanation: string | null;
  durationDays: number; durationRule: DurationRule; quantityBasis: "allocation" | "manual"; unitId: number | null; unitCode: string | null;
  dailyCapacity: number | null; mandatory: boolean; dependencyCondition: DepCondition; parallelGroup: string | null; previousOrderNo: string | null;
  deps: TnaDependency[];
}
export interface Allocation {
  id: number; lineId: number; lineCode: string; lineName: string; lineDailyCapacity: number | null; quantity: number;
  color: string | null; size: string | null; lotNo: string | null; supervisorEmployeeId: string | null; supervisorName: string | null;
  teamId: number | null; teamName: string | null; plannedStart: string | null; targetEnd: string | null; skipItemNos: number[];
  manualQty: Record<string, number>; status: "draft" | "approved" | "cancelled"; remarks: string | null; approvedAt: string | null;
  cancelledAt: string | null; cancelReason: string | null; plannedFinish: string | null;
}
export interface Workspace {
  today: string;
  workOrder: { id: number; no: string | null; customer: string | null; style: { code: string | null; name: string | null } | null; orderDate: string | null; deliveryDate: string | null; orderQty: number; orderQtySource: string; closed: boolean };
  assignment: { id: number; tnaId: number; tnaNo: string; tnaExplanation: string | null; startDate: string } | null;
  processes: OrderProcess[];
  allocations: Allocation[];
  totals: { orderQty: number; allocated: number; approved: number; draft: number; remaining: number };
  version: string;
}
export interface PreviewProcess {
  itemNo: number; processId: number; processCode: string | null; processName: string; plannedQty: number | null; unitCode: string | null;
  durationRule: DurationRule; dailyCapacity: number | null; productionDays: number; durationDays: number; dependencyCondition: DepCondition; deps: TnaDependency[];
  plannedStart: string; plannedEnd: string; latestStart: string; latestFinish: string; floatDays: number; critical: boolean;
}
export interface PreviewAllocation {
  allocationId: number; lineId: number; lineCode: string; lineName: string; quantity: number; color: string | null; size: string | null; lotNo: string | null;
  plannedStart: string; targetEnd: string | null; finish: string | null; delayDays: number; processes: PreviewProcess[]; errors: string[]; warnings: string[];
}
export interface Preview {
  workOrder: { id: number; no: string | null; deliveryDate: string | null };
  workingDays: number[];
  allocations: PreviewAllocation[];
  planChanges: { processId: number; processName: string; before: { start: string | null; end: string | null } | null; after: { start: string; end: string } }[];
  errors: string[]; warnings: string[]; needsConfirm: boolean; version: string;
}

export type GanttStatus = "completed" | "delayed" | "in-progress" | "due" | "planned";
export interface GanttRow {
  id: number; allocationId: number; itemNo: number; processId: number; processCode: string | null; processName: string | null;
  workOrderId: number; workOrderNo: string | null; deliveryDate: string | null; lineId: number; lineCode: string; lineName: string; lineQty: number;
  color: string | null; size: string | null; lotNo: string | null; plannedQty: number | null; unitCode: string | null; durationRule: DurationRule;
  durationDays: number; dailyCapacity: number | null; plannedStart: string; plannedEnd: string; latestStart: string | null; latestFinish: string | null;
  floatDays: number; critical: boolean; departmentCardId: string | null; departmentName: string | null; supervisorEmployeeId: string | null;
  supervisorName: string | null; teamId: number | null; teamName: string | null; dependencyCondition: DepCondition; deps: TnaDependency[];
  status: GanttStatus; delayDays: number; windowDays: number;
  orderActual: { start: string | null; end: string | null; completed: number; planned: number | null; unit: string | null; percent: number | null } | null;
}
export interface GanttData {
  today: string; workingDays: number[]; truncated: boolean; rows: GanttRow[];
  orders: { id: number; no: string | null; deliveryDate: string | null; finish: string | null }[];
  range: { from: string; to: string } | null;
  summary: { processes: number; critical: number; delayed: number; completed: number; lines: number; orders: number };
}

export const GANTT_STATUS_LABEL: Record<GanttStatus, string> = { completed: "Completed", delayed: "Delayed", "in-progress": "In Progress", due: "Due", planned: "Planned" };
export const GANTT_STATUS_TONE: Record<GanttStatus, { bar: string; text: string; soft: string }> = {
  completed: { bar: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-300", soft: "bg-emerald-50 dark:bg-emerald-950/40" },
  "in-progress": { bar: "bg-blue-500", text: "text-blue-700 dark:text-blue-300", soft: "bg-blue-50 dark:bg-blue-950/40" },
  due: { bar: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", soft: "bg-amber-50 dark:bg-amber-950/40" },
  delayed: { bar: "bg-red-500", text: "text-red-700 dark:text-red-300", soft: "bg-red-50 dark:bg-red-950/40" },
  planned: { bar: "bg-slate-400", text: "text-slate-600 dark:text-slate-300", soft: "bg-slate-50 dark:bg-slate-900/50" },
};

export const fmtNum = (n: number | null | undefined) => (n == null ? "—" : (Math.round(n * 100) / 100).toLocaleString("en-US"));
export const fmtDate = (d: string | null | undefined) => {
  if (!d) return "—";
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
};

let accessPromise: Promise<LineTnaAccess> | null = null;
/** The signed-in user's line-tna rights (asked once per page load; a failure is asked again next time). */
export function useLineTnaAccess() {
  const [access, setAccess] = useState<LineTnaAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    accessPromise ??= lineTnaApi.access().catch((e) => { accessPromise = null; throw e; });
    accessPromise.then((a) => { if (live) setAccess(a); }).catch((e) => { if (live) setError(e?.message ?? "Couldn't check your access"); });
    return () => { live = false; };
  }, []);
  return { access, error };
}

export function NoAccess({ what }: { what: string }) {
  return (
    <div className="m-6 flex flex-col items-center justify-center gap-2 rounded-xl border bg-card p-10 text-center" role="alert" data-line-tna-no-access>
      <Lock className="h-6 w-6 text-muted-foreground" />
      <p className="text-sm font-medium">You don&apos;t have access to {what}</p>
      <p className="max-w-md text-xs text-muted-foreground">Ask an administrator to grant the “line-tna: read” permission to your role.</p>
    </div>
  );
}
