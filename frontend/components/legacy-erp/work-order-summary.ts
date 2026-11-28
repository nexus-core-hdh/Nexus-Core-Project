// Order Summary for one Work Order — the Work Orders list's right-click / ⋮ action. Opens the
// company's "Order Summary" report (Legacy ERP → Manage Reports, data source "Work Order — Order
// Summary") for exactly that Work Order's id, in the Report Builder's report view (print / PDF /
// Excel come with it) — same mechanism as Print → Order Form (see open-document-report.ts). Read only.
import type { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { ORDER_SUMMARY_REPORT } from "@/lib/nexuscore-api";
import { openDocumentReport } from "@/components/reports/open-document-report";
import { toast } from "sonner";

export function openWorkOrderSummary(router: Parameters<typeof navigateOrOpenTab>[0], workOrder: { id: number; workOrderNo?: string | null } | null | undefined) {
  const id = Number(workOrder?.id);
  if (!workOrder || !Number.isInteger(id) || id <= 0) {
    toast.error("Choose a saved Work Order to see its Order Summary.");
    return;
  }
  return openDocumentReport(
    router,
    { dataSource: ORDER_SUMMARY_REPORT.dataSource, field: ORDER_SUMMARY_REPORT.workOrderField, reportName: ORDER_SUMMARY_REPORT.reportName, sourceLabel: "Work Order — Order Summary" },
    { id, label: workOrder.workOrderNo },
  );
}
