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
  exportFile: (q, format) => { call("export", [q, format]); return out(null); },
  savePlan: (...a) => { call("savePlan", a); return out({}); },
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
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  // recharts is beyond the harness's tiny bundler (as in dashboard-kpi-cards): a stand-in keeps the data it got.
  recharts: `const React = require("react"); const h = React.createElement; const pass = ({ children }) => h(React.Fragment, null, children);
    exports.ResponsiveContainer = ({ children }) => h("div", { className: "recharts-responsive-container" }, children);
    exports.BarChart = ({ data, children }) => h("svg", { className: "recharts-surface", "data-points": JSON.stringify(data || []) }, children);
    exports.Bar = ({ dataKey, name }) => h("g", { "data-bar": dataKey, "data-name": name });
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
    const data = { rows, columns: COLUMNS, overview: OVERVIEW_DATA, tx: TX, ...db };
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
});
