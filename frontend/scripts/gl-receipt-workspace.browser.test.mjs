// GL Receipts list → GL Receipt through the REAL workspace tab system (fixtures/
// gl-receipt-workspace.harness.tsx): real double-clicks (press/release ×2) on real rows, the real
// navigateOrOpenTab / tab keys / persisted workspace store / content stack / tab params, the real
// lookup store, the real list and receipt pages. Only next/navigation (in-memory URL), the company
// slug, the generated registry (these two screens), the saved-settings API and the data API are
// stubbed. Each scenario boots a fresh page (optionally with a saved workspace, as after a reload).
//   Run: node --test scripts/gl-receipt-workspace.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORM = "/finance-erp/general-ledger/gl-receipts";
const LIST = "/finance-erp/general-ledger/gl-receipts-list";

const line = (id, accountId, debit, credit, extra = {}) => ({ id, itemOrderNo: id, accountId, costCenterId: null, explanation: null, manufacturingOrderNo: null, termDate: "2026-06-16", documentNo: null, debit, credit, ...extra });
const head = (o) => ({ receiptType: 1, controlCode: null, specialCode: null, accessCode: null, projectId: null, projectCode: null, projectName: null, regBookNo: null, workplaceName: "Main Workplace", resource: null, ...o });
const DB = {
  nextLineId: 100,
  gl: [
    { id: 11, accountCode: "03-02-05-01-00001", accountName: "Sales Tax Receiveable", inUse: true },
    { id: 12, accountCode: "05-01-04-01-00002", accountName: "Fabric Dyeing & Finishing Charges", inUse: true },
    { id: 13, accountCode: "02-02-02-07-00003", accountName: "Creditors - Commercial Dyeing", inUse: true },
  ],
  cc: [], wo: [], projects: [],
  receipts: [
    head({ id: 1, receiptNo: "00000001", receiptDate: "2026-06-16", documentNo: "INV#3607", explanation: "Draft voucher", readOnlyReason: null, postingStatus: "draft", lines: [line(1, 11, 100, 0), line(2, 13, 0, 100)] }),
    head({ id: 2, receiptNo: "00000002", receiptDate: "2026-06-17", documentNo: "JV-2", explanation: "Approved voucher", readOnlyReason: "approved", postingStatus: "approved-not-posted", lines: [line(3, 11, 10, 0), line(4, 13, 0, 10)] }),
    head({ id: 7, receiptNo: "00000005", receiptDate: "2026-07-10", documentNo: "INV2-00000002", explanation: "JV of Invoice [2-Purchase Receipt] INV2-00000002",
      readOnlyReason: "posted", postingStatus: "posted", isLocked: true,
      // Invoice record id 42 on purpose ≠ anything in its number: the screen must open by the id.
      resource: { resource: "Invoice", resourceType: "2-Purchase Receipt", resourceNo: "INV2-00000002", resourceKind: "invoice", resourceId: 42, resourceReceiptType: 2 },
      lines: [line(5, 12, 2238988, 0), line(6, 13, 0, 2238988)] }),
    head({ id: 8, receiptNo: "00000006", receiptDate: "2026-07-11", documentNo: "R11-9", explanation: "JV of an inventory receipt", readOnlyReason: "posted", postingStatus: "posted", isLocked: true,
      resource: { resource: "Inventory Receipt", resourceType: "11-Outside Process Receive Receipt", resourceNo: "00000009", resourceKind: "inventory-receipt", resourceId: 55, resourceReceiptType: 11 },
      lines: [line(7, 12, 5, 0), line(8, 13, 0, 5)] }),
    head({ id: 9, receiptNo: "00000007", receiptDate: "2026-07-12", documentNo: "C-1", explanation: "JV of a contract", readOnlyReason: "posted", postingStatus: "posted", isLocked: true,
      resource: { resource: "Contract", resourceType: "3", resourceNo: "CT-00000001", resourceKind: "contract", resourceId: 5, resourceReceiptType: 3 },
      lines: [line(9, 12, 5, 0), line(10, 13, 0, 5)] }),
    head({ id: 10, receiptNo: "00000008", receiptDate: "2026-07-13", documentNo: "X", explanation: "Invoice resource without a record id (older server)", readOnlyReason: "posted", postingStatus: "posted", isLocked: true,
      resource: { resource: "Invoice", resourceType: "2-Purchase Receipt", resourceNo: "INV2-00000003" },
      lines: [line(11, 12, 5, 0), line(12, 13, 0, 5)] }),
  ],
};
const INVOICE = "/legacy-erp/receipt-invoices";
const INV_RECEIPT = "/legacy-erp/inventory-receipts";

const STUBS = {
  "next/navigation": `
    const React = require("react");
    const L = (window.__loc = window.__loc || { path: "/", search: "" });
    const subs = new Set();
    window.__urlLog = [];
    const set = (url) => { const u = new URL(String(url), "http://app.local"); L.path = u.pathname; L.search = u.search.replace(/^\\?/, ""); window.__urlLog.push(u.pathname + u.search); subs.forEach((f) => f()); };
    window.history.replaceState = (_s, _t, url) => set(url);
    window.history.pushState = (_s, _t, url) => set(url);
    const snap = () => L.path + "?" + L.search;
    const useLoc = () => React.useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, snap);
    exports.usePathname = () => { useLoc(); return L.path; };
    exports.useSearchParams = () => { const s = useLoc(); return React.useMemo(() => new URLSearchParams(L.search), [s]); };
    exports.useRouter = () => window.__router;
    exports.useParams = () => ({});
    exports.redirect = () => {}; exports.notFound = () => {};`,
  "@/lib/company-path": `
    const L = () => window.__loc || { path: "/", search: "" };
    exports.APP_HOME_PATH = "/default";
    exports.toBrowserPath = (p) => p; exports.stripCompanySlug = (p) => p; exports.withCompanySlug = (p) => p;
    exports.slugFromPathname = () => null; exports.getClientCompanySlug = () => null; exports.isAppPath = () => true;
    exports.currentAppPath = (s = true) => L().path + (s && L().search ? "?" + L().search : "");`,
  "./registry.generated": `
    const Form = require("@/app/[company]/(auth)/finance-erp/general-ledger/gl-receipts/page").default;
    const List = require("@/app/[company]/(auth)/finance-erp/general-ledger/gl-receipts-list/page").default;
    // Source-document screens: stand-ins at the real routes that show the params their tab hands them
    // (what the real invoice / inventory receipt screens load by — covered by their own suites).
    const React = require("react");
    const { useWorkspaceSearchParams } = require("@/hooks/use-workspace-search-params");
    const Source = (name) => function SourceScreen() {
      const p = useWorkspaceSearchParams();
      return React.createElement("div", { "data-source-screen": name }, name + " " + p.toString());
    };
    exports.GENERATED_WORKSPACE_MODULES = [{ path: "${FORM}", Component: Form }, { path: "${LIST}", Component: List },
      { path: "${INVOICE}", Component: Source("invoice") }, { path: "${INV_RECEIPT}", Component: Source("inventory-receipt") }];
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/nexuscore-api": `exports.legacyErpApi = new Proxy({}, { get: (t, k) => window.__api[k] });`,
  "@/lib/api": `exports.settingsApi = {
      getCurrentSettings: async () => ({ tablePreferences: JSON.parse(JSON.stringify(window.__prefs || {})) }),
      updateCurrentSettings: async (d) => { window.__prefs = { ...(window.__prefs || {}), ...(d.tablePreferences || {}) }; return {}; },
    };`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1" });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => (v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 })), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let js;
let page;

describe("GL Receipts list → GL Receipt through the real workspace tabs", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  afterEach(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
      page = null;
    }
  });

  /** A fresh app: `prefs` is the saved settings (e.g. a saved workspace, as after a browser reload). */
  const boot = async (prefs = {}) => {
    js = js ?? bundle(path.join(FRONTEND, "scripts", "fixtures", "gl-receipt-workspace.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root" hidden></div><div id="ws-root"></div><script>window.__db = ${JSON.stringify(DB)}; window.__prefs = ${JSON.stringify(prefs)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`!!window.__ws && window.__ws.hydrated()`, { timeout: 20000, label: "workspace hydrated" });
  };
  const state = () => page.evaluate(`window.__ws.state()`);
  const pane = `[...document.querySelectorAll('#ws .absolute.inset-0')].find((d) => d.classList.contains('block'))`;
  const row = (no) => `[...(${pane})?.querySelectorAll('tbody tr') ?? []].find((tr) => tr.children[1]?.textContent.trim() === '${no}')`;
  const openList = async () => {
    await page.evaluate(`window.__ws.open("${LIST}")`);
    await page.waitFor(`!!(${row("00000005")})`, { timeout: 10000, label: "list rows" });
  };
  const goTo = (key) => page.evaluate(`window.__ws.goTo(${JSON.stringify(key)})`);
  /** The active tab shows receipt `no`, loaded and rendered. */
  const showsReceipt = (no) => page.waitFor(`(${pane})?.querySelector('#gl-receipt-no')?.value === '${no}' && (${pane}).querySelectorAll('[data-testid=gl-lines] tbody tr').length >= 2`, { timeout: 10000, label: `receipt ${no} shown` });
  const paneText = () => page.evaluate(`(${pane}).textContent`);
  const paneButtons = () => page.evaluate(`[...(${pane}).querySelectorAll('button')].map((b) => b.textContent.trim())`);

  it("double-click a draft row: opens that receipt's own tab (edit) and shows it", async () => {
    await boot();
    await openList();
    await page.dblclick(row("00000001"));
    await showsReceipt("00000001");
    const s = await state();
    assert.equal(s.active, `${FORM}?id=1`);
    assert.equal(s.tabs.find((t) => t.key === s.active).href, `${FORM}?id=1&mode=edit`);
    assert.ok((await paneButtons()).includes("Save"), "a draft opens editable");
  });

  it("double-click another row (posted): its own tab, its own data, Posted + Read only; the first receipt's tab keeps its receipt; reopening does not duplicate", async () => {
    await boot();
    await openList();
    await page.dblclick(row("00000001"));
    await showsReceipt("00000001");
    await goTo(LIST);
    await page.waitFor(`!!(${row("00000005")})`, { label: "list visible again" });
    await page.dblclick(row("00000005"));
    await showsReceipt("00000005");
    const s = await state();
    assert.equal(s.active, `${FORM}?id=7`);
    assert.equal(s.tabs.find((t) => t.key === s.active).href, `${FORM}?id=7&mode=view`);
    const text = await paneText();
    assert.match(text, /Posted/);
    assert.match(text, /Read only/);
    assert.match(text, /2-Purchase Receipt/);
    assert.match(text, /INV2-00000002/);
    assert.ok(!(await paneButtons()).includes("Save"), "posted is read-only");
    await goTo(`${FORM}?id=1`);
    await showsReceipt("00000001");
    await goTo(LIST);
    await page.waitFor(`!!(${row("00000005")})`, { label: "list visible" });
    await page.dblclick(row("00000005"));
    await showsReceipt("00000005");
    assert.deepEqual((await state()).tabs.map((t) => t.key).sort(), [FORM + "?id=1", FORM + "?id=7", LIST].sort(), "no duplicate tabs");
  });

  it("single-click only selects; Open opens the selected receipt", async () => {
    await boot();
    await openList();
    await page.click(row("00000002"));
    await page.waitFor(`${row("00000002")}.getAttribute('aria-selected') === 'true'`, { label: "selected" });
    await page.sleep(400);
    assert.deepEqual((await state()).tabs.map((t) => t.key), [LIST], "a single click opens nothing");
    await page.click(`[...(${pane}).querySelectorAll('button')].find((b) => b.textContent.trim() === 'Open')`);
    await showsReceipt("00000002");
    assert.equal((await state()).active, `${FORM}?id=2`);
  });

  it("after a reload with the GL Receipts tab saved in selection mode (from a Receipt No search), double-click still opens the receipt", async () => {
    // What the workspace saves after the Receipt No search icon opened the list: the list's one tab,
    // its href carrying mode=lookup and a requestId that died with the page that asked for it.
    const lookupHref = `${LIST}?key=gl-receipt&mode=lookup&requestId=gl-receipt-1-old&returnTab=${encodeURIComponent(`${FORM}?id=1&mode=edit`)}`;
    await boot({ workspace: { tabs: [{ key: `${FORM}?id=1`, href: `${FORM}?id=1&mode=edit`, dirty: false }, { key: LIST, href: lookupHref, dirty: false }], activeKey: LIST } });
    await page.evaluate(`window.history.replaceState(null, "", ${JSON.stringify(lookupHref)})`);
    await page.waitFor(`!!(${row("00000005")})`, { timeout: 10000, label: "restored list" });
    // Let the restored workspace settle (the hidden receipt 1 tab finishes loading) before acting,
    // as any user would — a double-click within milliseconds of the restore is not what this tests.
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'listItems' && c[1] === 1)`, { timeout: 10000, label: "restored receipt tab loaded" });
    await page.sleep(300);
    await page.dblclick(row("00000005"));
    await showsReceipt("00000005");
    const s = await state();
    assert.equal(s.active, `${FORM}?id=7`, "the double-clicked receipt is open and active");
    assert.ok(s.tabs.some((t) => t.key === LIST), "the list stays open (it is not closed as a finished lookup)");
    assert.equal(await page.evaluate(`window.__toasts || []`).then((t) => t.length), 0);
  });

  it("a live Receipt No search still works as selection: double-click hands the pick back, closes the list, and the receipt opens", async () => {
    await boot();
    await page.evaluate(`window.__ws.open("${FORM}?id=1&mode=edit")`);
    await showsReceipt("00000001");
    await page.click(`(${pane}).querySelector('button[aria-label="Find a GL receipt"]')`);
    await page.waitFor(`/Double-click a GL receipt, or press Select/.test((${pane})?.textContent || '') && !!(${row("00000005")})`, { timeout: 10000, label: "list in selection mode" });
    await page.dblclick(row("00000005"));
    await showsReceipt("00000005");
    const s = await state();
    assert.equal(s.active, `${FORM}?id=7`);
    assert.ok(!s.tabs.some((t) => t.key === LIST), "the selection list closed after the pick");
  });

  it("a Receipt No search whose requesting receipt tab was closed: the list acts as the normal list and double-click opens the receipt", async () => {
    await boot();
    await page.evaluate(`window.__ws.open("${FORM}?id=1&mode=edit")`);
    await showsReceipt("00000001");
    await page.click(`(${pane}).querySelector('button[aria-label="Find a GL receipt"]')`);
    await page.waitFor(`/Double-click a GL receipt, or press Select/.test((${pane})?.textContent || '')`, { timeout: 10000, label: "list in selection mode" });
    await page.evaluate(`window.__ws.close("${FORM}?id=1")`);
    await page.waitFor(`!(${pane})?.textContent.includes('Double-click a GL receipt, or press Select') && !!(${row("00000005")})`, { timeout: 10000, label: "normal list" });
    await page.dblclick(row("00000005"));
    await showsReceipt("00000005");
    assert.equal((await state()).active, `${FORM}?id=7`);
  });

  // ── Resource Type / Resource No → the source document ───────────────────────────────────────
  const info = (label) => `(${pane})?.querySelector('[data-info="${label}"]')`;
  const sourceScreen = () => page.evaluate(`(${pane})?.querySelector('[data-source-screen]')?.textContent ?? null`);
  const openReceipt = async (id, no) => {
    await page.evaluate(`window.__ws.open("${FORM}?id=${id}&mode=view")`);
    await showsReceipt(no);
  };

  for (const label of ["Resource No", "Resource Type"]) {
    it(`double-click ${label} on posted JV 00000005 opens its invoice INV2-00000002 (record 42, type 2) in the invoice screen's tab; the receipt stays Posted + Read only`, async () => {
      await boot();
      await openReceipt(7, "00000005");
      await page.click(info(label));
      await page.sleep(400);
      assert.deepEqual((await state()).tabs.map((t) => t.key), [`${FORM}?id=7`], "a single click opens nothing");
      await page.dblclick(info(label));
      await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=invoice]')`, { timeout: 10000, label: "invoice screen" });
      const s = await state();
      const tab = s.tabs.find((t) => t.key === s.active);
      assert.equal(tab.href, `${INVOICE}?receiptType=2&id=42`, "the existing invoice route, by the invoice's own record id and type");
      assert.equal(tab.key, `${INVOICE}?receiptType=2`, "the invoice screen's usual tab (one per invoice type)");
      assert.equal(await sourceScreen(), "invoice receiptType=2&id=42");
      // Back on the receipt: unchanged, still posted and read-only.
      await goTo(`${FORM}?id=7`);
      await showsReceipt("00000005");
      const text = await paneText();
      assert.match(text, /Posted/);
      assert.match(text, /Read only/);
      assert.ok(!(await paneButtons()).includes("Save"));
      // Again (either field): the same invoice tab, no duplicate.
      await page.dblclick(info(label === "Resource No" ? "Resource Type" : "Resource No"));
      await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=invoice]')`, { timeout: 10000, label: "invoice screen again" });
      assert.deepEqual((await state()).tabs.map((t) => t.key).sort(), [`${FORM}?id=7`, `${INVOICE}?receiptType=2`].sort());
    });
  }

  it("an inventory receipt source opens that receipt (its id + type) in the inventory receipt screen", async () => {
    await boot();
    await openReceipt(8, "00000006");
    await page.dblclick(info("Resource No"));
    await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=inventory-receipt]')`, { timeout: 10000, label: "inventory receipt screen" });
    const s = await state();
    assert.equal(s.tabs.find((t) => t.key === s.active).href, `${INV_RECEIPT}?id=55&mode=view&receiptType=11`);
  });

  it("GL Receipt → its invoice → the invoice's Inventory Receipt: each opens in its own tab and the earlier tabs stay open with their own records", async () => {
    await boot();
    await openReceipt(7, "00000005");
    await page.dblclick(info("Resource No"));
    await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=invoice]')`, { timeout: 10000, label: "invoice screen" });
    // What the invoice's Inventory Receipt double-click opens (invoice.browser.test.mjs asserts this href).
    await page.evaluate(`window.__ws.open("${INV_RECEIPT}?id=29&mode=view&receiptType=2")`);
    await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=inventory-receipt]')`, { timeout: 10000, label: "inventory receipt screen" });
    assert.equal(await sourceScreen(), "inventory-receipt id=29&mode=view&receiptType=2");
    const s = await state();
    assert.deepEqual(s.tabs.map((t) => t.href).sort(), [`${FORM}?id=7&mode=view`, `${INVOICE}?receiptType=2&id=42`, `${INV_RECEIPT}?id=29&mode=view&receiptType=2`].sort());
    assert.equal(s.active, `${INV_RECEIPT}?id=29`);
    await goTo(`${INVOICE}?receiptType=2`);
    await page.waitFor(`!!(${pane})?.querySelector('[data-source-screen=invoice]')`, { label: "invoice tab still there" });
    assert.equal(await sourceScreen(), "invoice receiptType=2&id=42");
  });

  for (const [id, no, why] of [[9, "00000007", "an unsupported source kind (Contract)"], [10, "00000008", "a resource without a record id"]]) {
    it(`${why}: double-click opens nothing and the receipt stays put`, async () => {
      await boot();
      await openReceipt(id, no);
      const urls = await page.evaluate(`window.__urlLog.length`);
      assert.equal(await page.evaluate(`getComputedStyle(${info("Resource No")}).cursor`), "auto", "not offered as a link");
      await page.dblclick(info("Resource No"));
      await page.dblclick(info("Resource Type"));
      await page.sleep(400);
      const s = await state();
      assert.deepEqual(s.tabs.map((t) => t.key), [`${FORM}?id=${id}`]);
      assert.equal(s.active, `${FORM}?id=${id}`);
      assert.equal(await page.evaluate(`window.__urlLog.length`), urls, "no navigation");
      assert.equal(await page.evaluate(`window.__toasts || []`).then((t) => t.length), 0);
    });
  }
});
