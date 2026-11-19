// Purchase Order line grid VAT, in a REAL browser (headless Chrome/Edge; see browser-harness.mjs) —
// the real purchase-order-line-grid.tsx against an in-memory API (no database). Checks: company
// default VAT on a new order's starter row and on Add Row; Planning-prefilled lines don't take it;
// opening a saved order writes nothing (no header-totals update); after a user change the header
// totals sent are Σ per-line base / VAT / gross by the shared rule (Inclusive VAT split out).
//   Run: npm run test:po-vat-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const line = (id, order, extra) => ({ id, itemOrderNo: order, itemType: 1, inventoryId: 71, quantity: 1, unitPrice: 100, vatRate: null, vatIncluded: 0, ...extra });
// A: 1 × 118 at 18% Inclusive; B: 2 × 100 at 5% Exclusive; C: 1 × 50, no VAT.
const A = line(1, 1, { unitPrice: 118, vatRate: 18, vatIncluded: 1, itemTotal: 118, netItemTotal: 118 });
const B = line(2, 2, { quantity: 2, unitPrice: 100, vatRate: 5, itemTotal: 200, netItemTotal: 210 });
const C = line(3, 3, { unitPrice: 50, itemTotal: 50, netItemTotal: 50 });
const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.legacyErpApi = loose({
      inventoryCards: loose({ list: () => out({ rows: [{ id: 71, inventoryCode: "YRN-071", inventoryName: "30/1 CVC R", stockOnHand: 3.2 }], total: 1 }) }),
    });
    exports.plmApi = loose({});
    exports.fetchAllPages = async (fetchPage) => { const r = await fetchPage({ page: 1, pageSize: 500 }); return (r && r.rows) || []; };
  `,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", name: "Tester" });`,
  "@/hooks/use-grid-udf": `exports.isUdfColumnKey = () => false;
    exports.useGridUdf = () => ({ fields: [], columnDefs: [], fieldForColumn: () => undefined, valueOf: () => undefined, setValue() {}, isMissing: () => false, dirty: false, validate: () => true, save: async () => true });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/purchase-orders";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    const toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") });
    exports.toast = toast; exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Purchase Order line grid VAT", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const rowsCount = () => page.evaluate(`document.querySelectorAll('#screen tbody tr').length`);
  const vat = (i) => page.evaluate(`(() => { const tr = [...document.querySelectorAll('#screen tbody tr')].at(${i}); const t = (c) => tr?.querySelector('[data-col="' + c + '"] span, span[data-col="' + c + '"]')?.textContent.trim() ?? null; return [t('vatType'), t('vatPct')]; })()`);
  const calls = (kind) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === '${kind}')`);
  const open = async (params, db, ready) => {
    await page.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; document.querySelector('#screen tbody')?.setAttribute('data-old', '1'); window.__open(${JSON.stringify(params)})`);
    await page.waitFor(`(() => { const tb = document.querySelector('#screen tbody'); return !!tb && !tb.hasAttribute('data-old') && (${ready}); })()`, { timeout: 10000, label: "grid loaded" });
  };
  const deleteRow = async (i) => {
    await page.click(`[...document.querySelectorAll('#screen tbody tr')].at(${i}).querySelector('[aria-label="Delete line"]')`);
    await page.waitFor(`[...document.querySelectorAll('[role=alertdialog] button')].some((b) => b.textContent.trim() === 'Delete')`, { label: "confirm" });
    await page.click(`[...document.querySelectorAll('[role=alertdialog] button')].find((b) => b.textContent.trim() === 'Delete')`);
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "po-vat.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = { lines: [] };</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("a new order's starter row and Add Row take the company default (Inclusive 18%); no default = Exclusive, none", async () => {
    await open({ orderId: null, defaults: { rate: "18", mode: 1 } }, { lines: [] }, `document.querySelectorAll('#screen tbody tr').length >= 1`);
    await page.waitFor(`/18/.test([...document.querySelectorAll('#screen tbody tr')].at(-1)?.textContent || '')`, { label: "default applied" });
    assert.deepEqual(await vat(-1), ["Inclusive", "18"]);
    const n = await rowsCount();
    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add Row')`);
    await page.waitFor(`document.querySelectorAll('#screen tbody tr').length === ${n + 1}`, { label: "row added" });
    assert.deepEqual(await vat(-1), ["Inclusive", "18"]);
    await open({ orderId: null, defaults: null }, { lines: [] }, `document.querySelectorAll('#screen tbody tr').length >= 1`);
    assert.equal((await vat(-1))[0], "Exclusive");
    assert.notEqual((await vat(-1))[1], "18");
  });

  it("Planning-prefilled lines don't take the default", async () => {
    const prefill = [{ inventoryId: 71, code: "YRN-071", name: "30/1 CVC R", quantity: 4, unitId: null, unit: "KG", colorCardId: null, color: "" }];
    await open({ orderId: null, defaults: { rate: "18", mode: 1 }, prefill }, { lines: [] }, `/YRN-071/.test(tb.textContent)`);
    assert.equal((await vat(0))[0], "Exclusive");
    assert.notEqual((await vat(0))[1], "18");
  });

  it("opening a saved order writes nothing (no header-totals update), even after the debounce", async () => {
    await open({ orderId: 5, defaults: { rate: "18", mode: 1 } }, { lines: [A, B, C] }, `document.querySelectorAll('#screen tbody tr').length === 3`);
    await page.sleep(1500);
    assert.deepEqual(await calls("update"), [], "no totals write on open");
    assert.deepEqual([await calls("updateItem"), await calls("createItem")], [[], []], "no line writes on open");
    assert.deepEqual(await vat(0), ["Inclusive", "18"], "saved Inclusive line unchanged");
    assert.equal((await vat(2))[0], "Exclusive", "saved line without VAT keeps none (default not applied)");
  });

  it("after a user change, header totals = Σ per-line base / VAT / gross: example B (300 / 28 / 328)", async () => {
    await open({ orderId: 5, defaults: null }, { lines: [A, B, C] }, `document.querySelectorAll('#screen tbody tr').length === 3`);
    await deleteRow(2); // remove C → A + B remain
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update')`, { timeout: 5000, label: "totals written after the edit" });
    assert.deepEqual((await calls("update")).at(-1), ["update", 5, { subTotal: 300, vatAmount: 28, grandTotal: 328 }]);
  });

  it("Line Amount (saved NetItemTotal) is the per-line rounded gross, equal to the header grand total", async () => {
    // 1 × 1.11111, VAT changed to 5% Exclusive: gross 1.1666655 → 1.1667 at 4 decimals (not unrounded).
    const D = line(4, 1, { unitPrice: 1.11111, vatRate: 18, itemTotal: 1.11111, netItemTotal: 1.3111098 });
    await open({ orderId: 7, defaults: null }, { lines: [D] }, `document.querySelectorAll('#screen tbody tr').length === 1`);
    await page.click(`document.querySelector('#screen tbody tr span[data-col="vatPct"]').parentElement`);
    await page.waitFor(`document.activeElement && document.activeElement.tagName === 'INPUT'`, { label: "VAT % editor" });
    await page.evaluate(`(() => { const i = document.activeElement; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '5'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.press("Enter");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateItem') && (window.__calls || []).some((c) => c[0] === 'update')`, { timeout: 5000, label: "line and totals saved" });
    assert.equal((await calls("updateItem")).at(-1)[2].netItemTotal, 1.1667);
    assert.deepEqual((await calls("update")).at(-1)[2], { subTotal: 1.1111, vatAmount: 0.0556, grandTotal: 1.1667 });
  });

  it("example A: one Inclusive 18% line of 118 → 100 / 18 / 118", async () => {
    await open({ orderId: 6, defaults: null }, { lines: [A, C] }, `document.querySelectorAll('#screen tbody tr').length === 2`);
    await deleteRow(1); // remove C → A remains
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update')`, { timeout: 5000, label: "totals written after the edit" });
    assert.deepEqual((await calls("update")).at(-1), ["update", 6, { subTotal: 100, vatAmount: 18, grandTotal: 118 }]);
  });

  it("Copy Line: the copy lands right below its original with its values, no received quantity, unsaved until Save", async () => {
    const src = line(1, 1, { quantity: 3, unitPrice: 100, vatRate: 5, receivedQuantity: 2 });
    await open({ orderId: 6, defaults: null }, { lines: [src, line(2, 2, { quantity: 7 })] }, `document.querySelectorAll('#screen tbody tr').length === 2`);
    const trs = `[...document.querySelectorAll('#screen tbody tr')]`;
    const cellText = (i, c) => page.evaluate(`${trs}[${i}].querySelector('[data-col="${c}"]')?.textContent.trim() ?? null`);
    await page.click(`${trs}[0].querySelector('[data-row-action="copy-line"]')`);
    await page.waitFor(`document.querySelectorAll('#screen tbody tr').length === 3`, { label: "copy inserted" });
    for (const c of ["code", "quantity", "rate", "vatPct", "vatType"]) assert.equal(await cellText(1, c), await cellText(0, c), `${c} copied`);
    assert.match(await cellText(1, "quantity"), /^3(.0+)?$/, "the copy shows the quantity");
    assert.notEqual(await cellText(2, "quantity"), await cellText(0, "quantity"), "the next line keeps its place");
    assert.equal((await calls("createItem")).length + (await calls("updateItem")).length, 0, "copying saves nothing");

    await page.evaluate(`window.__grid.savePending()`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { label: "copy saved" });
    const created = await calls("createItem");
    assert.equal(created.length, 1);
    const d = created[0][1];
    assert.deepEqual({ inv: d.inventoryId, q: d.quantity, v: d.vatRate }, { inv: 71, q: 3, v: 5 });
    assert.equal(d.receivedQuantity, undefined, "nothing has been received against the copy");
    assert.equal((await calls("updateItem")).length, 0, "the original line is not touched");
  });
});
