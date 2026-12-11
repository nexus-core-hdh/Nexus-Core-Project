"use client";

// Production Tracking → Department-wise Production: every stage (Yarn / Fabric per unit, Cutting Card,
// each Process, outside processes, Packing List, Dispatch) summed per unit across the filtered orders —
// units are never added together. Choosing a department lists its orders and, for a Process, the
// factories (Order Manufacturing Entry) / for an outside process the subcontractors that did the work.
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { STATUS_TONE, fmtDate, fmtQty, qtyWithUnit, type StageGroup, type StageStatus } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, ProgressBar, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { Factory } from "lucide-react";

interface Dept {
  key: string; name: string; group: StageGroup; unit: string | null; orders: number; planned: number; completed: number; pending: number;
  percent: number | null; delayed: number; attention: number; completedOrders: number;
}
interface DeptOrder {
  id: number; workOrderNo: string | null; customer: string | null; style: string | null; deliveryDate: string | null;
  stage: { planned: number | null; completed: number; remaining: number | null; percent: number | null; status: StageStatus; delayDays: number | null; planStart: string | null; planEnd: string | null; extra: Record<string, number> | null };
}
interface Worker { name: string; orders: number; sent: number; received: number; returned: number; completed: number }
interface DeptResult {
  today: string; truncated: boolean; departments: Dept[];
  selected: (Dept & { orders: DeptOrder[]; workers: Worker[]; workersKind: "factory" | "subcontractor" | null }) | null;
}

const GROUP_LABEL: Record<StageGroup, string> = { yarn: "Yarn", fabric: "Fabric", cutting: "Cutting", process: "Process", outside: "Outside process", packing: "Packing", dispatch: "Dispatch" };
const KEY = "pt-department";
const deptStatus = (d: Dept): StageStatus => (d.orders === 0 ? "no-data" : d.delayed > 0 ? "delayed" : d.percent != null && d.percent >= 100 ? "completed" : d.completed > 0 ? "in-progress" : d.attention > 0 ? "attention" : "pending");

export function DepartmentsReport() {
  const filters = useTrackingFilters("departments");
  const { ref, print } = usePrint();
  const [key, setKey] = useState<string | undefined>(() => (typeof window === "undefined" ? undefined : sessionStorage.getItem(KEY) ?? undefined));
  useEffect(() => { try { if (key) sessionStorage.setItem(KEY, key); } catch { /* storage unavailable */ } }, [key]);
  const { data, loading, error, reload } = useReport<DeptResult>(
    () => productionTrackingApi.departments({ ...filters.params, department: key }) as Promise<DeptResult>, [filters.params, key],
  );
  const sel = data?.selected ?? null;
  const th = "sticky top-0 z-10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const td = "border-b px-2 py-1.5 align-middle";

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-y-auto p-4 lg:p-6" data-pt-page="departments">
      <PageHeader icon={Factory} title="Department-wise Production" subtitle="Planned and completed work of every stage across the selected orders — each in its own unit." />
      <FilterBar filters={filters} stageOptions={[]} onPrint={print} loading={loading} onRefresh={reload} exportExtra={{ report: "departments", department: sel?.key ?? key }} />
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="note">More than 2,000 orders match — only the newest 2,000 are included.</div>}

      {!data && loading ? (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : !data ? <ErrorState error={error} onRetry={reload} /> : data.departments.length === 0 ? (
        <div className="rounded-xl border bg-card p-10 text-center text-sm text-muted-foreground" data-pt-empty>No orders match these filters.</div>
      ) : (
        <>
          <div className="grid shrink-0 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6" data-pt-departments>
            {data.departments.map((d) => {
              const st = deptStatus(d);
              const active = sel?.key === d.key;
              return (
                <button key={d.key} type="button" onClick={() => setKey(d.key)} disabled={d.orders === 0} aria-pressed={active}
                  className={cn("rounded-xl border bg-card p-3 text-left shadow-sm transition hover:border-blue-400 disabled:cursor-default disabled:opacity-60",
                    active && "border-blue-600 ring-2 ring-blue-600/30")} data-department={d.key} data-status={st}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold" title={d.name}>{d.name}</div>
                      <div className="text-[10.5px] uppercase tracking-wide text-muted-foreground">{GROUP_LABEL[d.group]} · {d.orders} order{d.orders === 1 ? "" : "s"}</div>
                    </div>
                    <span className={cn("text-base font-bold tabular-nums", STATUS_TONE[st].text)}>{d.percent != null ? `${Math.round(d.percent)}%` : "—"}</span>
                  </div>
                  <div className="mt-1.5 text-[11px] tabular-nums text-muted-foreground">{fmtQty(d.completed)} / {qtyWithUnit(d.planned, d.unit)}</div>
                  <ProgressBar percent={d.percent} status={st} className="mt-1" />
                  <div className="mt-1.5 flex flex-wrap gap-x-2 text-[10.5px]">
                    <span className="text-emerald-700 dark:text-emerald-300">{d.completedOrders} done</span>
                    {d.delayed > 0 && <span className="text-red-700 dark:text-red-300">{d.delayed} delayed</span>}
                    {d.attention > 0 && <span className="text-orange-700 dark:text-orange-300">{d.attention} should have started</span>}
                    <span className="text-muted-foreground">pending {qtyWithUnit(d.pending, d.unit)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {sel && (
            <div className="flex shrink-0 flex-col gap-3 xl:flex-row" data-pt-department-detail={sel.key}>
              <div className="flex min-h-[420px] min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
                <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                  <span className="text-sm font-semibold">{sel.name} — orders</span>
                  <span className="text-xs text-muted-foreground">{sel.orders.length} order{sel.orders.length === 1 ? "" : "s"} · Completed {qtyWithUnit(sel.completed, sel.unit)} of {qtyWithUnit(sel.planned, sel.unit)}</span>
                </div>
                <div className="pt-scroll max-h-[60vh] min-h-0 flex-1 overflow-auto">
                  <table className="w-full border-separate border-spacing-0 text-xs" data-pt-department-orders>
                    <thead><tr>
                      <th className={th}>Order No</th><th className={th}>Customer</th><th className={th}>Style</th>
                      <th className={cn(th, "text-right")}>Planned{sel.unit ? ` (${sel.unit})` : ""}</th><th className={cn(th, "text-right")}>Completed</th><th className={cn(th, "text-right")}>Remaining</th>
                      <th className={th}>Progress</th><th className={th}>Planned End</th><th className={th}>Dispatch Target</th><th className={th}>Status</th>
                    </tr></thead>
                    <tbody>
                      {sel.orders.map((o) => (
                        <tr key={o.id} className="hover:bg-muted/40" data-department-order={o.id}>
                          <td className={cn(td, "font-semibold")}>{o.workOrderNo}</td>
                          <td className={cn(td, "max-w-[160px] truncate")} title={o.customer ?? undefined}>{o.customer ?? "—"}</td>
                          <td className={td}>{o.style ?? "—"}</td>
                          <td className={cn(td, "text-right tabular-nums")}>{fmtQty(o.stage.planned)}</td>
                          <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(o.stage.completed)}</td>
                          <td className={cn(td, "text-right tabular-nums")}>{fmtQty(o.stage.remaining)}</td>
                          <td className={cn(td, "w-28")}><div className="mb-0.5 text-[11px]">{o.stage.percent != null ? `${o.stage.percent}%` : "—"}</div><ProgressBar percent={o.stage.percent} status={o.stage.status} /></td>
                          <td className={td}>{fmtDate(o.stage.planEnd)}</td>
                          <td className={td}>{fmtDate(o.deliveryDate)}</td>
                          <td className={td}><StatusBadge status={o.stage.status} />{o.stage.delayDays ? <span className="ml-1 text-[11px] text-red-700 dark:text-red-300">{o.stage.delayDays} d late</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {sel.workersKind && (
                <div className="flex w-full shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm xl:w-[420px]" data-pt-workers>
                  <div className="border-b px-3 py-2 text-sm font-semibold">{sel.workersKind === "factory" ? "Factories / lines" : "Subcontractors"}</div>
                  {sel.workers.length === 0 ? (
                    <p className="p-6 text-center text-xs text-muted-foreground">No entries yet for these orders.</p>
                  ) : (
                    <table className="w-full text-xs">
                      <thead className="bg-muted"><tr>
                        <th className="px-2 py-1.5 text-left">{sel.workersKind === "factory" ? "Factory" : "Subcontractor"}</th>
                        <th className="px-2 py-1.5 text-right">Orders</th><th className="px-2 py-1.5 text-right">Sent</th><th className="px-2 py-1.5 text-right">Received</th>
                        <th className="px-2 py-1.5 text-right">{sel.workersKind === "factory" ? "Repair Sent" : "Returned"}</th><th className="px-2 py-1.5 text-right">Completed</th>
                      </tr></thead>
                      <tbody>
                        {sel.workers.map((w) => (
                          <tr key={w.name} className="border-t" data-worker={w.name}>
                            <td className="px-2 py-1.5 font-medium">{w.name}</td><td className="px-2 py-1.5 text-right tabular-nums">{w.orders}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtQty(w.sent)}</td><td className="px-2 py-1.5 text-right tabular-nums">{fmtQty(w.received)}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{fmtQty(w.returned)}</td><td className="px-2 py-1.5 text-right font-semibold tabular-nums">{fmtQty(w.completed)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
                    {sel.workersKind === "factory" ? "From Order Manufacturing Entry. Completed = Received − pieces sent back for repair." : "From Outside Process receipts. Completed = gross received."}
                  </p>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
