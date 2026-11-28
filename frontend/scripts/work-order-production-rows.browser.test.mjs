// Work Order C/S Details — missing Production Color rows, in the REAL page (headless Chrome/Edge),
// rendered in React.StrictMode as `next dev` renders it, against a fake backend that KEEPS what Save
// writes (so "reopen" reads the saved state back). Data = W/O-000216 / SC-2026-8611 as saved:
// F1 = DARK DENIM, 19-5414 TCX, MIXED GRAY R-5; F2 = DARK DENIM; one DARK DENIM Production Color row.
// Regression: StrictMode's double mount load() replaced the rows after they were added, and the
// "added once" guard then refused to add them again — only DARK DENIM + the warning remained.
// Run: node --test scripts/work-order-production-rows.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { compileAppCss } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();
const SC = "5629d60c-3a9f-402e-b75b-64e3e931e2a5";
const DD = "cc-dd", JB = "cc-jb", MG = "cc-mg", T1 = "cc-t1", T2 = "cc-t2", T3 = "cc-t3";
const DARK = "DARK DENIM", JUNE = "19-5414 TCX", GRAY = "MIXED GRAY R-5";

const styleLine = (id, lineType, sortOrder, variant, inv, colorCardId) => ({ id, lineType, sortOrder, variant, fabricInventoryId: inv, colorCardId, quantity: "0.85", mainFabric: false });
const ownLine = (id, lineType, variant1, inv, colorCardId, variant2) => ({ id, inventoryId: inv, variant1, variant2, colorCardId, quantity: 0.85, isMaster: 0, bomSource: "style-card" });
const W216 = () => ({
  wo: { id: 249, workOrderNo: "W/O-000216", styleCardId: SC, workOrderDate: "2026-11-13" },
  items: [{ id: 326, explanation: "JOGGERS PANT" }],
  variants: [{ explanation: `${DARK}‖3Y`, quantity: 1033 }, { explanation: `${DARK}‖4Y`, quantity: 1374 }],
  styleCard: { id: SC, styleNumber: "SC-2026-8611", title: "JOGGERS PANT", sizes: ["3Y", "4Y"], colorways: [] },
  styleBom: [styleLine("s0", "fabric", 0, "F1", 35, DD), styleLine("s1", "fabric", 1, "F1", 35, JB), styleLine("s2", "fabric", 2, "F1", 35, MG), styleLine("s3", "fabric", 3, "F2", 36, DD)],
  // The Work Order's own BOM after the earlier Save (F1/F2 DARK DENIM mapped).
  own: { fabric: [ownLine(1, "fabric", "F1", 35, DD, DARK), ownLine(2, "fabric", "F1", 35, JB, null), ownLine(3, "fabric", "F1", 35, MG, null), ownLine(4, "fabric", "F2", 36, DD, DARK)] },
  colors: [
    { id: DD, code: DARK, name: DARK }, { id: JB, code: JUNE, name: "JUNE BUG 19-5414 TCX" }, { id: MG, code: GRAY, name: GRAY },
    { id: T1, code: "TRIM-A", name: "TRIM A" }, { id: T2, code: "TRIM-B", name: "TRIM B" }, { id: T3, code: "TRIM-C", name: "TRIM C" },
  ],
});

// W/O-000216 with TWO Production Colors (DARK DENIM + 19-5414 TCX, 50 pcs in 3Y). One Production Color takes every
// colour (2026-11-26); with 2+ rows the approved rule still adds the row F1's 3rd colour (MIXED GRAY R-5) needs.
const W216_TWO = () => { const db = W216(); db.variants.push({ explanation: `${JUNE}‖3Y`, quantity: 50 }); return db; };

// The fake backend: reads from window.__db, Save writes back into it (and is logged in window.__writes).
const API_STUB = String.raw`
const db = () => window.__db;
const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(w); };
// Like WorkOrderService.listBomMappingHistory: every (material, colour) ever SAVED with a Production Color.
const initialized = (lt) => !!(db().headers || {})[lt] || (db().own[lt] || []).length > 0;
const remember = (lt, lines) => { const h = (db().history ||= {}); const k = (l) => [l.inventoryId, l.variant1, l.colorCardId].join("|"); const seen = new Set((h[lt] ||= []).map(k)); for (const l of lines) if (String(l.variant2 || "").trim() && l.colorCardId && !seen.has(k(l))) { seen.add(k(l)); h[lt].push({ inventoryId: l.inventoryId, variant1: l.variant1, colorCardId: l.colorCardId }); } };
for (const [lt, lines] of Object.entries(window.__db.own || {})) remember(lt, lines);
const known = {
  "legacyErpApi.workOrders.get": () => out(db().wo),
  "legacyErpApi.workOrders.listItems": () => out(db().items),
  "legacyErpApi.workOrders.listItemVariants": () => out(db().variants),
  "legacyErpApi.workOrders.listBom": (id, lt) => out(db().own[lt] || []),
  "legacyErpApi.workOrders.previewBomTransferFromStyleCard": (id, sc, lt) => out({ styleCardId: sc, lineTypes: [lt], lines: { [lt]: db().styleBom.filter((l) => l.lineType === lt).map((l) => ({ inventoryId: l.fabricInventoryId, variant1: l.variant, colorCardId: l.colorCardId, quantity: 0.85, isMaster: 0 })) } }),
  "legacyErpApi.workOrders.requirements.getManufacturingQuantity": () => { const by = new Map(); for (const v of db().variants) { const c = String(v.explanation).split("‖")[0].toLowerCase(); by.set(c, (by.get(c) || 0) + Number(v.quantity || 0)); } return out({ byColor: [...by].map(([color, quantity]) => ({ color, quantity })) }); },
  "legacyErpApi.workOrders.bomMappingHistory": (id, lt) => out((db().history || {})[lt] || []),
  // Order History (GET :id/history) — logs which Work Order was asked for; serves window.__db.orderHistory.
  "legacyErpApi.workOrders.history": (id) => { (window.__historyCalls = window.__historyCalls || []).push(id); return out(db().orderHistory || { header: { id, workOrderNo: null }, rows: [] }); },
  // Like WorkOrderService: a type is INITIALIZED once a write carried lines (its header); zero lines to an
  // uninitialized type is a no-op; bom-status reports it.
  "legacyErpApi.workOrders.bomStatus": () => out(Object.fromEntries(["fabric", "trim", "ornament", "process"].map((lt) => [lt, { initialized: initialized(lt), lines: (db().own[lt] || []).length }]))),
  "legacyErpApi.workOrders.upsertBom": (id, lt, lines) => { if (!lines.length && !initialized(lt)) return out([]); write(["bom", lt]); (db().headers ||= {})[lt] = true; remember(lt, lines); db().own[lt] = lines.map((l, i) => ({ ...l, id: 100 + i })); return out(db().own[lt]); },
  "legacyErpApi.workOrders.update": () => { write(["header"]); return out(db().wo); },
  "legacyErpApi.workOrders.upsertItems": () => { write(["items"]); return out(db().items); },
  "legacyErpApi.workOrders.upsertItemVariants": (id, rows) => { write(["variants"]); db().variants = rows.map((r) => ({ explanation: r.explanation, quantity: r.quantity, unitPrice: r.unitPrice })); return out(db().variants); },
  "plmApi.styleCards.get": () => out(db().styleCard),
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
  // Records which report would open, for which record (the real one lists the company's reports and opens the view).
  "@/components/reports/open-document-report": `exports.openDocumentReport = async (_router, target, record) => { (window.__opened = window.__opened || []).push({ target, record }); };`,
  "@/components/legacy-erp/yarn-requirement-report": `exports.materialRequirementActions = () => [];`,
  "@/components/custom-fields/customized-fields-panel": `const React = require("react"); exports.CustomizedFieldsPanel = React.forwardRef(function P(_p, ref) { React.useImperativeHandle(ref, () => ({ validate: () => true, save: async () => {}, isDirty: () => false })); return null; });`,
  "@/components/legacy-erp/stored-image": `exports.StoredImage = () => null;`,
  "@/components/legacy-erp/master-autocomplete-field": `exports.MasterAutocompleteField = () => null;`,
  "@/app/[company]/(auth)/plm/_components/select-sizes-dialog": `exports.SelectSizesDialog = () => null;`,
  "@/lib/store/workspace-store": `const s = { tabs: [], activeKey: null, updateTabHref() {}, setTabTitle() {}, openTab() {}, closeTab() {} }; const use = (sel) => (sel ? sel(s) : s); use.getState = () => s; use.setState = () => {}; use.subscribe = () => () => {}; exports.useWorkspaceStore = use;`,
  "next/link": link, "@/components/app-link": link,
  "next/navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {}, prefetch() {} }); exports.usePathname = () => "/legacy-erp/work-orders"; exports.useSearchParams = () => new URLSearchParams("id=249&mode=edit"); exports.useParams = () => ({});`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/work-orders";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_router, href) => { (window.__navigated = window.__navigated || []).push(href); }; exports.replaceWorkspaceUrl = () => {};`,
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
let jsRealBomTab; // the same page with the REAL BOM tab (BomTab) — its panel and grid keep their own copy of the BOM
const pages = [];
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
/** Opens the Work Order screen on `db` (a fresh page = closing and reopening the Work Order). */
async function open(db, { width = 1600, css = "", realBomTab = false, ready = null } = {}) {
  js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "work-order-page.harness.tsx"), { stubs: STUBS });
  if (realBomTab) jsRealBomTab ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "work-order-page.harness.tsx"), { stubs: Object.fromEntries(Object.entries(STUBS).filter(([k]) => !k.endsWith("_components/bom-tab"))) });
  const script = realBomTab ? jsRealBomTab : js;
  const page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)};</script><script>${script.replace(/<\/script/g, "<\\/script")}</script></body>`, { width, height: 1000 });
  pages.push(page);
  await page.waitFor(ready ?? MATERIALS_SHOWN, { timeout: 60000, label: "C/S Details ready" });
  await settle(page);
  return page;
}
const MATERIALS_SHOWN = `!!document.querySelector('[data-resize-handle^="dyn:mat:"]')`; // C/S Details has its BOM material columns
const button = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const settle = (page) => page.sleep(1500);
// Production Color rows on C/S Details: [colour, ...size quantities] (the rows whose colour input is not the style row).
const rows = (page) => page.evaluate(`[...document.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value))
  .filter((v) => v.length && v[0] !== "JOGGERS PANT" && !/^SC-/.test(v[0])).map((v) => v[0])`);
const qtyOf = (page, colour) => page.evaluate(`(() => { const tr = [...document.querySelectorAll('tbody tr')].find((t) => t.querySelector('input')?.value === ${JSON.stringify(colour)});
  return tr ? [...tr.querySelectorAll('input[type=number], input[inputmode]')].map((i) => i.value) : null; })()`);
const pending = (page) => page.evaluate(`[...document.querySelectorAll('[data-pending-mapping=true]')].map((s) => s.firstChild.textContent.trim())`);
const warning = (page) => page.evaluate(`document.querySelector('[data-unplaced-colours]')?.textContent ?? null`);
const writes = (page) => page.evaluate(`window.__writes || []`);
const toasts = (page) => page.evaluate(`window.__toasts || []`);

// W/O-000216 as saved on 2026-11-22 03:57:31: three rows; F1 → rows 1–3; F2 → DARK DENIM, plus
// F2 · NAVY BLUE → row 2 chosen BY HAND (a manual Select appended that line — NAVY is not on the Style Card).
const NAVY = "cc-navy";
const W216_NAVY = () => {
  const db = W216();
  db.colors.push({ id: NAVY, code: "NAVY BLUE", name: "NAVY BLUE" });
  db.variants = [DARK, JUNE, GRAY].flatMap((c, i) => [{ explanation: `${c}‖3Y`, quantity: i ? 0 : 1033 }, { explanation: `${c}‖4Y`, quantity: i ? 0 : 1374 }]);
  db.own.fabric = [ownLine(1, "fabric", "F1", 35, DD, DARK), ownLine(2, "fabric", "F1", 35, JB, JUNE), ownLine(3, "fabric", "F1", 35, MG, GRAY), ownLine(4, "fabric", "F2", 36, DD, DARK), ownLine(5, "fabric", "F2", 36, NAVY, JUNE)];
  return db;
};
const bomState = (page) => page.evaluate(`window.__db.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""])`);
/** No manual mapping UI on C/S Details (2026-11-27): no ×, no Map matching colours, no "Cleared" notice / Map again. */
const manualUi = (page) => page.evaluate(`({ clear: document.querySelectorAll('button[aria-label^="Clear "]').length, map: !!${button("Map matching colours")}, cleared: !!document.querySelector('[data-cleared-colours]'), again: !!${button("Map again")} })`);
const NO_MANUAL_UI = { clear: 0, map: false, cleared: false, again: false };
const saveAndSettle = async (page, label = "saved") => {
  await page.evaluate(`window.__toasts = []`);
  await page.click(button("Save"));
  await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label });
  await settle(page);
};

describe("C/S Details — each variant's colour order is the Work Order's OWN BOM (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("W/O-000216 with F2 · NAVY BLUE on its own BOM (not on the Style Card): no × anywhere; once unmapped it is proposed again by its own-BOM position (F2's 2nd colour → row 19-5414 TCX); Save maps it; reopen → Save change nothing", async () => {
    const page = await open(W216_NAVY());
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await pending(page), [], "nothing automatic on open — everything is mapped");
    const db = await page.evaluate(`window.__db`);
    db.own.fabric[4].variant2 = ""; // the manual NAVY BLUE mapping removed (e.g. on the BOM tab)
    const p = await open(db);
    assert.deepEqual(await pending(p), ["NAVY BLUE"], "F2's own colours are DARK DENIM, NAVY BLUE: NAVY BLUE is F2's 2nd → row 2 (pending)");
    assert.deepEqual(await writes(p), [], "viewing writes nothing");
    await saveAndSettle(p);
    const AFTER = [["F1", DD, DARK], ["F1", JB, JUNE], ["F1", MG, GRAY], ["F2", DD, DARK], ["F2", NAVY, JUNE]];
    assert.deepEqual(await bomState(p), AFTER);
    assert.match((await toasts(p)).find(([k, m]) => k === "success" && /^Work order saved/.test(m))[1], /colours mapped: F2 · NAVY BLUE → 19-5414 TCX$/);
    const reopened = await open(await p.evaluate(`window.__db`));
    assert.deepEqual(await rows(reopened), [DARK, JUNE, GRAY]);
    assert.deepEqual(await pending(reopened), []);
    assert.equal(await warning(reopened), null);
    assert.deepEqual(await writes(reopened), [], "viewing writes nothing");
    await saveAndSettle(reopened, "saved again");
    assert.deepEqual(await bomState(reopened), AFTER, "repeated Save; no line added");
  });
});

// W/O-000216 fully mapped and saved: F1 → DARK DENIM / 19-5414 TCX / MIXED GRAY R-5, F2 → DARK DENIM.
const W216_SAVED = () => {
  const db = W216();
  db.variants = [DARK, JUNE, GRAY].flatMap((c, i) => [{ explanation: `${c}‖3Y`, quantity: i ? 0 : 1033 }, { explanation: `${c}‖4Y`, quantity: i ? 0 : 1374 }]);
  db.own.fabric = [ownLine(1, "fabric", "F1", 35, DD, DARK), ownLine(2, "fabric", "F1", 35, JB, JUNE), ownLine(3, "fabric", "F1", 35, MG, GRAY), ownLine(4, "fabric", "F2", 36, DD, DARK)];
  return db;
};
const W216_MAPPED = [["F1", DD, DARK], ["F1", JB, JUNE], ["F1", MG, GRAY], ["F2", DD, DARK]];

describe("Automatic mapping — a Style Card colour cleared earlier is mapped again by Save (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("F1 · 19-5414 TCX mapped once then cleared (in the mapping history): pending again, nothing written by opening; Save maps it to row 19-5414 TCX; reopen + Save again change nothing; rows and quantities unchanged", async () => {
    const db = W216_SAVED();
    db.history = { fabric: db.own.fabric.map((l) => ({ inventoryId: l.inventoryId, variant1: l.variant1, colorCardId: l.colorCardId })) }; // all mapped once
    db.own.fabric[1].variant2 = null; // ...then F1 · 19-5414 TCX cleared
    const page = await open(db);
    assert.deepEqual(await page.evaluate(`!!(window.__db.history.fabric || []).find((h) => h.colorCardId === ${JSON.stringify(JB)})`), true, "history says it was mapped before");
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual(await pending(page), [JUNE], "proposed again for its row");
    assert.equal(await warning(page), null);
    assert.deepEqual(await writes(page), [], "viewing writes nothing");
    await saveAndSettle(page);
    assert.match((await toasts(page)).find(([k, m]) => k === "success" && /^Work order saved/.test(m))[1], /colours mapped: F1 · 19-5414 TCX → 19-5414 TCX$/);
    const saved = await page.evaluate(`window.__db`);
    assert.deepEqual(saved.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""]), W216_MAPPED, "only that colour changed");
    assert.deepEqual(saved.variants.map((v) => [v.explanation, Number(v.quantity)]), W216_SAVED().variants.map((v) => [v.explanation, v.quantity]));

    const reopened = await open(saved);
    assert.deepEqual(await rows(reopened), [DARK, JUNE, GRAY], "no row added or removed");
    assert.deepEqual(await pending(reopened), []);
    assert.deepEqual(await writes(reopened), [], "viewing writes nothing");
    await saveAndSettle(reopened, "saved again");
    assert.deepEqual(await bomState(reopened), W216_MAPPED, "no line added");
    assert.equal((await reopened.evaluate(`window.__writes || []`)).filter((w) => w[0] === "bom").length, 0, "nothing left to map");
  });
});

describe("C/S Details — missing Production Color rows (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let page;
  let ddQty;

  it("ONE Production Color (W/O-000216 as saved, 2026-11-26 rule): no rows are added — F1's other colours are pending in the DARK DENIM row; nothing is written", async () => {
    const one = await open(W216());
    assert.deepEqual(await rows(one), [DARK], "no 19-5414 TCX / MIXED GRAY R-5 garment rows");
    const p = (await pending(one)).join(" ");
    assert.ok(p.includes(JUNE) && p.includes(GRAY), `F1's 2nd and 3rd colours pending under DARK DENIM: ${p}`);
    assert.equal(await warning(one), null, "no colour left out");
    assert.equal((await toasts(one)).filter(([, m]) => /rows added/.test(m)).length, 0);
    assert.deepEqual(await writes(one), []);
  });

  it("two Production Colors (DARK DENIM + 19-5414 TCX): MIXED GRAY R-5's row is added once; F1 fills rows 2 and 3; DARK DENIM keeps its quantities; nothing is written", async () => {
    page = await open(W216_TWO());
    assert.deepEqual(await rows(page), [DARK, JUNE, GRAY]);
    assert.deepEqual(await pending(page), [JUNE, GRAY], "F1's 2nd and 3rd colours, pending in rows 2 and 3 (F2 stays blank there)");
    assert.equal(await warning(page), null, "no colour left out");
    ddQty = await qtyOf(page, DARK);
    assert.ok(ddQty.includes("1033") && ddQty.includes("1374"), `DARK DENIM quantities kept: ${ddQty}`);
    assert.ok((await qtyOf(page, GRAY)).every((v) => v === "" || v === "0"), "the new row starts empty (saved as 0 — see the Save test)");
    assert.deepEqual(await writes(page), [], "viewing writes nothing");
    assert.equal((await toasts(page)).filter(([, m]) => /rows added/.test(m)).length, 1, "announced once, despite StrictMode's double load");
  });

  it("Refresh Style Card keeps the rows (no duplicate, nothing written)", async () => {
    await page.click(`document.querySelector('[title="Refresh Style Code/Name from the current Style Card record"]')`);
    await page.waitFor(`(window.__toasts || []).some(([, m]) => m === "Style Card data refreshed")`, { label: "refreshed" });
    await settle(page);
    assert.deepEqual(await rows(page), [DARK, JUNE, GRAY]);
    assert.deepEqual(await writes(page), []);
  });

  it("switching away from C/S Details and back keeps the rows (no duplicate)", async () => {
    await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === "Price")`);
    await settle(page);
    await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === "C/S Details")`);
    await page.waitFor(MATERIALS_SHOWN, { label: "back on C/S Details" });
    await settle(page);
    assert.deepEqual(await rows(page), [DARK, JUNE, GRAY]);
    assert.deepEqual(await writes(page), []);
  });

  it("Save writes the rows and the mappings; reopening shows them saved — no duplicate row, nothing pending, nothing written", async () => {
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label: "saved" });
    await settle(page);
    const saved = await page.evaluate(`window.__db`);
    assert.deepEqual(saved.variants.map((v) => [v.explanation, Number(v.quantity)]), [
      [`${DARK}‖3Y`, 1033], [`${DARK}‖4Y`, 1374], [`${JUNE}‖3Y`, 50], [`${JUNE}‖4Y`, 0], [`${GRAY}‖3Y`, 0], [`${GRAY}‖4Y`, 0],
    ]);
    assert.deepEqual(saved.own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2]), [["F1", DD, DARK], ["F1", JB, JUNE], ["F1", MG, GRAY], ["F2", DD, DARK]]);
    assert.deepEqual(await rows(page), [DARK, JUNE, GRAY], "after Save's own reload");

    const reopened = await open(saved);
    assert.deepEqual(await rows(reopened), [DARK, JUNE, GRAY]);
    assert.deepEqual(await pending(reopened), []);
    assert.equal(await warning(reopened), null);
    assert.deepEqual(await writes(reopened), []);
    assert.equal((await toasts(reopened)).filter(([, m]) => /rows added/.test(m)).length, 0);
  });

  it("a row the user deletes stays deleted (its colour is reported instead)", async () => {
    const p = await open(W216_TWO());
    await p.click(`[...document.querySelectorAll('tbody tr')].find((t) => t.querySelector('input')?.value === ${JSON.stringify(GRAY)}).querySelector('td:last-child button')`);
    await settle(p);
    assert.deepEqual(await rows(p), [DARK, JUNE]);
    assert.match(await warning(p), /F1 · MIXED GRAY R-5/);
  });

  it("Trim colours never add rows; a manual mapping is kept", async () => {
    const db = W216_TWO();
    db.styleBom.push(styleLine("t0", "trim", 0, "T1", 50, T1), styleLine("t1", "trim", 1, "T1", 50, T2), styleLine("t2", "trim", 2, "T1", 50, T3), styleLine("t3", "trim", 3, "T1", 50, T1));
    // By hand: F1 · MIXED GRAY R-5 → DARK DENIM row (its 2nd/3rd colour no longer needs a 3rd row).
    db.own.fabric[2].variant2 = DARK;
    const p = await open(db);
    assert.deepEqual(await rows(p), [DARK, JUNE], "only the row F1's unmapped 2nd colour needs; the Trim's 3 colours add none");
    // Its never-initialized Trim (the Style Card's, 4 lines / 3 colours) is pending too — by position, no wrap:
    // TRIM-A → DARK DENIM, TRIM-B → 19-5414 TCX, TRIM-C has no row and is reported (Trim never adds rows).
    const pend = await pending(p);
    assert.ok(pend.includes(JUNE) && pend.includes("TRIM-A") && pend.includes("TRIM-B") && !pend.includes("TRIM-C"), JSON.stringify(pend));
    assert.match((await warning(p)) ?? "", /T1 · TRIM-C/);
    assert.deepEqual(await writes(p), []);
  });
});

// ── Excel-style resizable C/S Details columns (hooks/use-grid-columns.ts, storageKey "workOrderCsDetailsGrid") ──
const F1 = "dyn:mat:fabric:variant:f1", F2 = "dyn:mat:fabric:variant:f2", SIZE3Y = "dyn:size:3Y";
const colWidth = (page, key) => page.evaluate(`Math.round(document.querySelector('th[data-cs-col="${key}"]').getBoundingClientRect().width)`);
const handle = (key) => `document.querySelector('[data-resize-handle="${key}"]')`;
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 2, `${label}: ${actual} ≈ ${expected}`);

describe("C/S Details — Excel-style resizable columns (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let page;
  let css; // the app's real Tailwind CSS — the resize handles and table-fixed layout need it

  it("every data column has a resize handle keyed by a stable ID (F1/F2 by material, sizes by size); action columns have none", async () => {
    css = await compileAppCss(FRONTEND);
    page = await open(W216_TWO(), { css }); // two Production Colors: the row-adding rule applies
    const keys = await page.evaluate(`[...document.querySelectorAll('[data-resize-handle]')].map((h) => h.dataset.resizeHandle)`);
    assert.deepEqual(keys, ["color", "customerOrderNo", "partOrderNo", "explanation", "deliveryDate", "price", "surplus", "lot", F1, F2, SIZE3Y, "dyn:size:4Y", "total"]);
    near(await colWidth(page, F1), 130, "F1 default = the previous fixed width");
    near(await colWidth(page, SIZE3Y), 70, "size default");
  });

  it("drag right widens, drag left narrows, never below the minimum; neighbours keep their widths; no cell action fires", async () => {
    const f2Before = await colWidth(page, F2);
    await page.drag(handle(F1), 70);
    await page.sleep(200);
    near(await colWidth(page, F1), 200, "F1 wider");
    near(await colWidth(page, F2), f2Before, "F2 unchanged");
    await page.drag(handle(F1), -100);
    await page.sleep(200);
    near(await colWidth(page, F1), 100, "F1 narrower");
    await page.drag(handle(F1), -300);
    await page.sleep(200);
    near(await colWidth(page, F1), 70, "F1 stops at its minimum");
    await page.drag(handle(F1), 50);
    await page.drag(handle(F2), 40);
    await page.drag(handle(SIZE3Y), 30);
    await page.sleep(200);
    near(await colWidth(page, F1), 120, "F1");
    near(await colWidth(page, F2), 170, "F2");
    near(await colWidth(page, SIZE3Y), 100, "3Y");
    assert.equal(await page.evaluate(`!!document.querySelector('[role=dialog]')`), false, "no colour lookup / dialog opened by a resize");
    const tableWidth = await page.evaluate(`Math.round(document.querySelector('th[data-cs-col="color"]').closest('table').getBoundingClientRect().width)`);
    const sum = await page.evaluate(`[...document.querySelectorAll('th[data-cs-col]')].reduce((s, th) => s + th.getBoundingClientRect().width, 0)`);
    near(tableWidth, Math.round(sum), "columns fill the table exactly — nothing overlaps or is pushed out");
  });

  it("mapping, pending cells and Save are unchanged by resizing", async () => {
    assert.deepEqual(await rows(page), [DARK, JUNE, GRAY]);
    assert.deepEqual(await pending(page), [JUNE, GRAY]);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label: "saved" });
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric.map((l) => [l.variant1, l.variant2])`), [["F1", DARK], ["F1", JUNE], ["F1", GRAY], ["F2", DARK]]);
  });

  it("widths survive switching tabs and a page refresh (reopening the Work Order in this browser tab)", async () => {
    // (the previous step's Save reloads the screen — wait until it is back)
    await page.waitFor(`!!document.querySelector('th[data-cs-col="${F1}"]') && [...document.querySelectorAll('[role=tab]')].some((t) => t.textContent.trim() === "Price")`, { timeout: 15000, label: "screen reloaded after Save" });
    await settle(page);
    await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === "Price")`);
    await settle(page);
    await page.click(`[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === "C/S Details")`);
    await page.waitFor(`!!document.querySelector('th[data-cs-col="${F1}"]')`, { label: "back on C/S Details" });
    near(await colWidth(page, F1), 120, "F1 after tab switch");
    near(await colWidth(page, SIZE3Y), 100, "3Y after tab switch");

    await page.evaluate(`location.reload(), 1`);
    await page.sleep(500);
    await page.waitFor(`!!document.querySelector('th[data-cs-col="${F1}"]')`, { timeout: 60000, label: "reloaded" });
    await settle(page);
    near(await colWidth(page, F1), 120, "F1 after refresh (declared after the BOM loads — its saved width is kept)");
    near(await colWidth(page, F2), 170, "F2 after refresh");
    near(await colWidth(page, SIZE3Y), 100, "3Y after refresh");
    near(await colWidth(page, "color"), 140, "an untouched column keeps its default");
    assert.deepEqual(JSON.parse(await page.evaluate(`sessionStorage.getItem("workOrderCsDetailsGrid-column-widths")`))[F1], 120, "keyed by column ID");

    await page.dblclick(handle(F1));
    await page.sleep(200);
    near(await colWidth(page, F1), 130, "double-click resets to the default");
  });

  it("narrow viewport: the grid scrolls horizontally and resizing still works", async () => {
    const p = await open(W216(), { width: 760, css });
    const scroll = await p.evaluate(`(() => { const w = document.querySelector('th[data-cs-col="color"]').closest('.overflow-x-auto'); const before = w.scrollWidth > w.clientWidth; w.scrollLeft = 400; return { scrollable: before, left: w.scrollLeft }; })()`);
    assert.ok(scroll.scrollable && scroll.left > 0, `horizontal scroll works: ${JSON.stringify(scroll)}`);
    await p.evaluate(`document.querySelector('th[data-cs-col="price"]').scrollIntoView({ inline: "center" }), 1`);
    await p.drag(handle("price"), 40);
    await p.sleep(200);
    near(await colWidth(p, "price"), 130, "Price resized while scrolled");
  });
});

// ── The BOM tab's own copy and C/S Details' automatic mapping must agree (REAL BomTab) ──
// BomTab loads the BOM once and saves ALL of it with the Work Order's Save. The automatic mapping is written
// right AFTER it (on the lines just saved), and the BOM tab is then reloaded — so the BOM tab's stale copy can
// neither drop the new mappings nor leave them invisible. A C/S Details cell choice is refused while the BOM tab
// has unsaved edits (either write would otherwise overwrite the other).
const tabEl = (name) => `[...document.querySelectorAll('[role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`;
const PANEL_ROWS = ["dark denim", "19-5414 tcx", "mixed gray r-5"];
// The BOM tab's "Material x Production Color Mapping" panel: production colour → [F1 cell, F2 cell].
const panel = (page) => page.evaluate(`(() => { const out = {}; for (const tr of document.querySelectorAll('tr')) { const first = tr.firstElementChild?.textContent.trim(); if (!${JSON.stringify(PANEL_ROWS)}.includes(first) || tr.children.length < 3) continue; out[first] = [...tr.children].slice(1, 3).map((td) => td.querySelector('input')?.value ?? td.textContent.trim()); } return out; })()`);
// The BOM tab's lower editable grid: [Variant-1, Production Color] per line.
const lowerGrid = (page) => page.evaluate(`(() => { const t = [...document.querySelectorAll('table')].find((x) => [...x.querySelectorAll('th')].some((th) => th.textContent.trim() === "Production Color") && [...x.querySelectorAll('th')].some((th) => th.textContent.trim() === "Variant-1")); if (!t) return null;
  const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim()); const v1 = heads.indexOf("Variant-1"), pc = heads.indexOf("Production Color");
  const val = (td) => td ? (td.querySelector('input')?.value ?? td.textContent.trim()) : null;
  return [...t.querySelectorAll('tbody tr')].map((tr) => [val(tr.children[v1]), val(tr.children[pc])]); })()`);
const openBomTab = async (page) => {
  await page.click(tabEl("BOM"));
  await page.waitFor(`!!document.querySelector('[title="Browse Color Cards"]')`, { timeout: 20000, label: "BOM tab panel" });
  await settle(page);
};
// C/S Details: open Choose Color on one material cell of one Production Color row and pick a colour code.
const chooseOnCs = async (page, materialCol, row, code) => {
  const before = (await toasts(page)).length;
  await page.click(`(() => { const t = [...document.querySelectorAll('table')].find((x) => x.textContent.includes('Total Lots')); const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const tr = [...t.querySelectorAll('tbody tr')].find((r) => r.querySelector('input')?.value === ${JSON.stringify(row)}); return tr.querySelectorAll('td')[heads.indexOf(${JSON.stringify(materialCol)})].querySelector('button'); })()`);
  const pick = `[...document.querySelectorAll('[role=dialog] tr')].find((tr) => tr.textContent.includes(${JSON.stringify(code)}))`;
  await page.waitFor(`!!${pick}`, { timeout: 10000, label: "Select Material Color dialog" });
  await page.click(`${pick}.querySelector('button')`);
  await page.waitFor(`(window.__toasts || []).length > ${before}`, { label: `choose ${materialCol} · ${row}` });
  await settle(page);
  return (await toasts(page)).slice(before).map(([, m]) => m);
};
const addMappingButton = (row, col) => `(() => { const tr = [...document.querySelectorAll('tr')].find((t) => t.firstElementChild?.textContent.trim() === ${JSON.stringify(row)} && t.children.length >= 3); return tr ? tr.children[${col}].querySelector('button') : null; })()`;
const W216_ALL = () => { // fully saved, incl. a MANUAL F2 · NAVY BLUE (not on the Style Card) → row 19-5414 TCX
  const db = W216_SAVED();
  db.colors.push({ id: NAVY, code: "NAVY BLUE", name: "NAVY BLUE" });
  db.own.fabric.push(ownLine(5, "fabric", "F2", 36, NAVY, JUNE));
  return db;
};
const fabricState = (page) => page.evaluate(`window.__db.own.fabric.filter((l) => l.colorCardId).map((l) => [l.variant1, l.colorCardId, l.variant2 || ""])`);
const savedOk = (page, label) => page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label });

describe("BOM tab and C/S Details agree — the BOM tab's copy never undoes the automatic mapping (real BomTab, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("F1 · 19-5414 TCX and F1 · MIXED GRAY R-5 unmapped (cleared earlier) + F2 · NAVY BLUE unmapped → BOM tab opened (stale copy) + a BOM-tab edit → Save: all three are mapped by own-BOM position; the BOM tab shows it; reopen + Save again keep it", async () => {
    const db = W216_ALL();
    db.own.fabric[1].variant2 = ""; db.own.fabric[2].variant2 = ""; db.own.fabric[4].variant2 = "";
    const page = await open(db, { realBomTab: true });
    assert.deepEqual(await pending(page), [JUNE, "NAVY BLUE", GRAY], "pending in their rows (F2's 2nd own colour NAVY BLUE → row 2)");
    await openBomTab(page); // the BOM tab now holds its own copy (both blank)
    assert.deepEqual(await panel(page), { "dark denim": [DARK, DARK], "19-5414 tcx": ["+ Add mapping", "+ Add mapping"], "mixed gray r-5": ["+ Add mapping", "+ Add mapping"] });

    // An unrelated BOM-tab edit (Add mapping on F2 · mixed gray r-5), then the Work Order's Save.
    await page.click(addMappingButton("mixed gray r-5", 2));
    await settle(page);
    await page.click(button("Save"));
    await savedOk(page, "saved");
    await settle(page);
    const EXPECTED = [["F1", DD, DARK], ["F1", JB, JUNE], ["F1", MG, GRAY], ["F2", DD, DARK], ["F2", NAVY, JUNE]];
    assert.deepEqual(await fabricState(page), EXPECTED, "the BOM tab's save did not drop the automatic mapping");
    await openBomTab(page);
    assert.deepEqual((await panel(page))["19-5414 tcx"][0], JUNE, "the BOM tab was reloaded — it shows the saved mapping");
    assert.deepEqual((await panel(page))["mixed gray r-5"][0], GRAY);
    assert.deepEqual((await lowerGrid(page)).slice(0, 3), [["F1", DARK], ["F1", JUNE], ["F1", GRAY]], "the lower grid agrees");

    const reopened = await open(await page.evaluate(`window.__db`), { realBomTab: true });
    assert.deepEqual(await pending(reopened), []);
    assert.deepEqual(await writes(reopened), [], "viewing writes nothing");
    await reopened.click(button("Save"));
    await savedOk(reopened, "saved again");
    await settle(reopened);
    assert.deepEqual(await fabricState(reopened), EXPECTED, "a second Save changes nothing; no line added");
  });

  it("while the BOM tab has unsaved edits, choosing a colour in a C/S Details cell is refused (nothing written, the BOM-tab edit kept)", async () => {
    const page = await open(W216_ALL(), { realBomTab: true });
    await openBomTab(page);
    await page.click(addMappingButton("mixed gray r-5", 2));
    await settle(page);
    await page.click(tabEl("C/S Details"));
    await settle(page);
    const msgs = await chooseOnCs(page, "F2", GRAY, DARK);
    assert.match(msgs.join(" "), /BOM tab has unsaved changes/);
    assert.deepEqual(await fabricState(page), W216_ALL().own.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""]), "nothing written");
    await openBomTab(page);
    assert.notEqual((await panel(page))["mixed gray r-5"][1], "+ Add mapping", "the unsaved BOM-tab edit is still there");
  });

  it("choosing a colour in an empty C/S Details cell saves that manual mapping (and the BOM tab shows it)", async () => {
    const page = await open(W216_SAVED(), { realBomTab: true });
    const msgs = await chooseOnCs(page, "F2", GRAY, DARK);
    assert.deepEqual(msgs, ["Material Color mapped"]);
    assert.deepEqual(await fabricState(page), [...W216_MAPPED, ["F2", DD, GRAY]], "a second F2 · DARK DENIM line mapped to MIXED GRAY R-5; nothing else changed");
  });

  it("the panel's trash deletes that BOM line; after Save it stays deleted and nothing re-adds it", async () => {
    const page = await open(W216_SAVED(), { realBomTab: true });
    await openBomTab(page);
    await page.click(`(() => { const tr = [...document.querySelectorAll('tr')].find((t) => t.firstElementChild?.textContent.trim() === "19-5414 tcx" && t.children.length >= 3); return tr ? tr.children[1].querySelector('[title="Remove this production color\\'s mapping"]') : null; })()`);
    await settle(page);
    await page.click(button("Save"));
    await savedOk(page, "saved");
    await settle(page);
    assert.deepEqual(await fabricState(page), [["F1", DD, DARK], ["F1", MG, GRAY], ["F2", DD, DARK]]);
    const reopened = await open(await page.evaluate(`window.__db`), { realBomTab: true });
    assert.deepEqual(await pending(reopened), []);
    assert.deepEqual(await writes(reopened), []);
  });
});

// ── Work Order BOM independence on the real page: uninitialized vs intentionally empty (real BomTab) ──
const materialColumns = (page) => page.evaluate(`[...document.querySelectorAll('[data-resize-handle^="dyn:mat:"]')].map((h) => h.dataset.resizeHandle.replace("dyn:mat:fabric:variant:", ""))`);

describe("Work Order BOM independence — never-initialized and intentionally empty Fabric BOM (real page, real BomTab, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("never initialized: C/S Details shows the Style Card BOM with its colours pending (nothing written by opening); Save creates the Work Order's own Fabric BOM from the Style Card with the mapping, in one write", async () => {
    const db = W216();
    db.own = {}; // the Work Order has no BOM of its own (no header)
    const page = await open(db, { realBomTab: true });
    assert.deepEqual(await materialColumns(page), ["f1", "f2"], "the Style Card BOM is shown");
    assert.deepEqual(await manualUi(page), NO_MANUAL_UI);
    assert.deepEqual((await pending(page)).slice().sort(), [DARK, DARK, GRAY, JUNE].sort(), "ONE Production Color: every F1 colour + F2 pending under DARK DENIM");
    assert.deepEqual(await rows(page), [DARK], "no Production Color rows added (one row takes every colour)");
    assert.deepEqual(await writes(page), [], "viewing writes nothing");
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label: "saved" });
    await settle(page);
    assert.equal(await page.evaluate(`(window.__writes || []).filter((w) => w[0] === "bom").length`), 1, "one write");
    assert.deepEqual(await fabricState(page), [["F1", DD, DARK], ["F1", JB, DARK], ["F1", MG, DARK], ["F2", DD, DARK]]);
    const reopened = await open(await page.evaluate(`window.__db`), { realBomTab: true });
    assert.deepEqual(await pending(reopened), [], "everything mapped");
    assert.deepEqual(await writes(reopened), []);
  });

  it("initialized but emptied: C/S Details shows no Fabric materials (never the Style Card's), nothing is proposed, Save keeps it empty", async () => {
    const db = W216();
    db.own = { fabric: [] };
    db.headers = { fabric: true }; // the user removed every Fabric line and saved
    const page = await open(db, { realBomTab: true, ready: `!!${button("Add Color")}` });
    await settle(page);
    assert.deepEqual(await materialColumns(page), [], "empty — no Style Card fallback");
    assert.deepEqual(await pending(page), []);
    assert.equal(await warning(page), null);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label: "saved" });
    await settle(page);
    assert.deepEqual(await page.evaluate(`window.__db.own.fabric`), [], "still empty after Save");
    const reopened = await open(await page.evaluate(`window.__db`), { realBomTab: true, ready: `!!${button("Add Color")}` });
    await settle(reopened);
    assert.deepEqual(await materialColumns(reopened), []);
  });

  it("explicit Transfer from Style Card (BOM tab) + Save is what initializes it; then mapping works on the Work Order's own lines", async () => {
    const db = W216();
    db.own = {};
    const page = await open(db, { realBomTab: true });
    await page.click(tabEl("BOM"));
    await settle(page);
    await page.click(`[...document.querySelectorAll("button")].find((b) => /Transfer from Style Card/.test(b.textContent))`);
    await page.waitFor(`[...document.querySelectorAll('[role=menuitem]')].some((m) => /Transfer Fabric Recipe Detail/.test(m.textContent))`, { label: "transfer menu" });
    await page.click(`[...document.querySelectorAll('[role=menuitem]')].find((m) => /Transfer Fabric Recipe Detail/.test(m.textContent))`);
    await settle(page);
    await page.click(button("Save"));
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && /^Work order saved/.test(m))`, { timeout: 10000, label: "saved" });
    await settle(page);
    assert.deepEqual(await fabricState(page), [["F1", DD, DARK], ["F1", JB, DARK], ["F1", MG, DARK], ["F2", DD, DARK]], "transferred lines saved as its own; ONE Production Color takes every colour on the Save (2026-11-26)");
    const reopened = await open(await page.evaluate(`window.__db`), { realBomTab: true });
    assert.deepEqual(await rows(reopened), [DARK], "now its own BOM: one Production Color — no garment rows added for F1's shades");
    assert.deepEqual(await pending(reopened), [], "everything already mapped");
  });
});

// ── Work Order screen (detail) → right-click → Order Summary (same shared opener as the Work Orders list) ──
describe("Work Order screen — right-click → Order Summary (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("offers Order Summary beside the existing actions and opens it for THIS Work Order's id; nothing written", async () => {
    const page = await open(W216());
    await page.click(`document.querySelector('h1')`, { button: "right" });
    await page.waitFor(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === "Order Summary")`, { label: "context menu" });
    const labels = await page.evaluate(`[...document.querySelectorAll('[role=menu] > [role=menuitem]')].map((m) => m.textContent.trim())`);
    assert.deepEqual(labels, ["Save", "Edit", "Copy Order", "Edit Code", "Select Size", "Requirements", "Order Summary", "Order History", "Print"], "existing actions unchanged (Order History added before Print)");
    await page.click(`[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === "Order Summary")`);
    await page.waitFor(`(window.__opened || []).length === 1`, { label: "report opened" });
    const [opened] = await page.evaluate(`window.__opened`);
    assert.deepEqual(opened.target, { dataSource: "work-order-summary", field: "workOrderId", reportName: "Order Summary", sourceLabel: "Work Order — Order Summary" });
    assert.deepEqual(opened.record, { id: 249, label: "W/O-000216" });
    assert.deepEqual(await writes(page), []);
  });
});

// ── Work Order screen (detail) → right-click → Order History ──
const historyRow = (key, source, documentId, receiptType, receiptTypeLabel, receiptNo, extra = {}) => ({
  key, source, documentId, lineId: Number(key.split("-")[1]), receiptType, receiptTypeLabel, date: "2026-01-19T00:00:00.000Z", process: null, receiptNo,
  documentNo: null, currentAccountCode: null, currentAccountName: null, shipToAccountCode: null, shipToAccountName: null, partyCode: null, partyName: null,
  inventoryId: 24, inventoryCode: "YRN-083", inventoryName: "30/1 MELLANG R-5", colorCardId: null, colorCode: null, colorName: null,
  quantity: 100, grossQuantity: null, receivedQuantity: null, unit: "KG", warehouse: null, explanation: null, ...extra,
});
const W216_HISTORY = () => {
  const db = W216();
  db.orderHistory = {
    header: { id: 249, workOrderNo: "W/O-000216", workOrderDate: "2026-11-13T00:00:00.000Z", quantity: 2407, customerCode: "C-0003", customerName: "Tap E Oeil", styleCode: "SC-2026-8611", styleName: "JOGGERS PANT" },
    rows: [
      historyRow("receipt-501", "receipt", 77, 134, "134-Outside Process Sent Receipt", "OPS-5", { process: "Knitting", currentAccountCode: "S-0030", currentAccountName: "Anum Enterprises" }),
      historyRow("receipt-502", "receipt", 78, 11, "11-Outside Process Receive Receipt", "OPR-3", { process: "Knitting", quantity: 94.11 }),
      historyRow("receipt-503", "receipt", 79, 140, "140-Manufacture Send Receipt", "MS-1", { inventoryId: null, inventoryCode: null, inventoryName: null }),
      historyRow("order-9", "order", 8, 1, "1-Purchase Order", "PO-7", { currentAccountCode: "S-0001", currentAccountName: "AZ Communication" }),
    ],
  };
  return db;
};
const menuItem = (label) => `[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === ${JSON.stringify(label)})`;
const historyDialog = `document.querySelector('[data-testid=order-history-dialog]')`;
const historyRows = (page) => page.evaluate(`[...document.querySelectorAll('[data-testid=order-history-row]')].map((tr) => [...tr.querySelectorAll('td')].slice(1, 5).map((td) => td.textContent))`);
const dialogButton = (label) => `[...${historyDialog}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
async function openHistory(page) {
  await page.click(`document.querySelector('h1')`, { button: "right" });
  await page.waitFor(`!!${menuItem("Order History")}`, { label: "context menu" });
  await page.click(menuItem("Order History"));
  await page.waitFor(`document.querySelectorAll('[data-testid=order-history-row]').length === 4`, { label: "history rows" });
}

describe("Work Order screen — right-click → Order History (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("opens the history of THIS Work Order: header and its saved receipt / order lines, one row each", async () => {
    const page = await open(W216_HISTORY(), { css: await compileAppCss(FRONTEND) }); // the app's real Tailwind CSS, for the scroll checks
    await openHistory(page);
    const calls = await page.evaluate(`window.__historyCalls`);
    assert.ok(calls.length >= 1 && calls.every((id) => id === 249), `asked only for the right-clicked Work Order (249): ${JSON.stringify(calls)}`);
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="Order No"]').value`), "W/O-000216");
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=order-history-customer]').textContent`), "C-0003 - Tap E Oeil");
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=order-history-style]').textContent`), "SC-2026-8611 - JOGGERS PANT");
    const rows = await historyRows(page);
    assert.deepEqual(rows.map((r) => [r[1], r[2], r[3]]), [
      ["134-Outside Process Sent Receipt", "Knitting", "OPS-5"],
      ["11-Outside Process Receive Receipt", "Knitting", "OPR-3"],
      ["140-Manufacture Send Receipt", "", "MS-1"],
      ["1-Purchase Order", "", "PO-7"],
    ], "every category as served, no row repeated");
    const heads = await page.evaluate(`[...${historyDialog}.querySelectorAll('thead th')].map((th) => th.textContent).filter(Boolean)`);
    for (const h of ["Date", "Receipt Type", "Subcontracting", "Receipt No", "Current Account Code", "Current Account Name", "Inventory Code", "Inventory Name"]) assert.ok(heads.includes(h), `column ${h}`);
    // The grid scrolls (both ways) inside the window — wider than the window here — with its header row sticky.
    const grid = `document.querySelector('[data-testid=order-history-grid]')`;
    assert.equal(await page.evaluate(`getComputedStyle(${grid}).overflow`), "auto");
    assert.ok(await page.evaluate(`${grid}.scrollWidth > ${grid}.clientWidth`), "horizontal scroll");
    assert.equal(await page.evaluate(`getComputedStyle(${historyDialog}.querySelector('thead th:nth-child(2)')).position`), "sticky");
    assert.deepEqual(await writes(page), [], "opening the history writes nothing");
  });

  it("Refresh re-reads the saved data; Close closes; Update Batch Allocation is not offered as working", async () => {
    const page = await open(W216_HISTORY());
    await openHistory(page);
    const before = (await page.evaluate(`window.__historyCalls`)).length;
    await page.evaluate(`window.__db.orderHistory.rows.push(${JSON.stringify(historyRow("receipt-504", "receipt", 80, 2, "2-Purchase Receipt", "IR-28"))})`);
    await page.click(dialogButton("Refresh"));
    await page.waitFor(`document.querySelectorAll('[data-testid=order-history-row]').length === 5`, { label: "refreshed rows" });
    assert.ok((await page.evaluate(`window.__historyCalls`)).length > before, "Refresh asked the server again");
    assert.equal((await historyRows(page))[4][3], "IR-28");
    assert.equal(await page.evaluate(`${dialogButton("Update Batch Allocation")}.disabled`), true);
    assert.equal(await page.evaluate(`${dialogButton("Transaction Detail")}.disabled`), true, "nothing selected yet");
    await page.click(dialogButton("Close"));
    await page.waitFor(`!${historyDialog}`, { label: "closed" });
    assert.deepEqual(await writes(page), []);
  });

  it("Transaction Detail opens the selected line's own receipt / order screen; Allocation opens Received Allocation", async () => {
    const page = await open(W216_HISTORY());
    await openHistory(page);
    // A receipt line → its Inventory Receipt screen; Allocation for its item.
    await page.click(`document.querySelector('[data-key="receipt-501"]')`);
    await page.waitFor(`!${dialogButton("Transaction Detail")}.disabled`, { label: "row selected" });
    await page.click(dialogButton("Allocation"));
    await page.waitFor(`[...document.querySelectorAll('[role=dialog]')].some((d) => /Received Allocation/.test(d.textContent))`, { label: "allocation dialog" });
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`![...document.querySelectorAll('[role=dialog]')].some((d) => /Received Allocation/.test(d.textContent))`, { label: "allocation closed" });
    // A line without an item cannot be allocated.
    await page.click(`document.querySelector('[data-key="receipt-503"]')`);
    await page.waitFor(`${dialogButton("Allocation")}.disabled`, { label: "allocation disabled" });
    await page.click(`document.querySelector('[data-key="receipt-501"]')`);
    await page.waitFor(`!${dialogButton("Allocation")}.disabled`, { label: "re-selected" });
    await page.click(dialogButton("Transaction Detail"));
    await page.waitFor(`(window.__navigated || []).length === 1`, { label: "navigated" });
    assert.deepEqual(await page.evaluate(`window.__navigated`), ["/legacy-erp/inventory-receipts?id=77&mode=view&receiptType=134"]);
    // An order line (double-click) → its Purchase Order screen.
    await openHistory(page);
    await page.evaluate(`document.querySelector('[data-key="order-9"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await page.waitFor(`(window.__navigated || []).length === 2`, { label: "navigated to order" });
    assert.equal((await page.evaluate(`window.__navigated`))[1], "/legacy-erp/purchase-orders?id=8&mode=view");
    assert.deepEqual(await writes(page), []);
  });

  it("is enabled for a saved Work Order, and the neighbouring Print action keeps its submenu", async () => {
    const page = await open(W216_HISTORY());
    await page.click(`document.querySelector('h1')`, { button: "right" });
    await page.waitFor(`!!${menuItem("Print")}`, { label: "context menu" });
    assert.equal(await page.evaluate(`${menuItem("Order History")}.getAttribute('aria-disabled') === 'true' || ${menuItem("Order History")}.hasAttribute('data-disabled')`), false, "a saved Work Order can open it");
    assert.equal(await page.evaluate(`${menuItem("Print")}.getAttribute('aria-haspopup')`), "menu", "Print keeps its submenu");
  });
});
