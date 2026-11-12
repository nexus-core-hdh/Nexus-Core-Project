// Shared bits of the GL Receipts list and GL Receipt screens (legacyErpApi.glReceipts — the legacy
// GL_Receipt / GL_ReceiptItem tables). Nothing here holds data; it only shapes what the API returns.

export const GL_RECEIPTS_LIST_PATH = "/finance-erp/general-ledger/gl-receipts-list";
export const GL_RECEIPT_PATH = "/finance-erp/general-ledger/gl-receipts";

export interface GlReceiptRow {
  id: number;
  receiptNo: string;
  receiptDate: string | null;
  receiptType: number;
  receiptTypeLabel: string;
  documentNo: string | null;
  explanation: string | null;
  specialCode: string | null;
  debit: number;
  credit: number;
  readOnlyReason: string | null;
  postingStatus?: string;
}

/** Lifecycle shown to users: "Draft" (editable, not in balances) / "Posted" (counted; corrected only by a
 *  reversal) / "Cancelled" / "Closed" / "Approved — not posted" (legacy flag only). */
export const glReceiptStatus = (r: { readOnlyReason?: string | null; postingStatus?: string | null }) => {
  switch (r.postingStatus) {
    case "posted": return "Posted";
    case "cancelled": return "Cancelled";
    case "closed": return "Closed";
    case "approved-not-posted": return "Approved — not posted";
    case "draft": return "Draft";
    default: return r.readOnlyReason ? r.readOnlyReason[0].toUpperCase() + r.readOnlyReason.slice(1) : "Draft";
  }
};

/** "6/16/2026" from "2026-06-16" — straight from the text, never through a time zone. */
export const showDate = (d: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : "";
};

/** Label of a GL account / cost center option: "Code — Name". */
export const codeName = (code?: string | null, name?: string | null) =>
  code && name ? `${code} — ${name}` : code || name || "";
