// Production TNA → Task Center: the REAL screen in the REAL workspace tab system with the app's CSS, in React.StrictMode,
// behind the page guard (ScreenGate). The REAL lib/nexuscore-api.ts runs; only window.fetch is replaced by an in-memory
// backend shaped like legacy-erp/task-center + production-tna (window.__srv), recording every request in window.__req.
//   Run: node --test scripts/task-center.browser.test.mjs      Screenshots: TC_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TC = "/production-tracking/task-center";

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
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${TC}", Component: require("@/app/[company]/(auth)/production-tracking/task-center/page").default }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/store/screen-index-store": `
    const st = () => ({ rawGroups: [], rawLoaded: true, loadRaw: async () => {} });
    exports.useScreenIndexStore = (sel) => sel(st());`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/api": `const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.uploadApi = deep("uploadApi"); exports.api = deep("api"); exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const SERVER = String.raw`
const err = (status, message) => ({ __error: message, status });
window.__srv = (method, full, body) => {
  const s = window.__state, [p] = full.split("?"); let x;
  if (p === "/access/me") return { ready: true, admin: true, legacy: false, screens: {}, governed: [] };
  if (p === "/legacy-erp/task-center/access") return s.access;
  if ((x = p.match(/^\/legacy-erp\/task-center\/(my|department|company)$/))) {
    const scope = x[1];
    if (scope !== "my" && !s.access[scope]) return err(403, "Insufficient permissions");
    const tasks = s.tasks.filter((t) => t.scopes.includes(scope));
    const count = (list) => ({ total: list.length, inProgress: list.filter((t) => t.status === "in-progress").length, notStarted: 0, completed: list.filter((t) => t.status === "completed").length,
      overdue: list.filter((t) => t.status === "overdue").length, onHold: list.filter((t) => t.status === "on-hold").length, completedToday: list.filter((t) => t.status === "completed" && t.actualEnd === s.today).length });
    const counts = { my: count(s.tasks.filter((t) => t.scopes.includes("my"))) };
    if (s.access.department) counts.department = count(s.tasks.filter((t) => t.scopes.includes("department")));
    return { scope, today: s.today, truncated: false, employee: s.access.employee, counts, tasks };
  }
  if ((x = p.match(/^\/legacy-erp\/production-tna\/assignment-lines\/(\d+)\/hold$/)) && method === "PUT") {
    const t = s.tasks.find((y) => y.kind === "order" && y.id === Number(x[1]));
    if (body.onHold && !body.reason) return err(400, "Enter the reason for putting this process on hold");
    Object.assign(t, { onHold: !!body.onHold, holdReason: body.onHold ? body.reason : null, status: body.onHold ? "on-hold" : "in-progress" });
    return { message: body.onHold ? "On hold" : "Released" };
  }
  return err(404, "Unexpected " + method + " " + full);
};
window.fetch = (url, init = {}) => new Promise((resolve) => setTimeout(() => {
  const full = String(url).replace(/^.*\/api\/v1/, ""), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
  (window.__req = window.__req || []).push({ method, path: full, body });
  const out = window.__srv(method, full, body), bad = out && out.__error;
  resolve(new Response(JSON.stringify(bad ? { success: false, message: out.__error } : { success: true, data: out === undefined ? null : out }), { status: bad ? out.status : 200, headers: { "Content-Type": "application/json" } }));
}, 5));`;

const TODAY = "2026-12-24";
const EMP = { id: "e1", name: "A. Sial", employeeNumber: "E-1", departmentId: "d-cut", departmentName: "Cutting" };
const ACCESS = { read: true, department: true, company: false, holdAndMilestone: true, openTna: true, openLineDaily: true, employee: EMP };
let n = 0;
const task = (o) => {
  n += 1;
  return {
    key: `${o.kind ?? "order"}:${n}`, kind: "order", id: n, workOrderId: 100 + (n % 4), workOrderNo: `SO-1045${n % 4}`, customer: "Buyer", style: { code: `ST-88${n}`, name: "Polo Shirt" },
    deliveryDate: "2027-01-10", tnaId: 7, tnaNo: "TNA-7", itemNo: n, processId: n, processCode: null, processName: `Process ${n}`, activity: null, line: null,
    department: { id: "d-cut", name: "Cutting" }, assignees: [{ kind: "supervisor", id: "e1", name: "A. Sial", employeeIds: ["e1"] }],
    plannedStart: "2026-12-22", plannedEnd: "2026-12-26", actualStart: null, actualEnd: null, plannedQty: 100, completedQty: 0, unit: "Pcs", progress: 0,
    status: "not-started", delayDays: 0, onHold: false, holdReason: null, milestone: null, hasProduction: false, mine: true, scopes: ["my", "department"], ...o,
  };
};
const fixture = (extra = {}) => {
  n = 0;
  return {
    today: TODAY, access: ACCESS,
    tasks: [
      task({ processName: "Cutting", activity: "Lay & Cut", status: "in-progress", progress: 60 }),
      task({ processName: "Sewing", kind: "line", line: { id: 3, code: "L03", name: "Line 03", quantity: 500 }, status: "in-progress", progress: 35, department: { id: "d-sew", name: "Stitching" } }),
      task({ processName: "Printing", status: "completed", progress: 100, actualEnd: TODAY }),
      task({ processName: "Dispatch", status: "overdue", delayDays: 2, plannedStart: "2026-12-20", plannedEnd: "2026-12-21" }),
      ...Array.from({ length: 8 }, (_, i) => task({ processName: `Packing ${i + 1}`, plannedStart: "2027-01-05", plannedEnd: "2027-01-08" })),
      task({ processName: "Quality Control", status: "on-hold", onHold: true, holdReason: "Waiting for trims", mine: false, scopes: ["department"] }),
    ],
    ...extra,
  };
};

describe("Task Center (browser, StrictMode)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (!page) return;
    const errors = page.consoleErrors;
    await page.close(); page = null;
    assert.deepEqual(errors, [], "no page errors");
  });
  const boot = async (state) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>sessionStorage.clear();window.__state = ${JSON.stringify(state)};${SERVER}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(TC)})`);
  };
  const shot = async (name) => { if (process.env.TC_SHOT_DIR) await page.screenshot(path.join(process.env.TC_SHOT_DIR, name)); };
  const reqs = (method, re) => page.evaluate(`(window.__req || []).filter((r) => r.method === ${JSON.stringify(method)} && new RegExp(${JSON.stringify(re)}).test(r.path))`);
  const label = (l) => `document.querySelector('[aria-label=${JSON.stringify(l)}]')`;
  const text = (sel) => page.evaluate(`(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ').trim()`);
  const rows = () => page.evaluate(`[...document.querySelectorAll('[data-task]')].map((r) => r.dataset.task)`);
  const btn = (t) => `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === ${JSON.stringify(t)}).pop()`;
  const set = (l, value) => page.evaluate(`(() => { const el = ${label(l)}; const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName] || HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  const toast = (kind, re) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === ${JSON.stringify(kind)} && ${re}.test(m))`, { timeout: 5000, label: `toast ${re}` });
  const ready = () => page.waitFor(`document.querySelectorAll('[data-task]').length > 0`, { timeout: 20000, label: "task rows" });

  it("1. My Tasks: KPI cards, rows with order / process / department / assignee / planned / progress / status; Company locked without its right", async () => {
    await boot(fixture());
    await ready();
    assert.equal(await text("[data-tasks-title]"), "Tasks (12) – My Tasks");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-kpi]')].map((k) => k.innerText.replace(/\\s+/g, ' ').trim())`), [
      "My Tasks 12 2 In Progress", "Department Tasks 13 2 In Progress", "Company Tasks — No access", "Completed (Today) 1 1 completed in My Tasks", "Overdue 1 in My Tasks",
    ]);
    assert.equal(await page.evaluate(`document.querySelector('[data-scope="company"]').disabled`), true);
    const first = await text('[data-task="order:1"]');
    assert.match(first, /SO-10451 ST-881 \| Polo Shirt Cutting Lay & Cut Cutting A\. Sial You 22 Dec – 26 Dec 100 Pcs 0 Pcs 60% In Progress/);
    assert.match(await text('[data-task="line:2"]'), /Sewing Line-wise process Stitching Line 03 · A\. Sial/);
    assert.match(await text('[data-task="order:4"]'), /2 days late .*Overdue/);
    assert.equal(await text("[data-showing]"), "Showing 1 – 10 of 12 tasks");
    assert.equal((await rows()).length, 10);
    // Clicking a row highlights it; clicking another moves the highlight.
    await page.click(`document.querySelector('[data-task="order:1"] td:nth-child(3)')`);
    await page.waitFor(`document.querySelector('[data-task="order:1"]').dataset.selected === 'true'`, { label: "row 1 selected" });
    await page.click(`document.querySelector('[data-task="line:2"] td:nth-child(3)')`);
    await page.waitFor(`document.querySelector('[data-task="line:2"]').dataset.selected === 'true' && !document.querySelector('[data-task="order:1"]').dataset.selected`, { label: "highlight moved" });
    await shot("task-center-my.png");
    // Page 2.
    await page.click(`[...document.querySelectorAll('[data-pager] button')].find((b) => b.textContent.trim() === '2')`);
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 2`, { label: "page 2" });
    assert.equal(await text("[data-showing]"), "Showing 11 – 12 of 12 tasks");
  });

  it("2. filters: status with counts, department, process, Order / Style search, period; Reset", async () => {
    await boot(fixture());
    await ready();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-status-filter]')].map((l) => l.innerText.trim())`),
      ["Not Started (8)", "In Progress (2)", "On Hold (0)", "Completed (1)", "Overdue (1)"]);
    await page.click(`document.querySelector('[data-status-filter="overdue"] input')`);
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 1`, { label: "overdue only" });
    assert.deepEqual(await rows(), ["order:4"]);
    await page.click(btn("Reset"));
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 10`, { label: "reset" });
    await set("Department filter", "d-sew");
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 1`, { label: "department" });
    assert.deepEqual(await rows(), ["line:2"]);
    await set("Department filter", "");
    await set("Search Order or Style", "ST-883");
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 1`, { label: "search" });
    assert.deepEqual(await rows(), ["order:3"]);
    await set("Search Order or Style", "");
    // This Week (Mon 21 – Sun 27 Dec 2026): the January packing tasks drop out.
    await set("Period", "week");
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 4`, { label: "this week" });
    assert.equal(await text("[data-tasks-title]"), "Tasks (4) – My Tasks");
    await set("Process filter", "1");
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 1`, { label: "process" });
  });

  it("3. Department Tasks: its own route; tasks of the department that are not mine show without the You chip", async () => {
    await boot(fixture());
    await ready();
    await page.click(`document.querySelector('[data-scope="department"]')`);
    await page.waitFor(`document.querySelector('[data-tasks-title]')?.innerText === 'Tasks (13) – Department Tasks'`, { label: "department" });
    assert.equal(await text("[data-tasks-title]"), "Tasks (13) – Department Tasks");
    assert.equal((await reqs("GET", "/task-center/department$")).length >= 1, true);
    assert.equal((await reqs("GET", "/task-center/company$")).length, 0, "the locked scope is never asked for");
    await page.click(`document.querySelector('[data-status-filter="on-hold"] input')`);
    await page.waitFor(`document.querySelectorAll('[data-task]').length === 1`, { label: "on hold" });
    const r = await text('[data-task="order:13"]');
    assert.match(r, /On hold: Waiting for trims/);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-task="order:13"] [data-mine]')`), false);
  });

  it("4. row actions: grouped menu; Production Entry locked without its right; Put on hold needs a reason; Release; TNA links", async () => {
    await boot(fixture());
    await ready();
    await page.click(label("Actions for SO-10451 Cutting"));
    await page.waitFor(`[...document.querySelectorAll('[role="menuitem"]')].length > 0`, { label: "menu open" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((m) => [m.textContent.trim(), m.getAttribute('href')])`), [
      ["Production EntryNo access", null], ["Requirements", null], ["Subcontract", null], ["Purchase", null], ["Record milestone", null], ["Put on hold", null],
      ["Production TNA (this order)", "/production-tracking/tna?id=7"], ["Line-wise TNA (this order)", "/production-tracking/line-tna?wo=101"],
    ]);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-task-menu] [role="group"] > :first-child')].map((g) => g.textContent.trim())`),
      ["Enter production", "Materials & subcontract", "Update task", "Open"]);
    assert.match(await text("[data-task-menu]"), /SO-10451 · Cutting In Progress Plan 100 · Actual 0 Pcs/);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')][0].getAttribute('aria-disabled')`), "true");
    await page.click(`[...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === 'Put on hold')`);
    await page.waitFor(`!!document.querySelector('[data-hold-dialog]')`, { label: "hold dialog" });
    assert.equal(await page.evaluate(`${btn("Put on hold")}.disabled`), true, "a reason is required");
    await set("Reason", "Fabric not received");
    await page.click(btn("Put on hold"));
    await toast("success", "/Cutting put on hold/");
    const [put] = await reqs("PUT", "/production-tna/assignment-lines/1/hold$");
    assert.deepEqual(put.body, { onHold: true, reason: "Fabric not received" });
    await page.waitFor(`/On Hold/.test(document.querySelector('[data-task="order:1"]')?.innerText ?? '')`, { label: "reloaded on hold" });
    await page.waitFor(`!document.querySelector('[data-hold-dialog]') && document.body.style.pointerEvents !== 'none'`, { label: "dialog closed" });
    await page.click(label("Actions for SO-10451 Cutting"));
    await page.waitFor(`[...document.querySelectorAll('[role="menuitem"]')].some((m) => m.textContent.trim() === 'Release')`, { label: "release item" });
    await page.click(`[...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === 'Release')`);
    await toast("success", "/Cutting released/");
    // A line task: no hold / milestone (those are Order TNA's), Line Daily Production instead.
    await page.waitFor(`!document.querySelector('[role="menu"]')`, { label: "menu closed" });
    await page.click(label("Actions for SO-10452 Sewing"));
    await page.waitFor(`[...document.querySelectorAll('[role="menuitem"]')].length > 0`, { label: "line menu" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent.trim())`),
      ["Production EntryNo access", "Line Daily Production", "Requirements", "Subcontract", "Purchase", "Production TNA (this order)", "Line-wise TNA (this order)"]);
  });

  it("7. Production Entry opens Order Manufacturing Entry on the order + process; Line Daily on the line, order and day; double-click opens the main entry", async () => {
    await boot(fixture({ access: { ...ACCESS, productionEntry: true } }));
    await ready();
    await page.click(label("Actions for SO-10451 Cutting"));
    await page.waitFor(`!!document.querySelector('[data-action="production-entry"]')`, { label: "menu open" });
    assert.equal(await page.evaluate(`document.querySelector('[data-action="production-entry"]').getAttribute('href')`), "/legacy-erp/order-manufacturing-entry?id=101&processId=1");
    await page.press("Escape");
    await page.waitFor(`!document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== 'none'`, { label: "menu closed" });
    await page.click(label("Actions for SO-10452 Sewing"));
    await page.waitFor(`!!document.querySelector('[data-action="line-daily"]')`, { label: "line menu" });
    const daily = new URL(await page.evaluate(`document.querySelector('[data-action="line-daily"]').getAttribute('href')`), "http://x");
    assert.equal(daily.pathname, "/production-tracking/line-daily");
    assert.deepEqual(Object.fromEntries(daily.searchParams), { date: "2026-12-24", wo: "102", lp: "2", woNo: "SO-10452", lineId: "3", line: "L03 — Line 03" });
    assert.equal(await page.evaluate(`document.querySelector('[data-action="production-entry"]').getAttribute('href')`), "/legacy-erp/order-manufacturing-entry?id=102&processId=2");
    await page.press("Escape");
    await page.waitFor(`!document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== 'none'`, { label: "menu closed 2" });
    // Materials & Subcontract: requirements of the order, and the order / receipt lists filtered to it.
    await page.click(label("Actions for SO-10451 Cutting"));
    await page.waitFor(`!!document.querySelector('[data-sub="Requirements"]')`, { label: "menu again" });
    // Hovering / clicking a submenu trigger opens its submenu (and closes the one open before).
    const sub = async (name, first) => {
      await page.click(`document.querySelector('[data-sub="${name}"]')`);
      const open = `[...document.querySelectorAll('[data-slot="dropdown-menu-sub-content"][data-state="open"] a')]`;
      await page.waitFor(`${open}.length > 0 && ${open}[0].dataset.action === ${JSON.stringify(first)}`, { label: name + " submenu" });
      return page.evaluate(`${open}.map((a) => [a.dataset.action, a.getAttribute('href')])`);
    };
    assert.deepEqual(await sub("Requirements", "fabric"), [
      ["fabric", "/legacy-erp/fabric-yarn-requirements?id=101&type=fabric"], ["yarn", "/legacy-erp/fabric-yarn-requirements?id=101&type=yarn"], ["trim", "/legacy-erp/fabric-yarn-requirements?id=101&type=trim"],
      ["ornament", "/legacy-erp/fabric-yarn-requirements?id=101&type=ornament"]]);
    assert.deepEqual(await sub("Subcontract", "subcontract-orders"), [
      ["subcontract-orders", "/legacy-erp/subcontract-orders-list?wo=101&woNo=SO-10451"], ["subcontract-receipts", "/legacy-erp/subcontract-receipts-list?wo=101&woNo=SO-10451"]]);
    assert.deepEqual(await sub("Purchase", "purchase-orders"), [
      ["purchase-orders", "/legacy-erp/purchase-orders-list?wo=101&woNo=SO-10451"], ["purchase-receipts", "/legacy-erp/inventory-receipts-list?receiptType=2&wo=101&woNo=SO-10451"]]);
    await page.press("Escape");
    await page.waitFor(`!document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== 'none'`, { label: "menu closed 3" });
    // Double-click: an order task opens Production Entry, a line task Line Daily Production (the day it is due).
    await page.dblclick(`document.querySelector('[data-task="order:1"] td:nth-child(3)')`);
    await page.waitFor(`(window.__pushed || []).includes('/legacy-erp/order-manufacturing-entry?id=101&processId=1')`, { label: "opened entry" });
    assert.equal(await page.evaluate(`document.querySelector('[data-task="order:1"]').dataset.selected`), "true");
    await page.dblclick(`document.querySelector('[data-task="order:5"] td:nth-child(3)')`);
    await page.waitFor(`(window.__pushed || []).includes('/legacy-erp/order-manufacturing-entry?id=101&processId=5')`, { label: "second entry" });
    await page.dblclick(`document.querySelector('[data-task="line:2"] td:nth-child(3)')`);
    await page.waitFor(`(window.__pushed || []).some((h) => h.startsWith('/production-tracking/line-daily?date=2026-12-24&wo=102&lp=2'))`, { label: "opened line daily" });
  });

  it("8. Process Card 'Work done by': a subcontract task opens its receipts / orders / requirement, a purchase task its purchase screens; no Production Entry or milestone", async () => {
    const base = fixture({ access: { ...ACCESS, productionEntry: true } });
    base.tasks[0] = { ...base.tasks[0], processName: "Knitting", workMode: "subcontract", subcontractType: { id: 29, name: "knitting" }, requirementType: "yarn", unit: "KG" };
    base.tasks[2] = { ...base.tasks[2], processName: "Trims", workMode: "purchase", subcontractType: null, requirementType: "trim" };
    await boot(base);
    await ready();
    const menu = async (name) => {
      await page.click(label(name));
      await page.waitFor(`[...document.querySelectorAll('[role="menuitem"]')].length > 0`, { label: name });
      return page.evaluate(`[...document.querySelectorAll('[data-task-menu] [role="menuitem"], [data-task-menu] [role="group"] > div[data-slot="dropdown-menu-label"]')].map((m) => m.dataset.action ?? m.textContent.trim())`);
    };
    const close = async (l) => { await page.press("Escape"); await page.waitFor(`!document.querySelector('[role="menu"]') && document.body.style.pointerEvents !== 'none'`, { label: l }); };
    const knit = await menu("Actions for SO-10451 Knitting");
    assert.ok(knit.includes("Subcontract · knitting"), JSON.stringify(knit));
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-work-mode="subcontract"] a')].map((a) => a.dataset.action + ' ' + a.getAttribute('href')).join('|')`),
      "subcontract-receipts /legacy-erp/subcontract-receipts-list?wo=101&woNo=SO-10451|subcontract-orders /legacy-erp/subcontract-orders-list?wo=101&woNo=SO-10451|yarn /legacy-erp/fabric-yarn-requirements?id=101&type=yarn");
    assert.ok(!knit.includes("production-entry") && !knit.includes("milestone"), "no Production Entry / milestone");
    assert.ok(knit.includes("hold"), "On Hold stays");
    await close("knit closed");
    const trims = await menu("Actions for SO-10453 Trims");
    assert.ok(trims.includes("Purchase · Trim"), JSON.stringify(trims));
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-work-mode="purchase"] a')].map((a) => a.dataset.action).join(',')`), "purchase-receipts,purchase-orders,trim");
    await close("trims closed");
    // Double-click opens the receipts that measure the task.
    await page.dblclick(`document.querySelector('[data-task="order:1"] td:nth-child(3)')`);
    await page.waitFor(`(window.__pushed || []).includes('/legacy-erp/subcontract-receipts-list?wo=101&woNo=SO-10451')`, { label: "opened subcontract receipts" });
    await page.dblclick(`document.querySelector('[data-task="order:3"] td:nth-child(3)')`);
    await page.waitFor(`(window.__pushed || []).includes('/legacy-erp/inventory-receipts-list?receiptType=2&wo=103&woNo=SO-10453')`, { label: "opened purchase receipts" });
  });

  it("5. views: Kanban columns by status, Timeline bars, Calendar on the planned finish date", async () => {
    await boot(fixture());
    await ready();
    await page.click(`document.querySelector('[data-view="kanban"]')`);
    await page.waitFor(`!!document.querySelector('[data-kanban]')`, { label: "kanban" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-kanban-column]')].map((c) => [c.dataset.kanbanColumn, c.querySelectorAll('[data-kanban-card]').length])`),
      [["not-started", 8], ["in-progress", 2], ["on-hold", 0], ["completed", 1], ["overdue", 1]]);
    await page.click(`document.querySelector('[data-view="timeline"]')`);
    await page.waitFor(`!!document.querySelector('[data-timeline]')`, { label: "timeline" });
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-timeline-row]').length`), 10, "one bar per task on the page");
    await shot("task-center-timeline.png");
    await page.click(`document.querySelector('[data-view="calendar"]')`);
    await page.waitFor(`!!document.querySelector('[data-calendar]')`, { label: "calendar" });
    assert.equal(await text("[data-calendar-month]"), "December 2026");
    assert.match(await text('[data-calendar-day="2026-12-21"]'), /SO-10450 · Dispatch/);
    await page.click(label("Next month"));
    await page.waitFor(`document.querySelector('[data-calendar-month]')?.innerText === 'January 2027'`, { label: "next month" });
    assert.match(await text('[data-calendar-day="2027-01-08"]'), /\+5 more/);
  });

  it("6. a login without an Employee Card: banner + no My tasks; without View: the no-access message", async () => {
    await boot(fixture({ access: { ...ACCESS, department: false, employee: null }, tasks: [] }));
    await page.waitFor(`!!document.querySelector('[data-no-employee]')`, { timeout: 20000, label: "banner" });
    assert.match(await text("[data-no-employee]"), /Your login isn't linked to an Employee Card/);
    await page.waitFor(`!!document.querySelector('[data-empty]')`, { label: "empty" });
    assert.equal(await text("[data-empty]"), "Link your login to an Employee Card to see your tasks.");
    await page.close(); page = null;
    await boot(fixture({ access: { ...ACCESS, read: false } }));
    await page.waitFor(`!!document.querySelector('[data-task-center-message]')`, { timeout: 20000, label: "no access" });
    assert.match(await text("[data-task-center-message]"), /You don't have access to Task Center/);
    assert.equal((await reqs("GET", "/task-center/my$")).length, 0);
  });
});
