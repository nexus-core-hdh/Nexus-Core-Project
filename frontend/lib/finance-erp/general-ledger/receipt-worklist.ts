// Customize Worklist for the Finance receipt lists (Bank Receipts, Current Account Receipts) — the
// existing shared Legacy ERP worklists (useWorklist + WorklistBar + WorklistDesignModal, as on the
// Invoices list). A saved worklist's fields are the receipt header columns offered by
// worklist-fields.service.ts ("bank-receipt" / "current-account-receipt" sources); every one of them is
// already on the list() rows (company-scoped by the server), so a worklist is a client-side projection
// of the loaded page — ids show their code / name, and columns the server can sort by stay sortable.
import { humanizeColumn, worklistFieldLabel } from "@/lib/legacy-erp/humanize";

export interface ReceiptListColumn {
  key: string;
  label: string;
  /** Server sort key (list() `sortBy`), when the server can sort by this column. */
  sortBy?: string;
  className?: string;
  cellClass?: string;
  value: (row: any) => string;
}

const text = (v: unknown) => (v == null ? "" : String(v));
const date = (d: unknown) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(d));
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : "";
};
const pair = (code: unknown, name: unknown) => (code && name ? `${code} — ${name}` : text(code || name));
const money = (v: unknown) => (v == null || v === "" ? "" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 }));
const yesNo = (v: unknown) => (v ? "Yes" : "No");

/** Raw header column → shown value and server sort key. */
const DISPLAY: Record<string, { value: (row: any) => string; sortBy?: string; cellClass?: string; label?: string }> = {
  ReceiptType: { value: (r) => `${r.receiptType}-${r.receiptTypeLabel ?? ""}`, sortBy: "receiptType" },
  ReceiptNo: { value: (r) => text(r.receiptNo), sortBy: "receiptNo", cellClass: "font-mono text-[12px]" },
  ReceiptDate: { value: (r) => date(r.receiptDate), sortBy: "receiptDate" },
  DocumentNo: { value: (r) => text(r.documentNo), sortBy: "documentNo", label: "Document No" },
  ControlCode: { value: (r) => text(r.controlCode), label: "C" },
  SpecialCode: { value: (r) => text(r.specialCode) },
  AccessCode: { value: (r) => text(r.accessCode) },
  Explanation: { value: (r) => text(r.explanation), sortBy: "explanation" },
  CostCenterId: { value: (r) => pair(r.costCenterCode, r.costCenterName), label: "Cost Center" },
  ForexId: { value: (r) => text(r.forexCode), label: "Forex" },
  ForexRate: { value: (r) => text(r.forexRate) },
  CashId: { value: (r) => pair(r.cashCode, r.cashName), sortBy: "cashCode", label: "Cash" },
  WorkplaceId: { value: (r) => text(r.workplaceName), label: "Workplace" },
  GLReceiptId: { value: (r) => text(r.glReceiptNo), label: "General Ledger" },
  Debit: { value: (r) => money(r.debit), sortBy: "debit", cellClass: "text-right tabular-nums" },
  Credit: { value: (r) => money(r.credit), sortBy: "credit", cellClass: "text-right tabular-nums" },
  IsApproved: { value: (r) => yesNo(r.isApproved), label: "Approved" },
  IsLocked: { value: (r) => yesNo(r.isLocked), label: "Locked" },
  IsClosed: { value: (r) => yesNo(r.isClosed), label: "Closed" },
  IsCancelled: { value: (r) => yesNo(r.isCancelled), label: "Cancelled" },
};

const rawField = (fieldKey: string) => fieldKey.slice(fieldKey.indexOf(":") + 1);

/**
 * Columns of the active worklist. `labelOf` = useWorklist's columnLabel; a label the user typed is
 * kept, an automatic one gets the screen's wording. `sortable` = the server sort keys this list
 * supports (a column outside it is shown but not sortable).
 */
export function worklistListColumns(fieldKeys: string[], labelOf: (k: string) => string, sortable: readonly string[]): ReceiptListColumn[] {
  return fieldKeys.map((k) => {
    const raw = rawField(k);
    const d = DISPLAY[raw];
    const label = labelOf(k);
    const auto = label === humanizeColumn(raw) || label === worklistFieldLabel(raw) || label === raw;
    return {
      key: k,
      label: auto && d?.label ? d.label : label,
      sortBy: d?.sortBy && sortable.includes(d.sortBy) ? d.sortBy : undefined,
      cellClass: d?.cellClass,
      className: "w-[140px]",
      value: d ? d.value : (row: any) => text(row[raw.charAt(0).toLowerCase() + raw.slice(1)]),
    };
  });
}
