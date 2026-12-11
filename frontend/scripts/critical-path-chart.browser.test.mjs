// PLM → Critical Path Chart (Style Card Chart + the Critical Paths tab), the REAL page in the REAL workspace
// tab system (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS (Tailwind-compiled
// globals.css), in React.StrictMode. Stubbed: next/navigation, company-path, the generated registry (this one
// screen), and the data API — an in-memory backend (window.__db) shaped like GET plm/critical-path-chart.
//   Run: node --test scripts/critical-path-chart.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CP = "/plm/critical-path";

const API_STUB = String.raw`
const db = () => window.__db;
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), ms));
const fail = (m) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(JSON.parse(JSON.stringify(w))); };
const known = {
  "plmApi.criticalPath.chart": () => { window.__chartCalls = (window.__chartCalls || 0) + 1; return db().chartError ? fail(db().chartError) : out(db().chart, db().chartDelay || 5); },
  "plmApi.sampleFlows.requestTask": (flowId, taskId) => {
    write(["requestTask", flowId, taskId]);
    const row = db().chart.rows.find((r) => r.flowId === flowId);
    const t = Object.values(row.cells).flat().find((x) => x.id === taskId);
    if (t.plmTask) return out({ created: false, plmTask: t.plmTask });
    t.plmTask = { id: "pt-" + taskId, taskNumber: "PT-1001", status: "pending" };
    return out({ created: true, plmTask: t.plmTask });
  },
  "plmApi.criticalPath.exportChart": (body) => { (window.__exports = window.__exports || []).push(JSON.parse(JSON.stringify(body))); return out(undefined, 30); },
  "plmApi.criticalPath.list": () => out({ data: db().paths || [] }),
  "plmApi.criticalPath.gantt": (id) => out({ criticalPath: { id }, gantt: (db().gantt || {})[id] || [] }),
  "plmApi.styleCards.list": () => out({ data: [] }),
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => (known[p] ? known[p](...args) : (/\.(create|update|upsert|delete|remove|save|request|add)/i.test(p) && write(["unexpected", p]), out([]))),
});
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
    const Page = require("@/app/[company]/(auth)/plm/critical-path/page").default;
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${CP}", Component: Page }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: (window.__db && window.__db.tablePreferences) || {} }),
      updateCurrentSettings: async (s) => { (window.__settingsWrites = window.__settingsWrites || []).push(JSON.parse(JSON.stringify(s))); return {}; } };
    exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

// ── fixture: the API's shape; dates relative to the machine's local today so "overdue" is deterministic ──
const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const TODAY = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const rel = (n) => { const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + n)); return d.toISOString().slice(0, 10); };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (iso) => { const [y, m, d] = iso.split("-"); return `${d} ${MONTHS[Number(m) - 1]} ${y}`; };
const task = (id, item, status, ps, pe, extra = {}) => ({ id, itemNo: item, previousItemNo: null, explanation: null, mandatory: false, duration: 1, plannedStart: ps, plannedEnd: pe, actualStart: null, actualEnd: null, status, critical: false, plmTask: null, ...extra });
const PROCESSES = [
  { key: "p:yarn", processId: "yarn", code: "P01", name: "YARN (IN HOUSE)" },
  { key: "p:emb", processId: "emb", code: "P02", name: "Embellishment Sent To Vendor (Printing / Embroidery)" },
  { key: "p:knit", processId: "knit", code: "P03", name: "Knitting" },
  { key: "x:courier", processId: null, code: null, name: "Courier" },
];
const chartData = () => ({
  available: true, message: null, truncated: false, processes: PROCESSES,
  rows: [
    { flowId: "flow-a", version: 1, stage: "started", startDate: "2026-12-01", deliveryDate: rel(20), sampleTypes: ["Strike-Off - Printing"],
      sampleCard: { id: "sc-a", sampleNumber: "SC-11", title: "Sweat sample" }, styleCard: { id: "st-a", styleNumber: "4123-002", title: "SWEAT ML ACLUB" },
      department: { code: "MER", name: "Merchandising" }, customerStyle: "CUST-9", explanation: "Front print", picture: null,
      cells: {
        "p:yarn": [task("a1", 1, "completed", "2026-12-01", "2026-12-03", { actualStart: "2026-12-01", actualEnd: "2026-12-05", critical: true })],
        "p:emb": [task("a2", 2, "started", rel(-10), rel(-4), { previousItemNo: 1, actualStart: rel(-9), critical: true })],
        "p:knit": [task("a3", 3, "planned", rel(1), rel(3), { previousItemNo: 2 })],
      } },
    { flowId: "flow-b", version: 2, stage: "started", startDate: "2026-11-20T00:00:00.000Z", deliveryDate: null, sampleTypes: ["Lab Dips"],
      sampleCard: { id: "sc-b", sampleNumber: "SC-77", title: "Lab dip sample" }, styleCard: null,
      department: { code: "KNT", name: "Knitting Dept" }, customerStyle: null, explanation: null, picture: null,
      cells: {
        "p:yarn": [task("b1", 1, "planned", "2026-11-20T00:00:00.000Z", "String was not recognized as a valid DateTime.", { actualStart: "" })],
        "p:knit": [task("b2", 2, "completed", "2026-11-21", "2026-11-25", { actualStart: "2026-11-21", actualEnd: "2026-11-23" })],
        "x:courier": [task("b3", 3, "planned", null, null)],
      } },
    { flowId: "flow-c", version: 1, stage: "planned", startDate: "2026-11-25", deliveryDate: null, sampleTypes: [],
      sampleCard: { id: "sc-c", sampleNumber: "SC-90", title: "Cardigan" }, styleCard: { id: "st-c", styleNumber: "ATCLEMENT-001", title: "CARDI HT ATCLEMENT" },
      department: { code: "MER", name: "Merchandising" }, customerStyle: null, explanation: null, picture: null,
      cells: { "p:knit": [task("c1", 1, "planned", rel(5), rel(6), { plmTask: { id: "pt9", taskNumber: "PT-0009", status: "pending" } })] } },
  ],
});
const bigChart = (nRows, nProc) => {
  const processes = Array.from({ length: nProc }, (_, i) => ({ key: `p:${i}`, processId: String(i), code: `P${i}`, name: `Process number ${i} with a long name` }));
  const rows = Array.from({ length: nRows }, (_, r) => ({
    flowId: `flow-${r}`, version: 1, stage: "planned", startDate: "2026-12-01", deliveryDate: null, sampleTypes: [],
    sampleCard: { id: `sc-${r}`, sampleNumber: `SC-${r}`, title: `Sample ${r}` }, styleCard: { id: `st-${r}`, styleNumber: `ST-${String(r).padStart(4, "0")}`, title: `Style ${r}` },
    department: { code: "MER", name: "Merchandising" }, customerStyle: `C-${r}`, explanation: `Row ${r}`, picture: null,
    cells: Object.fromEntries(processes.map((p, i) => [p.key, [task(`t-${r}-${i}`, i + 1, "planned", "2026-12-01", "2026-12-02")]])),
  }));
  return { available: true, message: null, truncated: false, processes, rows };
};

const browser = findBrowser();
let js; let css; let page;

describe("PLM → Critical Path Chart (Style Card Chart), real page in real workspace tabs with the app's CSS", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });
  after(() => {});

  const boot = async (db = {}, { timezone } = {}) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = { chart: chartData(), ...db };
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 900 });
    if (timezone) {
      await page.send("Emulation.setTimezoneOverride", { timezoneId: timezone });
      assert.equal(await page.evaluate(`Intl.DateTimeFormat().resolvedOptions().timeZone`), timezone);
    }
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open("${CP}")`);
    await page.waitFor(`["ready","empty","error","unavailable","no-match"].includes(document.querySelector('[data-style-card-chart]')?.dataset.chartState)`, { timeout: 20000, label: "chart loaded" });
  };
  const chartEl = `document.querySelector('[data-style-card-chart]')`;
  const chartState = () => page.evaluate(`${chartEl}.dataset.chartState`);
  const rowIds = () => page.evaluate(`[...${chartEl}.querySelectorAll('tbody tr[data-row]')].map((tr) => tr.dataset.row)`);
  const chip = (id) => `${chartEl}.querySelector('[data-task="${id}"]')`;
  const chipText = (id) => page.evaluate(`[...${chip(id)}.children].map((c) => c.textContent.trim().replace(/\\s+/g, " "))`);
  const writes = () => page.evaluate(`window.__writes || []`);
  const typeInto = (selector, text) => page.evaluate(`(() => { const el = ${selector}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const choose = async (filter, label) => {
    await page.click(`${chartEl}.querySelector('[data-chart-filter="${filter}"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => o.textContent.trim() === ${JSON.stringify(label)})`, { label: `${filter} options` });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim() === ${JSON.stringify(label)})`);
    await page.waitFor(`!document.querySelector('[role=option]')`, { label: "options closed" });
  };
  const rowsAre = (ids, label) => page.waitFor(`JSON.stringify([...${chartEl}.querySelectorAll('tbody tr[data-row]')].map((tr) => tr.dataset.row)) === ${JSON.stringify(JSON.stringify(ids))}`, { timeout: 5000, label });

  it("1. valid dates show as 'dd MMM yyyy' — DATE strings and UTC-midnight timestamps alike; variance is labelled and signed", async () => {
    await boot();
    assert.equal(await chartState(), "ready");
    assert.equal(await page.evaluate(`document.querySelector('[data-critical-path-page] h1').textContent`), "Style Card Critical Path Chart");
    const fit = await page.evaluate(`(() => { const ws = document.getElementById('ws').getBoundingClientRect(); const b = ${chartEl}.querySelector('[data-chart-close]').getBoundingClientRect(); return { ws: Math.round(ws.bottom), close: Math.round(b.bottom) }; })()`);
    assert.ok(fit.close <= fit.ws, `Start / Close stay inside the tab without scrolling the page (${JSON.stringify(fit)})`);
    assert.deepEqual(await chipText("a1"), ["Completed", "Plan 01 Dec 2026", "Due 03 Dec 2026", "Done 05 Dec 2026", "+2 d late"]);
    assert.deepEqual(await chipText("a2"), ["Started", `Plan ${fmt(rel(-10))}`, `Due ${fmt(rel(-4))}`, `Act ${fmt(rel(-9))}`, "+4 d overdue"]);
    assert.deepEqual(await chipText("a3"), ["Planned", `Plan ${fmt(rel(1))}`, `Due ${fmt(rel(3))}`], "not due yet: no variance at all");
    assert.deepEqual(await chipText("b2"), ["Completed", "Plan 21 Nov 2026", "Due 25 Nov 2026", "Done 23 Nov 2026", "−2 d early"]);
    assert.equal((await chipText("b1"))[1], "Plan 20 Nov 2026", "a UTC-midnight timestamp is its own calendar day");
  });

  for (const tz of ["America/Los_Angeles", "Pacific/Kiritimati"]) {
    it(`2. the same days in timezone ${tz} (no shift)`, async () => {
      await boot({}, { timezone: tz });
      assert.deepEqual((await chipText("a1")).slice(1, 4), ["Plan 01 Dec 2026", "Due 03 Dec 2026", "Done 05 Dec 2026"]);
      assert.equal((await chipText("b1"))[1], "Plan 20 Nov 2026");
      assert.equal((await chipText("b2"))[4], "−2 d early");
    });
  }

  it("3. null, empty and invalid dates: no crash, no raw exception text in the cell, never today's date; the invalid one has a diagnostic tooltip", async () => {
    await boot();
    const b1 = await chipText("b1");
    assert.deepEqual(b1, ["Planned", "Plan 20 Nov 2026", "Due invalid date"], "empty Actual Start shows nothing");
    const bad = await page.evaluate(`${chip("b1")}.querySelector('[data-invalid-date]').getAttribute('title')`);
    assert.equal(bad, `Planned End: "String was not recognized as a valid DateTime." is not a valid date`);
    assert.ok(!(await page.evaluate(`${chartEl}.querySelector('tbody').innerText`)).includes("String was not recognized"), "the raw text is only in the tooltip");
    assert.deepEqual(await chipText("b3"), ["Planned"], "no dates at all: status only — not today");
    assert.ok(!(await page.evaluate(`${chip("b3")}.textContent`)).includes(fmt(TODAY)));
    assert.match(await page.evaluate(`${chip("b3")}.title`), /Planned: — → —/);
  });

  it("4. process headers are horizontal, readable width, wrap to at most three lines, and carry the full name (and code) as a tooltip", async () => {
    await boot();
    const h = await page.evaluate(`(() => { const th = ${chartEl}.querySelector('th[data-process="p:emb"]'); const sp = th.querySelector('span'); const cs = getComputedStyle(th);
      return { title: th.title, text: sp.textContent, writing: cs.writingMode, transform: getComputedStyle(sp).transform, width: th.getBoundingClientRect().width,
        lines: Math.round(sp.getBoundingClientRect().height / parseFloat(getComputedStyle(sp).lineHeight)), clamp: getComputedStyle(sp).webkitLineClamp }; })()`);
    assert.equal(h.title, "P02 — Embellishment Sent To Vendor (Printing / Embroidery)");
    assert.equal(h.writing, "horizontal-tb");
    assert.equal(h.transform, "none");
    assert.ok(h.width >= 150, `width ${h.width}`);
    assert.ok(h.lines >= 2 && h.lines <= 3, `wraps to ${h.lines} lines`);
    assert.equal(h.clamp, "3");
    assert.equal(await page.evaluate(`${chartEl}.querySelector('th[data-process="x:courier"]').title`), "Courier");
  });

  it("5. identification columns stay frozen while scrolling sideways; the header row stays on top while scrolling down", async () => {
    await boot({ chart: bigChart(60, 30) });
    const probe = () => page.evaluate(`(() => { const sc = ${chartEl}.querySelector('[data-chart-scroll]'); const box = sc.getBoundingClientRect();
      const tr = [...sc.querySelectorAll('tbody tr[data-row]')].find((r) => r.getBoundingClientRect().top >= box.top + sc.querySelector('thead').offsetHeight);
      const cols = {}; for (const td of tr.querySelectorAll('td[data-col]')) cols[td.dataset.col] = Math.round(td.getBoundingClientRect().left - box.left);
      const c15 = tr.querySelector('td[data-cell="p:15"]'); const p15 = c15 ? Math.round(c15.getBoundingClientRect().left - box.left) : null;
      const cells = tr.querySelectorAll('td[data-cell]').length;
      const head = Math.round(sc.querySelector('thead').getBoundingClientRect().top - box.top);
      const hit = document.elementFromPoint(box.left + 140 + 5, tr.getBoundingClientRect().top + 10)?.closest('td')?.dataset.col ?? null;
      const frozen = [...sc.querySelectorAll('th[data-frozen="1"]')].map((t) => t.dataset.col);
      return { cols, p15, cells, head, hit, frozen }; })()`);
    const at0 = await probe();
    assert.deepEqual(at0.frozen, ["code", "name", "department", "picture", "customerStyle", "explanation"]);
    assert.deepEqual(at0.cols, { code: 0, name: 136, department: 288, picture: 412, customerStyle: 508, explanation: 624 });
    await page.evaluate(`(() => { const sc = ${chartEl}.querySelector('[data-chart-scroll]'); sc.scrollLeft = 2000; sc.scrollTop = 1500; sc.dispatchEvent(new Event('scroll')); })()`);
    await page.sleep(150);
    const moved = await probe();
    assert.deepEqual(moved.cols, at0.cols, "frozen columns did not move");
    assert.equal(at0.p15, null, "columns out of view are not rendered (windowed)");
    assert.equal(moved.p15, 800 + 15 * 156 - 2000, "the schedule scrolled under them, each column exactly in its place");
    assert.ok(at0.cells < 15 && moved.cells < 15, `cells per row: ${at0.cells} / ${moved.cells} of 30`);
    assert.equal(moved.head, 0, "header pinned to the top");
    assert.equal(moved.hit, "name", "the frozen cell is painted over the scrolled cells (not overlapped)");
  });

  it("6. narrow width: only Style Code + Style Name stay frozen so the schedule keeps room", async () => {
    await boot();
    await page.evaluate(`document.getElementById('ws').style.width = '900px'`);
    await page.waitFor(`[...${chartEl}.querySelectorAll('th[data-frozen="1"]')].length === 2`, { label: "two frozen" });
    assert.deepEqual(await page.evaluate(`[...${chartEl}.querySelectorAll('th[data-frozen="1"]')].map((t) => t.dataset.col)`), ["code", "name"]);
    assert.ok(await page.evaluate(`(() => { const sc = ${chartEl}.querySelector('[data-chart-scroll]'); return sc.scrollWidth > sc.clientWidth; })()`), "horizontal scrollbar");
    assert.ok(await page.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), "no page-level horizontal scroll");
  });

  it("7. search, department / process / status filters, sorting, Reset view and Refresh — on real data, writing nothing", async () => {
    await boot();
    assert.deepEqual(await rowIds(), ["flow-b", "flow-c", "flow-a"], "default: by Start Date");
    await typeInto(`${chartEl}.querySelector('[data-chart-search]')`, "sweat");
    await rowsAre(["flow-a"], "search by Style Name");
    await typeInto(`${chartEl}.querySelector('[data-chart-search]')`, "atclement-001");
    await rowsAre(["flow-c"], "search by Style Code");
    await typeInto(`${chartEl}.querySelector('[data-chart-search]')`, "");
    await choose("department", "Knitting Dept");
    await rowsAre(["flow-b"], "department");
    await choose("department", "All departments");
    await choose("process", "Courier");
    await rowsAre(["flow-b"], "process");
    assert.deepEqual(await page.evaluate(`[...${chartEl}.querySelectorAll('th[data-process]')].map((t) => t.dataset.process)`), ["x:courier"]);
    await choose("process", "All processes");
    await choose("status", "Overdue");
    await rowsAre(["flow-a"], "overdue");
    await choose("status", "Completed");
    await rowsAre(["flow-b", "flow-a"], "completed");
    await choose("status", "Critical path");
    await rowsAre(["flow-a"], "critical");
    await choose("status", "All statuses");
    await choose("sort", "Style Code");
    await rowsAre(["flow-a", "flow-c", "flow-b"], "sorted by Style Code (SC-77 = the card without a Style Card)");
    await choose("sort", "Delivery Date");
    await rowsAre(["flow-a", "flow-b", "flow-c"], "rows without a Delivery Date last, in their previous order");
    await page.click(`[...${chartEl}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reset view')`);
    await rowsAre(["flow-b", "flow-c", "flow-a"], "reset");
    // Refresh re-reads the server; a filter keeps working on the new data.
    const calls = await page.evaluate(`window.__chartCalls`);
    await page.evaluate(`window.__db.chart.rows[0].cells["p:knit"][0].status = "started"`);
    await page.click(`${chartEl}.querySelector('[data-chart-refresh]')`);
    await page.waitFor(`window.__chartCalls === ${calls + 1} && ${chartEl}.dataset.loading === "0"`, { label: "refreshed" });
    await page.waitFor(`${chip("a3")}?.dataset.status === "started"`, { label: "new data shown" });
    assert.deepEqual(await writes(), [], "filters, sorting and refresh never write");
  });

  it("15. Export Excel / Export PDF send exactly what the screen shows: its filtered rows in its order, its process columns, today and the filters", async () => {
    await boot();
    const btn = (f) => `${chartEl}.querySelector('[data-chart-export="${f}"]')`;
    assert.deepEqual(await page.evaluate(`[${btn("xlsx")}.textContent, ${btn("pdf")}.textContent]`), ["Export Excel", "Export PDF"]);
    await page.click(btn("xlsx"));
    await page.waitFor(`(window.__exports || []).length === 1`, { label: "excel export sent" });
    const all = await page.evaluate(`window.__exports[0]`);
    assert.equal(all.format, "xlsx");
    assert.deepEqual(all.flowIds, ["flow-b", "flow-c", "flow-a"], "every row, in the screen's order");
    assert.deepEqual(all.processKeys, await page.evaluate(`[...${chartEl}.querySelectorAll('th[data-process]')].map((t) => t.dataset.process)`));
    assert.match(all.today, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(all.filters, ["Sorted by Start Date"]);
    await choose("status", "Completed");
    await rowsAre(["flow-b", "flow-a"], "completed");
    await page.waitFor(`!${btn("pdf")}.disabled`, { label: "pdf enabled" });
    await page.click(btn("pdf"));
    await page.waitFor(`(window.__exports || []).length === 2`, { label: "pdf export sent" });
    const some = await page.evaluate(`window.__exports[1]`);
    assert.equal(some.format, "pdf");
    assert.deepEqual(some.flowIds, ["flow-b", "flow-a"], "only the filtered rows");
    assert.deepEqual(some.processKeys, all.processKeys);
    assert.deepEqual(some.filters, ["Status Completed", "Sorted by Start Date"]);
    assert.deepEqual(await writes(), [], "exporting writes nothing");
  });

  it("8. critical / overdue / finished-late come from the data; the legend explains every marker", async () => {
    await boot();
    const marks = await page.evaluate(`Object.fromEntries([...${chartEl}.querySelectorAll('[data-task]')].map((b) => [b.dataset.task, [b.dataset.status, b.dataset.timing, b.dataset.critical]]))`);
    assert.deepEqual(marks, {
      a1: ["completed", "late", "1"], a2: ["started", "overdue", "1"], a3: ["planned", "", "0"],
      b1: ["planned", "", "0"], b2: ["completed", "early", "0"], b3: ["planned", "", "0"], c1: ["planned", "", "0"],
    });
    const legend = await page.evaluate(`${chartEl}.querySelector('[data-chart-legend]').innerText`);
    for (const l of ["Planned", "Started", "Completed", "Overdue (+d)", "Finished late", "Finished early", "Critical path", "PLM Task requested"]) assert.ok(legend.includes(l), l);
  });

  it("9. Start = the Sampling Flow's Request Task for the selected task (confirmed); an already-requested task can't be started; Close closes the tab", async () => {
    await boot();
    const startBtn = `${chartEl}.querySelector('[data-chart-start]')`;
    assert.equal(await page.evaluate(`${startBtn}.disabled`), true, "nothing selected");
    await page.click(chip("c1"));
    await page.waitFor(`${chip("c1")}.getAttribute('aria-pressed') === "true"`, { label: "selected c1" });
    assert.equal(await page.evaluate(`${startBtn}.disabled`), true);
    assert.match(await page.evaluate(`${chartEl}.querySelector('[data-chart-selection]').textContent`), /PLM Task PT-0009 already requested/);
    await page.click(chip("a3"));
    await page.waitFor(`!${startBtn}.disabled`, { label: "start enabled" });
    await page.click(startBtn);
    await page.waitFor(`!!document.querySelector('[role=alertdialog]')`, { label: "confirm" });
    assert.match(await page.evaluate(`document.querySelector('[role=alertdialog]').textContent`), /Knitting \(Item 3\) on 4123-002 \/ SC-11/);
    assert.deepEqual(await writes(), [], "nothing before confirming");
    await page.click(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.trim() === 'Start')`);
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === "success")`, { label: "requested" });
    assert.deepEqual(await writes(), [["requestTask", "flow-a", "a3"]]);
    assert.deepEqual((await page.evaluate(`window.__toasts`)).filter((t) => t[0] === "success"), [["success", "PLM Task PT-1001 requested"]]);
    await page.waitFor(`!!${chip("a3")}.querySelector('[aria-label="PLM Task PT-1001"]') && ${startBtn}.disabled`, { label: "reloaded: requested, Start disabled" });
    // Close (once the confirmation has fully closed and released the page).
    await page.waitFor(`!document.querySelector('[role=alertdialog]') && getComputedStyle(document.body).pointerEvents !== "none"`, { label: "dialog gone" });
    assert.ok((await page.evaluate(`window.__ws.state()`)).tabs.some((t) => t.key.startsWith(CP)), "the chart's tab is open");
    await page.click(`${chartEl}.querySelector('[data-chart-close]')`);
    await page.waitFor(`!window.__ws.state().tabs.some((t) => t.key.startsWith("/plm/critical-path"))`, { label: "tab closed" });
  });

  it("10. large schedule (500 styles × 60 processes): only the rows in view are rendered, scrolling reaches the last row, and the frozen columns hold", async () => {
    await boot({ chart: bigChart(500, 60) });
    const rendered = await page.evaluate(`${chartEl}.querySelectorAll('tbody tr[data-row]').length`);
    assert.ok(rendered > 5 && rendered < 40, `rendered rows ${rendered}`);
    const ms = await page.evaluate(`(async () => { const sc = ${chartEl}.querySelector('[data-chart-scroll]'); const t0 = performance.now();
      for (let i = 1; i <= 20; i++) { const want = "flow-" + Math.min(499, Math.floor((500 * i) / 20) - 1); sc.scrollTop = (sc.scrollHeight * i) / 20; sc.dispatchEvent(new Event('scroll'));
        while (!sc.querySelector('tr[data-row="' + want + '"]')) await new Promise((r) => setTimeout(r, 0)); void sc.offsetHeight; }
      return performance.now() - t0; })()`);
    await page.waitFor(`!!${chartEl}.querySelector('tr[data-row="flow-499"]')`, { label: "last row" });
    console.log(`    20 scroll jumps over 500 × 60 (each mounts a fresh window of rows): ${Math.round(ms)} ms total; ${rendered} rows rendered at a time`);
    assert.ok(ms < 20 * 400, `scroll jumps took ${Math.round(ms)} ms (development React, StrictMode)`);
    assert.ok(await page.evaluate(`${chartEl}.querySelector('tbody tr[data-row]').querySelectorAll('td[data-cell]').length < 15`), "only the columns in view are rendered");
    assert.ok(await page.evaluate(`${chartEl}.querySelectorAll('tbody tr[data-row]').length < 40`));
    assert.equal(await page.evaluate(`${chartEl}.querySelector('[data-chart-count]').textContent`), "500 styles · 60 processes");
  });

  it("11. loading, error with Retry, empty and unavailable states", async () => {
    await boot({ chartError: "Server unreachable" });
    assert.equal(await chartState(), "error");
    assert.match(await page.evaluate(`${chartEl}.innerText`), /Couldn't load the schedule[\s\S]*Server unreachable/);
    await page.evaluate(`delete window.__db.chartError; window.__db.chartDelay = 400`);
    await page.click(`[...${chartEl}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Retry')`);
    await page.waitFor(`${chartEl}.dataset.chartState === "loading" && !!${chartEl}.querySelector('[aria-busy="true"]')`, { label: "loading state" });
    await page.waitFor(`${chartEl}.dataset.chartState === "ready"`, { label: "ready after retry" });
    await page.close();
    await boot({ chart: { available: true, message: null, processes: [], rows: [], truncated: false } });
    assert.equal(await chartState(), "empty");
    assert.match(await page.evaluate(`${chartEl}.innerText`), /No scheduled Style Cards yet/);
    await page.close();
    await boot({ chart: { available: false, message: "The sampling flow isn't available yet.", processes: [], rows: [], truncated: false } });
    assert.equal(await chartState(), "unavailable");
    assert.match(await page.evaluate(`${chartEl}.innerText`), /isn't available yet/);
  });

  it("12. the Critical Paths tab: the one-path Gantt reads the API's { gantt: [...] } answer and shows its calendar days", async () => {
    await boot({
      paths: [{ id: "cp1", name: "Main path", styleCard: { id: "st-a", styleNumber: "4123-002", title: "SWEAT ML ACLUB" }, tasks: [] }],
      gantt: { cp1: [{ id: "t1", title: "Knit", plannedStart: "2026-12-02T00:00:00.000Z", plannedEnd: "2026-12-05T00:00:00.000Z", departmentId: "KNT" }] },
    });
    await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === 'Critical Paths')`);
    await page.waitFor(`!!document.querySelector('[data-gantt-task="t1"]')`, { timeout: 5000, label: "gantt task" });
    const g = await page.evaluate(`document.querySelector('[data-critical-path-gantt]').innerText`);
    assert.match(g, /Knit/);
    assert.match(g, /02 Dec 2026[\s\S]*05 Dec 2026/);
    assert.match(g, /4123-002 — SWEAT ML ACLUB/);
  });

  it("13. Colorway flows: two Colorways of one Sample Card are two rows, each naming its Colorway (code column, tooltip, search); each row holds only its own flow's tasks", async () => {
    const base = chartData();
    const a = base.rows[0];
    const red = { ...a, flowId: "flow-red", colorway: { id: "sw-red", name: "Red" } };
    const navy = { ...a, flowId: "flow-navy", startDate: "2026-12-10", colorway: { id: "sw-navy", name: "Navy Blue" },
      cells: { "p:yarn": [task("n1", 1, "planned", "2026-12-10", "2026-12-12")], "p:knit": [task("n2", 2, "planned", "2026-12-13", "2026-12-16", { previousItemNo: 1 })] } };
    await boot({ chart: { ...base, rows: [red, navy, base.rows[1]] } });
    const colorwayOf = (id) => page.evaluate(`${chartEl}.querySelector('tr[data-row="${id}"] [data-row-colorway]')?.textContent.trim() ?? null`);
    assert.deepEqual([await colorwayOf("flow-red"), await colorwayOf("flow-navy"), await colorwayOf("flow-b")], ["Colorway: Red", "Colorway: Navy Blue", null], "a flow without a Colorway shows none");
    const tasksOf = (id) => page.evaluate(`[...${chartEl}.querySelectorAll('tr[data-row="${id}"] [data-task]')].map((t) => t.dataset.task).sort()`);
    assert.deepEqual(await tasksOf("flow-red"), ["a1", "a2", "a3"]);
    assert.deepEqual(await tasksOf("flow-navy"), ["n1", "n2"], "Navy's tasks never appear in Red's row");
    assert.match(await page.evaluate(`${chip("n1")}.getAttribute('title') || ${chip("n1")}.closest('[title]')?.getAttribute('title') || ''`), /Colorway Navy Blue/);
    await typeInto(`${chartEl}.querySelector('[data-chart-search]')`, "navy");
    await rowsAre(["flow-navy"], "search by Colorway");
    assert.deepEqual(await writes(), []);
  });

  it("14. columns resize like Excel: drag a header's right edge (identification and process columns), the cells follow, double-click resets; widths are kept (session + user settings) and restored", async () => {
    await boot();
    // Drag the handle with real mouse events (mousedown on the handle, mousemove / mouseup on the window).
    const drag = (handle, dx) => page.evaluate(`(() => { const h = ${chartEl}.querySelector('[data-resize="${handle}"]'); const r = h.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + 5;
      h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + ${dx} / 2, clientY: y }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + ${dx}, clientY: y }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x + ${dx}, clientY: y })); })()`);
    const widths = () => page.evaluate(`(() => { const w = (el) => el ? Math.round(el.getBoundingClientRect().width) : null; const left = (el) => el ? Math.round(el.getBoundingClientRect().left) : null;
      const q = (s) => ${chartEl}.querySelector(s);
      return { nameTh: w(q('th[data-col="name"]')), nameTd: w(q('tr[data-row="flow-a"] td[data-col="name"]')), deptLeft: left(q('th[data-col="department"]')), deptTdLeft: left(q('tr[data-row="flow-a"] td[data-col="department"]')),
        embTh: w(q('th[data-process="p:emb"]')), embTd: w(q('tr[data-row="flow-a"] td[data-cell="p:emb"]')), knitLeft: left(q('th[data-process="p:knit"]')), knitTdLeft: left(q('tr[data-row="flow-a"] td[data-cell="p:knit"]')) }; })()`);
    const w0 = await widths();
    assert.equal(w0.nameTh, 152); assert.equal(w0.embTh, 156);
    assert.equal(await page.evaluate(`${chartEl}.querySelector('[data-resize="name"]').title`), "Drag to resize Style Name · double-click to reset width");

    await drag("name", 80);
    await page.waitFor(`Math.round(${chartEl}.querySelector('th[data-col="name"]').getBoundingClientRect().width) === 232`, { label: "Style Name wider" });
    await drag("dyn:proc:p:emb", 64);
    await page.waitFor(`Math.round(${chartEl}.querySelector('th[data-process="p:emb"]').getBoundingClientRect().width) === 220`, { label: "process wider" });
    const w1 = await widths();
    assert.equal(w1.nameTd, 232, "the body cells follow the header");
    assert.equal(w1.embTd, 220);
    assert.equal(w1.deptLeft - w0.deptLeft, 80, "the next frozen column moved over by exactly the drag");
    assert.equal(w1.deptTdLeft, w1.deptLeft, "header and body stay aligned");
    assert.equal(w1.knitLeft - w0.knitLeft, 80 + 64, "the process columns after it moved too");
    assert.equal(w1.knitTdLeft, w1.knitLeft);

    await drag("dyn:proc:p:knit", -500);
    await page.waitFor(`Math.round(${chartEl}.querySelector('th[data-process="p:knit"]').getBoundingClientRect().width) === 80`, { label: "minimum width" });

    // Kept: this session at once, the user's settings shortly after (one debounced write, not one per pixel).
    const session = JSON.parse(await page.evaluate(`sessionStorage.getItem('plmCriticalPathChart-column-widths')`));
    assert.equal(session.name, 232); assert.equal(session["dyn:proc:p:emb"], 220); assert.equal(session["dyn:proc:p:knit"], 80);
    // (The workspace saves its own settings — open tabs, menu — through the same API; only this chart's count.)
    const tableWrites = `(window.__settingsWrites || []).filter((s) => s.tablePreferences && "plmCriticalPathChartColumnWidths" in s.tablePreferences)`;
    await page.waitFor(`${tableWrites}.length > 0`, { timeout: 5000, label: "saved to the user's settings" });
    await page.sleep(1000);
    const saved = await page.evaluate(tableWrites);
    assert.ok(saved.length >= 1 && saved.length <= 3, `at most one debounced save per drag, never one per mouse move (${saved.length})`);
    for (const s of saved) assert.deepEqual(Object.keys(s.tablePreferences), ["plmCriticalPathChartColumnWidths"], "only this chart's widths");
    const last = saved[saved.length - 1].tablePreferences.plmCriticalPathChartColumnWidths;
    assert.deepEqual([last.name, last["dyn:proc:p:emb"], last["dyn:proc:p:knit"]], [232, 220, 80], "the last save holds every width");

    // Double-click resets that column only.
    await page.evaluate(`${chartEl}.querySelector('[data-resize="name"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await page.waitFor(`Math.round(${chartEl}.querySelector('th[data-col="name"]').getBoundingClientRect().width) === 152`, { label: "reset" });
    assert.equal((await widths()).embTh, 220, "the other resized column keeps its width");
    assert.equal(await chartState(), "ready");
    assert.deepEqual(await writes(), [], "resizing writes no business data");
    await page.close(); page = null;

    // Opened again: the saved widths come back (user settings) — process columns included, before and after the data loads.
    await boot({ tablePreferences: { plmCriticalPathChartColumnWidths: { code: 200, "dyn:proc:p:yarn": 240 } } });
    await page.waitFor(`Math.round(${chartEl}.querySelector('th[data-col="code"]').getBoundingClientRect().width) === 200`, { label: "restored id width" });
    assert.equal(await page.evaluate(`Math.round(${chartEl}.querySelector('th[data-process="p:yarn"]').getBoundingClientRect().width)`), 240, "restored process width");
    assert.equal(await page.evaluate(`Math.round(${chartEl}.querySelector('th[data-process="p:knit"]').getBoundingClientRect().width)`), 156, "an untouched process keeps its default");
    await page.sleep(1000);
    assert.deepEqual(await page.evaluate(`(window.__settingsWrites || []).filter((s) => s.tablePreferences && "plmCriticalPathChartColumnWidths" in s.tablePreferences)`), [], "restoring writes nothing back");
  });
});
