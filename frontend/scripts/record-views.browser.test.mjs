// List / Card views of the Style Cards, Sample Cards and Work Orders lists: the REAL pages in the REAL workspace tab
// system (fixtures/plm-templates-workspace.harness.tsx) with the app's real CSS, in React.StrictMode. Stubbed:
// next/navigation, company-path, the generated registry (these three screens) and the data APIs (an in-memory
// backend, window.__db). Covers: the picture column in the List view, the List ⇄ Card toggle (remembered per
// screen), each card's picture / code / name / fields, "No picture" for a record without one, opening a record
// from its card, and the Work Orders lookup mode keeping its plain list.
//   Run: node --test scripts/record-views.browser.test.mjs
//   Screenshots: RV_SHOT_DIR=<folder>
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const STYLE = "/plm/style-cards", SAMPLE = "/plm/sample-cards-list", WO = "/legacy-erp/work-orders-list";

// Data API: plmApi / legacyErpApi are proxies — styleCards.list, sampleCards.list and workOrders.list answer from
// window.__db, every other call resolves to [] (no other data is needed by these lists).
const API_STUB = String.raw`
const out = (v, ms = 5) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? null : v))), ms));
const call = (name, args) => (window.__calls = window.__calls || []).push([name, args]);
const answers = {
  "plmApi.styleCards.list": () => ({ data: window.__db.styles, meta: { total: window.__db.styles.length, page: 1, pages: 1 } }),
  "plmApi.sampleCards.list": () => ({ data: window.__db.samples, meta: { total: window.__db.samples.length, page: 1, pages: 1 } }),
  "legacyErpApi.workOrders.list": () => ({ rows: window.__db.workOrders, total: window.__db.workOrders.length, pageCount: 1 }),
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => { call(p, args); return out(answers[p] ? answers[p](...args) : []); },
});
exports.plmApi = deep("plmApi"); exports.legacyErpApi = deep("legacyErpApi"); exports.api = deep("api");
exports.costingSheetLabel = () => "";
exports.YARN_REPORT = { dataSource: "yarn-requirement-report", workOrdersField: "workOrderIds" };
exports.MATERIAL_REPORTS = { yarn: { label: "Yarn Requirement" }, fabric: { label: "Fabric Requirement" }, trim: { label: "Trim Requirement" } };`;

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
      { path: "${STYLE}", Component: require("@/app/[company]/(auth)/plm/style-cards/page").default },
      { path: "${SAMPLE}", Component: require("@/app/[company]/(auth)/plm/sample-cards-list/page").default },
      { path: "${WO}", Component: require("@/app/[company]/(auth)/legacy-erp/work-orders-list/page").default },
    ];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/lib/nexuscore-api": API_STUB,
  "@/lib/api": `const deep = (p) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))), apply: () => Promise.resolve([]) });
    exports.customerApi = { getCustomers: async () => [] };
    exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.uploadApi = deep("uploadApi"); exports.api = deep("api");
    exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1", branchId: "b1" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

// ── fixtures: what the backend returns ──
// A garment-ish SVG as a data: URL — StoredImage shows data: URLs as they are.
const pic = (fill) => "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="#fff"/><path d="M40 20 L20 35 L28 50 L38 45 L38 100 L82 100 L82 45 L92 50 L100 35 L80 20 Q60 32 40 20 Z" fill="${fill}" stroke="#333" stroke-width="2"/></svg>`);
const STYLES = [
  { id: "s1", styleNumber: "CA-00002", title: "TS ML GSAVOIE", groupCode: "K", groupName: "Knit", customerStyleNo: "22176", season: "Winter 26", gender: "men", status: "approved", department: { id: "d1", name: "001" },
    attachments: [{ url: "upload/doc-1", type: "application/pdf", name: "spec.pdf" }, { url: pic("#d8d8d0"), type: "image/svg+xml", name: "front.svg" }], _count: { sampleCards: 2, plmOrders: 1 } },
  { id: "s2", styleNumber: "4123", title: "SWEAT ML ACLUB", groupCode: "K", customerStyleNo: "20017", season: "Summer 26", status: "sampling", department: { id: "d1", name: "001" },
    attachments: [{ url: pic("#c0392b"), type: "image/svg+xml" }], _count: { sampleCards: 0, plmOrders: 0 } },
  { id: "s3", styleNumber: "FCR", title: "Zipper Huddie", groupCode: "K", customerStyleNo: null, season: "Winter 27", status: "concept", department: null, attachments: null, _count: { sampleCards: 0, plmOrders: 0 } },
];
const SAMPLES = [
  { id: "c1", sampleNumber: "SMP-0001", title: "Proto Sweat", status: "sampling", season: "Winter 26", customerStyleNo: "22176", sampleType: { name: "Proto" }, department: { name: "001" }, styleCard: { styleNumber: "CA-00002" },
    images: [{ id: "i1", url: pic("#2c3e50"), type: "image/svg+xml", name: "proto.svg" }], attachments: [] },
  { id: "c2", sampleNumber: "SMP-0002", title: "Fit Hoodie", status: "design", season: "Summer 26", sampleType: { name: "Fit" }, department: null, styleCard: null,
    images: [], attachments: [{ url: pic("#8e44ad"), type: "image/png", name: "doc-picture.png" }] },
  { id: "c3", sampleNumber: "SMP-0003", title: "No Picture Tee", status: "concept", sampleType: { name: "Proto" }, images: null, attachments: null },
];
const WORK_ORDERS = [
  { id: 216, workOrderNo: "W/O-000216", workOrderDate: "2026-12-01T00:00:00.000Z", uD_Brands: "Extreme", quantity: 1200, isClosed: false, currentAccountName: "Acme Ltd",
    styleCard: { styleNumber: "CA-00002", title: "TS ML GSAVOIE", attachments: [{ url: pic("#d8d8d0"), type: "image/svg+xml" }] } },
  { id: 214, workOrderNo: "W/O-000214", workOrderDate: "2026-11-20T00:00:00.000Z", uD_Brands: null, quantity: 500, isClosed: true, currentAccountName: null, styleCard: null },
];

describe("Style / Sample / Work Order lists: List and Card views (browser)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let css; let js; let page = null;
  before(async () => { css = await compileAppCss(FRONTEND); });
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  const boot = async (href) => {
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "plm-templates-workspace.harness.tsx"), { stubs: STUBS });
    const data = { styles: STYLES, samples: SAMPLES, workOrders: WORK_ORDERS };
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="ws-root"></div><script>window.__db = ${JSON.stringify(data)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 30000, label: "workspace hydrated" });
    await page.evaluate(`window.__ws.open(${JSON.stringify(href)})`);
  };
  const shot = async (name) => { if (process.env.RV_SHOT_DIR) await page.screenshot(path.join(process.env.RV_SHOT_DIR, name)); };
  const thumbs = () => page.evaluate(`[...document.querySelectorAll('[data-record-thumb]')].map((t) => t.querySelector('img') ? 'img' : 'none')`);
  const cards = () => page.evaluate(`[...document.querySelectorAll('[data-record-card]')].map((c) => ({ code: c.dataset.recordCard, img: c.querySelector('img')?.getAttribute('src')?.slice(0, 22) ?? null, text: c.innerText.replace(/\\s+/g, ' ') }))`);
  const toCards = async () => {
    await page.click(`document.querySelector('[data-record-view="card"]')`);
    await page.waitFor(`document.querySelectorAll('[data-record-card]').length > 0`, { timeout: 10000, label: "cards" });
  };

  it("Style Cards: the List view has a Picture column; the Card view shows each style's picture and details", async () => {
    await boot(STYLE);
    await page.waitFor(`document.querySelectorAll('[data-record-thumb]').length === 3`, { timeout: 20000, label: "style list thumbs" });
    // The first IMAGE attachment is the picture (the PDF before it is skipped); a style without one shows the placeholder.
    assert.deepEqual(await thumbs(), ["img", "img", "none"]);
    const head = await page.evaluate(`[...document.querySelectorAll('thead th')].map((t) => t.textContent.trim())`);
    assert.deepEqual(head.slice(0, 7), ["Picture", "Style #", "Title", "Group", "Customer Style No", "Department", "Season"]);
    await shot("style-list.png");

    await toCards();
    const c = await cards();
    assert.deepEqual(c.map((x) => x.code), ["CA-00002", "4123", "FCR"]);
    assert.ok(c[0].img.startsWith("data:image/svg"), "first style card shows its picture");
    assert.match(c[0].text, /TS ML GSAVOIE/); assert.match(c[0].text, /Group\s*Knit/); assert.match(c[0].text, /Customer Style\s*22176/); assert.match(c[0].text, /Department\s*001/); assert.match(c[0].text, /Season\s*Winter 26/);
    assert.equal(c[2].img, null); assert.match(c[2].text, /No picture/); assert.match(c[2].text, /Department\s*—/);
    assert.equal(await page.evaluate(`!!document.querySelector('table')`), false, "the table is replaced by the cards");
    await shot("style-cards.png");

    // Clicking a card opens that style.
    await page.click(`document.querySelector('[data-record-card="4123"] .font-mono')`);
    await page.waitFor(`(window.__pushed || []).includes('/plm/style-cards/s2')`, { timeout: 5000, label: "open style s2" });
    // The choice is remembered for this screen.
    assert.equal(await page.evaluate(`localStorage.getItem('recordView:plm-style-cards')`), "card");
  });

  it("Sample Cards: picture from Pictures, else an image Document; Card view and List view toggle", async () => {
    await boot(SAMPLE);
    await page.waitFor(`document.querySelectorAll('[data-record-thumb]').length === 3`, { timeout: 20000, label: "sample list thumbs" });
    // Sorted by code, newest first: SMP-0003 (no picture), SMP-0002, SMP-0001.
    assert.deepEqual(await thumbs(), ["none", "img", "img"]);
    await toCards();
    const c = await cards();
    // List sorted by code descending (the screen's default sort).
    assert.deepEqual(c.map((x) => x.code), ["SMP-0003", "SMP-0002", "SMP-0001"]);
    const one = c.find((x) => x.code === "SMP-0001");
    assert.ok(one.img.startsWith("data:image/svg"));
    assert.match(one.text, /Sample Type\s*Proto/); assert.match(one.text, /Linked Style\s*CA-00002/); assert.match(one.text, /Department\s*001/);
    assert.ok(c.find((x) => x.code === "SMP-0002").img, "an image among the Documents is used when there is no Picture");
    assert.match(c.find((x) => x.code === "SMP-0003").text, /No picture/);
    await shot("sample-cards.png");

    // The card's ⋯ menu offers the same actions as the row (and does not open the record by itself).
    await page.click(`document.querySelector('[data-record-card="SMP-0001"] button')`);
    await page.waitFor(`[...document.querySelectorAll('[role="menuitem"]')].some((m) => m.textContent.includes('Update'))`, { timeout: 5000, label: "card actions" });
    const items = await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent.trim())`);
    assert.deepEqual(items, ["View", "Update", "Delete"]);
    assert.equal(await page.evaluate(`(window.__pushed || []).length`), 0, "opening the menu did not open the sample");
    await page.click(`[...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.includes('Update'))`);
    await page.waitFor(`(window.__ws.state().tabs.some((t) => t.href.includes('/plm/sample-cards?id=c1&mode=edit')) || (window.__pushed || []).some((h) => String(h).includes('/plm/sample-cards?id=c1&mode=edit')))`, { timeout: 5000, label: "update tab" });

    // Back to the List view.
    await page.click(`document.querySelector('[data-record-view="list"]')`);
    await page.waitFor(`document.querySelectorAll('[data-record-thumb]').length === 3 && !document.querySelector('[data-record-card]')`, { timeout: 5000, label: "list again" });
    assert.equal(await page.evaluate(`localStorage.getItem('recordView:plm-sample-cards')`), "list");
  });

  it("Work Orders: the linked Style's picture in the List and Card views; lookup mode keeps the plain list", async () => {
    await boot(WO);
    await page.waitFor(`document.querySelectorAll('[data-record-thumb]').length === 2`, { timeout: 20000, label: "work order thumbs" });
    assert.deepEqual(await thumbs(), ["img", "none"]);
    const rowText = await page.evaluate(`document.querySelector('[data-record-thumb]').closest('tr').innerText.replace(/\\s+/g, ' ')`);
    assert.match(rowText, /W\/O-000216/); assert.match(rowText, /CA-00002 · TS ML GSAVOIE/);
    await shot("work-order-list.png");

    await toCards();
    const c = await cards();
    assert.deepEqual(c.map((x) => x.code), ["W/O-000216", "W/O-000214"]);
    assert.ok(c[0].img.startsWith("data:image/svg"));
    assert.match(c[0].text, /CA-00002 · TS ML GSAVOIE/); assert.match(c[0].text, /Open/); assert.match(c[0].text, /Customer\s*Acme Ltd/); assert.match(c[0].text, /Brand\s*Extreme/); assert.match(c[0].text, /Quantity\s*1,200/);
    assert.match(c[1].text, /Closed/); assert.match(c[1].text, /No picture/); assert.match(c[1].text, /Customer\s*—/);
    await shot("work-order-cards.png");
    await page.click(`document.querySelector('[data-record-card="W/O-000214"] .font-mono')`);
    await page.waitFor(`(window.__ws.state().tabs.some((t) => t.href.includes('/legacy-erp/work-orders?id=214&mode=view')) || (window.__pushed || []).some((h) => String(h).includes('/legacy-erp/work-orders?id=214&mode=view')))`, { timeout: 5000, label: "open work order" });
  });

  it("Work Orders lookup mode: no view toggle, always the list (even when Card was chosen before)", async () => {
    await boot(`${WO}?mode=lookup&requestId=r1`);
    await page.evaluate(`localStorage.setItem('recordView:legacy-work-orders', 'card')`);
    await page.waitFor(`document.querySelectorAll('[data-record-thumb]').length === 2`, { timeout: 20000, label: "lookup list" });
    assert.equal(await page.evaluate(`!!document.querySelector('[data-record-view]')`), false);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-record-card]')`), false);
  });
});
