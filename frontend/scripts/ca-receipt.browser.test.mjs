// Current Account Receipts list + Current Account Receipt screen (Finance ERP › General Ledger) in a REAL
// browser (headless Chrome/Edge) against the in-memory API of fixtures/ca-receipt.harness.tsx — no
// backend, no database. Checks the legacy list columns, sort / filter / open / New-by-type, the entry
// screen's title, grid order and values (type 1 debit-only), the footer (balance "Unavailable" until the
// subledger exists), Column Definitions (legacy order, defaults, Close / Save), the empty current-account
// notice, and that a new receipt saves its header (with Cash) and then its draft line.
//   Run: npm run test:ca-receipt-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { assertGridScrollsUnderPinnedHeader, compileAppCss } from "./grid-scroll-probe.mjs";
import { registerColumnManagerTests, registerWorklistTests } from "./finance-receipt-grid-shared.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const head = (id, receiptType, receiptNo, receiptDate, extra = {}) => ({
  id, receiptType, receiptNo, receiptDate, documentNo: null, controlCode: 0, specialCode: null, accessCode: null, explanation: null,
  costCenterId: null, costCenterCode: null, costCenterName: null, forexId: 61, forexCode: "PKR", forexRate: 0, cashId: 71,
  workplaceName: "Main Factory", glReceiptNo: null, glReceiptDate: null, readOnlyReason: null, lines: [], ...extra,
});
const DB = {
  accounts: [{ id: 41, code: "S-0146", name: "Imprest A/C Mr Azhar Purchaser" }, { id: 42, code: "S-0200", name: "Supplier Two" }],
  forex: [{ id: 61, code: "PKR", name: "Pakistani Rupee" }],
  cash: [{ id: 71, code: "01", name: "Cash in Hand" }],
  receipts: [
    head(5, 1, "00000005", "2026-05-04", {
      glReceiptNo: "00000001", glReceiptDate: "2026-05-04",
      lines: [{ id: 1, itemOrderNo: 1, currentAccountId: 41, debit: 5000, credit: 0, forexId: 61, forexRate: 0, forexDebit: 0, forexCredit: 0, explanation: null, termDate: null }],
    }),
    head(6, 2, "00000002", "2026-04-27"),
    head(7, 1, "00000004", "2026-04-27", { documentNo: "DOC-4" }),
  ],
};
const STUBS = {
  "@/lib/nexuscore-api": `exports.legacyErpApi = new Proxy({}, { get: (t, k) => window.__api[k] });
    exports.fetchAllPages = async (fetchPage) => { const r = await fetchPage({ page: 1, pageSize: 500 }); return Array.isArray(r) ? r : (r && r.rows) || []; };`,
  "@/lib/api": `exports.settingsApi = {
      getCurrentSettings: async () => ({ tablePreferences: { ...(window.__prefs || {}) } }),
      updateCurrentSettings: async (d) => { window.__prefs = { ...(window.__prefs || {}), ...(d.tablePreferences || {}) }; return {}; },
    };`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1" });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => (v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 })), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d) => { window.__dirty = d; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = (t) => { window.__title = t; }; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp/general-ledger/current-account-receipts";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Current Account Receipts list and screen in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const listRows = () => page.evaluate(`[...document.querySelectorAll('[data-testid=car-list] tbody tr[data-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(1, 6).map((td) => td.textContent.trim()))`);
  const headers = () => page.evaluate(`[...document.querySelectorAll('[data-testid=car-grid] thead th[data-col]')].map((th) => th.textContent.trim())`);
  const gridCol = (col) => page.evaluate(`[...document.querySelectorAll('[data-testid=car-grid] tbody tr')].map((tr) => { const td = tr.querySelector('td[data-col="${col}"]'); return td ? (td.querySelector('input')?.value ?? td.textContent).trim() : null; })`);
  const setSelect = (sel, v) => page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const open = async (o, ready) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__title = undefined; window.__open(${JSON.stringify(o)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && (${ready})`, { timeout: 10000, label: "screen ready" });
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ca-receipt.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); }
  });

  it("list: legacy columns (Receipt Type / Receipt No / Receipt Date / Document No / Cash Code); sort, filter, open, New by type", async () => {
    await open({ screen: "list" }, `document.querySelectorAll('[data-testid=car-list] tbody tr[data-id]').length === 3`);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=car-list] thead th button')].map((b) => b.textContent.trim())`),
      ["Receipt Type", "Receipt No", "Receipt Date↓", "Document No", "Cash Code"].map((s) => s.replace("↓", "")));
    assert.deepEqual((await listRows())[0], ["1-Cash Payment", "00000005", "5/4/2026", "", "01"]);
    await page.click(`[...document.querySelectorAll('[data-testid=car-list] thead button')].find((b) => b.textContent.trim() === 'Cash Code')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'list' && c[3]?.sortBy === 'cashCode')`, { label: "sorted" });
    await page.click(`document.querySelector('[data-testid=car-filter-toggle]')`);
    await page.waitFor(`!!document.querySelector('[aria-label="Filter by receipt type"]')`, { label: "filter panel" });
    await setSelect('[aria-label="Filter by receipt type"]', "2");
    await page.click(`document.querySelector('[data-testid=car-filter-apply]')`);
    await page.waitFor(`document.querySelectorAll('[data-testid=car-list] tbody tr[data-id]').length === 1`, { label: "filtered" });
    await page.evaluate(`document.querySelector('[data-testid=car-list] tbody tr[data-id="6"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["/finance-erp/general-ledger/current-account-receipts?id=6&mode=edit"]);
    await setSelect("[data-testid=car-new-type]", "2");
    await page.click(`document.querySelector('[data-testid=car-new]')`);
    assert.equal((await page.evaluate(`window.__nav`)).at(-1), "/finance-erp/general-ledger/current-account-receipts?mode=create&receiptType=2");
  });

  it("receipt (1-Cash Payment): legacy title, grid order (debit side only), values, footer", async () => {
    await open({ screen: "form", params: { id: "5", mode: "edit" } }, `document.querySelectorAll('[data-testid=car-grid] tbody tr[data-line]').length >= 1 && /Imprest/.test(document.querySelector('[data-testid=car-grid]').textContent)`);
    assert.equal(await page.evaluate(`window.__title`), "Current Account Receipt [1-Cash Payment] - 00000005");
    assert.deepEqual(await headers(), ["Current Account Code", "Current Account Name", "Special Code", "Explanation", "Term Date", "Document", "Debit", "Forex", "Forex Rate", "Forex Debit"]);
    assert.deepEqual((await gridCol("currentAccountCode")).slice(0, 1), ["S-0146"]);
    assert.deepEqual((await gridCol("debit")).slice(0, 1).map(Number), [5000]);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=car-total-debit]').textContent`), "5,000.0000");
    assert.match(await page.evaluate(`document.querySelector('[data-testid=car-general-ledger]').textContent`), /5\/4\/2026\s*00000001/);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=car-workplace]').textContent`), "WorkplaceMain Factory");
    await page.click(`document.querySelector('[data-testid=car-grid] tbody tr td[data-col="currentAccountName"]')`);
    await page.waitFor(`document.querySelector('[data-testid=car-account-name]').textContent === 'Imprest A/C Mr Azhar Purchaser'`, { label: "account in footer" });
    await page.waitFor(`document.querySelector('[data-testid=car-balance]').textContent === 'Unavailable'`, { label: "balance unavailable (no subledger)" });
  });

  // Column Manager on the line grid (type 2 = Cash Collection) and Customize Worklist on the list.
  registerColumnManagerTests({
    page: () => page,
    openForm: () => open({ screen: "form", params: { id: "6", mode: "edit" } }, `!!document.querySelector('[data-testid=car-grid] tbody tr')`),
    tid: "car", storageKey: "caReceiptLineGridT2",
    required: "Current Account Code", show: ["Dealer Code", "dealerCode"], move: "Explanation", resizeKey: "currentAccountName",
    defaultHeaders: ["Current Account Code", "Current Account Name", "Special Code", "Explanation", "Term Date", "Document", "Credit", "Forex", "Forex Rate", "Forex Credit"],
  });
  registerWorklistTests({
    page: () => page, openList: () => open({ screen: "list" }, `document.querySelectorAll('[data-testid=car-list] tbody tr[data-id]').length === 3`),
    tid: "car", sourceLabel: "Current Account Receipt List", primary: "current-account-receipt-list", storageKey: "currentAccountReceiptsListWorklists",
    fields: ["Receipt No", "Document No", "Cash Id"], expectHeaders: ["Receipt No", "Document No", "Cash"],
    firstRowCells: () => page.evaluate(`[...document.querySelector('[data-testid=car-list] tbody tr[data-id="7"]').querySelectorAll('td')].slice(1, -1).map((td) => td.textContent.trim())`),
    expectCells: ["00000004", "DOC-4", "01 — Cash in Hand"],
  });

  it("empty current-account master shows a notice", async () => {
    await page.evaluate(`window.__emptyAccounts = true`);
    await open({ screen: "form", params: { mode: "create", receiptType: "3" } }, `!!document.querySelector('[data-testid=car-no-accounts]')`);
    await page.evaluate(`window.__emptyAccounts = false`);
  });

  it("a new receipt saves its header (type, cash kept) then its draft line with the picked current account", async () => {
    await open({ screen: "form", params: { mode: "create", receiptType: "1" } }, `document.querySelector('#car-receipt-no')?.value === '00000006' && !!document.querySelector('[data-testid=car-grid] tbody tr')`);
    assert.equal(await page.evaluate(`window.__title`), "New Current Account Receipt [1-Cash Payment]");
    await page.click(`document.querySelector('[data-testid=car-grid] tbody tr td[data-col="currentAccountCode"] input')`);
    await page.type("S-0200");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /S-0200/.test(o.textContent))`, { label: "account option" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => /S-0200/.test(o.textContent))`);
    await page.waitFor(`[...document.querySelectorAll('[data-testid=car-grid] td[data-col="currentAccountName"]')].some((td) => td.textContent.trim() === 'Supplier Two')`, { label: "name filled" });
    await page.click(`document.querySelector('[data-testid=car-grid] tbody tr td[data-col="debit"] input')`);
    await page.type("750");
    await page.evaluate(`document.activeElement.blur()`);
    await page.click(`document.querySelector('[data-testid=car-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { timeout: 8000, label: "line saved" });
    const [create] = await calls("create");
    assert.equal(create[1].receiptType, 1);
    const [item] = await calls("createItem");
    assert.deepEqual([item[2].currentAccountId, item[2].debit, item[2].credit], [42, 750, 0]);
  });
});

describe("Current Account Receipt lines grid with the app's real CSS: 30 lines scroll under pinned headers", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  const many = Array.from({ length: 30 }, (_, i) => ({ id: 200 + i, itemOrderNo: i + 1, currentAccountId: 41, debit: 100 + i, credit: 0, forexId: 61, forexRate: 0, forexDebit: 0, forexCredit: 0, explanation: `line ${i + 1}`, termDate: null }));
  before(async () => {
    const css = await compileAppCss(FRONTEND);
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "ca-receipt.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\/script")}</script></body>`);
    await lp.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (lp) await lp.close(); });

  it("scrolled to the last row and right edge, the column headers stay pinned, on top and aligned", async () => {
    const db = { ...DB, receipts: [{ ...DB.receipts[0], lines: many }, ...DB.receipts.slice(1)] };
    const gen = await lp.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__open(${JSON.stringify({ screen: "form", params: { id: "5", mode: "edit" } })})`);
    await lp.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelectorAll('[data-testid=car-grid] tbody tr[data-line]').length >= 30`, { timeout: 10000, label: "30 lines" });
    // A narrower pane than the harness default, so the grid also scrolls sideways.
    await lp.evaluate(`document.querySelector('#screen').style.width = '760px'`);
    await assertGridScrollsUnderPinnedHeader(lp, "[data-testid=car-grid] table", "Current Account Receipt 30 lines");
    assert.deepEqual(lp.consoleErrors, []);
  });
});
