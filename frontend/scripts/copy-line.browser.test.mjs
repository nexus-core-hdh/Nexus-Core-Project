// Copy Line (components/shared/copy-line-button.tsx) on the Finance document line grids — the shared
// LineItemsTable (Sales Invoice, Inventory Receipt, …) and Sales Tax Invoice's own table — mounted as the
// real screens on their in-browser mock stores (fixtures/receipt-grid-scroll.harness.tsx). Nothing is saved.
// Run: node --test scripts/copy-line.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();

const STUBS = {
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp"; exports.useSelectedLayoutSegments = () => null;`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/workspace/registry": `exports.isWorkspaceRoute = () => false; exports.findRecordRoute = () => null; exports.isNewRecordPath = () => false; exports.findWorkspaceModule = () => undefined;`,
  "@/hooks/use-record-tab-sync": `exports.useRecordTabSync = () => {};`,
  "@/components/layout/workspace/workspace-content-stack": `exports.WorkspaceContentStack = () => null;`,
};

describe("Copy Line on Finance line grids", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  const open = async (screen) => {
    if (lp) await lp.close();
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "receipt-grid-scroll.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__screen = ${JSON.stringify(screen)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`window.__ready && document.querySelectorAll('#screen table tbody tr').length > 0`, { timeout: 20000, label: `${screen} mounted` });
  };
  after(async () => { if (lp) await lp.close(); });
  // The line grid = the table whose rows carry Delete buttons.
  const ROWS = `[...document.querySelector('#screen table:has(tbody tr button[title="Delete"], tbody tr button[title="Remove line"])').tBodies[0].rows]`;
  const values = () => lp.evaluate(`${ROWS}.map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value))`);
  const cellsText = (n) => lp.evaluate(`[...${ROWS}[${n}].cells].slice(1).map((td) => td.textContent.trim())`);
  const type = (row, col, value) => lp.evaluate(`(() => {
    const input = ${ROWS}[${row}].querySelectorAll('input')[${col}];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(String(value))});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  const copy = (row) => lp.evaluate(`${ROWS}[${row}].querySelector('[data-row-action="copy-line"]').click()`);
  const del = (row) => lp.evaluate(`${ROWS}[${row}].querySelector('button[title="Delete"], button[title="Remove line"]').click()`);
  const frame = () => lp.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const addLine = async () => { await lp.evaluate(`[...document.querySelectorAll('#screen button')].find((b) => /^\\s*Add (Line|Row)/.test(b.textContent)).click()`); await frame(); };

  it("Sales Invoice (shared LineItemsTable): the copy lands right below its original with every value; Copy sits beside Delete", async () => {
    await open("sales-invoices");
    // Line 1 filled; line 2 a different item.
    for (const [c, v] of [[0, "ITM-1"], [1, "Widget"], [2, 5], [3, 100], [4, 10], [5, 17]]) await type(0, c, v);
    await addLine();
    await type(1, 0, "ITM-2");
    await frame();
    assert.deepEqual(await lp.evaluate(`${ROWS}.map((tr) => tr.querySelector('[data-row-action="copy-line"]')?.title)`), ["Copy Line", "Copy Line"]);
    await copy(0);
    await frame();
    const v = await values();
    assert.equal(v.length, 3);
    assert.deepEqual(v[1], v[0], "the copy carries every value of the original");
    assert.deepEqual(v[0].slice(0, 2), ["ITM-1", "Widget"]);
    assert.equal(v[2][0], "ITM-2", "rows after the original keep their order");
    assert.deepEqual(await cellsText(1), await cellsText(0), "same computed Amount (cells after the line-number column)");
  });

  it("the copy is independent: editing or deleting it never changes the original", async () => {
    await type(1, 2, 9); // the copy's Qty
    await frame();
    let v = await values();
    assert.equal(v[0][2], "5", "original Qty unchanged");
    assert.equal(v[1][2], "9");
    await del(1); // delete the copy
    await frame();
    v = await values();
    assert.deepEqual(v.map((r) => r[0]), ["ITM-1", "ITM-2"]);
    assert.equal(v[0][2], "5");
  });

  it("a row with empty fields copies as an empty row; nothing is saved by copying", async () => {
    await addLine(); // a blank 3rd line
    await copy(2);
    await frame();
    const v = await values();
    assert.equal(v.length, 4);
    assert.deepEqual(v[3], v[2]);
    assert.equal(v[3][0], "");
    assert.equal(await lp.evaluate(`window.__savedCalls || 0`), 0);
  });

  it("Sales Tax Invoice (its own table): copy with the taxable amount; the total includes the copy", async () => {
    await open("sales-tax-invoice");
    for (const [c, v] of [[0, "TX-1"], [1, "Taxable item"], [2, 1000]]) await type(0, c, v);
    await frame();
    await copy(0);
    await frame();
    const v = await values();
    assert.equal(v.length, 2);
    assert.deepEqual(v[1], v[0]);
    assert.match(await lp.evaluate(`document.querySelector('#screen').textContent`), /Taxable Amount:\s*[^\d]*2,000/);
  });

  it("Inventory Receipt (another line type through the shared table): every field is copied", async () => {
    await open("inventory-receipt");
    const n = await lp.evaluate(`${ROWS}[0].querySelectorAll('input').length`);
    for (let c = 0; c < n; c++) {
      const t = await lp.evaluate(`${ROWS}[0].querySelectorAll('input')[${c}].type`);
      if (t === "text" || t === "number") await type(0, c, t === "number" ? c + 1 : `v${c}`);
    }
    await frame();
    await copy(0);
    await frame();
    const v = await values();
    assert.equal(v.length, 2);
    assert.deepEqual(v[1], v[0]);
  });

  it("excluded: Vendor Payment allocations (one row per vendor bill) offer no Copy Line", async () => {
    await open("vendor-payments");
    await lp.waitFor(`document.querySelectorAll('#screen table tbody tr').length >= 30`, { timeout: 10000, label: "allocations" });
    assert.equal(await lp.evaluate(`document.querySelectorAll('#screen [data-row-action="copy-line"]').length`), 0);
  });
});
