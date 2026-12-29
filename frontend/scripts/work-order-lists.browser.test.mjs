// Work Order filter on the Purchase Orders / Subcontract Orders / Subcontract Receipts / Inventory (Purchase) Receipts
// lists (components/legacy-erp/work-order-link-filter.tsx; Task Center → Materials & Subcontract links ?wo=&woNo=):
// the REAL list screens, the API stubbed and recorded. Run: npm run test:work-order-lists-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = { rows: [{ id: 1, receiptNo: "R-1", receiptDate: "2026-12-01", documentNo: "D-1" }], total: 1, page: 1, pageSize: 25, pageCount: 1 };

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(c);
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    const PAGE = ${JSON.stringify(PAGE)};
    exports.legacyErpApi = loose({
      purchaseOrders: loose({ list: (search, status, paging, workOrderId) => { log(["purchaseOrders", search ?? null, workOrderId ?? null]); return out(PAGE); } }),
      orders: (t) => loose({ list: (search, status, paging, workOrderId) => { log(["orders:" + t, search ?? null, workOrderId ?? null]); return out(PAGE); } }),
      receipts: (t) => loose({ list: (search, sub, paging, workOrderId) => { log(["receipts:" + t, search ?? null, workOrderId ?? null]); return out(PAGE); } }),
      inventoryReceipts: loose({ list: (search, paging, workOrderId) => { log(["inventoryReceipts", search ?? null, workOrderId ?? null]); return out(PAGE); } }),
    });
    exports.approvalConfigApi = { list: () => out([]) };
    exports.plmApi = loose({}); exports.customFieldsApi = loose({}); exports.fetchAllPages = async () => [];
  `,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    const deep = () => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : deep()), apply: () => Promise.resolve([]) });
    exports.api = deep(); exports.uploadApi = deep(); exports.API_BASE_URL = "/api/v1";`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", name: "Tester" }); exports.getAuthToken = () => "t";`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null), toString: () => new URLSearchParams(p).toString() }; };`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = () => {};`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => null;`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/x"; exports.useSearchParams = () => new URLSearchParams();`,
  "next/navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/x"; exports.useSearchParams = () => new URLSearchParams(); exports.useParams = () => ({});`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);
    exports.openListTab = (_r, href) => (window.__nav = window.__nav || []).push("list:" + href); exports.replaceWorkspaceUrl = () => {};`,
  "next/link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "next/image": `const React = require("react"); module.exports = (p) => React.createElement("img", { src: p.src, alt: p.alt }); module.exports.default = module.exports;`,
  "@/components/app-link": `const React = require("react"); module.exports = React.forwardRef(({ href, children, prefetch, ...p }, ref) => React.createElement("a", { ...p, ref, href: typeof href === "string" ? href : "#" }, children)); module.exports.default = module.exports;`,
  "@/components/reports/open-document-report": `exports.openDocumentReport = async () => {};`,
  "@/components/legacy-erp/yarn-requirement-report": `exports.materialRequirementActions = () => [];`,
  "@/lib/store/workspace-store": `const s = { tabs: [], activeKey: null, updateTabHref() {}, setTabTitle() {}, openTab() {}, closeTab() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceStore = use;`,
  "@/lib/store/workspace-lookup-store": `const s = { requests: {}, resolve() {}, cancel() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceLookupStore = use;`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Number(v), format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false }; exports.useDecimalParameters = () => api;`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") }); exports.Toaster = () => null;`,
};

const CASES = [
  ["purchase-orders", {}, "purchaseOrders"],
  ["subcontract-orders", {}, "orders:3"],
  ["subcontract-receipts", {}, "receipts:11,12,134,133"],
  ["inventory-receipts", { receiptType: "2" }, "inventoryReceipts"],
];

describe("Work Order filter on order / receipt lists (browser, StrictMode)", { skip: !findBrowser() && "no Chrome / Edge found" }, () => {
  let page;
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "work-order-lists.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1400, height: 900 });
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (page) { const errors = page.consoleErrors; await page.close(); assert.deepEqual(errors, [], "no page errors"); } });
  const calls = () => page.evaluate(`window.__calls || []`);
  const open = async (name, params) => {
    const gen = await page.evaluate(`window.__open(${JSON.stringify(name)}, ${JSON.stringify(params)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && (window.__calls || []).length > 0`, { timeout: 15000, label: name + " loaded" });
    await page.sleep(100);
  };

  for (const [name, extra, api] of CASES) {
    it(`${name}: ?wo= lists only that Work Order (chip shown); removing the chip lists everything; no link = unchanged`, async () => {
      await open(name, { ...extra, wo: "238", woNo: "W/O-000211" });
      assert.ok((await calls()).length >= 1);
      for (const c of await calls()) assert.deepEqual([c[0], c[2]], [api, 238], "every load is filtered");
      assert.equal(await page.evaluate(`document.querySelector('[data-work-order-filter]')?.textContent.trim()`), "Work OrderW/O-000211");
      await page.evaluate(`window.__calls = []`);
      await page.click(`document.querySelector('[aria-label="Remove Work Order filter"]')`);
      await page.waitFor(`(window.__calls || []).length > 0`, { label: "reloaded" });
      assert.deepEqual((await calls()).map((c) => [c[0], c[2]]), [[api, null]]);
      assert.equal(await page.evaluate(`!!document.querySelector('[data-work-order-filter]')`), false);
      await open(name, { ...extra });
      for (const c of await calls()) assert.deepEqual([c[0], c[2]], [api, null]);
      assert.equal(await page.evaluate(`!!document.querySelector('[data-work-order-filter]')`), false);
    });
  }
});
