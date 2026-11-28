"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { inventoryReceiptHref, orderHref } from "@/lib/legacy-erp/source-document-routes";
import { WorkOrdersLookupDialog } from "@/components/legacy-erp/work-orders-lookup";
import { ItemAllocationDialog, type AllocationDialogContext } from "@/components/legacy-erp/item-allocation-dialog";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { History as HistoryIcon, Search } from "lucide-react";

// Order History — the Work Order screen's right-click → Order History window: every saved receipt and
// order LINE of one Work Order (GET /legacy-erp/work-orders/:id/history → work-order-history.service.ts:
// inventory receipts linked to its lines, Purchase / Subcontract Orders naming it; company scoped,
// read only). Opening it, Refresh and changing the Order No only ever READ.
//
// Bottom actions — each reuses what the ERP already has, or is visibly unavailable:
//   Transaction Detail       the selected line's own document screen (source-document-routes.ts — the
//                            same routes the receipt / order lists open their rows with); double-click too
//   Print                    a printable copy of this window (header + grid) in a new browser window
//   Refresh                  re-reads the saved transactions
//   Allocation               the existing Received Allocation dialog (item-allocation-dialog.tsx) for
//                            this Work Order and the selected line's item / colour
//   Update Batch Allocation  disabled: no batch-allocation function exists in this ERP yet (the same
//                            "not available" convention as Planning's Batch Allocations menu entry)
//   Close                    closes the window

export interface OrderHistoryRow {
  key: string;
  source: "receipt" | "order";
  documentId: number;
  lineId: number;
  receiptType: number;
  receiptTypeLabel: string;
  date: string | null;
  process: string | null;
  receiptNo: string | null;
  documentNo: string | null;
  currentAccountCode: string | null;
  currentAccountName: string | null;
  shipToAccountCode: string | null;
  shipToAccountName: string | null;
  partyCode: string | null;
  partyName: string | null;
  inventoryId: number | null;
  inventoryCode: string | null;
  inventoryName: string | null;
  colorCardId: string | null;
  colorCode: string | null;
  colorName: string | null;
  quantity: number | null;
  grossQuantity: number | null;
  receivedQuantity: number | null;
  unit: string | null;
  warehouse: string | null;
  explanation: string | null;
}
export interface OrderHistoryData {
  header: {
    id: number; workOrderNo: string | null; workOrderDate: string | null; quantity: number | null;
    customerCode: string | null; customerName: string | null; styleCode: string | null; styleName: string | null;
  };
  rows: OrderHistoryRow[];
}

const fmtDate = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString() : "");
const codeName = (code: string | null | undefined, name: string | null | undefined) => [code, name].filter(Boolean).join(" - ");

type Col = { key: string; label: string; width: number; align?: "right"; value: (r: OrderHistoryRow, fmt: (n: number | null) => string) => string };
/** The grid's columns, in the original Order History's order (then the remaining real line details). */
export const ORDER_HISTORY_COLUMNS: Col[] = [
  { key: "date", label: "Date", width: 92, value: (r) => fmtDate(r.date) },
  { key: "receiptType", label: "Receipt Type", width: 190, value: (r) => r.receiptTypeLabel },
  { key: "process", label: "Subcontracting", width: 110, value: (r) => r.process ?? "" },
  { key: "receiptNo", label: "Receipt No", width: 100, value: (r) => r.receiptNo ?? "" },
  { key: "currentAccountCode", label: "Current Account Code", width: 120, value: (r) => r.currentAccountCode ?? "" },
  { key: "currentAccountName", label: "Current Account Name", width: 170, value: (r) => r.currentAccountName ?? "" },
  { key: "shipToAccountCode", label: "Ship To Account Code", width: 120, value: (r) => r.shipToAccountCode ?? "" },
  { key: "shipToAccountName", label: "Ship To Account Name", width: 160, value: (r) => r.shipToAccountName ?? "" },
  { key: "inventoryCode", label: "Inventory Code", width: 140, value: (r) => r.inventoryCode ?? "" },
  { key: "inventoryName", label: "Inventory Name", width: 240, value: (r) => r.inventoryName ?? "" },
  { key: "color", label: "Color", width: 110, value: (r) => r.colorCode || r.colorName || "" },
  { key: "quantity", label: "Quantity", width: 90, align: "right", value: (r, f) => f(r.quantity) },
  { key: "grossQuantity", label: "Gross Quantity", width: 100, align: "right", value: (r, f) => f(r.grossQuantity) },
  { key: "receivedQuantity", label: "Received (Order)", width: 105, align: "right", value: (r, f) => f(r.receivedQuantity) },
  { key: "unit", label: "Unit", width: 60, value: (r) => r.unit ?? "" },
  { key: "warehouse", label: "Warehouse", width: 100, value: (r) => r.warehouse ?? "" },
  { key: "party", label: "Subcontractor / Supplier", width: 170, value: (r) => codeName(r.partyCode, r.partyName) },
  { key: "documentNo", label: "Document No", width: 110, value: (r) => r.documentNo ?? "" },
  { key: "explanation", label: "Explanation", width: 200, value: (r) => r.explanation ?? "" },
];

/** The selected line's own document screen, or null when no screen shows that type. */
export const transactionDetailHref = (row: OrderHistoryRow | null | undefined): string | null =>
  !row ? null : row.source === "order" ? orderHref(row.documentId, row.receiptType) : inventoryReceiptHref(row.documentId, row.receiptType);

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export function WorkOrderHistoryDialog({
  open, onOpenChange, workOrder,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The right-clicked, saved Work Order. */
  workOrder: { id: number; workOrderNo?: string | null } | null;
}) {
  const router = useRouter();
  const { round, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);
  const fmt = (n: number | null) => (n == null ? "" : round(n, "quantity").toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  const [workOrderId, setWorkOrderId] = useState<number | null>(null);
  const [data, setData] = useState<OrderHistoryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [allocation, setAllocation] = useState<AllocationDialogContext | null>(null);
  const requestRef = useRef(0);

  // Each opening starts from the right-clicked Work Order.
  useEffect(() => {
    if (open) { setWorkOrderId(workOrder?.id ?? null); setSelectedKey(null); }
  }, [open, workOrder?.id]);

  const load = useCallback(async (id: number | null) => {
    if (!id) return;
    const req = ++requestRef.current; // only the latest request may land (StrictMode / quick Order No changes)
    setLoading(true);
    setError(null);
    try {
      const d = (await legacyErpApi.workOrders.history(id)) as OrderHistoryData;
      if (req !== requestRef.current) return;
      setData(d);
      setSelectedKey((k) => (k && d.rows.some((r) => r.key === k) ? k : null));
    } catch (e: any) {
      if (req !== requestRef.current) return;
      setData(null);
      setError(e?.message || "Failed to load the Order History");
    } finally {
      if (req === requestRef.current) setLoading(false);
    }
  }, []);
  useEffect(() => { if (open && workOrderId) void load(workOrderId); }, [open, workOrderId, load]);

  const rows = data?.rows ?? [];
  const selected = rows.find((r) => r.key === selectedKey) ?? null;
  const detailHref = transactionDetailHref(selected);
  const header = data?.header;

  const openDetail = (row: OrderHistoryRow | null) => {
    const href = transactionDetailHref(row);
    if (!href) return;
    onOpenChange(false);
    navigateOrOpenTab(router, href);
  };

  const openAllocation = () => {
    if (!selected?.inventoryId || !header) return;
    setAllocation({
      workOrderId: header.id, workOrderNo: header.workOrderNo,
      inventoryId: selected.inventoryId, inventoryCode: selected.inventoryCode, inventoryName: selected.inventoryName,
      colorCardId: selected.colorCardId, colorCode: selected.colorCode, colorName: selected.colorName,
    });
  };

  const print = () => {
    if (!data) return;
    const w = window.open("", "_blank");
    if (!w) return toast.error("Allow pop-ups for this site to print the Order History.");
    const h = data.header;
    const info = [
      ["Order No", h.workOrderNo], ["Customer", codeName(h.customerCode, h.customerName)], ["Style", codeName(h.styleCode, h.styleName)],
      ["Date", fmtDate(h.workOrderDate)], ["Quantity", fmt(h.quantity)],
    ].map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("");
    const head = ORDER_HISTORY_COLUMNS.map((c) => `<th${c.align ? ' class="r"' : ""}>${esc(c.label)}</th>`).join("");
    const body = data.rows.map((r) => `<tr>${ORDER_HISTORY_COLUMNS.map((c) => `<td${c.align ? ' class="r"' : ""}>${esc(c.value(r, fmt))}</td>`).join("")}</tr>`).join("")
      || `<tr><td colspan="${ORDER_HISTORY_COLUMNS.length}">No transactions for this Work Order.</td></tr>`;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Order History ${esc(h.workOrderNo)}</title><style>
      body{font:11px Arial,sans-serif;margin:16px;color:#000}h1{font-size:15px;margin:0 0 8px}
      table{border-collapse:collapse}.info th{text-align:right;padding:1px 8px 1px 0;color:#444;font-weight:normal}
      .grid{width:100%;margin-top:10px}.grid th,.grid td{border:1px solid #999;padding:2px 4px;text-align:left;vertical-align:top}
      .grid th{background:#eee}.r{text-align:right!important}@page{size:landscape;margin:10mm}
    </style></head><body><h1>Order History</h1><table class="info">${info}</table>
      <table class="grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };

  const field = "text-[12px] text-foreground";
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          data-testid="order-history-dialog"
          className="flex h-[min(88vh,720px)] w-[min(97vw,1440px)] max-w-none sm:max-w-none flex-col gap-0 p-0"
        >
          <DialogHeader className="shrink-0 border-b border-border px-4 py-2.5">
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <HistoryIcon className="h-4 w-4 text-primary" />
              Order History
            </DialogTitle>
            <DialogDescription className="sr-only">Every saved receipt and order line of this Work Order. Read only.</DialogDescription>
          </DialogHeader>

          {/* Header — Order No (with the Work Orders lookup) and the Work Order's own details. */}
          <div className="grid shrink-0 grid-cols-[110px_minmax(0,320px)] items-center gap-x-3 gap-y-1 border-b border-border bg-muted/30 px-4 py-2.5" data-testid="order-history-header">
            <span className="text-right text-[12px] text-muted-foreground">Order No</span>
            <div className="flex items-center gap-1">
              <Input readOnly value={header?.workOrderNo ?? workOrder?.workOrderNo ?? ""} className="h-7 text-[12px]" aria-label="Order No" onDoubleClick={() => setLookupOpen(true)} />
              <Button variant="outline" size="sm" className="h-7 w-7 shrink-0 p-0" title="Find a Work Order" aria-label="Find a Work Order" onClick={() => setLookupOpen(true)}>
                <Search className="h-3.5 w-3.5" />
              </Button>
            </div>
            <span className="text-right text-[12px] text-muted-foreground">Customer</span>
            <span className={field} data-testid="order-history-customer">{codeName(header?.customerCode, header?.customerName)}</span>
            <span className="text-right text-[12px] text-muted-foreground">Style</span>
            <span className={field} data-testid="order-history-style">{codeName(header?.styleCode, header?.styleName)}</span>
            <span className="text-right text-[12px] text-muted-foreground">Date</span>
            <span className={field}>{fmtDate(header?.workOrderDate)}</span>
            <span className="text-right text-[12px] text-muted-foreground">Quantity</span>
            <span className={field}>{header?.quantity != null ? Number(header.quantity).toLocaleString() : ""}</span>
          </div>

          {/* Transaction grid — scrolls both ways, header stays put. */}
          <div className="min-h-0 flex-1 overflow-auto" data-testid="order-history-grid">
            {loading && !data ? (
              <div className="space-y-1.5 p-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-6 w-full" />)}</div>
            ) : error ? (
              <div className="flex h-full items-center justify-center py-10 text-[13px] text-destructive">{error}</div>
            ) : (
              <table className="w-max min-w-full border-separate border-spacing-0 text-[12px]">
                <thead>
                  <tr>
                    <th className="sticky left-0 top-0 z-20 w-4 border-b border-r border-border bg-muted" />
                    {ORDER_HISTORY_COLUMNS.map((c) => (
                      <th
                        key={c.key}
                        style={{ minWidth: c.width, maxWidth: c.width }}
                        className={cn("sticky top-0 z-10 truncate border-b border-r border-border bg-muted px-1.5 py-1 font-normal text-foreground", c.align === "right" ? "text-right" : "text-left")}
                        title={c.label}
                      >{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr><td colSpan={ORDER_HISTORY_COLUMNS.length + 1} className="px-3 py-8 text-center text-muted-foreground">No receipts or orders have been saved for this Work Order.</td></tr>
                  ) : rows.map((r) => {
                    const isSel = r.key === selectedKey;
                    return (
                      <tr
                        key={r.key}
                        data-testid="order-history-row"
                        data-key={r.key}
                        aria-selected={isSel}
                        onClick={() => setSelectedKey(r.key)}
                        onDoubleClick={() => { setSelectedKey(r.key); openDetail(r); }}
                        className={cn(
                          "cursor-default",
                          isSel ? "bg-slate-300 dark:bg-slate-600"
                            : r.source === "order" ? "bg-violet-100/70 dark:bg-violet-950/40" : "bg-rose-100/70 dark:bg-rose-950/40",
                        )}
                      >
                        <td className="sticky left-0 z-[1] border-b border-r border-border bg-inherit px-0.5 text-[10px]">{isSel ? "▸" : ""}</td>
                        {ORDER_HISTORY_COLUMNS.map((c) => {
                          const v = c.value(r, fmt);
                          return (
                            <td key={c.key} style={{ minWidth: c.width, maxWidth: c.width }} title={v}
                              className={cn("truncate border-b border-r border-border/70 px-1.5 py-[3px]", c.align === "right" && "text-right font-mono")}>{v}</td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2">
            <Button variant="outline" size="sm" className="h-8 min-w-[110px] text-[12px]" disabled={!detailHref} onClick={() => openDetail(selected)}
              title={selected ? (detailHref ? "Open this line's receipt / order" : "No screen shows this receipt type") : "Select a line first"}>Transaction Detail</Button>
            <Button variant="outline" size="sm" className="h-8 min-w-[110px] text-[12px]" disabled={!data} onClick={print}>Print</Button>
            <Button variant="outline" size="sm" className="h-8 min-w-[110px] text-[12px]" disabled={!workOrderId || loading} onClick={() => load(workOrderId)}>Refresh</Button>
            <Button variant="outline" size="sm" className="h-8 min-w-[110px] text-[12px]" disabled={!selected?.inventoryId} onClick={openAllocation}
              title={selected ? (selected.inventoryId ? "Received Allocation for this Work Order and the line's item" : "This line has no inventory item") : "Select a line first"}>Allocation</Button>
            <Button variant="outline" size="sm" className="h-8 min-w-[150px] text-[12px]" disabled
              title="No batch allocation function exists in this ERP yet.">Update Batch Allocation</Button>
            <span className="ml-auto text-[11px] text-muted-foreground">{data ? `${rows.length} line${rows.length === 1 ? "" : "s"}` : ""}</span>
            <Button variant="outline" size="sm" className="h-8 min-w-[110px] text-[12px]" onClick={() => onOpenChange(false)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>

      <WorkOrdersLookupDialog
        open={lookupOpen}
        onOpenChange={setLookupOpen}
        onSelect={(wo: any) => { setLookupOpen(false); if (wo?.id) { setSelectedKey(null); setWorkOrderId(Number(wo.id)); } }}
      />
      <ItemAllocationDialog open={!!allocation} onOpenChange={(o) => { if (!o) setAllocation(null); }} context={allocation} />
    </>
  );
}
