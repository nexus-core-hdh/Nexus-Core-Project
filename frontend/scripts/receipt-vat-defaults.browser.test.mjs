// Company default VAT on the receipt line grid, in a REAL browser (headless Chrome/Edge; see
// browser-harness.mjs). Mounts the real inventory-receipt-line-grid.tsx with the vatDefaults prop
// against in-memory APIs (no database). Checks: a new receipt's starter row and "Add Row" take the
// default; saved lines keep their own VAT; Pending-Orders-imported lines don't take it; no default =
// today's behaviour; the read-only VAT Amount / VAT Base columns are calculated; the totals use the
// shared VAT rule (an Inclusive line's VAT is split out of its amount).
//   Run: npm run test:receipt-vat-defaults-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const line = (id, order, extra) => ({ id, itemOrderNo: order, inventoryId: 71, quantity: 20, unitPrice: 600, explanation: `line ${order}`, ...extra });
const DB = { lines: [line(1, 1, { vatRate: 5, vatIncluded: 0 }), line(2, 2, { vatRate: null, vatIncluded: 0 }), line(3, 3, { vatRate: 18, vatIncluded: 1 })] };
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
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/inventory-receipts";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    const toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") });
    exports.toast = toast; exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Receipt line grid: company default VAT and calculated VAT", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  // VAT cells of a row: by its explanation ("line N"), or the n-th row from the end for blank rows.
  const rowExpr = (sel) => (typeof sel === "number" ? `[...document.querySelectorAll('#screen tbody tr')].at(${sel})` : `[...document.querySelectorAll('#screen tbody tr')].find((tr) => tr.textContent.includes('${sel}'))`);
  const cell = (sel, col) => page.evaluate(`(${rowExpr(sel)})?.querySelector('[data-col="${col}"]')?.textContent.trim() ?? null`);
  const vat = async (sel) => [await cell(sel, "vatIE"), await cell(sel, "vatPct")];
  const rows = () => page.evaluate(`document.querySelectorAll('#screen tbody tr').length`);
  const open = async (params, ready) => {
    await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__totals = null; document.querySelector('#screen tbody')?.setAttribute('data-old', '1'); window.__open(${JSON.stringify(params)})`);
    await page.waitFor(`(() => { const tb = document.querySelector('#screen tbody'); return !!tb && !tb.hasAttribute('data-old') && (${ready}); })()`, { timeout: 10000, label: "grid loaded" });
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "receipt-vat-defaults.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("a new receipt's starter row takes the company default (Inclusive 18%)", async () => {
    await open({ receiptId: null, defaults: { rate: "18", mode: 1 } }, `document.querySelectorAll('#screen tbody tr').length >= 1`);
    await page.waitFor(`(${rowExpr(-1)})?.querySelector('[data-col="vatPct"]')?.textContent.trim() === '18'`, { label: "default applied" });
    assert.deepEqual(await vat(-1), ["Inclusive", "18"]);
  });

  it("no default set: the starter row stays Exclusive with no rate (today's behaviour)", async () => {
    await open({ receiptId: null, defaults: null }, `document.querySelectorAll('#screen tbody tr').length >= 1`);
    assert.deepEqual(await vat(-1), ["Exclusive", "—"]);
  });

  it("saved lines keep their own VAT; Add Row takes the default", async () => {
    await open({ receiptId: 1, defaults: { rate: "18", mode: 1 } }, `/line 3/.test(tb.textContent)`);
    assert.deepEqual(await vat("line 1"), ["Exclusive", "5"]);
    assert.deepEqual(await vat("line 2"), ["Exclusive", "—"], "a saved line with no rate is not given the default");
    assert.deepEqual(await vat("line 3"), ["Inclusive", "18"]);
    const before = await rows();
    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add Row')`);
    await page.waitFor(`document.querySelectorAll('#screen tbody tr').length === ${before + 1}`, { label: "row added" });
    assert.deepEqual(await vat(-1), ["Inclusive", "18"]);
  });

  it("Pending-Orders-imported lines keep their source VAT (none), only the new blank row gets the default", async () => {
    await open({ receiptId: null, defaults: { rate: "5", mode: 0 } }, `document.querySelectorAll('#screen tbody tr').length >= 1`);
    await page.evaluate(`window.__grid.current.importLines([{ inventoryId: 71, code: "YRN-071", name: "30/1 CVC R", quantity: 3, unitId: null, unit: "KG", unitPrice: 100, orderReceiptItemId: 501, poReceiptNo: "PO-9", colorCardId: null, manufacturingOrderId: null, variants: [] }])`);
    await page.waitFor(`/YRN-071/.test(document.querySelector('#screen tbody').textContent)`, { label: "imported" });
    assert.deepEqual(await vat("YRN-071"), ["Exclusive", "—"], "imported line: no default");
    assert.deepEqual(await vat(-1), ["Exclusive", "5"], "trailing manual row: default");
  });

  it("VAT Amount / VAT Base are calculated per line; totals split Inclusive VAT out of the amount", async () => {
    await open({ receiptId: 1, defaults: null }, `/line 3/.test(tb.textContent)`);
    // line 1: 20 × 600 = 12,000 at 5% Exclusive → VAT 600, base 12,000.
    assert.deepEqual([await cell("line 1", "vatAmount"), await cell("line 1", "vatBase")], ["600", "12,000"]);
    // line 3: 12,000 Inclusive 18% → VAT 1,830.5085, base 10,169.4915.
    assert.deepEqual([await cell("line 3", "vatAmount"), await cell("line 3", "vatBase")], ["1,830.5085", "10,169.4915"]);
    await page.waitFor(`window.__totals && window.__totals.items === 3`, { label: "totals" });
    const t = await page.evaluate(`window.__totals`);
    assert.deepEqual([t.subTotal, t.vatTotal, t.grandTotal], [34169.4915, 2430.5085, 36600], "Σ base / Σ VAT / Σ gross");
  });

  it("Copy Line: a Pending-Orders line copies right below it as a manual line — values kept, PO link and saved variants not; saved only by Save", async () => {
    const db = { lines: [
      line(1, 1, { vatRate: 5, vatIncluded: 0, orderReceiptItemId: 501, variants: [{ id: 77, inventoryVariantId: 3, quantity: 20 }] }),
      line(2, 2, { vatRate: null, vatIncluded: 0 }),
    ] };
    await page.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__totals = null; document.querySelector('#screen tbody')?.setAttribute('data-old', '1'); window.__open({ receiptId: 1, defaults: null })`);
    await page.waitFor(`(() => { const tb = document.querySelector('#screen tbody'); return !!tb && !tb.hasAttribute('data-old') && /line 2/.test(tb.textContent); })()`, { timeout: 10000, label: "grid loaded" });
    const n = await rows();
    const firstCells = `[...document.querySelectorAll('#screen tbody tr')]`;
    await page.click(`${firstCells}[0].querySelector('[data-row-action="copy-line"]')`);
    await page.waitFor(`document.querySelectorAll('#screen tbody tr').length === ${n + 1}`, { label: "copy inserted" });
    const texts = await page.evaluate(`${firstCells}.slice(0, 3).map((tr) => tr.querySelector('[data-col="explanation"]')?.textContent.trim())`);
    assert.deepEqual(texts, ["line 1", "line 1", "line 2"], "the copy is right below its original");
    assert.deepEqual([await page.evaluate(`${firstCells}[1].querySelector('[data-col="vatPct"]').textContent.trim()`)], ["5"]);
    await page.waitFor(`window.__totals && window.__totals.items === 3`, { label: "totals include the copy" });
    assert.equal((await page.evaluate(`(window.__calls || []).filter((c) => c[0] !== 'listItems')`)).length, 0, "copying saves nothing");

    await page.evaluate(`window.__grid.current.savePending()`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { label: "copy saved" });
    const created = await page.evaluate(`window.__calls.filter((c) => c[0] === 'createItem')`);
    assert.equal(created.length, 1);
    const d = created[0][1];
    assert.deepEqual({ inv: d.inventoryId, q: d.quantity, p: d.unitPrice, v: d.vatRate, e: d.explanation }, { inv: 71, q: 20, p: 600, v: 5, e: "line 1" });
    assert.equal(d.orderReceiptItemId, undefined, "the copy does not receive the same PO line again");
    assert.equal(d.purchaseReceiptItemId, undefined);
    assert.equal((await page.evaluate(`window.__calls.filter((c) => c[0] === 'updateItem')`)).length, 0, "the original line is not touched");
  });
});
