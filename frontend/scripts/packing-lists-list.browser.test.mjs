// Packing List list — selection mode in a REAL browser (headless Chrome/Edge; see browser-harness.mjs).
// The Packing List report's "Packing List" filter (Manage Reports) opens this screen with ?mode=lookup;
// double-click / Select must hand { id, code, name } back to that filter and close the tab, while the
// normal (non-lookup) screen keeps opening the Packing List on double-click. No database is used.
//   Run: npm run test:packing-lists-list-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const ROWS = [
  { id: 17, packagingNo: "PL-00017", packagingDate: "2026-02-14", workOrderNo: "W/O-4192", customerName: "Harness Customer", isApproved: 0 },
  { id: 18, packagingNo: "PL-00018", packagingDate: "2026-02-15", workOrderNo: "W/O-4193", customerName: "Harness Customer", isApproved: 1 },
];

const STUBS = {
  "@/lib/nexuscore-api": `
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.legacyErpApi = loose({
      packingLists: loose({ list: () => Promise.resolve({ rows: ${JSON.stringify(ROWS)}, total: ${ROWS.length}, page: 1, pageSize: 50, pageCount: 1 }) }),
      worklistFields: loose({ list: () => Promise.resolve([]) }),
    });
  `,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/packing-lists-list";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push("open:" + href);
    exports.replaceWorkspaceUrl = (_r, href) => (window.__nav = window.__nav || []).push("url:" + href);`,
  "@/lib/workspace/registry": `exports.resolveTabKey = (p) => p;`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/lib/store/workspace-store": `const s = { closeTab: (k) => (window.__nav = window.__nav || []).push("close:" + k), activateTab: (k) => (window.__nav = window.__nav || []).push("activate:" + k) };
    exports.useWorkspaceStore = (sel) => sel(s);`,
  "@/lib/store/workspace-lookup-store": `const s = { resolve: (id, sel) => (window.__resolved = window.__resolved || []).push([id, sel]) };
    exports.useWorkspaceLookupStore = (sel) => sel(s);`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => ({ tabKey: "/legacy-erp/packing-lists-list" });`,
  sonner: `const t = () => () => {}; exports.toast = Object.assign(t(), { success: t(), error: t(), info: t() }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Packing List list selection mode in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const row = (no) => `[...document.querySelectorAll('#screen tbody tr')].find((tr) => tr.textContent.includes(${JSON.stringify(no)}))`;
  const open = async (params) => {
    await page.evaluate(`document.querySelector('#screen tbody')?.setAttribute('data-old', '1'); window.__nav = []; window.__resolved = []; window.__open(${JSON.stringify(params)})`);
    await page.waitFor(`(() => { const tb = document.querySelector('#screen tbody'); return !!tb && !tb.hasAttribute('data-old') && /PL-00018/.test(tb.textContent); })()`, { timeout: 10000, label: "list loaded" });
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "packing-lists-list.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__params = {};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function' && /PL-00018/.test(document.querySelector('#screen tbody')?.textContent || '')`, { timeout: 20000, label: "list mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("selection mode: double-click returns the packing list (id + Packing No) and returns to the report", async () => {
    await open({ mode: "lookup", requestId: "req-7", returnTab: encodeURIComponent("/legacy-erp/reports/view?id=r1") });
    assert.match(await page.evaluate(`document.querySelector('#screen').textContent`), /Double-click a Packing List/);
    await page.evaluate(`(${row("PL-00017")}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__resolved`), [["req-7", { id: 17, code: "PL-00017", name: "PL-00017" }]]);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["close:/legacy-erp/packing-lists-list", "activate:/legacy-erp/reports/view", "url:/legacy-erp/reports/view?id=r1"]);
  });

  it("selection mode: the row menu offers Select; Close leaves without choosing", async () => {
    await open({ mode: "lookup", requestId: "req-8" });
    await page.click(row("PL-00018"), { button: "right" });
    await page.waitFor(`!!document.querySelector('[role=menu]')`);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role=menu] [role=menuitem]')].map((e) => e.textContent.trim())[0]`), "Select");
    await page.click(`[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim() === 'Select')`);
    assert.deepEqual(await page.evaluate(`window.__resolved`), [["req-8", { id: 18, code: "PL-00018", name: "PL-00018" }]]);
    await open({ mode: "lookup", requestId: "req-9" });
    await page.click(`[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Close')`);
    assert.deepEqual(await page.evaluate(`window.__resolved`), []);
    assert.equal((await page.evaluate(`window.__nav`))[0], "close:/legacy-erp/packing-lists-list");
  });

  it("normal mode is unchanged: double-click opens the Packing List; no Select, no Close", async () => {
    await open({});
    await page.evaluate(`(${row("PL-00017")}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["open:/legacy-erp/packing-lists?id=17&mode=view"]);
    assert.deepEqual(await page.evaluate(`window.__resolved`), []);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('#screen button')].some((b) => b.textContent.trim() === 'Close')`), false);
  });
});
