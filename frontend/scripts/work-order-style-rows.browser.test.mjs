// Work Order General → Style rows: each row's OWN selected Style Card, saved and restored (W/O-000217:
// row 2 showed "Select..." beside "gulraiz" / "SC-2026-8609" — text saved without any Style Card link).
// The REAL page (headless Chrome/Edge, StrictMode) against a fake backend that keeps what Save writes and,
// like WorkOrderService, returns MA_WorkOrderItem.StyleCardId only once that (staged) column exists.
// Harness: fixtures/work-order-page.harness.tsx, as in work-order-production-colours.browser.test.mjs.
//   Run: node --test scripts/work-order-style-rows.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const browser = findBrowser();
const SC1 = "sc-8605";
const SC2 = "sc-8609";
const card = (id, styleNumber, title, colorways) => ({ id, styleNumber, title, status: "active", sizes: ["8Y", "10Y"], colorways });

/** W/O-000217 as saved today: row 1 linked to SC-2026-8605 (header), row 2 only text "gulraiz" / "SC-2026-8609". */
const W217 = ({ linksSupported = true, items } = {}) => ({
  wo: { id: 249, workOrderNo: "W/O-000217", styleCardId: SC1, workOrderDate: "2026-11-25" },
  items: items ?? [{ id: 326, explanation: "test2", specialCode: "SC-2026-8605" }, { id: 327, explanation: "gulraiz", specialCode: "SC-2026-8609" }],
  variants: [{ explanation: "DARK DENIM‖8Y", quantity: 12 }, { explanation: "DARK DENIM‖10Y", quantity: 7 }],
  cards: {
    [SC1]: card(SC1, "SC-2026-8605", "test2", [{ swatchCardId: "cc-dd", colorName: "DARK DENIM" }]),
    [SC2]: card(SC2, "SC-2026-8609", "gulraiz", [{ swatchCardId: "cc-bk", colorName: "BLACK" }]),
  },
  styleBom: [], own: {}, colors: [], linksSupported,
});

const API_STUB = String.raw`
const db = () => window.__db;
const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v === undefined ? [] : v))), 5));
const fail = (m) => new Promise((_r, rej) => setTimeout(() => rej(new Error(m)), 5));
const write = (w) => { (window.__writes = window.__writes || []).push(w); };
// Like WorkOrderService.listItems: "styleCardId" is only selected once MA_WorkOrderItem has the column.
const listed = () => db().items.map((r) => { const o = { ...r }; if (!db().linksSupported) delete o.styleCardId; return o; });
const known = {
  "legacyErpApi.workOrders.get": () => out(db().wo),
  "legacyErpApi.workOrders.listItems": () => out(listed()),
  "legacyErpApi.workOrders.styleRowLinks": () => out({ supported: !!db().linksSupported }),
  "legacyErpApi.workOrders.listItemVariants": () => out(db().variants),
  "legacyErpApi.workOrders.listBom": (id, lt) => out(db().own[lt] || []),
  "legacyErpApi.workOrders.previewBomTransferFromStyleCard": (id, sc, lt) => out({ styleCardId: sc, lineTypes: [lt], lines: { [lt]: [] } }),
  "legacyErpApi.workOrders.requirements.getManufacturingQuantity": () => out({ byColor: [] }),
  "legacyErpApi.workOrders.bomStatus": () => out(Object.fromEntries(["fabric", "trim", "ornament", "process"].map((lt) => [lt, { initialized: false, lines: 0 }]))),
  "legacyErpApi.workOrders.update": (id, dto) => { write(["header", dto.styleCardId ?? null]); if (dto.styleCardId !== undefined) db().wo.styleCardId = dto.styleCardId; return out(db().wo); },
  // Like WorkOrderService.upsertItems: replace-all; a link on row 2+ is refused while the column is missing.
  "legacyErpApi.workOrders.upsertItems": (id, lines) => {
    if (db().failItems) return fail("Style rows write refused");
    if (!db().linksSupported && lines.some((l, i) => i > 0 && l.styleCardId)) return fail("Style row can't be linked yet");
    write(["items", lines.map((l) => [l.styleCardId ?? null, l.explanation, l.specialCode])]);
    db().items = lines.map((l, i) => ({ id: 600 + (db().saves = (db().saves || 0) + 1) * 10 + i, explanation: l.explanation, specialCode: l.specialCode, styleCardId: l.styleCardId ?? null }));
    return out(listed());
  },
  "legacyErpApi.workOrders.upsertItemVariants": (id, rows) => { write(["variants", rows.map((r) => r.explanation)]); db().variants = rows.map((r) => ({ explanation: r.explanation, quantity: r.quantity })); return out(db().variants); },
  "plmApi.styleCards.get": (id) => { window.__styleGets = (window.__styleGets || 0) + 1; return db().cards[id] ? out(db().cards[id]) : fail("Style Card not found"); },
  "plmApi.styleCards.list": () => out({ data: Object.values(db().cards) }),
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
// The lookup dialog: lists fetchOptions() as buttons; picking one calls onSelect and closes (as the real one).
const LOOKUP_STUB = `const React = require("react");
exports.CardLookupDialog = function D(p) {
  const [rows, setRows] = React.useState([]);
  React.useEffect(() => { if (p.open) p.fetchOptions().then(setRows); }, [p.open]);
  if (!p.open) return null;
  return React.createElement("div", { "data-lookup": p.title }, rows.map((r) => React.createElement("button", { key: r.id, type: "button", "data-lookup-option": r.inventoryCode, onClick: () => { p.onSelect(r); p.onOpenChange(false); } }, r.inventoryCode)));
};`;
const link = `const React = require("react"); exports.__esModule = true; exports.default = (p) => React.createElement("a", { href: String(p.href) }, p.children);`;
const STUBS = {
  "@/lib/nexuscore-api": API_STUB,
  "@/components/legacy-erp/card-lookup-dialog": LOOKUP_STUB,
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
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d, onSave) => { window.__dirty = d; window.__saveAndClose = onSave; };`,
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
after(async () => { for (const p of pages) await p.close().catch(() => {}); });
const button = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
async function open(db) {
  js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "work-order-page.harness.tsx"), { stubs: STUBS });
  for (const old of pages.splice(0)) await old.close().catch(() => {});
  const page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(db)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width: 1600, height: 1000 });
  pages.push(page);
  await page.waitFor(`!!${button("Add Color")} && (window.__styleGets || 0) >= 1`, { timeout: 60000, label: "Work Order ready" });
  await page.sleep(1500); // StrictMode's double load settles
  return page;
}
const STYLE_TABLE = `[...document.querySelectorAll('table')].find((t) => [...t.querySelectorAll('th')].some((th) => th.textContent.trim() === 'Style Code'))`;
/** [Style Code, Style Name, Explanation, Special Code, Route Code] of every Style row. */
const styleGrid = (page) => page.evaluate(`[...${STYLE_TABLE}.querySelectorAll('tbody tr')].map((tr) => { const td = tr.querySelectorAll('td'); const inp = tr.querySelectorAll('input'); return [td[0].textContent.trim(), td[1].textContent.trim(), inp[0].value, inp[1].value]; })`);
const notice = (page) => page.evaluate(`document.querySelector('[data-style-rows-unlinked-notice]')?.textContent.trim() ?? null`);
const writes = (page) => page.evaluate(`(window.__writes || []).filter((w) => w[0] !== "unexpected")`);
const unexpected = (page) => page.evaluate(`(window.__writes || []).filter((w) => w[0] === "unexpected")`);
const toasts = (page) => page.evaluate(`window.__toasts || []`);
const colourRows = (page) => page.evaluate(`(() => { const table = [...document.querySelectorAll('table')].find((t) => t.textContent.includes('Total Lots'));
  return [...table.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('input')?.value).filter((v) => v !== undefined); })()`);
async function pickStyle(page, rowIndex, code) {
  await page.click(`${STYLE_TABLE}.querySelectorAll('tbody tr')[${rowIndex}].querySelector('td button')`);
  const option = `document.querySelector('[data-lookup-option=${JSON.stringify(code)}]')`;
  await page.waitFor(`!!${option}`, { timeout: 10000, label: `lookup shows ${code}` });
  await page.click(option);
  await page.waitFor(`!document.querySelector('[data-lookup]')`, { timeout: 10000, label: "lookup closed" });
  await page.sleep(800);
}
async function saveAndWait(page) {
  await page.evaluate(`window.__toasts = []; window.__writes = []`);
  await page.click(button("Save"));
  await page.waitFor(`(window.__toasts || []).some(([k, m]) => (k === "success" && /^Work order saved/.test(m)) || k === "error")`, { timeout: 15000, label: "save finished" });
  await page.sleep(800);
  return toasts(page);
}

describe("Work Order General → Style rows: each row's own Style Card (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("W/O-000217 as saved: row 1 is linked (SC-2026-8605 / test2); row 2's text is NOT shown as a selected Style Card — 'Not linked' with a clear message; nothing written by opening", async () => {
    const page = await open(W217());
    assert.deepEqual(await styleGrid(page), [
      ["SC-2026-8605", "test2", "test2", "SC-2026-8605"],
      ["Select...", "Not linked", "gulraiz", "SC-2026-8609"],
    ]);
    assert.match(await notice(page), /^Style row 2 has text but no selected Style Card, so it is not linked\. Select the Style Code to link it\.$/);
    assert.deepEqual(await writes(page), []);
  });

  it("selecting SC-2026-8609 on row 2 links THAT row only: row 1, the header link and C/S Details (row 1's Colorways) are unchanged", async () => {
    const page = await open(W217());
    await pickStyle(page, 1, "SC-2026-8609");
    assert.deepEqual(await styleGrid(page), [
      ["SC-2026-8605", "test2", "test2", "SC-2026-8605"],
      ["SC-2026-8609", "gulraiz", "gulraiz", "SC-2026-8609"],
    ]);
    assert.equal(await notice(page), null, "no unlinked row left");
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "row 2's Colorway BLACK is not added — row 1 drives C/S Details");
    assert.deepEqual(await writes(page), [], "selecting writes nothing");
  });

  it("Save stores each row's own Style Card; reopening restores both (code, name, text); Save again writes the same two rows — no duplicates; the header link stays row 1's", async () => {
    const page = await open(W217());
    await pickStyle(page, 1, "SC-2026-8609");
    const t = await saveAndWait(page);
    assert.ok(t.some(([k]) => k === "success"), JSON.stringify(t));
    const items = (await writes(page)).filter((w) => w[0] === "items");
    assert.deepEqual(items, [["items", [[SC1, "test2", "SC-2026-8605"], [SC2, "gulraiz", "SC-2026-8609"]]]]);
    assert.deepEqual((await writes(page)).filter((w) => w[0] === "header"), [["header", SC1]], "header link = row 1's Style Card");
    assert.deepEqual(await colourRows(page), ["DARK DENIM"], "C/S Details unchanged by the 2nd Style Card");
    assert.deepEqual(await unexpected(page), []);

    const reopened = await open(await page.evaluate(`window.__db`));
    assert.deepEqual(await styleGrid(reopened), [
      ["SC-2026-8605", "test2", "test2", "SC-2026-8605"],
      ["SC-2026-8609", "gulraiz", "gulraiz", "SC-2026-8609"],
    ], "both rows restored with their own Style Card");
    assert.equal(await notice(reopened), null);
    await saveAndWait(reopened);
    assert.deepEqual((await writes(reopened)).filter((w) => w[0] === "items"), [["items", [[SC1, "test2", "SC-2026-8605"], [SC2, "gulraiz", "SC-2026-8609"]]]], "same two rows, no duplicate links");
    assert.equal((await reopened.evaluate(`window.__db.items.length`)), 2);
  });

  it("each row keeps its own link: picking a different Style Card on row 1 never changes row 2, and the same card may be picked on row 2 without touching row 1", async () => {
    const db = W217();
    db.items[1].styleCardId = SC2;
    const page = await open(db);
    assert.deepEqual((await styleGrid(page))[1].slice(0, 2), ["SC-2026-8609", "gulraiz"], "row 2 restored from its own saved link");
    await pickStyle(page, 1, "SC-2026-8605");
    assert.deepEqual((await styleGrid(page)).map((r) => r.slice(0, 2)), [["SC-2026-8605", "test2"], ["SC-2026-8605", "test2"]]);
    await pickStyle(page, 0, "SC-2026-8609");
    assert.deepEqual((await styleGrid(page)).map((r) => r.slice(0, 2)), [["SC-2026-8609", "gulraiz"], ["SC-2026-8605", "test2"]], "row 2 untouched by row 1's change");
  });

  it("a new row added with Add Style Row and selected is saved with its own link; a blank new row is not 'Not linked' and saves no link", async () => {
    const db = W217({ items: [{ id: 326, explanation: "test2", specialCode: "SC-2026-8605" }] });
    const page = await open(db);
    await page.click(button("Add Style Row"));
    await page.click(button("Add Style Row"));
    await page.sleep(300);
    await pickStyle(page, 1, "SC-2026-8609");
    assert.deepEqual((await styleGrid(page)).map((r) => r.slice(0, 2)), [["SC-2026-8605", "test2"], ["SC-2026-8609", "gulraiz"], ["Select...", ""]]);
    assert.equal(await notice(page), null, "an empty row is not flagged");
    await saveAndWait(page);
    assert.deepEqual((await writes(page)).find((w) => w[0] === "items")[1].map((r) => r[0]), [SC1, SC2, null]);
  });

  it("database update not applied yet: a link on row 2 is refused BEFORE anything is written, with a clear message; the selection stays on screen", async () => {
    const page = await open(W217({ linksSupported: false }));
    assert.deepEqual((await styleGrid(page))[1].slice(0, 2), ["Select...", "Not linked"]);
    await pickStyle(page, 1, "SC-2026-8609");
    const t = await saveAndWait(page);
    const err = t.find(([k]) => k === "error");
    assert.ok(err, JSON.stringify(t));
    assert.match(err[1], /Style row 2 \(SC-2026-8609\) can't be linked yet: the database update "20261127000000_work_order_item_style_card" has not been applied\..*nothing was saved\./);
    assert.deepEqual(await writes(page), [], "no header, row or C/S write — never half-saved");
    assert.deepEqual((await styleGrid(page))[1].slice(0, 2), ["SC-2026-8609", "gulraiz"], "the unsaved selection is kept");
  });

  it("database update not applied yet, row 2 unlinked: Save works exactly as before (row 1's link on the header; row 2's text kept)", async () => {
    const page = await open(W217({ linksSupported: false }));
    const t = await saveAndWait(page);
    assert.ok(t.some(([k]) => k === "success"), JSON.stringify(t));
    assert.deepEqual((await writes(page)).filter((w) => w[0] === "items"), [["items", [[SC1, "test2", "SC-2026-8605"], [null, "gulraiz", "SC-2026-8609"]]]]);
    assert.deepEqual((await writes(page)).filter((w) => w[0] === "header"), [["header", SC1]]);
  });

  it("a linked Style Card that cannot be loaded is shown as 'Unavailable' (never re-guessed from text) and its link is kept on Save", async () => {
    const db = W217();
    db.items[1].styleCardId = "sc-gone";
    const page = await open(db);
    assert.deepEqual((await styleGrid(page))[1], ["Unavailable", "—", "gulraiz", "SC-2026-8609"]);
    assert.equal(await notice(page), null, "it is linked — not flagged as unlinked");
    await saveAndWait(page);
    assert.deepEqual((await writes(page)).find((w) => w[0] === "items")[1].map((r) => r[0]), [SC1, "sc-gone"]);
  });
});

// ── Unsaved changes (the workspace dirty flag useWorkspaceDirty registers; its save = Save & Close) ──
const dirty = (page) => page.evaluate(`window.__dirty === true`);
const CLEAR = (i) => `${STYLE_TABLE}.querySelectorAll('tbody tr')[${i}].querySelector('[data-clear-style-card]')`;
/** Save & Close's own save: resolves when saved, rejects (tab kept open) when not. */
const saveAndClose = (page) => page.evaluate(`window.__toasts = []; window.__writes = []; window.__saveAndClose().then(() => "saved", (e) => "kept open: " + e.message)`);
async function typeInto(page, rowIndex, inputIndex, text) {
  await page.click(`${STYLE_TABLE}.querySelectorAll('tbody tr')[${rowIndex}].querySelectorAll('input')[${inputIndex}]`);
  await page.type(text);
  await page.sleep(300);
}

describe("Work Order Style rows — unsaved changes (real page, StrictMode)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  it("opening is clean: resolving row 1's and row 2's Style Cards (code, name, Route Code) is not a change", async () => {
    const db = W217();
    db.items[1].styleCardId = SC2;
    const page = await open(db);
    assert.deepEqual((await styleGrid(page)).map((r) => r.slice(0, 2)), [["SC-2026-8605", "test2"], ["SC-2026-8609", "gulraiz"]]);
    assert.equal(await dirty(page), false);
    const unlinked = await open(W217());
    assert.equal(await dirty(unlinked), false, "an unlinked row as saved is not a change either");
  });

  it("selecting a Style Card on row 2 makes the Work Order dirty; a successful Save clears it", async () => {
    const page = await open(W217());
    await pickStyle(page, 1, "SC-2026-8609");
    assert.equal(await dirty(page), true);
    const t = await saveAndWait(page);
    assert.ok(t.some(([k]) => k === "success"), JSON.stringify(t));
    assert.equal(await dirty(page), false, "clean after the save (and its reload)");
  });

  it("changing row 2's Style Card is dirty; changing it back to the saved one is clean again; row 1 keeps its own link", async () => {
    const db = W217();
    db.items[1].styleCardId = SC2;
    const page = await open(db);
    await pickStyle(page, 1, "SC-2026-8605");
    assert.equal(await dirty(page), true);
    assert.deepEqual((await styleGrid(page))[0].slice(0, 2), ["SC-2026-8605", "test2"]);
    await pickStyle(page, 1, "SC-2026-8609");
    assert.equal(await dirty(page), false, "back to what is saved");
  });

  it("clearing row 2's Style Card (×) is dirty, keeps its typed text and row 1; Save stores it unlinked; row 1 has no ×", async () => {
    const db = W217();
    db.items[1].styleCardId = SC2;
    const page = await open(db);
    assert.equal(await page.evaluate(`!!${CLEAR(0)}`), false, "row 1 (the BOM / C/S Details Style Card) has no clear");
    await page.click(CLEAR(1));
    await page.sleep(300);
    assert.deepEqual(await styleGrid(page), [["SC-2026-8605", "test2", "test2", "SC-2026-8605"], ["Select...", "Not linked", "gulraiz", "SC-2026-8609"]], "not re-linked from its text");
    assert.equal(await dirty(page), true);
    await saveAndWait(page);
    assert.deepEqual((await writes(page)).find((w) => w[0] === "items")[1], [[SC1, "test2", "SC-2026-8605"], [null, "gulraiz", "SC-2026-8609"]]);
    assert.deepEqual((await writes(page)).filter((w) => w[0] === "header"), [["header", SC1]], "the header (BOM source) is unchanged");
    assert.equal(await dirty(page), false);
  });

  it("editing a Style row's own values (Explanation, Customer Order No), adding or deleting a row is dirty — never re-linking from text", async () => {
    const page = await open(W217());
    await typeInto(page, 1, 0, " X");
    assert.equal(await dirty(page), true, "Explanation");
    assert.deepEqual((await styleGrid(page))[1].slice(0, 3), ["Select...", "Not linked", "gulraiz X"]);
    const p2 = await open(W217());
    await typeInto(p2, 1, 2, "PO-1");
    assert.equal(await dirty(p2), true, "Customer Order No");
    const p3 = await open(W217());
    await p3.click(button("Add Style Row"));
    await p3.sleep(300);
    assert.equal(await dirty(p3), true, "a new row");
    const p4 = await open(W217());
    await p4.click(`${STYLE_TABLE}.querySelectorAll('tbody tr')[1].querySelector('button[aria-label="Delete line"]')`);
    await p4.sleep(300);
    assert.equal(await dirty(p4), true, "a deleted row");
  });

  it("a failed Save keeps the Style row change unsaved, and Save & Close keeps the tab open", async () => {
    const db = W217();
    db.failItems = true;
    const page = await open(db);
    await pickStyle(page, 1, "SC-2026-8609");
    const t = await saveAndWait(page);
    assert.ok(t.some(([k, m]) => k === "error" && /Style rows write refused/.test(m)), JSON.stringify(t));
    assert.equal(await dirty(page), true, "still unsaved");
    assert.match(await saveAndClose(page), /^kept open: /);
    assert.equal(await dirty(page), true);
    assert.deepEqual((await styleGrid(page))[1].slice(0, 2), ["SC-2026-8609", "gulraiz"], "the selection is kept");
  });

  it("database update not applied: the refused Save keeps it dirty and Save & Close keeps the tab open", async () => {
    const page = await open(W217({ linksSupported: false }));
    await pickStyle(page, 1, "SC-2026-8609");
    assert.equal(await dirty(page), true);
    assert.match(await saveAndClose(page), /^kept open: /);
    assert.deepEqual(await writes(page), [], "nothing written");
    assert.equal(await dirty(page), true);
  });

  it("Save & Close with a dirty Style row saves it and then closes (resolves); the Work Order is clean", async () => {
    const page = await open(W217());
    await pickStyle(page, 1, "SC-2026-8609");
    assert.equal(await saveAndClose(page), "saved");
    await page.sleep(800);
    assert.deepEqual((await writes(page)).find((w) => w[0] === "items")[1].map((r) => r[0]), [SC1, SC2]);
    assert.equal(await dirty(page), false);
  });
});
