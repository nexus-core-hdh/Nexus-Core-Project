// Production Tracking → Production TNA: the REAL screen in the REAL workspace tab system
// (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS, in React.StrictMode. Stubbed: next/navigation,
// company-path, the generated registry (this screen) and the data API — an in-memory backend (window.__db) shaped like
// legacy-erp/production-tna/*, recording every call.
//   Run: node --test scripts/production-tna.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TNA = "/production-tracking/tna";

const API_STUB = String.raw`
const db = () => window.__db;
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? null : v))), ms));
const fail = (status, message) => new Promise((_r, rej) => setTimeout(() => rej(Object.assign(new Error(message), { status })), 5));
const call = (name, args) => (window.__calls = window.__calls || []).push([name, JSON.parse(JSON.stringify(args))]);
const full = (id, body, prev) => {
  const p = db().processes, s = db().sampleTypes, r = db().resources;
  let lid = 900 + id * 10;
  return {
    id, tnaNo: prev ? prev.tnaNo : String(db().nextNo++).padStart(8, "0"), explanation: body.explanation,
    customerAccountId: body.customerAccountId ?? null, customerCode: null, customerName: null, styleCardId: null, styleCode: null, styleName: null,
    styleGroup: body.styleGroup, brand: body.brand, styleDepartmentId: null, styleDepartmentCode: null, styleDepartmentName: null, inUse: body.inUse,
    version: "v" + Date.now(), assignedOrders: prev ? prev.assignedOrders : 0, assignmentHistory: prev ? prev.assignmentHistory : 0, updatedAt: "2026-12-12",
    lines: body.lines.map((l, i) => ({ ...l, id: l.id ?? ++lid, itemNo: i + 1,
      processCode: (p.find((x) => x.id === l.processId) || {}).code ?? null, processName: (p.find((x) => x.id === l.processId) || {}).name ?? null,
      sampleTypeCode: (s.find((x) => x.id === l.sampleTypeId) || {}).code ?? null, sampleTypeName: (s.find((x) => x.id === l.sampleTypeId) || {}).name ?? null,
      resourceCode: (r.find((x) => x.id === l.resourceId) || {}).code ?? null, resourceName: (r.find((x) => x.id === l.resourceId) || {}).name ?? null })),
  };
};
exports.productionTnaApi = {
  access: () => out(db().access),
  refs: (kind, search) => { call("refs", [kind, search]); return out(kind === "process" ? db().processes : kind === "sample-type" ? db().sampleTypes : kind === "resource" ? db().resources : []); },
  list: (q) => { call("list", [q]); const rows = Object.values(db().tnas).map((t) => ({ id: t.id, tnaNo: t.tnaNo, explanation: t.explanation, customer: null, styleCode: null, styleGroup: t.styleGroup, brand: t.brand, lines: t.lines.length, orders: t.assignedOrders, inUse: t.inUse })); return out({ total: rows.length, page: 1, pageSize: 15, rows }); },
  get: (id) => { call("get", [id]); const t = db().tnas[id]; return t ? out(t) : fail(404, "TNA not found"); },
  create: (body) => { call("create", [body]); const id = db().nextId++; db().tnas[id] = full(id, body); return out(db().tnas[id]); },
  update: (id, body) => { call("update", [id, body]); db().tnas[id] = full(id, body, db().tnas[id]); return out(db().tnas[id]); },
  remove: (id) => { call("remove", [id]); delete db().tnas[id]; return out({ message: "Deleted" }); },
  preview: (id, b) => { call("preview", [id, b]); return out(db().preview); },
  assign: (id, b) => { call("assign", [id, b]); return out({ assignmentId: 1 }); },
  unassign: (id) => { call("unassign", [id]); return out({}); },
  hold: (id, b) => { call("hold", [id, b]); return out({}); },
  tracking: (q) => { call("tracking", [q]); return out(db().tracking); },
  milestone: (id, b) => { call("milestone", [id, b]); return out({ message: "Milestone saved" }); },
  remarks: (id, b) => { call("remarks", [id, b]); return out({ message: "Remarks saved" }); },
  exportSheet: (q) => { call("exportSheet", [q]); return out(undefined); },
  replanPreview: (id) => { call("replanPreview", [id]); return out(db().replan); },
  replan: (id, version) => { call("replan", [id, version]); return out({ ...db().replan, applied: db().replan.changes.length }); },
};
const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => out([]) });
exports.productionTrackingApi = deep("productionTrackingApi"); exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi");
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
      { path: "${TNA}", Component: require("@/app/[company]/(auth)/production-tracking/tna/page").default },
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  recharts: `exports.ResponsiveContainer = () => null;`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const PROCESSES = [
  { id: 8, code: "008", name: "YARN (IN HOUSE)" }, { id: 11, code: "011", name: "Knitting" }, { id: 14, code: "014", name: "Dyeing" }, { id: 15, code: "015", name: "Cutting" },
];
const line = (id, processId, extra = {}) => ({ id, itemNo: 0, previousOrderNo: null, sampleTypeId: null, processId, processCode: PROCESSES.find((p) => p.id === processId).code,
  processName: PROCESSES.find((p) => p.id === processId).name, activityExplanation: PROCESSES.find((p) => p.id === processId).name, durationDays: 2, resourceId: null,
  resourceCode: null, resourceName: null, capacity: null, explanation: null, specialCode: null, inUse: true, ...extra });
const SAVED = {
  id: 1, tnaNo: "20000002", explanation: "TNA Without Yarn Dyeing", customerAccountId: null, customerCode: null, customerName: null, styleCardId: null, styleCode: null, styleName: null,
  styleGroup: null, brand: null, styleDepartmentId: null, styleDepartmentCode: null, styleDepartmentName: null, inUse: true, version: "v1", assignedOrders: 1, assignmentHistory: 1, updatedAt: "2026-12-12",
  lines: [line(101, 8, { itemNo: 1 }), line(102, 11, { itemNo: 2, previousOrderNo: "1" }), line(103, 14, { itemNo: 3, previousOrderNo: "2" })],
};
const tl = (id, tnaLineId, processId, status, extra = {}) => ({
  id, tnaLineId, itemNo: id, previousOrderNo: null, processId, processCode: null, processName: PROCESSES.find((p) => p.id === processId).name, activityExplanation: null, sampleTypeName: null,
  resourceCode: null, resourceName: null, plannedStart: "2026-12-01", plannedEnd: "2026-12-03", inPlan: true, tnaStart: "2026-12-01", tnaEnd: "2026-12-03", plannedDuration: 2,
  plannedQty: 100, completedQty: 0, unit: "Pcs", status, due: false, actualStart: null, actualEnd: null, actualDuration: null, delayDays: null, completion: 0, onHold: false, holdReason: null,
  source: null, hasProduction: false, milestone: { status: null, round: null, label: null, submittedAt: null, doneAt: null, remarks: null }, ...extra,
});
const TRACKING = {
  today: "2026-12-12", truncated: false, generatedAt: "2026-12-12T00:00:00Z", workingDays: [1, 2, 3, 4, 5, 6],
  summary: { orders: 1, processes: 3, completed: 1, inProgress: 0, notStarted: 0, delayed: 1, onHold: 1, averageProgress: 50 },
  lineAverages: { 101: 4 },
  orders: [{
    assignmentId: 5, workOrderId: 77, workOrderNo: "W/O-000217", customer: "Buyer", style: { code: "SC-1", name: "Tee" }, deliveryDate: "2026-12-30", orderDate: "2026-11-20", customerOrderNo: "PO-7781", orderQty: 4610, remarks: null,
    tnaId: 1, tnaNo: "20000002", tnaExplanation: "TNA Without Yarn Dyeing", startDate: "2026-12-01", assignedAt: "2026-12-01", progress: 50,
    counts: { total: 3, notStarted: 0, inProgress: 0, completed: 1, delayed: 1, onHold: 1 }, warnings: [],
    lines: [
      tl(1, 101, 8, "completed", { actualStart: "2026-12-01", actualEnd: "2026-12-05", actualDuration: 4, delayDays: 2, completion: 100, completedQty: 100, source: "production", hasProduction: true }),
      tl(2, 102, 11, "delayed", { actualStart: "2026-12-06", delayDays: 6, completion: 40, completedQty: 40, source: "production", hasProduction: true }),
      tl(3, 103, 14, "on-hold", { onHold: true, holdReason: "Waiting for dye" }),
    ],
  }],
};

const browser = findBrowser();
let js; let css; let page;

describe("Production TNA screen, real page in a real workspace tab with the app's CSS (StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  const boot = async (db = {}, session = {}) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = {
      access: { read: true, create: true, update: true, delete: true }, processes: PROCESSES, sampleTypes: [{ id: "st1", code: "PP", name: "PP Sample" }],
      resources: [{ id: 5466, code: "5466", name: "Azhar Mahmood" }], tnas: { 1: SAVED }, nextId: 2, nextNo: 20000003, tracking: TRACKING, preview: null, replan: {
        assignmentId: 5, workOrderNo: "W/O-000217", tnaNo: "20000002", today: "2026-12-10", deliveryDate: "2026-12-30", version: "abc", projectedFinish: "2027-01-02", lateForDelivery: true,
        changes: [{ key: "3", lineId: 3, itemNo: 3, after: 2, processName: "Packing", afterName: "Knitting", from: { start: "2026-12-08", end: "2026-12-09" }, to: { start: "2026-12-12", end: "2026-12-14" }, shiftDays: 4 }],
      }, ...db,
    };
    const pre = Object.entries(session).map(([k, v]) => `sessionStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("");
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>sessionStorage.clear();${pre}window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open("${TNA}")`);
    await page.waitFor(`!!document.querySelector('[data-production-tna] [data-tna-grid]') || !!document.querySelector('[data-tna-no-access]')`, { timeout: 20000, label: "screen" });
  };
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)}).map((c) => c[1])`);
  const setInput = (sel, text) => page.evaluate(`(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const setSelect = (sel, value) => page.evaluate(`(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(el, ${JSON.stringify(String(value))}); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const cell = (row, label) => `document.querySelector('[data-tna-grid] tr[data-row="${row}"] [aria-label="Row ${row} ${label}"]')`;
  const button = (text) => `[...document.querySelectorAll('[data-production-tna] button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
  const gridRows = () => page.evaluate(`[...document.querySelectorAll('[data-tna-grid] tbody tr[data-row]')].map((tr) => [tr.querySelector('[aria-label$="Process"]').value, tr.querySelector('[aria-label$="Previous Order No."]').value])`);

  it("1. a new TNA: Explanation + processes are required; Save sends the grid in order and shows the generated TNA No.", async () => {
    await boot();
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="TNA No."]').value`), "", "generated on save");
    await page.click(button("Save"));
    await page.waitFor(`!!document.querySelector('[data-production-tna] [role="alert"]')`, { label: "validation shown" });
    assert.match(await page.evaluate(`document.querySelector('[data-production-tna] ul[role="alert"]').textContent`), /Explanation is required.*Row 1: Process is required/);
    assert.equal((await calls("create")).length, 0, "nothing sent while invalid");

    await setInput(`document.querySelector('[aria-label="Explanation"]')`, "TNA Without Yarn Dyeing");
    await setSelect(cell(1, "Process"), 8);
    assert.equal(await page.evaluate(`${cell(1, "Activity Explanation")}.value`), "YARN (IN HOUSE)", "Activity Explanation follows the picked process");
    await page.click(button("Add Row"));
    await page.waitFor(`!!${cell(2, "Process")}`, { label: "row 2" });
    await setSelect(cell(2, "Process"), 11);
    await setInput(cell(2, "Previous Order No."), "1");
    await setInput(cell(2, "Duration (Days)"), "5");
    await page.click(button("Save"));
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000003"`, { label: "saved" });
    const [[body]] = await calls("create");
    assert.equal(body.explanation, "TNA Without Yarn Dyeing");
    assert.deepEqual(body.lines.map((l) => [l.processId, l.previousOrderNo, l.durationDays, l.inUse]), [[8, null, 0, true], [11, "1", 5, true]]);
    assert.equal(await page.evaluate(`sessionStorage.getItem("production-tna-open")`), "2", "the open TNA is remembered for the session");
  });

  it("2. an open TNA: reorder keeps every Previous Order No. pointing at the same process; deleting a row clears its followers; Save sends ids", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000002"`, { label: "TNA 1 opened" });
    assert.deepEqual(await gridRows(), [["8", ""], ["11", "1"], ["14", "2"]]);
    await page.click(button("Reorder"));
    await page.click(`document.querySelector('[aria-label="Move row 3 up"]')`);
    // Dyeing (followed Knitting = old row 2) is now row 2; Knitting moved to row 3 → Dyeing follows "3".
    assert.deepEqual(await gridRows(), [["8", ""], ["14", "3"], ["11", "1"]]);
    await page.click(button("Done"));
    await page.click(`document.querySelector('[aria-label="Delete row 1"]')`);
    assert.deepEqual(await gridRows(), [["14", "2"], ["11", ""]], "Knitting followed the deleted row → cleared; Dyeing renumbered to follow row 2");
    assert.ok((await page.evaluate(`window.__toasts.map((t) => t[1]).join("|")`)).includes("Previous Order No. cleared"));
    await page.click(button("Save"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "update")`, { label: "update sent" });
    const [[id, body]] = await calls("update");
    assert.equal(id, 1);
    assert.equal(body.version, "v1", "the loaded version is sent (a stale save is refused by the server)");
    assert.deepEqual(body.lines.map((l) => [l.id, l.processId, l.previousOrderNo]), [[103, 14, "2"], [102, 11, null]]);
  });

  it("3. the template grid shows the average actual duration; TNA vs Actual lists the orders with statuses, delays and On Hold", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.waitFor(`document.querySelector('[data-tna-grid] tr[data-row="1"] [data-actual-duration]')?.textContent === "4"`, { label: "average actual duration" });
    await page.click(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes("TNA vs Actual"))`);
    await page.waitFor(`!!document.querySelector('[data-tna-vs-actual] tbody[data-order="W/O-000217"]')`, { label: "tracking table" });
    const statuses = await page.evaluate(`[...document.querySelectorAll('[data-tna-vs-actual] [data-line] [data-tna-status]')].map((s) => s.dataset.tnaStatus)`);
    assert.deepEqual(statuses, ["completed", "delayed", "on-hold"]);
    const first = await page.evaluate(`document.querySelector('[data-tna-vs-actual] [data-line]').innerText.replace(/\\s+/g, " ")`);
    assert.match(first, /W\/O-000217 SC-1 1\. YARN \(IN HOUSE\) 01 Dec 2026 03 Dec 2026 01 Dec 2026 05 Dec 2026 2 4 2 100%/);
    assert.match(await page.evaluate(`document.querySelector('[data-tna-vs-actual]').innerText`), /On hold: Waiting for dye/);
    const [q] = (await calls("tracking")).at(-1);
    assert.equal(q.tnaId, 1);
    // Put the delayed process on hold: a reason is required.
    await page.click(`document.querySelector('[aria-label="Put Knitting on hold"]')`);
    await page.waitFor(`!!document.querySelector('[role="dialog"] textarea')`, { label: "hold dialog" });
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes("Put on hold")).disabled`), true);
    await page.evaluate(`(() => { const el = document.querySelector('[role="dialog"] textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, 'Machine down'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.click(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.includes("Put on hold"))`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "hold")`, { label: "hold sent" });
    assert.deepEqual((await calls("hold"))[0], [2, { onHold: true, reason: "Machine down" }]);
  });

  it("4. Delete of a TNA that orders use explains why it can't be deleted (no request sent)", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000002"`, { label: "opened" });
    await page.click(button("Delete"));
    await page.waitFor(`!!document.querySelector('[role="alertdialog"]')`, { label: "confirm" });
    assert.match(await page.evaluate(`document.querySelector('[role="alertdialog"]').textContent`), /can't be deleted.*Untick In Use/);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role="alertdialog"] button')].some((b) => b.textContent.trim() === "Delete")`), false);
  });

  it("5. without production-tna:read the screen says so and loads nothing", async () => {
    await boot({ access: { read: false, create: false, update: false, delete: false } });
    assert.match(await page.evaluate(`document.querySelector('[data-tna-no-access]').textContent`), /production-tna: read/);
    assert.equal((await calls("refs")).length + (await calls("get")).length + (await calls("tracking")).length, 0);
  });

  it("6. Gantt Chart: order-wise rows; planned, actual (running = to today), past-planned-end bars on calendar days; collapse, hover details, zoom", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000002"`, { label: "opened" });
    await page.click(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes("Gantt Chart"))`);
    await page.waitFor(`!!document.querySelector('[data-tna-gantt] [data-gantt-order="W/O-000217"] [data-gantt-line]')`, { label: "gantt rows" });
    if (process.env.TNA_GANTT_SHOT) await page.screenshot(process.env.TNA_GANTT_SHOT);
    const bars = () => page.evaluate(`[...document.querySelectorAll('[data-tna-gantt] [data-gantt-line]')].map((r) => [r.dataset.ganttLine, Object.fromEntries([...r.querySelectorAll("[data-bar]")].map((b) => [b.dataset.bar, Math.round(b.getBoundingClientRect().width)]))])`);
    // Day zoom = 32px a day, both ends included. Planned 01–03 Dec; today 12 Dec.
    assert.deepEqual(await bars(), [
      ["YARN (IN HOUSE)", { planned: 96, actual: 160, overdue: 64 }], // done 01–05 Dec: 2 days late
      ["Knitting", { planned: 96, actual: 224, overdue: 288 }], // running since 06 Dec → to today; late 04–12 Dec
      ["Dyeing", { planned: 96, overdue: 288 }], // on hold, nothing recorded → no actual bar (never invented)
    ]);
    assert.equal(await page.evaluate(`!!document.querySelector("[data-tna-gantt] [data-today-line]") && !!document.querySelector("[data-tna-gantt] [data-delivery]")`), true);
    // Hover a process: its full detail.
    await page.evaluate(`(() => { const el = document.querySelector('[data-gantt-line="Knitting"] [data-bar="actual"]').parentElement; const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + 10, clientY: r.top + 10 })); })()`);
    await page.waitFor(`!!document.querySelector("[data-gantt-hover]")`, { label: "hover card" });
    assert.match(await page.evaluate(`document.querySelector("[data-gantt-hover]").innerText.replace(/\\s+/g, " ")`), /Knitting.*Planned 01 Dec 2026 → 03 Dec 2026 Actual 06 Dec 2026 → —.*Delay 6 days Completion 40% · 40 of 100 Pcs/);
    // Collapse the order, then zoom out to weeks (14px a day).
    await page.click(`document.querySelector('[aria-label="Collapse W/O-000217"]')`);
    assert.equal(await page.evaluate(`document.querySelectorAll("[data-tna-gantt] [data-gantt-line]").length`), 0);
    await page.click(`document.querySelector('[aria-label="Expand W/O-000217"]')`);
    await page.click(`[...document.querySelectorAll('[data-tna-gantt] [role="radio"]')].find((b) => b.textContent === "Weeks")`);
    await page.waitFor(`Math.round(document.querySelector('[data-gantt-line="YARN (IN HOUSE)"] [data-bar="planned"]').getBoundingClientRect().width) === 42`, { label: "week zoom" });
    assert.equal((await calls("tracking")).at(-1)[0].tnaId, 1);
  });

  it("7. Copy From Template on a new TNA asks first: Open uses the saved TNA itself (no new TNA No.); Copy fills a new one", async () => {
    await boot();
    const pick = async () => {
      await page.waitFor(`!document.querySelector('[role="alertdialog"]')`, { label: "previous dialog closed" });
      await page.click(button("Copy From Template"));
      await page.waitFor(`!!document.querySelector('[role="dialog"] tbody tr')`, { label: "template list" });
      await page.click(`document.querySelector('[role="dialog"] tbody tr')`);
      await page.waitFor(`!!document.querySelector('[role="alertdialog"]')`, { label: "choice" });
    };
    await pick();
    assert.match(await page.evaluate(`document.querySelector('[role="alertdialog"]').textContent`), /Use TNA 20000002.*open it.*saving that creates a new TNA No\./);
    // Copy: rows land in the new TNA (still unsaved, no TNA No.).
    await page.click(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === "Copy rows into a new TNA")`);
    assert.deepEqual(await gridRows(), [["8", ""], ["11", "1"], ["14", "2"]]);
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="TNA No."]').value`), "");
    // Open: the saved TNA itself (after confirming the copied rows are discarded).
    await pick();
    await page.click(`document.querySelector("[data-open-template]")`);
    await page.waitFor(`[...document.querySelectorAll('[role="alertdialog"] button')].some((b) => /discard/i.test(b.textContent))`, { label: "discard confirm" });
    await page.click(`[...document.querySelectorAll('[role="alertdialog"] button')].find((b) => /discard/i.test(b.textContent))`);
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000002"`, { label: "template opened" });
    assert.equal(await page.evaluate(`!!${button("Assign to Order")}`), true, "Assign is on the toolbar once a TNA is open");
    assert.equal((await calls("create")).length, 0);
  });

  it("8. TNA Sheet: one row per order with a column group per process; milestones are recorded only where there is no production entry; remarks; Excel export", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.waitFor(`document.querySelector('[aria-label="TNA No."]').value === "20000002"`, { label: "opened" });
    await page.click(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === "TNA Sheet")`);
    await page.waitFor(`!!document.querySelector('[data-tna-sheet] tr[data-sheet-order="W/O-000217"]')`, { label: "sheet row" });
    if (process.env.TNA_SHEET_SHOT) await page.screenshot(process.env.TNA_SHEET_SHOT);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("[data-sheet-process]")].map((h) => h.dataset.sheetProcess)`), ["YARN (IN HOUSE)", "Knitting", "Dyeing"]);
    const row = await page.evaluate(`[...document.querySelector('tr[data-sheet-order="W/O-000217"]').children].map((td) => td.innerText.trim())`);
    assert.deepEqual(row.slice(0, 8), ["1", "W/O-000217", "Tee", "PO-7781", "Buyer", "4,610", "30-Dec-26", "20000002"]);
    assert.deepEqual(row.slice(8, 13), ["01-Dec-26", "03-Dec-26", "01-Dec-26", "05-Dec-26", "Completed (+2 d)"]);
    assert.equal(row[17], "Delayed 40% (+6 d)");
    assert.deepEqual(row.slice(-4, -1), ["⚠ Overdue", "6", "18"], "overall status, most days late, days to delivery");
    // A process with production entries: read-only, explains where its actuals come from.
    await page.click(`document.querySelector('[data-sheet-cell="W/O-000217|YARN (IN HOUSE)"]')`);
    await page.waitFor(`!!document.querySelector("[data-milestone-dialog] [data-production-source]")`, { label: "production source" });
    assert.equal(await page.evaluate(`[...document.querySelectorAll("[data-milestone-dialog] button")].some((b) => b.textContent.trim() === "Save")`), false);
    await page.click(`[...document.querySelectorAll("[data-milestone-dialog] button")].find((b) => b.textContent.trim() === "Close")`);
    await page.waitFor(`!document.querySelector("[data-milestone-dialog]")`, { label: "closed" });
    // Dyeing has none: record "V-2 Approved" — the Approved date is required.
    await page.click(`document.querySelector('[data-sheet-cell="W/O-000217|Dyeing"]')`);
    await page.waitFor(`!!document.querySelector('[data-milestone-dialog] [aria-label="Milestone status"]')`, { label: "milestone form" });
    await setSelect(`document.querySelector('[aria-label="Milestone status"]')`, "approved");
    await setInput(`document.querySelector('[aria-label="Round"]')`, "2");
    await setInput(`document.querySelector('[aria-label="Submit date"]')`, "2026-12-02");
    assert.match(await page.evaluate(`document.querySelector('[data-milestone-dialog] [role="alert"]').textContent`), /Enter the Approved date/);
    const saveBtn = `[...document.querySelectorAll("[data-milestone-dialog] button")].find((b) => b.textContent.trim() === "Save")`;
    assert.equal(await page.evaluate(`${saveBtn}.disabled`), true);
    await setInput(`document.querySelector('[aria-label="Approved date"]')`, "2026-12-08");
    await page.click(saveBtn);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "milestone")`, { label: "milestone sent" });
    assert.deepEqual((await calls("milestone"))[0], [3, { status: "approved", round: 2, submittedAt: "2026-12-02", doneAt: "2026-12-08", remarks: null }]);
    // Remarks and Excel export.
    await page.waitFor(`!document.querySelector("[data-milestone-dialog]")`, { label: "dialog closed" });
    await page.click(`document.querySelector('[data-sheet-remarks="W/O-000217"]')`);
    await page.waitFor(`!!document.querySelector('[aria-label="Order remarks"]')`, { label: "remarks dialog" });
    await page.evaluate(`(() => { const el = document.querySelector('[aria-label="Order remarks"]'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(el, 'KNIT DONE PPS FABRIC HOLD'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.click(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === "Save")`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "remarks")`, { label: "remarks sent" });
    assert.deepEqual((await calls("remarks"))[0], [5, { remarks: "KNIT DONE PPS FABRIC HOLD" }]);
    await page.waitFor(`!document.querySelector('[role="dialog"]')`, { label: "remarks closed" });
    await page.click(`[...document.querySelectorAll("[data-tna-sheet] button")].find((b) => b.textContent.trim() === "Export Excel")`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === "exportSheet")`, { label: "export" });
    assert.equal((await calls("exportSheet"))[0][0].tnaId, 1);
  });

  it("9. Re-plan following processes (TNA vs Actual): the preview shows what moves and a delivery warning; Confirm sends the previewed version and reloads", async () => {
    await boot({}, { "production-tna-open": "1" });
    await page.click(`[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.includes("TNA vs Actual"))`);
    await page.waitFor(`!!document.querySelector('[data-tna-vs-actual] tbody[data-order="W/O-000217"]')`, { label: "tracking table" });
    const before = (await calls("tracking")).length;
    await page.click(`[...document.querySelectorAll('[data-tna-vs-actual] tbody[data-order="W/O-000217"] button')].find((b) => b.textContent.trim() === "Re-plan")`);
    await page.waitFor(`document.querySelectorAll('[data-replan-row]').length === 1`, { label: "preview" });
    assert.ok((await calls("replanPreview")).every((c) => c[0] === 5));
    assert.deepEqual(await page.evaluate(`[...document.querySelector('[data-replan-row]').querySelectorAll('td')].map((td) => td.textContent.trim())`),
      ["3", "Packing", "Knitting", "08 Dec 2026 – 09 Dec 2026", "", "12 Dec 2026 – 14 Dec 2026", "+4 d"]);
    assert.match(await page.evaluate(`document.querySelector('[data-testid="replan-dialog"]').innerText`), /Projected finish 02 Jan 2027 · order delivery 30 Dec 2026 — past the delivery date/);
    assert.equal((await calls("replan")).length, 0);
    await page.waitFor(`(() => { const d = document.querySelector('[data-testid="replan-dialog"]'); return !!d && d.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); })()`, { label: "settled" });
    await page.click(`document.querySelector('[data-testid="replan-confirm"]')`);
    await page.waitFor(`!document.querySelector('[data-testid="replan-dialog"]')`, { label: "applied" });
    assert.deepEqual(await calls("replan"), [[5, "abc"]]);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === "tracking").length > ${before}`, { label: "reloaded" });
  });
});
