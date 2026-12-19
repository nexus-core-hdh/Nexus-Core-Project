// Line-wise Production TNA: the REAL pages (Production Lines, Teams, Line-wise TNA, Grand Gantt, and the dependency
// editor / Process Flow of the Production TNA template) in the REAL workspace tab system with the app's CSS, in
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
const SCREENS = ["lines", "teams", "line-tna", "line-gantt", "tna"];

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
    totals: { orderQty: s.workOrder.orderQty, allocated: sum(live), approved, draft: sum(live) - approved, remaining: s.workOrder.orderQty - sum(live) }, version: "v" + s.ver };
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
const ALL = { read: true, create: true, update: true, delete: true, approve: true };
const fixture = (over = {}) => ({
  access: ALL, ver: 1, lines: [ln(1, { allocations: 1 }), ln(2, { dailyCapacity: null })], teams: [],
  workOrder: { id: 10, no: "WO-10", customer: "Acme", style: { code: "ST-1", name: "Polo" }, orderDate: "2026-12-01", deliveryDate: "2027-01-20", orderQty: 20000, orderQtySource: "items", closed: false },
  assignment: { id: 3, tnaId: 1, tnaNo: "T1", tnaExplanation: "x", startDate: "2026-12-21" },
  processes: [proc(1, "Cutting"), proc(2, "Accessories", { mandatory: false, quantityBasis: "manual", unitCode: "KG" }), proc(3, "Sewing", { durationRule: "line", deps: [{ itemNo: 1, type: "FS", lagDays: 1 }] })],
  allocations: [],
  gantt: { today: "2026-12-19", workingDays: [1, 2, 3, 4, 5, 6], truncated: false,
    rows: [g(1, 10, 1, 1, "2026-12-14", "2026-12-16", { status: "delayed", delayDays: 3, critical: true }), g(2, 10, 1, 2, "2026-12-17", "2026-12-22", { critical: true, deps: [{ itemNo: 1, type: "FS", lagDays: 0 }] }), g(3, 10, 2, 1, "2026-12-15", "2026-12-18", { status: "completed", latestFinish: "2026-12-22", floatDays: 3 })],
    orders: [{ id: 10, no: "WO-10", deliveryDate: "2027-01-02", finish: "2026-12-22" }], range: { from: "2026-12-14", to: "2026-12-22" }, summary: { processes: 3, critical: 2, delayed: 1, completed: 1, lines: 2, orders: 1 } },
  tna: { id: 1, tnaNo: "T1", explanation: "Basic", customerAccountId: null, styleCardId: null, styleGroup: null, brand: null, styleDepartmentId: null, inUse: true, version: "t1", assignedOrders: 0, assignmentHistory: 0, updatedAt: "2026-12-19",
    lines: [tl(1, null, []), tl(2, "1", [{ itemNo: 1, type: "SS", lagDays: 2 }], { parallelGroup: "A", durationRule: "quantity", dailyCapacity: 500, mandatory: false }), tl(3, "1", [{ itemNo: 1, type: "FS", lagDays: 0 }])] },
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
  const toast = (kind, re) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === ${JSON.stringify(kind)} && ${re}.test(m))`, { timeout: 5000, label: `toast ${re}` });

  it("1. allocation: defaults to the open quantity; saves, previews, approves after confirming; cancels with a reason", async () => {
    await boot(`${B}/line-tna?wo=10`, fixture());
    await page.waitFor(`!!document.querySelector('[data-allocation-grid]')`, { timeout: 20000, label: "order" });
    assert.equal(await page.evaluate(`${btn("Approve")}.disabled`), true, "no approval without a preview");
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
});
