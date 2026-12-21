"use client";

// Production Tracking → Dispatch Tracking: per order — ordered, last process done, packed, dispatched
// (shipped Packing Lists, each dispatch listed with its reference), remaining and delivery status.
// Partial and multiple dispatches stay separate; the first dispatch never closes the order.
import { Fragment, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty, type StageStatus } from "@/lib/production-tracking/types";
import { OrderLinesCell, useOrderLines } from "./line-tna/order-lines";
import { ErrorState, FilterBar, PageHeader, ProgressBar, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { ChevronDown, ChevronRight, Truck } from "lucide-react";

interface DispatchRow {
  id: number; workOrderNo: string | null; customer: string | null; style: string | null; orderQty: number;
  lastProcess: { name: string; completed: number } | null; packedQty: number; dispatchedQty: number; remainingQty: number;
  deliveryDate: string | null; deliveryStatus: StageStatus; delayDays: number | null;
  dispatches: { packingNo: string | null; reference: string | null; date: string | null; quantity: number }[];
}

export function DispatchReport() {
  const filters = useTrackingFilters("dispatch");
  const { ref, print } = usePrint();
  const [open, setOpen] = useState<Set<number>>(new Set());
  const { data, loading, error, reload } = useReport<{ today: string; truncated: boolean; rows: DispatchRow[] }>(
    () => productionTrackingApi.dispatch(filters.params) as any, [filters.params],
  );
  const rows = data?.rows ?? [];
  // Line-wise TNA figures (planned line finish vs the dispatch target), shown only to users who may read Line-wise TNA.
  const lineFigures = useOrderLines(useMemo(() => rows.map((r) => r.id), [rows]));
  const totals = rows.reduce((t, r) => ({ order: t.order + r.orderQty, packed: t.packed + r.packedQty, dispatched: t.dispatched + r.dispatchedQty, remaining: t.remaining + r.remainingQty }), { order: 0, packed: 0, dispatched: 0, remaining: 0 });
  const th = "sticky top-0 z-10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const td = "border-b px-2 py-2 align-middle";
  const toggle = (id: number) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div ref={ref} className="flex h-full min-h-0 flex-col gap-3 p-4 lg:p-6" data-pt-page="dispatch">
      <PageHeader icon={Truck} title="Dispatch Tracking" subtitle="Packed and dispatched pieces per order, with every partial dispatch and its reference." />
      <FilterBar filters={filters} stageOptions={[]} onPrint={print} loading={loading} onRefresh={reload} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
        {!data && loading ? (
          <div className="space-y-2 p-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : !data ? <div className="p-3"><ErrorState error={error} onRetry={reload} /></div> : rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground" data-pt-empty>No orders match these filters.</div>
        ) : (
          <div className="pt-scroll min-h-0 flex-1 overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-xs" data-pt-dispatch-table>
              <thead><tr>
                <th className={th}>Order No</th><th className={th}>Customer</th><th className={th}>Style</th>
                <th className={cn(th, "text-right")}>Order Qty</th><th className={th}>Last Process Done</th><th className={cn(th, "text-right")}>Packed</th>
                <th className={cn(th, "text-right")}>Dispatched</th><th className={cn(th, "text-right")}>Remaining</th><th className={th}>Progress</th>
                <th className={th}>Dispatch Target</th><th className={th}>Dispatches</th><th className={th}>Delivery Status</th>
                {lineFigures && <th className={th} data-col="lines">Production Lines</th>}
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const pct = r.orderQty ? Math.round((r.dispatchedQty / r.orderQty) * 1000) / 10 : null;
                  const isOpen = open.has(r.id);
                  return (
                    <Fragment key={r.id}>
                      <tr className="hover:bg-muted/40" data-dispatch-row={r.id}>
                        <td className={cn(td, "font-semibold")}>{r.workOrderNo}</td>
                        <td className={td}>{r.customer ?? "—"}</td>
                        <td className={td}>{r.style ?? "—"}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(r.orderQty)}</td>
                        <td className={td}>{r.lastProcess ? `${r.lastProcess.name} · ${fmtQty(r.lastProcess.completed)}` : "—"}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(r.packedQty)}</td>
                        <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(r.dispatchedQty)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(r.remainingQty)}</td>
                        <td className={cn(td, "w-32")}><div className="mb-0.5 text-[11px]">{pct != null ? `${pct}%` : "—"}</div><ProgressBar percent={pct} status={r.deliveryStatus} /></td>
                        <td className={td}>{fmtDate(r.deliveryDate)}</td>
                        <td className={td}>
                          {r.dispatches.length ? (
                            <button type="button" className="inline-flex items-center gap-1 text-blue-700 hover:underline dark:text-blue-300" onClick={() => toggle(r.id)} aria-expanded={isOpen} data-dispatch-toggle={r.id}>
                              {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{r.dispatches.length} dispatch{r.dispatches.length === 1 ? "" : "es"}
                            </button>
                          ) : <span className="text-muted-foreground">None</span>}
                        </td>
                        <td className={td}><StatusBadge status={r.deliveryStatus === "no-data" ? "pending" : r.deliveryStatus} />{r.delayDays ? <span className="ml-1 text-[11px] text-red-700 dark:text-red-300">{r.delayDays} d late</span> : null}</td>
                        {lineFigures && <td className={td}><OrderLinesCell v={lineFigures[r.id]} delivery={r.deliveryDate} /></td>}
                      </tr>
                      {isOpen && r.dispatches.map((d, i) => (
                        <tr key={i} className="bg-muted/30 text-[11px]" data-dispatch-line>
                          <td className="border-b px-2 py-1" />
                          <td className="border-b px-2 py-1 text-muted-foreground" colSpan={2}>Dispatch {i + 1} · Packing List {d.packingNo ?? "—"}</td>
                          <td className="border-b px-2 py-1" colSpan={3}>Reference {d.reference ?? "—"}</td>
                          <td className="border-b px-2 py-1 text-right tabular-nums">{fmtQty(d.quantity)}</td>
                          <td className="border-b px-2 py-1" colSpan={2} />
                          <td className="border-b px-2 py-1">{fmtDate(d.date)}</td>
                          <td className="border-b px-2 py-1" colSpan={lineFigures ? 3 : 2} />
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot><tr className="bg-muted font-semibold">
                <td className="px-2 py-2" colSpan={3}>Total ({rows.length} orders, Pcs)</td>
                <td className="px-2 py-2 text-right tabular-nums">{fmtQty(totals.order)}</td><td />
                <td className="px-2 py-2 text-right tabular-nums">{fmtQty(totals.packed)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{fmtQty(totals.dispatched)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{fmtQty(totals.remaining)}</td><td colSpan={4} />
              </tr></tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
