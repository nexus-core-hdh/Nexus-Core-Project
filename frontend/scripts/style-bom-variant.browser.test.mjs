// Style Card BOM Variant-1 = F1–F10 dropdown (bom-tab.tsx), in a REAL browser against an in-memory
// StyleBomLine store — no backend, no database. Checks: the cell offers F1–F10; a pick is saved as
// the plain Variant-1 text (StyleBomLine.variant — the value Work Order groups its material columns
// by and copies to MA_RecipeItem.Variant1) and survives reload; an existing "PLAIN LSF" row keeps
// its value untouched; the same F-value can be used on several Fabric lines, which stay separate
// rows (every value kept) after save and reload; a multi-colour row's colour lines still collapse
// back into one row; Copy Line copies Variant-1 as-is and the copy stays its own row.
//   Run: node --test scripts/style-bom-variant.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const line = (id, extra) => ({
  id, styleCardId: "sc-1", lineType: "fabric", fabricInventoryId: null, fabricCode: "", fabricName: "", explanation: "", placement: "", process: "",
  variant: null, rowColumn: "", colorCardId: null, willBeCut: false, mainFabric: false, unit: "", unitId: null, quantity: 0, wastePct: 0,
  dyeWastagePct: 0, otherWastagePct: 0, unitPrice: 0, ...extra,
});
const DB = { lines: [
  line("L1", { fabricInventoryId: 8, fabricCode: "FABRIC-00008", fabricName: "L.S FLEECE PLAIN", variant: "PLAIN LSF", willBeCut: true, mainFabric: true, quantity: 2.5 }),
  line("L2", { fabricInventoryId: 9, fabricCode: "FABRIC-00009", fabricName: "RIB 1x1", variant: null, quantity: 1.25 }),
] };

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(JSON.parse(JSON.stringify(c)));
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    exports.plmApi = loose({
      styleBom: loose({
        get: () => out(window.__db.lines),
        upsertLines: (id, lines) => { log(["upsertLines", id, lines]); window.__db.lines = lines.map((l, i) => ({ styleCardId: id, ...l, id: l.id || "N" + i })); return out(window.__db.lines); },
      }),
      styleCards: loose({ update: (id, d) => { log(["updateCard", id, d]); return out({ id, ...d }); } }),
    });
    exports.legacyErpApi = loose({});
    exports.fetchAllPages = async () => [];`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };`,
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

describe("Style Card BOM: Variant-1 F1–F10", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const ROWS = `[...document.querySelectorAll('#screen table tbody tr')].filter((tr) => tr.querySelector('[title="Variant-1"]'))`;
  const variants = () => page.evaluate(`${ROWS}.map((tr) => tr.querySelector('[title="Variant-1"]').textContent.trim())`);
  const calls = (k) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(k)})`);
  const reload = async (n) => {
    await page.evaluate(`document.querySelector('#screen table')?.setAttribute('data-old', '1'); window.__open()`);
    await page.waitFor(`(() => { const t = document.querySelector('#screen table'); return !!t && !t.hasAttribute('data-old') && ${ROWS}.length === ${n}; })()`, { timeout: 10000, label: "BOM loaded" });
  };
  const openVariant = async (i) => {
    await page.click(`${ROWS}[${i}].querySelector('[title="Variant-1"]')`);
    await page.waitFor(`document.querySelectorAll('[role=option]').length > 0`, { label: "options open" });
  };
  const options = () => page.evaluate(`[...document.querySelectorAll('[role=option]')].map((o) => [o.textContent.trim(), o.getAttribute('aria-disabled') === 'true' || o.hasAttribute('data-disabled')])`);
  const pick = async (label) => {
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.trim() === ${JSON.stringify(label)})`);
    await page.waitFor(`document.querySelectorAll('[role=option]').length === 0`, { label: "closed" });
  };
  const save = async () => {
    await page.evaluate(`window.__calls = []`);
    await page.click(`[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'upsertLines')`, { label: "saved" });
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "style-bom-variant.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
    await reload(2);
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("an existing record keeps its own Variant-1 (PLAIN LSF); the cell offers it plus F1–F10", async () => {
    assert.deepEqual(await variants(), ["PLAIN LSF", "—"]);
    await openVariant(0);
    assert.deepEqual((await options()).map((o) => o[0]), ["—", "PLAIN LSF", ...Array.from({ length: 10 }, (_, i) => `F${i + 1}`)]);
    await pick("PLAIN LSF");
  });

  it("saving without changing Variant-1 sends PLAIN LSF unchanged", async () => {
    await save();
    const [[, id, lines]] = await calls("upsertLines");
    assert.equal(id, "sc-1");
    assert.deepEqual(lines.map((l) => l.variant || ""), ["PLAIN LSF", ""]);
    assert.equal(lines[0].quantity, 2.5, "other values untouched");
  });

  it("F1 picked on a row is saved as Variant-1 = \"F1\" and survives reload", async () => {
    await openVariant(1);
    await pick("F1");
    assert.deepEqual(await variants(), ["PLAIN LSF", "F1"]);
    await save();
    const [[, , lines]] = await calls("upsertLines");
    assert.deepEqual(lines.map((l) => [l.fabricCode, l.variant]), [["FABRIC-00008", "PLAIN LSF"], ["FABRIC-00009", "F1"]]);
    assert.equal(lines[1].quantity, 1.25);
    await reload(2);
    assert.deepEqual(await variants(), ["PLAIN LSF", "F1"]);
  });

  it("two distinct Fabric lines can both use F1 (nothing disabled) and stay two rows with all their values after save and reload", async () => {
    await openVariant(0);
    assert.ok((await options()).every(([, disabled]) => !disabled), "every option enabled, F1 included");
    await pick("F1");
    assert.deepEqual(await variants(), ["F1", "F1"]);
    await save();
    const [[, , lines]] = await calls("upsertLines");
    assert.deepEqual(lines.map((l) => [l.fabricCode, l.variant, l.quantity, l.mainFabric]), [["FABRIC-00008", "F1", 2.5, true], ["FABRIC-00009", "F1", 1.25, false]]);
    await reload(2);
    assert.deepEqual(await variants(), ["F1", "F1"], "not merged on reload");
    await save();
    const [[, , again]] = await calls("upsertLines");
    assert.deepEqual(again.map((l) => [l.fabricCode, l.fabricName, l.variant, l.quantity, l.willBeCut, l.mainFabric]),
      [["FABRIC-00008", "L.S FLEECE PLAIN", "F1", 2.5, true, true], ["FABRIC-00009", "RIB 1x1", "F1", 1.25, false, false]], "every value of both lines kept");
  });

  it("Copy Line copies Variant-1 as-is; the copy stays its own row after save and reload", async () => {
    await page.click(`${ROWS}[0].querySelector('[data-row-action="copy-line"]')`);
    await page.waitFor(`${ROWS}.length === 3`, { label: "copied" });
    assert.deepEqual(await variants(), ["F1", "F1", "F1"]);
    await save();
    const [[, , lines]] = await calls("upsertLines");
    assert.deepEqual(lines.map((l) => [l.fabricCode, l.variant]), [["FABRIC-00008", "F1"], ["FABRIC-00008", "F1"], ["FABRIC-00009", "F1"]]);
    await reload(3);
    assert.deepEqual(await variants(), ["F1", "F1", "F1"]);
  });

  it("saved multi-colour lines (one row with extra colours) still collapse into one row, beside another F1 line with its own colours", async () => {
    // As save() writes them: the row, then its colour clones (same values, another colour), then the next line.
    const fleece = { fabricInventoryId: 8, fabricCode: "FABRIC-00008", fabricName: "L.S FLEECE PLAIN", variant: "F1", quantity: 2.5, mainFabric: true };
    const rib = { fabricInventoryId: 9, fabricCode: "FABRIC-00009", fabricName: "RIB 1x1", variant: "F1", quantity: 1.25 };
    await page.evaluate(`window.__db = ${JSON.stringify({ lines: [
      line("A1", { ...fleece, colorCardId: "c-red" }), line("A2", { ...fleece, colorCardId: "c-blue" }), line("A3", { ...fleece, colorCardId: "c-green" }),
      line("B1", { ...rib, colorCardId: "c-red" }), line("B2", { ...rib, colorCardId: "c-blue" }),
    ] })}`);
    await reload(2);
    assert.deepEqual(await variants(), ["F1", "F1"], "five saved lines → two rows (fleece × 3 colours, rib × 2)");
    await save();
    const [[, , lines]] = await calls("upsertLines");
    assert.deepEqual(lines.map((l) => [l.fabricCode, l.colorCardId, l.quantity]), [
      ["FABRIC-00008", "c-red", 2.5], ["FABRIC-00008", "c-blue", 2.5], ["FABRIC-00008", "c-green", 2.5],
      ["FABRIC-00009", "c-red", 1.25], ["FABRIC-00009", "c-blue", 1.25],
    ], "every line and colour written back");
  });

  it("SC-2026-8606's saved shape: F1 row (5 colours), F1 row (one repeated colour), F2 row → 3 rows; Save writes the same 10 lines", async () => {
    const f7 = { fabricInventoryId: 24, fabricCode: "FABRIC-00007", fabricName: "FLAT KNIT RIB 1X1", variant: "F1", quantity: 94.905, mainFabric: true };
    const f6 = { fabricInventoryId: 22, fabricCode: "FABRIC-00006", fabricName: "3TH TERRY CROSS", variant: "F2", quantity: 275.184 };
    const saved = [
      ...["dark-denim", "deep-lichen", "navy", "oxford-tan", "pta"].map((c, i) => line(`R1-${i}`, { ...f7, colorCardId: c })),
      line("R2", { ...f7, colorCardId: "pta" }),
      ...["total-eclipse", "snow-white", "19-5414", "pta"].map((c, i) => line(`R3-${i}`, { ...f6, colorCardId: c })),
    ];
    await page.evaluate(`window.__db = ${JSON.stringify({ lines: saved })}`);
    await reload(3);
    assert.deepEqual(await variants(), ["F1", "F1", "F2"]);
    await save();
    const [[, , lines]] = await calls("upsertLines");
    assert.deepEqual(lines.map((l) => [l.fabricCode, l.variant, l.colorCardId, l.quantity]), saved.map((l) => [l.fabricCode, l.variant, l.colorCardId, l.quantity]),
      "same 10 lines, same order, colours and quantities — nothing merged or lost");
    await reload(3);
    assert.deepEqual(await variants(), ["F1", "F1", "F2"]);
  });
});
