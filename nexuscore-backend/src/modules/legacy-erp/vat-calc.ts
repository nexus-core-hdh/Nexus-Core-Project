// VAT line calculation — the ONE server-side rule, used by the invoice Journal Voucher
// (invoice-journal.service.ts), the invoice's own line values (invoice-line.service.ts) and the
// invoice header totals (invoice.service.ts totalsFor). The browser mirrors it exactly in
// frontend/lib/legacy-erp/vat.ts (same rounding, same order), so what a screen shows is what posts.
// Kept free of service imports so every service can use it without circular imports.

export interface InvoiceLineInput {
  quantity: unknown; grossQuantity: unknown; unitPrice: unknown; vatRate: unknown; vatIncluded: unknown;
}
export interface InvoiceLineAmounts {
  /** As the receipt grid computes them (inventory-receipt-line-grid.tsx recalc): compared with the stored ItemTotal / NetItemTotal. */
  itemTotal: number; netItemTotal: number;
  /** Posting amounts in units of 10^-decimals (integers): base (net of VAT) + vat = gross, exactly. */
  base: number; vat: number; gross: number;
}

export const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** Standard (half-up) rounding to `decimals`, as integer units; EPSILON guards binary noise (1.005 → 101). */
export const toUnits = (v: number, decimals: number) => Math.round((v + Math.sign(v) * Number.EPSILON) * 10 ** decimals);
export const unitsToText = (u: number, decimals: number) => (u / 10 ** decimals).toFixed(decimals);

/**
 * Line amounts. Quantity basis = Gross Quantity when > 0, else Quantity (the receipt grid's rule);
 * amount = quantity × unit price. A blank / zero rate means no VAT (it does NOT mean "exempt" —
 * there is no tax-code concept; that is a separate tax decision).
 *  - Exclusive: base = amount; VAT = base × rate / 100; gross = base + VAT.
 *  - Inclusive: the amount already contains VAT — gross = amount; VAT = gross × rate / (100 + rate);
 *    base = gross − VAT.
 * Rounded per line to `decimals` (standard rounding); base + VAT always equals gross exactly.
 */
export function computeInvoiceLine(l: InvoiceLineInput, decimals: number): InvoiceLineAmounts {
  const qty = num(l.grossQuantity) > 0 ? num(l.grossQuantity) : num(l.quantity);
  const itemTotal = qty * num(l.unitPrice);
  const rate = num(l.vatRate);
  const inclusive = Number(l.vatIncluded) === 1;
  const netItemTotal = inclusive ? itemTotal : itemTotal + itemTotal * (rate / 100);
  if (inclusive) {
    const gross = toUnits(itemTotal, decimals);
    const vat = rate ? toUnits((itemTotal * rate) / (100 + rate), decimals) : 0;
    return { itemTotal, netItemTotal, base: gross - vat, vat, gross };
  }
  const base = toUnits(itemTotal, decimals);
  const vat = toUnits(itemTotal * (rate / 100), decimals);
  return { itemTotal, netItemTotal, base, vat, gross: base + vat };
}

/** Document totals from its lines: Σ base, Σ VAT, Σ gross of the per-line rounded amounts, as numbers. */
export function documentVatTotals(lines: InvoiceLineInput[], decimals: number) {
  let base = 0, vat = 0, gross = 0;
  for (const l of lines) {
    const a = computeInvoiceLine(l, decimals);
    base += a.base; vat += a.vat; gross += a.gross;
  }
  const f = 10 ** decimals;
  return { subTotal: base / f, vatAmount: vat / f, grandTotal: gross / f, lines: lines.length };
}
