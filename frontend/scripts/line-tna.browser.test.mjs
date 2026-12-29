// Line-wise Production TNA: the REAL pages (Production Lines, Teams, Line-wise TNA, Grand Gantt, the dependency
// editor / Process Flow of the Production TNA template, and Phase B: Line Daily Production, Line Handovers, Reallocate) in the REAL workspace tab system with the app's CSS, in
// React.StrictMode. The REAL lib/nexuscore-api.ts runs; only window.fetch is replaced by an in-memory backend shaped
// like legacy-erp/line-tna.controller.ts (window.__srv), recording every request in window.__req.
//   Run: node --test scripts/line-tna.browser.test.mjs      Screenshots: LT_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const B = "/production-tracking";
const SCREENS = ["lines", "teams", "line-tna", "line-gantt", "tna", "line-daily", "line-handovers", "tna-dashboard", "line-reports"];

const STUBS = {
  "next/navigation": `
    const React = require("react");
    const L = (window.__loc = window.__loc || { path: "/", search: "" });
    const subs = new Set();
    const set = (url) => { const u = new URL(String(url), "http://app.local"); L.path = u.pathname; L.search = u.search.replace(/^\\?/, ""); subs.forEach((f) => f()); };
    window.history.replaceState = (_s, _t, url) => set(url);
    window.history.pushState = (_s, _t, url) => set(url);
    const snap = () => L.path + "?" + L.search;
    const useLoc = () => React.useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, snap);
    exports.usePathname = () => { useLoc(); return L.path; };
    exports.useSearchParams = () => { const s = useLoc(); return React.useMemo(() => new URLSearchParams(L.search), [s]); };
    exports.useRouter = () => window.__router;
    exports.useParams = () => ({});
    exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/company-path": `
    const L = () => window.__loc || { path: "/", search: "" };
    exports.APP_HOME_PATH = "/default";
    exports.toBrowserPath = (p) => p; exports.stripCompanySlug = (p) => p; exports.withCompanySlug = (p) => p;
    exports.slugFromPathname = () => null; exports.getClientCompanySlug = () => null; exports.isAppPath = () => true;
    exports.currentAppPath = (s = true) => L().path + (s && L().search ? "?" + L().search : "");`,
  "./registry.generated": `
    exports.GENERATED_WORKSPACE_MODULES = [
      ${SCREENS.map((s) => `{ path: "${B}/${s}", Component: require("@/app/[company]/(auth)/production-tracking/${s}/page").default }`).join(",\n      ")}
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  // recharts is beyond the harness's tiny bundler (as in production-tracking.browser.test): a stand-in keeps the data it got.
  recharts: `const React = require("react"); const h = React.createElement;
    const chart = ({ data, children }) => h("svg", { className: "recharts-surface", "data-points": JSON.stringify(data || []) }, children);
    exports.ResponsiveContainer = ({ children }) => h("div", { className: "recharts-responsive-container" }, children);
    exports.BarChart = chart; exports.ComposedChart = chart; exports.LineChart = chart;
    exports.Bar = ({ dataKey, name }) => h("g", { "data-bar": dataKey, "data-name": name });
    exports.Line = ({ dataKey, name }) => h("g", { "data-line": dataKey, "data-name": name });
    exports.Cell = () => null; exports.CartesianGrid = () => null; exports.Legend = () => null; exports.Tooltip = () => null; exports.XAxis = () => null; exports.YAxis = () => null;`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/api": `const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
    exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.uploadApi = deep("uploadApi"); exports.api = deep("api"); exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const SERVER = String.raw`
const L = "/legacy-erp/line-tna", T = "/legacy-erp/production-tna";
const err = (status, message) => ({ __error: message, status });
const line = (id) => window.__state.lines.find((l) => l.id === Number(id));
const workspace = () => {
  const s = window.__state, live = s.allocations.filter((a) => a.status !== "cancelled");
  const sum = (x) => x.reduce((t, a) => t + a.quantity, 0);
  const approved = sum(live.filter((a) => a.status === "approved"));
  return { today: "2026-12-19", workOrder: s.workOrder, assignment: s.assignment, processes: s.processes, allocations: s.allocations,
    totals: { orderQty: s.workOrder.orderQty, allocated: sum(live), approved, draft: sum(live) - approved, remaining: s.workOrder.orderQty - sum(live) }, version: "v" + s.ver,
    reallocations: s.reallocations || [], dailyReady: true };
};
const preview = () => {
  const s = window.__state;
  return { workOrder: { id: 10, no: "WO-10", deliveryDate: "2027-01-20" }, workingDays: [1, 2, 3, 4, 5, 6], errors: s.previewErrors || [], warnings: ["Line L1 finishes on 2027-01-25, after the order's delivery date 2027-01-20."],
    needsConfirm: true, version: "v" + s.ver, planChanges: [{ processId: 1, processName: "Cutting", before: { start: "2026-12-20", end: "2026-12-22" }, after: { start: "2026-12-21", end: "2026-12-24" } }],
    allocations: s.allocations.filter((a) => a.status === "draft").map((a) => ({ allocationId: a.id, lineId: a.lineId, lineCode: a.lineCode, lineName: a.lineName, quantity: a.quantity, color: a.color, size: a.size, lotNo: a.lotNo,
      plannedStart: a.plannedStart, targetEnd: a.targetEnd, finish: "2027-01-25", delayDays: 0, errors: [], warnings: [],
      processes: [{ itemNo: 1, processId: 1, processName: "Cutting", plannedQty: a.quantity, unitCode: null, durationRule: "fixed", dailyCapacity: null, productionDays: 4, durationDays: 3, dependencyCondition: "AND", deps: [], plannedStart: "2026-12-21", plannedEnd: "2026-12-24", latestStart: "2026-12-21", latestFinish: "2026-12-24", floatDays: 0, critical: true }] })) };
};
window.__srv = (method, full, body) => {
  const s = window.__state, [p, q] = full.split("?"), qs = new URLSearchParams(q || "");
  const m = (re) => p.match(re); let x;
  if (p === L + "/access") return s.access;
  if ((x = m(/line-tna\/refs\/(.+)$/))) return x[1] === "line" ? s.lines : x[1] === "work-order" ? [{ id: 10, no: "WO-10", customer: "Acme", styleCode: "ST-1", tnaNo: "T1", approvedLines: 0 }] : x[1] === "resource" ? [{ id: 7, code: "M7", name: "Machine 7" }] : x[1] === "employee" ? [{ id: "e1", code: "E1", name: "Employee One" }] : [];
  if (p === L + "/lines" && method === "GET") return s.lines;
  if (p === L + "/lines" && method === "POST") { const l = { id: 99, resources: 0, allocations: 0, ...body, resources: body.resourceIds.length }; s.lines.push(l); return l; }
  if ((x = m(/line-tna\/lines\/(\d+)$/))) {
    if (method === "DELETE") return line(x[1]).allocations ? err(409, "Line L1 has live allocations") : (s.lines = s.lines.filter((l) => l.id !== Number(x[1])), {});
    return { ...line(x[1]), resources: [] };
  }
  if (p === L + "/teams" && method === "GET") return s.teams;
  if (p === L + "/teams" && method === "POST") { const t = { id: 5, ...body, members: body.memberIds.map((id) => ({ id, name: "Employee One", code: "E1" })) }; s.teams.push(t); return t; }
  if (p === L + "/orders/10" && method === "GET") return workspace();
  if (p === L + "/orders/10/allocations" && method === "PUT") {
    if (body.version !== "v" + s.ver) return err(409, "changed by someone else");
    s.ver++;
    s.allocations = s.allocations.filter((a) => a.status !== "draft").concat(body.allocations.map((a, i) => ({ ...a, id: a.id || 100 + i, lineCode: line(a.lineId).code, lineName: line(a.lineId).name, status: "draft", plannedFinish: null })));
    return workspace();
  }
  if (p === L + "/orders/10/preview") return preview();
  if (p === L + "/orders/10/approve") {
    if (s.conflict) { s.conflict = false; s.ver++; return err(409, "The line allocation changed since the preview"); }
    s.ver++; const d = s.allocations.filter((a) => a.status === "draft"); d.forEach((a) => { a.status = "approved"; a.plannedFinish = "2027-01-25"; });
    return { approved: d.length, warnings: [], planChanges: preview().planChanges, workspace: workspace() };
  }
  if ((x = m(/allocations\/(\d+)\/cancel$/))) { const a = s.allocations.find((y) => y.id === Number(x[1])); a.status = "cancelled"; a.cancelReason = body.reason; a.cancelledAt = "2026-12-19"; s.ver++; return { message: "Cancelled" }; }
  if (p === L + "/gantt") return s.gantt;
  // Phase B
  if ((x = m(/allocations\/(\d+)\/reallocate$/))) {
    const a = s.allocations.find((y) => y.id === Number(x[1])), to = line(body.toLineId);
    a.quantity -= body.quantity; s.ver++;
    s.allocations.push({ ...a, id: 300, lineId: to.id, lineCode: to.code, lineName: to.name, quantity: body.quantity, status: "draft", startedQty: 0, actualEntries: 0, handovers: 0, plannedStart: body.plannedStart });
    s.reallocations = [{ id: 1, fromAllocationId: a.id, toAllocationId: 300, fromLine: a.lineCode, toLine: to.code, quantity: body.quantity, fromQtyBefore: a.quantity + body.quantity, startedQty: a.startedQty, reason: body.reason, createdAt: "2026-12-21" }];
    return { moved: body.quantity, sourceLeft: a.quantity, notes: ["The moved quantity is a draft on the new line."], workspace: workspace() };
  }
  if (p === L + "/daily/board") return s.board;
  if (m(/daily\/processes\/\d+$/)) return s.proc;
  if (p === L + "/daily/plans" && method === "PUT") return { changed: body.entries.length };
  if (p === L + "/daily/plans/generate") return { created: body.lineProcessIds.length * 3, skipped: [] };
  if (p === L + "/daily/actuals" && method === "POST") {
    if (s.actualFail) { s.actualFail = false; return err(400, "Production date can't be in the future"); }
    return { id: 77, replayed: false, warnings: ["Line L1 Sewing: good + rejected (2,100) is more than its planned 2,000."], context: s.proc };
  }
  if (m(/daily\/actuals\/\d+\/delete$/)) return { message: "Deleted", context: s.proc };
  if (m(/daily\/actuals\/\d+$/) && method === "PUT") return { id: 1, warnings: [], context: s.proc };
  if (p === L + "/handovers" && method === "GET") return s.handovers.filter((h) => !qs.get("status") || h.status === qs.get("status"));
  if (p === L + "/handovers" && method === "POST") return { id: 90, ...body, status: "issued" };
  if ((x = m(/handovers\/(\d+)\/(receive|cancel)$/))) {
    const h = s.handovers.find((y) => y.id === Number(x[1]));
    Object.assign(h, x[2] === "receive" ? { status: "received", acceptedQty: body.acceptedQty, rejectedQty: body.rejectedQty, receivedDate: body.receivedDate } : { status: "cancelled", cancelReason: body.reason });
    return h;
  }
  // Phase C
  if (p === L + "/reports/dashboard") return s.dashboard;
  if ((x = m(/line-tna\/reports\/([a-z-]+)$/))) return s.reports[x[1]] || err(400, "Report is not valid");
  // the TNA template screen
  if (p === T + "/access") return { read: true, create: true, update: true, delete: true };
  if (p === T + "/refs/process") return [1, 2, 3].map((id) => ({ id, code: "P" + id, name: "Process " + id }));
  if (p.startsWith(T + "/refs/")) return [];
  if (p === T + "/1" && method === "GET") return s.tna;
  if (p === T + "/1" && method === "PUT") return { ...s.tna, version: "t2", lines: body.lines.map((l, i) => ({ ...s.tna.lines[i], ...l })) };
  if (p.startsWith(T + "/tracking")) return { orders: [], today: "2026-12-19", summary: {}, lineAverages: {} };
  return err(404, "Unexpected " + method + " " + full);
};
window.fetch = (url, init = {}) => new Promise((resolve) => setTimeout(() => {
  const full = String(url).replace(/^.*\/api\/v1/, ""), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
  (window.__req = window.__req || []).push({ method, path: full, body });
  const out = window.__srv(method, full, body), bad = out && out.__error;
  resolve(new Response(JSON.stringify(bad ? { success: false, message: out.__error } : { success: true, data: out === undefined ? null : out }), { status: bad ? out.status : 200, headers: { "Content-Type": "application/json" } }));
}, 5));`;

const ln = (id, extra = {}) => ({ id, code: `L${id}`, name: `Line ${id}`, explanation: null, inUse: true, dailyCapacity: 800, departmentCardId: null, departmentName: null, supervisorEmployeeId: null, supervisorName: null, teamId: null, teamName: null, resources: 0, allocations: 0, ...extra });
const proc = (itemNo, name, extra = {}) => ({ id: itemNo, itemNo, processId: itemNo, processCode: null, processName: name, activityExplanation: null, durationDays: 3, durationRule: "fixed", quantityBasis: "allocation", unitId: null, unitCode: null, dailyCapacity: null, mandatory: true, dependencyCondition: "AND", parallelGroup: null, previousOrderNo: null, deps: [], ...extra });
const g = (id, wo, lineId, itemNo, start, end, extra = {}) => ({ id, allocationId: wo * 10 + lineId, itemNo, processId: itemNo, processCode: null, processName: `Process ${itemNo}`, workOrderId: wo, workOrderNo: `WO-${wo}`, deliveryDate: "2027-01-02", lineId, lineCode: `L${lineId}`, lineName: `Line ${lineId}`, lineQty: 1000, color: null, size: null, lotNo: null, plannedQty: 1000, unitCode: null, durationRule: "fixed", durationDays: 2, dailyCapacity: null, plannedStart: start, plannedEnd: end, latestStart: start, latestFinish: end, floatDays: 0, critical: false, departmentCardId: null, departmentName: null, supervisorEmployeeId: null, supervisorName: null, teamId: null, teamName: null, dependencyCondition: "AND", deps: [], status: "planned", delayDays: 0, windowDays: 3, orderActual: null, ...extra });
const tl = (id, prev, deps, extra = {}) => ({ id, itemNo: id, previousOrderNo: prev, sampleTypeId: null, processId: id, processName: `Process ${id}`, activityExplanation: null, durationDays: 2, resourceId: null, capacity: null, explanation: null, specialCode: null, inUse: true, dependencies: deps, dependencyCondition: "AND", parallelGroup: null, durationRule: "fixed", quantityBasis: "allocation", unitId: null, dailyCapacity: null, departmentCardId: null, supervisorEmployeeId: null, teamId: null, mandatory: true, ...extra });
const ALL = { read: true, create: true, update: true, delete: true, approve: true, postProduction: true };
const lpInfo = (id, lineId, itemNo, name, extra = {}) => ({ id, allocationId: 40 + lineId, itemNo, processId: itemNo, processCode: null, processName: name, plannedQty: 2000, unitId: null, unitCode: null, durationRule: "line", dailyCapacity: 500,
  plannedStart: "2026-12-18", plannedEnd: "2026-12-23", critical: false, floatDays: 0, workOrderId: 10, workOrderNo: "WO-10", lineId, lineCode: `L${lineId}`, lineName: `Line ${lineId}`, lineQty: 2000,
  color: null, size: null, lotNo: null, allocationStatus: "approved", supervisorEmployeeId: null, supervisorName: null, teamId: null, teamName: null, orderLocked: false, ...extra });
const progress = (extra = {}) => ({ good: 900, rejected: 10, rework: 5, downtimeMinutes: 30, entries: 2, firstDate: "2026-12-18", lastDate: "2026-12-20", handedOver: 300, receivedAccepted: 0, receivedRejected: 0, awaitingReceipt: 0, ...extra });
const brow = (id, lineId, itemNo, name, extra = {}) => ({ ...lpInfo(id, lineId, itemNo, name), status: "in-progress", dayPlan: 500, dayPlanRows: 1, dayShiftRows: 0, planToDate: 1500, hasPlan: true,
  day: { good: 450, rejected: 5, rework: 0, downtimeMinutes: 0, entries: 1 }, goodToDate: 900, total: progress(), balance: 1100, percent: 45, handoverable: 600, inWindow: true, ...extra });
const hov = (id, status, extra = {}) => ({ id, workOrderId: 10, workOrderNo: "WO-10", fromLineProcessId: 1, toLineProcessId: 2, fromLine: "L1", fromProcess: "Cutting", fromItemNo: 1, toLine: "L1", toProcess: "Sewing", toItemNo: 2,
  qty: 300, handoverDate: "2026-12-20", remarks: null, status, receivedDate: null, receivedQty: null, acceptedQty: null, rejectedQty: null, receiveRemarks: null, cancelReason: null, ...extra });
const DAILY = {
  board: { date: "2026-12-21", today: "2026-12-21", summary: { processes: 2, dayPlan: 500, dayGood: 450, dayRejected: 5, dayRework: 0, delayed: 0, lines: 1 },
    rows: [brow(1, 1, 1, "Cutting"), brow(2, 1, 2, "Sewing", { hasPlan: false, dayPlan: null, dayPlanRows: 0, planToDate: null, day: { good: 0, rejected: 0, rework: 0, downtimeMinutes: 0, entries: 0 }, status: "due" })] },
  proc: { today: "2026-12-21", process: lpInfo(1, 1, 1, "Cutting"), colors: [{ color: "NAVY", sizes: ["M", "L"] }], shifts: [{ id: "s1", name: "Morning", startTime: "06:00", endTime: "14:00" }],
    plans: [{ id: 1, planDate: "2026-12-18", shiftId: null, shiftName: null, plannedQty: 500, remarks: null, source: "generated" }],
    actuals: [{ id: 5, productionId: 55, actualDate: "2026-12-18", shiftId: null, shiftName: null, employeeId: null, employeeName: null, resourceId: null, resourceCode: null, rejectedQty: 10, reworkQty: 5, downtimeMinutes: 30,
      delayReason: "Power cut", remarks: null, deletedAt: null, deleteReason: null, productionDeleted: false, documentNo: null, factoryName: null, qualityName: null, weight: null, sizes: { M: 500, L: 400 }, color: "NAVY", good: 900, live: true }],
    handovers: [hov(11, "issued")], successors: [{ id: 2, itemNo: 2, processName: "Sewing", lineCode: "L1", lineId: 1 }, { id: 3, itemNo: 2, processName: "Sewing", lineCode: "L2", lineId: 2 }],
    progress: progress(), status: "in-progress", handoverable: 600, planTotal: 500 },
  handovers: [hov(11, "issued"), hov(12, "received", { acceptedQty: 280, rejectedQty: 20, receivedDate: "2026-12-20" })],
};
const lrow = (id, over = {}) => ({ id, allocationId: 1, itemNo: 3, processId: 3, processName: "Sewing", workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", deliveryDate: "2027-01-20",
  lineId: 1, lineCode: "L1", lineName: "Line 1", lineQty: 12000, color: "NAVY", size: null, lotNo: null, plannedQty: 12000, unitCode: null, plannedStart: "2026-12-01", plannedEnd: "2026-12-12",
  good: 900, rejected: 20, rework: 15, balance: 11100, percent: 7.5, plannedToDate: 12000, behind: 11100, efficiency: 7.5, actualStart: "2026-12-04", lastEntry: "2026-12-05", completedOn: null,
  status: "delayed", delayDays: 6, handedOver: 200, receivedAccepted: 0, awaitingReceipt: 0, supervisorName: "Sam", teamName: "Team A", ...over });
const REPORTS = {
  dashboard: { today: "2026-12-21", truncated: false,
    kpis: { orders: 2, lines: 2, processes: 6, inProgress: 2, due: 1, delayed: 2, completed: 1, critical: 1, todayPlan: 1000, todayGood: 700, weekPlan: 7000, weekGood: 6300, weekAchievement: 90, efficiency30: 88.5, quality30: 97.6, waitingHandovers: 1, waitingQty: 200 },
    trend: Array.from({ length: 14 }, (_, i) => ({ date: `2026-12-${String(8 + i).padStart(2, "0")}`, plan: 1000, good: 800 + i * 10 })),
    lines: [{ lineId: 1, lineCode: "L1", lineName: "Line 1", planned: 12000, good: 10500, rejected: 20, efficiency: 87.5, quality: 99.8, downtimeMinutes: 45 }, { lineId: 2, lineCode: "L2", lineName: "Line 2", planned: 0, good: 0, rejected: 0, efficiency: null, quality: null, downtimeMinutes: 0 }],
    bottlenecks: [{ processId: 3, processName: "Sewing", delayed: 2, behindPlan: 0, delayDays: 9, balance: 18800, awaitingReceipt: 0, topReasons: [{ reason: "Machine breakdown", count: 2 }] }],
    atRisk: [{ workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", deliveryDate: "2026-12-10", plannedFinish: "2026-12-12", delayed: 2, maxDelayDays: 6, lines: 2 }],
    statusCounts: [["completed", 1], ["delayed", 2], ["in-progress", 2], ["due", 1], ["planned", 0]].map(([status, count]) => ({ status, count })) },
  reports: {
    "line-tracking": { today: "2026-12-21", range: null, truncated: false, rows: [lrow(1), lrow(2, { lineId: 2, lineCode: "L2", good: 300, balance: 7700, efficiency: 3.8, status: "in-progress", delayDays: 0 })],
      orderTotals: [{ workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", deliveryDate: "2027-01-20", itemNo: 3, processId: 3, processName: "Sewing", lines: 2, plannedQty: 20000, good: 1200, balance: 18800, percent: 6, plannedEnd: "2026-12-12", completedOn: null, delayed: 1 }],
      lineTotals: [{ lineId: 1, lineCode: "L1", lineName: "Line 1", orders: 1, processes: 1, good: 900, rejected: 20, plannedToDate: 12000, efficiency: 7.5, completed: 0, delayed: 1 }],
      summary: { orders: 1, lines: 2, processes: 2, completed: 0, delayed: 1, inProgress: 1, good: 1200, rejected: 20, rework: 15 } },
    "efficiency": { today: "2026-12-21", range: { from: "2026-11-22", to: "2026-12-21" }, truncated: false,
      lines: [{ lineId: 1, lineCode: "L1", lineName: "Line 1", dailyCapacity: 1000, orders: 1, planned: 12000, good: 13000, rejected: 20, rework: 15, efficiency: 7.5, quality: 99.8, reworkRate: 0.1, downtimeMinutes: 45, activeDays: 4, entries: 4,
        processes: [{ processId: 3, processName: "Sewing", unitCode: null, planned: 12000, good: 900, rejected: 20, rework: 15, efficiency: 7.5, activeDays: 2, perDay: 450, dailyCapacity: 1000, utilization: 45 }] }],
      totals: { planned: 12000, good: 13000, rejected: 20, rework: 15, efficiency: 7.5, quality: 99.8, downtimeMinutes: 45 } },
    "delays": { today: "2026-12-21", truncated: false, rows: [{ ...lrow(1), kind: "delayed", downtimeMinutes: 45, reasons: [{ reason: "Machine breakdown", count: 2 }], pastDelivery: true }],
      bottlenecks: [{ processId: 3, processName: "Sewing", lineProcesses: 2, delayed: 2, behindPlan: 0, delayDays: 9, maxDelayDays: 6, balance: 18800, behind: 0, downtimeMinutes: 45, awaitingReceipt: 0, topReasons: [{ reason: "Machine breakdown", count: 2 }] }],
      summary: { delayed: 1, behindPlan: 0, pastDelivery: 1, delayDays: 6, orders: 1, lines: 1 } },
    "expense": { today: "2026-12-21", range: { from: "2026-11-22", to: "2026-12-21" }, truncated: false,
      rows: [
        { id: 501, date: "2026-12-20", documentNo: "D-1", workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", processId: 3, processName: "Sewing", color: "NAVY", factoryName: null, lineId: 3, lineCode: "L3", lineName: "Line 3", lineKind: "without-plan", qty: 40, unitPrice: 12.5, amount: 500, mode: "in" },
        { id: 502, date: "2026-12-19", documentNo: null, workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", processId: 3, processName: "Sewing", color: "NAVY", factoryName: null, lineId: 1, lineCode: "L1", lineName: "Line 1", lineKind: "planned", qty: 100, unitPrice: 10, amount: 1000, mode: "in" },
        { id: 503, date: "2026-12-18", documentNo: null, workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", processId: 3, processName: "Sewing", color: "NAVY", factoryName: null, lineId: null, lineCode: null, lineName: null, lineKind: "none", qty: 3, unitPrice: null, amount: null, mode: "out" },
      ],
      byLine: [
        { lineId: 1, lineCode: "L1", lineName: "Line 1", orders: 1, entries: 1, qty: 100, pricedQty: 100, amount: 1000, unpriced: 0, avgPrice: 10, withoutPlanQty: 0 },
        { lineId: 3, lineCode: "L3", lineName: "Line 3", orders: 1, entries: 1, qty: 40, pricedQty: 40, amount: 500, unpriced: 0, avgPrice: 12.5, withoutPlanQty: 40 },
        { lineId: null, lineCode: null, lineName: null, orders: 1, entries: 1, qty: 3, pricedQty: 0, amount: 0, unpriced: 1, avgPrice: null, withoutPlanQty: 0 },
      ],
      byMode: [{ mode: "in", modeLabel: "Manufacturing IN", entries: 2, qty: 140, pricedQty: 140, amount: 1500, unpriced: 0, avgPrice: 10.7143 }, { mode: "out", modeLabel: "Manufacturing OUT", entries: 1, qty: 3, pricedQty: 0, amount: 0, unpriced: 1, avgPrice: null }],
      byOrder: [{ workOrderId: 10, workOrderNo: "WO-10", customer: "Acme", lines: 2, entries: 3, qty: 143, pricedQty: 140, amount: 1500, unpriced: 1, avgPrice: 10.7143 }],
      byProcess: [{ processId: 3, processName: "Sewing", lines: 2, entries: 3, qty: 143, pricedQty: 140, amount: 1500, unpriced: 1, avgPrice: 10.7143 }],
      totals: { entries: 3, qty: 143, pricedQty: 140, amount: 1500, unpriced: 1, avgPrice: 10.7143, orders: 1, lines: 2 } },
  },
};
const fixture = (over = {}) => ({
  access: ALL, ver: 1, lines: [ln(1, { allocations: 1 }), ln(2, { dailyCapacity: null })], teams: [],
  workOrder: { id: 10, no: "WO-10", customer: "Acme", style: { code: "ST-1", name: "Polo" }, orderDate: "2026-12-01", deliveryDate: "2027-01-20", orderQty: 20000, orderQtySource: "items", closed: false },
  assignment: { id: 3, tnaId: 1, tnaNo: "T1", tnaExplanation: "x", startDate: "2026-12-21" },
  processes: [proc(1, "Cutting", { planStart: "2026-12-21", planEnd: "2026-12-23" }), proc(2, "Accessories", { mandatory: false, quantityBasis: "manual", unitCode: "KG", planStart: "2026-12-22", planEnd: "2026-12-22" }), proc(3, "Sewing", { durationRule: "line", deps: [{ itemNo: 1, type: "FS", lagDays: 1 }] })],
  allocations: [],
  gantt: { today: "2026-12-19", workingDays: [1, 2, 3, 4, 5, 6], truncated: false,
    rows: [g(1, 10, 1, 1, "2026-12-14", "2026-12-16", { status: "delayed", delayDays: 3, critical: true }), g(2, 10, 1, 2, "2026-12-17", "2026-12-22", { critical: true, deps: [{ itemNo: 1, type: "FS", lagDays: 0 }] }), g(3, 10, 2, 1, "2026-12-15", "2026-12-18", { status: "completed", latestFinish: "2026-12-22", floatDays: 3 })],
    orders: [{ id: 10, no: "WO-10", deliveryDate: "2027-01-02", finish: "2026-12-22" }], range: { from: "2026-12-14", to: "2026-12-22" }, summary: { processes: 3, critical: 2, delayed: 1, completed: 1, lines: 2, orders: 1 } },
  tna: { id: 1, tnaNo: "T1", explanation: "Basic", customerAccountId: null, styleCardId: null, styleGroup: null, brand: null, styleDepartmentId: null, inUse: true, version: "t1", assignedOrders: 0, assignmentHistory: 0, updatedAt: "2026-12-19",
    lines: [tl(1, null, []), tl(2, "1", [{ itemNo: 1, type: "SS", lagDays: 2 }], { parallelGroup: "A", durationRule: "quantity", dailyCapacity: 500, mandatory: false }), tl(3, "1", [{ itemNo: 1, type: "FS", lagDays: 0 }])] },
  ...DAILY,
  dashboard: REPORTS.dashboard, reports: REPORTS.reports,
  ...over,
});

describe("Line-wise Production TNA screens (browser, StrictMode)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (!page) return;
    const errors = page.consoleErrors;
    await page.close(); page = null;
    assert.deepEqual(errors, [], "no page errors");
  });
  const boot = async (href, state) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>sessionStorage.clear();window.__state = ${JSON.stringify(state)};${SERVER}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1700, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(href)})`);
  };
  const shot = async (name) => { if (process.env.LT_SHOT_DIR) await page.screenshot(path.join(process.env.LT_SHOT_DIR, name)); };
  const reqs = (method, re) => page.evaluate(`(window.__req || []).filter((r) => r.method === ${JSON.stringify(method)} && new RegExp(${JSON.stringify(re)}).test(r.path))`);
  const label = (l) => `document.querySelector('[aria-label=${JSON.stringify(l)}]')`;
  const set = (l, value) => page.evaluate(`(() => { const el = ${label(l)}; const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName] || HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  const btn = (text) => `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === ${JSON.stringify(text)}).pop()`;
  /** Dialogs fade and zoom in / out: a click during that lands on the overlay or beside the button. */
  const settled = () => page.waitFor(`document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)`, { timeout: 5000, label: "animations finished" });
  const press = async (text) => {
    await settled();
    await page.waitFor(`(() => { const b = ${btn(text)}; return !!b && !b.disabled && (getComputedStyle(document.body).pointerEvents !== 'none' || !!b.closest('[role="dialog"],[role="alertdialog"]')); })()`, { timeout: 8000, label: `button ${text} ready` });
    await page.click(btn(text));
  };
  const pick = async (l, text) => {
    await page.click(label(l));
    const opt = `[...document.querySelectorAll('[cmdk-item]')].find((o) => o.textContent.includes(${JSON.stringify(text)}))`;
    await page.waitFor(`!!(${opt})`, { timeout: 5000, label: `option ${text}` });
    await page.click(opt);
    await page.waitFor(`!document.querySelector('[cmdk-item]')`, { timeout: 5000, label: "lookup closed" });
  };
  /** Clicks once dialog animations have finished (a click during the zoom-in lands beside the target). */
  const tap = async (expr) => { await settled(); await page.click(expr); };
  const toast = (kind, re) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === ${JSON.stringify(kind)} && ${re}.test(m))`, { timeout: 5000, label: `toast ${re}` });

  it("1. allocation: defaults to the open quantity; saves, previews, approves after confirming; cancels with a reason", async () => {
    await boot(`${B}/line-tna?wo=10`, fixture());
    await page.waitFor(`!!document.querySelector('[data-allocation-grid]')`, { timeout: 20000, label: "order" });
    assert.equal(await page.evaluate(`${btn("Approve")}.disabled`), true, "no approval without a preview");
    // Each order process shows its Production Plan dates next to its duration (one day = one date; none = not planned).
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-process-plan]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`), ["· 21 Dec – 23 Dec", "· 22 Dec", "· not planned"]);
    assert.match(await page.evaluate(`document.querySelector('[data-process-item="1"]').title`), /^Plan 21 Dec 2026 – 23 Dec 2026 · /);
    await press("Add Line");
    assert.equal(await page.evaluate(`${label("Line row 1 Quantity")}.value`), "20000");
    assert.equal(await page.evaluate(`${label("Line row 1 Planned Start")}.value`), "2026-12-21", "the TNA start");
    await pick("Line row 1 Line", "L1");
    await set("Line row 1 Quantity", "25000");
    await press("Save Draft");
    await toast("error", "/more than the order quantity 20,000 \\(over by 5,000\\)/");
    assert.equal((await reqs("PUT", "allocations$")).length, 0, "an over-allocation is not sent");
    await set("Line row 1 Quantity", "8000");
    await page.click(label("Line row 1 Processes"));
    await page.waitFor(`!!${label("Line row 1 Accessories quantity")}`, { label: "manual quantity" });
    // Every process (mandatory too) can be ticked per line — processes are split over lines.
    assert.ok(await page.evaluate(`!!${label("Line row 1 run Cutting")} && !!${label("Line row 1 run Sewing")}`), "mandatory processes are tickable per line");
    await set("Line row 1 Accessories quantity", "120.5");
    await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await press("Preview Schedule");
    await page.waitFor(`!!document.querySelector('[data-preview-line="L1"]')`, { timeout: 8000, label: "preview" });
    const [saved] = await reqs("PUT", "orders/10/allocations$");
    assert.equal(saved.body.version, "v1");
    assert.deepEqual([saved.body.allocations[0].lineId, saved.body.allocations[0].quantity, saved.body.allocations[0].manualQty], [1, 8000, { 2: 120.5 }]);
    await shot("line-tna-preview.png");
    assert.equal((await reqs("POST", "approve$")).length, 0);
    await press("Approve");
    await page.waitFor(`!!document.querySelector('[data-plan-changes]')`, { label: "plan changes" });
    assert.match(await page.evaluate(`document.querySelector('[data-plan-changes]').innerText`), /Cutting[\s\S]*20 Dec 2026[\s\S]*24 Dec 2026/);
    await press("Confirm & Approve");
    await page.waitFor(`!!document.querySelector('[data-allocation-status="approved"]')`, { timeout: 8000, label: "approved" });
    await page.waitFor(`!document.querySelector('[role="dialog"]')`, { label: "approval dialog closed" });
    const [ap] = await reqs("POST", "approve$");
    assert.deepEqual(ap.body, { allocationIds: [100], confirm: true, version: "v2" });
    await press("Cancel");
    await page.waitFor(`!!${label("Cancel reason")}`, { label: "cancel dialog" });
    assert.equal(await page.evaluate(`${btn("Cancel allocation")}.disabled`), true, "a reason is required");
    await set("Cancel reason", "Line breakdown");
    await press("Cancel allocation");
    await page.waitFor(`!document.querySelector('[data-allocation-status="approved"]') && /1 cancelled allocation/.test(document.querySelector('[data-line-tna]').innerText)`, { timeout: 8000, label: "history" });
    assert.equal((await reqs("POST", "cancel$"))[0].body.reason, "Line breakdown");
  });

  it("2. a change by someone else during approval: the message is shown, the order reloads and needs a new preview", async () => {
    const draft = { id: 50, lineId: 1, lineCode: "L1", lineName: "Line 1", quantity: 5000, color: null, size: null, lotNo: null, plannedStart: "2026-12-21", targetEnd: null, skipItemNos: [], manualQty: {}, status: "draft", remarks: null };
    await boot(`${B}/line-tna?wo=10`, fixture({ allocations: [draft], conflict: true }));
    await page.waitFor(`!!document.querySelector('[data-draft-row]')`, { timeout: 20000, label: "draft" });
    // Save & Close with an invalid row: the handler throws, so the tab bar keeps the tab and its changes.
    await set("Line row 1 Quantity", "0");
    assert.equal(await page.evaluate(`window.__ws.saveHandler(window.__ws.state().active)().then(() => 'closed', () => 'kept')`), "kept");
    await set("Line row 1 Quantity", "5000");
    await press("Preview Schedule"); await press("Approve"); await press("Confirm & Approve");
    await toast("error", "/changed since the preview/");
    await page.waitFor(`!document.querySelector('[data-schedule-preview]') && !!document.querySelector('[data-draft-row]') && ${btn("Approve")}.disabled`, { timeout: 8000, label: "review again" });
    assert.equal((await reqs("PUT", ".")).length, 0, "an unchanged draft is not saved again");
  });

  it("3. rights: without approve the button stays off; without read nothing is loaded", async () => {
    const a = { id: 50, lineId: 1, lineCode: "L1", lineName: "Line 1", quantity: 5000, plannedStart: "2026-12-21", targetEnd: null, skipItemNos: [], manualQty: {}, status: "draft" };
    await boot(`${B}/line-tna?wo=10`, fixture({ access: { ...ALL, approve: false }, allocations: [a] }));
    await page.waitFor(`!!document.querySelector('[data-draft-row]')`, { timeout: 20000, label: "draft" });
    await press("Preview Schedule");
    await page.waitFor(`!!document.querySelector('[data-preview-line]')`, { timeout: 8000, label: "preview" });
    assert.equal(await page.evaluate(`${btn("Approve")}.disabled`), true);
    await page.close(); page = null;
    await boot(`${B}/line-gantt`, fixture({ access: { read: false, create: false, update: false, delete: false, approve: false } }));
    await page.waitFor(`!!document.querySelector('[data-line-tna-no-access]')`, { timeout: 20000, label: "no access" });
    assert.equal((await reqs("GET", "gantt")).length, 0);
  });

  it("4. Grand Gantt: bars on their dates, dependency arrow, filters go to the server, views, a second order's link", async () => {
    await boot(`${B}/line-gantt?wo=10`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-gantt-bar]').length === 3`, { timeout: 20000, label: "bars" });
    assert.match((await reqs("GET", "/gantt"))[0].path, /\?workOrderIds=10$/);
    const bars = await page.evaluate(`[...document.querySelectorAll('[data-gantt-bar]')].map((b) => [b.dataset.ganttBar, b.offsetLeft, b.offsetWidth])`);
    assert.deepEqual(bars, [["delayed", 60, 90], ["planned", 150, 180], ["completed", 90, 120]], "2 days of padding, 30 px a day, end day included");
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-gantt-chart] svg path[marker-end]').length`), 1);
    await shot("line-gantt.png");
    await page.click(label("Critical path only"));
    await press("Generate");
    await page.waitFor(`window.__req.some((r) => /criticalOnly=true/.test(r.path))`, { timeout: 5000, label: "critical filter" });
    await press("By Line");
    await page.waitFor(`/Line L2/.test(document.querySelector('[data-gantt-chart]').innerText)`, { label: "by line" });
    await page.evaluate(`window.__ws.open("${B}/line-gantt?wo=11")`);
    await page.waitFor(`window.__req.some((r) => /workOrderIds=11/.test(r.path))`, { timeout: 8000, label: "the second order's chart" });
  });

  it("5. Production Lines and Teams: create with resources / members; a refused delete shows the server's reason", async () => {
    await boot(`${B}/lines`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-line-row]').length === 2`, { timeout: 20000, label: "lines" });
    await press("New Line");
    await page.waitFor(`!!${label("Line Code")}`, { label: "form" });
    await set("Line Code", "L9"); await set("Line Name", "Line Nine"); await set("Daily Capacity", "650");
    await pick("Add resource", "Machine 7");
    await shot("production-line.png");
    await press("Save");
    await page.waitFor(`!!document.querySelector('[data-line-row="L9"]')`, { timeout: 5000, label: "new line" });
    const [c] = await reqs("POST", "/lines$");
    assert.deepEqual([c.body.code, c.body.dailyCapacity, c.body.resourceIds], ["L9", 650, [7]]);
    await page.waitFor(`!document.querySelector('[role="dialog"]')`, { label: "closed" });
    await page.click(`document.querySelector('[data-line-row="L1"]')`);
    await press("Delete");
    await page.waitFor(`!!document.querySelector('[role="alertdialog"]')`, { label: "confirm" });
    await settled();
    await page.click(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === 'Delete')`);
    await toast("error", "/live allocations/");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-line-row="L1"]')`), true);
    await page.close(); page = null;
    await boot(`${B}/teams`, fixture());
    await press("New Team");
    await page.waitFor(`!!${label("Team Code")}`, { label: "team form" });
    await set("Team Code", "T9"); await set("Team Name", "Night crew");
    await pick("Add member", "Employee One");
    await press("Save");
    await page.waitFor(`!!document.querySelector('[data-team-row="T9"]')`, { timeout: 5000, label: "new team" });
    assert.deepEqual((await reqs("POST", "/teams$"))[0].body.memberIds, ["e1"]);
  });

  it("6. TNA template: several predecessors with type / lag / OR; untouched planning fields survive a save; cycle refused; flow view", async () => {
    await boot(`${B}/tna?id=1`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-tna-grid] tr[data-row]').length === 3`, { timeout: 20000, label: "template" });
    await set("Row 1 Previous Order No.", "3");
    await press("Save");
    await toast("error", "/Circular dependency/");
    assert.equal((await reqs("PUT", ".")).length, 0);
    await set("Row 1 Previous Order No.", "");
    await set("Row 3 Previous Order No.", "1, 2");
    await page.click(label("Row 3 Dependency"));
    await page.waitFor(`!!${label("Row 3 follows 2: type")}`, { label: "editor" });
    await set("Row 3 follows 2: type", "FF"); await set("Row 3 Dependency Condition", "OR");
    // A lead is typed character by character: "-" first, then the digits.
    await set("Row 3 follows 2: lag", "-");
    assert.equal(await page.evaluate(`${label("Row 3 follows 2: lag")}.value`), "-", "a minus sign can be typed");
    await set("Row 3 follows 2: lag", "-1");
    await shot("tna-dependency.png");
    await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await press("Process Flow");
    await page.waitFor(`document.querySelectorAll('[data-flow-node]').length === 3`, { label: "flow" });
    assert.match(await page.evaluate(`document.querySelector('[data-process-flow] svg').textContent`), /SS\+2/);
    assert.match(await page.evaluate(`document.querySelector('[data-process-flow] svg').textContent`), /FF-1/);
    await shot("tna-flow.png");
    await press("Save");
    await toast("success", "/saved/");
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-process-flow] svg path[marker-end]').length`), 3, "every dependency has its arrow");
    const [u] = await reqs("PUT", "/production-tna/1$");
    assert.deepEqual(u.body.lines[2].dependencies, [{ itemNo: 1, type: "FS", lagDays: 0 }, { itemNo: 2, type: "FF", lagDays: -1 }]);
    assert.equal(u.body.lines[2].dependencyCondition, "OR");
    const l2 = u.body.lines[1];
    assert.deepEqual([l2.dependencies, l2.parallelGroup, l2.durationRule, l2.dailyCapacity, l2.mandatory], [[{ itemNo: 1, type: "SS", lagDays: 2 }], "A", "quantity", 500, false]);
  });

  it("7. Line Daily Production: the day's plan edited in place, Generate for unplanned rows, an actual posted (same key on retry) with its warning", async () => {
    await boot(`${B}/line-daily`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-board-row]').length === 2`, { timeout: 20000, label: "board" });
    assert.match((await reqs("GET", "daily/board"))[0].path, /date=\d{4}-\d{2}-\d{2}/);
    await shot("line-daily.png");
    // The day's plan: typed and committed on Enter / blur.
    await set("Day plan L1 Sewing", "480");
    // React's onBlur listens to focusout.
    await page.evaluate(`${label("Day plan L1 Sewing")}.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    await page.waitFor(`window.__req.some((r) => r.method === 'PUT' && r.path.endsWith('/daily/plans'))`, { timeout: 5000, label: "plan saved" });
    const [plan] = await reqs("PUT", "daily/plans$");
    assert.deepEqual(plan.body.entries, [{ lineProcessId: 2, planDate: plan.body.entries[0].planDate, plannedQty: 480 }]);
    await press("Generate plans (1)");
    await toast("success", "/3 day plans created/");
    assert.deepEqual((await reqs("POST", "plans/generate$"))[0].body, { lineProcessIds: [2] }, "only the process without a plan");
    // Enter Actual: the only colour is chosen; good per size; a refused post keeps the dialog and its key.
    await tap(`[...document.querySelectorAll('[data-board-row="L1/WO-10/1"] button')].find((b) => b.textContent.includes('Actual'))`);
    await page.waitFor(`!!document.querySelector('[data-actual-dialog]')`, { timeout: 5000, label: "actual dialog" });
    assert.equal(await page.evaluate(`${label("Colour")}.value`), "NAVY");
    await page.evaluate("window.__state.actualFail = true");
    await set("Good M", "600"); await set("Good L", "400"); await set("Rejected", "12"); await set("Shift", "s1");
    await set("Downtime minutes", "20"); await set("Delay reason", "Needle change");
    await pick("Employee", "Employee One");
    await shot("line-actual.png");
    await press("Post actual");
    await toast("error", "/can't be in the future/");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-actual-dialog]')`), true, "the form stays open");
    await press("Post actual");
    await toast("success", "/Actual posted — good 1,000/");
    await toast("warning", "/more than its planned 2,000/");
    const posts = await reqs("POST", "daily/actuals$");
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body.requestKey, posts[1].body.requestKey, "a retry sends the same idempotency key");
    assert.deepEqual([posts[1].body.lineProcessId, posts[1].body.color, posts[1].body.sizes, posts[1].body.rejectedQty, posts[1].body.shiftId, posts[1].body.employeeId, posts[1].body.downtimeMinutes, posts[1].body.delayReason],
      [1, "NAVY", { M: 600, L: 400 }, 12, "s1", "e1", 20, "Needle change"]);
  });

  it("8. process panel: delete needs a reason; hand over to a following process; receive (over-quantity refused in the form); no posting without the Order Manufacturing right", async () => {
    await boot(`${B}/line-daily`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-board-row]').length === 2`, { timeout: 20000, label: "board" });
    await tap(`[...document.querySelectorAll('[data-board-row="L1/WO-10/1"] button')].find((b) => b.textContent.trim() === 'Open')`);
    await page.waitFor(`!!document.querySelector('[data-actual-row="5"]')`, { timeout: 5000, label: "panel" });
    await tap(label("Delete actual"));
    await page.waitFor(`!!${label("Delete reason")}`, { label: "delete dialog" });
    assert.equal(await page.evaluate(`${btn("Delete")}.disabled`), true, "a reason is required");
    await set("Delete reason", "Wrong line");
    await press("Delete");
    await toast("success", "/deleted/");
    assert.equal((await reqs("POST", "actuals/5/delete$"))[0].body.reason, "Wrong line");
    await page.waitFor(`!document.querySelector('[role="dialog"] textarea')`, { label: "delete dialog closed" });
    await settled();
    await tap(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith('Handovers'))`);
    await page.waitFor(`!!document.querySelector('[data-issue-handover]')`, { label: "handover tab" });
    assert.equal(await page.evaluate(`${label("Handover quantity")}.value`), "600", "defaults to what is left to hand over");
    await set("Receiving process", "3"); await set("Handover quantity", "250");
    await shot("line-handover-issue.png");
    await press("Hand over");
    await toast("success", "/Handed over 250/");
    const [h] = await reqs("POST", "/handovers$");
    assert.deepEqual([h.body.fromLineProcessId, h.body.toLineProcessId, h.body.qty], [1, 3, 250]);
    assert.ok(h.body.requestKey);
    await tap(`[...document.querySelectorAll('[data-handover-row="11"] button')].find((b) => b.textContent.includes('Receive'))`);
    await page.waitFor(`!!document.querySelector('[data-receive-dialog]')`, { label: "receive dialog" });
    await set("Accepted quantity", "290"); await set("Rejected quantity", "20");
    assert.equal(await page.evaluate(`${btn("Receive")}.disabled`), true, "accepted + rejected over the handed-over 300");
    await set("Accepted quantity", "280");
    await press("Receive");
    await toast("success", "/Received 300/");
    assert.deepEqual((await reqs("POST", "handovers/11/receive$"))[0].body.acceptedQty, 280);
    await page.close(); page = null;
    await boot(`${B}/line-daily`, fixture({ access: { ...ALL, postProduction: false } }));
    await page.waitFor(`document.querySelectorAll('[data-board-row]').length === 2`, { timeout: 20000, label: "board" });
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-daily-board] button')].some((b) => b.textContent.includes('Actual'))`), false, "no Actual button without order-manufacturing:update");
  });

  it("9. Reallocate: only the unstarted quantity is offered; the moved quantity comes back as a draft; history shown; Cancel hidden once started", async () => {
    const a = { id: 41, lineId: 1, lineCode: "L1", lineName: "Line 1", quantity: 2000, color: null, size: null, lotNo: null, plannedStart: "2026-12-18", targetEnd: null, skipItemNos: [], manualQty: {}, status: "approved", remarks: null, plannedFinish: "2026-12-23", startedQty: 910, actualEntries: 2, handovers: 1 };
    await boot(`${B}/line-tna?wo=10`, fixture({ allocations: [a] }));
    await page.waitFor(`!!document.querySelector('[data-allocation-status="approved"]')`, { timeout: 20000, label: "approved" });
    assert.match(await page.evaluate(`document.querySelector('[data-started]').textContent`), /Produced 910/);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-allocation-status="approved"] button')].some((b) => b.textContent.trim() === 'Cancel')`), false);
    await press("Reallocate");
    await page.waitFor(`!!document.querySelector('[data-reallocate-dialog]')`, { label: "dialog" });
    assert.equal(await page.evaluate(`${label("Quantity to move")}.value`), "1090");
    await pick("Reallocate to line", "L2");
    await set("Quantity to move", "800"); await set("Reallocation reason", "L1 overloaded");
    await shot("line-reallocate.png");
    await press("Reallocate");
    await page.waitFor(`!!document.querySelector('[data-draft-row]') && !!document.querySelector('[data-reallocations]')`, { timeout: 8000, label: "draft + history" });
    const [r] = await reqs("POST", "reallocate$");
    assert.deepEqual([r.body.toLineId, r.body.quantity, r.body.reason], [2, 800, "L1 overloaded"]);
    assert.equal(await page.evaluate(`${label("Line row 1 Quantity")}.value`), "800");
  });

  it("10. Line Handovers register: waiting ones by default, filters go to the server, cancel needs a reason", async () => {
    await boot(`${B}/line-handovers`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-handover-row]').length === 1`, { timeout: 20000, label: "waiting handovers" });
    assert.match((await reqs("GET", "/handovers"))[0].path, /status=issued/);
    await set("Status filter", "");
    await page.waitFor(`document.querySelectorAll('[data-handover-row]').length === 2`, { timeout: 5000, label: "all statuses" });
    await shot("line-handovers.png");
    await tap(`[...document.querySelectorAll('[data-handover-row="11"] button')].find((b) => b.textContent.trim() === 'Cancel')`);
    await page.waitFor(`!!${label("Cancel handover reason")}`, { label: "cancel dialog" });
    assert.equal(await page.evaluate(`${btn("Cancel handover")}.disabled`), true);
    await set("Cancel handover reason", "Wrong process");
    await press("Cancel handover");
    await toast("success", "/cancelled/");
    assert.equal((await reqs("POST", "handovers/11/cancel$"))[0].body.reason, "Wrong process");
  });

  it("11. TNA Dashboard: KPIs, status counts, charts, orders at risk and bottlenecks from the server; the line filter goes to the server", async () => {
    await boot(`${B}/tna-dashboard`, fixture());
    await page.waitFor(`!!document.querySelector('[data-dashboard-kpis]')`, { timeout: 20000, label: "dashboard" });
    const kpis = await page.evaluate(`document.querySelector('[data-dashboard-kpis]').textContent`);
    for (const t of ["Open orders", "Delayed", "Handovers waiting", "90%", "88.5%", "700"]) assert.ok(kpis.includes(t), t);
    assert.equal(await page.evaluate(`document.querySelector('[data-status-count="delayed"]').textContent.includes('2')`), true);
    await page.waitFor(`!!document.querySelector('[data-dashboard-trend] svg') && !!document.querySelector('[data-dashboard-efficiency] svg')`, { timeout: 8000, label: "charts drawn" });
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-report-table="at-risk"] [data-report-row]').length`), 1);
    assert.match(await page.evaluate(`document.querySelector('[data-report-table="bottlenecks"]').innerText`), /Machine breakdown/);
    assert.equal(await page.evaluate(`document.querySelector('[data-kpi-link="Delayed"]').getAttribute('href')`), "/production-tracking/line-reports?report=delays");
    await shot("tna-dashboard.png");
    await pick("Line filter", "L1");
    await page.waitFor(`(window.__req || []).some((r) => r.path.includes('/reports/dashboard') && r.path.includes('lineIds=1'))`, { timeout: 5000, label: "line filter sent" });
  });

  it("12. Production Tracking Reports: tabs load their report, filters go to the server, sortable tables, order reports linked", async () => {
    await boot(`${B}/line-reports`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-report-table="lines"] [data-report-row]').length === 2`, { timeout: 20000, label: "line-wise rows" });
    assert.doesNotMatch((await reqs("GET", "/reports/line-tracking"))[0].path, /from=/, "no date range unless asked");
    assert.match(await page.evaluate(`document.querySelector('[data-report-table="order-totals"]').innerText`), /18,800/);
    // Sort by Good, ascending: L2 (300) first.
    await page.click(`document.querySelector('[data-report-table="lines"] [aria-label="Sort by Good"]')`);
    assert.equal(await page.evaluate(`document.querySelector('[data-report-table="lines"] [data-report-row]').getAttribute('data-report-row')`), "2");
    await set("Status filter", "delayed");
    await page.waitFor(`(window.__req || []).some((r) => r.path.includes('/reports/line-tracking') && r.path.includes('status=delayed'))`, { timeout: 5000, label: "status sent" });
    await page.click(`document.querySelector('[data-filter="use-range"]')`);
    await page.waitFor(`(window.__req || []).some((r) => r.path.includes('/reports/line-tracking') && r.path.includes('from='))`, { timeout: 5000, label: "range sent" });
    await shot("line-reports.png");
    await page.click(`document.querySelector('[data-report-tab="efficiency"]')`);
    await page.waitFor(`!!document.querySelector('[data-report-table="efficiency"] [data-report-row]')`, { timeout: 5000, label: "efficiency" });
    assert.match((await reqs("GET", "/reports/efficiency")).pop().path, /from=\d{4}-\d{2}-\d{2}&to=/);
    assert.match(await page.evaluate(`document.querySelector('[data-report-table="efficiency-processes"]').innerText`), /45%/);
    await page.click(`document.querySelector('[data-report-tab="delays"]')`);
    await page.waitFor(`!!document.querySelector('[data-report-table="delays"] [data-report-row]')`, { timeout: 5000, label: "delays" });
    assert.match(await page.evaluate(`document.querySelector('[data-report-table="delays"]').innerText`), /Machine breakdown \(2\)/);
    // A report the server refuses shows its message.
    await page.click(`document.querySelector('[data-report-tab="people"]')`);
    await page.waitFor(`!!document.querySelector('[data-report-error]')`, { timeout: 5000, label: "error shown" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-report-link]')].map((a) => a.getAttribute('href'))`), ["/production-tracking/lifecycle", "/production-tracking/orders", "/production-tracking/dispatch"]);
  });

  it("13. Production Expense: pieces × price per line / order / process, lines without a plan and entries without a line or price shown", async () => {
    await boot(`${B}/line-reports`, fixture());
    await page.waitFor(`!!document.querySelector('[data-report-tab="expense"]')`, { timeout: 20000, label: "tabs" });
    await page.click(`document.querySelector('[data-report-tab="expense"]')`);
    await page.waitFor(`document.querySelectorAll('[data-report-table="expense-lines"] [data-report-row]').length === 3`, { timeout: 20000, label: "expense lines" });
    assert.match((await reqs("GET", "/reports/expense")).pop().path, /from=\d{4}-\d{2}-\d{2}&to=/, "a ranged report");
    const kpis = await page.evaluate(`document.querySelector('[data-report-summary]').textContent`);
    for (const t of ["1,500.00", "143", "10.71", "Unpriced entries"]) assert.ok(kpis.includes(t), t);
    const byLine = await page.evaluate(`document.querySelector('[data-report-table="expense-lines"]').innerText`);
    assert.match(byLine, /No line/);
    assert.match(byLine, /12\.50/);
    const entries = await page.evaluate(`document.querySelector('[data-report-table="expense-entries"]').innerText`);
    assert.match(entries, /Without plan/);
    assert.match(entries, /Planned/);
    assert.match(entries, /1,000\.00/);
    assert.match(entries, /Manufacturing OUT/);
    assert.match(await page.evaluate(`document.querySelector('[data-report-table="expense-modes"]').innerText`), /Manufacturing IN[\s\S]*1,500\.00[\s\S]*Manufacturing OUT/);
    // Sort the entries by Amount: the unpriced one goes last either way.
    await page.click(`document.querySelector('[data-report-table="expense-entries"] [aria-label="Sort by Amount"]')`);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-report-table="expense-entries"] [data-report-row]')].pop().getAttribute('data-report-row')`), "503");
    await shot("line-reports-expense.png");
  });

  it("14. Line Daily Production from a Task Center link: that day, line and order; the process row highlighted", async () => {
    const q = new URLSearchParams({ date: "2026-12-20", wo: "55", lp: "2", woNo: "WO-55", lineId: "1", line: "L1 — Line 1" });
    await boot(`${B}/line-daily?${q}`, fixture());
    await page.waitFor(`document.querySelectorAll('[data-board-row]').length === 2`, { timeout: 20000, label: "board" });
    const boards = await reqs("GET", "daily/board");
    assert.equal(boards.length, 1, "one board read, straight on the linked day");
    const qs = new URLSearchParams(boards[0].path.split("?")[1]);
    assert.deepEqual([qs.get("date"), qs.get("lineId"), qs.get("workOrderId")], ["2026-12-20", "1", "55"]);
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="Date"]').value`), "2026-12-20");
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="Order filter"]').textContent.trim()`), "WO-55");
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="Line filter"]').textContent.trim()`), "L1 — Line 1");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-board-lp][data-row-highlight]')].map((r) => r.dataset.boardLp)`), ["2"]);
  });
});
