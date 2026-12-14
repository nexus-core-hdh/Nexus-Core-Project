// PLM → Sample Management → Sample Production Tracking: the REAL page in the REAL workspace tab system
// (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS, in React.StrictMode. Stubbed: next/navigation,
// company-path, the generated registry (this screen), and the Sample Production API — an in-memory backend
// (window.__db) that records every call. What the SERVER enforces (quantity rules, QC gate, locks, company
// isolation, permissions) is covered by the backend suite (nexuscore-backend: npm run test:sample-production);
// this suite covers the screen: KPIs, filters and paging sent to the server, the flow detail (process flow, per
// process quantities in their own units), which actions each permission offers, what each dialog sends, the
// request key kept across a retry, refusals shown without losing what was typed, and the no-access state.
// Also (2026-12-14): the TNA Sheet and Gantt Chart tabs ADDED next to the unchanged Dashboard, and Re-plan following
// processes (preview → confirm with the previewed version; a 409 shows the fresh preview).
//   Run: node --test scripts/sample-production.browser.test.mjs
//   Screenshots: SP_SHEET_SHOT=…png SP_GANTT_SHOT=…png SP_REPLAN_SHOT=…png
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const HREF = "/plm/sample-tracking";

const SP_STUB = String.raw`
const db = () => window.__db;
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(clone(v)), ms));
const call = (name, args) => (window.__calls = window.__calls || []).push([name, clone(args)]);
const write = (name, args) => {
  call(name, args);
  const f = db().failNext;
  if (f) { db().failNext = null; return new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error(f.message), { status: f.status || 400 })), 5)); }
  return out(db().detail);
};
exports.requestKey = () => "rk-" + (window.__rk = (window.__rk || 0) + 1);
exports.sampleProductionApi = {
  access: () => out({ read: true, plan: true, entry: true, correct: true, handover: true, inspect: true, complete: true, ready: true, ...(db().access || {}) }),
  register: (f) => {
    call("register", [f]);
    if (db().registerError) return new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error(db().registerError.message), { status: db().registerError.status })), 5));
    const size = f.pageSize === "all" ? 5000 : f.pageSize || 25, page = f.page || 1, all = db().rows;
    return out({ kpis: db().kpis, rows: all.slice((page - 1) * size, page * size), total: all.length, page, pageSize: size, today: "2026-12-10",
      allTotal: 30, typeCounts: [{ id: "st-1", code: "PRO", name: "Proto", count: 30 }, { id: "st-2", code: "FIT", name: "Fit", count: 4 }],
      charts: { customers: [{ name: "Acme", count: 30 }], trend: [{ weekStart: "2026-11-30", started: 30, completed: 3 }, { weekStart: "2026-12-07", started: 0, completed: 0 }] } });
  },
  detail: (id) => { call("detail", [id]); return out(db().detail); },
  setPlan: (...a) => write("setPlan", a),
  addEntry: (...a) => write("addEntry", a),
  reverseEntry: (...a) => write("reverseEntry", a),
  issueHandover: (...a) => write("issueHandover", a),
  receiveHandover: (...a) => write("receiveHandover", a),
  cancelHandover: (...a) => write("cancelHandover", a),
  addInspection: (...a) => write("addInspection", a),
  complete: (...a) => write("complete", a),
  reopen: (...a) => write("reopen", a),
  exportFile: (...a) => { call("exportFile", a); return out(null); },
  tna: (f) => { call("tna", [f]); return out(db().tna); },
  exportTnaSheet: (f) => { call("exportTnaSheet", [f]); return out(null); },
  replanPreview: (id) => { call("replanPreview", [id]); return out(db().replan); },
  replan: (id, version) => {
    call("replan", [id, version]);
    const f = db().failReplan;
    if (f) { db().failReplan = null; db().replan = { ...db().replan, version: "v2" }; return new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error(f.message), { status: f.status })), 5)); }
    return out({ ...db().replan, applied: db().replan.changes.length });
  },
  printFile: (...a) => { call("printFile", a); return out(null); },
};`;

const API_STUB = String.raw`
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), ms));
exports.legacyErpApi = { lookupTable: (key, term) => out(key === "unit" ? window.__db.units.filter((u) => !term || u.code.toLowerCase().includes(String(term).toLowerCase())) : []) };
const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => out([]) });
exports.plmApi = deep("plmApi"); exports.api = deep("api");`;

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
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${HREF}", Component: require("@/app/[company]/(auth)/plm/sample-tracking/page").default }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/sample-production/api": SP_STUB,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

// ── fixture: what the backend returns ──
const row = (i, over = {}) => ({
  flowId: `f${i}`, cardId: `c${i}`, sampleNumber: `SMP-${String(i).padStart(4, "0")}`, title: `Sample ${i}`, version: 1, colorway: "Red", customer: "Acme",
  department: "Development", style: "STY-1", sampleType: "Proto", sampleTypeIds: ["st-1"], revisions: 0, sampleQuantity: 10, startDate: "2026-12-01", deliveryDate: "2026-12-12",
  currentProcess: "Knitting", currentDepartment: "Knit", progress: 35, status: "in-production", delayed: false, maxDelayDays: 0, awaitingReceipt: false,
  counts: { total: 3, completed: 1, inProgress: 1, blocked: 0, pending: 1 }, ...over,
});
const ROWS = Array.from({ length: 30 }, (_, i) => row(i + 1, i === 0 ? { status: "blocked", delayed: true, maxDelayDays: 4 } : {}));
const KPIS = { total: 30, notStarted: 5, inProduction: 20, completed: 3, blocked: 1, delayed: 4, awaitingReceipt: 2 };
const proc = (id, itemNo, prev, over = {}) => ({
  id, itemNo, previousItemNo: prev, name: `Process ${itemNo}`, processCode: `P${itemNo}`, department: "Dept", unitId: 1, unitCode: "Pcs", plannedQty: 10, inspectionRequired: false,
  plannedStart: "2026-12-01", plannedEnd: "2026-12-03", actualStart: null, actualEnd: null, status: "planned", closeReason: null, completedBy: null, followers: [],
  isFirst: prev == null, input: 0, good: 0, rejected: 0, rework: 0, received: 0, receiptRejected: 0, awaitingReceipt: 0, available: prev == null ? null : 0,
  handedOver: 0, handoverable: 0, pending: 10, progress: 0, latestInspection: null, gateOpen: true, state: "planned", delayed: false, delayDays: 0, ...over,
});
const DETAIL = {
  today: "2026-12-10",
  flow: { id: "f1", sampleCardId: "c1", version: 1, status: "active", startDate: "2026-12-01", deliveryDate: "2026-12-12", sampleQuantity: 10, colorway: { id: "CW-1", name: "Red" }, sampleTypes: [{ id: "st-1", name: "Proto" }] },
  card: { id: "c1", sampleNumber: "SMP-0001", title: "Sample 1", customerName: "Acme", dueDate: null, department: { name: "Development" }, styleCard: { styleNumber: "STY-1" }, designer: null, representative: null },
  overview: { status: "in-production", progress: 0.4, counts: { total: 3, completed: 0, inProgress: 2, blocked: 0, pending: 1 }, delayed: true, maxDelayDays: 7, awaitingReceipt: true, currentTaskId: "t1" },
  processes: [
    proc("t1", 1, null, { status: "started", state: "in-progress", input: 12, good: 9, rejected: 1, rework: 2, handedOver: 6, handoverable: 3, pending: 1, progress: 0.9, followers: ["t2"], delayed: true, delayDays: 7 }),
    proc("t2", 2, 1, { unitId: 2, unitCode: "Kg", plannedQty: 5, inspectionRequired: true, status: "started", state: "in-progress", received: 3, receiptRejected: 0.2, awaitingReceipt: 2, available: 1, input: 2, good: 2, pending: 3, progress: 0.4, followers: ["t3"], handoverable: 2, gateOpen: false }),
    proc("t3", 3, 2),
  ],
  entries: [
    { id: "e1", taskId: "t1", process: "Process 1", entryDate: "2026-12-08", shift: "A", inputQty: 10, goodQty: 7, rejectedQty: 1, reworkQty: 2, unitCode: "Pcs", team: "T1", machine: "K-1", createdByName: "Ali", remarks: null, reversalOf: null, reason: null, reversed: false },
    { id: "e2", taskId: "t1", process: "Process 1", entryDate: "2026-12-09", shift: null, inputQty: 2, goodQty: 2, rejectedQty: 0, reworkQty: 0, unitCode: "Pcs", team: null, machine: null, createdByName: "Ali", remarks: null, reversalOf: null, reason: null, reversed: false },
  ],
  handovers: [
    { id: "h1", fromTaskId: "t1", toTaskId: "t2", from: "Process 1", to: "Process 2", qty: 4, status: "received", fromUnitCode: "Pcs", toUnitCode: "Kg", receivedQty: 3.2, acceptedQty: 3, rejectedQty: 0.2, issuedOn: "2026-12-08", issuedByName: "Ali", receivedOn: "2026-12-09", receivedByName: "Sara" },
    { id: "h2", fromTaskId: "t1", toTaskId: "t2", from: "Process 1", to: "Process 2", qty: 2, status: "issued", fromUnitCode: "Pcs", toUnitCode: null, receivedQty: null, acceptedQty: null, rejectedQty: null, issuedOn: "2026-12-10", issuedByName: "Ali" },
  ],
  inspections: [],
  audit: [{ id: "a1", taskId: "t1", process: "Process 1", action: "entry", details: { inputQty: 10 }, actor: "Ali", at: "2026-12-08T10:00:00.000Z" }],
};
// GET /tna: two samples; SMP-0001 has a late running Process 1 (its followers wait), SMP-0002 is done.
const tp = (id, itemNo, prev, over = {}) => ({
  id, itemNo, previousItemNo: prev, processId: `p${itemNo}`, processCode: `P${itemNo}`, name: `Process ${itemNo}`, department: "Dept", unitCode: "Pcs", plannedQty: 10,
  good: 0, pending: 10, plannedStart: "2026-12-01", plannedEnd: "2026-12-03", actualStart: null, actualEnd: null, plannedDuration: 2, actualDuration: null,
  state: "planned", delayed: false, delayDays: 0, completion: 0, latestInspection: null, inspectionRequired: false, closeReason: null, ...over,
});
const TNA = {
  today: "2026-12-10", workingDays: [1, 2, 3, 4, 5, 6], truncated: false,
  samples: [
    { ...row(1), processes: [
      tp("t1", 1, null, { actualStart: "2026-12-02", state: "in-progress", delayed: true, delayDays: 7, completion: 40, good: 4 }),
      tp("t2", 2, 1, { plannedStart: "2026-12-04", plannedEnd: "2026-12-07", delayed: true, delayDays: 3 }),
      tp("t3", 3, 2, { plannedStart: "2026-12-08", plannedEnd: "2026-12-09", delayed: true, delayDays: 1 }),
      tp("t4", 4, 3, { plannedStart: "2026-12-10", plannedEnd: "2026-12-11" }),
    ] },
    { ...row(2, { status: "completed", progress: 100, deliveryDate: "2026-12-08" }), processes: [
      tp("u1", 1, null, { actualStart: "2026-12-01", actualEnd: "2026-12-03", actualDuration: 2, state: "completed", completion: 100, good: 10 }),
      tp("u2", 2, 1, { plannedStart: "2026-12-04", plannedEnd: "2026-12-05", actualStart: "2026-12-04", actualEnd: "2026-12-07", actualDuration: 3, state: "completed", completion: 100, good: 10, delayDays: 2 }),
    ] },
  ],
};
const REPLAN = {
  flowId: "f1", today: "2026-12-10", version: "v1", sampleNumber: "SMP-0001", active: true, deliveryDate: { from: "2026-12-12", to: "2026-12-17" },
  changes: [
    { key: "t2", taskId: "t2", itemNo: 2, after: 1, processName: "Process 2", afterName: "Process 1", from: { start: "2026-12-04", end: "2026-12-07" }, to: { start: "2026-12-11", end: "2026-12-14" }, shiftDays: 7 },
    { key: "t3", taskId: "t3", itemNo: 3, after: 2, processName: "Process 3", afterName: "Process 2", from: { start: "2026-12-08", end: "2026-12-09" }, to: { start: "2026-12-15", end: "2026-12-16" }, shiftDays: 7 },
  ],
};
const UNITS = [{ id: 1, code: "Pcs", name: "Pieces" }, { id: 2, code: "Kg", name: "Kilogram" }, { id: 3, code: "Mtr", name: "Metre" }];

describe("Sample Production Tracking (browser)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  const boot = async (db = {}, href = HREF) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = { rows: ROWS, kpis: KPIS, detail: DETAIL, units: UNITS, tna: TNA, replan: REPLAN, ...db };
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(href)})`);
  };
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)}).map((c) => c[1])`);
  const registerReady = () => page.waitFor(`!!document.querySelector('[data-sp-register] [data-flow-row]')`, { timeout: 20000, label: "register" });
  const lastRegister = async () => (await calls("register")).at(-1)[0];
  const setInput = (selector, text) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(String(text))}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const field = (name) => `document.querySelector('[data-action-dialog] [name="${name}"]')`;
  const tabClick = (label) => page.click(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.startsWith(${JSON.stringify(label)}))`);
  const showOverview = async () => {
    await registerReady();
    await page.click(`document.querySelector('[data-flow-row="f1"]')`);
    await page.waitFor(`!!document.querySelector('[data-flow-panel="f1"] [data-process-flow] [data-node]')`, { timeout: 20000, label: "flow overview" });
  };
  const showProcesses = async () => {
    await tabClick("Production Flow");
    await page.waitFor(`!!document.querySelector('[data-flow-panel="f1"] [data-process-row="1"]')`, { timeout: 20000, label: "flow detail" });
  };
  const openFlow = async () => { await showOverview(); await showProcesses(); };
  const action = async (itemNo, label) => {
    await page.click(`document.querySelector('[data-process-row="${itemNo}"] [data-action="${label}"]')`);
    await page.waitFor(`!!document.querySelector('[data-action-dialog]')`, { label: `${label} dialog` });
  };
  // A real mouse click: only once the dialog's open animation has finished (mid-zoom the button isn't where it ends up).
  const submit = async () => {
    await page.waitFor(`(() => { const d = document.querySelector('[data-action-dialog]'); return !!d && d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); })()`, { label: "dialog settled" });
    await page.click(`document.querySelector('[data-action-dialog] [data-submit]')`);
  };

  it("1. KPI tiles and the register; a KPI tile, the status / date filters, search and paging are sent to the server", async () => {
    await boot();
    await registerReady();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sp-kpis] [data-kpi]')].map((k) => [k.dataset.kpi, k.innerText.replace(/\\s+/g, " ").trim()])`),
      [["total", "Total Samples 30"], ["inProduction", "In Production 20"], ["awaitingReceipt", "2 awaiting receipt"], ["completed", "Completed 3"], ["blocked", "Blocked (QC failed) 1"], ["notStarted", "Not Started 5"], ["delayed", "Delayed 4"]]);
    // The Sample Type tabs (from the PLM Templates) with their counts; a tab is sent as the type filter.
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-type-tab]')].map((t) => t.textContent.trim())`), ["All Samples (30)", "Proto (30)", "Fit (4)"]);
    await page.click(`document.querySelector('[data-type-tab="st-2"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].sampleTypeId === "st-2"`, { label: "type tab sent" });
    await page.click(`document.querySelector('[data-type-tab="all"]')`);
    await page.waitFor(`!(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].sampleTypeId`, { label: "all types" });
    // The three charts.
    assert.match(await page.evaluate(`document.querySelector('[data-status-donut]').innerText.replace(/\\s+/g, " ")`), /30 Total Completed 10% In Production 69% Blocked 3% Not Started 17%/);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-trend-chart] circle').length`), 4, "2 weeks × started / completed");
    assert.equal(await page.evaluate(`document.querySelector('[data-customer-bars]').innerText.replace(/\\s+/g, " ").trim()`), "Acme 30");
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-flow-row]').length`), 10, "10 per page");
    assert.equal(await page.evaluate(`document.querySelector('[data-sp-count]').textContent`), "Showing 1 to 10 of 30 entries");
    const first = await page.evaluate(`[...document.querySelector('[data-flow-row="f1"]').querySelectorAll('td')].map((td) => td.innerText.replace(/\\s+/g, " ").trim())`);
    assert.deepEqual(first.slice(1), ["1", "SMP-0001 Red", "Proto", "STY-1", "Acme", "10 Pcs", "12.12.2026", "Blocked 4 d late", "35% 1/3 · Knitting", "0", "View"]);
    // The first sample opens on its own.
    await page.waitFor(`!!document.querySelector('[data-flow-panel="f1"]')`, { label: "first sample shown" });
    await page.click(`document.querySelector('[data-kpi="delayed"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].status === "delayed"`, { label: "status from KPI" });
    await setInput(`document.querySelector('[aria-label="Search samples"]')`, "SMP-0003");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].search === "SMP-0003"`, { label: "search sent" });
    const q = await lastRegister();
    assert.deepEqual([q.status, q.page], ["delayed", 1]);
    await setInput(`document.querySelector('[aria-label="Start from"]')`, "2026-12-01");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].from === "2026-12-01"`, { label: "from sent" });
    await page.click(`[...document.querySelectorAll('[data-sp-filters] button')].find((b) => b.textContent.includes("Reset"))`);
    await page.waitFor(`(() => { const q = (window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0]; return !q.status && !q.search && !q.from; })()`, { label: "reset" });
    await page.click(`document.querySelector('[aria-label="Next page"]')`);
    await page.waitFor(`document.querySelector('[data-sp-count]').textContent === "Showing 11 to 20 of 30 entries"`, { label: "page 2" });
    assert.equal((await lastRegister()).page, 2);
    await page.click(`document.querySelector('[aria-label="Page 3"]')`);
    await page.waitFor(`document.querySelector('[data-sp-count]').textContent === "Showing 21 to 30 of 30 entries"`, { label: "page 3" });
  });

  it("2. a flow's detail: process flow nodes, each process's quantities in its own unit, pending handovers, history", async () => {
    await boot();
    await showOverview();
    // Overview: the vertical Production Flow, the donut, Sample Information and the Next Action (a handover waits).
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-process-flow] [data-node]')].map((n) => [n.dataset.node, n.dataset.state])`), [["1", "in-progress"], ["2", "in-progress"], ["3", "planned"]]);
    assert.equal(await page.evaluate(`document.querySelector('[data-progress-donut]').innerText.replace(/\\s+/g, " ").trim()`), "40% Overall Progress Completed 0 In Progress 2 Pending 1");
    assert.match(await page.evaluate(`document.querySelector('[data-sample-info]').innerText.replace(/\\s+/g, " ")`), /Customer Acme Product Style STY-1 Sample Type Proto/);
    assert.match(await page.evaluate(`document.querySelector('[data-next-action]').innerText`), /Receive 2 Pcs from Process 1 into Process 2/);
    assert.match(await page.evaluate(`document.querySelector('[data-flow-progress]').innerText`), /^40% · 0\/3 done/);
    assert.ok(await page.evaluate(`!!document.querySelector('[data-flow-delayed]')`));
    assert.deepEqual(await page.evaluate(`["revision", "submit"].map((q) => document.querySelector('[data-quick="' + q + '"]').disabled)`), [true, true], "revisions and approval come with Phase 2");
    // Production Flow tab: each process's quantities in its own unit, and the pending handovers.
    await showProcesses();
    const r1 = await page.evaluate(`[...document.querySelectorAll('[data-process-row="1"] td')].slice(0, 12).map((td) => td.innerText.trim())`);
    assert.deepEqual(r1, ["1", "Process 1\nDept", "Pcs", "10", "—", "—", "12", "9", "1", "2", "6", "1"]);
    const r2 = await page.evaluate(`[...document.querySelectorAll('[data-process-row="2"] td')].slice(0, 13).map((td) => td.innerText.trim())`);
    assert.deepEqual(r2.slice(2, 13), ["Kg", "5", "3\n2 in transit", "1", "2", "2", "0", "0", "0", "3", "Required"]);
    assert.match(await page.evaluate(`document.querySelector('[data-pending-handovers] [data-handover="h2"]').innerText`), /Process 1 → Process 2: 2 Pcs · issued 10\.12\.2026 by Ali/);
    // History tab (also opened by Quick Actions → View History).
    await page.click(`document.querySelector('[data-quick="history"]')`);
    await page.waitFor(`!!document.querySelector('[role="tab"][data-state="active"]') && [...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent.startsWith("Daily entries"))`, { label: "history tab" });
    await tabClick("Daily entries");
    await page.waitFor(`document.querySelectorAll('[data-entry]').length === 2`, { label: "entries tab" });
    assert.ok((await calls("detail")).every((c) => c[0] === "f1"));
  });

  it("3. Daily Entry: Input must equal Good + Rejected + Rework before Save; what is sent; a refusal keeps the dialog and the same request key on retry", async () => {
    await boot();
    await openFlow();
    await action(2, "Entry");
    assert.match(await page.evaluate(`document.querySelector('[data-action-dialog]').innerText`), /Available: 1 Kg/);
    await setInput(field("inputQty"), "1");
    await setInput(field("goodQty"), "0.5");
    await setInput(field("rejectedQty"), "0.2");
    assert.equal(await page.evaluate(`document.querySelector('[data-action-dialog] [data-submit]').disabled`), true, "sum doesn't match: Save is off");
    await setInput(field("reworkQty"), "0.3");
    await page.waitFor(`!document.querySelector('[data-action-dialog] [data-submit]').disabled`, { label: "save enabled" });
    await setInput(field("team"), "Team B");
    await page.evaluate(`window.__db.failNext = { message: "Only 1 Kg is available to this process (received and not yet used). Receive a handover first." }`);
    await submit();
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === "error")`, { label: "error toast" });
    assert.match((await page.evaluate(`window.__toasts`)).find((t) => t[0] === "error")[1], /Only 1 Kg is available/);
    assert.ok(await page.evaluate(`!!document.querySelector('[data-action-dialog]')`), "the dialog stays open with what was typed");
    assert.equal(await page.evaluate(`${field("team")}.value`), "Team B");
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "dialog closed" });
    const sent = await calls("addEntry");
    assert.equal(sent.length, 2);
    const [flowId, body] = sent[1];
    assert.equal(flowId, "f1");
    assert.deepEqual({ taskId: body.taskId, entryDate: body.entryDate, inputQty: body.inputQty, goodQty: body.goodQty, rejectedQty: body.rejectedQty, reworkQty: body.reworkQty, team: body.team },
      { taskId: "t2", entryDate: "2026-12-10", inputQty: "1", goodQty: "0.5", rejectedQty: "0.2", reworkQty: "0.3", team: "Team B" });
    assert.equal(body.requestKey, sent[0][1].requestKey, "a retry sends the same request key (the server records once)");
    assert.ok((await calls("register")).length >= 2, "the register refreshes after a write");
  });

  it("4. Handover goes only to a following process; Receive in the receiver's own unit; Cancel and Reverse need a reason", async () => {
    await boot();
    await openFlow();
    await action(1, "Handover");
    const [, hb] = await (async () => { await submit(); await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "handover saved" }); return (await calls("issueHandover"))[0]; })();
    assert.deepEqual({ fromTaskId: hb.fromTaskId, toTaskId: hb.toTaskId, qty: hb.qty, issuedOn: hb.issuedOn }, { fromTaskId: "t1", toTaskId: "t2", qty: 3, issuedOn: "2026-12-10" }, "the only follower and the good output left are prefilled");
    assert.ok(!(await page.evaluate(`!!document.querySelector('[data-process-row="3"] [data-action="Handover"]')`)), "the last process has nothing to hand over to");

    await page.click(`document.querySelector('[data-handover="h2"] [data-action="Receive"]')`);
    await page.waitFor(`!!document.querySelector('[data-action-dialog="receive"]')`, { label: "receive dialog" });
    assert.equal(await page.evaluate(`${field("receivedQty")}.value`), "", "different units: nothing prefilled — the receiver counts in Kg");
    await setInput(field("receivedQty"), "1.5");
    await setInput(field("rejectedQty"), "0.1");
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "received" });
    const [rf, rh, rb] = (await calls("receiveHandover"))[0];
    assert.deepEqual([rf, rh, rb.receivedQty, rb.rejectedQty, rb.receivedOn], ["f1", "h2", "1.5", "0.1", "2026-12-10"]);

    await page.click(`document.querySelector('[data-handover="h2"] [data-action="Cancel"]')`);
    await page.waitFor(`!!document.querySelector('[data-action-dialog="cancel"]')`, { label: "cancel dialog" });
    await page.evaluate(`(() => { const el = document.querySelector('[data-action-dialog] textarea[name="reason"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, 'Wrong batch'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "cancelled" });
    assert.deepEqual((await calls("cancelHandover"))[0], ["f1", "h2", "Wrong batch"]);

    await tabClick("History");
    await page.waitFor(`[...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent.startsWith("Daily entries"))`, { label: "history tab" });
    await tabClick("Daily entries");
    await page.click(`document.querySelector('[data-entry="e2"] [data-action="Reverse"]')`);
    await page.waitFor(`!!document.querySelector('[data-action-dialog="reverse"]')`, { label: "reverse dialog" });
    await page.evaluate(`(() => { const el = document.querySelector('[data-action-dialog] textarea[name="reason"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, 'Counted twice'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "reversed" });
    assert.deepEqual((await calls("reverseEntry"))[0], ["f1", "e2", "Counted twice"]);
  });

  it("5. Complete short asks for a reason; Inspection sends its result, defect and checklist; Plan sends the chosen unit", async () => {
    await boot();
    await openFlow();
    await action(1, "Complete");
    assert.match(await page.evaluate(`document.querySelector('[data-action-dialog]').innerText`), /Good 9 of planned 10 Pcs\. This closes the process short/);
    await page.evaluate(`(() => { const el = document.querySelector('[data-action-dialog] textarea[name="reason"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, 'Archive piece'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "completed" });
    assert.deepEqual((await calls("complete"))[0], ["f1", "t1", { reason: "Archive piece", completedOn: "2026-12-10" }]);

    await action(2, "QC");
    await page.click(`document.querySelector('[data-action-dialog] [aria-label="Result"]')`);
    await page.waitFor(`!!document.querySelector('[role="option"]')`, { label: "result options" });
    await page.click(`[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Fail")`);
    await page.waitFor(`!!document.querySelector('[data-action-dialog] [name="defectCategory"]') && !document.querySelector('[role="listbox"]')`, { label: "defect fields" });
    await new Promise((r) => setTimeout(r, 300)); // the Select's close animation
    await setInput(field("defectCategory"), "Shrinkage");
    await page.click(`[...document.querySelectorAll('[data-action-dialog] button')].find((b) => b.textContent === "Add checklist item")`);
    await page.waitFor(`!!document.querySelector('[aria-label="Checklist item 1"]')`, { label: "checklist row" });
    await setInput(`document.querySelector('[aria-label="Checklist item 1"]')`, "Size");
    await page.click(`document.querySelector('[aria-label="Checklist item 1 OK"]')`);
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "inspected" });
    const [, ib] = (await calls("addInspection"))[0];
    assert.deepEqual([ib.taskId, ib.result, ib.defectCategory, ib.inspectedOn, ib.checklist], ["t2", "fail", "Shrinkage", "2026-12-10", [{ item: "Size", ok: false }]]);
    assert.ok(ib.requestKey);

    await action(3, "Plan");
    await page.click(`document.querySelector('[data-action-dialog] input[placeholder], [data-action-dialog] input:not([name])')`);
    await setInput(`document.querySelector('[data-action-dialog] input:not([name])')`, "Mtr");
    await page.waitFor(`[...document.querySelectorAll('[data-action-dialog] li, [data-action-dialog] [role="option"]')].some((o) => o.textContent.includes("Metre") || o.textContent.includes("Mtr"))`, { label: "unit options" });
    await page.click(`[...document.querySelectorAll('[data-action-dialog] li, [data-action-dialog] [role="option"]')].find((o) => o.textContent.includes("Metre") || o.textContent.includes("Mtr"))`);
    await setInput(field("plannedQty"), "25");
    await submit();
    await page.waitFor(`!document.querySelector('[data-action-dialog]')`, { label: "planned" });
    const [pf, pt, pb] = (await calls("setPlan"))[0];
    assert.deepEqual([pf, pt, pb.unitId, pb.plannedQty, pb.inspectionRequired], ["f1", "t3", 3, "25", false]);
  });

  it("6. the actions follow the user's rights; without read access the page says so and asks nothing", async () => {
    await boot({ access: { entry: false, handover: false, complete: false, plan: false, correct: false } });
    await openFlow();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-process-row="1"] [data-action]')].map((b) => b.dataset.action)`), ["QC"]);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-pending-handovers] [data-action], [data-entry] [data-action]').length`), 0);
    await page.close(); page = null;

    await boot({ access: { read: false } });
    await page.waitFor(`!!document.querySelector('[data-sp-no-access]')`, { label: "no access" });
    assert.equal((await calls("register")).length, 0);
  });

  it("7. a database without the Sample Production tables: the server's message is shown, with Retry", async () => {
    await boot({ registerError: { status: 503, message: "Sample Production Tracking isn't available yet: this database doesn't have its tables (migration 20261210000000_sample_production is not applied). Ask an administrator to apply it." } });
    await page.waitFor(`!!document.querySelector('[data-sp-error]')`, { label: "error" });
    assert.match(await page.evaluate(`document.querySelector('[data-sp-error]').innerText`), /migration 20261210000000_sample_production is not applied/);
  });

  it("9. Export Excel / PDF / Print send the current filters (or the ticked samples) to the server", async () => {
    await boot();
    await registerReady();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-export]')].map((b) => b.textContent.trim())`), ["Export Excel", "Export PDF", "Print"]);
    await page.click(`document.querySelector('[data-kpi="delayed"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "register").at(-1)[1][0].status === "delayed"`, { label: "status" });
    await page.click(`document.querySelector('[data-export="xlsx"]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "exportFile")`, { label: "excel" });
    assert.deepEqual((await calls("exportFile"))[0], [{ status: "delayed" }, "xlsx"], "the filters, without paging");
    await page.click(`document.querySelector('[aria-label="Tick SMP-0001"]')`);
    await page.waitFor(`document.querySelector('[data-export="pdf"]').textContent.includes("(1)")`, { label: "ticked" });
    await page.click(`document.querySelector('[data-export="pdf"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "exportFile").length === 2`, { label: "pdf" });
    assert.deepEqual((await calls("exportFile"))[1], [{ status: "delayed", flowIds: "f1" }, "pdf"]);
    await page.click(`document.querySelector('[data-export="print"]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "printFile")`, { label: "print" });
    assert.deepEqual((await calls("printFile"))[0], [{ status: "delayed", flowIds: "f1" }]);
    await page.waitFor(`!!document.querySelector('[data-flow-panel="f1"] [data-quick="entry"]')`, { label: "panel" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-quick]')].map((b) => b.dataset.quick)`), ["entry", "history", "inspect", "revision", "submit"], "no per-sample Print / Export in Quick Actions");
  });

  it("8. opened with ?flow= (Track Production in the Sampling Flow sidebar) shows that flow straight away", async () => {
    await boot({}, `${HREF}?flow=f1`);
    await page.waitFor(`!!document.querySelector('[data-flow-panel="f1"] [data-process-flow] [data-node="1"]')`, { timeout: 20000, label: "flow from URL" });
    assert.equal((await calls("detail"))[0][0], "f1");
  });

  const view = async (label) => {
    await page.click(`document.querySelector('[data-sample-tracking-tabs] [data-sp-view="${label}"]')`);
    await page.waitFor(`document.querySelector('[data-sp-view="${label}"]').getAttribute("aria-selected") === "true"`, { label: `${label} view` });
  };
  const dialogSettled = () => page.waitFor(`(() => { const d = document.querySelector('[data-testid="replan-dialog"]'); return !!d && d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); })()`, { label: "re-plan dialog" });

  it("10. the TNA Sheet and Gantt Chart tabs are added next to the Dashboard, which stays as it was", async () => {
    await boot();
    await registerReady();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sample-tracking-tabs] [data-sp-view]')].map((b) => [b.dataset.spView, b.textContent.trim(), b.getAttribute("aria-selected")])`),
      [["dashboard", "Dashboard", "true"], ["sheet", "TNA Sheet", "false"], ["gantt", "Gantt Chart", "false"]]);
    assert.ok(await page.evaluate(`!!document.querySelector('[data-sp-kpis]') && !!document.querySelector('[data-export="xlsx"]')`), "the Dashboard is unchanged");
    assert.equal((await calls("tna")).length, 0, "a tab loads only when opened");
    await view("sheet");
    await page.waitFor(`document.querySelectorAll('[data-sheet-sample]').length === 2`, { label: "sheet rows" });
    assert.ok(await page.evaluate(`document.querySelector('[data-sample-tracking]').closest('[hidden]') !== null`), "the Dashboard is hidden, not removed");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sheet-process]')].map((t) => t.textContent)`), ["P1 — Process 1", "P2 — Process 2", "P3 — Process 3", "P4 — Process 4"]);
    const cells = await page.evaluate(`[...document.querySelectorAll('[data-sheet-cell]')].map((c) => [c.dataset.sheetCell, c.textContent])`);
    assert.deepEqual(cells, [
      ["SMP-0001|Process 1", "Delayed 40% (+7 d)"], ["SMP-0001|Process 2", "Delayed 0% (+3 d)"], ["SMP-0001|Process 3", "Delayed 0% (+1 d)"], ["SMP-0001|Process 4", "Not Started"],
      ["SMP-0002|Process 1", "Completed"], ["SMP-0002|Process 2", "Completed (+2 d)"],
    ]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sheet-overall]')].map((c) => c.textContent)`), ["⚠ Overdue", "✓ Completed"]);
    const r1 = await page.evaluate(`[...document.querySelector('[data-sheet-sample="SMP-0001"]').querySelectorAll('td')].slice(0, 13).map((td) => td.textContent.trim())`);
    assert.deepEqual(r1, ["1", "SMP-0001", "Red", "Acme", "STY-1", "Proto", "10", "01-Dec-26", "12-Dec-26", "01-Dec-26", "03-Dec-26", "02-Dec-26", ""]);
    assert.ok(await page.evaluate(`!document.querySelector('[data-sheet-replan="SMP-0002"]')`), "a completed sample has nothing to re-plan");
    // Delayed processes stand out: the sample row is flagged, the Target End is marked, the status cell is solid red.
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sheet-sample]')].map((r) => [r.dataset.sheetSample, r.dataset.rowWatch ?? null])`), [["SMP-0001", "delayed"], ["SMP-0002", null]], "a finished sample is not flagged");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sheet-sample="SMP-0001"] [data-target-end]')].map((c) => c.dataset.targetEnd)`), ["delayed", "delayed", "delayed", "due"]);
    assert.match(await page.evaluate(`document.querySelectorAll('[data-sheet-sample="SMP-0001"] [data-target-end]')[3].textContent`), /11-Dec-26\s*1d/, "due tomorrow is marked");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-sample-gantt] [data-gantt-line]')].length`), 0, "the Gantt tab isn't mounted yet");
    assert.ok(await page.evaluate(`document.querySelector('[data-sheet-cell="SMP-0001|Process 1"]').className.includes("bg-red-600")`));
    assert.ok(!(await page.evaluate(`document.querySelector('[data-sheet-cell="SMP-0002|Process 2"]').className.includes("bg-red-600")`)), "finished late: red text, not the solid alert");
    // The Overdue tile filters to delayed samples (and back).
    await page.click(`document.querySelector('[data-kpi-filter="delayed"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "tna").at(-1)[1][0].status === "delayed"`, { label: "overdue tile" });
    await page.click(`document.querySelector('[data-kpi-filter="delayed"]')`);
    await page.waitFor(`!(window.__calls || []).filter((c) => c[0] === "tna").at(-1)[1][0].status`, { label: "tile off" });
    // Filters go to the server; Export sends the same filters.
    await page.evaluate(`(() => { const el = document.querySelector('[data-sample-tna-sheet] select[aria-label="Status"]'); el.value = "delayed"; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "tna").at(-1)[1][0].status === "delayed"`, { label: "status sent" });
    await setInput(`document.querySelector('[data-sample-tna-sheet] [aria-label="Search samples"]')`, "SMP-0001");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "tna").at(-1)[1][0].search === "SMP-0001"`, { label: "search sent" });
    await page.click(`document.querySelector('[data-sample-tna-export]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "exportTnaSheet")`, { label: "export" });
    assert.deepEqual((await calls("exportTnaSheet"))[0], [{ status: "delayed", search: "SMP-0001" }]);
    if (process.env.SP_SHEET_SHOT) await page.screenshot(process.env.SP_SHEET_SHOT);
    // A sample number opens it on the Dashboard.
    await page.click(`document.querySelector('[data-sheet-sample="SMP-0002"] td:nth-child(2) button')`);
    await page.waitFor(`document.querySelector('[data-sp-view="dashboard"]').getAttribute("aria-selected") === "true" && !!document.querySelector('[data-flow-panel="f2"]')`, { label: "opened on the dashboard" });
  });

  it("11. Gantt Chart: a row per sample and per process with planned / actual / overdue bars and the Delivery diamond", async () => {
    await boot();
    await registerReady();
    await view("gantt");
    await page.waitFor(`document.querySelectorAll('[data-gantt-sample]').length === 2`, { label: "gantt samples" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-gantt-sample="SMP-0001"] [data-gantt-line]')].map((l) => [l.dataset.ganttLine, [...l.querySelectorAll('[data-bar]')].map((b) => b.dataset.bar)])`),
      [["Process 1", ["planned", "overdue", "actual"]], ["Process 2", ["planned", "overdue"]], ["Process 3", ["planned", "overdue"]], ["Process 4", ["planned"]]], "a waiting follower has no actual bar");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-gantt-sample="SMP-0002"] [data-gantt-line]')].map((l) => [...l.querySelectorAll('[data-bar]')].map((b) => b.dataset.bar))`),
      [["planned", "actual"], ["planned", "overdue", "actual"]], "finished late: hatched up to the actual end");
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-sample-gantt] [data-delivery]').length`), 2);
    // Bars sit on their dates: planned 01–03 Dec is 3 days wide at 32 px a day.
    const w = await page.evaluate(`document.querySelector('[data-gantt-sample="SMP-0001"] [data-gantt-line="Process 1"] [data-bar="planned"]').getBoundingClientRect().width`);
    assert.equal(Math.round(w), 96);
    await page.evaluate(`(() => { const el = document.querySelector('[data-gantt-sample="SMP-0001"] [data-gantt-line="Process 1"] [data-bar="planned"]').parentElement; el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 700, clientY: 300 })); })()`);
    await page.waitFor(`!!document.querySelector('[data-gantt-hover]')`, { label: "hover" });
    assert.match(await page.evaluate(`document.querySelector('[data-gantt-hover]').innerText.replace(/\\s+/g, " ")`), /1\. P1 Process 1 .*Status Delayed 40% \(\+7 d\).*Planned 01 Dec 2026 → 03 Dec 2026.*Delay 7 days/);
    if (process.env.SP_GANTT_SHOT) await page.screenshot(process.env.SP_GANTT_SHOT);
  });

  it("12. Re-plan: the preview lists what moves and the new Delivery; Confirm sends the previewed version; a changed plan (409) shows the fresh preview", async () => {
    await boot({ failReplan: { status: 409, message: "The dates changed since the preview. Review the re-plan again." } });
    await registerReady();
    await view("gantt");
    await page.waitFor(`!!document.querySelector('[data-gantt-replan="SMP-0001"]')`, { label: "gantt re-plan" });
    assert.ok(await page.evaluate(`!document.querySelector('[data-gantt-replan="SMP-0002"]')`));
    await page.click(`document.querySelector('[data-gantt-replan="SMP-0001"]')`);
    await page.waitFor(`document.querySelectorAll('[data-replan-row]').length === 2`, { label: "preview rows" });
    await dialogSettled();
    const previews = (await calls("replanPreview")).length;
    assert.ok(previews >= 1 && (await calls("replanPreview")).every((c) => c[0] === "f1"));
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-replan-row]')].map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim()))`), [
      ["2", "Process 2", "Process 1", "04 Dec 2026 – 07 Dec 2026", "", "11 Dec 2026 – 14 Dec 2026", "+7 d"],
      ["3", "Process 3", "Process 2", "08 Dec 2026 – 09 Dec 2026", "", "15 Dec 2026 – 16 Dec 2026", "+7 d"],
    ]);
    assert.match(await page.evaluate(`document.querySelector('[data-testid="replan-delivery"]').textContent`), /12 Dec 2026 → 17 Dec 2026/);
    assert.equal((await calls("replan")).length, 0, "nothing is saved by the preview");
    if (process.env.SP_REPLAN_SHOT) await page.screenshot(process.env.SP_REPLAN_SHOT);
    await page.click(`document.querySelector('[data-testid="replan-confirm"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "replanPreview").length === ${previews + 1}`, { label: "fresh preview after 409" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid="replan-dialog"]').innerText`), /The dates changed since this preview/);
    await page.click(`document.querySelector('[data-testid="replan-confirm"]')`);
    await page.waitFor(`!document.querySelector('[data-testid="replan-dialog"]')`, { label: "applied" });
    assert.deepEqual(await calls("replan"), [["f1", "v1"], ["f1", "v2"]], "each Confirm sends the version it showed");
    assert.ok((await page.evaluate(`window.__toasts`)).some((t) => t[0] === "success" && /2 processes re-planned/.test(t[1])));
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "tna").length >= 2`, { label: "gantt reloaded" });
  });

  it("13. Re-plan from the sample's detail; without the plan right the preview shows but Confirm is off", async () => {
    await boot({ access: { plan: false } });
    await showOverview();
    await page.click(`document.querySelector('[data-flow-panel="f1"] [data-replan-open]')`);
    await page.waitFor(`document.querySelectorAll('[data-replan-row]').length === 2`, { label: "preview" });
    assert.equal(await page.evaluate(`document.querySelector('[data-testid="replan-confirm"]').disabled`), true);
    assert.match(await page.evaluate(`document.querySelector('[data-testid="replan-dialog"]').innerText`), /no planning permission/);
  });
});
