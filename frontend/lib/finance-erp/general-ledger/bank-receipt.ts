// Shared bits of the Bank Receipts list and Bank Receipt screens (legacyErpApi.bankReceipts — the
// legacy FI_BankReceipt / FI_BankReceiptItem tables). Nothing here holds data.
//
// BANK_RECEIPT_LINE_COLUMNS is the Column Definitions list of the line grid: the legacy screen's
// column names (Column Definitions dialog) mapped to the FI_BankReceiptItem column — or the joined
// master column — each one shows. "Type" from the legacy list is left out: no FI_BankReceiptItem
// column is verified to hold it (see the field mapping in the delivery notes).

export const BANK_RECEIPTS_LIST_PATH = "/finance-erp/general-ledger/bank-receipts-list";
export const BANK_RECEIPT_PATH = "/finance-erp/general-ledger/bank-receipts";

export interface BankReceiptType { receiptType: number; label: string; amountSide: "credit" | "both" }

export interface BankReceiptRow {
  id: number;
  receiptNo: string;
  receiptType: number;
  receiptTypeLabel: string | null;
  receiptDate: string | null;
  documentNo: string | null;
  explanation: string | null;
  debit: number;
  credit: number;
  readOnlyReason: string | null;
}

export type BankLineColKey =
  | "itemOrderNo" | "bankCode" | "bankName" | "bankAccountSpecialCode" | "bankAccountAccountNo" | "bankAccountIbanNo"
  | "currentAccountCode" | "currentAccountName" | "currentAccountBank" | "currentAccountBankBranch" | "currentAccountAccountNo" | "ibanNo"
  | "isAdvancePayment" | "glAccountCode" | "glAccountName" | "controlCode" | "costCenterCode" | "costCenterName"
  | "projectCode" | "projectName" | "documentNo" | "explanation" | "importDocumentNo" | "exportDocumentNo"
  | "debit" | "credit" | "forex" | "forexRate" | "forexDebit" | "forexCredit";

export interface BankLineColumn {
  key: BankLineColKey;
  /** As named in the legacy Column Definitions dialog. */
  label: string;
  /** Where the value comes from (FI_BankReceiptItem column, or the joined master's column). */
  source: string;
  kind: "text" | "number" | "amount" | "lookup" | "display" | "check";
  /** Unchecked in the legacy Column Definitions defaults — hidden until the user shows it. */
  defaultHidden?: boolean;
  /** Debit-side columns: not offered on credit-only types (type 4). */
  debitSide?: boolean;
  width: number;
}

export const BANK_RECEIPT_LINE_COLUMNS: BankLineColumn[] = [
  { key: "itemOrderNo", label: "ItemOrderNo", source: "FI_BankReceiptItem.ItemOrderNo", kind: "display", defaultHidden: true, width: 90 },
  { key: "bankCode", label: "Bank Code", source: "BankAccountId → FI_BankAccount.AccountCode", kind: "lookup", width: 130 },
  { key: "bankName", label: "Bank Name", source: "BankAccountId → FI_BankAccount.AccountName", kind: "display", width: 230 },
  { key: "bankAccountSpecialCode", label: "Bank Account Special Code", source: "BankAccountId → FI_BankAccount.SpecialCode", kind: "display", defaultHidden: true, width: 150 },
  { key: "bankAccountAccountNo", label: "Bank Account Account No", source: "BankAccountId → FI_BankAccount.AccountNo", kind: "display", defaultHidden: true, width: 160 },
  { key: "bankAccountIbanNo", label: "Bank Account IBAN No", source: "BankAccountId → FI_BankAccount.IbanNo", kind: "display", defaultHidden: true, width: 200 },
  { key: "currentAccountCode", label: "Current Account Code", source: "CurrentAccountId → FI_Account.CurrentAccountCode", kind: "lookup", width: 150 },
  { key: "currentAccountName", label: "Current Account Name", source: "CurrentAccountId → FI_Account.CurrentAccountName", kind: "display", width: 200 },
  { key: "currentAccountBank", label: "Bank", source: "FI_BankReceiptItem.CurrentAccountBank", kind: "text", width: 130 },
  { key: "currentAccountBankBranch", label: "Branch", source: "FI_BankReceiptItem.CurrentAccountBankBranch", kind: "text", width: 130 },
  { key: "currentAccountAccountNo", label: "Account No", source: "FI_BankReceiptItem.CurrentAccountAccountNo", kind: "text", width: 130 },
  { key: "ibanNo", label: "IBAN No", source: "FI_BankReceiptItem.IbanNo", kind: "text", width: 180 },
  { key: "isAdvancePayment", label: "Advance Payment", source: "FI_BankReceiptItem.IsAdvancePayment", kind: "check", defaultHidden: true, width: 120 },
  { key: "glAccountCode", label: "Account Code", source: "GLAccountId → GL_Account.AccountCode", kind: "lookup", width: 150 },
  { key: "glAccountName", label: "Account Name", source: "GLAccountId → GL_Account.AccountName", kind: "display", width: 180 },
  { key: "controlCode", label: "C", source: "FI_BankReceiptItem.ControlCode", kind: "number", defaultHidden: true, width: 60 },
  { key: "costCenterCode", label: "Cost Center Code", source: "CostCenterId → FI_CostCenter.CostCenterCode", kind: "lookup", defaultHidden: true, width: 140 },
  { key: "costCenterName", label: "Cost Center Name", source: "CostCenterId → FI_CostCenter.CostCenterName", kind: "display", defaultHidden: true, width: 170 },
  { key: "projectCode", label: "Project Code", source: "ProjectId → FI_Project.ProjectCode", kind: "lookup", defaultHidden: true, width: 130 },
  { key: "projectName", label: "Project Name", source: "ProjectId → FI_Project.ProjectName", kind: "display", defaultHidden: true, width: 170 },
  { key: "documentNo", label: "Document", source: "FI_BankReceiptItem.DocumentNo", kind: "text", width: 120 },
  { key: "explanation", label: "Explanation", source: "FI_BankReceiptItem.Explanation", kind: "text", width: 200 },
  { key: "importDocumentNo", label: "Import Document No", source: "EximImportId → FI_EximImport.ImportNo (read-only)", kind: "display", defaultHidden: true, width: 150 },
  { key: "exportDocumentNo", label: "Export Document No", source: "EximExportId → FI_EximExport.ExportNo (read-only)", kind: "display", defaultHidden: true, width: 150 },
  { key: "debit", label: "Debit", source: "FI_BankReceiptItem.Debit", kind: "amount", debitSide: true, width: 120 },
  { key: "credit", label: "Credit", source: "FI_BankReceiptItem.Credit", kind: "amount", width: 120 },
  { key: "forex", label: "Forex", source: "ForexId → MD_Forex.ForexCode", kind: "lookup", width: 90 },
  { key: "forexRate", label: "Forex Rate", source: "FI_BankReceiptItem.ForexRate", kind: "amount", width: 100 },
  { key: "forexDebit", label: "Forex Debit", source: "FI_BankReceiptItem.ForexDebit", kind: "amount", debitSide: true, width: 120 },
  { key: "forexCredit", label: "Forex Credit", source: "FI_BankReceiptItem.ForexCredit", kind: "amount", width: 120 },
];

/** Default left-to-right order of the grid (as on the legacy Bank Receipt screen). The Column
 *  Definitions dialog always lists BANK_RECEIPT_LINE_COLUMNS in their own order. */
export const BANK_LINE_GRID_ORDER: BankLineColKey[] = [
  "bankCode", "bankName", "currentAccountCode", "glAccountCode", "glAccountName", "documentNo", "explanation", "ibanNo",
  "currentAccountAccountNo", "debit", "credit", "forex", "forexRate", "forexDebit", "forexCredit", "currentAccountBankBranch",
  "currentAccountBank", "currentAccountName",
  "itemOrderNo", "bankAccountSpecialCode", "bankAccountAccountNo", "bankAccountIbanNo", "isAdvancePayment", "controlCode",
  "costCenterCode", "costCenterName", "projectCode", "projectName", "importDocumentNo", "exportDocumentNo",
];

/** The columns a receipt type offers (credit-only types drop Debit / Forex Debit). */
export const bankLineColumnsFor = (amountSide: "credit" | "both") =>
  BANK_RECEIPT_LINE_COLUMNS.filter((c) => !(amountSide === "credit" && c.debitSide));

/** Column layouts are kept per receipt type, like the legacy screen's Column Definitions. */
export const bankLineGridStorageKey = (receiptType: number) => `bankReceiptLineGridT${receiptType}`;

export const typeLabel = (t: { receiptType: number; receiptTypeLabel?: string | null; label?: string | null }) =>
  `${t.receiptType}-${t.receiptTypeLabel ?? t.label ?? ""}`;

/** "3/26/2026" from "2026-03-26" — straight from the text, never through a time zone. */
export const showDate = (d: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : "";
};

export const codeName = (code?: string | null, name?: string | null) =>
  code && name ? `${code} — ${name}` : code || name || "";
