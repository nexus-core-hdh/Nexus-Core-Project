// Finance menu migration, Phase A: the Finance › Payable › Purchase Order and Finance › Inventory
// Management › Receipt menu entries open the existing Legacy ERP screens (Purchase Order list;
// Inventory Receipts list for receipt type 2 = Purchase Receipt), not the Finance demo screens.
// Uses the real lib/finance-erp/nav.ts (imported by relative path — the shared loader stubs the
// "@/lib/finance-erp/nav" alias for other suites) and the real flattenMenuTree.
//   Run: npm run test:finance-nav
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { describe, it } from "node:test";

register("./workspace-test-loader.mjs", import.meta.url);

const { FINANCE_ERP_NAV_GROUP, FINANCE_LEGACY_DESTINATIONS, mergeFinanceErpModule } = await import("../lib/finance-erp/nav.ts");
const { flattenMenuTree } = await import("@/lib/search/screen-index");

const APP = new URL("../app/[company]/(auth)/", import.meta.url);
const page = (route) => new URL(`${route.replace(/^\//, "")}/page.tsx`, APP);
const PO = "/legacy-erp/purchase-orders-list";
const RECEIPT = "/legacy-erp/inventory-receipts-list?receiptType=2";
const PURCHASE_INVOICE = "/legacy-erp/receipt-invoices-list?receiptType=2";

const allItems = (items) => items.flatMap((i) => [i, ...allItems(i.items ?? [])]);
const financeItem = (section, title) =>
  FINANCE_ERP_NAV_GROUP.items.find((i) => i.title === section).items.find((i) => i.title === title);

// Shape of the live GET /menu-items response (rows read from the MenuItem table): the legacy
// screens' own entries, and the backend's own small "Finance" group.
const liveMenu = () => [
  {
    title: "Legacy ERP",
    items: [
      { title: "1 - Purchase Order", href: PO },
      { title: "Inventory Receipts", href: "#", items: [{ title: "2 - Purchase Receipt", href: RECEIPT }, { title: "122 - Purchase Return", href: "/legacy-erp/inventory-receipts-list?receiptType=122" }] },
      { title: "Invoices", href: "#", items: [{ title: "2 - Purchase Receipt Invoice", href: PURCHASE_INVOICE }, { title: "120 - Wholesale Receipt Invoice", href: "/legacy-erp/receipt-invoices-list?receiptType=120" }] },
    ],
  },
  { title: "Finance", items: [{ title: "Dashboard", href: "/finance" }] },
];

describe("Finance menu → Legacy ERP screens (Phases A and B)", () => {
  it("Purchase Order opens the Legacy Purchase Order list", () => {
    assert.equal(financeItem("Payable", "Purchase Order").href, PO);
    assert.equal(FINANCE_LEGACY_DESTINATIONS.purchaseOrder, PO);
  });

  it("Receipt opens the Legacy Inventory Receipts list for receipt type 2 (Purchase Receipt)", () => {
    assert.equal(financeItem("Inventory Management", "Receipt").href, RECEIPT);
    assert.equal(FINANCE_LEGACY_DESTINATIONS.purchaseReceipt, RECEIPT);
  });

  it("Phase B: Purchase Invoice opens the Legacy Receipt Invoices list for type 2, without promising GRN matching", () => {
    const item = financeItem("Payable", "Purchase Invoice");
    assert.equal(item.href, PURCHASE_INVOICE);
    assert.equal(FINANCE_LEGACY_DESTINATIONS.purchaseInvoice, PURCHASE_INVOICE);
    const titles = allItems(FINANCE_ERP_NAV_GROUP.items).map((i) => i.title);
    assert.ok(!titles.some((t) => /GRN|Matching/i.test(t)), "no menu label promises GRN matching");
    const list = readFileSync(page("/legacy-erp/receipt-invoices-list"), "utf8");
    assert.match(list, /const receiptType = Number\(searchParams\.get\("receiptType"\)\) \|\| 2;/);
    assert.match(list, /legacyErpApi\.invoices\(receiptType\)/);
    const registry = readFileSync(new URL("../lib/workspace/registry.generated.ts", import.meta.url), "utf8");
    assert.match(registry, /path: "\/legacy-erp\/receipt-invoices-list"/);
  });

  it("Sales Invoice is unchanged (type 120 not yet confirmed as the sales workflow)", () => {
    assert.equal(financeItem("Receivable", "Sales Invoice").href, "/finance-erp/receivable/sales-invoices-list");
  });

  it("only the migrated Finance entries open Legacy ERP screens: every other entry still opens its Finance screen", () => {
    const leaves = allItems(FINANCE_ERP_NAV_GROUP.items).filter((i) => i.href && i.href !== "#");
    const legacy = leaves.filter((i) => !i.href.startsWith("/finance-erp"));
    assert.deepEqual(legacy.map((i) => [i.title, i.href]), [["Receipt", RECEIPT], ["Purchase Order", PO], ["Purchase Invoice", PURCHASE_INVOICE]]);
    for (const [section, title, href] of [
      ["Inventory Management", "Demand", "/finance-erp/inventory/demand-list"],
      ["Inventory Management", "Issuance", "/finance-erp/inventory/issuance-list"],
      ["Payable", "Vendor Bills", "/finance-erp/payable/vendor-bills-list"],
      ["Payable", "Debit Note", "/finance-erp/payable/debit-notes-list"],
      ["Receivable", "Credit Note", "/finance-erp/receivable/credit-notes-list"],
    ]) assert.equal(financeItem(section, title).href, href);
  });

  it("the target screens exist, are in the workspace registry, and the receipt list serves type 2 with the Purchase Receipt API", () => {
    assert.ok(existsSync(page("/legacy-erp/purchase-orders-list")));
    assert.ok(existsSync(page("/legacy-erp/inventory-receipts-list")));
    const registry = readFileSync(new URL("../lib/workspace/registry.generated.ts", import.meta.url), "utf8");
    assert.match(registry, /path: "\/legacy-erp\/purchase-orders-list"/);
    assert.match(registry, /path: "\/legacy-erp\/inventory-receipts-list"/);
    const list = readFileSync(page("/legacy-erp/inventory-receipts-list"), "utf8");
    assert.match(list, /const receiptType = Number\(searchParams\.get\("receiptType"\)\) \|\| 2;/);
    assert.match(list, /receiptType === 2 \? legacyErpApi\.inventoryReceipts : legacyErpApi\.receipts\(receiptType\)/);
  });

  it("the demo routes stay in place (still directly reachable)", () => {
    for (const r of ["/finance-erp/payable/purchase-orders", "/finance-erp/payable/purchase-orders-list", "/finance-erp/inventory/receipt", "/finance-erp/inventory/receipt-list",
      "/finance-erp/payable/purchase-invoices", "/finance-erp/payable/purchase-invoices-list"]) {
      assert.ok(existsSync(page(r)), r);
    }
  });

  it("merged with the live menu: one Purchase Order and one Receipt in Finance; each screen listed once in search / launcher", () => {
    const groups = mergeFinanceErpModule(liveMenu());
    const finance = groups.find((g) => g.title === "Finance");
    const financeLeaves = allItems(finance.items).filter((i) => i.href && i.href !== "#");
    assert.equal(financeLeaves.filter((i) => i.href === PO).length, 1);
    assert.equal(financeLeaves.filter((i) => i.href === RECEIPT).length, 1);
    assert.equal(financeLeaves.filter((i) => i.title === "Purchase Order" || i.title === "Receipt").length, 2);
    assert.equal(new Set(financeLeaves.map((i) => i.href)).size, financeLeaves.length, "no duplicate hrefs inside Finance");
    assert.ok(finance.items.some((i) => i.href === "/finance"), "the backend's own Finance item is kept");

    const entries = flattenMenuTree(groups);
    assert.equal(new Set(entries.map((e) => e.href)).size, entries.length, "search index has no duplicate screens");
    assert.equal(entries.filter((e) => e.href === PO).length, 1);
    assert.equal(entries.filter((e) => e.href === RECEIPT).length, 1);
    assert.equal(entries.filter((e) => e.href === PURCHASE_INVOICE).length, 1);
    assert.equal(financeLeaves.filter((i) => i.href === PURCHASE_INVOICE).length, 1);
    // The receipt-type filter is part of the href: type 122 stays a different screen entry.
    assert.ok(entries.some((e) => e.href === "/legacy-erp/inventory-receipts-list?receiptType=122"));
  });
});
