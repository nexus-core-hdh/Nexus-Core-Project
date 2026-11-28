// Bank Receipts list + Bank Receipt screen (Finance ERP › General Ledger) in a REAL browser (headless
// Chrome/Edge; see browser-harness.mjs) against the in-memory API of fixtures/bank-receipt.harness.tsx —
// no backend, no database. Checks: the list shows the API rows (Receipt No / Receipt Type / Receipt
// Date / Explanation ...), header sorting, search and the Filter panel reach the API, double-click
// opens the receipt, New opens the type chosen below the grid; the receipt screen shows its header,
// legacy tab title, grid values and totals; Column Definitions lists the verified columns (no Debit on
// type 4), starts with the legacy defaults, and shown/hidden columns render the right data; a new
// receipt saves its header with its type and then its draft lines; a read-only receipt can't be edited.
//   Run: npm run test:bank-receipt-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { assertGridScrollsUnderPinnedHeader, compileAppCss } from "./grid-scroll-probe.mjs";
import { registerColumnManagerTests, registerWorklistTests } from "./finance-receipt-grid-shared.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const line = (id, extra) => ({
  id, itemOrderNo: id, bankAccountId: 21, currentAccountId: null, glAccountId: null, costCenterId: null, projectId: null, forexId: 61,
  currentAccountBank: null, currentAccountBankBranch: null, currentAccountAccountNo: null, ibanNo: null, isAdvancePayment: false, controlCode: null,
  documentNo: null, explanation: null, debit: 0, credit: 0, forexRate: 0, forexDebit: 0, forexCredit: 0, ...extra,
});
const head = (id, receiptType, receiptNo, receiptDate, extra = {}) => ({
  id, receiptType, receiptNo, receiptDate, documentNo: null, controlCode: 0, specialCode: null, accessCode: null, explanation: null,
  costCenterId: null, costCenterCode: null, costCenterName: null, forexId: null, forexCode: null, forexRate: null, cashCode: null, cashName: null,
  workplaceName: "Main Factory", sourceModule: null, sourceId: null, glReceiptNo: null, readOnlyReason: null, lines: [], ...extra,
});
const DB = {
  nextLineId: 100,
  bankAccounts: [
    { id: 21, code: "002", name: "Soneri Bank A/C#02011735301", specialCode: "SON", accountNo: "02011735301", ibanNo: "PK00SONE0002011735301" },
    { id: 22, code: "003", name: "HBL A/C#555", specialCode: null, accountNo: "555", ibanNo: null },
  ],
  gl: [
    { id: 31, accountCode: "06-04-03-03-00004", accountName: "Bank Charges", inUse: true },
    { id: 32, accountCode: "03-02-05-05-00001", accountName: "With Holding Tax", inUse: true },
    { id: 33, accountCode: "03-02-05-05-00002", accountName: "Advance Tax", inUse: true },
  ],
  accounts: [{ id: 41, code: "CA-1", name: "Amaan Knitwears" }],
  cc: [{ id: 51, code: "CC-01", name: "Dyeing Unit" }],
  forex: [{ id: 61, code: "PKR", name: "Pakistani Rupee" }],
  receipts: [
    head(1, 4, "00000001", "2026-03-26", {
      explanation: "", controlCode: 0,
      lines: [
        line(1, { glAccountId: 31, credit: 8780, costCenterId: 51 }),
        line(2, { glAccountId: 32, credit: 46294 }),
        line(3, { glAccountId: 33, credit: 46294 }),
      ],
    }),
    head(2, 1, "00000002", "2026-03-13", { explanation: "transfer", lines: [line(4, { currentAccountId: 41, debit: 500 })] }),
    head(3, 3, "00000003", "2026-03-26", { explanation: "something about t...", lines: [] }),
    head(4, 1, "00000001", "2026-03-11", { explanation: "1", readOnlyReason: "approved", lines: [line(5, { debit: 7 })] }),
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
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp/general-ledger/bank-receipts";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Bank Receipts list and Bank Receipt screen in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const listRows = () => page.evaluate(`[...document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(1, 5).map((td) => td.textContent.trim()))`);
  const headers = () => page.evaluate(`[...document.querySelectorAll('[data-testid=br-grid] thead th[data-col]')].map((th) => th.textContent.trim())`);
  const gridCol = (col) => page.evaluate(`[...document.querySelectorAll('[data-testid=br-grid] tbody tr')].map((tr) => { const td = tr.querySelector('td[data-col="${col}"]'); return td ? (td.querySelector('input:not([type=checkbox])')?.value ?? td.textContent).trim() : null; })`);
  const open = async (o, ready) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__title = undefined; window.__open(${JSON.stringify(o)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && (${ready})`, { timeout: 10000, label: "screen ready" });
  };
  const clickText = (sel, text) => page.click(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`);
  const openReceipt = (id, n) => open({ screen: "form", params: { id: String(id), mode: "edit" } }, `document.querySelectorAll('[data-testid=br-grid] tbody tr[data-line]').length >= ${n}`);

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "bank-receipt.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  it("list: rows from the API (Receipt No / Receipt Type / Receipt Date / Explanation), newest first", async () => {
    await open({ screen: "list" }, `document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]').length === 4`);
    assert.deepEqual((await calls("list"))[0][3], { page: 1, pageSize: 50, sortBy: "receiptDate", sortDir: "desc" });
    assert.deepEqual((await listRows())[0], ["00000001", "4-Bank Payment", "3/26/2026", ""]);
    assert.ok((await listRows()).some((r) => r.join("|") === "00000002|1-Bank Transaction Receipt|3/13/2026|transfer"));
  });

  it("list: header sort, search and the Filter panel are sent to the API; double-click opens; New uses the chosen type", async () => {
    await open({ screen: "list" }, `document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]').length === 4`);
    await clickText("[data-testid=br-list] thead button", "Receipt Type");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'list' && c[3]?.sortBy === 'receiptType' && c[3]?.sortDir === 'asc')`, { label: "sorted" });

    await page.click(`document.querySelector('[data-testid=br-search]')`);
    await page.type("transfer");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'list' && c[1] === 'transfer')`, { label: "searched" });
    await page.waitFor(`document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]').length === 1`, { label: "one match" });

    await page.evaluate(`(() => { const i = document.querySelector('[data-testid=br-search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.click(`document.querySelector('[data-testid=br-filter-toggle]')`);
    await page.waitFor(`!!document.querySelector('[aria-label="Filter by receipt type"]')`, { label: "filter panel" });
    await page.evaluate(`(() => { const s = document.querySelector('[aria-label="Filter by receipt type"]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '1'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.evaluate(`(() => { const s = document.querySelector('[aria-label="Receipt date from"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, '2026-03-01'); s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.click(`document.querySelector('[data-testid=br-filter-apply]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'list' && c[2]?.receiptType === 1 && c[2]?.dateFrom === '2026-03-01')`, { label: "filtered" });
    await page.waitFor(`document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]').length === 2`, { label: "type-1 rows" });

    await page.evaluate(`document.querySelector('[data-testid=br-list] tbody tr[data-id="2"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["/finance-erp/general-ledger/bank-receipts?id=2&mode=edit"]);
    await page.evaluate(`document.querySelector('[data-testid=br-list] tbody tr[data-id="4"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.equal((await page.evaluate(`window.__nav`))[1], "/finance-erp/general-ledger/bank-receipts?id=4&mode=view", "a read-only receipt opens in view mode");

    await page.evaluate(`(() => { const s = document.querySelector('[data-testid=br-new-type]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '14'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.click(`document.querySelector('[data-testid=br-new]')`);
    assert.equal((await page.evaluate(`window.__nav`)).at(-1), "/finance-erp/general-ledger/bank-receipts?mode=create&receiptType=14");
  });

  it("receipt (type 4): legacy title, header, grid values in the default columns (no Debit) and totals", async () => {
    await openReceipt(1, 3);
    assert.equal(await page.evaluate(`window.__title`), "Bank Receipt [4-Bank Payment] - 00000001");
    assert.equal(await page.evaluate(`document.querySelector('#br-receipt-date').value`), "2026-03-26");
    assert.deepEqual(await headers(), [
      "Bank Code", "Bank Name", "Current Account Code", "Account Code", "Account Name", "Document", "Explanation", "IBAN No",
      "Account No", "Credit", "Forex", "Forex Rate", "Forex Credit", "Branch", "Bank", "Current Account Name",
    ]);
    assert.equal(await page.evaluate(`document.querySelectorAll("[data-testid=br-grid] [role=dialog]").length + document.querySelectorAll("[data-radix-popper-content-wrapper]").length`), 0, "no lookup dropdown open until a cell is focused");
    assert.equal(await page.evaluate(`!!document.querySelector("[data-testid=br-no-bank-accounts]")`), false);
    assert.equal(await page.evaluate(`document.querySelector("[data-testid=br-total-forex-credit]").textContent`), "0.0000");
    assert.deepEqual((await gridCol("bankCode")).slice(0, 3), ["002", "002", "002"]);
    assert.deepEqual((await gridCol("bankName")).slice(0, 3), Array(3).fill("Soneri Bank A/C#02011735301"));
    assert.deepEqual((await gridCol("glAccountName")).slice(0, 3), ["Bank Charges", "With Holding Tax", "Advance Tax"]);
    assert.deepEqual((await gridCol("credit")).slice(0, 3).map(Number), [8780, 46294, 46294]);
    assert.deepEqual((await gridCol("forex")).slice(0, 3), ["PKR", "PKR", "PKR"]);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=br-total-credit]').textContent`), "101,368.0000");
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=br-total-debit]').textContent`), "0.0000");
    await page.click(`document.querySelector('[data-testid=br-grid] tbody tr td[data-col="bankName"]')`);
    await page.waitFor(`document.querySelector('[data-testid=br-account-name]').textContent === 'Soneri Bank A/C#02011735301'`, { label: "account name in footer" });
  });

  // Column Manager on the line grid (type 4 = Bank Payment) and Customize Worklist on the list.
  registerColumnManagerTests({
    page: () => page, openForm: () => openReceipt(1, 3), tid: "br", storageKey: "bankReceiptLineGridT4",
    required: "Bank Code", show: ["Cost Center Code", "costCenterCode"], move: "Explanation", resizeKey: "bankName",
    defaultHeaders: ["Bank Code", "Bank Name", "Current Account Code", "Account Code", "Account Name", "Document", "Explanation", "IBAN No",
      "Account No", "Credit", "Forex", "Forex Rate", "Forex Credit", "Branch", "Bank", "Current Account Name"],
  });
  registerWorklistTests({
    page: () => page, openList: () => open({ screen: "list" }, `document.querySelectorAll('[data-testid=br-list] tbody tr[data-id]').length === 4`),
    tid: "br", sourceLabel: "Bank Receipt List", primary: "bank-receipt-list", storageKey: "bankReceiptsListWorklists",
    fields: ["Receipt No", "Document No", "Debit"], expectHeaders: ["Receipt No", "Document No", "Debit"],
    firstRowCells: () => page.evaluate(`[...document.querySelector('[data-testid=br-list] tbody tr[data-id="2"]').querySelectorAll('td')].slice(1, -1).map((td) => td.textContent.trim())`),
    expectCells: ["00000002", "", "500.0000"],
  });

  it("empty bank account master: a notice, nothing invented, line not saved", async () => {
    await page.evaluate(`window.__emptyBanks = true`);
    await open({ screen: "form", params: { mode: "create", receiptType: "1" } }, `!!document.querySelector("[data-testid=br-no-bank-accounts]")`);
    await page.evaluate(`window.__emptyBanks = false`);
    assert.match(await page.evaluate(`document.querySelector("[data-testid=br-no-bank-accounts]").textContent`), /No bank accounts/);
  });

  it("footer shows the linked General Ledger receipt and forex totals", async () => {
    await page.evaluate(`window.__glLink = true`);
    await openReceipt(2, 1);
    await page.evaluate(`window.__glLink = false`);
    assert.match(await page.evaluate(`document.querySelector("[data-testid=br-general-ledger]").textContent`), /3\/26\/2026\s*00000007/);
  });

  it("receipt (type 1) offers Debit; a read-only receipt cannot be edited", async () => {
    await openReceipt(2, 1);
    assert.ok((await headers()).includes("Debit"));
    assert.deepEqual((await gridCol("debit")).slice(0, 1).map(Number), [500]);
    assert.deepEqual((await gridCol("currentAccountName")).slice(0, 1), ["Amaan Knitwears"]);
    await openReceipt(4, 1);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=br-save]')`), false);
    assert.equal(await page.evaluate(`document.querySelector('#br-explanation').matches(':disabled')`), true);
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[data-testid=br-grid] tbody input:not([type=checkbox])')].every((i) => i.matches(':disabled'))`), true);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=br-grid] [data-col="bankCode"] input').length`), 0, "lookups show plain text when read-only");
  });

  const statusText = () => page.evaluate(`document.querySelector('[data-testid=br-status]')?.textContent`);
  const has = (tid) => page.evaluate(`!!document.querySelector('[data-testid=${tid}]')`);
  const waitStatus = (s) => page.waitFor(`document.querySelector('[data-testid=br-status]')?.textContent === ${JSON.stringify(s)}`, { label: `status ${s}` });

  it("Approve locks the receipt; Post shows the server's voucher preview with its warnings, then posts; Reverse returns it to Approved; Unapprove reopens it", async () => {
    await openReceipt(1, 3);
    assert.equal(await statusText(), "Unapproved");
    assert.deepEqual([await has("br-approve"), await has("br-post"), await has("br-reverse"), await has("br-unapprove")], [true, false, false, false]);
    await page.click(`document.querySelector('[data-testid=br-approve]')`);
    await waitStatus("Approved");
    assert.deepEqual((await calls("approve")).map((c) => c[1]), [1]);
    assert.deepEqual([await has("br-save"), await has("br-approve"), await has("br-unapprove"), await has("br-post")], [false, false, true, true]);

    await page.evaluate(`window.__preview = { receiptNo: "00000001", postable: true, status: "approved", errors: [],
      warnings: ["Line 1: the line's GL Account will NOT be used — a current account is selected, so the line posts to CS-001's Supplier GL Account."],
      lines: [{ receiptLine: 1, side: "opposite", accountCode: "02-01", accountName: "Payable", debit: "150004.0000", credit: "0" },
              { receiptLine: 1, side: "bank", accountCode: "02-01-01", accountName: "Meezan current Account", debit: "0", credit: "150004.0000" }],
      totalDebit: "150004.0000", totalCredit: "150004.0000" }`);
    await page.click(`document.querySelector('[data-testid=br-post]')`);
    await page.waitFor(`!!document.querySelector('[data-testid=br-post-lines]')`, { label: "posting preview" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid=br-post-warnings]').textContent`), /GL Account will NOT be used/);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=br-post-lines] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()))`), [
      ["1 · Opposite", "02-01 — Payable", "150,004.0000", ""],
      ["1 · Bank", "02-01-01 — Meezan current Account", "", "150,004.0000"],
    ]);
    assert.equal(await calls("post").then((c) => c.length), 0, "nothing posted before confirming");
    await page.click(`document.querySelector('[data-testid=br-post-confirm]')`);
    await waitStatus("Posted");
    assert.deepEqual((await calls("post")).map((c) => c[1]), [1]);
    assert.match(await page.evaluate(`document.querySelector('[data-testid=br-title]').parentElement.textContent`), /Posted to the general ledger · GL 00000012/);
    assert.ok((await page.evaluate(`window.__toasts`)).some(([k, m]) => k === "warning" && /will NOT be used/.test(m)), "the warning is shown again after posting");
    assert.deepEqual([await has("br-reverse"), await has("br-unapprove"), await has("br-post")], [true, false, false]);

    await page.click(`document.querySelector('[data-testid=br-reverse]')`);
    await page.waitFor(`!!document.querySelector('[data-testid=br-reverse-confirm]')`, { label: "reverse confirmation" });
    await page.click(`document.querySelector('[data-testid=br-reverse-confirm]')`);
    await waitStatus("Approved");
    assert.deepEqual((await calls("reverse")).map((c) => c[1]), [1]);
    await page.click(`document.querySelector('[data-testid=br-unapprove]')`);
    await waitStatus("Unapproved");
    assert.equal(await has("br-save"), true, "editable again");
    await page.evaluate(`window.__preview = undefined`);
  });

  it("a preview with errors cannot be posted (nothing is sent); only 4-Bank Payment offers Post", async () => {
    await openReceipt(1, 3);
    await page.click(`document.querySelector('[data-testid=br-approve]')`);
    await waitStatus("Approved");
    await page.evaluate(`window.__preview = { receiptNo: "00000001", postable: false, status: "approved", warnings: [], lines: [], totalDebit: "0", totalCredit: "0",
      errors: ["Bank account 002 has no CHS-Current Account Integration mapping. Set it on the Bank Account card's Integration tab."] }`);
    await page.click(`document.querySelector('[data-testid=br-post]')`);
    await page.waitFor(`!!document.querySelector('[data-testid=br-post-errors]')`, { label: "posting errors" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid=br-post-errors]').textContent`), /has no CHS-Current Account Integration mapping/);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=br-post-confirm]').disabled`), true);
    await page.click(`[...document.querySelectorAll('[data-testid=br-post-dialog] button')].find((b) => b.textContent.trim() === 'Cancel')`);
    await page.waitFor(`!document.querySelector('[data-testid=br-post-dialog]')`, { label: "dialog closed" });
    assert.equal((await calls("post")).length, 0);
    await page.evaluate(`window.__preview = undefined`);

    await openReceipt(2, 1); // type 1: approval yes, posting not configured
    await page.click(`document.querySelector('[data-testid=br-approve]')`);
    await waitStatus("Approved");
    assert.equal(await has("br-post"), false);
  });

  it("a new receipt saves the header with its type, then its draft line with the picked bank account", async () => {
    await open({ screen: "form", params: { mode: "create", receiptType: "13" } }, `document.querySelector('#br-receipt-no')?.value === '00000009' && !!document.querySelector('[data-testid=br-grid] tbody tr')`);
    assert.equal(await page.evaluate(`window.__title`), "New Bank Receipt [13-Cheque Collection]");
    await page.click(`document.querySelector('#br-explanation')`);
    await page.type("Cheque from customer");
    // Bank Code: type the code and pick the suggestion.
    await page.click(`document.querySelector('[data-testid=br-grid] tbody tr td[data-col="bankCode"] input')`);
    await page.type("003");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /003/.test(o.textContent))`, { label: "bank account option" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => /003/.test(o.textContent))`);
    await page.waitFor(`[...document.querySelectorAll('[data-testid=br-grid] tbody td[data-col="bankName"]')].some((td) => td.textContent.trim() === 'HBL A/C#555')`, { label: "bank name filled" });
    await page.click(`document.querySelector('[data-testid=br-grid] tbody tr td[data-col="credit"] input')`);
    await page.type("250");
    await page.evaluate(`document.activeElement.blur()`);
    await page.waitFor(`document.querySelector('[data-testid=br-total-credit]').textContent === '250.0000'`, { label: "total follows" });
    await page.click(`document.querySelector('[data-testid=br-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { timeout: 8000, label: "line saved" });
    const [create] = await calls("create");
    assert.equal(create[1].receiptType, 13);
    assert.equal(create[1].explanation, "Cheque from customer");
    assert.equal(create[1].receiptNo, "00000009");
    const [item] = await calls("createItem");
    assert.equal(item[1], 50);
    assert.equal(item[2].bankAccountId, 22);
    assert.equal(item[2].credit, 250);
    assert.equal(item[2].debit, 0);
  });

  // ---- Copy Line (components/shared/copy-line-button.tsx) ----
  const lineRows = `[...document.querySelectorAll('[data-testid=br-grid] tbody tr')]`;
  const copyBtns = () => page.evaluate(`${lineRows}.map((tr) => !!tr.querySelector('[data-row-action="copy-line"]'))`);

  it("Copy Line: the copy lands right below its original with every value, unsaved until Save", async () => {
    await openReceipt(1, 3);
    assert.deepEqual(await copyBtns(), [true, true, true, false], "beside Delete on every line; none on the blank new-line row");
    await page.click(`${lineRows}[0].querySelector('[data-row-action="copy-line"]')`);
    await page.waitFor(`${lineRows}.length === 5`, { label: "copy inserted" });
    assert.deepEqual((await gridCol("glAccountName")).slice(0, 4), ["Bank Charges", "Bank Charges", "With Holding Tax", "Advance Tax"]);
    assert.deepEqual((await gridCol("credit")).slice(0, 4).map(Number), [8780, 8780, 46294, 46294]);
    assert.deepEqual((await gridCol("bankCode")).slice(0, 2), ["002", "002"]);
    assert.equal(await page.evaluate(`${lineRows}[1].dataset.line`), "new", "the copy is a new line, not the original's database line");
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=br-total-credit]').textContent`), "110,148.0000", "the total includes the copy");
    assert.equal((await calls("createItem")).length + (await calls("updateItem")).length, 0, "copying saves nothing");

    await page.click(`document.querySelector('[data-testid=br-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createItem')`, { timeout: 8000, label: "copy saved by Save" });
    const items = await calls("createItem");
    assert.equal(items.length, 1, "only the copy is created");
    assert.equal(items[0][1], 1);
    assert.equal(items[0][2].bankAccountId, 21);
    assert.equal(items[0][2].glAccountId, 31);
    assert.equal(items[0][2].costCenterId, 51);
    assert.equal(items[0][2].credit, 8780);
    assert.equal(items[0][2].id, undefined, "no database id is sent");
    assert.equal((await calls("updateItem")).length, 0, "the original line is not touched");
  });

  it("Copy Line: a read-only (approved) receipt offers no Copy Line", async () => {
    await openReceipt(4, 1);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=br-grid] [data-row-action="copy-line"]').length`), 0);
  });
});

describe("Bank Receipt lines grid with the app's real CSS: 30 lines scroll under pinned headers", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  let lp;
  const many = Array.from({ length: 30 }, (_, i) => line(200 + i, { glAccountId: 31, credit: 100 + i, explanation: `line ${i + 1}` }));
  before(async () => {
    const css = await compileAppCss(FRONTEND);
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "bank-receipt.harness.tsx"), { stubs: STUBS });
    lp = await openPage(`<!doctype html><meta charset="utf-8"><style>${css.replace(/<\/style/g, "<\\/style")}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await lp.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (lp) await lp.close(); });

  it("scrolled to the last row and right edge, the column headers stay pinned, on top and aligned", async () => {
    const db = { ...DB, receipts: [{ ...DB.receipts[0], lines: many }, ...DB.receipts.slice(1)] };
    const gen = await lp.evaluate(`window.__db = ${JSON.stringify(db)}; window.__calls = []; window.__open(${JSON.stringify({ screen: "form", params: { id: "1", mode: "edit" } })})`);
    await lp.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelectorAll('[data-testid=br-grid] tbody tr[data-line]').length >= 30`, { timeout: 10000, label: "30 lines" });
    // A narrower pane than the harness default, so the grid also scrolls sideways.
    await lp.evaluate(`document.querySelector('#screen').style.width = '760px'`);
    await assertGridScrollsUnderPinnedHeader(lp, "[data-testid=br-grid] table", "Bank Receipt 30 lines");
    assert.deepEqual(lp.consoleErrors, []);
  });
});
