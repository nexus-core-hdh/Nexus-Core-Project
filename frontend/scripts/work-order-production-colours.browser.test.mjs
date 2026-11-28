// Work Order C/S Details — Production Colors from the linked Style Card, in the REAL page (headless
// Chrome/Edge, StrictMode) against a fake backend that keeps what Save writes. The Style Card is the only
// source of production colours: its Colorways (Style Card → General), else the colours of its Main Fabric
// BOM lines. Filled only into a still-empty grid; never invented; never over entered or saved colours.
// Harness and fake backend: the same as work-order-production-rows.browser.test.mjs (fixtures/work-order-page.harness.tsx).
//   Run: node --test scripts/work-order-production-colours.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();
const SC = "sc-8605";

const styleLine = (id, extra) => ({ id, lineType: "fabric", sortOrder: 0, variant: "F1", fabricInventoryId: 3, colorCardId: null, colorCard: null, quantity: "0.85", mainFabric: false, ...extra });
/** W/O-000217 linked to SC-2026-8605: nothing saved on C/S Details yet. */
const W217 = (styleCard = {}, styleBom = [styleLine("s0"), styleLine("s1", { variant: "", fabricInventoryId: null })], variants = []) => ({
  wo: { id: 249, workOrderNo: "W/O-000217", styleCardId: SC, workOrderDate: "2026-11-25" },
  items: [{ id: 326, explanation: "test2" }],
  variants,
  styleCard: { id: SC, styleNumber: "SC-2026-8605", title: "test2", sizes: ["8Y", "10Y"], colorways: [], ...styleCard },
  styleBom,
  own: {},
  colors: [{ id: "cc-red", code: "RED", name: "RED" }, { id: "cc-navy", code: "NAVY", name: "NAVY" }],
});

// ── fake backend (copied from work-order-production-rows.browser.test.mjs) ──
const API_STUB = String.raw`
const db = () => window.__db;
const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(w); };
const initialized = (lt) => !!(db().headers || {})[lt] || (db().own[lt] || []).length > 0;
// Like WorkOrderService.listBomMappingHistory: every (material, colour) ever SAVED with a Production Color.
const remember = (lt, lines) => { const h = (db().history ||= {}); const k = (l) => [l.inventoryId, l.variant1, l.colorCardId].join("|"); const seen = new Set((h[lt] ||= []).map(k)); for (const l of lines) if (String(l.variant2 || "").trim() && l.colorCardId && !seen.has(k(l))) { seen.add(k(l)); h[lt].push({ inventoryId: l.inventoryId, variant1: l.variant1, colorCardId: l.colorCardId }); } };
for (const [lt, lines] of Object.entries(window.__db.own || {})) remember(lt, lines);
const known = {
  "legacyErpApi.workOrders.get": () => out(db().wo),
  "legacyErpApi.workOrders.listItems": () => out(db().items),
  "legacyErpApi.workOrders.listItemVariants": () => out(db().variants),
  "legacyErpApi.workOrders.listBom": (id, lt) => out(db().own[lt] || []),
  "legacyErpApi.workOrders.previewBomTransferFromStyleCard": (id, sc, lt) => out({ styleCardId: sc, lineTypes: [lt], lines: { [lt]: db().styleBom.filter((l) => l.lineType === lt).map((l) => ({ inventoryId: l.fabricInventoryId, variant1: l.variant, colorCardId: l.colorCardId, quantity: 0.85, isMaster: 0 })) } }),
  "legacyErpApi.workOrders.requirements.getManufacturingQuantity": () => out({ byColor: [] }),
  "legacyErpApi.workOrders.bomMappingHistory": (id, lt) => out((db().history || {})[lt] || []),
  "legacyErpApi.workOrders.bomStatus": () => out(Object.fromEntries(["fabric", "trim", "ornament", "process"].map((lt) => [lt, { initialized: initialized(lt), lines: (db().own[lt] || []).length }]))),
  "legacyErpApi.workOrders.upsertBom": (id, lt, lines) => { if (db().failBom) return new Promise((_r, rej) => setTimeout(() => rej(new Error("BOM write refused")), 5)); if (!lines.length && !initialized(lt)) return out([]); write(["bom", lt]); (db().headers ||= {})[lt] = true; remember(lt, lines); db().own[lt] = lines.map((l, i) => ({ ...l, id: 100 + i })); return out(db().own[lt]); },
  "legacyErpApi.workOrders.update": () => { write(["header"]); return out(db().wo); },
  "legacyErpApi.workOrders.upsertItems": () => { write(["items"]); return out(db().items); },
  "legacyErpApi.workOrders.upsertItemVariants": (id, rows) => { write(["variants", rows.map((r) => r.explanation)]); db().variants = rows.map((r) => ({ explanation: r.explanation, quantity: r.quantity, unitPrice: r.unitPrice })); return out(db().variants); },
  "plmApi.styleCards.get": () => { window.__styleGets = (window.__styleGets || 0) + 1; return out(db().styleCard); },
  "plmApi.styleBom.get": () => out(db().styleBom),
  "plmApi.colors.list": () => out(db().colors),
};
const deep = (p) => new Proxy(function () {}, {
  get: (_t, k) => (k === "then" ? undefined : deep(p + "." + String(k))),
  apply: (_t, _this, args) => (known[p] ? known[p](...args) : (/\.(create|update|upsert|delete|remove|save|post|put)/i.test(p) && write(["unexpected", p]), out([]))),
});
exports.legacyErpApi = deep("legacyErpApi"); exports.plmApi = deep("plmApi");
exports.costingSheetLabel = () => ""; exports.fetchAllPages = async () => [];
exports.ORDER_SUMMARY_REPORT = { dataSource: "work-order-summary", workOrderField: "workOrderId", reportName: "Order Summary" };
`;
const link = `const React = require("react"); exports.__esModule = true; exports.default = (p) => React.createElement("a", { href: String(p.href) }, p.children);`;
const STUBS = {
  "@/lib/nexuscore-api": API_STUB,
  "@/app/[company]/(auth)/plm/style-cards/[id]/_components/bom-tab": `exports.BomTab = () => null;`,
  "@/components/legacy-erp/work-order-order-form": `exports.openWorkOrderOrderForm = () => {};`,
  "@/components/reports/open-document-report": `exports.openDocumentReport = async () => {};`,
  "@/components/legacy-erp/yarn-requirement-report": `exports.materialRequirementActions = () => [];`,
  "@/components/custom-fields/customized-fields-panel": `const React = require("react"); exports.CustomizedFieldsPanel = React.forwardRef(function P(_p, ref) { React.useImperativeHandle(ref, () => ({ validate: () => true, save: async () => {}, isDirty: () => false })); return null; });`,
  "@/components/legacy-erp/stored-image": `exports.StoredImage = () => null;`,
  "@/components/legacy-erp/master-autocomplete-field": `exports.MasterAutocompleteField = () => null;`,
  "@/app/[company]/(auth)/plm/_components/select-sizes-dialog": `exports.SelectSizesDialog = () => null;`,
  "@/lib/store/workspace-store": `const s = { tabs: [], activeKey: null, updateTabHref() {}, setTabTitle() {}, openTab() {}, closeTab() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceStore = use;`,
  "next/link": link, "@/components/app-link": link,
  "next/navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {}, prefetch() {} }); exports.usePathname = () => "/legacy-erp/work-orders"; exports.useSearchParams = () => new URLSearchParams("id=249&mode=edit"); exports.useParams = () => ({});`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/work-orders";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = () => {}; exports.replaceWorkspaceUrl = () => {};`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = { id: "249", mode: "edit" }; return { get: (k) => (p[k] === undefined ? null : p[k]), toString: () => "id=249&mode=edit" }; };`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => null;`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = () => {};`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Number(v), format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false }; exports.useDecimalParameters = () => api;`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({}) }; exports.API_BASE_URL = "/api/v1";`,
  sonner: `const t = (k) => (m) => (window.__toasts = window.__toasts || []).push([k, String(m)]); exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};
const { builtinModules } = await import("node:module");
for (const m of builtinModules) if (!m.startsWith("_") && !(m in STUBS)) STUBS[m] = `module.exports = {};`;
for (const m of ["bufferutil", "utf-8-validate", "ws", "canvas", "encoding", "./styles/index.css"]) STUBS[m] = `module.exports = {};`;

let js;
const pages = [];
let refreshedPage; // the page the Refresh Style Card test leaves its colours on
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
const button = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const REFRESH = `document.querySelector('button[title^="Refresh Style Code/Name"]')`;
const BANNER = `document.querySelector('[data-testid="no-production-colours"]')`;
/** Opens W/O-000217 on `db` (a fresh page = closing and reopening the Work Order); waits until C/S Details settled. */
async function open(db) {
  js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "work-order-page.harness.tsx"), { stubs: STUBS });
  // One headless browser per page, each running the whole Work Order screen: keep only what a later step
  // still uses (the page the Save test continues on) — dozens left open exhaust memory and stall the run.
  for (const old of pages.splice(0)) {
    if (old === refreshedPage) pages.push(old);
    else await old.close().catch(() => {});
  }
  const page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
  pages.push(page);
  await page.waitFor(`!!${button("Add Color")} && (window.__styleGets || 0) >= 1`, { timeout: 60000, label: "C/S Details ready" });
  await page.sleep(1500); // StrictMode's double load and the Style Card fill settle
  return page;
}
/** The Color cell of every C/S Details row (the grid with the "Total Lots" footer). */
const colourRows = (page) => page.evaluate(`(() => { const add = ${button("Add Color")}; const table = add.closest('div')?.parentElement?.querySelector('table') || [...document.querySelectorAll('table')].find((t) => t.textContent.includes('Total Lots'));
  return [...table.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('input')?.value).filter((v) => v !== undefined); })()`);
const writes = (page) => page.evaluate(`window.__writes || []`);
const toasts = (page) => page.evaluate(`window.__toasts || []`);

describe("Work Order C/S Details — Production Colors from the linked Style Card (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("a Style Card with Colorways fills an empty C/S Details with one row per colour — once, also on reopening (nothing written until Save)", async () => {
    const db = W217({ colorways: [{ swatchCardId: "cc-red", colorName: "RED" }, { swatchCardId: "cc-navy", colorName: "NAVY" }] });
    const page = await open(db);
    assert.deepEqual(await colourRows(page), ["RED", "NAVY"]);
    assert.equal(await page.evaluate(`!!${BANNER}`), false);
    assert.deepEqual(await writes(page), [], "nothing written by opening");
    const again = await open(db); // reopen: still the two Style Card colours, no duplicates
    assert.deepEqual(await colourRows(again), ["RED", "NAVY"]);
  });

  it("no Colorways: the colours of the Style Card's Main Fabric BOM lines are used (other BOM colours are not)", async () => {
    const db = W217({}, [
      styleLine("m1", { mainFabric: true, colorCardId: "cc-red", colorCard: { code: "RED" } }),
      styleLine("m2", { mainFabric: true, colorCardId: "cc-navy", colorCard: { code: "NAVY" } }),
      styleLine("t1", { lineType: "trim", variant: "T1", colorCardId: "cc-grey", colorCard: { code: "REFLECTOR GREY" } }),
    ]);
    const page = await open(db);
    assert.deepEqual(await colourRows(page), ["RED", "NAVY"]);
  });

  it("saved Production Colors win: opening never adds a Colorway; Refresh only APPENDS a missing Colorway — the saved row is never replaced", async () => {
    const db = W217({ colorways: [{ swatchCardId: "cc-red", colorName: "RED" }] }, undefined, [{ explanation: "DARK DENIM‖8Y", quantity: 12 }]);
    const page = await open(db);
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "viewing adds nothing");
    await page.click(REFRESH);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /Style Card data refreshed/.test(m))`, { label: "refreshed" });
    assert.deepEqual(await colourRows(page), ["DARK DENIM", "RED"], "the saved row kept; the missing Colorway appended (unsaved)");
    assert.deepEqual((await writes(page)).filter(([w]) => w !== "unexpected"), [], "nothing written by Refresh");
  });

  it("SC-2026-8605 as it is (no Colorways, no coloured Main Fabric line): nothing invented — C/S Details explains where the colours come from; nothing is pending or written", async () => {
    const page = await open(W217());
    assert.deepEqual(await colourRows(page), [""], "the single blank row — no fabricated colour");
    await page.waitFor(`!!${BANNER}`, { label: "explanation shown" });
    const text = await page.evaluate(`${BANNER}.textContent`);
    assert.match(text, /Style Card SC-2026-8605 has no production colours/);
    assert.match(text, /Colorways \(Style Card → General → Colorways/);
    assert.match(text, /Refresh Style Card/);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-pending-mapping]').length`), 0);
    assert.deepEqual((await writes(page)).filter(([w]) => w !== "unexpected"), []);
  });

  it("after Colorways are added to the Style Card, Refresh Style Card fills the still-empty grid (once); later edits are never replaced", async () => {
    const page = pages.at(-1);
    refreshedPage = page; // the Save test below continues on it
    await page.evaluate(`window.__db.styleCard.colorways = [{ swatchCardId: "cc-red", colorName: "RED" }, { swatchCardId: "cc-navy", colorName: "NAVY" }]`);
    await page.evaluate(`window.__toasts = []`);
    await page.click(REFRESH);
    await page.waitFor(`${BANNER} === null`, { label: "explanation gone" });
    // ...and the refresh has finished (its button is enabled again) before the next one.
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /Style Card data refreshed/.test(m)) && !${REFRESH}.disabled`, { timeout: 15000, label: "first refresh done" });
    assert.deepEqual(await colourRows(page), ["RED", "NAVY"]);

    // The user edits a colour; the Style Card changes again; Refresh keeps the user's rows and appends only the new Colorway.
    const firstColour = `[...[...document.querySelectorAll('table')].find((t) => t.textContent.includes('Total Lots')).querySelectorAll('tbody tr')][0].querySelector('input')`;
    await page.click(firstColour);
    await page.evaluate(`${firstColour}.select()`);
    await page.type("CRIMSON");
    await page.evaluate(`window.__db.styleCard.colorways = [{ swatchCardId: "cc-red", colorName: "GREEN" }]; window.__toasts = []`);
    await page.click(REFRESH);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /Style Card data refreshed/.test(m))`, { label: "refreshed again" });
    assert.deepEqual(await colourRows(page), ["CRIMSON", "NAVY", "GREEN"], "entered colours kept (never replaced); only the Style Card's new Colorway appended");
    assert.deepEqual((await writes(page)).filter(([w]) => w !== "unexpected"), [], "nothing saved behind the user's back");
  });

  // ── Fully automatic mapping (2026-11-27): no "Map matching colours", no × per assignment, no "Cleared"
  //    notice. Proposals are shown as pending and written ONLY by the Work Order's Save (or Refresh → Add). ──
  const DARK_SAVED = [{ explanation: "DARK DENIM‖8Y", quantity: 10 }];
  const realWrites = (page) => page.evaluate(`(window.__writes || []).filter((w) => w[0] !== "unexpected")`);
  const pendingLabels = (page) => page.evaluate(`[...document.querySelectorAll('[data-pending-mapping]')].map((e) => e.textContent.replace(/\\s+/g, " ").trim())`);
  const saveAndWait = async (page) => {
    await page.evaluate(`window.__toasts = []`);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 15000, label: "saved" });
    await page.sleep(600);
    return toasts(page);
  };
  /** No manual mapping UI anywhere on C/S Details. */
  const manualUi = (page) => page.evaluate(`({
    mapButton: !!${button("Map matching colours")},
    clearButtons: document.querySelectorAll('button[aria-label^="Clear "]').length,
    cleared: !!document.querySelector('[data-cleared-colours]'),
    mapAgain: !!${button("Map again")},
  })`);
  const NO_MANUAL_UI = { mapButton: false, clearButtons: 0, cleared: false, mapAgain: false };

  it("W/O-000217 as it is (own Fabric BOM never created; SC-2026-8605's Fabric lines have no Material Color): nothing pending, no Transfer warning, and Save creates no Fabric BOM", async () => {
    const page = await open(W217({}, undefined, DARK_SAVED));
    assert.deepEqual(await colourRows(page), ["DARK DENIM"]);
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await pendingLabels(page), []);
    const t = await saveAndWait(page);
    assert.ok(!t.some(([k]) => k === "error"), `no error: ${JSON.stringify(t)}`);
    assert.ok(!t.some(([, m]) => /Transfer/.test(m)), JSON.stringify(t));
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), [], "a type with no Material Colors is left reading the Style Card");
    assert.deepEqual(await page.evaluate(`window.__db.own`), {});
  });

  it("empty, null and whitespace-only Material Color values are not colours: nothing pending, Save writes no BOM", async () => {
    const blank = [styleLine("e1", { colorCardId: "" }), styleLine("e2", { colorCardId: null }), styleLine("e3", { colorCardId: "   " })];
    const page = await open(W217({}, blank, DARK_SAVED));
    assert.deepEqual(await pendingLabels(page), []);
    await saveAndWait(page);
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), []);
  });

  it("W/O-000217 / SC-2026-8605 (no own Fabric BOM, F1 · DARK DENIM on the Style Card): shown pending, nothing written by opening; Save creates the Fabric BOM with F1 → DARK DENIM in ONE write; the Style Card untouched; reopening shows it saved, no duplicates", async () => {
    const current = [styleLine("f1", { variant: "F1", fabricInventoryId: 3, colorCardId: "cc-dd", colorCard: { code: "DARK DENIM" } })];
    const db = W217({ colorways: [{ swatchCardId: "cc-dd", colorName: "DARK DENIM" }] }, current);
    db.colors.push({ id: "cc-dd", code: "DARK DENIM", name: "DARK DENIM" });
    const styleBefore = JSON.stringify(db.styleBom);
    const page = await open(db);
    assert.deepEqual(await colourRows(page), ["DARK DENIM"]);
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await pendingLabels(page), ["DARK DENIM (pending)"]);
    assert.deepEqual(await realWrites(page), [], "viewing writes nothing");
    const t = await saveAndWait(page);
    assert.ok(t.some(([k, m]) => k === "success" && /Fabric BOM created from the Style Card \(1 line\)/.test(m) && /F1 · DARK DENIM → DARK DENIM/.test(m)), JSON.stringify(t));
    assert.equal((await realWrites(page)).filter((w) => w[0] === "bom").length, 1, "one write: the fabric BOM with the mapping");
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric.map((l) => [l.inventoryId, l.variant1, l.colorCardId, l.variant2])`), [[3, "F1", "cc-dd", "DARK DENIM"]]);
    assert.equal(await page.evaluate(`JSON.stringify(window.__db.styleBom)`), styleBefore, "the Style Card BOM is not changed");
    assert.equal(await page.evaluate(`!!(window.__db.own.trim || window.__db.own.ornament || window.__db.own.process)`), false, "no other BOM type touched");

    const reopened = await open(await page.evaluate(`window.__db`));
    assert.deepEqual(await pendingLabels(reopened), [], "saved — nothing pending");
    await saveAndWait(reopened);
    assert.deepEqual((await realWrites(reopened)).filter((w) => w[0] === "bom"), [], "a second Save writes no BOM");
    assert.equal(await reopened.evaluate(`window.__db.own.fabric.length`), 1, "no duplicate line");
  });

  it("per type: the Work Order's own (mapped) Fabric BOM is left alone while its never-initialized Trim is created from the Style Card on Save", async () => {
    const lines = [
      styleLine("f1", { colorCardId: "cc-red", colorCard: { code: "RED" } }),
      styleLine("t1", { lineType: "trim", variant: "T1", fabricInventoryId: 50, colorCardId: "cc-navy", colorCard: { code: "NAVY" } }),
    ];
    const db = W217({}, lines, DARK_SAVED);
    db.own = { fabric: [{ id: 1, inventoryId: 3, variant1: "F1", variant2: "DARK DENIM", colorCardId: "cc-red", quantity: 0.85, isMaster: 0 }] };
    db.headers = { fabric: true };
    const page = await open(db);
    await saveAndWait(page);
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), [["bom", "trim"]], "only Trim written");
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric.map((l) => [l.id, l.variant2])`), [[1, "DARK DENIM"]], "the Work Order's own Fabric line is untouched");
    assert.deepEqual(await page.evaluate(`window.__db.own.trim.map((l) => [l.inventoryId, l.colorCardId, l.variant2])`), [[50, "cc-navy", "DARK DENIM"]]);
  });

  it("the Work Order's own Fabric BOM wins: its uncoloured line is not mapped and the coloured Style Card BOM is not used", async () => {
    const coloured = [styleLine("c1", { colorCardId: "cc-red", colorCard: { code: "RED" } })];
    const db = W217({}, coloured, DARK_SAVED);
    db.own = { fabric: [{ id: 1, inventoryId: 3, variant1: "F1", variant2: "", colorCardId: null, quantity: 0.85, isMaster: 0 }] };
    db.headers = { fabric: true };
    const page = await open(db);
    assert.deepEqual(await pendingLabels(page), []);
    await saveAndWait(page);
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), []);
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric.map((l) => [l.id, l.colorCardId, l.variant2])`), [[1, null, ""]], "own line untouched");
  });

  it("an initialized but deliberately emptied Fabric BOM stays empty: nothing pending, Save writes nothing for it", async () => {
    const coloured = [styleLine("c1", { colorCardId: "cc-red", colorCard: { code: "RED" } })];
    const db = W217({}, coloured, DARK_SAVED);
    db.own = { fabric: [] };
    db.headers = { fabric: true };
    const page = await open(db);
    assert.deepEqual(await pendingLabels(page), []);
    await saveAndWait(page);
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), []);
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric`), []);
  });

  // ── W/O-000217 now (2026-11-26): own Fabric BOM has F1 · DARK DENIM (mapped); SC-2026-8605 has since gained
  //    F2 with two Choose Colors (NAVY BLUE, OXFORD TAN) — stored as two Style lines. One Production Color. ──
  const W217_F2 = ({ extraOwn = [] } = {}) => {
    const style = [
      styleLine("f1", { variant: "F1", fabricInventoryId: 13, colorCardId: "cc-dd", colorCard: { code: "DARK DENIM" } }),
      styleLine("f2a", { variant: "F2", fabricInventoryId: 13, colorCardId: "cc-nb", colorCard: { code: "NAVY BLUE" } }),
      styleLine("f2b", { variant: "F2", fabricInventoryId: 13, colorCardId: "cc-ot", colorCard: { code: "OXFORD TAN 15-1306 TCX" } }),
    ];
    const db = W217({ colorways: [{ swatchCardId: "cc-dd", colorName: "DARK DENIM" }] }, style, DARK_SAVED);
    db.colors.push({ id: "cc-dd", code: "DARK DENIM", name: "DARK DENIM" }, { id: "cc-nb", code: "NAVY BLUE", name: "NAVY BLUE TCX 041621" }, { id: "cc-ot", code: "OXFORD TAN 15-1306 TCX", name: "OXFORD TAN 15-1306 TCX" });
    db.own = { fabric: [{ id: 475, inventoryId: 13, variant1: "F1", variant2: "DARK DENIM", colorCardId: "cc-dd", quantity: 1.2, isMaster: 0 }, ...extraOwn] };
    db.headers = { fabric: true };
    return db;
  };
  const OFFER = `document.querySelector('[data-testid="missing-bom-lines"]')`;
  const refresh = async (page) => {
    await page.evaluate(`window.__toasts = []`);
    await page.click(REFRESH);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /Style Card data refreshed/.test(m))`, { label: "refreshed" });
    await page.sleep(600); // the missing-lines check runs right after
  };
  const ownFabric = (page) => page.evaluate(`window.__db.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || "", l.quantity])`);
  const F2_UNMAPPED = (db) => { db.own.fabric.push({ id: 477, inventoryId: 13, variant1: "F2", variant2: "", colorCardId: "cc-nb", quantity: 0.85, isMaster: 0 }, { id: 478, inventoryId: 13, variant1: "F2", variant2: "", colorCardId: "cc-ot", quantity: 0.85, isMaster: 0 }); return db; };

  it("Refresh Style Card offers the Style Card's F2 lines the Work Order is missing; adding them keeps F1 (and its DARK DENIM mapping) and Work Order-only lines exactly; the Style Card is unchanged", async () => {
    const db = W217_F2({ extraOwn: [{ id: 476, inventoryId: 99, variant1: "F9", variant2: "", colorCardId: null, quantity: 2 }] }); // a Work Order-only line
    const styleBefore = JSON.stringify(db.styleBom);
    const page = await open(db);
    await refresh(page);
    await page.waitFor(`!!${OFFER}`, { label: "missing lines offered" });
    const offered = await page.evaluate(`[...${OFFER}.querySelectorAll('label')].map((l) => l.textContent.trim())`);
    assert.deepEqual(offered, ["fabric · F2 · NAVY BLUE", "fabric · F2 · OXFORD TAN 15-1306 TCX"], "only the missing F2 lines; F1 is already there");
    assert.deepEqual(await realWrites(page), [], "nothing written by the refresh itself");
    await page.click(`[...${OFFER}.querySelectorAll('button')].find((b) => b.textContent.trim() === "Add ticked lines")`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /2 BOM lines added from the Style Card and mapped to DARK DENIM/.test(m))`, { timeout: 10000, label: "added and mapped" });
    assert.deepEqual(await realWrites(page), [["bom", "fabric"]], "one write: the lines and their mapping together");
    assert.deepEqual(await ownFabric(page), [
      ["F1", "cc-dd", "DARK DENIM", 1.2], ["F9", null, "", 2], // kept exactly, Work Order-only line included (no colour → nothing to map)
      ["F2", "cc-nb", "DARK DENIM", 0.85], ["F2", "cc-ot", "DARK DENIM", 0.85], // the Style Card's lines, mapped by the ONE-row rule
    ]);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-unplaced-colours], [data-cleared-colours]')`), false, "no 'not mapped' warning");
    assert.equal(await page.evaluate(`JSON.stringify(window.__db.styleBom)`), styleBefore, "the Style Card BOM is not changed");
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "no NAVY BLUE / OXFORD TAN production row added");

    // Refreshing again: nothing missing → nothing offered, nothing written (no duplicates).
    await refresh(page);
    assert.equal(await page.evaluate(`!!${OFFER}`), false);
    assert.deepEqual(await realWrites(page), [["bom", "fabric"]]);
  });

  it("unmapped own F2 lines: NAVY BLUE and OXFORD TAN are pending under the ONE Production Color DARK DENIM; Save maps both (each keeps its Material Color); a second Save changes nothing", async () => {
    const page = await open(F2_UNMAPPED(W217_F2()));
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await realWrites(page), [], "viewing writes nothing");
    const t = await saveAndWait(page);
    assert.ok(t.some(([k, m]) => k === "success" && /colours mapped: F2 · NAVY BLUE → DARK DENIM, F2 · OXFORD TAN 15-1306 TCX → DARK DENIM/.test(m)), JSON.stringify(t));
    assert.deepEqual(await ownFabric(page), [["F1", "cc-dd", "DARK DENIM", 1.2], ["F2", "cc-nb", "DARK DENIM", 0.85], ["F2", "cc-ot", "DARK DENIM", 0.85]]);
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "still one Production Color row");
    assert.deepEqual(await pendingLabels(page), []);
    await saveAndWait(page);
    assert.equal((await realWrites(page)).filter((w) => w[0] === "bom").length, 1, "no second BOM write");
  });

  it("the whole W/O-000217 workflow, no manual mapping: Refresh → Add missing F2 lines (mapped in the same step) → Save → Reopen: F1 + both F2 shades under the one DARK DENIM row on separate sub-rows, no warning, no duplicates, the Style Card unchanged", async () => {
    const db = W217_F2();
    const styleBefore = JSON.stringify(db.styleBom);
    const page = await open(db);
    await refresh(page);
    await page.waitFor(`!!${OFFER}`, { label: "missing lines offered" });
    await page.click(`[...${OFFER}.querySelectorAll('button')].find((b) => b.textContent.trim() === "Add ticked lines")`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /2 BOM lines added from the Style Card and mapped to DARK DENIM/.test(m))`, { timeout: 10000, label: "added and mapped" });
    await page.waitFor(`!${OFFER}`, { label: "offer closed" });
    await page.sleep(600);
    assert.deepEqual(await csGrid(page), [["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE"], ["sub", "DARK DENIM", "—", "OXFORD TAN 15-1306 TCX"]], "mapped (not pending), one colour per sub-row");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-unplaced-colours], [data-cleared-colours]')`), false, "no 'not mapped' warning — the data is mapped");
    await saveAndWait(page);
    const expected = [["F1", "cc-dd", "DARK DENIM", 1.2], ["F2", "cc-nb", "DARK DENIM", 0.85], ["F2", "cc-ot", "DARK DENIM", 0.85]];
    assert.deepEqual(await ownFabric(page), expected);
    assert.equal((await realWrites(page)).filter((w) => w[0] === "bom").length, 1, "Save had nothing more to map");
    assert.equal(await page.evaluate(`JSON.stringify(window.__db.styleBom)`), styleBefore, "the Style Card BOM is not changed");

    const reopened = await open(await page.evaluate(`window.__db`));
    assert.deepEqual(await colourRows(reopened), ["DARK DENIM"], "one Production Color — no NAVY BLUE / OXFORD TAN rows");
    assert.deepEqual(await ownFabric(reopened), expected, "saved lines and mappings survive reopening");
    assert.deepEqual(await pendingLabels(reopened), []);
    await refresh(reopened);
    assert.equal(await reopened.evaluate(`!!${OFFER}`), false, "refresh after reopening: nothing missing");
    assert.deepEqual(await ownFabric(reopened), expected, "no duplicates, nothing changed");
  });

  // The C/S Details grid as displayed: per table row, [Color input (production row only), F1 cell, F2 cell].
  const csGrid = (page) => page.evaluate(`(() => {
    const table = [...document.querySelectorAll('table')].find((t) => t.textContent.includes('Total Lots'));
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    return [...table.querySelectorAll('tbody tr')].map((tr) => {
      const prod = tr.hasAttribute('data-production-row') || !tr.hasAttribute('data-assignment-row');
      const cell = (i) => { const td = tr.querySelectorAll('td')[i]; return td ? td.textContent.replace(/\\s+/g, ' ').trim() : null; };
      // Production rows: Color is the first input; material cells sit after the 8 fixed columns.
      if (prod) { const iF1 = heads.indexOf('F1'), iF2 = heads.indexOf('F2'); return ['row', tr.querySelector('input')?.value ?? '', cell(iF1), cell(iF2)]; }
      // Assignment sub-rows hold only the material cells (in header order F1, F2).
      return ['sub', tr.getAttribute('data-assignment-row'), cell(0), cell(1)];
    });
  })()`);

  it("one cell = one Material Color: F2's NAVY BLUE and OXFORD TAN are shown on two vertical sub-rows of the SAME DARK DENIM row (pending, then saved) — never \"NAVY BLUE + OXFORD TAN\", never a second Production Color", async () => {
    const page = await open(F2_UNMAPPED(W217_F2()));
    assert.deepEqual(await csGrid(page), [
      ["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE (pending)"],
      ["sub", "DARK DENIM", "—", "OXFORD TAN 15-1306 TCX (pending)"],
    ], "pending: one assignment per cell, the 2nd F2 colour on its own sub-row");
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "still ONE Production Color");
    await saveAndWait(page);
    const saved = await csGrid(page);
    assert.deepEqual(saved, [
      ["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE"],
      ["sub", "DARK DENIM", "—", "OXFORD TAN 15-1306 TCX"],
    ], "saved: the same layout, from the structured BOM lines");
    assert.ok(!saved.flat().some((c) => typeof c === "string" && / \+ /.test(c)), "no concatenated colours anywhere");
    assert.deepEqual(await page.evaluate(`window.__db.variants.map((v) => v.explanation.split("‖")[0])`), ["DARK DENIM"], "no Production Color record added");
  });

  const W217_MAPPED = (ot = "DARK DENIM") => {
    const db = W217_F2();
    db.own.fabric.push({ id: 477, inventoryId: 13, variant1: "F2", variant2: "DARK DENIM", colorCardId: "cc-nb", quantity: 0.85, isMaster: 0 }, { id: 478, inventoryId: 13, variant1: "F2", variant2: ot, colorCardId: "cc-ot", quantity: 0.85, isMaster: 0 });
    return db;
  };

  it("mapped assignments have no × and there is no 'Map matching colours' action; picking a colour in a cell still works", async () => {
    const page = await open(W217_MAPPED());
    assert.deepEqual(await csGrid(page), [["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE"], ["sub", "DARK DENIM", "—", "OXFORD TAN 15-1306 TCX"]]);
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    const cellButtons = await page.evaluate(`[...document.querySelectorAll('td[data-assignment] button')].map((b) => b.disabled)`);
    assert.ok(cellButtons.length >= 3 && cellButtons.every((d) => d === false), `each assignment cell still opens Choose Color: ${JSON.stringify(cellButtons)}`);
  });

  it("W/O-000217 as saved now (F2 · OXFORD TAN mapped once, then cleared): it is proposed again (pending), nothing written by opening, Save maps exactly it; no 'Cleared' notice", async () => {
    const db = W217_MAPPED();
    db.history = { fabric: [{ inventoryId: 13, variant1: "F1", colorCardId: "cc-dd" }, { inventoryId: 13, variant1: "F2", colorCardId: "cc-nb" }, { inventoryId: 13, variant1: "F2", colorCardId: "cc-ot" }] };
    db.own.fabric[2].variant2 = ""; // OXFORD TAN cleared (its earlier mapping is in the history)
    db.own.fabric.push({ id: 479, inventoryId: 13, variant1: "F3", variant2: "DARK DENIM", colorCardId: "cc-nb", quantity: 0, isMaster: 0 });
    const page = await open(db);
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await pendingLabels(page), ["OXFORD TAN 15-1306 TCX (pending)"]);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-unplaced-colours]')`), false);
    assert.deepEqual(await realWrites(page), [], "viewing writes nothing");
    const t = await saveAndWait(page);
    assert.ok(t.some(([k, m]) => k === "success" && /colours mapped: F2 · OXFORD TAN 15-1306 TCX → DARK DENIM$/.test(m)), JSON.stringify(t));
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""])`),
      [["F1", "cc-dd", "DARK DENIM"], ["F2", "cc-nb", "DARK DENIM"], ["F2", "cc-ot", "DARK DENIM"], ["F3", "cc-nb", "DARK DENIM"]], "only OXFORD TAN changed");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-cleared-colours], [data-unplaced-colours], [data-pending-mapping]')`), false, "nothing left unmapped");
  });

  it("two Production Colors: by position, no wrap — F2 NAVY BLUE → DARK DENIM, OXFORD TAN → BLACK on Save; an explicit mapping is never overwritten", async () => {
    const db = F2_UNMAPPED(W217_F2());
    db.variants = [{ explanation: "DARK DENIM‖8Y", quantity: 10 }, { explanation: "BLACK‖8Y", quantity: 5 }];
    db.own.fabric[0].variant2 = "BLACK"; // F1 · DARK DENIM explicitly mapped to BLACK by the user — the rule would say DARK DENIM
    const page = await open(db);
    assert.deepEqual(await realWrites(page), []);
    await saveAndWait(page);
    assert.deepEqual(await ownFabric(page), [["F1", "cc-dd", "BLACK", 1.2], ["F2", "cc-nb", "DARK DENIM", 0.85], ["F2", "cc-ot", "BLACK", 0.85]]);
    assert.deepEqual(await colourRows(page), ["DARK DENIM", "BLACK"], "no rows added");
  });

  it("a failed mapping write on Save keeps the Work Order's own save, reports the error and leaves the colours pending", async () => {
    const db = F2_UNMAPPED(W217_F2());
    db.failBom = true;
    const page = await open(db);
    const t = await saveAndWait(page);
    assert.ok(t.some(([k, m]) => k === "error" && /Work order saved, but the matching fabric colours could not be mapped: BOM write refused\. They are still shown as pending/.test(m)), JSON.stringify(t));
    assert.ok((await writes(page)).some(([w]) => w === "header"), "the Work Order itself was saved");
    assert.deepEqual(await ownFabric(page), [["F1", "cc-dd", "DARK DENIM", 1.2], ["F2", "cc-nb", "", 0.85], ["F2", "cc-ot", "", 0.85]], "BOM unchanged");
    assert.deepEqual(await pendingLabels(page), ["NAVY BLUE (pending)", "OXFORD TAN 15-1306 TCX (pending)"]);
    // Once writing works again, the next Save maps them.
    await page.evaluate(`window.__db.failBom = false`);
    await saveAndWait(page);
    assert.deepEqual(await ownFabric(page), [["F1", "cc-dd", "DARK DENIM", 1.2], ["F2", "cc-nb", "DARK DENIM", 0.85], ["F2", "cc-ot", "DARK DENIM", 0.85]]);
  });

  // ── W/O-000217 as saved on 2026-11-27: ONE row (DARK DENIM, with quantities), every Fabric line mapped to it
  //    by the one-row rule; SC-2026-8605 since has a 2nd Colorway MIXED GRAY R-5, and its Fabric BOM is now
  //    F1 · DARK DENIM, F2 · OXFORD TAN, F3 · NAVY BLUE (the Work Order's own F2 has NAVY BLUE + OXFORD TAN). ──
  const W217_LIVE = () => {
    const style = [
      styleLine("s1", { variant: "F1", fabricInventoryId: 13, colorCardId: "cc-dd", colorCard: { code: "DARK DENIM" } }),
      styleLine("s2", { variant: "F2", fabricInventoryId: 13, colorCardId: "cc-ot", colorCard: { code: "OXFORD TAN 15-1306 TCX" } }),
      styleLine("s3", { variant: "F3", fabricInventoryId: 13, colorCardId: "cc-nb", colorCard: { code: "NAVY BLUE" } }),
    ];
    const db = W217({ colorways: [{ swatchCardId: "cc-dd", colorName: "DARK DENIM" }, { swatchCardId: "cc-mg", colorName: "MIXED GRAY R-5" }] }, style,
      [{ explanation: "DARK DENIM‖8Y", quantity: 12, unitPrice: 3 }, { explanation: "DARK DENIM‖10Y", quantity: 7, unitPrice: 3 }]);
    db.colors.push({ id: "cc-dd", code: "DARK DENIM", name: "DARK DENIM" }, { id: "cc-nb", code: "NAVY BLUE", name: "NAVY BLUE TCX 041621" },
      { id: "cc-ot", code: "OXFORD TAN 15-1306 TCX", name: "OXFORD TAN 15-1306 TCX" }, { id: "cc-mg", code: "MIXED GRAY R-5", name: "MIXED GRAY R-5" });
    db.own = { fabric: [
      { id: 494, inventoryId: 13, variant1: "F1", variant2: "DARK DENIM", colorCardId: "cc-dd", quantity: 1.2, isMaster: 0 },
      { id: 495, inventoryId: 13, variant1: "F2", variant2: "DARK DENIM", colorCardId: "cc-nb", quantity: 0.8, isMaster: 0 },
      { id: 496, inventoryId: 13, variant1: "F2", variant2: "DARK DENIM", colorCardId: "cc-ot", quantity: 0.8, isMaster: 0 },
      { id: 497, inventoryId: 13, variant1: "F3", variant2: "DARK DENIM", colorCardId: "cc-nb", quantity: 0.3, isMaster: 0 },
    ] };
    db.headers = { fabric: true };
    return db;
  };
  // C/S Details as displayed: per table row [kind, Production Color, F1, F2, F3].
  const csGrid3 = (page) => page.evaluate(`(() => {
    const table = [...document.querySelectorAll('table')].find((t) => t.textContent.includes('Total Lots'));
    const heads = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const mats = ['F1', 'F2', 'F3'].map((m) => heads.indexOf(m));
    let current = '';
    return [...table.querySelectorAll('tbody tr')].map((tr) => {
      const tds = tr.querySelectorAll('td'); const text = (td) => td ? td.textContent.replace(/\\s+/g, ' ').trim() : null;
      if (tr.hasAttribute('data-production-row')) { current = tr.querySelector('input')?.value ?? ''; return ['row', current, ...mats.map((i) => text(tds[i]))]; }
      return ['sub', current, ...[0, 1, 2].map((i) => text(tds[i]))];
    }).filter((r) => r[1] !== undefined);
  })()`);
  const ownFabricAll = (page) => page.evaluate(`window.__db.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || "", l.quantity])`);
  const savedVariants = (page) => page.evaluate(`window.__db.variants.map((v) => [v.explanation, Number(v.quantity)])`);
  const REMAPPED = [["F1", "cc-dd", "DARK DENIM", 1.2], ["F2", "cc-nb", "DARK DENIM", 0.8], ["F2", "cc-ot", "MIXED GRAY R-5", 0.8], ["F3", "cc-nb", "DARK DENIM", 0.3]];

  it("W/O-000217 live: opening adds nothing (no row, nothing pending, nothing written); Refresh Style Card adds the missing Colorway MIXED GRAY R-5 as a row and shows F2 · OXFORD TAN moving to it (pending) — F1 and F3 stay on DARK DENIM", async () => {
    const page = await open(W217_LIVE());
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "viewing does not add rows");
    assert.deepEqual(await pendingLabels(page), []);
    assert.deepEqual(await realWrites(page), []);
    await refresh(page);
    assert.deepEqual(await colourRows(page), ["DARK DENIM", "MIXED GRAY R-5"], "the Colorway's row appended after the existing one");
    assert.ok((await toasts(page)).some(([k, m]) => k === "info" && /rows added from the Style Card Colorways: MIXED GRAY R-5/.test(m)));
    assert.deepEqual(await csGrid3(page), [
      ["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE", "NAVY BLUE"],
      ["row", "MIXED GRAY R-5", "Select...", "OXFORD TAN 15-1306 TCX (pending)", "Select..."],
    ], "one colour per cell; F1 and F3 not duplicated onto MIXED GRAY R-5");
    assert.deepEqual(await realWrites(page), [], "Refresh writes nothing");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-unplaced-colours]')`), false);
    // Refreshing again adds no second row.
    await refresh(page);
    assert.deepEqual(await colourRows(page), ["DARK DENIM", "MIXED GRAY R-5"]);
  });

  it("W/O-000217 live: Save (no Refresh needed) adds the MIXED GRAY R-5 row and re-maps F2 · OXFORD TAN → MIXED GRAY R-5; NAVY BLUE, F1, F3, DARK DENIM's quantities and the Style Card stay; reopen + Save again change nothing", async () => {
    const db = W217_LIVE();
    const styleBefore = JSON.stringify([db.styleBom, db.styleCard]);
    const page = await open(db);
    const t = await saveAndWait(page);
    const ok = t.find(([k, m]) => k === "success" && /^Work order saved/.test(m))[1];
    assert.match(ok, /Production Color rows added from the Style Card Colorways: MIXED GRAY R-5/);
    assert.match(ok, /colours mapped: F2 · OXFORD TAN 15-1306 TCX → MIXED GRAY R-5$/);
    assert.deepEqual(await ownFabricAll(page), REMAPPED);
    assert.deepEqual(await savedVariants(page), [
      ["DARK DENIM‖8Y", 12], ["DARK DENIM‖10Y", 7], ["MIXED GRAY R-5‖8Y", 0], ["MIXED GRAY R-5‖10Y", 0],
    ], "DARK DENIM's quantities unchanged; the new row starts at zero (no invented quantity)");
    assert.equal(await page.evaluate(`JSON.stringify([window.__db.styleBom, window.__db.styleCard])`), styleBefore, "the Style Card (Colorways and BOM) is not changed");

    const reopened = await open(await page.evaluate(`window.__db`));
    assert.deepEqual(await colourRows(reopened), ["DARK DENIM", "MIXED GRAY R-5"]);
    assert.deepEqual(await csGrid3(reopened), [
      ["row", "DARK DENIM", "DARK DENIM", "NAVY BLUE", "NAVY BLUE"],
      ["row", "MIXED GRAY R-5", "Select...", "OXFORD TAN 15-1306 TCX", "Select..."],
    ], "saved: both rows and their mappings");
    assert.deepEqual(await pendingLabels(reopened), []);
    await saveAndWait(reopened);
    assert.deepEqual((await realWrites(reopened)).filter((w) => w[0] === "bom"), [], "nothing left to map — no re-map once 2 rows are saved");
    assert.deepEqual(await ownFabricAll(reopened), REMAPPED);
    assert.deepEqual((await savedVariants(reopened)).map(([e]) => e), ["DARK DENIM‖8Y", "DARK DENIM‖10Y", "MIXED GRAY R-5‖8Y", "MIXED GRAY R-5‖10Y"], "no duplicate rows");
  });

  it("two rows ALREADY saved: no re-map — a saved F2 · OXFORD TAN → DARK DENIM mapping is kept (explicit mappings are only re-derived on the ONE → 2+ change)", async () => {
    const db = W217_LIVE();
    db.variants.push({ explanation: "MIXED GRAY R-5‖8Y", quantity: 0 }, { explanation: "MIXED GRAY R-5‖10Y", quantity: 0 });
    const page = await open(db);
    assert.deepEqual(await pendingLabels(page), []);
    await saveAndWait(page);
    assert.deepEqual((await realWrites(page)).filter((w) => w[0] === "bom"), []);
    assert.equal((await ownFabricAll(page))[2][2], "DARK DENIM");
  });

  it("a Material Color is never duplicated across Production Colors: a variant with ONE colour (F3 · NAVY BLUE) stays on DARK DENIM only", async () => {
    const page = await open(W217_LIVE());
    await saveAndWait(page);
    const f3 = (await ownFabricAll(page)).filter(([v]) => v === "F3");
    assert.deepEqual(f3, [["F3", "cc-nb", "DARK DENIM", 0.3]], "one line, one Production Color — no copy for MIXED GRAY R-5");
  });

  it("Save writes the filled colours; reopening shows exactly them (no duplicates, no re-fill on top)", async () => {
    const page = refreshedPage;
    await page.click(button("Save"));
    await page.waitFor(`(window.__writes || []).some((w) => w[0] === "variants")`, { timeout: 10000, label: "saved" });
    const reopened = await open(await page.evaluate(`window.__db`));
    assert.deepEqual(await colourRows(reopened), ["CRIMSON", "NAVY", "GREEN"], "saved exactly; no Colorway added twice");
    assert.equal(await reopened.evaluate(`!!${BANNER}`), false);
  });
});
