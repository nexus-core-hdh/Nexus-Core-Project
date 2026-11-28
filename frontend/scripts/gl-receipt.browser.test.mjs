// GL Receipt screen + GL Receipts list (Finance ERP › General Ledger) in a REAL browser (headless
// Chrome/Edge, real mouse/keyboard input; see browser-harness.mjs), against the in-memory API of
// fixtures/gl-receipt.harness.tsx — no backend, no database. Checks: header/General Info/resource
// panel/lines/totals show what the API returns; the tab title is the legacy shape; selecting a line
// shows its account's name and balance; Account Code offers only active GL accounts and a pick saves
// that account's RecId (or the Chart of Accounts search icon's pick); free text that is no account
// is refused; amounts save and totals follow; header Save sends the edited fields; a new receipt
// saves its draft lines after the header; an approved receipt is read-only; the Receipt No search
// icon and the list's double-click / selection mode open or return the right receipt.
//   Run: npm run test:gl-receipt-browser      (GL_RECEIPT_SHOT=<file.png> also saves a screenshot)
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { assertGridScrollsUnderPinnedHeader } from "./grid-scroll-probe.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const GL = [
  { id: 11, accountCode: "03-02-05-01-00001", accountName: "Sales Tax Receiveable", inUse: true },
  { id: 12, accountCode: "05-01-04-01-00002", accountName: "Fabric Dyeing & Finishing Charges", inUse: true },
  { id: 13, accountCode: "02-02-02-07-00003", accountName: "Creditors - Commercial Dyeing-Amaan Knitwears", inUse: true },
  { id: 14, accountCode: "09-99", accountName: "Closed account", inUse: false },
];
const line = (id, accountId, debit, credit, extra = {}) => ({ id, itemOrderNo: id, accountId, costCenterId: null, explanation: null, manufacturingOrderNo: null, termDate: "2026-06-16", documentNo: null, debit, credit, ...extra });
const DB = {
  nextLineId: 100,
  gl: GL,
  cc: [{ id: 31, code: "CC-01", name: "Dyeing Unit" }, { id: 32, code: "CC-02", name: "Knitting Hall" }],
  wo: [{ id: 41, code: "W/O-4222-B", name: "W/O-4222-B" }, { id: 42, code: "W/O-4215-C", name: "W/O-4215-C" }],
  projects: [],
  receipts: [
    {
      id: 1, receiptType: 1, receiptNo: "00000001", receiptDate: "2026-06-16", documentNo: "INV#3607", controlCode: 0,
      specialCode: "Purchase", accessCode: "FABRIC", projectId: null, projectCode: null, projectName: null,
      explanation: "L.S FLEECE CROSS 85% CTN 15% POLY 340 GSM Fabric DYE", regBookNo: null, workplaceName: "Main Factory",
      readOnlyReason: null,
      resource: { resource: "Invoice", resourceType: "11-Outside Process Receive Receipt", resourceNo: "00000011" },
      lines: [
        line(1, 11, 165.1415, 0, { manufacturingOrderNo: "W/O-4222-B" }),
        line(2, 11, 165.1415, 0, { manufacturingOrderNo: "W/O-4215-C" }),
        line(3, 12, 321066.2585, 0, { costCenterId: 31, explanation: "L.S TERRY CROSS 85% CTN 15% POLY 340 GSM Fabric DYE 20/1 DIN 8008", manufacturingOrderNo: "W/O-4222-B" }),
        line(4, 12, 321066.2585, 0, { explanation: "L.S FLEECE CROSS 85% CTN 15% POLY 340 GSM Fabric DYE 20/1 CARDED", manufacturingOrderNo: "W/O-4215-C" }),
        line(5, 13, 0, 642462.8),
      ],
    },
    {
      id: 2, receiptType: 1, receiptNo: "00000002", receiptDate: "2026-06-17", documentNo: "JV-2", controlCode: null,
      specialCode: null, accessCode: null, projectId: null, projectCode: null, projectName: null, explanation: "Approved voucher",
      regBookNo: 7, workplaceName: "Main Factory", readOnlyReason: "approved", resource: null,
      lines: [line(6, 11, 10, 0), line(7, 13, 0, 10)],
    },
  ],
};

const fmt = (v) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const STUBS = {
  "@/lib/nexuscore-api": `exports.legacyErpApi = new Proxy({}, { get: (t, k) => window.__api[k] });`,
  "@/lib/api": `exports.settingsApi = {
      getCurrentSettings: async () => ({ tablePreferences: { ...(window.__prefs || {}) } }),
      updateCurrentSettings: async (d) => { (window.__savedPrefs = window.__savedPrefs || []).push(JSON.parse(JSON.stringify(d))); window.__prefs = { ...(window.__prefs || {}), ...(d.tablePreferences || {}) }; return {}; },
    };`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1" });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => (v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 })), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = (key, cb, path) => {
      (window.__lookups = window.__lookups || {})[key] = cb;
      return { openFullScreen: () => (window.__calls = window.__calls || []).push(["openFullScreen", key, path]) };
    };`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d) => { window.__dirty = d; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = (t) => { window.__title = t; }; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp/general-ledger/gl-receipts";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push("open:" + href);
    exports.replaceWorkspaceUrl = (_r, href) => (window.__nav = window.__nav || []).push("url:" + href);`,
  "@/lib/workspace/registry": `exports.resolveTabKey = (p) => p;`,
  "@/lib/store/workspace-store": `const s = { closeTab: (k) => (window.__nav = window.__nav || []).push("close:" + k), activateTab: (k) => (window.__nav = window.__nav || []).push("activate:" + k), tabs: [] };
    exports.useWorkspaceStore = Object.assign((sel) => sel(s), { getState: () => s });`,
  "@/lib/store/workspace-lookup-store": `const s = { resolve: (id, sel) => (window.__resolved = window.__resolved || []).push([id, sel]), wait: () => {}, stopWaiting: () => {} };
    exports.useWorkspaceLookupStore = (sel) => sel(s);
    exports.useLookupRequestWaiting = (id) => !!id; // the requesting GL Receipt is open and waiting`,
  "@/components/layout/workspace/workspace-tab-context": `exports.useWorkspaceTabContext = () => ({ tabKey: "/finance-erp/general-ledger/gl-receipts-list" });`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("GL Receipt screen and list in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const rows = `[...document.querySelectorAll('[data-testid=gl-lines] tbody tr')]`;
  const cellOf = (i, col) => `${rows}[${i}]?.querySelector('[data-col="${col}"]')`;
  const text = (expr) => page.evaluate(`(${expr})?.textContent.trim()`);
  const val = (expr) => page.evaluate(`(${expr})?.value`);
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const toasts = () => page.evaluate(`window.__toasts || []`);
  const blur = () => page.evaluate(`document.activeElement && document.activeElement.blur()`);
  const options = () => page.evaluate(`[...document.querySelectorAll('[role=listbox] [role=option]')].map((o) => o.textContent.trim())`);
  // Remounts a screen and waits for exactly that mount, so no check can pass on the old DOM.
  const open = async (o) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__resolved = []; window.__title = undefined; window.__open(${JSON.stringify(o)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && !!document.querySelector('#screen').firstElementChild`, { label: "screen remounted" });
  };
  const openForm = async (params, ready) => {
    await open({ screen: "form", params });
    await page.waitFor(ready, { timeout: 10000, label: "form loaded" });
  };
  const openReceipt1 = () => openForm({ id: "1", mode: "edit" }, `${rows}.length === 6 && /Creditors/.test(document.querySelector('[data-testid=gl-lines]').textContent)`);
  const typeInto = async (expr, s) => { await page.click(expr); await page.type(s); };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "gl-receipt.harness.tsx"), { stubs: STUBS });
    // Opt-in screenshot (GL_RECEIPT_SHOT) uses the app's compiled CSS from the last `next build`, if any.
    const cssDir = path.join(FRONTEND, ".next", "static", "chunks");
    const css = process.env.GL_RECEIPT_SHOT && existsSync(cssDir)
      ? readdirSync(cssDir).filter((f) => f.endsWith(".css")).map((f) => readFileSync(path.join(cssDir, f), "utf8")).join("\n")
      : "";
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("shows the receipt's header, General Info, resource panel, lines and totals; tab title in the legacy shape", async () => {
    await openReceipt1();
    if (process.env.GL_RECEIPT_SHOT) await page.screenshot(process.env.GL_RECEIPT_SHOT);
    assert.equal(await page.evaluate(`window.__title`), "GL Receipt [1-General Ledger Receipt] - 00000001");
    assert.equal(await val(`document.querySelector('#gl-receipt-date')`), "2026-06-16");
    assert.equal(await val(`document.querySelector('#gl-receipt-no')`), "00000001");
    assert.equal(await page.evaluate(`document.querySelector('#gl-receipt-no').disabled`), true, "an existing receipt's number is not editable");
    assert.deepEqual(
      await page.evaluate(`['#gl-document', '#gl-c', '#gl-special', '#gl-access', '#gl-explanation'].map((s) => document.querySelector(s).value)`),
      ["INV#3607", "0", "Purchase", "FABRIC", "L.S FLEECE CROSS 85% CTN 15% POLY 340 GSM Fabric DYE"],
    );
    assert.deepEqual(
      await page.evaluate(`Object.fromEntries([...document.querySelectorAll('[data-info]')].map((e) => [e.dataset.info, e.textContent.trim()]))`),
      { RegBookNo: "", Workplace: "Main Factory", Resource: "Invoice", "Resource Type": "11-Outside Process Receive Receipt", "Resource No": "00000011" },
    );
    assert.equal(await val(`${cellOf(0, "accountCode")}.querySelector('input')`), "03-02-05-01-00001");
    assert.equal(await text(cellOf(0, "accountName")), "Sales Tax Receiveable");
    assert.equal(await val(`${cellOf(2, "costCenterCode")}.querySelector('input')`), "CC-01");
    assert.equal(await text(cellOf(2, "costCenterName")), "Dyeing Unit");
    assert.equal(await val(`${cellOf(2, "manufacturingOrderNo")}.querySelector('input')`), "W/O-4222-B");
    assert.equal(await val(`${cellOf(4, "accountCode")}.querySelector('input')`), "02-02-02-07-00003");
    assert.equal(await text(cellOf(4, "accountName")), "Creditors - Commercial Dyeing-Amaan Knitwears");
    assert.equal(await val(`${cellOf(4, "credit")}.querySelector('input')`), "642462.8");
    assert.equal(await val(`${cellOf(5, "accountCode")}.querySelector('input')`), "", "a blank row for the next line");
    assert.equal(await text(`document.querySelector('[data-testid=gl-totals]')`), `${fmt(642462.8)}${fmt(642462.8)}`);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=gl-difference]')`), false, "balanced");
  });

  it("selecting a line shows its account's name and running balance (DB/CR)", async () => {
    await openReceipt1();
    await page.click(cellOf(0, "explanation"));
    await page.waitFor(`/\\d/.test(document.querySelector('[data-testid=gl-account-balance]').textContent)`, { label: "balance" });
    assert.equal(await text(`document.querySelector('[data-testid=gl-account-name]')`), "Sales Tax Receiveable");
    // 165.1415 × 2 on this receipt + 10 on receipt 00000002: the balance spans every receipt.
    assert.equal(await text(`document.querySelector('[data-testid=gl-account-balance]')`), `${fmt(340.283)}DB`);
    assert.deepEqual((await calls("accountBalance")).at(-1), ["accountBalance", 11]);
    await page.click(cellOf(4, "explanation"));
    await page.waitFor(`/CR/.test(document.querySelector('[data-testid=gl-account-balance]').textContent)`, { label: "credit balance" });
    assert.equal(await text(`document.querySelector('[data-testid=gl-account-name]')`), "Creditors - Commercial Dyeing-Amaan Knitwears");
  });

  it("Account Code offers only active accounts; a pick saves the account RecId; amounts save and totals follow", async () => {
    await openReceipt1();
    await typeInto(`${cellOf(5, "accountCode")}.querySelector('input')`, "0");
    await page.waitFor(`document.querySelectorAll('[role=listbox] [role=option]').length > 0`, { label: "suggestions" });
    const shown = await options();
    assert.ok(shown.some((o) => o.startsWith("05-01-04-01-00002 - Fabric Dyeing")), "Code - Name suggestion");
    assert.ok(!shown.some((o) => o.includes("Closed account")), "inactive account not offered");
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Fabric Dyeing'))`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { label: "line created" });
    const [created] = await calls("createItem");
    assert.equal(created[1], 1);
    assert.equal(created[2].accountId, 12, "the GL_Account RecId is saved");
    await page.waitFor(`/Fabric Dyeing/.test((${cellOf(5, "accountName")})?.textContent || '')`, { label: "account name filled" });
    assert.equal(await page.evaluate(`${rows}.length`), 7, "a new blank row follows");

    await typeInto(`${cellOf(5, "debit")}.querySelector('input')`, "100");
    await blur();
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateItem')`, { label: "line updated" });
    const [, , , dto] = (await calls("updateItem")).at(-1);
    assert.deepEqual({ accountId: dto.accountId, debit: dto.debit, credit: dto.credit }, { accountId: 12, debit: 100, credit: 0 });
    assert.equal(await text(`document.querySelector('[data-testid=gl-totals]')`), `${fmt(642562.8)}${fmt(642462.8)}`);
    assert.match(await text(`document.querySelector('[data-testid=gl-difference]')`), new RegExp(`differ by ${fmt(100).replace(".", "\\.")}`));
  });

  it("free text that is not an account code is refused and nothing is saved; the server's refusal is shown", async () => {
    await openReceipt1();
    await typeInto(`${cellOf(5, "accountCode")}.querySelector('input')`, "ZZZ");
    await page.press("Tab");
    await page.waitFor(`(window.__toasts || []).length > 0`, { label: "toast" });
    assert.deepEqual(await toasts(), [["error", "Choose an account from the list"]]);
    assert.equal((await calls("createItem")).length, 0);
    assert.equal(await val(`${cellOf(5, "accountCode")}.querySelector('input')`), "");

    // Same for Cost Center Code on a saved line: refused, reverted, nothing written.
    await typeInto(`${cellOf(2, "costCenterCode")}.querySelector('input')`, "NOPE");
    await page.press("Tab");
    await page.waitFor(`(window.__toasts || []).some((t) => /cost center/.test(t[1]))`, { label: "cost center refused" });
    assert.equal(await val(`${cellOf(2, "costCenterCode")}.querySelector('input')`), "CC-01");
    assert.equal((await calls("updateItem")).length, 0);

    // Debit on a credit line: the server refuses, the line goes back to its saved amounts.
    await typeInto(`${cellOf(4, "debit")}.querySelector('input')`, "5");
    await blur();
    await page.waitFor(`(window.__toasts || []).some((t) => /not both/.test(t[1]))`, { label: "refusal shown" });
    await page.waitFor(`(${cellOf(4, "debit")}).querySelector('input').value === ''`, { label: "reverted" });
  });

  it("the Account Code search icon opens the Chart of Accounts in selection mode and its pick lands on that line", async () => {
    await openReceipt1();
    await page.evaluate(`${cellOf(5, "accountCode")}.querySelector('button[aria-label="Find in Chart of Accounts"]').click()`);
    assert.deepEqual((await calls("openFullScreen")).at(-1), ["openFullScreen", "gl-account", "/finance-erp/general-ledger/chart-of-accounts"]);
    await page.evaluate(`window.__lookups['gl-account']({ id: 13, code: '02-02-02-07-00003', name: 'Creditors - Commercial Dyeing-Amaan Knitwears' })`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { label: "line created from lookup" });
    assert.equal((await calls("createItem"))[0][2].accountId, 13);
  });

  it("Cost Center: search icon opens Cost Centers in selection mode, its pick (RecId) lands on that line only; type-ahead by name; clearing saves null", async () => {
    await openReceipt1();
    const ccOf = (i) => page.evaluate(`[${cellOf(i, "costCenterCode")}.querySelector('input').value, ${cellOf(i, "costCenterName")}.textContent.trim()]`);
    // Search icon on line 1 → Cost Centers screen in selection mode.
    await page.evaluate(`${cellOf(0, "costCenterCode")}.querySelector('button[aria-label="Find in Cost Centers"]').click()`);
    assert.deepEqual((await calls("openFullScreen")).at(-1), ["openFullScreen", "cost-center", "/finance-erp/general-ledger/cost-centers"]);
    await page.evaluate(`window.__lookups['cost-center']({ id: 32, code: 'CC-02', name: 'Knitting Hall' })`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateItem')`, { label: "line 1 saved" });
    const [, rid, itemId, dto] = (await calls("updateItem")).at(-1);
    assert.deepEqual([rid, itemId, dto.costCenterId], [1, 1, 32], "the FI_CostCenter RecId is saved on that line");
    await page.waitFor(`/Knitting Hall/.test(${cellOf(0, "costCenterName")}.textContent)`, { label: "code + name shown" });
    assert.deepEqual(await ccOf(0), ["CC-02", "Knitting Hall"]);
    assert.deepEqual(await ccOf(1), ["", ""], "other lines unchanged");
    assert.deepEqual(await ccOf(2), ["CC-01", "Dyeing Unit"], "other lines unchanged");
    assert.equal((await calls("updateItem")).length, 1, "only that line was written");

    // Type-ahead searches by name too; options read "Code - Name".
    await typeInto(`${cellOf(1, "costCenterCode")}.querySelector('input')`, "knit");
    await page.waitFor(`[...document.querySelectorAll('[role=listbox] [role=option]')].some((o) => /Knitting/.test(o.textContent))`, { label: "name match" });
    assert.ok((await options()).includes("CC-02 - Knitting Hall"));
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Knitting'))`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'updateItem').length === 2`, { label: "line 2 saved" });
    assert.deepEqual([(await calls("updateItem"))[1][2], (await calls("updateItem"))[1][3].costCenterId], [2, 32]);

    // Clearing the code (optional field) saves null and empties the name.
    await page.click(`${cellOf(2, "costCenterCode")}.querySelector('input')`);
    await page.evaluate(`${cellOf(2, "costCenterCode")}.querySelector('input').select()`);
    await page.press("Backspace");
    await page.press("Tab");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'updateItem').length === 3`, { label: "line 3 cleared" });
    assert.deepEqual([(await calls("updateItem"))[2][2], (await calls("updateItem"))[2][3].costCenterId], [3, null]);
    await page.waitFor(`${cellOf(2, "costCenterName")}.textContent.trim() === ''`, { label: "name cleared" });
    // From the empty cell, arrowing to a suggestion and pressing Enter still picks it.
    await page.click(`${cellOf(2, "costCenterCode")}.querySelector('input')`);
    await page.waitFor(`document.querySelectorAll('[role=listbox] [role=option]').length > 0`, { label: "list open" });
    await page.press("ArrowDown");
    await page.press("Enter");
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'updateItem').length === 4`, { label: "arrow pick saved" });
    assert.equal(typeof (await calls("updateItem"))[3][3].costCenterId, "number");
    assert.equal(await text(`document.querySelector('[data-testid=gl-totals]')`), `${fmt(642462.8)}${fmt(642462.8)}`, "totals unchanged");
  });

  it("header Save sends the edited fields; a non-numeric C is refused before saving", async () => {
    await openReceipt1();
    await page.click(`document.querySelector('#gl-explanation')`);
    await page.evaluate(`(() => { const e = document.querySelector('#gl-explanation'); e.setSelectionRange(e.value.length, e.value.length); })()`);
    await page.type(" (revised)");
    assert.equal(await page.evaluate(`window.__dirty`), true);
    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update')`, { label: "update sent" });
    const [, id, dto] = (await calls("update"))[0];
    assert.equal(id, 1);
    assert.equal(dto.explanation, "L.S FLEECE CROSS 85% CTN 15% POLY 340 GSM Fabric DYE (revised)");
    assert.deepEqual({ d: dto.receiptDate, doc: dto.documentNo, c: dto.controlCode, s: dto.specialCode, a: dto.accessCode }, { d: "2026-06-16", doc: "INV#3607", c: 0, s: "Purchase", a: "FABRIC" });
    await page.waitFor(`window.__dirty === false`, { label: "clean after save" });

    await page.click(`document.querySelector('#gl-c')`);
    await page.evaluate(`document.querySelector('#gl-c').select()`);
    await page.type("x");
    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__toasts || []).some((t) => /whole number/.test(t[1]))`, { label: "C refused" });
    assert.equal((await calls("update")).length, 1, "no second save");
  });

  // ---- Copy Line (beside Delete Line in the toolbar; acts on the selected line) ----
  const cellVal = (i, col) => page.evaluate(`(() => { const td = ${cellOf(i, col)}; return td ? (td.querySelector('input')?.value ?? td.textContent).trim() : null; })()`);
  const copyLineBtn = `document.querySelector('[data-testid=gl-lines]').parentElement.querySelector('button[data-row-action="copy-line"]')`;

  it("Copy Line: copies the selected line right below it with its values; nothing is saved until Save", async () => {
    await openReceipt1();
    assert.equal(await page.evaluate(`${copyLineBtn}.disabled`), true, "nothing selected yet");
    await page.click(cellOf(2, "explanation"));
    await blur();
    await page.waitFor(`!${copyLineBtn}.disabled`, { label: "copy enabled" });
    await page.click(copyLineBtn);
    await page.waitFor(`${rows}.length === 7`, { label: "copy inserted" });
    for (const col of ["accountCode", "accountName", "costCenterCode", "explanation", "manufacturingOrderNo", "termDate", "debit", "credit"]) {
      assert.equal(await cellVal(3, col), await cellVal(2, col), `${col} copied`);
    }
    assert.match(await cellVal(3, "explanation"), /TERRY CROSS/);
    assert.match(await cellVal(3, "accountCode"), /05-01-04-01-00002/);
    assert.match(await cellVal(4, "explanation"), /FLEECE CROSS/, "the next line keeps its place");
    assert.equal((await calls("createItem")).length + (await calls("updateItem")).length, 0, "copying saves nothing");

    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { timeout: 8000, label: "copy saved by Save" });
    const items = await calls("createItem");
    assert.equal(items.length, 1, "only the copy is created");
    const [, rid, dto] = items[0];
    assert.equal(rid, 1);
    assert.deepEqual({ a: dto.accountId, c: dto.costCenterId, d: dto.debit, cr: dto.credit }, { a: 12, c: 31, d: 321066.2585, cr: 0 });
    assert.match(dto.explanation, /TERRY CROSS/);
    assert.equal(dto.id, undefined, "no database id is sent");
  });

  it("a new receipt shows the next number, keeps lines as drafts and saves them right after the header", async () => {
    await openForm({ mode: "create" }, `document.querySelector('#gl-receipt-no')?.value === '00000003'`);
    assert.equal(await page.evaluate(`window.__title`), undefined, "tab keeps its automatic 'New GL Receipt' title");
    await typeInto(`${cellOf(0, "accountCode")}.querySelector('input')`, "03-02");
    await page.waitFor(`document.querySelectorAll('[role=listbox] [role=option]').length > 0`, { label: "suggestions" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Sales Tax'))`);
    await typeInto(`${cellOf(0, "debit")}.querySelector('input')`, "50");
    await blur();
    assert.equal((await calls("createItem")).length, 0, "no line is written before the receipt exists");
    await page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { label: "draft committed" });
    const [create] = await calls("create");
    assert.deepEqual({ no: create[1].receiptNo, date: create[1].receiptDate }, { no: "00000003", date: create[1].receiptDate });
    const [createItem] = await calls("createItem");
    assert.equal(createItem[1], 50, "line saved on the new receipt");
    assert.deepEqual({ a: createItem[2].accountId, d: createItem[2].debit }, { a: 11, d: 50 });
    await page.waitFor(`window.__title === 'GL Receipt [1-General Ledger Receipt] - 00000003'`, { label: "title after create" });
  });

  it("an approved receipt is read-only: no Save/Delete, disabled fields, no cell editors", async () => {
    await openForm({ id: "2", mode: "edit" }, `/Closed|Creditors/.test(document.querySelector('[data-testid=gl-lines]')?.textContent || '') && !!document.querySelector('#gl-receipt-date')`);
    const buttons = await page.evaluate(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim())`);
    assert.ok(!buttons.includes("Save") && !buttons.includes("Delete") && !buttons.includes("Delete Line"));
    assert.equal(await page.evaluate(`document.querySelector('#gl-explanation').matches(':disabled')`), true);
    assert.equal(await page.evaluate(`document.querySelector('#gl-receipt-date').matches(':disabled')`), true);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=gl-lines] input').length`), 0);
    assert.match(await page.evaluate(`document.body.textContent`), /Approved/);
    assert.equal(await text(`document.querySelector('[data-info="RegBookNo"]')`), "7");
  });

  it("Receipt No search icon opens the GL Receipts list in selection mode; the pick opens that receipt", async () => {
    await openReceipt1();
    await page.click(`document.querySelector('button[aria-label="Find a GL receipt"]')`);
    assert.deepEqual((await calls("openFullScreen")).at(-1), ["openFullScreen", "gl-receipt", "/finance-erp/general-ledger/gl-receipts-list"]);
    await page.evaluate(`window.__lookups['gl-receipt']({ id: 2, code: '00000002', name: '00000002' })`);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["open:/finance-erp/general-ledger/gl-receipts?id=2&mode=edit"]);
  });

  it("list: shows receipts with totals and status; double-click opens (edit, or view when read-only); selection mode returns the pick", async () => {
    await open({ screen: "list", params: {} });
    await page.waitFor(`/00000002/.test(document.querySelector('#screen tbody')?.textContent || '')`, { timeout: 10000, label: "list" });
    const listRows = await page.evaluate(`[...document.querySelectorAll('#screen tbody tr')].map((tr) => [...tr.children].slice(1).map((td) => td.textContent.trim()))`);
    assert.deepEqual(listRows[0], ["00000001", "6/16/2026", "1-General Ledger Receipt", "INV#3607", "L.S FLEECE CROSS 85% CTN 15% POLY 340 GSM Fabric DYE", fmt(642462.8), fmt(642462.8), "Draft"]); // "Open" was renamed "Draft" (not yet posted)
    assert.equal(listRows[1][7], "Approved");
    assert.equal(await page.evaluate(`window.__title`), "GL Receipts List");
    await page.evaluate(`[...document.querySelectorAll('#screen tbody tr')][0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await page.evaluate(`[...document.querySelectorAll('#screen tbody tr')][1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__nav`), [
      "open:/finance-erp/general-ledger/gl-receipts?id=1&mode=edit",
      "open:/finance-erp/general-ledger/gl-receipts?id=2&mode=view",
    ]);

    await open({ screen: "list", params: { mode: "lookup", requestId: "req-1", returnTab: encodeURIComponent("/finance-erp/general-ledger/gl-receipts?id=1") } });
    await page.waitFor(`/00000002/.test(document.querySelector('#screen tbody')?.textContent || '')`, { timeout: 10000, label: "lookup list" });
    await page.evaluate(`[...document.querySelectorAll('#screen tbody tr')][1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__resolved`), [["req-1", { id: 2, code: "00000002", name: "00000002" }]]);
    assert.equal((await page.evaluate(`window.__nav`))[0], "close:/finance-erp/general-ledger/gl-receipts-list");
  });

  // The reference case: a POSTED invoice JV (locked; as gl-receipt.service.ts shape() returns it) opened
  // from the list. Single-click only selects; Open / double-click open the row's own id (never the
  // previously selected row); the href the list produced loads that receipt read-only with its data.
  it("list → posted receipt: single-click selects only; Open and double-click open that row's id; the opened receipt shows its data, Posted and Read only", async () => {
    const POSTED = {
      id: 5, receiptType: 1, receiptNo: "00000005", receiptDate: "2026-07-10", documentNo: "INV2-00000002", controlCode: null,
      specialCode: null, accessCode: null, projectId: null, projectCode: null, projectName: null,
      explanation: "JV of Invoice [2-Purchase Receipt] INV2-00000002", regBookNo: null, workplaceName: "Main Workplace",
      readOnlyReason: "posted", postingStatus: "posted", isLocked: true,
      resource: { resource: "Invoice", resourceType: "2-Purchase Receipt", resourceNo: "INV2-00000002" },
      lines: [line(51, 12, 2238988, 0, { documentNo: "INV2-00000002" }), line(52, 13, 0, 2238988, { documentNo: "INV2-00000002" })],
    };
    const db = { ...DB, receipts: [...DB.receipts, POSTED] };
    const listRow = (no) => `[...document.querySelectorAll('#screen tbody tr')].find((tr) => tr.children[1]?.textContent.trim() === '${no}')`;
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__nav = []; window.__open({ screen: "list", params: {} })`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && /00000005/.test(document.querySelector('#screen tbody')?.textContent || '')`, { timeout: 10000, label: "list with the posted receipt" });
    assert.equal(await page.evaluate(`${listRow("00000005")}.children[8].textContent.trim()`), "Posted");
    const openBtn = `[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === 'Open')`;
    assert.equal(await page.evaluate(`${openBtn}.disabled`), true, "Open needs a selection");

    // Single-click: selects that row only, opens nothing.
    await page.click(listRow("00000005"));
    await page.waitFor(`${listRow("00000005")}.getAttribute('aria-selected') === 'true'`, { label: "row selected" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#screen tbody tr')].filter((tr) => tr.getAttribute('aria-selected') === 'true').length`), 1);
    assert.deepEqual(await page.evaluate(`window.__nav`), [], "a single click never opens");
    await page.click(openBtn);
    // Double-click a DIFFERENT row while 00000005 is selected: opens the double-clicked row.
    await page.evaluate(`${listRow("00000001")}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await page.evaluate(`${listRow("00000005")}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    const nav = await page.evaluate(`window.__nav`);
    assert.deepEqual(nav, [
      "open:/finance-erp/general-ledger/gl-receipts?id=5&mode=view",
      "open:/finance-erp/general-ledger/gl-receipts?id=1&mode=edit",
      "open:/finance-erp/general-ledger/gl-receipts?id=5&mode=view",
    ]);

    // Open exactly the href the list produced: the screen loads receipt 5 and shows it read-only.
    const params = Object.fromEntries(new URLSearchParams(nav[2].split("?")[1]));
    const gen2 = await page.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__nav = []; window.__open(${JSON.stringify({ screen: "form", params })})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen2}' && ${rows}.length === 2 && document.querySelector('#gl-receipt-no')?.value === '00000005'`, { timeout: 10000, label: "posted receipt loaded" });
    assert.deepEqual((await calls("get")).map((c) => c[1]), [5], "loaded by the row's id");
    assert.equal(await page.evaluate(`window.__title`), "GL Receipt [1-General Ledger Receipt] - 00000005");
    assert.deepEqual(
      [await val(`document.querySelector('#gl-receipt-date')`), await val(`document.querySelector('#gl-document')`), await val(`document.querySelector('#gl-explanation')`)],
      ["2026-07-10", "INV2-00000002", "JV of Invoice [2-Purchase Receipt] INV2-00000002"]);
    assert.deepEqual(await page.evaluate(`["Workplace", "Resource", "Resource Type", "Resource No"].map((l) => document.querySelector('[data-info="' + l + '"]').textContent.trim())`),
      ["Main Workplace", "Invoice", "2-Purchase Receipt", "INV2-00000002"]);
    const badges = await page.evaluate(`document.body.textContent`);
    assert.match(badges, /Posted/);
    assert.match(badges, /Read only/);
    const buttons = await page.evaluate(`[...document.querySelectorAll('#screen button')].map((b) => b.textContent.trim())`);
    assert.ok(!buttons.includes("Save") && !buttons.includes("Delete") && !buttons.includes("Delete Line"), "no editing actions");
    assert.equal(await page.evaluate(`['#gl-receipt-date', '#gl-document', '#gl-explanation'].every((s) => document.querySelector(s).matches(':disabled'))`), true);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=gl-lines] input').length`), 0, "no cell editors");
    assert.match(await page.evaluate(`document.querySelector('[data-testid=gl-lines]').textContent`), /Fabric Dyeing[\s\S]*Creditors/);
  });

  // An invoice's JV as gl-receipt.service.ts returns it: locked, hasInvoiceLines, item lines carrying
  // their source receipt line's fields (sourceItemId …), the supplier line without any.
  const src = (sourceItemId, f) => ({ sourceItemId, itemCode: null, itemName: null, colorCode: null, colorName: null, variant1Name: null, unitCode: null,
    grossQuantity: null, quantity: null, unitPrice: null, vatIncluded: 0, vatRate: 0, itemTotal: null, discountRate: 0, discountAmount: 0, vatAmount: null, vatBaseAmount: null, netItemTotal: null, ...f });
  const JV = {
    id: 9, receiptType: 1, receiptNo: "00000009", receiptDate: "2026-08-21", documentNo: "INV2-00000007", controlCode: null,
    specialCode: null, accessCode: null, projectId: null, projectCode: null, projectName: null, explanation: "JV of Invoice [2-Purchase Receipt] INV2-00000007",
    regBookNo: null, workplaceName: "Main Factory", readOnlyReason: "locked", isLocked: true, hasInvoiceLines: true,
    resource: { resource: "Invoice", resourceType: "2-Purchase Receipt", resourceNo: "INV2-00000007" },
    lines: [
      line(91, 12, 1200, 0, { documentNo: "IR2-00000031", ...src(501, { itemCode: "FAB-01", itemName: "L.S Fleece", colorCode: "NAVY", colorName: "Navy", variant1Name: "Medium", unitCode: "KG", grossQuantity: 12, quantity: 10, unitPrice: 100, itemTotal: 1200, netItemTotal: 1200 }) }),
      line(92, 12, 250, 0, { documentNo: "IR2-00000031", ...src(502, { itemCode: "TRM-07", itemName: "Rib Trim", unitCode: "PCS", quantity: 2, unitPrice: 125, vatIncluded: 1, vatRate: 0, itemTotal: 250, netItemTotal: 250 }) }),
      line(93, 13, 0, 1450, { documentNo: "INV2-00000007", sourceItemId: null }),
    ],
  };
  const openJv = async () => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify({ ...DB, receipts: [...DB.receipts, JV] })}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__open(${JSON.stringify({ screen: "form", params: { id: "9", mode: "view" } })})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && ${rows}.length === 3 && /Creditors/.test(document.querySelector('[data-testid=gl-lines]').textContent)`, { timeout: 10000, label: "JV loaded" });
  };
  const headers = () => page.evaluate(`[...document.querySelectorAll('[data-testid=gl-lines] thead th')].slice(1).map((th) => th.textContent.trim())`);
  const clickButton = (label) => page.click(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
  const toggleColumn = (label) => page.click(`document.querySelector('[role=dialog] [aria-label="Show ${label} column"]')`);

  it("locked invoice JV: the Work Order column (formerly Manufacturing Order No) shows the source receipt line's Work Order; lines without one stay blank; amounts unchanged", async () => {
    await page.evaluate(`sessionStorage.clear(); window.__prefs = {}; window.__savedPrefs = []`);
    // As gl-receipt.service.ts now returns it: the first item line's source receipt line is linked to
    // Work Order W/O-000213 (IM_ReceiptItem.WorkOrderReceiptItemId); the second has none; the party line none.
    const withWo = { ...JV, lines: JV.lines.map((l, i) => (i === 0 ? { ...l, manufacturingOrderNo: "W/O-000213" } : l)) };
    const gen = await page.evaluate(`window.__db = ${JSON.stringify({ ...DB, receipts: [...DB.receipts, withWo] })}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__open(${JSON.stringify({ screen: "form", params: { id: "9", mode: "view" } })})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && ${rows}.length === 3 && /Creditors/.test(document.querySelector('[data-testid=gl-lines]').textContent)`, { timeout: 10000, label: "JV loaded" });
    if (!(await headers()).includes("Work Order")) {
      await clickButton("Columns");
      await page.waitFor(`!!document.querySelector('[role=dialog] [aria-label="Show Work Order column"]')`, { label: "Work Order listed in Columns" });
      await toggleColumn("Work Order");
      await clickButton("Save for This Session");
      await page.waitFor(`!document.querySelector('[role=dialog]')`, { label: "modal closed" });
    }
    const h = await headers();
    assert.ok(h.includes("Work Order") && !h.some((x) => /Manufacturing Order/i.test(x)), `headers: ${h.join(" | ")}`);
    assert.deepEqual([await text(cellOf(0, "manufacturingOrderNo")), await text(cellOf(1, "manufacturingOrderNo")), await text(cellOf(2, "manufacturingOrderNo"))], ["W/O-000213", "", ""]);
    assert.deepEqual([await text(cellOf(0, "itemCode")), await text(cellOf(1, "itemCode"))], ["FAB-01", "TRM-07"], "other columns unchanged");
    assert.deepEqual([await text(cellOf(0, "debit")), await text(cellOf(1, "debit")), await text(cellOf(2, "credit"))], [fmt(1200), fmt(250), fmt(1450)]);
    assert.deepEqual([await text(`document.querySelector('[data-testid=gl-total-debit]')`), await text(`document.querySelector('[data-testid=gl-total-credit]')`)], [fmt(1450), fmt(1450)]);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=gl-lines] input').length`), 0, "still read-only");
    await page.evaluate(`sessionStorage.clear(); window.__prefs = {}; window.__savedPrefs = []`);
  });

  it("locked invoice JV: Columns offers the invoice item columns; each line shows its own source values; party line blank; debit/credit unchanged; nothing editable", async () => {
    await page.evaluate(`sessionStorage.clear(); window.__prefs = {}; window.__savedPrefs = []`);
    await openJv();
    // Read-only voucher: Columns is still there (a view setting), Delete Line / Save / Delete are not.
    const buttons = await page.evaluate(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim())`);
    assert.ok(buttons.includes("Columns"), "Columns available on the locked JV");
    assert.ok(!buttons.includes("Delete Line") && !buttons.includes("Save") && !buttons.includes("Delete"));
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=gl-lines] input').length`), 0, "no cell editors");
    // First open of the JV layout: the default item columns are shown after Account Name.
    assert.deepEqual((await headers()).slice(0, 7), ["Account Code", "Account Name", "Item Code", "Item Name", "Unit", "Quantity", "Price"]);
    assert.ok((await headers()).includes("Debit") && (await headers()).includes("Credit"));
    assert.deepEqual([await text(cellOf(0, "itemCode")), await text(cellOf(0, "itemName")), await text(cellOf(0, "unit")), await text(cellOf(0, "quantity")), await text(cellOf(0, "unitPrice"))],
      ["FAB-01", "L.S Fleece", "KG", fmt(10), fmt(100)]);
    assert.deepEqual([await text(cellOf(1, "itemCode")), await text(cellOf(1, "unit")), await text(cellOf(1, "quantity"))], ["TRM-07", "PCS", fmt(2)], "second line: its own source line");
    assert.deepEqual([await text(cellOf(2, "itemCode")), await text(cellOf(2, "quantity"))], ["", ""], "supplier line: no item, blank");
    assert.deepEqual([await text(cellOf(0, "debit")), await text(cellOf(1, "debit")), await text(cellOf(2, "credit"))], [fmt(1200), fmt(250), fmt(1450)]);
    assert.deepEqual([await text(`document.querySelector('[data-testid=gl-total-debit]')`), await text(`document.querySelector('[data-testid=gl-total-credit]')`)], [fmt(1450), fmt(1450)]);

    // Manage Columns lists every invoice item column; show Color, Variant1, Gross Quantity, VAT (I/E), Item Net Total; hide Price.
    await clickButton("Columns");
    await page.waitFor(`!!document.querySelector('[role=dialog]')`, { label: "Manage Columns open" });
    const listed = await page.evaluate(`[...document.querySelectorAll('[role=dialog] [aria-label^="Show "]')].map((c) => c.getAttribute('aria-label').replace(/^Show | column$/g, ''))`);
    for (const label of ["Item Code", "Item Name", "Color", "Variant1", "Unit", "Gross Quantity", "Quantity", "Price", "VAT (I/E)", "VAT %", "Item Amount", "Discount %", "Discount Amount", "VAT Amount", "VAT Base", "Item Net Total"]) {
      assert.ok(listed.includes(label), `Manage Columns lists ${label}`);
    }
    for (const label of ["Color", "Variant1", "Gross Quantity", "VAT (I/E)", "Item Net Total", "Price"]) await toggleColumn(label);
    await clickButton("Save Permanently");
    await page.waitFor(`!document.querySelector('[role=dialog]')`, { label: "modal closed" });
    const h = await headers();
    assert.ok(["Color", "Variant1", "Gross Quantity", "VAT (I/E)", "Item Net Total"].every((l) => h.includes(l)) && !h.includes("Price"), `headers now ${h.join(" | ")}`);
    assert.deepEqual([await text(cellOf(0, "color")), await text(cellOf(0, "variant1")), await text(cellOf(0, "grossQuantity")), await text(cellOf(0, "vatIE")), await text(cellOf(0, "itemNetTotal"))],
      ["NAVY", "Medium", fmt(12), "Exclusive", fmt(1200)]);
    assert.deepEqual([await text(cellOf(1, "color")), await text(cellOf(1, "grossQuantity")), await text(cellOf(1, "vatIE"))], ["", "", "Inclusive"], "missing values blank, like the grid's other empty cells");
    // Saved under the JV's own layout keys; the manual GL receipt layout is not written.
    const saved = await page.evaluate(`window.__savedPrefs`);
    assert.equal(saved.length, 1);
    const keys = Object.keys(saved[0].tablePreferences);
    assert.deepEqual(keys.sort(), ["glJournalLineGridColumnOrder", "glJournalLineGridColumnWidths", "glJournalLineGridHiddenColumns"]);
    assert.ok(saved[0].tablePreferences.glJournalLineGridHiddenColumns.includes("unitPrice"));
    assert.ok(!saved[0].tablePreferences.glJournalLineGridHiddenColumns.includes("color"));

    // Persists: reopening the JV (session + permanent preference) keeps the chosen columns.
    await page.evaluate(`sessionStorage.clear()`);
    await openJv();
    const again = await headers();
    assert.ok(again.includes("Color") && again.includes("Item Net Total") && !again.includes("Price"), `after reopen: ${again.join(" | ")}`);
    assert.equal((await calls("updateItem")).length + (await calls("removeItem")).length, 0, "nothing written to the locked voucher");

    // A manual GL receipt keeps its own column set: no invoice columns offered.
    await openReceipt1();
    const manual = await headers();
    assert.deepEqual(manual, ["Account Code", "Account Name", "Cost Center Code", "Cost Center Name", "Explanation", "Work Order", "Term Date", "Document No", "Debit", "Credit"]);
    await clickButton("Columns");
    await page.waitFor(`!!document.querySelector('[role=dialog]')`, { label: "manual Manage Columns open" });
    assert.equal(await page.evaluate(`!!document.querySelector('[role=dialog] [aria-label="Show Item Code column"]')`), false);
    await page.press("Escape");
    await page.evaluate(`sessionStorage.clear(); window.__prefs = {}; window.__savedPrefs = []`);
  });
});

// Layout with the app's real stylesheet (compiled by the last `next build`; skipped without one).
// Measures actual boxes: the line grid's scroll box stays inside its frame and above the footer
// (so no row, blank row included, is ever covered), and the footer's Balance / Debit / Credit /
// difference pieces never overlap — at several pane sizes, unbalanced and balanced, many lines,
// and with the grid scrolled sideways.
const CSS_DIR = path.join(FRONTEND, ".next", "static", "chunks");
const builtCss = existsSync(CSS_DIR) ? readdirSync(CSS_DIR).filter((f) => f.endsWith(".css")) : [];
describe("GL Receipt layout with the app's compiled CSS", {
  skip: !browser ? "no Chrome/Edge found — set CHROME_PATH" : builtCss.length ? false : "no .next build CSS — run `next build` first",
}, () => {
  let lp;
  const many = Array.from({ length: 30 }, (_, i) => line(200 + i, 11 + (i % 3), i % 2 ? 0 : 10 + i, i % 2 ? 10 + i : 0));
  const dbWith = (lines) => ({ ...DB, receipts: [{ ...DB.receipts[0], lines }, DB.receipts[1]] });
  // Unbalanced: the last credit line is 1,000 short — the difference message shows.
  const UNBALANCED = DB.receipts[0].lines.map((l) => (l.id === 5 ? { ...l, credit: 641462.8 } : l));

  const open = async (db, size, rowCount) => {
    const gen = await lp.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__open(${JSON.stringify({ screen: "form", params: { id: "1", mode: "edit" }, size })})`);
    await lp.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelectorAll('[data-testid=gl-lines] tbody tr').length === ${rowCount}`, { timeout: 10000, label: "receipt loaded" });
    // Select the first line so Account Name + Balance are filled.
    await lp.evaluate(`document.querySelector('[data-testid=gl-lines] tbody tr [data-col="explanation"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
    await lp.evaluate(`document.querySelector('[data-testid=gl-lines] tbody tr [data-col="explanation"]').click()`);
    await lp.waitFor(`/\\d/.test(document.querySelector('[data-testid=gl-account-balance]')?.textContent || '')`, { label: "balance shown" });
  };
  // Every box is measured in the same frame; overlaps are reported by name so a failure says what collided.
  const measure = () => lp.evaluate(`(() => {
    const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
    const q = (s) => document.querySelector(s);
    const lines = q('[data-testid=gl-lines]');
    return {
      lines: r(lines), frame: r(lines.parentElement), footer: r(q('[data-testid=gl-footer]')),
      tab: r(q('[data-testid=gl-footer]').parentElement), body: r(q('[data-testid=gl-body]')), pane: r(q('#screen')),
      bodyScroll: { sh: q('[data-testid=gl-body]').scrollHeight, ch: q('[data-testid=gl-body]').clientHeight },
      lastRow: r([...lines.querySelectorAll('tbody tr')].at(-1)),
      scroll: { sh: lines.scrollHeight, ch: lines.clientHeight, sw: lines.scrollWidth, cw: lines.clientWidth },
      parts: Object.fromEntries(['gl-account-name-label', 'gl-account-name', 'gl-balance-label', 'gl-account-balance', 'gl-debit-label', 'gl-credit-label', 'gl-total-debit', 'gl-total-credit', 'gl-difference']
        .map((id) => [id, r(q('[data-testid="' + id + '"]'))]).filter(([, b]) => b && b.w > 0)),
      paneScrollW: q('#screen').scrollWidth, paneW: q('#screen').clientWidth,
    };
  })()`);
  const overlaps = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const assertClean = (m, where) => {
    assert.ok(m.lines.bottom <= m.frame.bottom + 0.5, `${where}: grid scroll box (bottom ${m.lines.bottom}) spills out of its frame (bottom ${m.frame.bottom})`);
    // The header/grid region ends above the footer; whatever of the grid lies past its edge is
    // clipped by that region (it scrolls), never painted under the footer.
    assert.ok(m.body.bottom <= m.footer.top + 0.5, `${where}: header/grid region (bottom ${m.body.bottom}) runs under the footer (top ${m.footer.top})`);
    if (m.frame.bottom > m.body.bottom + 0.5) assert.ok(m.bodyScroll.sh > m.bodyScroll.ch, `${where}: grid extends past the region but the region cannot scroll to it`);
    assert.ok(m.footer.bottom <= m.tab.bottom + 0.5, `${where}: footer pushed out of the tab box (pinned footer expected)`);
    for (const [name, b] of Object.entries(m.parts)) {
      assert.ok(b.top >= m.footer.top - 0.5 && b.bottom <= m.footer.bottom + 0.5, `${where}: ${name} sits outside the footer`);
      assert.ok(b.top >= Math.min(m.lines.bottom, m.body.bottom) - 0.5, `${where}: ${name} overlaps the grid`);
    }
    const names = Object.keys(m.parts);
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      assert.ok(!overlaps(m.parts[names[i]], m.parts[names[j]]), `${where}: ${names[i]} overlaps ${names[j]}`);
    }
    assert.ok(m.paneScrollW <= m.paneW + 0.5, `${where}: the pane scrolls sideways (${m.paneScrollW} > ${m.paneW}); only the grid should`);
  };
  const assertTotalsLayout = (m, where) => {
    const p = m.parts;
    // Labels above their own amounts, right edges aligned; Debit left of Credit.
    assert.ok(p["gl-debit-label"].bottom <= p["gl-total-debit"].top + 0.5 && p["gl-credit-label"].bottom <= p["gl-total-credit"].top + 0.5, `${where}: labels above amounts`);
    assert.ok(Math.abs(p["gl-debit-label"].right - p["gl-total-debit"].right) < 1 && Math.abs(p["gl-credit-label"].right - p["gl-total-credit"].right) < 1, `${where}: label/amount right edges aligned`);
    assert.ok(p["gl-total-debit"].right <= p["gl-credit-label"].left + 0.5, `${where}: Debit column left of Credit column`);
    if (p["gl-difference"]) assert.ok(p["gl-difference"].top >= Math.max(p["gl-total-debit"].bottom, p["gl-total-credit"].bottom) + 2, `${where}: difference message on its own line below the totals`);
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "gl-receipt.harness.tsx"), { stubs: STUBS });
    const css = builtCss.map((f) => readFileSync(path.join(CSS_DIR, f), "utf8")).join("\n");
    lp = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "")}</style><body style="margin:0"><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (lp) await lp.close(); });

  for (const size of [{ width: 1100, height: 520 }, { width: 1280, height: 760 }, { width: 860, height: 600 }, { width: 600, height: 700 }]) {
    it(`unbalanced receipt (5 lines + blank row) at ${size.width}×${size.height}: nothing overlaps; difference on its own line`, async () => {
      await open(dbWith(UNBALANCED), size, 6);
      const m = await measure();
      assertClean(m, `${size.width}×${size.height}`);
      assertTotalsLayout(m, `${size.width}×${size.height}`);
      assert.ok(m.parts["gl-difference"], "difference message shown");
      assert.match(await lp.evaluate(`document.querySelector('[data-testid=gl-account-balance]').textContent`), /DB$/);
      // The blank row is reachable: with the region and the grid scrolled to the end, the whole
      // grid sits above the footer and the row lies fully inside the visible grid box.
      await lp.evaluate(`(() => { for (const id of ['gl-body', 'gl-lines']) { const e = document.querySelector('[data-testid=' + id + ']'); e.scrollTop = e.scrollHeight; } })()`);
      const end = await measure();
      assertClean(end, `${size.width}×${size.height} scrolled to the end`);
      assert.ok(end.frame.bottom <= end.body.bottom + 0.5 && end.frame.bottom <= end.footer.top + 0.5, "grid fully above the footer once scrolled to");
      assert.ok(end.lastRow.bottom <= end.lines.bottom + 0.5 && end.lastRow.top >= end.lines.top, "blank row fully visible when scrolled to it");
      if (process.env.GL_RECEIPT_SHOT) await lp.screenshot(process.env.GL_RECEIPT_SHOT.replace(/\.png$/, `-${size.width}x${size.height}.png`));
    });
  }

  it("a pane as tall as the screen's minimum shows the footer without any scrolling, even with 30 lines", async () => {
    await open(dbWith([...many, ...UNBALANCED]), { width: 1180, height: 800 }, 36);
    const m = await measure();
    assertClean(m, "1180×800, 35 lines");
    assert.equal(await lp.evaluate(`document.querySelector('#screen').scrollTop`), 0);
    assert.ok(m.footer.bottom <= m.pane.bottom + 0.5, `footer (bottom ${m.footer.bottom}) visible inside the pane (bottom ${m.pane.bottom})`);
    assert.ok(m.parts["gl-difference"].bottom <= m.pane.bottom + 0.5, "difference message visible");
    assert.ok(m.scroll.sh > m.scroll.ch, "rows scroll inside the grid instead");
  });

  it("balanced receipt: totals aligned, no difference message, nothing overlaps", async () => {
    await open(DB, { width: 1100, height: 520 }, 6);
    const m = await measure();
    assertClean(m, "balanced");
    assertTotalsLayout(m, "balanced");
    assert.equal(m.parts["gl-difference"], undefined);
  });

  it("30 lines: the grid scrolls inside its own box; the footer stays below it", async () => {
    await open(dbWith(many), { width: 1100, height: 560 }, 31);
    const m = await measure();
    assertClean(m, "30 lines");
    assert.ok(m.scroll.sh > m.scroll.ch, "the grid itself scrolls vertically");
  });

  it("30 lines in a narrow pane: scrolled to the last row and right edge, the column headers stay pinned, on top and aligned", async () => {
    await open(dbWith(many), { width: 760, height: 560 }, 31);
    await assertGridScrollsUnderPinnedHeader(lp, "[data-testid=gl-lines] table", "GL Receipt 30 lines");
  });

  it("scrolling the grid sideways and narrowing the pane keep the footer intact", async () => {
    await open(dbWith(UNBALANCED), { width: 760, height: 560 }, 6);
    const before = await measure();
    assert.ok(before.scroll.sw > before.scroll.cw, "the grid is wider than the pane, so it scrolls sideways");
    await lp.evaluate(`document.querySelector('[data-testid=gl-lines]').scrollLeft = 10000`);
    const scrolled = await measure();
    assertClean(scrolled, "scrolled sideways");
    assertTotalsLayout(scrolled, "scrolled sideways");
    assert.deepEqual(scrolled.parts["gl-difference"], before.parts["gl-difference"], "footer does not move with the grid's sideways scroll");
    await lp.evaluate(`window.__resize({ width: 480, height: 560 })`);
    await lp.waitFor(`document.querySelector('#screen').clientWidth <= 480`, { label: "pane narrowed" });
    const narrow = await measure();
    assertClean(narrow, "480 wide");
    assertTotalsLayout(narrow, "480 wide");
  });
});
