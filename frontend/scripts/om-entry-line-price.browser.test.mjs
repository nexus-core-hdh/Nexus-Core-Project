// Order Manufacturing Entry → Manufacturing IN child screen: the Line column (planned lines of Line-wise TNA first, then
// the other production lines "without plan") and the price per piece / Amount. The REAL page in the REAL workspace tab
// system with the app's CSS, in React.StrictMode. The REAL lib/nexuscore-api.ts runs; only window.fetch is replaced by an
// in-memory backend shaped like legacy-erp/order-manufacturing.controller.ts (window.__srv), every request recorded in
// window.__req.
//   Run: node --test scripts/om-entry-line-price.browser.test.mjs      Screenshots: OM_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "/legacy-erp/order-manufacturing-entry/entry";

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
      { path: "${ENTRY}", Component: require("@/app/[company]/(auth)/legacy-erp/order-manufacturing-entry/entry/page").default }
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

// The server: a GET returns the entries; a PUT keeps the rows it is sent (as the real saveEntries does) and answers
// with the new read model, so what the screen shows after Save is what was stored.
const SERVER = String.raw`
const O = "/legacy-erp/order-manufacturing";
const q = () => ({ order: 0, willBeCut: 0, cutting: 0, sent: 0, received: 0, returned: 0, balance: 0 });
const data = () => {
  const s = window.__state;
  const priced = [...s.entries].reverse().find((e) => e.unitPrice != null);
  return { ...s.head, mode: s.mode, modeLabel: s.mode === "in" ? "Manufacturing IN" : "Manufacturing OUT", sizes: ["M", "L"], materialColumns: [], colorCells: {},
    qualityTypes: [{ id: 1, code: "A", name: "A Quality" }], lineOptions: s.mode === "in" ? s.lineOptions : null,
    defaultUnitPrice: priced ? priced.unitPrice : null,
    entries: s.entries.map((e) => ({ ...e, total: e.sizes.M + e.sizes.L, amount: e.unitPrice == null ? null : (e.sizes.M + e.sizes.L) * e.unitPrice })),
    summary: { color: { color: "NAVY", cells: {}, bySize: { M: q(), L: q() }, totals: q(), byQuality: {} }, grandTotal: { bySize: { M: q(), L: q() }, totals: q(), byQuality: {} } } };
};
window.__srv = (method, full, body) => {
  const s = window.__state, [p] = full.split("?");
  if (p === O + "/entries" && method === "GET") return data();
  if (p === O + "/entries" && method === "PUT") {
    const has = (r) => Object.values(r.sizes || {}).some((q) => q > 0);
    s.entries = body.rows.filter((r) => r.id != null || has(r)).filter((r) => !(body.deletedIds || []).includes(r.id)).map((r, i) => {
      const old = s.entries.find((e) => e.id === r.id) || {};
      return { id: r.id ?? 900 + i, factoryId: null, factoryCode: null, factoryName: null, date: r.date, explanation: r.explanation || null, additionalInformation: null, partyNo: null,
        documentNo: r.documentNo || null, qualityTypeId: r.qualityTypeId, weight: r.weight, sizes: { M: r.sizes.M || 0, L: r.sizes.L || 0 },
        lineProcessId: r.lineProcessId === undefined ? old.lineProcessId ?? null : r.lineProcessId, lineId: r.lineId === undefined ? old.lineId ?? null : r.lineId,
        unitPrice: r.unitPrice === undefined ? old.unitPrice ?? null : r.unitPrice };
    });
    return data();
  }
  return null;
};
window.fetch = (url, init = {}) => new Promise((resolve) => setTimeout(() => {
  const full = String(url).replace(/^.*\/api\/v1/, ""), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
  (window.__req = window.__req || []).push({ method, path: full, body });
  const out = window.__srv(method, full, body), bad = out && out.__error;
  resolve(new Response(JSON.stringify(bad ? { success: false, message: out.__error } : { success: true, data: out === undefined ? null : out }), { status: bad ? out.status : 200, headers: { "Content-Type": "application/json" } }));
}, 5));`;

const opt = (key, planned, extra = {}) => ({ key, planned, lineProcessId: null, lineId: 0, lineCode: "", lineName: "", color: null, size: null, lotNo: null, selectable: true, label: "", ...extra });
const fixture = (over = {}) => ({
  mode: "in",
  head: { workOrder: { id: 213, workOrderNo: "W/O-000213" }, style: null, process: { id: 12, code: "12", name: "Sewing" }, lockReason: null, color: "NAVY" },
  lineOptions: [
    opt("lp:41", true, { lineProcessId: 41, lineId: 1, lineCode: "L1", lineName: "Line 1", label: "L1" }),
    opt("line:2", false, { lineId: 2, lineCode: "L2", lineName: "Line 2", label: "L2 Line 2 (without plan)" }),
    opt("line:3", false, { lineId: 3, lineCode: "L3", lineName: "Line 3", label: "L3 Line 3 (without plan)" }),
  ],
  entries: [
    { id: 501, factoryId: null, factoryCode: null, factoryName: null, date: "2026-12-20", explanation: null, additionalInformation: null, partyNo: null, documentNo: "D-1",
      qualityTypeId: 1, weight: null, sizes: { M: 30, L: 10 }, lineProcessId: null, lineId: 2, unitPrice: 12.5 },
  ],
  ...over,
});

const browser = findBrowser();
describe("Order Manufacturing Entry: Line without a plan and price per piece (browser, StrictMode)", { skip: !browser && "no Chromium-based browser found" }, () => {
  let css, js, page;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (!page) return;
    const errors = await page.evaluate(`window.__pageErrors || []`).catch(() => []);
    await page.close(); page = null;
    assert.deepEqual(errors, [], "no page errors");
  });
  const boot = async (href, state) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>sessionStorage.clear();window.__pageErrors=[];window.addEventListener('error',(e)=>window.__pageErrors.push(String(e.message)));window.__state = ${JSON.stringify(state)};${SERVER}</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1700, height: 900 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(href)})`);
  };
  const shot = async (name) => { if (process.env.OM_SHOT_DIR) await page.screenshot(path.join(process.env.OM_SHOT_DIR, name)); };
  const reqs = (method, re) => page.evaluate(`(window.__req || []).filter((r) => r.method === ${JSON.stringify(method)} && new RegExp(${JSON.stringify(re)}).test(r.path))`);
  const btn = (text) => `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === ${JSON.stringify(text)}).pop()`;
  const rows = `[...document.querySelector('table').tBodies[0].rows]`;
  /** Types into a React-controlled input (the value setter React listens to, then an input event). */
  const type = (expr, value) => page.evaluate(`(() => { const el = ${expr}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  /** Picks an option of the shadcn select in a row's Line cell. */
  const pickLine = async (rowIndex, text) => {
    await page.click(lineSelect(rowIndex));
    const o = `[...document.querySelectorAll('[role="option"]')].find((x) => x.textContent.includes(${JSON.stringify(text)}))`;
    await page.waitFor(`!!(${o})`, { timeout: 5000, label: `option ${text}` });
    await page.click(o);
    await page.waitFor(`!document.querySelector('[role="option"]')`, { timeout: 5000, label: "select closed" });
  };
  const sizeInput = (rowIndex, size) => `${rows}[${rowIndex}].children[[...document.querySelector('table').querySelectorAll('thead th')].findIndex((t) => t.textContent.trim() === ${JSON.stringify(size)})].querySelector('input')`;
  const lineSelect = (rowIndex) => `${rows}[${rowIndex}].children[[...document.querySelector('table').querySelectorAll('thead th')].findIndex((t) => t.textContent.trim() === "Line")].querySelector('button')`;
  const href = (mode = "in") => `${ENTRY}?id=213&processId=12&color=NAVY&mode=${mode}`;

  it("1. Manufacturing IN: planned and without-plan lines, the price per piece and its Amount; Save sends the line and the price", async () => {
    await boot(href(), fixture());
    await page.waitFor(`${rows}.length === 2`, { timeout: 30000, label: "the entry and the blank row" });
    const head = await page.evaluate(`[...document.querySelector('table').querySelectorAll('thead th')].map((t) => t.textContent.trim())`);
    for (const h of ["Line", "Price / Pc", "Amount"]) assert.ok(head.includes(h), h);
    // The saved entry: its line without a plan, its price and amount (40 × 12.5).
    assert.match(await page.evaluate(`${rows}[0].textContent`), /L2 Line 2 \(without plan\)/);
    assert.equal(await page.evaluate(`${rows}[0].querySelector('[aria-label="Price per piece"]').value`), "12.5");
    assert.equal(await page.evaluate(`${rows}[0].querySelector('[data-ome-amount]').textContent`), "500.00");
    // The blank row: the single planned line preselected, the last price offered.
    assert.match(await page.evaluate(`${rows}[1].textContent`), /L1/);
    assert.equal(await page.evaluate(`${rows}[1].querySelector('[aria-label="Price per piece"]').value`), "12.5");
    assert.match(await page.evaluate(`document.querySelector('[data-ome-total-amount]').textContent`), /500\.00[\s\S]*40\.00 pcs/);
    // Every line is offered: the planned one first, then the lines without a plan.
    await page.click(lineSelect(1));
    await page.waitFor(`document.querySelectorAll('[role="option"]').length === 4`, { timeout: 5000, label: "options" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim())`),
      ["— no line —", "L1", "L2 Line 2 (without plan)", "L3 Line 3 (without plan)"]);
    await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.querySelector('[role="option"]')`, { timeout: 5000, label: "closed" });
    // A new row on L3 (without plan), 20 M at 10 a piece: Amount 200.00 before Save.
    await pickLine(1, "L3 Line 3");
    await type(sizeInput(1, "M"), "20");
    await type(`${rows}[1].querySelector('[aria-label="Price per piece"]')`, "10");
    await page.waitFor(`${rows}[1].querySelector('[data-ome-amount]').textContent === "200.00"`, { timeout: 5000, label: "amount" });
    assert.match(await page.evaluate(`document.querySelector('[data-ome-total-amount]').textContent`), /700\.00[\s\S]*60\.00 pcs/);
    await shot("om-entry-line-price.png");
    await page.click(btn("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k]) => k === "success")`, { timeout: 8000, label: "saved" });
    const [put] = await reqs("PUT", "/order-manufacturing/entries$");
    assert.deepEqual(put.body.rows.map((r) => [r.id ?? null, r.lineProcessId, r.lineId, r.unitPrice]), [[501, null, 2, 12.5], [null, null, 3, 10], [null, 41, null, 12.5]],
      "the saved row keeps its line; the new row goes to L3 without a plan; the trailing blank row carries the planned line and the offered price (the server skips it: no quantity)");
    // After Save the screen shows what the server stored.
    await page.waitFor(`${rows}.length === 3`, { timeout: 5000, label: "reloaded" });
    assert.match(await page.evaluate(`${rows}[1].textContent`), /L3 Line 3 \(without plan\)/);
    assert.equal(await page.evaluate(`${rows}[1].querySelector('[data-ome-amount]').textContent`), "200.00");
  });

  it("2. Manufacturing OUT: no Line, but the price per piece and Amount; Save sends the price", async () => {
    await boot(href("out"), fixture({ mode: "out", entries: [] }));
    await page.waitFor(`${rows}.length === 1`, { timeout: 30000, label: "the blank row" });
    const head = await page.evaluate(`[...document.querySelector('table').querySelectorAll('thead th')].map((t) => t.textContent.trim())`);
    assert.equal(head.includes("Line"), false, "a line is booked on Manufacturing IN only");
    for (const h of ["Price / Pc", "Amount"]) assert.ok(head.includes(h), h);
    await type(sizeInput(0, "L"), "5");
    await type(`${rows}[0].querySelector('[aria-label="Price per piece"]')`, "4");
    await page.waitFor(`${rows}[0].querySelector('[data-ome-amount]').textContent === "20.00"`, { timeout: 5000, label: "amount" });
    await page.click(btn("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k]) => k === "success")`, { timeout: 8000, label: "saved" });
    const [put] = await reqs("PUT", "/order-manufacturing/entries$");
    assert.equal(put.body.mode, "out");
    assert.deepEqual([put.body.rows[0].unitPrice, put.body.rows[0].lineId, put.body.rows[0].lineProcessId], [4, undefined, undefined], "a price, no line");
  });
});
