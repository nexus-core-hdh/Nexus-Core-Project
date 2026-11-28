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
  forex: [{ id: 61, code: "PKR", name: "Pakistani Rupee" }, { id: 62, code: "USD", name: "US Dollar" }],
  accounts: [
    account(11, 1, "001", "Soneri Bank A/C#1021638061 New Pls Mall"),
    account(12, 1, "002", "Soneri Bank A/C#02011735301"),
  ],
  iaConfirmed: false,
  unconfirmed: ["THS-Collection Bonds", "TMS-Guarantee Bonds"],
  // Server shape: every legacy type in order (unverified ones locked, no id), then unknown stored numbers.
  integration: [{ key: "type-1", editable: true, id: 1, typeNo: 1, typeLabel: "CHS-Current Account", glAccountId: 71, glAccountCode: "02-02-01-02-0000", glAccountName: "Soneri Bank A/C#1021638", costCenterId: null, costCenterCode: null, costCenterName: null, inUse: true },
    { key: "pending-THS-Collection Bonds", id: null, typeNo: null, typeLabel: "THS-Collection Bonds", editable: false, glAccountId: null, glAccountCode: null, glAccountName: null, costCenterId: null, costCenterCode: null, costCenterName: null, inUse: false },
    { key: "pending-TMS-Guarantee Bonds", id: null, typeNo: null, typeLabel: "TMS-Guarantee Bonds", editable: false, glAccountId: null, glAccountCode: null, glAccountName: null, costCenterId: null, costCenterCode: null, costCenterName: null, inUse: false },
    { key: "type-7", editable: true, id: 9, typeNo: 7, typeLabel: null, glAccountId: 72, glAccountCode: "06-04-03-03-00004", glAccountName: "Bank Charges", costCenterId: null, costCenterCode: null, costCenterName: null, inUse: true }],
  gl: [{ id: 71, accountCode: "02-02-01-02-0000", accountName: "Soneri Bank A/C#1021638", inUse: true }, { id: 72, accountCode: "06-04-03-03-00004", accountName: "Bank Charges", inUse: true }],
  costCenters: [{ id: 81, code: "CC-01", name: "Main" }],
  status: [
    { year: 2026, totalType: 1, typeLabel: null, forexId: 61, forexCode: "PKR", debit: 1100, credit: 1000 },
    { year: 2026, totalType: 2, typeLabel: null, forexId: 61, forexCode: "PKR", debit: 0, credit: 0 },
    { year: 2025, totalType: 1, typeLabel: null, forexId: 62, forexCode: "USD", debit: 5, credit: 0 },
  ],
  monthly: [
    { year: 2026, month: 3, forexId: 61, forexCode: "PKR", debit: 1000, credit: 1000, balance: 0 },
    { year: 2026, month: 4, forexId: 61, forexCode: "PKR", debit: 100, credit: 0, balance: 100 },
    { year: 2025, month: 3, forexId: 62, forexCode: "USD", debit: 5, credit: 0, balance: 5 },
  ],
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
  // Real click on a tab; retried if a late layout shift (e.g. the bank link appearing) made it miss.
  const clickTab = async (name) => {
    const tab = `[...document.querySelectorAll('#screen [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`;
    for (let attempt = 0; ; attempt++) {
      await page.click(tab);
      try { await page.waitFor(`${tab}?.getAttribute('data-state') === 'active'`, { timeout: 1500, label: `tab ${name}` }); return; }
      catch (e) { if (attempt >= 2) throw e; }
    }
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

  it("Bank Account Card: legacy tabs, General + Credit Info save; Forex Balance Breakdowns", async () => {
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
    await clickTab("Forex Balance Breakdowns");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-forex] tbody tr[data-id]').length === 1`, { label: "forex" });
    await page.click(`document.querySelector('[data-testid=bac-forex-year-based]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'accountForex' && c[2].yearBased === true)`, { label: "year based" });
    await page.waitFor(`document.querySelector('[data-testid=bac-forex] tbody tr[data-id] td:nth-child(2)')?.textContent.trim() === '2026'`, { label: "year column" });
  });


  const cellInput = (tid, typeNo, col) => `document.querySelector('[data-testid=${tid}] tbody tr[data-id="${typeNo}"] td[data-col="${col}"] input')`;
  const selectValue = (sel, v) => page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const openAccountTab = async (name, dbPatch = {}) => {
    const gen = await page.evaluate(`window.__db = { ...${JSON.stringify(DB)}, ...${JSON.stringify(dbPatch)} }; window.__calls = []; window.__toasts = []; window.__nav = []; window.__open({ screen: "account", params: { id: "11" } })`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelector('[data-testid=bac-title]')?.textContent.length > 0 && !!document.querySelector('[data-testid=bac-bank]')`, { label: "account card" });
    await clickTab(name);
  };

  it("Integration (CHS verified, other types not yet): CHS-Current Account row with Account Code / Name, Cost Center, In Use — editable; a notice names the unverified types", async () => {
    await openAccountTab("Integration");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-integration] tbody tr[data-id]').length === 4`, { label: "integration rows" });
    assert.deepEqual((await gridText("bac-integration")).map((r) => r[0]), ["CHS-Current Account", "THS-Collection Bonds", "TMS-Guarantee Bonds", "Type 7 (unverified)"]);
    // Locked types: label shown, no lookup inputs, In Use disabled.
    for (const key of ["pending-THS-Collection Bonds", "pending-TMS-Guarantee Bonds"]) {
      const row = `document.querySelector('[data-testid=bac-integration] tbody tr[data-id="${key}"]')`;
      assert.equal(await page.evaluate(`${row}.querySelectorAll('td[data-col="glAccountCode"] input, td[data-col="costCenterCode"] input').length`), 0, key);
      assert.equal(await page.evaluate(`${row}.querySelector('td[data-col="inUse"] input').disabled`), true, key);
    }
    // The unknown stored number stays visible and editable.
    assert.equal(await page.evaluate(`${cellInput("bac-integration", "type-7", "glAccountCode")}.value`), "06-04-03-03-00004");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=bac-integration] thead th[data-col]')].map((t) => t.textContent.trim())`),
      ["Account Type", "Account Code", "Account Name", "Cost Center Code", "Cost Center Name", "In Use"]);
    assert.equal(await page.evaluate(`${cellInput("bac-integration", "type-1", "glAccountCode")}.value`), "02-02-01-02-0000");
    assert.equal((await gridText("bac-integration"))[0][0], "CHS-Current Account");
    assert.match(await page.evaluate(`document.querySelector('[data-testid=bac-integration-unconfirmed]')?.textContent || ''`), /THS-Collection Bonds, TMS-Guarantee Bonds/);
    // Pick another GL account for the type → saved at once; name follows.
    await page.click(cellInput("bac-integration", "type-1", "glAccountCode"));
    await page.evaluate(`(() => { const i = ${cellInput("bac-integration", "type-1", "glAccountCode")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.type("06-04");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /06-04-03-03-00004/.test(o.textContent))`, { label: "gl option" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => /06-04-03-03-00004/.test(o.textContent))`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateIntegration')`, { label: "saved gl" });
    assert.deepEqual((await calls("updateIntegration"))[0].slice(1), [11, 1, { glAccountId: 72 }]);
    await page.waitFor(`document.querySelector('[data-testid=bac-integration] tbody tr[data-id="type-1"] td[data-col="glAccountName"]').textContent === 'Bank Charges'`, { label: "name follows" });
    // Cost center and In Use.
    await page.click(cellInput("bac-integration", "type-1", "costCenterCode"));
    await page.type("CC");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /CC-01/.test(o.textContent))`, { label: "cc option" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => /CC-01/.test(o.textContent))`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'updateIntegration').length === 2`, { label: "saved cc" });
    assert.deepEqual((await calls("updateIntegration"))[1][3], { costCenterId: 81 });
    await page.click(`document.querySelector('[data-testid=bac-integration] tbody tr[data-id="type-1"] td[data-col="inUse"] input[type=checkbox]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'updateIntegration').length === 3`, { label: "saved in use" });
    assert.deepEqual((await calls("updateIntegration"))[2][3], { inUse: false });
  });

  it("Integration (confirmed types): one row per type in order, an unmapped type's first save creates it", async () => {
    const rows = [
      { key: "type-1", editable: true, id: null, typeNo: 1, typeLabel: "First type", glAccountId: null, glAccountCode: null, glAccountName: null, costCenterId: null, costCenterCode: null, costCenterName: null, inUse: true },
      { key: "type-2", editable: true, id: null, typeNo: 2, typeLabel: "Second type", glAccountId: null, glAccountCode: null, glAccountName: null, costCenterId: null, costCenterCode: null, costCenterName: null, inUse: true },
    ];
    await openAccountTab("Integration", { iaConfirmed: true, integration: rows });
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-integration] tbody tr[data-id]').length === 2`, { label: "type rows" });
    assert.deepEqual((await gridText("bac-integration")).map((r) => r[0]), ["First type", "Second type"]);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=bac-integration-unconfirmed]')`), false);
    await page.click(cellInput("bac-integration", "type-2", "glAccountCode"));
    await page.type("02-02");
    await page.waitFor(`[...document.querySelectorAll('[role=option]')].some((o) => /02-02-01-02-0000/.test(o.textContent))`, { label: "option" });
    await page.click(`[...document.querySelectorAll('[role=option]')].find((o) => /02-02-01-02-0000/.test(o.textContent))`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'updateIntegration')`, { label: "saved" });
    assert.deepEqual((await calls("updateIntegration"))[0].slice(2), [2, { glAccountId: 71 }]);
  });

  it("Monthly: latest year by default, Month / Forex / Debit / Credit / Balance with totals; year and type change reload", async () => {
    await openAccountTab("Monthly");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 2`, { label: "2026 months" });
    assert.equal(await page.evaluate(`document.querySelector('[aria-label="Monthly year"]').value`), "2026");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=bac-monthly] thead th[data-col]')].map((t) => t.textContent.trim())`), ["Month", "Forex", "Debit", "Credit", "Balance"]);
    assert.deepEqual(await gridText("bac-monthly"), [["March", "PKR", "1,000.0000", "1,000.0000", "0.0000"], ["April", "PKR", "100.0000", "0.0000", "100.0000"]]);
    assert.deepEqual(await page.evaluate(`[...document.querySelector('[data-testid=bac-monthly-total]').querySelectorAll('td')].map((t) => t.textContent.trim()).filter(Boolean)`), ["Total", "1,100.0000", "1,000.0000", "100.0000"]);
    await selectValue('[aria-label="Monthly year"]', "2025");
    await page.waitFor(`document.querySelector('[data-testid=bac-monthly] tbody tr[data-id] td[data-col="forex"]')?.textContent === 'USD'`, { label: "2025" });
    await selectValue('[aria-label="Monthly type"]', "1");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'monthly' && c[2].year === 2025 && c[2].type === 1)`, { label: "type filter" });
  });


  it("Monthly tab names the Integration GL account its posted totals come from; a shared GL account and a missing mapping are called out", async () => {
    await openAccountTab("Monthly");
    await page.waitFor(`/Posted vouchers of/.test(document.querySelector('[data-testid=bac-monthly-source]')?.textContent || '')`, { label: "source note" });
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=bac-monthly-source]').textContent.trim()`), "Posted vouchers of 02-01-01 Meezan current Account (Integration)");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=bac-monthly-shared]')`), false);

    await openAccountTab("Monthly", { monthlyAccounts: { 11: [{ typeNo: 1, glAccountCode: "02-01-01", glAccountName: "Meezan current Account", sharedWith: ["002"] }] } });
    await page.waitFor(`!!document.querySelector('[data-testid=bac-monthly-shared]')`, { label: "shared note" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid=bac-monthly-shared]').textContent`), /Also mapped to bank account 002 — totals include its postings/);

    await openAccountTab("Monthly", { monthlyAccounts: { 11: [] } });
    await page.waitFor(`/No In Use Integration GL account/.test(document.querySelector('[data-testid=bac-monthly-source]')?.textContent || '')`, { label: "no mapping note" });
  });

  // The harness page loads no app CSS, so this checks the DOM structure and the styling classes the layout
  // relies on (active tab, column order / alignment, toolbar above the table, filters after it) — not pixels.
  it("Monthly tab: selected tab marked active; columns Month / Forex / Debit / Credit / Balance (amounts right-aligned); Column Manager above the table; filters at the bottom", async () => {
    await openAccountTab("Monthly");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 2`, { label: "rows" });
    const tab = await page.evaluate(`(() => { const t = [...document.querySelectorAll('#screen [role=tab]')].find((x) => x.textContent.trim() === 'Monthly'); return [t.dataset.state, /data-\\[state=active\\]:font-semibold/.test(t.className), /data-\\[state=active\\]:text-primary/.test(t.className), /\\bh-auto\\b/.test(t.parentElement.className)]; })()`);
    assert.deepEqual(tab, ["active", true, true, true], "active tab styled; tab strip not height-capped (labels not clipped)");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=bac-monthly] thead th[data-col]')].map((t) => [t.textContent.trim(), t.classList.contains('text-right') ? 'right' : 'left'])`),
      [["Month", "left"], ["Forex", "left"], ["Debit", "right"], ["Credit", "right"], ["Balance", "right"]]);
    const structure = await page.evaluate(`(() => {
      const panel = document.querySelector('[data-testid=bac-monthly-panel]');
      const grid = document.querySelector('[data-testid=bac-monthly]');
      const btn = document.querySelector('[data-testid=bac-monthly-columns]');
      const toolbar = btn.parentElement;
      const filters = document.querySelector('[data-testid=bac-monthly-filters]');
      return {
        toolbarFirst: grid.firstElementChild === toolbar && toolbar.classList.contains('justify-end'),
        tableAfterToolbar: !!toolbar.nextElementSibling.querySelector('table'),
        filtersLast: panel.lastElementChild === filters && filters.previousElementSibling === grid,
        panelGrows: panel.classList.contains('flex-1') && grid.classList.contains('flex-1'),
        scrollable: toolbar.nextElementSibling.classList.contains('overflow-auto'),
      };
    })()`);
    assert.deepEqual(structure, { toolbarFirst: true, tableAfterToolbar: true, filtersLast: true, panelGrows: true, scrollable: true });
  });

  it("Monthly tab: no totals → the empty message inside the table, filters still shown (Year —, Type All types)", async () => {
    await openAccountTab("Monthly", { meta: { 11: { years: [], types: [], typeLabels: {} } } });
    await page.waitFor(`!!document.querySelector('[data-testid=bac-monthly-empty]')`, { label: "empty state" });
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=bac-monthly-empty]').textContent`), "No monthly totals recorded for this bank account.");
    assert.deepEqual(await page.evaluate(`[document.querySelector('[aria-label="Monthly year"]').disabled, document.querySelector('[aria-label="Monthly year"]').selectedOptions[0].textContent, document.querySelector('[aria-label="Monthly type"]').selectedOptions[0].textContent]`),
      [true, "—", "All types"]);
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=bac-monthly] thead th[data-col]').length`), 5, "header still shown");
    assert.equal((await calls("monthly")).length, 0, "no year → no request");
  });

  it("Monthly tab: an API error is shown (not an empty grid)", async () => {
    await openAccountTab("Monthly", { monthlyFail: true });
    await page.waitFor(`!!document.querySelector('[data-testid=bac-monthly-error]')`, { label: "error state" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid=bac-monthly-error]').textContent`), /Server unavailable/);
  });

  it("Monthly tab: year + type filters reload the right rows; another bank account never shows the previous account's years or rows", async () => {
    const extra = {
      meta: { 12: { years: [2024], types: [3], typeLabels: { 3: null } } },
      monthly: [...DB.monthly, { accountId: 12, year: 2024, month: 7, type: 3, forexId: 61, forexCode: "PKR", debit: 9, credit: 0, balance: 9 }],
    };
    await openAccountTab("Monthly", extra);
    await page.waitFor(`document.querySelector('[aria-label="Monthly year"]').value === '2026' && document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 2`, { label: "account 11 / 2026" });
    await selectValue('[aria-label="Monthly type"]', "2");
    await page.waitFor(`!!document.querySelector('[data-testid=bac-monthly-empty]')`, { label: "type 2 has no rows" });
    assert.deepEqual((await calls("monthly")).at(-1)[2], { year: 2026, type: 2 });
    // Account 002 (id 12): its own year list and rows, nothing carried over.
    const gen = await page.evaluate(`window.__calls = []; window.__open({ screen: "account", params: { id: "12" } })`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && document.querySelector('[data-testid=bac-title]')?.textContent === 'Soneri Bank A/C#02011735301' && !!document.querySelector('[data-testid=bac-bank]')`, { label: "account 12" });
    await clickTab("Monthly");
    await page.waitFor(`document.querySelector('[aria-label="Monthly year"]').value === '2024' && document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 1`, { label: "account 12 / 2024" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[aria-label="Monthly year"] option')].map((o) => o.value)`), ["2024"]);
    assert.deepEqual((await calls("monthly")).map((c) => [c[1], c[2].year]), [[12, 2024]], "only account 12 was asked for");
    assert.deepEqual((await gridText("bac-monthly"))[0], ["July", "PKR", "9.0000", "0.0000", "9.0000"]);
  });

  it("Monthly tab: Column Manager hides / reorders columns and Reset Default restores Month, Forex, Debit, Credit, Balance", async () => {
    await page.evaluate(`sessionStorage.clear(); window.__prefs = {}`);
    await openAccountTab("Monthly");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-monthly] tbody tr[data-id]').length === 2`, { label: "rows" });
    const headers = () => page.evaluate(`[...document.querySelectorAll('[data-testid=bac-monthly] thead th[data-col]')].map((t) => t.textContent.trim())`);
    const btn = (label) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
    await page.click(`document.querySelector('[data-testid=bac-monthly-columns]')`);
    await page.waitFor(`!!document.querySelector('[role=dialog]')`, { label: "Column Manager" });
    await page.click(`document.querySelector('[role=dialog] [aria-label="Show Forex column"]')`);
    await page.click(`document.querySelector('[role=dialog] [aria-label="Move Balance up"]')`);
    await page.click(btn("Save for This Session"));
    await page.waitFor(`!document.querySelector('[role=dialog]')`, { label: "closed" });
    assert.deepEqual(await headers(), ["Month", "Debit", "Balance", "Credit"]);
    await page.click(`document.querySelector('[data-testid=bac-monthly-columns]')`);
    await page.waitFor(`!!document.querySelector('[role=dialog]')`, { label: "Column Manager again" });
    await page.click(btn("Reset Default"));
    await page.click(btn("Save for This Session"));
    await page.waitFor(`!document.querySelector('[role=dialog]')`, { label: "closed again" });
    assert.deepEqual(await headers(), ["Month", "Forex", "Debit", "Credit", "Balance"]);
  });

  it("Status: Type / Forex / Debit / Credit with totals; Year and Forex filters", async () => {
    await openAccountTab("Status");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-status] tbody tr[data-id]').length === 3`, { label: "status rows" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=bac-status] thead th[data-col]')].map((t) => t.textContent.trim())`), ["Type", "Forex", "Debit", "Credit"]);
    assert.deepEqual((await gridText("bac-status"))[0], ["Type 1 (unverified)", "PKR", "1,100.0000", "1,000.0000"]);
    assert.deepEqual(await page.evaluate(`[...document.querySelector('[data-testid=bac-status-total]').querySelectorAll('td')].map((t) => t.textContent.trim()).filter(Boolean)`), ["1,105.0000", "1,000.0000"]);
    await selectValue('[aria-label="Status year"]', "2026");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-status] tbody tr[data-id]').length === 2`, { label: "year filter" });
    await selectValue('[aria-label="Status year"]', "");
    await page.waitFor(`[...document.querySelectorAll('[aria-label="Status forex"] option')].some((o) => o.textContent === 'USD')`, { label: "forex options" });
    await selectValue('[aria-label="Status forex"]', "62");
    await page.waitFor(`document.querySelectorAll('[data-testid=bac-status] tbody tr[data-id]').length === 1`, { label: "forex filter" });
    assert.deepEqual((await calls("status")).at(-1)[2], { year: null, forexId: 62 });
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
