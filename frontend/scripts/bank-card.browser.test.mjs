// Bank Cards / Bank Account Cards (Finance ERP › General Ledger) in a REAL browser (headless Chrome/Edge)
// against the in-memory API of fixtures/bank-card.harness.tsx — no backend, no database. Checks the
// lists, both cards' tabs and fields (load + save payloads; the transfer password is never sent), the
// Bank Accounts button, the read-only Integration / Status / Monthly / Forex Balance Breakdowns tabs, a
// shared legacy bank being read-only, and the shared Column Manager / resize behaviour on the list.
//   Run: npm run test:bank-card-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { bundle, findBrowser, openPage } from "./browser-harness.mjs";
import { registerColumnManagerTests } from "./finance-receipt-grid-shared.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const bank = (id, code, name, extra = {}) => ({
  id, bankCode: code, bankName: name, metaBankId: null, metaBankCode: null, metaBankName: null, branchCode: null, branchName: null, swiftCode: null,
  contactPerson: null, specialCode: null, accessCode: null, line1: null, line2: null, postalCode: null, phone: null, fax: null, email: null,
  countryId: null, stateId: null, cityId: null, districtId: null, townId: null, streetId: null, isIssuing: false, isBeneficiary: false, isAdvising: false,
  isCorresponding: false, isBankTransfer: false, bankTransferFolder: null, bankTransferAddress: null, bankTransferUserName: null, inUse: true, readOnly: false, ...extra,
});
const account = (id, bankId, code, name, extra = {}) => ({
  id, bankId, accountCode: code, accountName: name, forexId: 61, forexCode: "PKR", forCreditCard: true, isCreditAccount: false, interestRate: null,
  withholdingRate: 0, fundRate: null, chequeCreditMargin: null, chequeCreditInterestRate: null, chequeCreditLimit: null, boundCreditMargin: null,
  boundCreditInterestRate: null, boundCreditLimit: null, creditInterestRate: null, creditLimit: null, guaranteeLetterLimit: null,
  specialCode: null, accessCode: null, accountNo: null, ibanNo: null, inUse: true, readOnly: false, ...extra,
});
const DB = {
  banks: [
    bank(1, "001", "Soneri Bank Limited", { metaBankId: 5, metaBankCode: "SONERI", metaBankName: "Soneri Bank", isIssuing: true, swiftCode: "SONEPKKA" }),
    bank(2, "009", "Shared legacy bank", { readOnly: true }),
  ],
  mainBanks: [{ id: 5, code: "SONERI", name: "Soneri Bank" }],
  forex: [{ id: 61, code: "PKR", name: "Pakistani Rupee" }],
  accounts: [
    account(11, 1, "001", "Soneri Bank A/C#1021638061 New Pls Mall"),
    account(12, 1, "002", "Soneri Bank A/C#02011735301"),
  ],
  integration: [{ id: 1, typeNo: 1, glAccountCode: "02-02-01-02-0000", glAccountName: "Soneri Bank A/C#1021638", costCenterCode: null, costCenterName: null, inUse: true }],
  status: [{ totalType: 1, forexId: 61, forexCode: "PKR", debit: 1100, credit: 1000 }, { totalType: 2, forexId: 61, forexCode: "PKR", debit: 0, credit: 0 }],
  monthly: [{ year: 2026, month: 3, debit: 1000, credit: 1000, balance: 0 }],
  accountForex: [{ year: null, month: 3, forexId: 61, forexCode: "PKR", debit: 1000, credit: 1000, balance: 0 }],
  accountForexYears: [{ year: 2026, month: 3, forexId: 61, forexCode: "PKR", debit: 1000, credit: 1000, balance: 0 }],
  bankForex: [{ year: null, month: 3, forexId: 61, forexCode: "PKR", debit: 1000, credit: 1000, balance: 0 }],
};
const STUBS = {
  "@/lib/nexuscore-api": `exports.legacyErpApi = new Proxy({}, { get: (t, k) => window.__api[k] });`,
  "@/lib/api": `exports.settingsApi = {
      getCurrentSettings: async () => ({ tablePreferences: { ...(window.__prefs || {}) } }),
      updateCurrentSettings: async (d) => { window.__prefs = { ...(window.__prefs || {}), ...(d.tablePreferences || {}) }; return {}; },
    };`,
  "@/lib/auth": `exports.getAuthToken = () => "test"; exports.getCurrentUser = () => ({ id: "u1" });`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d) => { window.__dirty = d; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = (t) => { window.__title = t; }; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp/general-ledger/bank-cards";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Bank Cards and Bank Account Cards in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const open = async (o, ready) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__title = undefined; window.__open(${JSON.stringify(o)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && (${ready})`, { timeout: 10000, label: "screen ready" });
  };
  const tabs = () => page.evaluate(`[...document.querySelectorAll('#screen [role=tab]')].map((t) => t.textContent.trim())`);
  const clickTab = async (name) => {
    await page.click(`[...document.querySelectorAll('#screen [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`);
    await page.waitFor(`[...document.querySelectorAll('#screen [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})?.getAttribute('data-state') === 'active'`, { label: `tab ${name}` });
  };
  const gridText = (tid) => page.evaluate(`[...document.querySelectorAll('[data-testid=${tid}] tbody tr[data-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(1).map((td) => td.textContent.trim()))`);
  const setValue = (sel, v) => page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "bank-card.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });

  it("Bank Cards list: rows from the API; double-click opens the card", async () => {
    await open({ screen: "banks" }, `document.querySelectorAll('[data-testid=bc-list] tbody tr[data-id]').length === 2`);
    assert.deepEqual((await gridText("bc-list"))[0].slice(0, 2), ["001", "Soneri Bank Limited"]);
    await page.evaluate(`document.querySelector('[data-testid=bc-list] tbody tr[data-id="1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.deepEqual(await page.evaluate(`window.__nav`), ["/finance-erp/general-ledger/bank-cards?id=1"]);
  });

  it("Bank Card: legacy tabs and General fields; Save sends the fields (never a password); Bank Accounts opens that bank's accounts", async () => {
    await open({ screen: "bank", params: { id: "1" } }, `document.querySelector('[data-testid=bc-title]')?.textContent === 'Soneri Bank Limited'`);
    assert.deepEqual(await tabs(), ["General", "Address", "Transfers", "Forex Balance Breakdowns"]);
    assert.equal(await page.evaluate(`window.__title`), "Bank Card - 001");
    assert.equal(await page.evaluate(`document.querySelector('#bc-swift').value`), "SONEPKKA");
    await page.waitFor(`document.querySelector('[aria-label="Main Bank Code"]').value === '5'`, { label: "main bank selected" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#screen fieldset fieldset input[type=checkbox]')].map((c) => [c.parentElement.textContent.trim(), c.checked])`),
      [["Issuing Bank", true], ["Beneficiary Bank", false], ["Advising Bank", false], ["Corresponding Bank", false]]);
    await setValue("#bc-branch-name", "Mall Branch");
    await page.click(`[...document.querySelectorAll('#screen fieldset fieldset label')].find((l) => l.textContent.trim() === 'Advising Bank')`);
    await page.click(`document.querySelector('[data-testid=bc-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateBank')`, { label: "saved" });
    const [, id, dto] = (await calls("updateBank"))[0];
    assert.equal(id, 1);
    assert.deepEqual([dto.branchName, dto.isAdvising, dto.isIssuing, dto.metaBankId, dto.bankCode], ["Mall Branch", true, true, 5, "001"]);
    assert.ok(!("bankTransferPassword" in dto) && !("bankTransferFileType" in dto));
    assert.match(await page.evaluate(`document.querySelector('[data-testid=bc-accounts]').textContent`), /Bank Accounts \(2\)/);
    await page.click(`document.querySelector('[data-testid=bc-accounts]')`);
    assert.equal((await page.evaluate(`window.__nav`)).at(-1), "/finance-erp/general-ledger/bank-account-cards-list?bankId=1");
    await clickTab("Transfers");
    assert.equal(await page.evaluate(`!!document.querySelector('#bc-tr-folder') && !document.querySelector('input[type=password]')`), true);
    await clickTab("Forex Balance Breakdowns");
    await page.waitFor(`document.querySelectorAll('[data-testid=bc-forex] tbody tr[data-id]').length === 1`, { label: "bank forex rows" });
    assert.deepEqual((await gridText("bc-forex"))[0], ["", "March", "PKR", "1,000.0000", "1,000.0000", "0.0000"]);
  });

  it("a shared legacy bank is read-only", async () => {
    await open({ screen: "bank", params: { id: "2" } }, `document.querySelector('[data-testid=bc-title]')?.textContent === 'Shared legacy bank'`);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=bc-save]')`), false);
    assert.equal(await page.evaluate(`document.querySelector('#bc-name').matches(':disabled')`), true);
  });

  it("Bank Account Cards list (from a bank): that bank's accounts; New creates for that bank", async () => {
    await open({ screen: "accounts", params: { bankId: "1" } }, `document.querySelectorAll('[data-testid=bac-list] tbody tr[data-id]').length === 2`);
    assert.deepEqual((await calls("accounts"))[0].slice(2), [1]);
    assert.deepEqual((await gridText("bac-list")).map((r) => r.slice(0, 3)), [
      ["001", "Soneri Bank A/C#1021638061 New Pls Mall", "001"], ["002", "Soneri Bank A/C#02011735301", "001"]]);
    await page.click(`document.querySelector('[data-testid=bac-new]')`);
    assert.equal((await page.evaluate(`window.__nav`)).at(-1), "/finance-erp/general-ledger/bank-account-cards?mode=create&bankId=1");
  });

  it("Bank Account Card: legacy tabs, General + Credit Info save; Integration / Status / Monthly / Forex Balance Breakdowns read-only", async () => {
    await open({ screen: "account", params: { id: "11" } }, `document.querySelector('[data-testid=bac-title]')?.textContent === 'Soneri Bank A/C#1021638061 New Pls Mall'`);
    assert.deepEqual(await tabs(), ["General", "Credit Info", "Integration", "Monthly", "Status", "Forex Balance Breakdowns"]);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=bac-credit-card]').checked`), true);
    assert.equal(await page.evaluate(`document.querySelector('#bac-withholdingRate').value`), "0");
    await setValue("#bac-account-no", "1021638061");
    await clickTab("Credit Info");
    await setValue("#bac-creditLimit", "500000");
    await page.click(`document.querySelector('[data-testid=bac-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateAccount')`, { label: "saved" });
    const dto = (await calls("updateAccount"))[0][2];
    assert.deepEqual([dto.accountNo, dto.creditLimit, dto.forCreditCard, dto.forexId, dto.withholdingRate], ["1021638061", 500000, true, 61, 0]);
    await clickTab("Integration");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-integration] tbody tr[data-id]').length === 1`, { label: "integration" });
    assert.deepEqual((await gridText("bac-integration"))[0], ["Type 1", "02-02-01-02-0000", "Soneri Bank A/C#1021638", "", "", "Yes"]);
    await clickTab("Status");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-status] tbody tr[data-id]').length === 2`, { label: "status" });
    assert.deepEqual(await page.evaluate(`[...document.querySelector('[data-testid=bac-status-total]').querySelectorAll('td')].map((t) => t.textContent.trim()).filter(Boolean)`), ["1,100.0000", "1,000.0000"]);
    await clickTab("Monthly");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 1`, { label: "monthly" });
    await clickTab("Forex Balance Breakdowns");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-forex] tbody tr[data-id]').length === 1`, { label: "forex" });
    await page.click(`document.querySelector('[data-testid=bac-forex-year-based]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'accountForex' && c[2].yearBased === true)`, { label: "year based" });
    await page.waitFor(`document.querySelector('[data-testid=bac-forex] tbody tr[data-id] td:nth-child(2)')?.textContent.trim() === '2026'`, { label: "year column" });
  });

  it("a new Bank Account Card is created for the bank it was opened from", async () => {
    await open({ screen: "account", params: { mode: "create", bankId: "1" } }, `!!document.querySelector('#bac-code') && /Bank 001/.test(document.querySelector('[data-testid=bac-bank]')?.textContent || '')`);
    await setValue("#bac-code", "006");
    await setValue("#bac-name", "Soneri Bank Ltd Mall Br Euro");
    await page.click(`document.querySelector('[data-testid=bac-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'createAccount')`, { label: "created" });
    const dto = (await calls("createAccount"))[0][1];
    assert.deepEqual([dto.bankId, dto.accountCode, dto.accountName, dto.inUse], [1, "006", "Soneri Bank Ltd Mall Br Euro", true]);
  });

  // Shared Column Manager / resize / session + permanent save / reset — on the Bank Account Cards list.
  registerColumnManagerTests({
    page: () => page,
    openForm: () => open({ screen: "accounts", params: { bankId: "1" } }, `document.querySelectorAll('[data-testid=bac-list] tbody tr[data-id]').length === 2`),
    tid: "bac", grid: "bac-list", columns: "bac-list-columns", storageKey: "bankAccountCardsList",
    required: "Account Code", show: ["IBAN", "ibanNo"], move: "Account No", resizeKey: "accountName",
    defaultHeaders: ["Account Code", "Account Name", "Bank Code", "Forex", "Account No", "In Use"],
  });
});
