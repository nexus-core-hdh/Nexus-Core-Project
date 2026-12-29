// Requirements screen shows the BOM "Select Size" sizes (fabric-yarn-requirements/page.tsx), in a
// REAL browser against stubbed server answers — no backend. Checks: the Sizes column lists the sizes
// a row was charged for ("All Sizes" when none); Applicable Qty names them; Consumption of a per-size
// line is read-only ("Per size"); the Production Quantities strip lists Will-Be-Cut by size.
//   Run: node --test scripts/requirements-sizes.browser.test.mjs
//   REQ_SHOT_DIR=<folder> also loads the app CSS and writes a screenshot there (manual review).
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const row = (id, extra) => ({
  id, lineId: `${id}::line`, inventoryId: 3, inventoryCode: "TRIM-00003", inventoryName: "sweeing thread 50/3", process: null, variant1: "", variant2: null,
  colorCardId: null, colorCode: null, colorName: null, requirementUnit: { id: 1, code: "cone", name: "Cone" }, consumption: 1, applicableQuantity: 0,
  matchedColor: null, quantity: 0, isSaved: true, savedRecordId: id, sharedLineCount: 1, sizeBreakdown: null, ...extra,
});
const REQ = {
  saved: [
    row(11, { applicableQuantity: 1116, quantity: 1116, sizeBreakdown: [{ size: "3Y", quantity: 1, consumption: 1, willBeCut: 1116, onWorkOrder: true }] }),
    row(12, { inventoryId: 4, inventoryCode: "TRIM-00004", inventoryName: "main label", consumption: 1, applicableQuantity: 11876, quantity: 11876 }),
  ],
  mfg: { hasAny: true, total: 11876, extraCuttingPercent: 8, byColor: [{ color: "dark denim", quantity: 11876 }], bySize: [{ size: "3Y", quantity: 1116 }, { size: "4Y", quantity: 1484 }, { size: "5Y", quantity: 1532 }] },
};

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.legacyErpApi = loose({
      workOrders: loose({
        get: () => out({ id: 249, workOrderNo: "W/O-000216", styleCardId: null }),
        requirements: loose({
          getSaved: (_id, type) => ((window.__types = window.__types || []).push(type), out(window.__req.saved)),
          hasHistory: () => out(true),
          getTransactions: () => out([]),
          getManufacturingQuantity: () => out(window.__req.mfg),
          getMappingWarnings: () => out([]),
          getBomSource: () => out({ tab: "trim", lineType: "trim", source: "style-card", styleNumber: "SC-2026-8611", inSync: true, differences: [] }),
          getLockStatus: () => out({ locked: false, canLock: true, canUnlock: true }),
          addManual: (_id, type, body) => ((window.__manual = window.__manual || []).push({ type, body }), out({ id: 99 })),
          updateManual: (_id, type, recordId, body) => ((window.__manual = window.__manual || []).push({ type, recordId, body }), out({ id: recordId })),
        }),
      }),
      trimInventoryCards: loose({ list: () => out([{ id: 7, inventoryCode: "BTN-1", inventoryName: "Button 18L" }]) }),
    });
    exports.plmApi = loose({});
    exports.fetchAllPages = async () => [];`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", name: "Tester" }); exports.getAuthToken = () => "t";`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/fabric-yarn-requirements"; exports.useSelectedLayoutSegments = () => null;`,
  "@/hooks/use-workspace-search-params": `const p = new URLSearchParams(window.__reqQuery || "type=trim&id=249"); exports.useWorkspaceSearchParams = () => p;`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => null;`,
  "@/lib/store/workspace-store": `const s = { closeTab() {}, tabs: [], activeKey: null }; exports.useWorkspaceStore = (sel) => (sel ? sel(s) : s);`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = (t) => { window.__title = t; };`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;
const pageHtml = (css, js, query) => `<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__req = ${JSON.stringify(REQ)}; window.__reqQuery = ${JSON.stringify(query)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`;

describe("Requirements screen: Select Size sizes", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => {
    const css = process.env.REQ_SHOT_DIR ? await compileAppCss(FRONTEND) : "";
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "requirements-sizes.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__req = ${JSON.stringify(REQ)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1450, height: 900 });
    await page.waitFor(`document.querySelectorAll('[data-req-sizes]').length === 2`, { timeout: 20000, label: "requirements loaded" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("the Sizes column lists the charged sizes, or All Sizes; Applicable Qty names them", async () => {
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-req-sizes]')].map((s) => s.textContent.trim())`), ["3Y", "All Sizes"]);
    const title = await page.evaluate(`document.querySelector('[data-req-sizes]').title`);
    assert.match(title, /3Y: 1 × 1,116 = 1,116/);
    const text = await page.evaluate(`document.body.innerText`);
    assert.match(text, /All Colors · 3Y/);
    if (process.env.REQ_SHOT_DIR) await page.screenshot(path.join(process.env.REQ_SHOT_DIR, "requirements-sizes.png"));
  });

  it("a per-size line's Consumption is read-only; the other stays editable", async () => {
    const text = await page.evaluate(`document.body.innerText`);
    assert.match(text, /Per size/);
    assert.equal(await page.evaluate(`document.querySelectorAll('#screen input[type=number]').length`), 1, "only the every-size line has a Consumption input");
  });

  it("Production Quantities lists Will-Be-Cut by size", async () => {
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-mfg-sizes] span.rounded-full')].map((c) => c.textContent.trim())`), ["3Y: 1,116", "4Y: 1,484", "5Y: 1,532"]);
  });
});

// Manual requirement rows (2026-12-29): "Add Requirement" adds any item by hand, sizes take a direct quantity each
// (row = their sum); a manual row shows "Manual", "—" for Consumption / Applicable Qty, its sizes, and can be edited.
describe("Requirements screen: manual requirement rows", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let p;
  const manualReq = { ...REQ, saved: [...REQ.saved, row(13, {
    lineId: null, inventoryId: 7, inventoryCode: "BTN-1", inventoryName: "Button 18L", consumption: null, applicableQuantity: null, quantity: 320,
    requirementUnit: { id: 2, code: "PCS", name: "Pieces" }, isManual: true, manualSizes: [{ size: "3Y", quantity: 120 }, { size: "4Y", quantity: 200 }],
    sizeBreakdown: [{ size: "3Y", quantity: 120, consumption: 120, willBeCut: 1, onWorkOrder: true }, { size: "4Y", quantity: 200, consumption: 200, willBeCut: 1, onWorkOrder: true }],
  })] };
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "requirements-sizes.harness.tsx"), { stubs: STUBS });
    p = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__req = ${JSON.stringify(manualReq)}; window.__reqQuery = "type=trim&id=249";</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1450, height: 900 });
    await p.waitFor(`document.querySelectorAll('[data-req-sizes]').length === 3`, { timeout: 20000, label: "requirements with a manual row" });
  });
  after(async () => {
    if (p) { if (p.consoleErrors.length) console.log("page errors:", p.consoleErrors); await p.close(); }
  });

  it("a manual row: Manual badge, its sizes with their own quantities, no Consumption input", async () => {
    assert.equal(await p.evaluate(`document.querySelectorAll('[data-manual-badge]').length`), 1);
    const sizes = await p.evaluate(`[...document.querySelectorAll('[data-req-sizes]')].map((s) => [s.textContent.trim(), s.title])`);
    assert.deepEqual(sizes[2], ["3Y, 4Y", "3Y: 120\n4Y: 200"]);
    assert.equal(await p.evaluate(`document.querySelectorAll('#screen input[type=number]').length`), 1, "only the every-size BOM line has a Consumption input");
  });

  it("Add Requirement: item + per-size quantities → their sum, sent as sizes", async () => {
    await p.click(`document.querySelector('[data-add-requirement]')`);
    await p.waitFor(`!!document.querySelector('[data-manual-requirement-dialog]')`, { label: "dialog" });
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('[data-manual-sizes] tbody td:first-child')].map((t) => t.textContent)`), ["3Y", "4Y", "5Y"], "the Work Order's sizes");
    // Saving without an item is refused.
    await p.click(`document.querySelector('[data-manual-save]')`);
    await p.waitFor(`(window.__toasts || []).some(([k, m]) => k === 'error' && /Choose the item/.test(m))`, { label: "item required" });
    await p.click(`document.querySelector('[data-manual-item]')`);
    await p.waitFor(`[...document.querySelectorAll('[role="dialog"] *')].some((e) => e.children.length === 0 && e.textContent.trim() === 'BTN-1')`, { label: "item lookup" });
    await p.click(`[...document.querySelectorAll('[role="dialog"] *')].find((e) => e.children.length === 0 && e.textContent.trim() === 'BTN-1')`);
    await p.waitFor(`/BTN-1/.test(document.querySelector('[data-manual-item]')?.textContent ?? '')`, { label: "item chosen" });
    const typeIn = (label, v) => p.evaluate(`(() => { const el = document.querySelector('[aria-label="${label}"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '${v}'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await typeIn("Requirement of size 3Y", "5");
    await typeIn("Requirement of size 5Y", "7.5");
    await p.waitFor(`document.querySelector('[aria-label="Requirement quantity"]').value === '12.5' && document.querySelector('[aria-label="Requirement quantity"]').disabled`, { label: "sum of sizes" });
    await p.click(`document.querySelector('[data-manual-save]')`);
    await p.waitFor(`(window.__manual || []).length === 1`, { label: "saved" });
    assert.deepEqual(await p.evaluate(`window.__manual[0]`), { type: "trim", body: { inventoryId: 7, colorCardId: null, sizes: [{ size: "3Y", quantity: 5 }, { size: "5Y", quantity: 7.5 }], quantity: null } });
  });
});

// Ornament Requirements (2026-12-23): the same screen, ?type=ornament — its own title and its own type on every call.
describe("Requirements screen: Ornament", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let orn;
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "requirements-sizes.harness.tsx"), { stubs: STUBS });
    orn = await openPage(pageHtml("", js, "type=ornament&id=249"), { width: 1450, height: 900 });
    await orn.waitFor(`document.querySelectorAll('[data-req-sizes]').length === 2`, { timeout: 20000, label: "ornament requirements loaded" });
  });
  after(async () => { await orn?.close(); });
  it("opens as Ornament Requirements and asks the server for type=ornament", async () => {
    assert.equal(await orn.evaluate(`window.__title`), "Ornament Requirements - W/O-000216");
    assert.deepEqual([...new Set(await orn.evaluate(`window.__types`))], ["ornament"]);
    assert.deepEqual(await orn.evaluate(`[...document.querySelectorAll('[data-req-sizes]')].map((s) => s.textContent.trim())`), ["3Y", "All Sizes"]);
  });
});
