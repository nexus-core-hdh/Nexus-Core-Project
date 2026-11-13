// Receipt document totals for the invoice-style Receipt Invoice screens (receipt-invoices/page.tsx),
// over the receipt line grid's lines (inventory-receipt-line-grid.tsx). Subtotal / VAT / Grand Total
// are the sums of each line's base / VAT / gross by the shared VAT rule (lib/legacy-erp/vat.ts —
// the browser twin of the server's vat-calc.ts), rounded per line to the posting precision, so they
// agree with the invoice header the server stores and with the Journal Voucher. VAT is never taken
// as Grand − Subtotal: an Inclusive line's amount already contains its VAT.

import { vatTotals, POSTING_DEFAULT_DECIMALS } from "./vat";

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export interface ReceiptTotals {
  /** Lines on the document (the grid's blank starter row excluded). */
  items: number;
  totalQuantity: number;
  totalGrossQuantity: number;
  subTotal: number;
  vatTotal: number;
  grandTotal: number;
}

export interface ReceiptTotalsLine {
  quantity: unknown; grossQuantity: unknown;
  /** Unit price (the grid's Price column). */
  price: unknown;
  vatRate: unknown; vatIncluded: unknown;
}

export function receiptTotals(lines: ReceiptTotalsLine[], decimals: number = POSTING_DEFAULT_DECIMALS): ReceiptTotals {
  let totalQuantity = 0, totalGrossQuantity = 0;
  for (const l of lines) {
    totalQuantity += num(l.quantity);
    totalGrossQuantity += num(l.grossQuantity);
  }
  const t = vatTotals(lines.map((l) => ({ quantity: l.quantity, grossQuantity: l.grossQuantity, unitPrice: l.price, vatRate: l.vatRate, vatIncluded: l.vatIncluded })), decimals);
  return { items: lines.length, totalQuantity, totalGrossQuantity, subTotal: t.subTotal, vatTotal: t.vatTotal, grandTotal: t.grandTotal };
}

export const EMPTY_RECEIPT_TOTALS: ReceiptTotals = { items: 0, totalQuantity: 0, totalGrossQuantity: 0, subTotal: 0, vatTotal: 0, grandTotal: 0 };
