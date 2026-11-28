// Data layer for the dashboard's two live money cards (the other KPI cards are unchanged):
//
//  - Total Purchases → GET /dashboard/purchase-kpi (dashboard.service.ts purchaseKpi): NET purchases =
//    Purchase invoices − Purchase Return invoices, each approved AND posted (its Journal Voucher exists),
//    not cancelled / deleted, of the signed-in company, dated (its own date) in the dashboard's range;
//    amount = invoice Grand Total (VAT included). The trend compares the same-length period just before
//    the range (like the order KPI row); the sparkline is the net per equal slice of the range.
//  - Inventory Value → GET /dashboard/inventory-value (dashboard.service.ts inventoryValue): the current
//    stock value, Σ of each item's Inventory Card Stock Value (stock in hand × latest receipt price).
//    Items in stock without any priced receipt are NOT valued — the card says how many are excluded.
//
// The server returns exact decimal strings; here they are only formatted for display.

import { dashboardApi } from "@/lib/nexuscore-api";

export interface PurchaseKpi {
  total: string; // net
  purchasesTotal: string;
  returnsTotal: string;
  count: number; // purchase invoices
  returnCount: number; // purchase return invoices
  trendPct: number | null; // null = no positive prior-period net to compare with
  spark: number[];
}

export interface InventoryValueKpi {
  value: string;
  valuedItems: number;
  unpricedItems: number;
  negativeStockItems: number;
}

/** % change vs the previous period, one decimal; null without a positive baseline (never "∞%"). */
export function trendPct(current: string, previous: string): number | null {
  const prev = Number(previous);
  if (!(prev > 0)) return null;
  return Math.round(((Number(current) - prev) / prev) * 1000) / 10;
}

export async function fetchPurchaseKpi(from: Date, to: Date): Promise<PurchaseKpi> {
  const r = await dashboardApi.purchaseKpi(from, to);
  return {
    total: r.total, purchasesTotal: r.purchasesTotal, returnsTotal: r.returnsTotal, count: r.count, returnCount: r.returnCount,
    trendPct: trendPct(r.total, r.previousTotal), spark: r.spark.map(Number),
  };
}

export async function fetchInventoryValueKpi(): Promise<InventoryValueKpi> {
  const r = await dashboardApi.inventoryValue();
  return { value: r.value, valuedItems: r.valuedItems, unpricedItems: r.unpricedItems, negativeStockItems: r.negativeStockItems };
}

/** "PKR 18.42M" / "PKR 2.26M" / "PKR 950.5K" / "PKR 640" — the cards' compact style. */
export function formatPkrCompact(amount: string | number): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  const units: Array<[number, string]> = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [size, suffix] of units) {
    if (abs >= size) return `PKR ${sign}${(abs / size).toLocaleString("en-US", { maximumFractionDigits: 2 })}${suffix}`;
  }
  return `PKR ${sign}${abs.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** Full amount for the tooltip: "PKR 2,262,358.24". */
export function formatPkr(amount: string | number): string {
  const n = Number(amount);
  return Number.isFinite(n) ? `PKR ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—";
}
