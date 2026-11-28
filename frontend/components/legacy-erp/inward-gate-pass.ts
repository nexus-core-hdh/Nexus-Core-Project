// Print → Inward / Outward Gate Pass for one inventory receipt — shared by the Inventory Receipt screen
// and the receipt lists (right-click / ⋮). Opens the company's Gate Pass report (Legacy ERP → Manage
// Reports, data source "Inventory Receipt — Inward Gate Pass" / "— Outward Gate Pass") for the receipt
// (see open-document-report.ts), which runs it straight away for printing. WHICH pass is decided by
// the receipt type's direction alone (receipt-types.ts, mirroring the backend's DIRECTION_CLASS):
// goods coming in → Inward Gate Pass, goods leaving → Outward Gate Pass, any other type (stock counts,
// transfers, ...) → no Print entry. Each report also refuses a receipt of the other direction.
import { FileText, Printer } from "lucide-react";
import type { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { GATE_PASS_REPORT, OUTWARD_GATE_PASS_REPORT } from "@/lib/nexuscore-api";
import { isInwardReceiptType, isOutwardReceiptType } from "@/lib/legacy-erp/receipt-types";
import { openDocumentReport } from "@/components/reports/open-document-report";
import type { RowAction } from "@/components/legacy-erp/row-actions";

type Router = Parameters<typeof navigateOrOpenTab>[0];

export function openInwardGatePass(router: Router, receipt: { id: number; receiptNo?: string | null }) {
  return openDocumentReport(
    router,
    { dataSource: GATE_PASS_REPORT.dataSource, field: GATE_PASS_REPORT.receiptField, reportName: "Inward Gate Pass", sourceLabel: "Inventory Receipt — Inward Gate Pass" },
    { id: receipt.id, label: receipt.receiptNo },
  );
}

export function openOutwardGatePass(router: Router, receipt: { id: number; receiptNo?: string | null }) {
  return openDocumentReport(
    router,
    { dataSource: OUTWARD_GATE_PASS_REPORT.dataSource, field: OUTWARD_GATE_PASS_REPORT.receiptField, reportName: "Outward Gate Pass", sourceLabel: "Inventory Receipt — Outward Gate Pass" },
    { id: receipt.id, label: receipt.receiptNo },
  );
}

/** "inward" / "outward" for a receipt type that prints a gate pass, else null. */
export function gatePassKind(receiptType: number): "inward" | "outward" | null {
  if (isInwardReceiptType(receiptType)) return "inward";
  if (isOutwardReceiptType(receiptType)) return "outward";
  return null;
}

/** The menu entry Print → Inward Gate Pass or Print → Outward Gate Pass (by the receipt type's
 *  direction) — one entry, hidden for receipt types that are neither. */
export function gatePassAction(
  router: Router,
  receipt: { id: number | null | undefined; receiptNo?: string | null; receiptType: number },
): RowAction {
  const kind = gatePassKind(receipt.receiptType);
  const sub: RowAction = kind === "outward"
    ? {
      key: "print-outward-gate-pass", label: "Outward Gate Pass", icon: FileText, disabled: !receipt.id,
      onSelect: () => { if (receipt.id) void openOutwardGatePass(router, { id: receipt.id, receiptNo: receipt.receiptNo }); },
    }
    : {
      key: "print-inward-gate-pass", label: "Inward Gate Pass", icon: FileText, disabled: !receipt.id,
      onSelect: () => { if (receipt.id) void openInwardGatePass(router, { id: receipt.id, receiptNo: receipt.receiptNo }); },
    };
  return {
    key: "print", label: "Print", icon: Printer, onSelect: () => {}, separatorBefore: true,
    hidden: !kind, disabled: !receipt.id,
    title: receipt.id ? undefined : "Save the receipt first",
    subActions: [sub],
  };
}
