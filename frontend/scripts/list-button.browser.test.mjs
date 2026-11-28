// The standard List button (components/shared/list-button.tsx → openListTab in lib/workspace/navigate.ts)
// in a REAL browser against the REAL workspace tab store and registry (small route table, no API):
//  - not open yet → the list tab opens and becomes active;
//  - already open for the same context → re-activated with its own href, its screen NOT remounted, so
//    a typed search (standing in for filters / sorting / paging, all screen state) is kept;
//  - open for another context (another receipt type / bank) → re-pointed and opened fresh;
//  - extra params on the open list (e.g. its bankId) are kept when List names none;
//  - navigation only: no tab is marked dirty, nothing is closed.
//   Run: npm run test:list-button-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PATHS = [
  "/legacy-erp/purchase-orders", "/legacy-erp/purchase-orders-list",
  "/legacy-erp/inventory-receipts", "/legacy-erp/inventory-receipts-list",
  "/finance-erp/general-ledger/bank-account-cards", "/finance-erp/general-ledger/bank-account-cards-list",
];
const STUBS = {
  "./registry.generated": `const C = () => null;
    exports.GENERATED_WORKSPACE_MODULES = ${JSON.stringify(PATHS)}.map((path) => ({ path, Component: C }));
    exports.GENERATED_RECORD_ROUTES = [];`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({}), updateCurrentSettings: async () => ({}) };`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push(h) { (window.__pushed = window.__pushed || []).push(h); }, replace() {}, back() {} });`,
};

const browser = findBrowser();
let page;

describe("List button (openListTab) with the real workspace store", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const state = () => page.evaluate(`(() => { const s = window.__store.getState(); return { active: s.activeKey, tabs: s.tabs.map((t) => ({ key: t.key, href: t.href, dirty: !!t.dirty })) }; })()`);
  const search = (key) => page.evaluate(`document.querySelector('[data-testid="screen:${key}"] input')?.value ?? null`);
  const type = (key, v) => page.evaluate(`(() => { const i = document.querySelector('[data-testid="screen:${key}"] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const reset = (tabs, active) => page.evaluate(`window.__store.setState({ tabs: ${JSON.stringify(tabs)}, activeKey: ${JSON.stringify(active)} })`);
  const listHref = async (href) => { await page.evaluate(`window.__setListHref(${JSON.stringify(href)})`); await page.sleep(30); };
  const clickList = async () => { await page.click(`document.querySelector('[data-testid=list-button]')`); await page.sleep(50); };
  const detail = (key, href = key) => ({ key, href, dirty: false });

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "list-button.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`!!document.querySelector('[data-testid=list-button]') && !!window.__store`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });

  it("renders the standard button: List label and icon, outline, the toolbar's size", async () => {
    assert.deepEqual(await page.evaluate(`(() => { const b = document.querySelector('[data-testid=list-button]'); return [b.textContent.trim(), !!b.querySelector('svg'), b.className.includes('h-7')]; })()`), ["List", true, true]);
  });

  it("not open yet: opens the list tab and activates it", async () => {
    await reset([detail("/legacy-erp/purchase-orders?id=5")], "/legacy-erp/purchase-orders?id=5");
    await listHref("/legacy-erp/purchase-orders-list");
    await clickList();
    const s = await state();
    assert.equal(s.active, "/legacy-erp/purchase-orders-list");
    assert.deepEqual(s.tabs.map((t) => t.key), ["/legacy-erp/purchase-orders?id=5", "/legacy-erp/purchase-orders-list"]);
    assert.equal(s.tabs.every((t) => !t.dirty), true);
  });

  it("already open (same context): re-activated as it is — the list screen is not remounted, its search is kept", async () => {
    await reset([detail("/legacy-erp/purchase-orders-list"), detail("/legacy-erp/purchase-orders?id=5")], "/legacy-erp/purchase-orders-list");
    await page.sleep(30);
    await type("/legacy-erp/purchase-orders-list", "PO-1");
    await page.evaluate(`window.__store.getState().activateTab("/legacy-erp/purchase-orders?id=5")`);
    await listHref("/legacy-erp/purchase-orders-list");
    await clickList();
    const s = await state();
    assert.equal(s.active, "/legacy-erp/purchase-orders-list");
    assert.equal(s.tabs.length, 2, "no duplicate list tab");
    assert.equal(await search("/legacy-erp/purchase-orders-list"), "PO-1", "list state kept");
  });

  it("receipt type: same type keeps the list; another type re-points it (fresh list for that type)", async () => {
    const LIST = "/legacy-erp/inventory-receipts-list";
    await reset([detail(LIST, `${LIST}?receiptType=2`), detail("/legacy-erp/inventory-receipts?id=9", "/legacy-erp/inventory-receipts?id=9&receiptType=2")], "/legacy-erp/inventory-receipts?id=9");
    await page.sleep(30);
    await type(LIST, "IR-10");
    await listHref(`${LIST}?receiptType=2`);
    await clickList();
    assert.equal(await search(LIST), "IR-10", "same receipt type: kept");
    await listHref(`${LIST}?receiptType=11`);
    await clickList();
    const s = await state();
    assert.equal(s.tabs.find((t) => t.key === LIST).href, `${LIST}?receiptType=11`);
    assert.equal(await search(LIST), "", "another receipt type: opened fresh");
  });

  it("bank accounts: the open list's own bankId is kept when List names none; another bank re-points it", async () => {
    const LIST = "/finance-erp/general-ledger/bank-account-cards-list";
    await reset([detail(LIST, `${LIST}?bankId=1`)], LIST);
    await page.sleep(30);
    await type(LIST, "acc");
    await listHref(LIST);
    await clickList();
    assert.equal((await state()).tabs[0].href, `${LIST}?bankId=1`);
    assert.equal(await search(LIST), "acc");
    await listHref(`${LIST}?bankId=1`);
    await clickList();
    assert.equal(await search(LIST), "acc", "same bank: kept");
    await listHref(`${LIST}?bankId=2`);
    await clickList();
    assert.equal((await state()).tabs[0].href, `${LIST}?bankId=2`);
    assert.equal(await search(LIST), "", "another bank: fresh");
  });
});
