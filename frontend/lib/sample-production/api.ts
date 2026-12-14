// Sample Production Tracking (PLM → Sample Management) — the backend's plm/sample-production routes.
// Every write carries a request key where it creates a row, so a retried click never records twice.
import { api } from "@/lib/nexuscore-api";

const SP = "/plm/sample-production";

export interface SampleProductionAccess { read: boolean; plan: boolean; entry: boolean; correct: boolean; handover: boolean; inspect: boolean; complete: boolean; ready?: boolean }

export interface RegisterFilters {
  search?: string; status?: string; sampleTypeId?: string; accountId?: number | string; departmentId?: string; processId?: string;
  from?: string; to?: string; page?: number; pageSize?: number | "all"; sort?: string; dir?: "asc" | "desc";
}

export type FlowStatus = "not-started" | "in-production" | "completed" | "blocked";
export type ProcessState = "planned" | "in-progress" | "completed" | "blocked";

export interface RegisterRow {
  flowId: string; cardId: string; sampleNumber: string; title: string | null; version: number; colorway: string | null;
  customer: string | null; department: string | null; style: string | null; sampleType: string | null; sampleTypeIds?: string[]; sampleQuantity: number;
  /** Earlier versions of this flow (Revise). */ revisions?: number; completedOn?: string | null;
  startDate: string | null; deliveryDate: string | null; currentProcess: string | null; currentDepartment: string | null;
  progress: number; status: FlowStatus; delayed: boolean; maxDelayDays: number; awaitingReceipt: boolean;
  counts: { total: number; completed: number; inProgress: number; blocked: number; pending: number };
}
export interface Kpis { total: number; notStarted: number; inProduction: number; completed: number; blocked: number; delayed: number; awaitingReceipt: number }
export interface TypeCount { id: string; code: string; name: string; count: number }
export interface RegisterCharts { customers: { name: string; count: number }[]; trend: { weekStart: string; started: number; completed: number }[] }
export interface RegisterResult {
  kpis: Kpis; rows: RegisterRow[]; total: number; page: number; pageSize: number; truncated?: boolean; today?: string;
  /** The Sample Type tabs (counts under the other filters; allTotal = the All Samples tab). */ typeCounts?: TypeCount[]; allTotal?: number; charts?: RegisterCharts;
}

export interface ProcessView {
  id: string; itemNo: number; previousItemNo: number | null; name: string; processCode: string | null; department: string | null;
  unitId: number | null; unitCode: string | null; plannedQty: number | null; inspectionRequired: boolean;
  plannedStart: string; plannedEnd: string; actualStart: string | null; actualEnd: string | null;
  status: string; closeReason: string | null; completedBy: string | null; followers: string[];
  isFirst: boolean; input: number; good: number; rejected: number; rework: number; received: number; receiptRejected: number;
  awaitingReceipt: number; available: number | null; handedOver: number; handoverable: number; pending: number | null;
  progress: number; latestInspection: "pass" | "fail" | null; gateOpen: boolean; state: ProcessState; delayed: boolean; delayDays: number;
}
export interface FlowDetail {
  today: string;
  flow: { id: string; sampleCardId: string; version: number; status: string; startDate: string; deliveryDate: string | null; sampleQuantity: number; colorway: { id: string | null; name: string | null } | null; sampleTypes?: { id: string; name: string }[] };
  card: { id: string; sampleNumber: string; title: string | null; customerName: string | null; dueDate: string | null; department: { name: string } | null; styleCard: { styleNumber: string } | null; designer: { name: string } | null; representative: { name: string } | null } | null;
  overview: { status: FlowStatus; progress: number; counts: RegisterRow["counts"]; delayed: boolean; maxDelayDays: number; awaitingReceipt: boolean; currentTaskId: string | null };
  processes: ProcessView[];
  entries: any[]; handovers: any[]; inspections: any[]; audit: any[];
}

const qs = (f: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const requestKey = () =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const API_BASE = process.env.NEXT_PUBLIC_NEXUSCORE_API_URL || "http://localhost:4000/api/v1";
export type ExportFilters = Omit<RegisterFilters, "page" | "pageSize" | "sort" | "dir"> & { flowIds?: string };

/** The server's Excel / PDF of the samples under these filters (or just `flowIds`). A PDF can go to an already-open
 *  tab (opened inside the click so pop-up blockers allow it) for printing; otherwise the file downloads. */
async function exportFile(f: ExportFilters, format: "xlsx" | "pdf", tab?: Window | null, path = "/export") {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth_token") : null;
  const res = await fetch(`${API_BASE}${SP}${path}${qs({ ...f, ...(path === "/export" ? { format } : {}) } as Record<string, unknown>)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: "Export failed" }));
    throw Object.assign(new Error(err.message || "Export failed"), { status: res.status });
  }
  const url = URL.createObjectURL(await res.blob());
  if (tab) { tab.location.href = url; return; }
  const link = document.createElement("a");
  link.href = url;
  link.download = /filename="([^"]+)"/i.exec(res.headers.get("Content-Disposition") ?? "")?.[1] || `sample-tracking.${format}`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opens the PDF in a new tab for the browser's Print (the tab opens first, inside the click). */
async function printFile(f: ExportFilters) {
  const tab = window.open("", "_blank");
  if (!tab) throw new Error("The print tab was blocked — allow pop-ups for this site and try again.");
  tab.document.write('<!doctype html><title>Preparing…</title><p style="font:14px Arial;padding:16px">Preparing the report…</p>');
  try { await exportFile(f, "pdf", tab); } catch (e) { tab.close(); throw e; }
}

/** One process of a sample on the TNA Sheet / Gantt (GET /plm/sample-production/tna). */
export interface TnaProcess {
  id: string; itemNo: number; previousItemNo: number | null; processId: string | null; processCode: string | null; name: string; department: string | null;
  unitCode: string | null; plannedQty: number | null; good: number; pending: number | null; plannedStart: string | null; plannedEnd: string | null;
  actualStart: string | null; actualEnd: string | null; plannedDuration: number | null; actualDuration: number | null; state: ProcessState;
  delayed: boolean; delayDays: number; completion: number; latestInspection: "pass" | "fail" | null; inspectionRequired: boolean; closeReason: string | null;
}
export type TnaSample = RegisterRow & { processes: TnaProcess[] };
export interface TnaResult { today: string; workingDays: number[]; truncated: boolean; samples: TnaSample[] }
export interface ReplanChange { key: string; taskId: string; itemNo: number; after: number; processName: string | null; afterName: string | null; from: { start: string; end: string }; to: { start: string; end: string }; shiftDays: number }
export interface SampleReplan { flowId: string; today: string; version: string; sampleNumber: string | null; active: boolean; deliveryDate: { from: string | null; to: string | null }; changes: ReplanChange[]; applied?: number }

export const sampleProductionApi = {
  exportFile,
  tna: (f: ExportFilters) => api.get<TnaResult>(`${SP}/tna${qs(f as Record<string, unknown>)}`),
  exportTnaSheet: (f: ExportFilters) => exportFile(f, "xlsx", null, "/tna/export"),
  replanPreview: (flowId: string) => api.post<SampleReplan>(`${SP}/flows/${flowId}/replan/preview`, {}),
  replan: (flowId: string, version: string) => api.post<SampleReplan>(`${SP}/flows/${flowId}/replan`, { version }),
  printFile,
  access: () => api.get<SampleProductionAccess>(`${SP}/access`),
  register: (f: RegisterFilters) => api.get<RegisterResult>(`${SP}/flows${qs(f as Record<string, unknown>)}`),
  detail: (flowId: string) => api.get<FlowDetail>(`${SP}/flows/${flowId}`),
  setPlan: (flowId: string, taskId: string, body: { unitId?: number | null; plannedQty?: number | string | null; inspectionRequired?: boolean }) =>
    api.put<FlowDetail>(`${SP}/flows/${flowId}/processes/${taskId}/plan`, body),
  addEntry: (flowId: string, body: Record<string, unknown>) => api.post<FlowDetail>(`${SP}/flows/${flowId}/entries`, body),
  reverseEntry: (flowId: string, entryId: string, reason: string) => api.post<FlowDetail>(`${SP}/flows/${flowId}/entries/${entryId}/reverse`, { reason }),
  issueHandover: (flowId: string, body: Record<string, unknown>) => api.post<FlowDetail>(`${SP}/flows/${flowId}/handovers`, body),
  receiveHandover: (flowId: string, handoverId: string, body: Record<string, unknown>) => api.post<FlowDetail>(`${SP}/flows/${flowId}/handovers/${handoverId}/receive`, body),
  cancelHandover: (flowId: string, handoverId: string, reason: string) => api.post<FlowDetail>(`${SP}/flows/${flowId}/handovers/${handoverId}/cancel`, { reason }),
  addInspection: (flowId: string, body: Record<string, unknown>) => api.post<FlowDetail>(`${SP}/flows/${flowId}/inspections`, body),
  complete: (flowId: string, taskId: string, body: { reason?: string; completedOn?: string }) => api.post<FlowDetail>(`${SP}/flows/${flowId}/processes/${taskId}/complete`, body),
  reopen: (flowId: string, taskId: string, reason: string) => api.post<FlowDetail>(`${SP}/flows/${flowId}/processes/${taskId}/reopen`, { reason }),
};
