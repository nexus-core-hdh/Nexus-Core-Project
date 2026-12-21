// Production Tracking → Multi-Order Progress and Production Overview: the REAL pages in the REAL workspace tab
// system (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS, in React.StrictMode. Stubbed:
// next/navigation, company-path, the generated registry (these two screens) and the data API — an in-memory
// backend (window.__db) shaped like GET legacy-erp/production-tracking/*, that records every call it gets.
//   Run: node --test scripts/production-tracking.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORDERS = "/production-tracking/orders";
const OVERVIEW = "/production-tracking";
const DEPTS = "/production-tracking/departments";
const MATERIALS = "/production-tracking/materials";
const DAILY = "/production-tracking/daily";
const DELAYED = "/production-tracking/delayed";

const API_STUB = String.raw`
const db = () => window.__db;
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), ms));
const call = (name, args) => (window.__calls = window.__calls || []).push([name, JSON.parse(JSON.stringify(args))]);
const denied = () => new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error("Forbidden"), { status: 403 })), 5));
exports.productionTrackingApi = {
  access: () => out({ read: !db().denied, updatePlan: false }),
  orders: (q) => {
    call("orders", [q]);
    if (db().denied) return denied();
    const size = Number(q.pageSize) || 25, page = Number(q.page) || 1, all = db().rows;
    return out({ today: "2026-12-09", truncated: false, total: all.length, page, pageSize: size, pages: Math.max(1, Math.ceil(all.length / size)),
      columns: db().columns, rows: all.slice((page - 1) * size, page * size) });
  },
  order: (id) => { call("order", [id]); return out(db().rows.find((r) => r.id === id)); },
  stage: (id, key) => { call("stage", [id, key]); return out({ kind: "process", rows: (db().tx[key] || []) }); },
  overview: (q) => { call("overview", [q]); return db().denied ? denied() : out(db().overview); },
  processes: () => out([]), plan: () => out([]), dispatch: () => out({ rows: [] }),
  departments: (q) => { call("departments", [q]); const d = db().depts; const key = q.department && d.selected[q.department] ? q.department : d.defaultKey; return out({ today: "2026-12-09", truncated: false, departments: d.departments, selected: d.selected[key] }); },
  materials: (q) => { call("materials", [q]); return out(db().materials); },
  daily: (q) => { call("daily", [q]); return out(db().daily); },
  delayed: (q) => { call("delayed", [q]); const d = db().delayed; return out({ ...d, rows: q.issue ? d.rows.filter((r) => r.issues.some((i) => i.kind === q.issue)) : d.rows }); },
  exportFile: (q, format) => { call("export", [q, format]); return out(null); },
  savePlan: (...a) => { call("savePlan", a); return out({}); },
};
// Line-wise TNA figures (Phase C): refused (no line-tna:read) unless the test gives some.
exports.lineTnaApi = {
  orderLines: (ids) => { call("orderLines", [ids]); return db().lineFigures ? out(db().lineFigures) : denied(); },
  report: (name, q) => { call("lineReport", [name, q]); return db().lineRows ? out({ rows: db().lineRows }) : denied(); },
};
const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => out([]) });
exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi");
`;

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
      { path: "${ORDERS}", Component: require("@/app/[company]/(auth)/production-tracking/orders/page").default },
      { path: "${OVERVIEW}", Component: require("@/app/[company]/(auth)/production-tracking/page").default },
      { path: "${DEPTS}", Component: require("@/app/[company]/(auth)/production-tracking/departments/page").default },
      { path: "${MATERIALS}", Component: require("@/app/[company]/(auth)/production-tracking/materials/page").default },
      { path: "${DAILY}", Component: require("@/app/[company]/(auth)/production-tracking/daily/page").default },
      { path: "${DELAYED}", Component: require("@/app/[company]/(auth)/production-tracking/delayed/page").default },
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  // recharts is beyond the harness's tiny bundler (as in dashboard-kpi-cards): a stand-in keeps the data it got.
  recharts: `const React = require("react"); const h = React.createElement; const pass = ({ children }) => h(React.Fragment, null, children);
    exports.ResponsiveContainer = ({ children }) => h("div", { className: "recharts-responsive-container" }, children);
    exports.BarChart = ({ data, children }) => h("svg", { className: "recharts-surface", "data-points": JSON.stringify(data || []) }, children);
    exports.Bar = ({ dataKey, name }) => h("g", { "data-bar": dataKey, "data-name": name });
    exports.LineChart = ({ data, children }) => h("svg", { className: "recharts-surface", "data-points": JSON.stringify(data || []) }, children);
    exports.Line = ({ dataKey, name }) => h("g", { "data-line": dataKey, "data-name": name });
    exports.Cell = () => null; exports.CartesianGrid = () => null; exports.Legend = () => null; exports.Tooltip = () => null; exports.XAxis = () => null; exports.YAxis = () => null; exports.__pass = pass;`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

// ── fixture: what the backend returns (units per stage; Kg and Pcs never in one number) ──
const stage = (key, group, name, unit, planned, completed, status, extra = {}) => ({
  key, group, name, unit, plannedSource: "order", planned, completed, remaining: planned == null ? null : Math.max(0, planned - completed),
  percent: planned ? Math.round((completed / planned) * 1000) / 10 : null, status, plan: null, actualStart: null, actualEnd: null, delayDays: null, ...extra,
});
const COLUMNS = [
  { key: "yarn:KG", name: "Yarn (KG)", group: "yarn", unit: "KG" },
  { key: "process:12", name: "Sewing", group: "process", unit: "Pcs" },
  { key: "dispatch", name: "Dispatch", group: "dispatch", unit: "Pcs" },
];
const order = (i, extra = {}) => ({
  id: 100 + i, workOrderNo: `W/O-${String(i).padStart(4, "0")}`, orderDate: "2026-11-01", deliveryDate: "2026-12-20", customerOrderNo: null,
  customer: { id: 1, code: "C1", name: `Customer ${i}` }, style: { code: `ST-${i}`, name: null }, closed: false, orderQty: 1000, orderQtySource: "manufacturing",
  stages: [
    stage("yarn:KG", "yarn", "Yarn (KG)", "KG", 250.5, 125.25, "in-progress", { plannedSource: "requirement" }),
    stage("process:12", "process", "Sewing", "Pcs", 1000, 400, "delayed", { delayDays: 3, extra: { sent: 450, received: 420, returned: 20 } }),
    stage("dispatch", "dispatch", "Dispatch", "Pcs", 1000, 0, "pending"),
  ],
  status: "delayed", completion: 26.7, warnings: [], ...extra,
});
const rows = Array.from({ length: 30 }, (_, i) => order(i + 1));
const OVERVIEW_DATA = {
  today: "2026-12-09", truncated: false,
  kpis: { totalOrders: 30, activeOrders: 30, orderQty: 30000, completed: 0, inProgress: 0, pending: 0, delayed: 30, cutQty: 0, packedQty: 500, dispatchedQty: 0,
    pendingDispatchQty: 500, averageCompletion: 26.7, nearDeadline: 2,
    yarn: [{ unit: "KG", planned: 7515, completed: 3757.5 }, { unit: "BAG", planned: 12, completed: 4 }], fabric: [] },
  departments: [{ key: "process:12", name: "Sewing", unit: "Pcs", planned: 30000, completed: 12000, percent: 40, orders: 30 }],
  statusDistribution: [{ status: "delayed", orders: 30 }],
  customers: [{ customer: "Customer 1", orders: 1, quantity: 1000, dispatched: 0 }],
  delayedOrders: [{ id: 101, workOrderNo: "W/O-0001", customer: "Customer 1", deliveryDate: "2026-12-20", stages: ["Sewing"], maxDelayDays: 3 }],
  nearDeadlineOrders: [], dispatchPerformance: { due: 0, onTime: 0, late: 0, open: 30 },
};
const TX = { "process:12": [{ id: "t1", date: "2026-12-01", movement: "Sent", factory: "Line 1", color: "Navy", quality: "A", documentNo: "OM-1", quantity: 450 }] };

// ── Phase 2 fixtures (shaped like GET departments / materials / daily / delayed) ──
const dept = (key, name, group, unit, orders, planned, completed, percent, extra = {}) => ({ key, name, group, unit, orders, planned, completed, pending: Math.max(0, planned - completed), percent, delayed: 0, attention: 0, completedOrders: 0, ...extra });
const DEPT_LIST = [
  dept("yarn:KG", "Yarn (KG)", "yarn", "KG", 2, 250.5, 125.25, 50),
  dept("process:1", "Sewing", "process", "Pcs", 3, 1900, 780, 41.05, { delayed: 1, completedOrders: 1 }),
  dept("dispatch", "Dispatch", "dispatch", "Pcs", 0, 0, 0, null),
];
const deptOrder = (id, planned, completed, status, extra = {}) => ({ id, workOrderNo: `W/O-${String(id - 100).padStart(4, "0")}`, customer: "Customer", style: "ST", deliveryDate: "2026-12-20",
  stage: { planned, completed, remaining: planned - completed, percent: Math.round((completed / planned) * 1000) / 10, status, delayDays: null, planStart: null, planEnd: null, extra: null, ...extra } });
const DEPTS_DATA = {
  defaultKey: "yarn:KG", departments: DEPT_LIST,
  selected: {
    "yarn:KG": { ...DEPT_LIST[0], workersKind: null, workers: [], orders: [deptOrder(101, 125.25, 62.5, "in-progress"), deptOrder(102, 125.25, 62.75, "in-progress")] },
    "process:1": { ...DEPT_LIST[1], workersKind: "factory", orders: [deptOrder(101, 1000, 480, "delayed", { delayDays: 3, planEnd: "2026-12-06" }), deptOrder(103, 200, 200, "completed"), deptOrder(104, 700, 100, "in-progress")],
      workers: [{ name: "Line A", orders: 3, sent: 1200, received: 700, returned: 20, completed: 680 }, { name: "Line B", orders: 1, sent: 200, received: 100, returned: 0, completed: 100 }] },
  },
};
const mline = (workOrderNo, material, code, unit, required, ordered, received, availability, stock = null, stockUnit = stock == null ? null : unit) => ({ workOrderId: 101, workOrderNo, customer: "Customer", style: "ST", deliveryDate: "2026-12-20", material, code, name: code + " name", unit, colors: "NAVY", source: "saved",
  required, ordered, received, toReceive: Math.max(0, required - received), notOrdered: Math.max(0, required - ordered), onOrder: Math.max(0, ordered - received), availability, stock, stockUnit });
const MATERIALS_DATA = {
  today: "2026-12-09", truncated: false, warnings: [],
  summary: { orders: 2, lines: 3, available: 1, onOrder: 1, short: 1,
    yarn: [{ unit: "BAG", required: 10, received: 4, ordered: 4, notOrdered: 6 }, { unit: "KG", required: 105, received: 46, ordered: 105, notOrdered: 0 }], fabric: [], trim: [{ unit: "CONE", required: 8, received: 2, ordered: 8, notOrdered: 0 }] },
  items: [{ material: "yarn", code: "YB", name: "YB name", unit: "BAG", orders: 1, required: 10, ordered: 4, received: 4, toReceive: 6, notOrdered: 6, short: 1, stock: 3, stockUnit: "BAG" }],
  lines: [mline("W/O-0001", "yarn", "YB", "BAG", 10, 4, 4, "short", 3), mline("W/O-0001", "yarn", "YA", "KG", 100, 100, 40, "on-order", 12, "BAG"), mline("W/O-0002", "yarn", "YC", "KG", 5, 5, 6, "available")],
};
const pt = (date, completed, due, cumCompleted, cumDue) => ({ date, sent: 0, received: completed, repairSent: 0, completed, due, cumCompleted, cumDue });
const DAILY_DATA = {
  today: "2026-12-09", truncated: false, from: "2026-12-07", to: "2026-12-09", days: ["2026-12-07", "2026-12-08", "2026-12-09"], orders: 5,
  processes: [
    { id: 3, code: "01", name: "Knitting", unit: "Pcs", hasEntries: false, opening: { completed: 0, due: 0 }, totals: { sent: 0, received: 0, repairSent: 0, completed: 0, due: 0 }, closing: { cumCompleted: 0, cumDue: 0, gap: 0 },
      series: [pt("2026-12-07", 0, 0, 0, 0), pt("2026-12-08", 0, 0, 0, 0), pt("2026-12-09", 0, 0, 0, 0)] },
    { id: 1, code: "12", name: "Sewing", unit: "Pcs", hasEntries: true, opening: { completed: 300, due: 0 }, totals: { sent: 400, received: 500, repairSent: 20, completed: 480, due: 1000 }, closing: { cumCompleted: 780, cumDue: 1000, gap: -220 },
      series: [pt("2026-12-07", 400, 0, 700, 0), pt("2026-12-08", -20, 1000, 680, 1000), pt("2026-12-09", 100, 0, 780, 1000)] },
    { id: 2, code: "07", name: "Finishing", unit: "Pcs", hasEntries: true, opening: { completed: 0, due: 0 }, totals: { sent: 200, received: 200, repairSent: 0, completed: 200, due: 0 }, closing: { cumCompleted: 200, cumDue: 0, gap: 200 },
      series: [pt("2026-12-07", 0, 0, 0, 0), pt("2026-12-08", 200, 0, 200, 0), pt("2026-12-09", 0, 0, 200, 0)] },
  ],
  plans: [{ workOrderId: 101, workOrderNo: "W/O-0001", customer: "Customer", processId: 1, process: "Sewing", planStart: "2026-11-24", planEnd: "2026-12-08", planned: 1000, plannedFromOrder: false, completed: 480, remaining: 520, percent: 48, status: "delayed", delayDays: 1 }],
};
const issue = (kind, stage = null, delayDays = null) => ({ kind, stage, stageKey: null, delayDays, planStart: null, planEnd: null, remaining: null, unit: null, percent: null });
const drow = (id, daysToDelivery, issues, extra = {}) => ({ id, workOrderNo: `W/O-${String(id - 100).padStart(4, "0")}`, customer: "Customer", style: "ST", orderDate: "2026-11-01", deliveryDate: "2026-12-20", orderQty: 1000, status: "delayed", completion: 26.7, dispatched: 0, daysToDelivery, currentStage: "Sewing", maxDelayDays: issues.reduce((m, i) => Math.max(m, i.delayDays ?? 0), 0) || null, issues, ...extra });
const DELAYED_DATA = {
  today: "2026-12-09", truncated: false, total: 3,
  counts: { "stage-delayed": 1, "dispatch-overdue": 1, "not-started": 0, "near-deadline": 1, "nothing-started": 1, "no-target": 0 },
  rows: [drow(104, -4, [issue("dispatch-overdue", "Dispatch", 4)]), drow(101, 11, [issue("stage-delayed", "Sewing", 3)]), drow(105, 3, [issue("near-deadline", "Dispatch"), issue("nothing-started")], { status: "pending", completion: 0, currentStage: null })],
};

const browser = findBrowser();
let js; let css; let page;

describe("Production Tracking pages, real pages in real workspace tabs with the app's CSS", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  const boot = async (href, db = {}) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = { rows, columns: COLUMNS, overview: OVERVIEW_DATA, tx: TX, depts: DEPTS_DATA, materials: MATERIALS_DATA, daily: DAILY_DATA, delayed: DELAYED_DATA, ...db };
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 900 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open("${href}")`);
  };
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)}).map((c) => c[1])`);
  const lastOrdersQuery = async () => (await calls("orders")).at(-1)[0];
  const ordersReady = () => page.waitFor(`!!document.querySelector('[data-pt-orders-table] [data-order-row]') && !document.querySelector('[data-pt-page="orders"] .animate-spin')`, { timeout: 20000, label: "orders table" });
  const typeInto = (selector, text) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  it("1. Multi-Order Progress: one row per order; every stage cell shows completed / planned in its own unit", async () => {
    await boot(ORDERS);
    await ordersReady();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-pt-orders-table] th[data-col]')].map((t) => t.textContent)`), ["Yarn (KG)", "Sewing", "Dispatch"]);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-order-row]').length`), 25, "first page = 25 rows (server paging)");
    assert.equal(await page.evaluate(`document.querySelector('[data-pt-count]').textContent`), "30 orders");
    const cells = await page.evaluate(`[...document.querySelector('[data-order-row="101"]').querySelectorAll('[data-stage]')].map((c) => [c.dataset.stage, c.dataset.status, c.innerText.replace(/\\s+/g, " ").trim()])`);
    assert.equal(cells[0][0], "yarn:KG"); assert.match(cells[0][2], /^50% 125\.25 \/ 250\.5 KG$/);
    assert.deepEqual(cells[1].slice(0, 2), ["process:12", "delayed"]); assert.match(cells[1][2], /^40% 400 \/ 1,000 Pcs$/);
    assert.match(cells[2][2], /^0% 0 \/ 1,000 Pcs$/);
    assert.equal(await page.evaluate(`document.querySelector('[data-order-row="101"] [data-status="delayed"]:not([data-stage])').textContent.trim()`), "Delayed");
    const q = await lastOrdersQuery();
    assert.deepEqual([q.page, q.pageSize, q.sort, q.dir], [1, 25, "orderDate", "desc"]);
  });

  it("1c. Production Lines column: shown with the line figures when Line-wise TNA may be read; left out (report unchanged) when refused", async () => {
    await boot(ORDERS);
    await ordersReady();
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "orderLines")`, { timeout: 5000, label: "line figures asked" });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-pt-orders-table] th[data-col="lines"]')`), false, "refused = no column");
    await page.close(); page = null;
    await boot(ORDERS, { lineFigures: { 101: { lines: 2, lineCodes: ["L1", "L2"], allocated: 1000, finished: 400, percent: 40, plannedFinish: "2026-12-20", lastEntry: "2026-12-08", delayed: 1, completed: false, handedOver: 0 } } });
    await ordersReady();
    await page.waitFor(`!!document.querySelector('[data-pt-orders-table] th[data-col="lines"]')`, { timeout: 5000, label: "lines column" });
    assert.match(await page.evaluate(`document.querySelector('[data-order-row="101"] [data-order-lines]').textContent`), /2 lines · 40%.*1 late/);
    assert.ok((await calls("orderLines")).at(-1)[0].includes(101), "the page's order ids");
  });

  it("1b. the grid fits the page's visible height, so its header stays on screen while the table scrolls (also when the app chrome leaves it little room)", async () => {
    for (const room of [null, 450]) {
      if (page) { await page.close(); page = null; }
      await boot(ORDERS);
      await ordersReady();
      // the real app has a top bar and tab strip above the page; squeeze the page's own box to stand in for them
      if (room) await page.evaluate(`(() => { const pg = document.querySelector('[data-pt-page="orders"]'); pg.parentElement.style.height = "${room}px"; pg.parentElement.style.flex = "none"; })()`);
      const probe = `(() => { const sc = document.querySelector('[data-pt-table-scroll]'); const pg = document.querySelector('[data-pt-page="orders"]'); const grid = document.querySelector('[data-pt-grid]'); const th = document.querySelector('[data-pt-orders-table] th[data-col]'); const pr = pg.getBoundingClientRect(), gr = grid.getBoundingClientRect();
        return { thTop: Math.round(th.getBoundingClientRect().top), scTop: Math.round(sc.getBoundingClientRect().top), gridTop: Math.round(gr.top), gridBottom: Math.round(gr.bottom), pgTop: Math.round(pr.top), pgBottom: Math.round(pr.bottom), tableScroll: sc.scrollHeight - sc.clientHeight }; })()`;
      await page.evaluate(`document.querySelector('[data-pt-page="orders"]').scrollTop = 100000`);
      await page.evaluate(`document.querySelector('[data-pt-table-scroll]').scrollTop = 100000`);
      const m = await page.evaluate(probe);
      assert.ok(m.tableScroll > 0, `the table itself scrolls (${JSON.stringify(m)})`);
      assert.equal(m.thTop, m.scTop, `header pinned at the top of the table (${JSON.stringify(m)})`);
      assert.ok(m.gridTop >= m.pgTop && m.gridBottom <= m.pgBottom, `the whole grid is inside the visible page (page height ${room ?? "full"}) (${JSON.stringify(m)})`);
    }
  });

  it("2. paging, sorting and filters are sent to the server; Reset clears them", async () => {
    await boot(ORDERS);
    await ordersReady();
    await page.click(`document.querySelector('[data-pt-next]')`);
    await page.waitFor(`document.querySelectorAll('[data-order-row]').length === 5`, { label: "page 2" });
    assert.equal((await lastOrdersQuery()).page, 2);
    await page.click(`document.querySelector('[data-sort="orderNo"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "orders").at(-1)[1][0].sort === "orderNo"`, { label: "sorted" });
    assert.equal((await lastOrdersQuery()).dir, "desc");
    await typeInto(`document.querySelector('[data-filter="orderNo"]')`, "W/O-0003");
    await page.click(`document.querySelector('[data-pt-generate]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "orders").at(-1)[1][0].orderNo === "W/O-0003"`, { label: "filter sent" });
    assert.equal((await lastOrdersQuery()).page, 1, "a new filter starts at page 1");
    await page.click(`document.querySelector('[data-pt-reset]')`);
    await page.waitFor(`!("orderNo" in (window.__calls || []).filter((c) => c[0] === "orders").at(-1)[1][0])`, { label: "filters reset" });
    assert.equal(await page.evaluate(`document.querySelector('[data-filter="orderNo"]').value`), "");
  });

  it("3. View Details expands the order's lifecycle; a stage opens its ERP transactions", async () => {
    await boot(ORDERS);
    await ordersReady();
    await page.click(`document.querySelector('[data-view-details="101"]')`);
    await page.waitFor(`!!document.querySelector('[data-order-detail="101"] [data-order-lifecycle="101"]')`, { label: "lifecycle open" });
    assert.equal(await page.evaluate(`document.querySelector('[data-view-details="101"]').getAttribute('aria-expanded')`), "true");
    await page.click(`document.querySelector('[data-order-lifecycle="101"] [data-stage-row="process:12"]')`);
    await page.waitFor(`!!document.querySelector('[data-stage-detail="process:12"] [data-stage-tx]')`, { label: "transactions" });
    const stageCalls = await calls("stage"); // StrictMode mounts effects twice in dev: same request, never another stage
    assert.ok(stageCalls.length >= 1 && stageCalls.every((c) => c[0] === 101 && c[1] === "process:12"), JSON.stringify(stageCalls));
    const tx = await page.evaluate(`document.querySelector('[data-stage-detail="process:12"] [data-stage-tx] tbody tr').innerText`);
    assert.match(tx, /OM-1/); assert.match(tx, /450/);
    assert.match(await page.evaluate(`document.querySelector('[data-stage-detail="process:12"]').innerText`), /Sent 450 · Received 420 · Returned \(repair\) 20/);
    await page.click(`document.querySelector('[data-view-details="101"]')`);
    await page.waitFor(`!document.querySelector('[data-order-detail="101"]')`, { label: "collapsed" });
  });

  it("4. Columns: hiding a stage column removes it and its cells and saves the choice (localStorage)", async () => {
    await boot(ORDERS);
    await ordersReady();
    await page.click(`document.querySelector('[data-pt-columns]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=menuitemcheckbox]')].length === 3`, { label: "column menu" });
    await page.click(`[...document.querySelectorAll('[role=menuitemcheckbox]')].find((o) => o.textContent.trim() === "Yarn (KG)")`);
    await page.waitFor(`!document.querySelector('th[data-col="yarn:KG"]')`, { label: "column hidden" });
    assert.ok(!(await page.evaluate(`!!document.querySelector('[data-order-row="101"] [data-stage="yarn:KG"]')`)), "the cells go too");
    assert.deepEqual(await page.evaluate(`JSON.parse(localStorage.getItem('pt-multi-order-hidden-columns'))`), ["yarn:KG"]);
  });

  it("5. Export Excel / PDF send the applied filters to the server export", async () => {
    await boot(ORDERS);
    await ordersReady();
    await typeInto(`document.querySelector('[data-filter="style"]')`, "ST-2");
    await page.click(`document.querySelector('[data-pt-generate]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "orders").at(-1)[1][0].style === "ST-2"`, { label: "applied" });
    for (const [attr, format] of [["xlsx", "xlsx"], ["pdf", "pdf"]]) {
      await page.click(`document.querySelector('[data-pt-export="${attr}"]')`);
      await page.waitFor(`(window.__calls || []).some((c) => c[0] === "export" && c[1][1] === ${JSON.stringify(format)})`, { label: `${format} export` });
    }
    const ex = await calls("export");
    assert.deepEqual(ex.map((e) => [e[0].style, e[1]]), [["ST-2", "xlsx"], ["ST-2", "pdf"]]);
  });

  it("6. Production Overview: KPI tiles come from the API; yarn units are listed separately, never summed", async () => {
    await boot(OVERVIEW);
    await page.waitFor(`!!document.querySelector('[data-pt-kpis]')`, { timeout: 20000, label: "kpis" });
    const kpi = (label) => page.evaluate(`document.querySelector('[data-kpi=${JSON.stringify(label)}]').innerText.replace(/\\s+/g, " ")`);
    assert.match(await kpi("Total Orders"), /30/);
    assert.match(await kpi("Delayed"), /30/);
    assert.match(await kpi("Total Order Quantity"), /30,000 Pcs/);
    assert.match(await kpi("Average Order Completion"), /26\.7%/);
    const mat = await kpi("materials");
    assert.match(mat, /3,757\.5 \/ 7,515 KG/); assert.match(mat, /4 \/ 12 BAG/); assert.match(mat, /No fabric requirement/);
    assert.ok(!mat.includes("7,527"), "KG and BAG never added together");
    for (const c of ["status-distribution", "department-progress", "delayed-orders", "dispatch-performance"]) {
      assert.ok(await page.evaluate(`!!document.querySelector('[data-chart="${c}"]')`), c);
    }
  });

  it("7. without the production-tracking:read permission the page says so instead of showing data", async () => {
    await boot(ORDERS, { denied: true });
    await page.waitFor(`!!document.querySelector('[data-pt-no-access]')`, { timeout: 20000, label: "no access" });
    assert.ok(!(await page.evaluate(`!!document.querySelector('[data-order-row]')`)));
  });

  const lastCall = async (name) => (await calls(name)).at(-1)?.[0];
  const text = (sel) => page.evaluate(`(document.querySelector(${JSON.stringify(sel)})?.innerText ?? "").replace(/\\s+/g, " ").trim()`);

  it("8. Department-wise: a card per stage in its own unit; choosing one asks the server for its orders and factories; export sends it", async () => {
    await boot(DEPTS);
    await page.waitFor(`!!document.querySelector('[data-department="yarn:KG"]')`, { timeout: 20000, label: "departments" });
    assert.match(await text('[data-department="yarn:KG"]'), /Yarn \(KG\).*50%.*125\.25 \/ 250\.5 KG/);
    assert.match(await text('[data-department="process:1"]'), /Sewing.*41%.*780 \/ 1,900 Pcs.*1 done.*1 delayed/);
    assert.equal(await page.evaluate(`document.querySelector('[data-department="dispatch"]').disabled`), true, "no orders: nothing to open");
    assert.equal(await page.evaluate(`document.querySelector('[data-department="yarn:KG"]').getAttribute('aria-pressed')`), "true", "first department with orders shown");
    assert.ok(!(await page.evaluate(`!!document.querySelector('[data-pt-workers]')`)), "yarn has no factories panel");
    await page.click(`document.querySelector('[data-department="process:1"]')`);
    await page.waitFor(`!!document.querySelector('[data-pt-department-detail="process:1"] [data-worker="Line A"]')`, { label: "sewing detail" });
    assert.equal((await lastCall("departments")).department, "process:1");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-department-order]')].map((r) => r.dataset.departmentOrder)`), ["101", "103", "104"]);
    assert.match(await text('[data-department-order="101"]'), /W\/O-0001.*1,000.*480.*520.*48%.*Delayed.*3 d late/);
    assert.match(await text('[data-worker="Line A"]'), /Line A 3 1,200 700 20 680/);
    await page.click(`document.querySelector('[data-pt-export="xlsx"]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "export")`, { label: "export" });
    const [q, format] = (await calls("export"))[0];
    assert.deepEqual([q.report, q.department, format], ["departments", "process:1", "xlsx"]);
  });

  it("9. Materials: availability tiles filter the lines; units listed separately; Yarn only asks the server; By Material view", async () => {
    await boot(MATERIALS);
    await page.waitFor(`!!document.querySelector('[data-pt-material-lines]')`, { timeout: 20000, label: "materials" });
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-material-line]').length`), 3);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-material-line] [data-availability]')].map((b) => b.dataset.availability)`), ["short", "on-order", "available"]);
    // Available Stock column: the line's unit, the item's Base Unit named when it isn't converted, — for none.
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-pt-material-lines] thead th')].map((h) => h.textContent).slice(10, 13)`), ["To Receive", "Available Stock", "Not Ordered"]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-material-line] [data-stock]')].map((c) => c.textContent)`), ["3", "12BAG", "—"]);
    assert.match(await text('[data-kpi="yarn-totals"]'), /4 \/ 10 BAG ?· 6 not ordered.*46 \/ 105 KG/);
    assert.match(await text('[data-kpi="fabric-totals"]'), /No requirement/);
    assert.match(await text('[data-kpi="trim-totals"]'), /Trim — received \/ required\s*2 \/ 8 CONE/);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-material]')].map((b) => b.textContent.trim())`), ["All", "Yarn", "Fabric", "Trim"]);
    await page.click(`document.querySelector('[data-kpi="short"]')`);
    await page.waitFor(`document.querySelectorAll('[data-material-line]').length === 1`, { label: "short only" });
    assert.match(await text('[data-material-line]'), /W\/O-0001.*YB — YB name.*BAG 10 4 4 6 3 6 Short/);
    await page.click(`document.querySelector('[data-material="yarn"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "materials").at(-1)[1][0].material === "yarn"`, { label: "yarn requested" });
    await page.click(`document.querySelector('[data-material="trim"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "materials").at(-1)[1][0].material === "trim"`, { label: "trim requested" });
    await page.click(`document.querySelector('[data-material="yarn"]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "materials").at(-1)[1][0].material === "yarn"`, { label: "yarn again" });
    await page.click(`document.querySelector('[data-view="items"]')`);
    await page.waitFor(`!!document.querySelector('[data-material-item="YB"]')`, { label: "by material" });
    assert.match(await text('[data-material-item="YB"]'), /Yarn YB — YB name BAG 1 10 4 4 6 3 6 1/);
  });

  it("10. Daily Plan vs Actual: range sent to the server; chart of the chosen process; cumulative due vs completed; plans listed", async () => {
    await boot(DAILY);
    await page.waitFor(`!!document.querySelector('[data-pt-daily-totals]')`, { timeout: 20000, label: "daily" });
    const q = await lastCall("daily");
    assert.match(q.from, /^\d{4}-\d{2}-\d{2}$/); assert.match(q.to, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(await page.evaluate(`document.querySelector('[data-pt-daily-process]').dataset.ptDailyProcess`), "1", "first process with activity");
    const pts = await page.evaluate(`JSON.parse(document.querySelector('[data-chart="daily-completed"] svg').dataset.points).map((p) => p.completed)`);
    assert.deepEqual(pts, [400, -20, 100]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-chart="cumulative"] [data-line]')].map((l) => l.dataset.name)`), ["Due (plan)", "Completed"]);
    assert.match(await text('[data-daily-gap]'), /220 behind plan/);
    assert.match(await text('[data-daily-row="1"]'), /Sewing 300 400 500 20 480 1,000 780 1,000 -220/);
    assert.match(await text('[data-daily-row="3"]'), /^Knitting ?\(no entries\)/, "a process without entries is still listed, flagged");
    assert.match(await text('[data-daily-day="2026-12-08"]'), /-20 ?\(1,000 due\) 200/);
    assert.match(await text('[data-pt-daily-plans]'), /W\/O-0001 Customer Sewing 24 Nov 2026 08 Dec 2026 1,000 480 520 48% Delayed ?1 d late/);
    await page.click(`document.querySelector('[data-daily-row="2"]')`);
    await page.waitFor(`document.querySelector('[data-pt-daily-process]').dataset.ptDailyProcess === "2"`, { label: "finishing chart" });
    assert.match(await text('[data-daily-gap]'), /no plan due/);
    await typeInto(`document.querySelector('[data-daily="from"]')`, "2026-12-01");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "daily").at(-1)[1][0].from === "2026-12-01"`, { label: "from sent" });
    await page.click(`document.querySelector('[data-pt-export="pdf"]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "export")`, { label: "export" });
    const [eq, format] = (await calls("export"))[0];
    assert.deepEqual([eq.report, eq.from, format], ["daily", "2026-12-01", "pdf"]);
  });

  it("11. Delayed & Pending: issue tiles count and filter on the server; late days shown; Details opens the order's lifecycle", async () => {
    await boot(DELAYED);
    await page.waitFor(`!!document.querySelector('[data-pt-delayed-table]')`, { timeout: 20000, label: "delayed" });
    assert.match(await text('[data-issue="dispatch-overdue"]'), /^1 Dispatch target passed/);
    assert.match(await text('[data-issue="not-started"]'), /^0 /);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-delayed-row]')].map((r) => r.dataset.delayedRow)`), ["104", "101", "105"]);
    assert.equal(await text('[data-delayed-row="104"] [data-days-left]'), "4 d over");
    assert.match(await text('[data-delayed-row="101"] [data-issue-chip="stage-delayed"]'), /Sewing · 3 d/);
    assert.match(await text('[data-delayed-row="105"]'), /Not started/);
    await page.click(`document.querySelector('[data-issue="stage-delayed"]')`);
    await page.waitFor(`document.querySelectorAll('[data-delayed-row]').length === 1`, { label: "filtered" });
    assert.equal((await lastCall("delayed")).issue, "stage-delayed");
    assert.match(await text('[data-pt-count]'), /1 of 3 orders/);
    await page.click(`document.querySelector('[data-view-details="101"]')`);
    await page.waitFor(`!!document.querySelector('[data-order-detail="101"] [data-order-lifecycle="101"]')`, { timeout: 10000, label: "lifecycle" });
    assert.ok((await calls("order")).some((c) => c[0] === 101));
  });

  it("12. the Phase 2 pages render with no data without errors (empty states, never invented figures)", async () => {
    await boot(DEPTS, {
      depts: { defaultKey: "x", departments: [], selected: {} },
      materials: { ...MATERIALS_DATA, summary: { orders: 0, lines: 0, available: 0, onOrder: 0, short: 0, yarn: [], fabric: [] }, items: [], lines: [] },
      daily: { ...DAILY_DATA, processes: [], plans: [], orders: 0 },
      delayed: { today: "2026-12-09", truncated: false, total: 0, counts: {}, rows: [] },
    });
    await page.waitFor(`!!document.querySelector('[data-pt-page="departments"] [data-pt-empty]')`, { timeout: 20000, label: "departments empty" });
    for (const href of [MATERIALS, DAILY, DELAYED]) {
      await page.evaluate(`window.__ws.open("${href}")`);
      const pg = href.split("/").pop();
      await page.waitFor(`!!document.querySelector('[data-pt-page="${pg}"] [data-pt-empty]')`, { timeout: 20000, label: `${pg} empty` });
    }
    assert.deepEqual(page.consoleErrors.filter((e) => !/Warning:/.test(e)), []);
  });
});
