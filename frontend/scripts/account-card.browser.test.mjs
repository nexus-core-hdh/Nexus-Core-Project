// Account Card (Finance ERP → General Ledger → Chart of Accounts › New / Edit) in a REAL browser
// (headless Chrome/Edge, real mouse input; see browser-harness.mjs). Mounts the real screen against an
// in-memory API shaped like gl-account.controller.ts. Checks: the legacy header / tabs / General fields,
// verified Account Type labels only (stored unverified numbers kept and marked), create vs update through
// the existing calls, switching tabs never saves, the Monthly grid (exact legacy columns, 12 months,
// totals, Year / Forex filters refetch, zero state for a new account without any server call), Forex
// Balance Breakdowns, and the Code search. No database is used.
//   Run: npm run test:account-card-browser
//   Optional: ACCOUNT_CARD_SCREENSHOT=<prefix> saves <prefix>-general.png / <prefix>-monthly.png styled
//   with the last `next build` CSS.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const Y = new Date().getFullYear();

const acc = (id, accountCode, accountName, extra = {}) => ({
  id, accountCode, accountName, explanation: null, accountType: null, cdType: null, specialCode: null, accessCode: null, inUse: true, forexId: null, ...extra,
});
const DB = {
  accounts: [
    acc(3, "01-01-01-01", "Paid up Share Capital", { accountType: 1, cdType: 3 }),
    acc(4, "02-01", "Trade Payables", { accountType: 7, explanation: "Suppliers", accessCode: "AC1", specialCode: "SP1", forexId: 62, inUse: false }),
  ],
  forex: [{ id: 61, code: "PKR", name: "Pakistani Rupee" }, { id: 62, code: "USD", name: "US Dollar" }],
  // Posted lines (the harness builds the server's monthly shape from these).
  ledger: [
    { accountId: 3, year: Y, month: 1, debit: 100 },
    { accountId: 3, year: Y, month: 1, debit: 25.5, forexId: 62 },
    { accountId: 3, year: Y, month: 3, credit: 40 },
    { accountId: 3, year: Y - 1, month: 12, debit: 7 },
  ],
  breakdown: [
    { accountId: 3, year: Y, month: 1, forexId: null, forexCode: null, debit: 100, credit: 0, balance: 100 },
    { accountId: 3, year: Y, month: 1, forexId: 62, forexCode: "USD", debit: 25.5, credit: 0, balance: 25.5 },
  ],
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
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = (id) => { window.__recordId = id; };`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d) => { window.__dirty = d; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = (t) => { window.__title = t; }; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/finance-erp/general-ledger/account-card";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    exports.toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning") }); exports.Toaster = () => null;`,
};

function builtCss() {
  const dir = path.join(FRONTEND, ".next", "static", "chunks");
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith(".css")).map((f) => path.join(dir, f));
    const biggest = files.sort((a, b) => statSync(b).size - statSync(a).size)[0];
    return biggest ? readFileSync(biggest, "utf8") : "";
  } catch { return ""; }
}

const browser = findBrowser();
let page;

describe("Account Card in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const calls = (name) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(name)})`);
  const open = async (params, ready) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify(DB)}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__title = undefined; window.__open(${JSON.stringify(params)})`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && (${ready})`, { timeout: 10000, label: "screen ready" });
  };
  const tabs = () => page.evaluate(`[...document.querySelectorAll('#screen [role=tab]')].map((t) => t.textContent.trim())`);
  const clickTab = async (name) => {
    const tab = `[...document.querySelectorAll('#screen [role=tab]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`;
    for (let attempt = 0; ; attempt++) {
      await page.click(tab);
      try { await page.waitFor(`${tab}?.getAttribute('data-state') === 'active'`, { timeout: 1500, label: `tab ${name}` }); return; }
      catch (e) { if (attempt >= 2) throw e; }
    }
  };
  const value = (sel) => page.evaluate(`document.querySelector(${JSON.stringify(sel)}).value`);
  const selectedText = (sel) => page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); return s.options[s.selectedIndex]?.textContent ?? null; })()`);
  const options = (sel) => page.evaluate(`[...document.querySelector(${JSON.stringify(sel)}).options].map((o) => o.textContent)`);
  const setInput = (sel, v) => page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const choose = (sel, v) => page.evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(String(v))}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const monthly = () => page.evaluate(`[...document.querySelectorAll('[data-testid=coa-monthly] tbody tr[data-testid=coa-monthly-row]')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 10).map((td) => td.textContent.trim()))`);
  const total = () => page.evaluate(`[...document.querySelectorAll('[data-testid=coa-monthly-total] td')].slice(0, 10).map((td) => td.textContent.trim())`);
  const monthlyLoaded = `document.querySelectorAll('[data-testid=coa-monthly-row]').length === 12 && document.querySelector('[data-testid=coa-monthly-total] td:nth-child(3)')?.textContent.trim() !== ''`;

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "account-card.harness.tsx"), { stubs: STUBS });
    const css = process.env.ACCOUNT_CARD_SCREENSHOT ? builtCss() : "";
    page = await openPage(`<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });

  it("existing account: legacy header, tabs and General fields with verified type labels", async () => {
    await open({ id: "3" }, `document.querySelector('[data-testid=coa-card-title]')?.textContent === 'Paid up Share Capital'`);
    assert.deepEqual(await tabs(), ["General", "Monthly", "Forex Balance Breakdowns"]);
    assert.equal(await page.evaluate(`window.__title`), "Account Card - 01-01-01-01");
    assert.equal(await value("#coa-code"), "01-01-01-01");
    assert.equal(await value("#coa-name"), "Paid up Share Capital");
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#screen fieldset label')].map((l) => l.textContent.trim()).filter(Boolean)`),
      ["Name", "Access Code", "Special Code", "Explanation", "Account Type", "Account Type", "Forex", "In Use"]);
    assert.equal(await selectedText("#coa-account-type"), "Financial");
    assert.equal(await selectedText("#coa-cd-type"), "Debit+Credit");
    assert.deepEqual(await options("#coa-account-type"), ["", "Financial"], "only verified account types are offered");
    assert.deepEqual(await options("#coa-cd-type"), ["", "Debit+Credit"]);
    await page.waitFor(`document.querySelectorAll('#coa-forex option').length === 3`, { label: "forex options" });
    assert.deepEqual(await options("#coa-forex"), ["", "PKR", "USD"]);
    assert.equal(await value("#coa-forex"), "");
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=coa-in-use]').checked`), true);
    assert.equal(await page.evaluate(`window.__dirty`), false);
  });

  it("an unverified stored type is kept and marked; saved fields load (Forex, In Use, codes, explanation)", async () => {
    await open({ id: "4" }, `document.querySelector('#coa-name')?.value === 'Trade Payables'`);
    assert.equal(await selectedText("#coa-account-type"), "Type 7 (unverified)");
    assert.equal(await value("#coa-cd-type"), "");
    await page.waitFor(`document.querySelector('#coa-forex').value === '62'`, { label: "forex selected" });
    assert.deepEqual([await value("#coa-access"), await value("#coa-special"), await value("#coa-explanation")], ["AC1", "SP1", "Suppliers"]);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=coa-in-use]').checked`), false);
    // Saving unchanged sends the stored numbers back untouched (no remapping).
    await page.click(`document.querySelector('[data-testid=coa-card-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update')`, { label: "saved" });
    const [, id, dto] = (await calls("update"))[0];
    assert.deepEqual([id, dto.accountType, dto.cdType, dto.forexId, dto.inUse], [4, 7, null, 62, false]);
  });

  it("editing saves through the existing update call; switching tabs never saves", async () => {
    await open({ id: "3" }, `document.querySelector('#coa-name')?.value === 'Paid up Share Capital'`);
    await clickTab("Monthly");
    await page.waitFor(monthlyLoaded, { label: "monthly loaded" });
    await clickTab("Forex Balance Breakdowns");
    await clickTab("General");
    assert.deepEqual([...(await calls("create")), ...(await calls("update"))], [], "viewing tabs writes nothing");
    await setInput("#coa-name", "Paid up Share Capital Account");
    await setInput("#coa-special", "EQ");
    await choose("#coa-forex", 61);
    await page.click(`document.querySelector('[data-testid=coa-in-use]')`);
    assert.equal(await page.evaluate(`window.__dirty`), true);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=coa-card-title]').textContent`), "Paid up Share Capital Account");
    await page.click(`document.querySelector('[data-testid=coa-card-save]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'update') && window.__dirty === false`, { label: "updated" });
    assert.deepEqual(await calls("create"), []);
    const [, id, dto] = (await calls("update"))[0];
    assert.equal(id, 3);
    assert.deepEqual(dto, { accountCode: "01-01-01-01", accountName: "Paid up Share Capital Account", explanation: "", accountType: 1, cdType: 3, specialCode: "EQ", accessCode: "", inUse: false, forexId: 61 });
    assert.deepEqual((await page.evaluate(`window.__toasts`)).at(-1), ["success", "Account updated"]);
  });

  it("Monthly: exact legacy columns, January–December, posted values, totals; Year and Forex refetch", async () => {
    await open({ id: "3" }, `document.querySelector('#coa-name')?.value === 'Paid up Share Capital'`);
    await clickTab("Monthly");
    await page.waitFor(monthlyLoaded, { label: "monthly loaded" });
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[data-testid=coa-monthly] thead th')].map((th) => th.textContent.trim()).filter(Boolean)`),
      ["Months", "Forex", "Debit", "Credit", "Balance", "BT", "Balance", "BT", "Quantity", "Quantity"]);
    assert.deepEqual((await calls("monthly"))[0], ["monthly", 3, { year: Y, forexId: null }], "defaults to the current year, all currencies");
    assert.equal(await value("#coa-monthly-year"), String(Y));
    const rows = await monthly();
    assert.deepEqual(rows.map((r) => r[0]), ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]);
    assert.deepEqual(rows[0], ["January", "", "125.5000", "0.0000", "125.5000", "", "", "", "", ""]);
    assert.deepEqual(rows[1], ["February", "", "0.0000", "0.0000", "0.0000", "", "", "", "", ""]);
    assert.deepEqual(rows[2], ["March", "", "0.0000", "40.0000", "-40.0000", "", "", "", "", ""]);
    assert.deepEqual(await total(), ["", "", "125.5000", "40.0000", "85.5000", "", "", "", "", ""]);
    const rowClasses = await page.evaluate(`[...document.querySelectorAll('[data-testid=coa-monthly-row]')].map((tr) => tr.className)`);
    assert.ok(rowClasses.every((c, i) => c === rowClasses[i % 2]) && rowClasses[0] !== rowClasses[1], "alternating row backgrounds");
    // Years with postings are offered; switching year refetches and shows that year's values.
    await page.waitFor(`[...document.querySelector('#coa-monthly-year').options].map((o) => o.value).includes('${Y - 1}')`, { label: "previous year offered" });
    await choose("#coa-monthly-year", Y - 1);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'monthly').length === 2 && ${monthlyLoaded}`, { label: "year refetched" });
    assert.deepEqual((await calls("monthly"))[1], ["monthly", 3, { year: Y - 1, forexId: null }]);
    assert.deepEqual((await monthly())[11].slice(0, 5), ["December", "", "7.0000", "0.0000", "7.0000"]);
    assert.deepEqual((await monthly())[0].slice(2, 5), ["0.0000", "0.0000", "0.0000"]);
    // Forex: only lines tagged USD; the Forex column shows the chosen currency.
    await choose("#coa-monthly-year", Y);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'monthly').length === 3 && ${monthlyLoaded}`, { label: "back to current year" });
    await choose("#coa-monthly-forex", 62);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'monthly').length === 4 && ${monthlyLoaded}`, { label: "forex refetched" });
    assert.deepEqual((await calls("monthly"))[3], ["monthly", 3, { year: Y, forexId: 62 }]);
    assert.deepEqual((await monthly())[0].slice(0, 5), ["January", "USD", "25.5000", "0.0000", "25.5000"]);
    assert.deepEqual((await total()).slice(2, 5), ["25.5000", "0.0000", "25.5000"]);
    assert.match(await page.evaluate(`document.querySelector('[data-testid=coa-monthly-note]').textContent`), /Posted vouchers only.*not mapped/);
  });

  it("Monthly: an existing account without postings shows twelve zero months; a server error is shown, not zeros", async () => {
    await open({ id: "4" }, `document.querySelector('#coa-name')?.value === 'Trade Payables'`);
    await clickTab("Monthly");
    await page.waitFor(monthlyLoaded, { label: "monthly loaded" });
    assert.ok((await monthly()).every((r) => r[2] === "0.0000" && r[3] === "0.0000" && r[4] === "0.0000"));
    await page.evaluate(`window.__db.monthlyFail = true`);
    await choose("#coa-monthly-forex", 61);
    await page.waitFor(`!!document.querySelector('[data-testid=coa-monthly-error]')`, { label: "error shown" });
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-testid=coa-monthly-row]').length`), 0);
    await page.evaluate(`window.__db.monthlyFail = false`);
  });

  it("Forex Balance Breakdowns: posted totals per month and currency; Year Based Breakdowns refetches", async () => {
    await open({ id: "3" }, `document.querySelector('#coa-name')?.value === 'Paid up Share Capital'`);
    await clickTab("Forex Balance Breakdowns");
    await page.waitFor(`document.querySelectorAll('[data-testid=coa-forex] tbody tr[data-id]').length === 2`, { label: "breakdown rows" });
    const grid = await page.evaluate(`[...document.querySelectorAll('[data-testid=coa-forex] tbody tr[data-id]')].map((tr) => [...tr.querySelectorAll('td')].slice(1).map((td) => td.textContent.trim()))`);
    assert.deepEqual(grid, [["", "January", "", "0.0000", "100.0000", "100.0000"], ["", "January", "USD", "0.0000", "25.5000", "25.5000"]]);
    await page.click(`document.querySelector('[data-testid=coa-forex-year-based]')`);
    await page.waitFor(`(window.__calls || []).filter((c) => c[0] === 'forexBreakdown').length === 2`, { label: "year based refetch" });
    assert.deepEqual((await calls("forexBreakdown")).map((c) => c[2]), [{ yearBased: false }, { yearBased: true }]);
  });

  it("new account: blank card, zero Monthly without any server call, nothing saved by tab switching; Save creates through the existing create call", async () => {
    await open({ mode: "create" }, `!!document.querySelector('#coa-name')`);
    assert.equal(await page.evaluate(`window.__title`), "New Account Card");
    assert.deepEqual([await value("#coa-code"), await value("#coa-name"), await value("#coa-account-type"), await value("#coa-cd-type"), await value("#coa-forex")], ["", "", "", "", ""]);
    assert.equal(await page.evaluate(`document.querySelector('[data-testid=coa-in-use]').checked`), true, "new accounts default to In Use (as before)");
    await clickTab("Monthly");
    await page.waitFor(`document.querySelectorAll('[data-testid=coa-monthly-row]').length === 12`, { label: "zero months" });
    assert.ok((await monthly()).every((r) => r[2] === "0.0000" && r[3] === "0.0000" && r[4] === "0.0000"));
    assert.deepEqual((await total()).slice(2, 5), ["0.0000", "0.0000", "0.0000"]);
    assert.match(await page.evaluate(`document.querySelector('[data-testid=coa-monthly-note]').textContent`), /New account — no transactions yet/);
    await clickTab("Forex Balance Breakdowns");
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=coa-forex-new]')`), true);
    await clickTab("General");
    assert.deepEqual([...(await calls("monthly")), ...(await calls("forexBreakdown")), ...(await calls("create")), ...(await calls("update"))], [], "no server reads or writes for an unsaved account");
    // Required fields are checked before anything is sent.
    await setInput("#coa-code", "04");
    await page.click(`document.querySelector('[data-testid=coa-card-save]')`);
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === 'error')`, { label: "validation" });
    assert.deepEqual((await page.evaluate(`window.__toasts`)).at(-1), ["error", "Account Name is required"]);
    assert.deepEqual(await calls("create"), []);
    // A duplicate code is refused by the server (existing check) and nothing is created.
    await setInput("#coa-code", "02-01");
    await setInput("#coa-name", "Duplicate");
    await page.click(`document.querySelector('[data-testid=coa-card-save]')`);
    await page.waitFor(`(window.__toasts || []).at(-1)?.[1]?.includes('already exists')`, { label: "duplicate refused" });
    assert.equal(await page.evaluate(`window.__title`), "New Account Card");
    // Valid: created once, then the card becomes that account (tabs now read its data).
    await setInput("#coa-code", "04");
    await setInput("#coa-name", "Revenue");
    await choose("#coa-account-type", 1);
    await choose("#coa-cd-type", 3);
    await choose("#coa-forex", 61);
    await page.click(`document.querySelector('[data-testid=coa-card-save]')`);
    await page.waitFor(`window.__title === 'Account Card - 04'`, { label: "created" });
    const creates = await calls("create");
    assert.equal(creates.length, 2, "one refused + one created");
    assert.deepEqual(creates[1][1], { accountCode: "04", accountName: "Revenue", explanation: "", accountType: 1, cdType: 3, specialCode: "", accessCode: "", inUse: true, forexId: 61 });
    assert.equal(await page.evaluate(`window.__recordId`), 102);
    assert.deepEqual(await calls("update"), []);
    await clickTab("Monthly");
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'monthly' && c[1] === 102) && ${monthlyLoaded}`, { label: "saved account's monthly" });
  });

  it("Code search opens the account with the typed code; empty opens the Chart of Accounts", async () => {
    await open({ id: "3" }, `document.querySelector('#coa-name')?.value === 'Paid up Share Capital'`);
    await setInput("#coa-code", "02-01");
    await page.click(`document.querySelector('[aria-label="Find an account by code"]')`);
    await page.waitFor(`(window.__nav || []).length === 1`, { label: "navigated" });
    assert.deepEqual(await page.evaluate(`window.__nav`), ["/finance-erp/general-ledger/account-card?id=4"]);
    await setInput("#coa-code", "99-99");
    await page.click(`document.querySelector('[aria-label="Find an account by code"]')`);
    await page.waitFor(`(window.__toasts || []).some((t) => t[0] === 'info')`, { label: "not found" });
    assert.deepEqual((await page.evaluate(`window.__toasts`)).at(-1), ["info", "No account with code 99-99"]);
    await setInput("#coa-code", "");
    await page.click(`document.querySelector('[aria-label="Find an account by code"]')`);
    assert.equal((await page.evaluate(`window.__nav`)).at(-1), "/finance-erp/general-ledger/chart-of-accounts");
    assert.deepEqual([...(await calls("create")), ...(await calls("update"))], []);
  });

  it("optional screenshots", { skip: process.env.ACCOUNT_CARD_SCREENSHOT ? false : "set ACCOUNT_CARD_SCREENSHOT to save them" }, async () => {
    await open({ id: "3" }, `document.querySelector('#coa-name')?.value === 'Paid up Share Capital'`);
    await page.waitFor(`document.querySelectorAll('#coa-forex option').length === 3`, { label: "forex options" });
    await page.sleep(200);
    await page.screenshot(`${process.env.ACCOUNT_CARD_SCREENSHOT}-general.png`);
    await clickTab("Monthly");
    await page.waitFor(monthlyLoaded, { label: "monthly loaded" });
    await page.sleep(200);
    await page.screenshot(`${process.env.ACCOUNT_CARD_SCREENSHOT}-monthly.png`);
  });
});
