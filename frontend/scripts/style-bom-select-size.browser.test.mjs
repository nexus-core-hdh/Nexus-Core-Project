// Trim BOM "Select Size" (select-size-dialog.tsx in bom-tab.tsx), in a REAL browser against an
// in-memory StyleBomLine store — no backend, no database. Checks: the Trim line's Select Size cell
// reads "All sizes"; the dialog lists the Style Card's sizes; ticking a size starts it at the line's
// Quantity, which can be changed; Save puts the sizes on the line and the BOM Save sends them; they
// survive a reload; a saved size the card no longer has stays visible; Clear returns to every size;
// Fabric lines take sizes too; Process lines keep the column unavailable.
//   Run: node --test scripts/style-bom-select-size.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const line = (id, extra) => ({
  id, styleCardId: "sc-1", lineType: "trim", fabricInventoryId: null, fabricCode: "", fabricName: "", explanation: "", placement: "", process: "",
  variant: null, rowColumn: "", colorCardId: null, willBeCut: false, mainFabric: false, unit: "", unitId: null, quantity: 0, wastePct: 0,
  dyeWastagePct: 0, otherWastagePct: 0, unitPrice: 0, sizeQuantities: null, ...extra,
});
const DB = { lines: [
  line("F1", { lineType: "fabric", fabricCode: "FABRIC-1", quantity: 1.5, sizeQuantities: null }),
  line("T1", { fabricCode: "LABEL-1", quantity: 0.667 }),
  line("P1", { lineType: "process", process: "Stitching", quantity: 1 }),
] };
const CARD = { sizes: ["2Y", "3Y", "4Y", "5Y", "6Y", "7Y"] };

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(JSON.parse(JSON.stringify(c)));
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.plmApi = loose({
      styleBom: loose({
        get: () => out(window.__db.lines),
        upsertLines: (id, lines) => {
          log(["upsertLines", id, lines]);
          // As the server does: [] = no sizes (null), Trim lines only.
          window.__db.lines = lines.map((l, i) => ({ styleCardId: id, ...l, id: l.id || "N" + i, sizeQuantities: l.lineType === "trim" && l.sizeQuantities?.length ? l.sizeQuantities : null }));
          return out(window.__db.lines);
        },
      }),
      styleCards: loose({ update: (id, d) => out({ id, ...d }) }),
      colors: loose({
        list: () => out([{ id: "c1", code: "NAVY", name: "Navy", color: "#000080", inUse: true }]),
        create: (d) => { log(["createColor", d]); return out({ id: "c-new", ...d }); },
      }),
    });
    exports.legacyErpApi = loose({});
    exports.fetchAllPages = async () => [];`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: { bomLineGridHiddenColumns: [] } }), updateCurrentSettings: async () => ({}) };`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", name: "Tester" }); exports.getAuthToken = () => "t";`,
  "@/hooks/use-grid-udf": `exports.isUdfColumnKey = () => false;
    exports.useGridUdf = () => ({ fields: [], columnDefs: [], fieldForColumn: () => undefined, valueOf: () => undefined, setValue() {}, isMissing: () => false, dirty: false, validate: () => true, save: async () => true });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/plm/style-cards/sc-1"; exports.useSelectedLayoutSegments = () => null;`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {};`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Style Card BOM: Trim \"Select Size\"", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const CELL = `document.querySelector('#screen [data-select-size-cell]')`;
  const DIALOG = `document.querySelector('[data-select-size-dialog]')`;
  const cellText = () => page.evaluate(`${CELL}?.textContent.trim() ?? null`);
  const dialogRows = () => page.evaluate(`[...${DIALOG}.querySelectorAll('tbody tr')].map((tr) => [tr.getAttribute('data-size'), tr.querySelector('input').value, tr.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'true', tr.querySelector('input').disabled, tr.textContent.includes('(not on Style Card)')])`);
  const dialogButton = (label) => page.click(`[...${DIALOG}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
  const tab = async (name) => {
    await page.click(`[...document.querySelectorAll('#screen [role=tab]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`);
    await page.waitFor(`[...document.querySelectorAll('#screen [role=tab]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))?.getAttribute('data-state') === 'active'`, { label: `${name} tab` });
  };
  const reload = async () => {
    await page.evaluate(`document.querySelector('#screen table')?.setAttribute('data-old', '1'); window.__open()`);
    await page.waitFor(`(() => { const t = document.querySelector('#screen table'); return !!t && !t.hasAttribute('data-old'); })()`, { timeout: 10000, label: "BOM loaded" });
    await tab("Trim");
    await page.waitFor(`!!${CELL}`, { label: "Select Size cell" });
  };
  const shot = async (name) => { if (process.env.SIZE_SHOT_DIR) await page.screenshot(path.join(process.env.SIZE_SHOT_DIR, name)); };
  const openDialog = async () => {
    await page.click(CELL);
    await page.waitFor(`!!${DIALOG}`, { label: "dialog open" });
  };
  const saveBom = async () => {
    await page.evaluate(`window.__calls = []`);
    await page.click(`[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'upsertLines')`, { label: "saved" });
    const calls = await page.evaluate(`window.__calls.filter((c) => c[0] === 'upsertLines')`);
    return calls[0][2];
  };

  before(async () => {
    // SIZE_SHOT_DIR=<folder>: also load the app CSS and write screenshots there (manual review only).
    const css = process.env.SIZE_SHOT_DIR ? await compileAppCss(FRONTEND) : "";
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "style-bom-select-size.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)}; window.__card = ${JSON.stringify(CARD)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
    await reload();
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("a Trim line with no sizes reads \"All sizes\"; the dialog lists the Style Card's sizes, none ticked", async () => {
    assert.equal(await cellText(), "All sizes");
    await openDialog();
    assert.deepEqual(await dialogRows(), CARD.sizes.map((s) => [s, "0.000", false, true, false]));
  });

  it("ticking a size starts it at the line's Quantity; a quantity can be changed; Save puts the sizes on the line", async () => {
    for (const s of ["3Y", "4Y", "5Y", "6Y"]) await page.click(`${DIALOG}.querySelector('[aria-label="Select size ${s}"]')`);
    await page.evaluate(`(() => { const el = ${DIALOG}.querySelector('[aria-label="Quantity for size 6Y"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0.7'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await shot("select-size-dialog.png");
    const rows = await dialogRows();
    assert.deepEqual(rows.map((r) => [r[0], r[1], r[2]]), [["2Y", "0.000", false], ["3Y", "0.667", true], ["4Y", "0.667", true], ["5Y", "0.667", true], ["6Y", "0.7", true], ["7Y", "0.000", false]]);
    await dialogButton("Save");
    await page.waitFor(`!${DIALOG}`, { label: "dialog closed" });
    assert.equal(await cellText(), "3Y, 4Y, 5Y, 6Y");
    await shot("select-size-cell.png");
  });

  it("the BOM Save sends the sizes on the Trim line only; they survive a reload", async () => {
    const lines = await saveBom();
    const trim = lines.find((l) => l.lineType === "trim");
    const fabric = lines.find((l) => l.lineType === "fabric");
    assert.deepEqual(trim.sizeQuantities, [{ size: "3Y", quantity: 0.667 }, { size: "4Y", quantity: 0.667 }, { size: "5Y", quantity: 0.667 }, { size: "6Y", quantity: 0.7 }]);
    assert.equal(trim.quantity, 0.667, "the line's own Quantity is unchanged");
    assert.deepEqual(fabric.sizeQuantities, []);
    await reload();
    assert.equal(await cellText(), "3Y, 4Y, 5Y, 6Y");
    await openDialog();
    assert.deepEqual((await dialogRows()).filter((r) => r[2]).map((r) => [r[0], r[1]]), [["3Y", "0.667"], ["4Y", "0.667"], ["5Y", "0.667"], ["6Y", "0.700"]]);
    await dialogButton("Close");
    await page.waitFor(`!${DIALOG}`, { label: "dialog closed" });
  });

  it("a saved size the Style Card no longer lists stays visible (marked) so it can be removed", async () => {
    await page.evaluate(`window.__card.sizes = ["2Y", "3Y", "4Y", "5Y"]`);
    await reload();
    await openDialog();
    const rows = await dialogRows();
    assert.deepEqual(rows.map((r) => [r[0], r[2], r[4]]), [["2Y", false, false], ["3Y", true, false], ["4Y", true, false], ["5Y", true, false], ["6Y", true, true]]);
  });

  it("Clear unticks every size; saved, the line applies to every size again", async () => {
    await dialogButton("Clear");
    assert.ok((await dialogRows()).every((r) => !r[2]));
    await dialogButton("Save");
    await page.waitFor(`!${DIALOG}`, { label: "dialog closed" });
    assert.equal(await cellText(), "All sizes");
    const lines = await saveBom();
    assert.deepEqual(lines.find((l) => l.lineType === "trim").sizeQuantities, []);
  });

  it("a Fabric line takes sizes too; a Process line keeps Select Size unavailable", async () => {
    await reload();
    await tab("Fabric");
    assert.equal(await cellText(), "All sizes");
    await openDialog();
    await page.click(`${DIALOG}.querySelector('[aria-label="Select size 2Y"]')`);
    await dialogButton("Save");
    await page.waitFor(`!${DIALOG}`, { label: "dialog closed" });
    assert.equal(await cellText(), "2Y");
    const lines = await saveBom();
    assert.deepEqual(lines.find((l) => l.lineType === "fabric").sizeQuantities, [{ size: "2Y", quantity: 1.5 }], "starts at the Fabric line's Quantity");
    await reload();
    await tab("Process");
    assert.equal(await page.evaluate(`document.querySelectorAll('#screen [data-select-size-cell]').length`), 0);
    assert.ok(await page.evaluate(`!![...document.querySelectorAll('#screen span[title]')].find((s) => s.title.startsWith('Not for Process lines'))`));
  });

  it("Choose Material Colors → Add Color opens the Color Card form; the saved colour is listed and ticked at once", async () => {
    const COLOR_DIALOG = `[...document.querySelectorAll('[role=dialog]')].find((d) => d.textContent.includes('Choose Material Colors'))`;
    await page.click(`document.querySelector('#screen button[title="Choose one or more Material Colors for this item"]')`);
    await page.waitFor(`!!${COLOR_DIALOG}`, { label: "colour dialog" });
    assert.deepEqual(await page.evaluate(`[...${COLOR_DIALOG}.querySelectorAll('label')].map((l) => l.textContent.trim())`), ["NAVY — Navy"]);
    await shot("choose-colors.png");
    await page.click(`${COLOR_DIALOG}.querySelector('[data-add-color]')`);
    await page.waitFor(`!!document.querySelector('[data-color-card-form]')`, { label: "Color Card form" });
    // The Color Card master's own form: every field it has.
    const labels = await page.evaluate(`[...document.querySelectorAll('[data-color-card-form] label')].map((l) => l.textContent.trim())`);
    assert.deepEqual(labels, ["Code *", "Name *", "Explanation", "Access Code", "Color", "Do NOT Use for Variant Matrix", "In Use"]);
    const set = (aria, value) => page.evaluate(`(() => { const el = document.querySelector('[data-color-card-form] input[aria-label="${aria}"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await set("Color code", "teal 1");
    await set("Color name", "Teal");
    await page.evaluate(`window.__calls = []`);
    await page.click(`[...document.querySelectorAll('[data-color-card-form] button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createColor')`, { label: "colour created" });
    const [, sent] = await page.evaluate(`window.__calls.find((c) => c[0] === 'createColor')`);
    assert.deepEqual({ ...sent, branchId: undefined }, { code: "TEAL 1", name: "Teal", explanation: "", accessCode: "", color: "#000000", doNotUseForVariantMatrix: false, inUse: true, branchId: undefined });
    await page.waitFor(`!document.querySelector('[data-color-card-form]') && [...${COLOR_DIALOG}.querySelectorAll('label')].length === 2`, { label: "new colour listed" });
    const rows = await page.evaluate(`[...${COLOR_DIALOG}.querySelectorAll('label')].map((l) => [l.textContent.trim(), l.querySelector('[role=checkbox]').getAttribute('aria-checked')])`);
    assert.deepEqual(rows, [["NAVY — Navy", "false"], ["TEAL 1 — Teal", "true"]]);
    await shot("add-color.png");
    await page.click(`[...${COLOR_DIALOG}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Apply')`);
    await page.waitFor(`document.querySelector('#screen button[title="Choose one or more Material Colors for this item"]').textContent.trim() === 'TEAL 1'`, { label: "cell shows the new colour" });
  });
});
