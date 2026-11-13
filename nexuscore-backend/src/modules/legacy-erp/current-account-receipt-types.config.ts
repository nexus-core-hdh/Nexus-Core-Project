// Current Account Receipt types (FI_Receipt.ReceiptType — a plain smallint: no lookup table, FK or
// CHECK in the schema).
//
// SOURCE: the legacy ERP's Current Account Receipts List type picker (screenshot supplied with the
// requirement), "<id>-<label>" copied exactly. The picker list was cut off after 40 in the screenshot,
// so any later legacy types are not listed until they are confirmed. Nothing here posts anything.
//
// Amount side, from the legacy screens only:
//  - 1 Cash Payment: the entry screen shows Debit / Forex Debit and no Credit column (verified, screenshot 3).
//  - 2 Cash Collection: Credit-only — INFERRED from the legacy Column Definitions screenshot (Credit /
//    Forex Credit / Tran.Forex Credit, no Debit) opened from the list with 2-Cash Collection selected.
//  - every other type: unverified, so both Debit and Credit stay open.
export interface CurrentAccountReceiptTypeConfig {
  receiptType: number;
  label: string;
  amountSide: 'debit' | 'credit' | 'both';
}

export const CURRENT_ACCOUNT_RECEIPT_TYPES: CurrentAccountReceiptTypeConfig[] = [
  { receiptType: 1, label: 'Cash Payment', amountSide: 'debit' },
  { receiptType: 2, label: 'Cash Collection', amountSide: 'credit' },
  { receiptType: 3, label: 'Debit Note', amountSide: 'both' },
  { receiptType: 4, label: 'Credit Note', amountSide: 'both' },
  { receiptType: 5, label: 'Transfer Receipt', amountSide: 'both' },
  { receiptType: 6, label: 'Opening Receipt', amountSide: 'both' },
  { receiptType: 7, label: 'Expense Receipt', amountSide: 'both' },
  { receiptType: 12, label: 'Special Receipt', amountSide: 'both' },
  { receiptType: 15, label: 'Factoring Receipt', amountSide: 'both' },
  { receiptType: 16, label: 'Forex Rate Difference (Debit)', amountSide: 'both' },
  { receiptType: 17, label: 'Forex Rate Difference (Credit)', amountSide: 'both' },
  { receiptType: 18, label: 'Term Rate Difference (Debit)', amountSide: 'both' },
  { receiptType: 19, label: 'Term Rate Difference (Credit)', amountSide: 'both' },
  { receiptType: 40, label: 'Company Credit Card Receipt', amountSide: 'both' },
];

export const getCurrentAccountReceiptType = (receiptType: number) =>
  CURRENT_ACCOUNT_RECEIPT_TYPES.find((t) => t.receiptType === receiptType);
