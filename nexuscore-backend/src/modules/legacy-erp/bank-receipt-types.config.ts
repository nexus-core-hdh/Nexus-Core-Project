// Bank Receipt types (FI_BankReceipt.ReceiptType — a plain smallint: no lookup table, FK or CHECK in
// the schema, and no rows in the development database to read them from).
//
// SOURCE: the legacy ERP's own Bank Receipts List type picker (screenshot supplied with the
// requirement), which shows each type as "<id>-<label>". Those id/label pairs are copied exactly
// (only the legacy typo "Bank Special Rceipt" is spelled out), except type 4: shown as "Bank Payment"
// at the business's request (legacy label "Money Order Issued"; the id is unchanged). Nothing else about a type is known
// from the schema, so no type gets accounting behaviour here: none is posted to the GL, none
// computes forex amounts.
//
// The only per-type rule taken from the legacy screens: type 4 (Bank Payment) records money
// LEAVING the bank — its entry screen and Column Definitions offer Credit / Forex Credit and no Debit
// column at all. Every other type's amount side is unverified, so both Debit and Credit stay open.
export interface BankReceiptTypeConfig {
  receiptType: number;
  label: string;
  /** 'credit' = credit-only lines (verified for type 4); 'both' = side not verified, both allowed. */
  amountSide: 'credit' | 'both';
}

export const BANK_RECEIPT_TYPES: BankReceiptTypeConfig[] = [
  { receiptType: 1, label: 'Bank Transaction Receipt', amountSide: 'both' },
  { receiptType: 2, label: 'Remittance Receipt', amountSide: 'both' },
  { receiptType: 3, label: 'Money Order Received', amountSide: 'both' },
  { receiptType: 4, label: 'Bank Payment', amountSide: 'credit' },
  { receiptType: 5, label: 'Bank Special Receipt', amountSide: 'both' },
  { receiptType: 6, label: 'Opening Receipt', amountSide: 'both' },
  { receiptType: 8, label: 'Forex Selling Document', amountSide: 'both' },
  { receiptType: 9, label: 'Forex Purchase Document', amountSide: 'both' },
  { receiptType: 13, label: 'Cheque Collection', amountSide: 'both' },
  { receiptType: 14, label: 'Cheque Payment', amountSide: 'both' },
];

export const getBankReceiptType = (receiptType: number): BankReceiptTypeConfig | undefined =>
  BANK_RECEIPT_TYPES.find((t) => t.receiptType === receiptType);
