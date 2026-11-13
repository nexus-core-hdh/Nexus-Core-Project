// Shared bits of the Current Account Receipts list and Current Account Receipt screens
// (legacyErpApi.currentAccountReceipts — legacy FI_Receipt / FI_ReceiptItem). Nothing here holds data.
//
// CA_RECEIPT_LINE_COLUMNS is the grid's Column Definitions list, in the legacy dialog's order, each mapped
// to the FI_ReceiptItem column (or joined master column) it shows. "Payment Type / Payment Type Name" =
// PaymentCardId → FI_PaymentCard.PaymentCode / PaymentName (inferred: the only payment master the line
// links to, beside Card No / Instalment Count). "Tran.Forex …" = the TransactionForex* columns. Access
// Code is an extra FI_ReceiptItem column the legacy list doesn't show by default.

export const CA_RECEIPTS_LIST_PATH = "/finance-erp/general-ledger/current-account-receipts-list";
export const CA_RECEIPT_PATH = "/finance-erp/general-ledger/current-account-receipts";

export type AmountSide = "debit" | "credit" | "both";
export interface CaReceiptType { receiptType: number; label: string; amountSide: AmountSide }

export interface CaReceiptRow {
  id: number;
  receiptNo: string;
  receiptType: number;
  receiptTypeLabel: string | null;
  receiptDate: string | null;
  documentNo: string | null;
  cashCode: string | null;
  readOnlyReason: string | null;
}

export type CaLineColKey =
  | "itemOrderNo" | "currentAccountCode" | "currentAccountName" | "controlCode" | "specialCode" | "accessCode"
  | "costCenterCode" | "costCenterName" | "dealerCode" | "dealerName" | "projectCode" | "projectName"
  | "explanation" | "manufacturingOrderNo" | "termDate" | "documentNo" | "cardNo" | "installmentCount"
  | "paymentCode" | "paymentName" | "debit" | "credit" | "forex" | "forexRate" | "forexDebit" | "forexCredit"
  | "tranForex" | "tranForexRate" | "tranForexDebit" | "tranForexCredit";

export interface CaLineColumn {
  key: CaLineColKey;
  label: string;
  kind: "text" | "number" | "amount" | "rate" | "date" | "lookup" | "display";
  defaultHidden?: boolean;
  side?: "debit" | "credit";
  width: number;
}

export const CA_RECEIPT_LINE_COLUMNS: CaLineColumn[] = [
  { key: "itemOrderNo", label: "ItemOrderNo", kind: "display", defaultHidden: true, width: 80 },
  { key: "currentAccountCode", label: "Current Account Code", kind: "lookup", width: 120 },
  { key: "currentAccountName", label: "Current Account Name", kind: "display", width: 200 },
  { key: "controlCode", label: "C", kind: "number", defaultHidden: true, width: 40 },
  { key: "specialCode", label: "Special Code", kind: "text", width: 100 },
  { key: "accessCode", label: "Access Code", kind: "text", defaultHidden: true, width: 100 },
  { key: "costCenterCode", label: "Cost Center Code", kind: "lookup", defaultHidden: true, width: 120 },
  { key: "costCenterName", label: "Cost Center Name", kind: "display", defaultHidden: true, width: 150 },
  { key: "dealerCode", label: "Dealer Code", kind: "lookup", defaultHidden: true, width: 110 },
  { key: "dealerName", label: "Dealer Name", kind: "display", defaultHidden: true, width: 150 },
  { key: "projectCode", label: "Project Code", kind: "lookup", defaultHidden: true, width: 110 },
  { key: "projectName", label: "Project Name", kind: "display", defaultHidden: true, width: 150 },
  { key: "explanation", label: "Explanation", kind: "text", width: 160 },
  { key: "manufacturingOrderNo", label: "Manufacturing Order No", kind: "text", defaultHidden: true, width: 150 },
  { key: "termDate", label: "Term Date", kind: "date", width: 120 },
  { key: "documentNo", label: "Document", kind: "text", width: 90 },
  { key: "cardNo", label: "Card No", kind: "text", defaultHidden: true, width: 110 },
  { key: "installmentCount", label: "Instalment Count", kind: "number", defaultHidden: true, width: 110 },
  { key: "paymentCode", label: "Payment Type", kind: "lookup", defaultHidden: true, width: 110 },
  { key: "paymentName", label: "Payment Type Name", kind: "display", defaultHidden: true, width: 150 },
  { key: "debit", label: "Debit", kind: "amount", side: "debit", width: 110 },
  { key: "credit", label: "Credit", kind: "amount", side: "credit", width: 110 },
  { key: "forex", label: "Forex", kind: "lookup", width: 70 },
  { key: "forexRate", label: "Forex Rate", kind: "rate", width: 90 },
  { key: "forexDebit", label: "Forex Debit", kind: "amount", side: "debit", width: 100 },
  { key: "forexCredit", label: "Forex Credit", kind: "amount", side: "credit", width: 100 },
  { key: "tranForex", label: "Tran.Forex", kind: "lookup", defaultHidden: true, width: 80 },
  { key: "tranForexRate", label: "Tran.Forex Rate", kind: "rate", defaultHidden: true, width: 110 },
  { key: "tranForexDebit", label: "Tran.Forex Debit", kind: "amount", side: "debit", defaultHidden: true, width: 120 },
  { key: "tranForexCredit", label: "Tran.Forex Credit", kind: "amount", side: "credit", defaultHidden: true, width: 120 },
];

/** Default left-to-right grid order (legacy Current Account Receipt screen); the dialog keeps its own order. */
export const CA_LINE_GRID_ORDER: CaLineColKey[] = [
  "currentAccountCode", "currentAccountName", "specialCode", "explanation", "termDate", "documentNo",
  "debit", "credit", "forex", "forexRate", "forexDebit", "forexCredit",
  "itemOrderNo", "controlCode", "accessCode", "costCenterCode", "costCenterName", "dealerCode", "dealerName", "projectCode", "projectName",
  "manufacturingOrderNo", "cardNo", "installmentCount", "paymentCode", "paymentName",
  "tranForex", "tranForexRate", "tranForexDebit", "tranForexCredit",
];

/** Columns a receipt type offers: a debit-only type has no credit columns and vice versa. */
export const caLineColumnsFor = (side: AmountSide) =>
  CA_RECEIPT_LINE_COLUMNS.filter((c) => !c.side || side === "both" || c.side === side);

export const caLineGridStorageKey = (receiptType: number) => `caReceiptLineGridT${receiptType}`;

export const typeLabel = (t: { receiptType: number; receiptTypeLabel?: string | null; label?: string | null }) =>
  `${t.receiptType}-${t.receiptTypeLabel ?? t.label ?? ""}`;

export const showDate = (d: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : "";
};

export const codeName = (code?: string | null, name?: string | null) =>
  code && name ? `${code} — ${name}` : code || name || "";
