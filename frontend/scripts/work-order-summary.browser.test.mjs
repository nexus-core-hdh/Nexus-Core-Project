// Work Orders list → right-click → Order Summary, in the REAL list page (headless Chrome/Edge, React
// StrictMode as `next dev`). The backend is a fake (window.__rows) and the report opener is replaced by
// a recorder, so the test sees exactly which Work Order the action would open the "Order Summary"
// report for. Covers: the action exists next to the existing ones (unchanged), it opens the report for
// the RIGHT-CLICKED row (not the previously selected one), and nothing is written.
// Run: node --test scripts/work-order-summary.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();
const ROWS = [
  { id: 249, workOrderNo: "W/O-000216", styleCode: "SC-2026-8611", customerName: "Creative" },
  { id: 250, workOrderNo: "W/O-000217", styleCode: "SC-2026-8612", customerName: "Creative" },
  { id: 251, workOrderNo: "W/O-000218", styleCode: "SC-2026-8613", customerName: "Other" },
];

const API_STUB = String.raw`
const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(w); };
const known = {
  "legacyErpApi.workOrders.list": () => out(window.__rows),
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => {
    if (known[p]) return known[p](...args);
    if (/\.(create|update|upsert|remove|delete|save|post|put|patch)/i.test(p)) write(p);
    return out([]);
  },
});
exports.legacyErpApi = deep("legacyErpApi"); exports.plmApi = deep("plmApi"); exports.api = deep("api");
exports.costingSheetLabel = () => ""; exports.fetchAllPages = async () => [];
exports.ORDER_FORM_REPORT = { dataSource: "work-order-order-form", workOrderField: "workOrderId" };
exports.ORDER_SUMMARY_REPORT = { dataSource: "work-order-summary", workOrderField: "workOrderId", reportName: "Order Summary" };
`;
const link = `const React = require("react"); exports.__esModule = true; exports.default = (p) => React.createElement("a", { href: String(p.href) }, p.children);`;
const STUBS = {
  "@/lib/nexuscore-api": API_STUB,
  // The report opener records what it would open (the real one lists the company's reports and opens the view).
  "@/components/reports/open-document-report": `exports.openDocumentReport = async (_router, target, record) => { (window.__opened = window.__opened || []).push({ target, record }); };`,
  "@/components/legacy-erp/yarn-requirement-report": `exports.materialRequirementActions = () => [];`,
  "@/lib/store/workspace-store": `const s = { tabs: [], activeKey: null, updateTabHref() {}, setTabTitle() {}, openTab() {}, closeTab() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceStore = use;`,
  "@/lib/store/workspace-lookup-store": `const s = { requests: {}, resolve() {}, cancel() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceLookupStore = use;`,
  "next/link": link, "@/components/app-link": link,
  "next/navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {}, prefetch() {} }); exports.usePathname = () => "/legacy-erp/work-orders-list"; exports.useSearchParams = () => new URLSearchParams(""); exports.useParams = () => ({});`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/work-orders-list";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => { (window.__navigated = window.__navigated || []).push(href); }; exports.replaceWorkspaceUrl = () => {};`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => ({ get: () => null, toString: () => "" });`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => null;`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = () => {};`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Number(v), format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false }; exports.useDecimalParameters = () => api;`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({}), updateCurrentSettings: async () => ({}) }; exports.API_BASE_URL = "/api/v1";`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};
const { builtinModules } = await import("node:module");
for (const m of builtinModules) if (!m.startsWith("_") && !(m in STUBS)) STUBS[m] = `module.exports = {};`;
for (const m of ["bufferutil", "utf-8-validate", "ws", "canvas", "encoding", "./styles/index.css"]) STUBS[m] = `module.exports = {};`;

const pages = [];
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
const rowEl = (no) => `[...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(no)}))`;
const menuItem = (label) => `[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === ${JSON.stringify(label)})`;
const menuLabels = (page) => page.evaluate(`[...document.querySelectorAll('[role=menu] > [role=menuitem]')].map((m) => m.textContent.trim())`);
const closeMenu = (page) => page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), 1`);

describe("Work Orders list → Order Summary (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let page;

  it("the right-click menu offers Order Summary next to the existing actions (unchanged)", async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "work-orders-list.harness.tsx"), { stubs: STUBS });
    const css = await compileAppCss(FRONTEND);
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__rows = ${JSON.stringify(ROWS)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1400, height: 900 });
    pages.push(page);
    await page.waitFor(`!!${rowEl("W/O-000218")}`, { timeout: 60000, label: "rows" });
    await page.click(rowEl("W/O-000216"), { button: "right" });
    await page.waitFor(`!!${menuItem("Order Summary")}`, { label: "context menu" });
    assert.deepEqual(await menuLabels(page), ["View", "Update", "Order Summary", "Print", "Delete"]);
    await closeMenu(page);
  });

  it("opens the Order Summary report for exactly the right-clicked Work Order — not the previously selected one", async () => {
    await page.click(rowEl("W/O-000216")); // select row 1 first
    await page.sleep(200);
    await page.click(rowEl("W/O-000218"), { button: "right" });
    await page.waitFor(`!!${menuItem("Order Summary")}`, { label: "context menu" });
    await page.click(menuItem("Order Summary"));
    await page.waitFor(`(window.__opened || []).length === 1`, { label: "report opened" });
    const [opened] = await page.evaluate(`window.__opened`);
    assert.deepEqual(opened.target, { dataSource: "work-order-summary", field: "workOrderId", reportName: "Order Summary", sourceLabel: "Work Order — Order Summary" });
    assert.deepEqual(opened.record, { id: 251, label: "W/O-000218" }, "the right-clicked row's own id");
    assert.deepEqual(await page.evaluate(`window.__writes || []`), [], "nothing is written");
  });

  it("the existing actions still work (Print → Order Form opens the Order Form for that row)", async () => {
    await page.click(rowEl("W/O-000217"), { button: "right" });
    await page.waitFor(`!!${menuItem("Print")}`, { label: "context menu" });
    await page.click(menuItem("Print"));
    await page.waitFor(`!!${menuItem("Order Form")}`, { label: "print submenu" });
    await page.click(menuItem("Order Form"));
    await page.waitFor(`(window.__opened || []).length === 2`, { label: "order form opened" });
    const opened = (await page.evaluate(`window.__opened`))[1];
    assert.equal(opened.target.dataSource, "work-order-order-form");
    assert.deepEqual(opened.record, { id: 250, label: "W/O-000217" });
  });
});
