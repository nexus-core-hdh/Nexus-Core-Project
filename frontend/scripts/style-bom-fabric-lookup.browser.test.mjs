// Style Card BOM → Fabric Name lookup, in a REAL browser against an in-memory backend (the existing
// style-bom-variant harness: the real BomTab, @/lib/nexuscore-api stubbed). The lookup is a wide,
// scrolling table (AutocompleteTextCell's `columns` layout): full names/specifications wrapped (no
// "…"), sticky header, search, mouse + keyboard selection, inside the viewport, not clipped by the
// grid's scroll container — and a selection is an ordinary unsaved BOM edit (kept as a draft).
//   Run: node --test scripts/style-bom-fabric-lookup.browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
  line("L1", { fabricInventoryId: 3, fabricCode: "FABRIC-00003", fabricName: "RIB | 240 GSM | WASH | 40 cotton 60 polyester | 30/1 / 20/1 / / ", variant: "F1", explanation: "CUFFS", quantity: 1.5 }),
  line("L2", { fabricCode: "", fabricName: "", explanation: "SECOND ROW" }),
] };
const TYPES = ["flece", "terry", "RIB", "jersey", "pique"];
// Real Fabric Card names are the full generated specification — long, with "|" separators.
const CARDS = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1,
  inventoryCode: `FABRIC-${String(i + 1).padStart(5, "0")}`,
  inventoryName: `${TYPES[i % 5]} | ${180 + (i % 7) * 20} GSM | ${i % 2 ? "ECRO" : "fab dye"} | 40 cotton 60 polyester brushed back anti-pill finish | 30/1 Combed Compact / 20/1 Carded / Lycra 40D / Viscose 30/1`,
  fWidth: i % 3 ? 72 + i : null,
  fWeight: i % 3 ? 300 + i : null,
}));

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
    // The search-icon dialog searches server-side by code OR name (fabric-card.service.ts list: ILIKE on both).
    const search = (term) => window.__cards.filter((c) => !term || (c.inventoryCode + " " + c.inventoryName).toLowerCase().includes(String(term).toLowerCase()));
    exports.legacyErpApi = loose({ fabricCards: loose({ list: (term) => out(search(term).map((c) => ({ ...c, inUse: true }))) }), trimInventoryCards: loose({ list: async () => [] }) });
    // load() reads the whole Fabric / Trim Card lists through fetchAllPages(fabricCards.list / trimInventoryCards.list).
    let n = 0;
    exports.fetchAllPages = async () => (n++ % 2 === 0 ? JSON.parse(JSON.stringify(window.__cards)) : []);`,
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

// The app's real stylesheet (Tailwind), so sizes, wrapping and scrolling are measured as users see them.
async function compileAppCss() {
  const require = createRequire(path.join(FRONTEND, "package.json"));
  const postcss = require("postcss");
  const tailwind = require("@tailwindcss/postcss");
  const from = path.join(FRONTEND, "app", "globals.css");
  return (await postcss([tailwind({ base: FRONTEND })]).process(readFileSync(from, "utf8"), { from })).css;
}

const browser = findBrowser();

describe("Style Card BOM: Fabric Name lookup is a full, readable selection grid", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let js;
  let css;
  const pages = [];
  before(async () => { css = await compileAppCss(); });
  const ROWS = `[...document.querySelectorAll('#screen table tbody tr')].filter((tr) => tr.querySelector('[title="Variant-1"]'))`;
  const nameInput = (row) => `${ROWS}[${row}].querySelector('input[placeholder="Type to Search"]')`;
  const POPUP = `document.querySelector('[data-lookup-layout="table"]')`;
  const OPTIONS = `[...${POPUP}.querySelectorAll('[role=option]')]`;

  async function open({ width = 1280, height = 900, cards = CARDS } = {}) {
    // One headless browser per page: close the earlier ones (every test that reuses a page — pages[0] /
    // pages.at(-1) — does so before the next open), so the browsers do not pile up and stall the run.
    for (const old of pages.splice(0)) await old.close().catch(() => {});
    js ??= bundle(path.join(FRONTEND, "scripts", "fixtures", "style-bom-variant.harness.tsx"), { stubs: STUBS });
    const page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)}; window.__cards = ${JSON.stringify(cards)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`, { width, height });
    pages.push(page);
    await page.waitFor(`typeof window.__open === 'function' && ${ROWS}.length === 2`, { timeout: 20000, label: "BOM loaded" });
    return page;
  }
  const typeIn = async (page, row, text) => {
    await page.click(nameInput(row));
    await page.evaluate(`${nameInput(row)}.select()`);
    await page.type(text);
    await page.waitFor(`!!${POPUP} && ${OPTIONS}.length > 0`, { label: "lookup open" });
  };
  // Save, then wait for the reload the BOM does after a successful save ("BOM saved" is shown right before it
  // starts) — otherwise the next step can land in the moment the grid shows "Loading BOM…" with no rows.
  const saveAndReload = async (page) => {
    await page.evaluate(`window.__toasts = []`);
    await page.click(`[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "BOM saved")`, { timeout: 10000, label: "saved" });
    await page.waitFor(`!document.querySelector('#screen')?.textContent.includes('Loading BOM') && ${ROWS}.length === 2`, { timeout: 10000, label: "reloaded after save" });
  };
  const box = (page, expr) => page.evaluate(`(() => { const r = (${expr}).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight }; })()`);

  after(async () => { for (const p of pages) await p.close().catch(() => {}); });

  it("opens wide and tall (≈820 × ≤500 px, ≤ 65vh), inside the viewport, with a column header — not the cell-wide one-line list", async () => {
    const page = await open();
    await typeIn(page, 1, "fabric");
    const b = await box(page, POPUP);
    assert.ok(b.width >= 650 && b.width <= 820, `width ${b.width}`);
    assert.ok(b.height >= 400 && b.height <= 500 && b.height <= 0.65 * b.vh + 1, `height ${b.height}`);
    assert.ok(b.left >= 0 && b.right <= b.vw && b.top >= 0 && b.bottom <= b.vh, `inside the viewport: ${JSON.stringify(b)}`);
    const cellWidth = (await box(page, nameInput(1))).width;
    assert.ok(b.width > cellWidth * 1.5, `much wider than the cell (${cellWidth})`);
    const header = await page.evaluate(`[...${POPUP}.querySelector('[role=listbox] > [role=presentation]').children].map((c) => c.textContent.trim())`);
    assert.deepEqual(header, ["Fabric Code", "Fabric Name / Specification", "Width", "Weight"]);
  });

  it("shows complete names / specifications wrapped onto several lines — nothing cut off with an ellipsis", async () => {
    const page = pages[0];
    const first = await page.evaluate(`(() => { const cells = ${OPTIONS}[0].children; const name = cells[1];
      const cs = getComputedStyle(name); return { code: cells[0].textContent, name: name.textContent, width: cells[2].textContent, weight: cells[3].textContent,
      overflow: cs.textOverflow, whiteSpace: cs.whiteSpace, clipped: name.scrollWidth > name.clientWidth + 1, lines: Math.round(name.getBoundingClientRect().height / parseFloat(cs.lineHeight)) }; })()`);
    assert.equal(first.code, CARDS[0].inventoryCode);
    assert.equal(first.name, CARDS[0].inventoryName, "the complete name, not shortened");
    assert.notEqual(first.overflow, "ellipsis");
    assert.equal(first.whiteSpace, "normal");
    assert.equal(first.clipped, false);
    assert.ok(first.lines >= 2, `long text wraps (${first.lines} lines)`);
    assert.deepEqual([first.width, first.weight], ["", ""], "card 1 has no Width/Weight: left blank, not invented");
    const second = await page.evaluate(`[...${OPTIONS}[1].children].map((c) => c.textContent)`);
    assert.deepEqual(second.slice(2), ["73", "301"], "Width / Weight from the Fabric Card itself");
  });

  it("many results scroll inside the lookup, with the header staying visible", async () => {
    const page = pages[0];
    const s = await page.evaluate(`(() => { const list = ${POPUP}.querySelector('[role=listbox]'); const before = list.scrollHeight > list.clientHeight;
      list.scrollTop = list.scrollHeight; const head = list.querySelector('[role=presentation]').getBoundingClientRect(); const top = list.getBoundingClientRect().top;
      return { count: ${OPTIONS}.length, scrolls: before, scrolled: list.scrollTop > 0, headerAtTop: Math.abs(head.top - top) < 2 }; })()`);
    assert.equal(s.count, 60, "every match listed (up to 200)");
    assert.ok(s.scrolls && s.scrolled, "scrolls internally");
    assert.ok(s.headerAtTop, "sticky header");
  });

  it("is not clipped by the grid: portaled outside the table's scroll container and on top of the cells below it", async () => {
    const page = pages[0];
    const r = await page.evaluate(`(() => { const p = ${POPUP}; const b = p.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + Math.min(60, b.height / 2));
      return { insideTable: !!p.closest('#screen'), onTop: p.contains(hit) }; })()`);
    assert.equal(r.insideTable, false);
    assert.equal(r.onTop, true);
  });

  it("search still filters (code and name, any case)", async () => {
    const page = pages[0];
    await page.evaluate(`${nameInput(1)}.select()`);
    await page.type("rib");
    await page.waitFor(`${OPTIONS}.length === 12`, { label: "12 RIB cards" });
    assert.ok((await page.evaluate(`${OPTIONS}.map((o) => o.children[1].textContent)`)).every((n) => n.startsWith("RIB |")));
    await page.evaluate(`${nameInput(1)}.select()`);
    await page.type("FABRIC-00042");
    await page.waitFor(`${OPTIONS}.length === 1`, { label: "by code" });
  });

  it("clicking a row fills that BOM row (card id, code, full name, Width/Weight) — other rows untouched, nothing saved, the edit kept as an unsaved draft", async () => {
    const page = pages[0];
    await page.evaluate(`window.__calls = []`);
    await page.click(`${OPTIONS}[0]`);
    await page.waitFor(`!${POPUP}`, { label: "closed" });
    const card = CARDS[41];
    assert.equal(await page.evaluate(`${nameInput(1)}.value`), card.inventoryName);
    assert.equal(await page.evaluate(`${ROWS}.length`), 2, "no row added");
    assert.equal(await page.evaluate(`${nameInput(0)}.value`), DB.lines[0].fabricName, "the other row is unchanged");
    assert.deepEqual(await page.evaluate(`window.__calls`), [], "nothing written");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "unsaved draft" });

    await page.evaluate(`window.__open()`); // leave and come back (remount)
    await page.waitFor(`${ROWS}.length === 2 && ${nameInput(1)}?.value === ${JSON.stringify(card.inventoryName)}`, { timeout: 10000, label: "selection restored from the draft" });

    await saveAndReload(page);
    const [[, , lines]] = await page.evaluate(`window.__calls.filter((c) => c[0] === "upsertLines")`);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName, lines[1].marketWidth, lines[1].marketWeight],
      [card.id, card.inventoryCode, card.inventoryName, card.fWidth, card.fWeight]);
    assert.deepEqual([lines[0].fabricInventoryId, lines[0].fabricCode, lines[0].explanation, lines[0].quantity], [3, "FABRIC-00003", "CUFFS", 1.5], "row 1 unchanged");
    assert.equal(lines[1].explanation, "SECOND ROW", "the row's other fields kept");
  });

  it("keyboard: ↓ moves the highlight (scrolled into view), Enter picks it, Escape closes without changing the row", async () => {
    const page = pages[0];
    await typeIn(page, 0, "terry");
    await page.press("ArrowDown");
    await page.press("ArrowDown");
    const picked = await page.evaluate(`${OPTIONS}.find((o) => o.getAttribute('aria-selected') === 'true').children[0].textContent`);
    assert.equal(picked, "FABRIC-00012", "third terry card highlighted");
    await page.press("Enter");
    await page.waitFor(`!${POPUP}`, { label: "picked" });
    assert.equal(await page.evaluate(`${nameInput(0)}.value`), CARDS[11].inventoryName);

    await typeIn(page, 0, "jersey");
    await page.press("Escape");
    await page.waitFor(`!${POPUP}`, { label: "escaped" });
  });

  // ── The search-icon "Select Fabric Card" dialog (CardLookupDialog size="large") ────────────────
  // The OPEN dialog; a closed one may still be in the page for its fade-out — `${GONE}` waits until it is removed.
  const DIALOG = `document.querySelector('[role=dialog][data-lookup-size][data-state=open]')`;
  const GONE = `!document.querySelector('[role=dialog][data-lookup-size]')`;
  const DROWS = `[...${DIALOG}.querySelectorAll('[data-lookup-row]')]`;
  const openDialog = async (page, row) => {
    await page.click(`${ROWS}[${row}].querySelector('button[title="Browse Fabric Cards"]')`);
    await page.waitFor(`!!${DIALOG} && ${DROWS}.length > 0`, { timeout: 10000, label: "dialog with rows" });
    // Its zoom-in animation finished, so clicks land where the controls really are.
    await page.waitFor(`${DIALOG}.getAnimations({ subtree: true }).every((a) => a.playState !== "running")`, { label: "dialog settled" });
  };
  const dialogSearch = async (page, text, expected) => {
    await page.evaluate(`${DIALOG}.querySelector('input').select()`);
    await page.type(text);
    await page.press("Enter");
    await page.waitFor(`${DROWS}.length === ${expected}`, { label: `${expected} results for ${text}` });
  };

  it("search icon → a near-full-screen dialog: ≈90vw × ≈85vh, centred, inside the viewport, search on top, grid filling the rest", async () => {
    const page = await open({ width: 1280, height: 900 });
    await openDialog(page, 1);
    const d = await box(page, DIALOG);
    assert.equal(await page.evaluate(`${DIALOG}.dataset.lookupSize`), "large");
    assert.ok(Math.abs(d.width - Math.min(0.9 * d.vw, 1400)) <= 2, `width ${d.width} (viewport ${d.vw})`);
    assert.ok(Math.abs(d.height - 0.85 * d.vh) <= 2, `height ${d.height} (viewport ${d.vh})`);
    assert.ok(Math.abs(d.left - (d.vw - d.right)) <= 2 && d.top >= 0 && d.bottom <= d.vh, `centred and inside: ${JSON.stringify(d)}`);
    const layout = await page.evaluate(`(() => { const dlg = ${DIALOG}; const search = dlg.querySelector('input').getBoundingClientRect(); const grid = dlg.querySelector('[data-lookup-scroll]').getBoundingClientRect(); const b = dlg.getBoundingClientRect();
      return { searchAboveGrid: search.bottom <= grid.top, gridToBottom: Math.abs(grid.bottom - b.bottom) <= 2, title: dlg.querySelector('h2')?.textContent,
        headings: [...dlg.querySelectorAll('thead th')].map((t) => t.textContent.trim()).filter(Boolean), close: !![...dlg.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Close') }; })()`);
    assert.deepEqual(layout, { searchAboveGrid: true, gridToBottom: true, title: "Select Fabric Card", headings: ["Fabric Code", "Fabric Name / Specification", "Status"], close: true });
  });

  it("dialog grid: Code ≈150px, complete names wrapped (rows grow), no ellipsis, no horizontal scroll; rows scroll inside under a sticky header", async () => {
    const page = pages.at(-1);
    const g = await page.evaluate(`(() => { const dlg = ${DIALOG}; const scroller = dlg.querySelector('[data-lookup-scroll]'); const row = ${DROWS}[0]; const [code, name] = row.children;
      const cs = getComputedStyle(name); const before = scroller.scrollHeight > scroller.clientHeight; scroller.scrollTop = scroller.scrollHeight;
      const head = dlg.querySelector('thead').getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      return { codeWidth: code.getBoundingClientRect().width, name: name.textContent, whiteSpace: cs.whiteSpace, overflow: cs.textOverflow, clipped: name.scrollWidth > name.clientWidth + 1,
        lines: Math.round((name.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight)),
        hScroll: scroller.scrollWidth > scroller.clientWidth + 1 || (scroller.querySelector('[data-slot=table-container]')?.scrollWidth ?? 0) > (scroller.querySelector('[data-slot=table-container]')?.clientWidth ?? 0) + 1,
        rows: ${DROWS}.length, scrolls: before && scroller.scrollTop > 0, headerStuck: Math.abs(head) <= 1, dialogInside: dlg.getBoundingClientRect().bottom <= innerHeight }; })()`);
    assert.ok(Math.abs(g.codeWidth - 150) <= 1, `code column ${g.codeWidth}`);
    assert.equal(g.name, CARDS[0].inventoryName, "complete name");
    assert.equal(g.whiteSpace, "normal");
    assert.notEqual(g.overflow, "ellipsis");
    assert.equal(g.clipped, false);
    assert.ok(g.lines >= 2, `wraps onto ${g.lines} lines`);
    assert.equal(g.hScroll, false, "no horizontal scrolling");
    assert.equal(g.rows, 60);
    assert.ok(g.scrolls && g.headerStuck && g.dialogInside, JSON.stringify(g));
  });

  it("dialog search by code and by name (Enter) still works", async () => {
    const page = pages.at(-1);
    await dialogSearch(page, "FABRIC-00042", 1);
    await dialogSearch(page, "rib", 12);
    assert.ok((await page.evaluate(`${DROWS}.map((r) => r.children[1].textContent)`)).every((n) => n.startsWith("RIB |")));
  });

  it("clicking a record selects that Fabric Card into the BOM row (id, code, name) and closes; nothing is saved; the edit is an unsaved draft", async () => {
    const page = pages.at(-1);
    await page.evaluate(`window.__calls = []`);
    await page.click(`${DROWS}[1]`); // the 2nd RIB card = FABRIC-00008
    await page.waitFor(GONE, { label: "closed" });
    assert.equal(await page.evaluate(`${nameInput(1)}.value`), CARDS[7].inventoryName);
    assert.deepEqual(await page.evaluate(`window.__calls`), [], "nothing written");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "unsaved draft" });
    await saveAndReload(page);
    const [[, , lines]] = await page.evaluate(`window.__calls.filter((c) => c[0] === "upsertLines")`);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName], [CARDS[7].id, CARDS[7].inventoryCode, CARDS[7].inventoryName]);
    assert.equal(lines[0].fabricCode, "FABRIC-00003", "the other row unchanged");
  });

  it("dialog keyboard: ↓/↓/Enter picks the highlighted record; Escape closes without changing anything", async () => {
    const page = pages.at(-1);
    await page.waitFor(`!document.querySelector('#screen')?.textContent.includes('Loading BOM') && ${ROWS}.length === 2`, { timeout: 10000, label: "reloaded after save" });
    await openDialog(page, 0);
    await page.click(`${DIALOG}.querySelector('input')`);
    await page.press("ArrowDown");
    await page.press("ArrowDown");
    assert.equal(await page.evaluate(`${DROWS}.find((r) => r.getAttribute('aria-selected') === 'true').children[0].textContent`), "FABRIC-00002");
    await page.press("Enter");
    await page.waitFor(GONE, { label: "picked" });
    assert.equal(await page.evaluate(`${nameInput(0)}.value`), CARDS[1].inventoryName);

    await openDialog(page, 0);
    await page.press("Escape");
    await page.waitFor(GONE, { label: "escaped" });
    assert.equal(await page.evaluate(`${nameInput(0)}.value`), CARDS[1].inventoryName, "unchanged by Escape");
  });

  it("opening and closing the dialog (close button) keeps every unsaved BOM edit", async () => {
    const page = pages.at(-1);
    const explanation = `(() => { const rows = ${ROWS}; const i = [...rows[0].closest('table').querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === 'Explanation'); return rows[1].children[i].querySelector('input'); })()`;
    await page.click(explanation);
    await page.evaluate(`${explanation}.select()`);
    await page.type("UNSAVED NOTE");
    await openDialog(page, 1);
    await page.click(`[...${DIALOG}.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Close')`);
    await page.waitFor(GONE, { label: "closed" });
    assert.equal(await page.evaluate(`${explanation}.value`), "UNSAVED NOTE");
    assert.equal(await page.evaluate(`${nameInput(0)}.value`), CARDS[1].inventoryName, "the unsaved selection is kept too");
    assert.ok(await page.evaluate(`!!document.querySelector('#screen [data-testid="draft-notice"]')`), "still an unsaved draft");
  });

  it("narrow window: the dialog shrinks to fit and its controls stay reachable", async () => {
    const page = await open({ width: 520, height: 700 });
    await openDialog(page, 1);
    const d = await box(page, DIALOG);
    assert.ok(d.left >= 0 && d.right <= d.vw && d.top >= 0 && d.bottom <= d.vh, JSON.stringify(d));
    const reachable = await page.evaluate(`(() => { const dlg = ${DIALOG}; const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
      return [vis(dlg.querySelector('input')), vis([...dlg.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Close'))]; })()`);
    assert.deepEqual(reachable, [true, true]);
  });

  it("narrow window: the lookup shrinks to fit the viewport", async () => {
    const page = await open({ width: 520, height: 700 });
    await typeIn(page, 1, "fabric");
    const b = await box(page, POPUP);
    assert.ok(b.left >= 0 && b.right <= b.vw && b.width <= b.vw - 16, JSON.stringify(b));
    assert.ok(b.height <= 0.65 * b.vh + 1, `height ${b.height}`);
  });

  // ── Paste / type a complete Fabric Name: resolved to the actual Fabric Card ──────────────────────
  /** A real paste into the row's Fabric Name: the paste event, then the browser's own value change. */
  const paste = (page, row, text) => page.evaluate(`(() => { const el = ${nameInput(row)}; el.focus(); el.select();
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const codeOf = (page, row) => page.evaluate(`(() => { const tr = ${ROWS}[${row}];
    const i = [...tr.closest('table').querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === 'Fabric Code'); return tr.children[i].querySelector('input')?.value ?? null; })()`);
  const notLinked = (page, row) => page.evaluate(`!!${ROWS}[${row}].querySelector('[data-testid="card-not-linked"]')`);
  const saveLines = async (page) => {
    await page.evaluate(`window.__calls = []; window.__toasts = []`);
    await page.click(`[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__toasts || []).some(([k, m]) => k === "success" && m === "BOM saved")`, { timeout: 10000, label: "saved" });
    const [[, , lines]] = await page.evaluate(`window.__calls.filter((c) => c[0] === "upsertLines")`);
    await page.waitFor(`!document.querySelector('#screen')?.textContent.includes('Loading BOM') && ${ROWS}.length === 2`, { timeout: 10000, label: "reloaded after save" });
    return lines;
  };

  it("pasting a card's complete name links that Fabric Card: Code, card id, Width/Weight — exactly as picking it; the row's other values stay; an unsaved draft until Save", async () => {
    const page = await open();
    const card = CARDS[1]; // has Width 73 / Weight 301
    await paste(page, 1, card.inventoryName);
    await page.waitFor(`${ROWS}[1] && (() => { const tr = ${ROWS}[1]; const i = [...tr.closest('table').querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === 'Fabric Code'); return tr.children[i].querySelector('input')?.value === ${JSON.stringify(card.inventoryCode)}; })()`, { label: "Fabric Code filled" });
    assert.equal(await page.evaluate(`${nameInput(1)}.value`), card.inventoryName);
    assert.equal(await notLinked(page, 1), false);
    assert.deepEqual(await page.evaluate(`(window.__calls || []).filter((c) => c[0] === "upsertLines")`), [], "nothing saved by the paste");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "an unsaved draft" });
    await page.evaluate(`document.activeElement?.blur()`); // leaving the field does not select it a second time
    const lines = await saveLines(page);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName, lines[1].marketWidth, lines[1].marketWeight],
      [card.id, card.inventoryCode, card.inventoryName, card.fWidth, card.fWeight], "the same values a list selection gives");
    assert.equal(lines[1].explanation, "SECOND ROW", "the row's own values are kept");
    assert.deepEqual([lines[0].fabricInventoryId, lines[0].fabricCode], [3, "FABRIC-00003"], "the other row is unchanged");
  });

  it("typing the complete name (any case, extra spaces) and leaving the field links it too; partial text never does", async () => {
    const page = await open();
    const card = CARDS[4];
    await page.click(nameInput(1));
    await page.evaluate(`${nameInput(1)}.select()`);
    // (Tab / Enter pick the HIGHLIGHTED suggestion, as before — a deliberate keyboard choice. Leaving the
    // field without choosing — a blur — is where partial text must stay unlinked.)
    await page.type(card.inventoryName.slice(0, 20)); // partial
    await page.evaluate(`document.activeElement?.blur()`);
    await page.waitFor(`!!${ROWS}[1].querySelector('[data-testid="card-not-linked"]')`, { label: "partial text: not linked" });
    assert.equal(await codeOf(page, 1), "");
    await page.click(nameInput(1));
    await page.evaluate(`${nameInput(1)}.select()`);
    await page.type(card.inventoryName.toUpperCase().replace(/ \| /g, " |  "));
    await page.evaluate(`document.activeElement?.blur()`);
    await page.waitFor(`!${ROWS}[1].querySelector('[data-testid="card-not-linked"]')`, { label: "linked on leaving the field" });
    assert.equal(await codeOf(page, 1), card.inventoryCode);
  });

  it("two cards with the same name: nothing is picked for the user — the list opens with both, and picking one links that one", async () => {
    const twin = { ...CARDS[2], id: 900, inventoryCode: "FABRIC-00900", fWidth: 99, fWeight: 999 };
    const page = await open({ cards: [...CARDS, twin] });
    await paste(page, 1, twin.inventoryName);
    await page.waitFor(`!!${POPUP}`, { label: "matches shown" });
    const codes = await page.evaluate(`${OPTIONS}.filter((o) => o.children[1].textContent === ${JSON.stringify(twin.inventoryName)}).map((o) => o.children[0].textContent)`);
    assert.deepEqual(codes.sort(), [CARDS[2].inventoryCode, "FABRIC-00900"]);
    assert.equal(await codeOf(page, 1), "", "no arbitrary record selected");
    await page.click(`${OPTIONS}.find((o) => o.children[0].textContent === "FABRIC-00900")`);
    await page.waitFor(`!${POPUP}`, { label: "picked" });
    assert.equal(await codeOf(page, 1), "FABRIC-00900");
  });

  // ── Paste / type a Fabric Code into the Code cell ──────────────────────────────────────────────
  const codeInput = (row) => `${ROWS}[${row}].querySelector('input[placeholder="—"]')`;
  // Clicked first (as a user does): only a page with real input focus fires the focus / blur events.
  const pasteCode = async (page, row, text) => { await page.click(codeInput(row)); return page.evaluate(`(() => { const el = ${codeInput(row)}; el.focus(); el.select();
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event("input", { bubbles: true })); })()`); };
  const cellInput = (row, header) => `(() => { const tr = ${ROWS}[${row}]; const i = [...tr.closest('table').querySelectorAll('thead th')].findIndex((th) => th.textContent.trim() === ${JSON.stringify(header)}); return tr.children[i]?.querySelector('input'); })()`;

  it("pasting a Fabric Code (spaces around it ignored) links that card: Code, full Name, card id, Width/Weight — the same selection as the Name lookup; the row's other values stay; an unsaved draft until Save", async () => {
    const page = await open();
    const card = CARDS[1]; // Width 73 / Weight 301
    await pasteCode(page, 1, `  ${card.inventoryCode} `);
    await page.waitFor(`${nameInput(1)}.value === ${JSON.stringify(card.inventoryName)}`, { label: "card linked" });
    assert.equal(await codeOf(page, 1), card.inventoryCode);
    assert.deepEqual(await page.evaluate(`(window.__calls || []).filter((c) => c[0] === "upsertLines")`), [], "nothing saved by the paste");
    await page.waitFor(`!!document.querySelector('#screen [data-testid="draft-notice"]')`, { label: "an unsaved draft" });
    await page.evaluate(`document.activeElement?.blur()`);
    const lines = await saveLines(page);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName, lines[1].marketWidth, lines[1].marketWeight],
      [card.id, card.inventoryCode, card.inventoryName, card.fWidth, card.fWeight]);
    assert.equal(lines[1].explanation, "SECOND ROW", "the row's own values are kept");
    assert.deepEqual([lines[0].fabricInventoryId, lines[0].fabricCode, lines[0].explanation], [3, "FABRIC-00003", "CUFFS"], "the other row is unchanged");
    assert.equal(lines.length, 2, "no row added");
  });

  it("a card without Width/Weight leaves the row's own Market Width/Weight as they were (nothing invented); typing a Code + Enter links too", async () => {
    const page = await open();
    const card = CARDS[0]; // no Width / Weight
    await page.click(codeInput(1));
    await page.evaluate(`${codeInput(1)}.select()`);
    await page.type(card.inventoryCode.toLowerCase());
    await page.press("Enter");
    await page.waitFor(`${nameInput(1)}.value === ${JSON.stringify(card.inventoryName)}`, { label: "linked by Enter" });
    const lines = await saveLines(page);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].marketWidth, lines[1].marketWeight], [card.id, card.inventoryCode, 0, 0]);
  });

  it("an unknown Code links nothing and creates nothing: the Code cell is marked, the row keeps no Code; Save sends no card", async () => {
    const page = await open();
    await page.evaluate(`window.__toasts = []`);
    await pasteCode(page, 1, "FABRIC-99999");
    await page.evaluate(`document.activeElement?.blur()`);
    await page.waitFor(`!!${ROWS}[1].querySelector('[data-testid="code-not-found"]')`, { label: "marked" });
    assert.ok((await page.evaluate(`window.__toasts`)).some(([k, m]) => k === "info" && /No single Fabric Card has the Code "FABRIC-99999"/.test(m)));
    assert.equal(await page.evaluate(`${nameInput(1)}.value`), "", "no Name filled in");
    const lines = await saveLines(page);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName], [null, "", ""]);
    assert.ok(!(await page.evaluate(`JSON.stringify(window.__calls || [])`)).includes("create"), "no Fabric Card created");
  });

  it("pasting the same Code again is not a second selection (the row's own edits stay); a different Code re-links; Escape restores the linked Code", async () => {
    const page = await open();
    const card = CARDS[1];
    await pasteCode(page, 1, card.inventoryCode);
    await page.waitFor(`${nameInput(1)}.value === ${JSON.stringify(card.inventoryName)}`, { label: "linked" });
    await page.click(cellInput(1, "Market Width"));
    await page.evaluate(`${cellInput(1, "Market Width")}.select()`);
    await page.type("55");
    await pasteCode(page, 1, card.inventoryCode); // again
    await page.evaluate(`document.activeElement?.blur()`);
    await page.sleep(200);
    assert.equal(await page.evaluate(`${cellInput(1, "Market Width")}.value`), "55", "not re-selected (a re-selection would reset Market Width from the card)");
    assert.equal(await page.evaluate(`${ROWS}.length`), 2, "no row added");
    await pasteCode(page, 1, CARDS[4].inventoryCode);
    await page.waitFor(`${nameInput(1)}.value === ${JSON.stringify(CARDS[4].inventoryName)}`, { label: "re-linked" });
    await page.click(codeInput(1));
    await page.evaluate(`${codeInput(1)}.select()`);
    await page.type("FAB");
    await page.press("Escape");
    await page.waitFor(`${codeInput(1)}.value === ${JSON.stringify(CARDS[4].inventoryCode)}`, { label: "Escape restores" });
  });

  it("unknown text is kept as text, clearly not linked — no card is created or invented; Save sends no card", async () => {
    const page = await open();
    await paste(page, 1, "TERRY | 999 GSM | NOT A REAL CARD");
    await page.evaluate(`document.activeElement?.blur()`);
    await page.waitFor(`!!${ROWS}[1].querySelector('[data-testid="card-not-linked"]')`, { label: "not linked" });
    assert.equal(await codeOf(page, 1), "");
    const lines = await saveLines(page);
    assert.deepEqual([lines[1].fabricInventoryId, lines[1].fabricCode, lines[1].fabricName], [null, "", "TERRY | 999 GSM | NOT A REAL CARD"]);
    assert.ok(!(await page.evaluate(`JSON.stringify(window.__calls || [])`)).includes("create"), "no Fabric Card created");
  });
});
