// VAT rules (no browser, no database): which receipt types take the company default VAT, which
// screens pass the default to their grid, and exact-halfway rounding of lib/legacy-erp/vat.ts (the
// browser twin of the server's vat-calc.ts; nexuscore-backend's invoice-journal suite checks the
// server gives the same results).
//   Run: npm run test:vat-rules
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { describe, it } from "node:test";

register("./workspace-test-loader.mjs", import.meta.url);

const { VAT_DEFAULT_RECEIPT_TYPES, receiptTypeTakesVatDefaults, vatLine } = await import("../lib/legacy-erp/vat.ts");
const { RECEIPT_TYPES } = await import("../lib/legacy-erp/receipt-types.ts");
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("which documents take the company default VAT", () => {
  it("exactly the six purchase / sale receipt types", () => {
    assert.deepEqual([...VAT_DEFAULT_RECEIPT_TYPES].sort((a, b) => a - b), [2, 3, 22, 120, 122, 139]);
    const taking = RECEIPT_TYPES.filter((t) => receiptTypeTakesVatDefaults(t.receiptType)).map((t) => t.label).sort();
    assert.deepEqual(taking, ["Purchase Receipt", "Purchase Return", "Return Wholesale Receipt", "Service Purchase Receipt", "Service Purchase Return Receipt", "Wholesale Receipt"]);
  });

  it("internal stock movements and outside-process / manufacture / special-purpose types don't", () => {
    for (const t of [16, 101, 17, 11, 12, 134, 133, 140, 40, 10, 132, 18]) assert.equal(receiptTypeTakesVatDefaults(t), false, `type ${t}`);
    assert.equal(RECEIPT_TYPES.filter((t) => !receiptTypeTakesVatDefaults(t.receiptType)).length, RECEIPT_TYPES.length - 6);
  });

  it("screens: receipts pass the default only through that rule; Purchase Orders pass it; Subcontract Orders and invoices don't", () => {
    const receipt = src("app/[company]/(auth)/legacy-erp/inventory-receipts/page.tsx");
    assert.match(receipt, /if \(!receiptTypeTakesVatDefaults\(receiptType\)\) \{ setVatDefaults\(null\); return; \}/);
    assert.match(receipt, /<InventoryReceiptLineGrid[^>]*vatDefaults=\{vatDefaults\}/);
    assert.match(src("app/[company]/(auth)/legacy-erp/purchase-orders/page.tsx"), /<PurchaseOrderLineGrid[^>]*vatDefaults=\{vatDefaults\}/);
    assert.doesNotMatch(src("app/[company]/(auth)/legacy-erp/subcontract-orders/page.tsx"), /vatDefaults/);
    assert.doesNotMatch(src("app/[company]/(auth)/legacy-erp/receipt-invoices/page.tsx"), /vatDefaults/);
  });
});

describe("exact-halfway rounding (standard half-up, per line)", () => {
  const line = (amount, rate, inclusive, decimals) => vatLine({ quantity: 1, grossQuantity: null, unitPrice: amount, vatRate: rate, vatIncluded: inclusive }, decimals);
  it("Inclusive: VAT is rounded first (half-up), base = gross − VAT", () => {
    // 0.75 at 100% Inclusive: VAT = 0.375 exactly → 0.38 at 2 decimals; base 0.37.
    assert.deepEqual(line(0.75, 100, 1, 2), { base: 0.37, vat: 0.38, gross: 0.75 });
    // 3 at 100% Inclusive, 0 decimals: VAT = 1.5 → 2; base 1.
    assert.deepEqual(line(3, 100, 1, 0), { base: 1, vat: 2, gross: 3 });
  });
  it("Exclusive: VAT = base × rate, half-up", () => {
    // 0.5 at 25% Exclusive: VAT = 0.125 exactly → 0.13 at 2 decimals.
    assert.deepEqual(line(0.5, 25, 0, 2), { base: 0.5, vat: 0.13, gross: 0.63 });
  });
});
