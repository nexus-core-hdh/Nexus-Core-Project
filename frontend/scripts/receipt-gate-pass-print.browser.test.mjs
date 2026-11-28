// Inventory Receipt → right-click / ⋮ → Print → Inward or Outward Gate Pass, in a REAL browser (headless
// Chrome/Edge; see browser-harness.mjs). Mounts the screen's own page.tsx (shared by every receipt type)
// against an in-memory API. The pass is chosen by the receipt type's DIRECTION (receipt-types.ts, the
// backend's DIRECTION_CLASS) — never by the record: Outside Process Receive (11) → Inward Gate Pass,
// Outside Process Sent (134) → Outward Gate Pass, every other inward / outward type likewise, and a type
// that is neither keeps the unchanged placeholder Print. Clicking the entry opens THAT receipt's report
// (the company's Manage Reports report on the matching data source) straight away — no receipt number
// typed, no mapping. The report data itself is tested in nexuscore-backend test/inward-gate-pass.
//   Run: node --test scripts/receipt-gate-pass-print.browser.test.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { bundle, findBrowser, openPage } from "./browser-harness.mjs";

const FRONTEND = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const receipt = (id, type, no) => ({ id, receiptType: type, receiptNo: no, receiptDate: "2026-11-20", currentAccountId: null, inWarehouseId: null, isApproved: 0, lines: 2 });
// One receipt per type: [id, receiptType, receiptNo].
const RECEIPTS = [
  [11, 11, "OPR-11"], [134, 134, "OPS-134"], [2, 2, "IR-5"], [133, 133, "OSR-1"],
  [122, 122, "PRN-1"], [12, 12, "OPT-1"], [140, 140, "MS-1"], [17, 17, "WT-1"], [16, 16, "CS-1"],
];
const DB = {
  receipts: Object.fromEntries(RECEIPTS.map(([id, t, no]) => [id, receipt(id, t, no)])),
  reports: [
    { id: "rep-order-form", name: "Order Form", dataSource: "work-order-order-form" },
    { id: "rep-inward", name: "Inward Gate Pass", dataSource: "inward-gate-pass" },
    { id: "rep-outward", name: "Outward Gate Pass", dataSource: "outward-gate-pass" },
  ],
};

const STUBS = {
  "@/lib/nexuscore-api": `
    const db = () => window.__db;
    const out = (v) => new Promise((r) => setTimeout(() => r(JSON.parse(JSON.stringify(v))), 5));
    const fail = (status, message) => Promise.reject(Object.assign(new Error(message), { status }));
    const log = (c) => (window.__calls = window.__calls || []).push(c);
    const client = () => ({
      get: (id) => out(db().receipts[id]),
      getByReceiptNo: () => fail(404, "not found"),
      previewNextReceiptNo: () => out({ receiptNo: "NEW-1" }),
      update: (id, d) => out(Object.assign(db().receipts[id], d)),
      create: () => fail(400, "not used"),
      delete: () => out({}),
      getApprovalStatus: () => out(null),
      approve: () => out({}), unapprove: () => out({}), reject: () => out({}), submitForApproval: () => out({}),
      getRelatedReceipts: () => out([]),
    });
    exports.legacyErpApi = {
      inventoryReceipts: client(),
      receipts: () => client(),
      accounts: { get: async () => null, list: async () => [] },
      warehouses: { get: async () => null, list: async () => [] },
      orders: () => ({ listPending: async () => [] }),
      invoices: (type) => ({
        createFromReceipt: (receiptId) => {
          log(["createFromReceipt", type, receiptId]);
          const r = db().receipts[receiptId];
          if (!r || r.receiptType !== type) return fail(400, "Receipt is not of this type");
          if (!r.lines) return fail(400, "Receipt " + r.receiptNo + " has no lines — add at least one line before creating its invoice.");
          const existing = db().invoices[receiptId];
          if (existing) return out({ created: false, receiptType: type, invoice: existing });
          const inv = { id: db().nextInvoice++, receiptNo: "INV" + type + "-0000000" + receiptId, inventoryReceiptId: receiptId };
          db().invoices[receiptId] = inv;
          return out({ created: true, receiptType: type, invoice: inv });
        },
      }),
    };
    exports.approvalConfigApi = { list: async () => [] };
    // The report pieces open-document-report.ts uses (shapes as in lib/nexuscore-api.ts).
    exports.GATE_PASS_REPORT = { dataSource: "inward-gate-pass", receiptField: "receiptId" };
    exports.OUTWARD_GATE_PASS_REPORT = { dataSource: "outward-gate-pass", receiptField: "receiptId" };
    exports.REPORT_MODULE_UI = { "legacy-erp": { label: "Legacy ERP", basePath: "/legacy-erp/reports" } };
    exports.reportBuilderApiFor = () => ({ list: () => { log(["reports.list"]); return out(db().reports); } });
    exports.fetchAllPages = async () => [];
  `,
  "./_components/inventory-receipt-line-grid": `
    const React = require("react");
    exports.InventoryReceiptLineGrid = React.forwardRef(function Grid(props, ref) {
      React.useImperativeHandle(ref, () => ({ validateUdf: () => true, saveUdf: async () => {}, commitDrafts: async () => {}, getImportedOrderReceiptItemIds: () => [], getImportedPurchaseReceiptItemIds: () => [], clearRelatedImportedLines: async () => ({}) }));
      return React.createElement("div", { id: "line-grid", style: { height: 120 } }, "lines");
    });
  `,
  "./_components/pending-orders-dialog": `exports.PendingOrdersDialog = () => null;`,
  "./_components/related-receipt-import-dialog": `exports.RelatedReceiptImportDialog = () => null;`,
  "./_components/customized-fields-tab": `exports.CustomizedFieldsTab = () => null;`,
  "@/components/legacy-erp/attachments-tab": `exports.AttachmentsTab = () => null;`,
  "@/components/legacy-erp/master-autocomplete-field": `exports.MasterAutocompleteField = () => null;`,
  "@/lib/app-navigation": `exports.useRouter = () => ({ push() {}, replace() {}, back() {} }); exports.usePathname = () => "/legacy-erp/inventory-receipts";`,
  "@/lib/workspace/navigate": `exports.navigateOrOpenTab = (_router, href) => (window.__nav = window.__nav || []).push(href);`,
  "@/hooks/use-workspace-search-params": `exports.useWorkspaceSearchParams = () => { const p = window.__params || {}; return { get: (k) => (p[k] ?? null) }; };`,
  "@/hooks/use-workspace-dirty": `exports.useWorkspaceDirty = () => {};`,
  "@/hooks/use-workspace-tab-title": `exports.useWorkspaceTabTitle = () => {}; exports.useWorkspaceRecordLabel = () => {};`,
  "@/hooks/use-workspace-record-id": `exports.useWorkspaceRecordId = () => {};`,
  "@/hooks/legacy-erp/use-draft-form": `exports.useDraftForm = () => ({ clearDraft: () => {} });`,
  "@/hooks/use-decimal-parameters": `const api = { round: (v) => Number(v), format: (v) => String(v), ensureLoaded: () => {}, refresh: () => {}, loaded: true, loading: false };
    exports.useDecimalParameters = () => api;`,
  "@/lib/api": `exports.settingsApi = { getCurrentSettings: async () => ({}), updateCurrentSettings: async () => ({}) };`,
  sonner: `const t = (kind) => (m) => (window.__toasts = window.__toasts || []).push([kind, String(m)]);
    const toast = Object.assign(t("default"), { success: t("success"), error: t("error"), info: t("info"), warning: t("warning"), message: t("message") });
    exports.toast = toast; exports.Toaster = () => null;`,
};

const browser = findBrowser();
let page;

describe("Inventory Receipt: Print → Inward / Outward Gate Pass by the receipt type's direction (real browser)", { skip: browser ? false : "no Chrome/Edge found — set CHROME_PATH" }, () => {
  before(async () => {
    const js = bundle(path.join(FRONTEND, "scripts", "fixtures", "inventory-receipt.harness.tsx"), { stubs: STUBS });
    page = await openPage(`<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__db = ${JSON.stringify(DB)}; window.__params = { id: "11", mode: "edit" };</script><script>${js.replace(/<\/script/g, "<\\/script")}</script></body>`);
    await page.waitFor(`typeof window.__open === 'function' && !!document.querySelector('#line-grid')`, { timeout: 20000, label: "the receipt screen mounted" });
  });
  after(async () => {
    if (page) {
      if (page.consoleErrors.length) console.log("page errors:", page.consoleErrors);
      await page.close();
    }
  });

  // Opened as the receipt lists open it: ?id=…&receiptType=… (Purchase Receipt without receiptType).
  const open = async (id) => {
    await page.evaluate(`window.__open(${JSON.stringify({ id: String(id), mode: "edit", ...(DB.receipts[id].receiptType === 2 ? {} : { receiptType: String(DB.receipts[id].receiptType) }) })}); window.__nav = []; window.__toasts = []; window.__calls = [];`);
    await page.sleep(80);
    await page.waitFor(`!!document.querySelector('#line-grid')`, { label: "receipt loaded" });
    await page.sleep(150);
  };
  /** Right-click the receipt; the top-level menu labels in order. */
  const menu = async () => {
    await page.press("Escape");
    await page.click(`document.querySelector('#line-grid')`, { button: "right" });
    await page.waitFor(`document.querySelectorAll('[role=menuitem]').length > 0`, { label: "context menu open" });
    return page.evaluate(`[...document.querySelectorAll('[role=menu] > [role=menuitem]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`);
  };
  const item = (label) => `[...document.querySelectorAll('[role=menuitem]')].find((e) => e.textContent.trim() === ${JSON.stringify(label)})`;
  /** Opens Print's submenu; its entries' labels (none when Print has no submenu). */
  const printSubmenu = async () => {
    await page.click(item("Print"));
    await page.sleep(300);
    return page.evaluate(`[...document.querySelectorAll('[role=menu]')].slice(1).flatMap((m) => [...m.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim()))`);
  };
  const clickAndSettle = async (label) => {
    await page.click(item(label));
    await page.waitFor(`(window.__nav || []).length > 0 || (window.__toasts || []).some((t) => t[0] === 'error')`, { label: `${label} opened` });
  };
  const reportHref = (reportId, receiptId, receiptNo) =>
    `/legacy-erp/reports/view?${new URLSearchParams({ id: reportId, "p.receiptId": String(receiptId), "pl.receiptId": receiptNo })}`;

  it("reference receipt type 11 (Outside Process Receive — inward): Print → Inward Gate Pass opens THIS receipt's Inward Gate Pass", async () => {
    await open(11);
    const items = await menu();
    assert.equal(items.filter((l) => l === "Print").length, 1, "one Print entry");
    assert.deepEqual(await printSubmenu(), ["Inward Gate Pass"], "no Outward Gate Pass on an inward receipt");
    await clickAndSettle("Inward Gate Pass");
    assert.deepEqual(await page.evaluate(`window.__nav`), [reportHref("rep-inward", 11, "OPR-11")]);
    assert.deepEqual(await page.evaluate(`window.__toasts`), []);
  });

  it("reference receipt type 134 (Outside Process Sent — outward): Print → Outward Gate Pass opens THIS receipt's Outward Gate Pass (never the inward one)", async () => {
    await open(134);
    const items = await menu();
    assert.equal(items.filter((l) => l === "Print").length, 1, "one Print entry");
    assert.deepEqual(await printSubmenu(), ["Outward Gate Pass"], "no Inward Gate Pass on an outward receipt");
    await clickAndSettle("Outward Gate Pass");
    assert.deepEqual(await page.evaluate(`window.__nav`), [reportHref("rep-outward", 134, "OPS-134")]);
  });

  it("every other receipt type gets the pass of its direction: Purchase Receipt / Outside Process Sent Return → Inward; Purchase Return / Outside Process Return / Manufacture Send → Outward", async () => {
    for (const [id, expected, no] of [[2, "Inward Gate Pass", "IR-5"], [133, "Inward Gate Pass", "OSR-1"], [122, "Outward Gate Pass", "PRN-1"], [12, "Outward Gate Pass", "OPT-1"], [140, "Outward Gate Pass", "MS-1"]]) {
      await open(id);
      await menu();
      assert.deepEqual(await printSubmenu(), [expected], `receipt type ${id}`);
      await clickAndSettle(expected);
      assert.deepEqual(await page.evaluate(`window.__nav`), [reportHref(expected === "Inward Gate Pass" ? "rep-inward" : "rep-outward", id, no)], `receipt type ${id}`);
    }
  });

  it("a type that is neither (Warehouse Transfer, Counting Stock) keeps the unchanged placeholder Print — no gate pass offered", async () => {
    for (const id of [17, 16]) {
      await open(id);
      const items = await menu();
      assert.equal(items.filter((l) => l === "Print").length, 1, `type ${id}: the placeholder Print`);
      assert.deepEqual(await printSubmenu(), [], `type ${id}: no gate pass entries`);
      assert.deepEqual(await page.evaluate(`window.__nav`), []);
    }
    await page.press("Escape");
  });

  it("the rest of the menu is unchanged around Print: one Print in its usual place (Pending Orders only where it always was — Purchase Receipt / Outside Process Receive)", async () => {
    await open(11);
    assert.deepEqual(await menu(), ["Save", "Print", "Close Order", "Open Order", "Pending Orders", "Create Invoice", "Delete"]);
    await open(134);
    assert.deepEqual(await menu(), ["Save", "Print", "Close Order", "Open Order", "Create Invoice", "Delete"]);
    await page.press("Escape");
  });

  it("no Outward Gate Pass report set up for the company: a clear message, nothing opened", async () => {
    await page.evaluate(`window.__db.reports = window.__db.reports.filter((r) => r.dataSource !== "outward-gate-pass")`);
    try {
      await open(134);
      await menu();
      await printSubmenu();
      await clickAndSettle("Outward Gate Pass");
      assert.deepEqual(await page.evaluate(`window.__nav`), []);
      assert.match((await page.evaluate(`window.__toasts`))[0][1], /No Outward Gate Pass report is set up yet .*Inventory Receipt — Outward Gate Pass/);
    } finally {
      await page.evaluate(`window.__db.reports = ${JSON.stringify(DB.reports)}`);
    }
  });
});
