// VAT line calculation — the browser twin of nexuscore-backend/src/modules/legacy-erp/vat-calc.ts
// (computeInvoiceLine). Same order, same rounding, so a line's VAT shown on screen is exactly what
// the invoice header stores and the Journal Voucher posts. Change both together.
//  - Exclusive: base = amount; VAT = base × rate / 100; gross = base + VAT.
//  - Inclusive: gross = amount; VAT = gross × rate / (100 + rate); base = gross − VAT.
//  amount = (Gross Quantity when > 0, else Quantity) × unit price.
// Rounded per line to the posting precision: Decimal Parameters "amount" when configured, else 4
// (the server's amountDecimals). Standard half-up rounding on integer units, no float accumulation.
// A blank / 0 rate means no VAT — it does not mean "exempt" (no tax-code concept exists).

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const toUnits = (v: number, decimals: number) => Math.round((v + Math.sign(v) * Number.EPSILON) * 10 ** decimals);

/** The posting precision the server uses (amount-precision.ts amountDecimals): configured "amount", else 4. */
export const POSTING_DEFAULT_DECIMALS = 4;

export interface VatLineInput {
  quantity: unknown; grossQuantity: unknown; unitPrice: unknown; vatRate: unknown; vatIncluded: unknown;
}

/** Amounts in integer units of 10^-decimals: base + vat = gross exactly. */
export function vatLineUnits(l: VatLineInput, decimals: number) {
  const qty = num(l.grossQuantity) > 0 ? num(l.grossQuantity) : num(l.quantity);
  const amount = qty * num(l.unitPrice);
  const rate = num(l.vatRate);
  if (Number(l.vatIncluded) === 1) {
    const gross = toUnits(amount, decimals);
    const vat = rate ? toUnits((amount * rate) / (100 + rate), decimals) : 0;
    return { base: gross - vat, vat, gross };
  }
  const base = toUnits(amount, decimals);
  const vat = toUnits(amount * (rate / 100), decimals);
  return { base, vat, gross: base + vat };
}

/** One line's base / VAT / gross as numbers. */
export function vatLine(l: VatLineInput, decimals: number) {
  const u = vatLineUnits(l, decimals);
  const f = 10 ** decimals;
  return { base: u.base / f, vat: u.vat / f, gross: u.gross / f };
}

/** Document totals: Σ of the per-line rounded base, VAT and gross (never Grand − Subtotal). */
export function vatTotals(lines: VatLineInput[], decimals: number) {
  let base = 0, vat = 0, gross = 0;
  for (const l of lines) {
    const u = vatLineUnits(l, decimals);
    base += u.base; vat += u.vat; gross += u.gross;
  }
  const f = 10 ** decimals;
  return { subTotal: base / f, vatTotal: vat / f, grandTotal: gross / f };
}

/** Receipt types whose NEW manually entered lines take the company default VAT: Purchase Receipt (2),
 *  Purchase Return (122), Service Purchase (22), Service Purchase Return (139), Wholesale (120) and
 *  Return Wholesale (3). Every other type (internal stock movements, outside-process, manufacture,
 *  special purpose, counting, transfers) keeps starting with no VAT. */
export const VAT_DEFAULT_RECEIPT_TYPES: readonly number[] = [2, 122, 22, 139, 120, 3];
export const receiptTypeTakesVatDefaults = (receiptType: number) => VAT_DEFAULT_RECEIPT_TYPES.includes(Number(receiptType));
