// Purchase Order approval lock + List button in a REAL browser (headless Chrome/Edge; see
// browser-harness.mjs). Mounts the real Purchase Order screen against an in-memory API. Checks: an
// order outside approval is editable with no approval badge (unchanged); Pending Approval and Approved
// orders are read-only ("Locked", no Save, no Delete, inputs disabled) with Approve / Reject only while
// pending and Unapprove only when approved; Unapprove calls the server and reopens the order as Draft;
// a Rejected order is editable and Save resubmits it; List opens the Purchase Orders list without any
// write. The server-side rules are covered by nexuscore-backend `npm run test:po-approval`.
//   Run: npm run test:po-approval-browser
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PO = { id: 5, receiptNo: "PO-10", receiptDate: "2026-09-24", documentNo: "", currentAccountId: 3, warehouseId: 4, isApproved: 0 };

const STUBS = {
  "@/lib/nexuscore-api": `
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const log = (c) => (window.__calls = window.__calls || []).push(c);
    const anything = () => new Proxy(function () { return Promise.resolve([]); }, { get: (t, k) => (k === "then" ? undefined : anything()) });
    const loose = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : typeof k === "string" ? anything() : undefined) });
    const db = () => window.__db;
    const status = () => (db().status ? { status: db().status, remarks: null } : null);
    exports.legacyErpApi = loose({
      purchaseOrders: loose({
        get: () => out(db().po),
        getApprovalStatus: () => out(status()),
        listItems: () => out([]),
        listExplanations: () => out([]),
        getRelatedReceipts: () => out([]),
        update: (id, d) => { log(["update", id, d]); return out({ ...db().po, ...d }); },
        create: (d) => { log(["create", d]); return out(db().po); },
        delete: (id) => { log(["delete", id]); return out({}); },
        submitForApproval: (id) => { log(["submit", id]); db().status = "pending_approval"; return out(status()); },
        approve: (id) => { log(["approve", id]); db().status = "approved"; return out({ ...db().po, isApproved: 1 }); },
        reject: (id, r) => { log(["reject", id, r]); db().status = "rejected"; return out({ ...db().po }); },
        unapprove: (id) => { log(["unapprove", id]); db().status = "draft"; return out({ ...db().po, isApproved: 0 }); },
      }),
      accounts: loose({ get: () => out({ id: 3, currentAccountCode: "CS-002", currentAccountName: "Test Account B" }) }),
      warehouses: loose({ get: () => out({ id: 4, warehouseCode: "W1", warehouseName: "finish fabric store" }) }),
      glVatAccounts: loose({ get: () => out({}) }),
    });
    exports.approvalConfigApi = { list: () => out(db().required ? [{ screenKey: "/legacy-erp/purchase-orders-list", approvalRequired: true }] : []) };
    exports.plmApi = loose({});
    exports.customFieldsApi = loose({});
    exports.fetchAllPages = async () => [];
  `,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({ tablePreferences: {} }), updateCurrentSettings: async () => ({}) };
    exports.customFieldsApi = new Proxy({}, { get: () => async () => [] });`,
  "@/lib/auth": `exports.getCurrentUser = () => ({ id: "u1", name: "Tester" }); exports.getAuthToken = () => "t";`,
  "@/hooks/use-grid-udf": `exports.isUdfColumnKey = () => false;
    exports.useGridUdf = () => ({ fields: [], columnDefs: [], fieldForColumn: () => undefined, valueOf: () => undefined, setValue() {}, isMissing: () => false, dirty: false, validate: () => true, save: async () => true });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Math.round(Number(v) * 1e4) / 1e4, format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/hooks/use-master-lookup-field": `exports.useMasterLookupField = () => ({ openFullScreen: () => {} });`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = (d) => { window.__dirty = d; };`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/purchase-orders";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_r, href) => (window.__nav = window.__nav || []).push(href);
    exports.openListTab = (_r, href) => (window.__nav = window.__nav || []).push("list:" + href);`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    const toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") });
    exports.toast = toast; exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Purchase Order approval lock and List button in a real browser", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  const calls = (k) => page.evaluate(`(window.__calls || []).filter((c) => c[0] === ${JSON.stringify(k)})`);
  const btn = (label) => `[...document.querySelectorAll('#screen button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const has = (label) => page.evaluate(`!!(${btn(label)})`);
  const text = () => page.evaluate(`document.querySelector('#screen').textContent`);
  // The General tab's outer fieldset (disabled = read-only). Its inner Receipt No fieldset is always
  // disabled for a saved order, by design, so only the first (outer) one is checked.
  const dateDisabled = () => page.evaluate(`!!document.querySelector('#screen fieldset')?.disabled`);
  const open = async (db) => {
    const gen = await page.evaluate(`window.__db = ${JSON.stringify({ po: PO, ...db })}; window.__calls = []; window.__toasts = []; window.__nav = []; window.__open({ id: "5", mode: "edit" })`);
    await page.waitFor(`document.querySelector('#screen').dataset.gen === '${gen}' && /Purchase Order PO-10/.test(document.querySelector('#screen h1')?.textContent || '')`, { timeout: 15000, label: "PO loaded" });
    await page.sleep(150); // approval config + status requests settle
  };

  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "po-approval.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = {};</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function'`, { timeout: 20000, label: "harness mounted" });
  });
  after(async () => { if (page) { if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors); await page.close(); } });

  it("outside approval (not configured, never submitted): editable, no approval badge or lock — unchanged; List opens the list, writes nothing", async () => {
    await open({ required: false, status: null });
    assert.equal(await has("Save"), true);
    assert.equal(await has("Unapprove"), false);
    assert.doesNotMatch(await text(), /Pending Approval|Locked|Draft/);
    assert.equal(await dateDisabled(), false);
    // The List button sits before New in the toolbar.
    const order = await page.evaluate(`[...document.querySelectorAll('#screen button')].map((b) => b.textContent.trim()).filter((t) => t === 'List' || t === 'New')`);
    assert.deepEqual(order, ["List", "New"]);
    await page.click(btn("List"));
    assert.deepEqual(await page.evaluate(`window.__nav`), ["list:/legacy-erp/purchase-orders-list"]);
    assert.deepEqual([...(await calls("update")), ...(await calls("create")), ...(await calls("approve")), ...(await calls("submit"))], []);
  });

  it("Pending Approval: locked — no Save, inputs disabled, Approve + Reject offered, no Unapprove", async () => {
    await open({ required: true, status: "pending_approval" });
    await page.waitFor(`/Pending Approval/.test(document.querySelector('#screen').textContent)`, { label: "pending badge" });
    assert.match(await page.evaluate(`document.querySelector('[data-testid=po-lock-badge]')?.textContent ?? ''`), /Locked/);
    assert.equal(await has("Save"), false);
    assert.equal(await has("Approve"), true);
    assert.equal(await has("Reject"), true);
    assert.equal(await has("Unapprove"), false);
    assert.equal(await dateDisabled(), true);
    assert.equal(await page.evaluate(`window.__dirty`), false);
  });

  it("Approved: locked; Unapprove (only action) reopens it as Draft — editable, Save resubmits", async () => {
    await open({ required: true, status: "approved" });
    await page.waitFor(`!!document.querySelector('[data-testid=po-unapprove]')`, { label: "unapprove offered" });
    assert.match(await text(), /Approved/);
    assert.equal(await has("Save"), false);
    assert.equal(await has("Approve"), false);
    assert.equal(await dateDisabled(), true);
    await page.click(`document.querySelector('[data-testid=po-unapprove]')`);
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'unapprove') && !!(${btn("Save")})`, { label: "reopened" });
    assert.deepEqual(await calls("unapprove"), [["unapprove", 5]]);
    assert.equal(await page.evaluate(`!!document.querySelector('[data-testid=po-lock-badge]')`), false, "no longer locked");
    assert.match(await text(), /Draft/);
    assert.equal(await dateDisabled(), false);
    await page.click(btn("Save"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'submit')`, { label: "resubmitted" });
    assert.equal((await calls("update")).length, 1);
    await page.waitFor(`/Pending Approval/.test(document.querySelector('#screen').textContent) && !(${btn("Save")})`, { label: "locked again" });
  });

  it("Rejected: editable (Save offered, inputs enabled, no Approve/Unapprove); Save resubmits", async () => {
    await open({ required: true, status: "rejected" });
    await page.waitFor(`/Rejected/.test(document.querySelector('#screen').textContent)`, { label: "rejected badge" });
    assert.equal(await has("Save"), true);
    assert.equal(await has("Approve"), false);
    assert.equal(await has("Unapprove"), false);
    assert.equal(await dateDisabled(), false);
    await page.click(btn("Save"));
    await page.waitFor(`(window.__calls || []).some((c) => c[0] === 'submit')`, { label: "resubmitted" });
  });
});
