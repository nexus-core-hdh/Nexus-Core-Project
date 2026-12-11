"use client";

// Production Tracking → Delayed & Pending Orders: every filtered order that is not completed and has
// an issue — a stage past its planned end, Dispatch past its target, a stage whose planned start passed
// with nothing done, a Dispatch Target within 7 days, nothing started at all, or no Dispatch Target —
// the most late first. Each order opens its full lifecycle.
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty, type OrderStatus } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, ProgressBar, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { OrderLifecycle } from "./order-lifecycle";
import { AlarmClock, AlertTriangle, CalendarX, ChevronDown, ChevronUp, CircleSlash, Hourglass, Truck, type LucideIcon } from "lucide-react";

type IssueKind = "stage-delayed" | "dispatch-overdue" | "not-started" | "near-deadline" | "nothing-started" | "no-target";
interface Issue { kind: IssueKind; stage: string | null; stageKey: string | null; delayDays: number | null; planStart: string | null; planEnd: string | null; remaining: number | null; unit: string | null; percent: number | null }
interface Row {
  id: number; workOrderNo: string | null; customer: string | null; style: string | null; orderDate: string | null; deliveryDate: string | null;
  orderQty: number; status: OrderStatus; completion: number | null; dispatched: number; daysToDelivery: number | null; currentStage: string | null; maxDelayDays: number | null; issues: Issue[];
}
interface DelayedResult { today: string; truncated: boolean; total: number; counts: Record<IssueKind, number>; rows: Row[] }

export const ISSUES: { kind: IssueKind; label: string; hint: string; icon: LucideIcon; cls: string }[] = [
  { kind: "dispatch-overdue", label: "Dispatch target passed", hint: "Not fully dispatched by the Dispatch Target", icon: Truck, cls: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/40 dark:text-red-300" },
  { kind: "stage-delayed", label: "Stage past planned end", hint: "A stage not finished by its Production Plan end", icon: AlertTriangle, cls: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/40 dark:text-red-300" },
  { kind: "not-started", label: "Should have started", hint: "Planned start passed, nothing done yet", icon: AlarmClock, cls: "bg-orange-50 text-orange-700 ring-orange-600/20 dark:bg-orange-950/40 dark:text-orange-300" },
  { kind: "near-deadline", label: "Dispatch within 7 days", hint: "Dispatch Target in the next 7 days, not dispatched", icon: Hourglass, cls: "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-950/40 dark:text-amber-300" },
  { kind: "nothing-started", label: "Nothing started", hint: "No stage has any work done", icon: CircleSlash, cls: "bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300" },
  { kind: "no-target", label: "No dispatch target", hint: "The Work Order has no Delivery Date", icon: CalendarX, cls: "bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300" },
];
const ISSUE = Object.fromEntries(ISSUES.map((i) => [i.kind, i])) as Record<IssueKind, (typeof ISSUES)[number]>;

export function DelayedReport() {
  const filters = useTrackingFilters("delayed");
  const { ref, print } = usePrint();
  const [issue, setIssue] = useState<IssueKind | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const { data, loading, error, reload } = useReport<DelayedResult>(
    () => productionTrackingApi.delayed({ ...filters.params, issue: issue ?? undefined }) as Promise<DelayedResult>, [filters.params, issue],
  );
  const th = "sticky top-0 z-10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const td = "border-b px-2 py-2 align-middle";

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-y-auto p-4 lg:p-6" data-pt-page="delayed">
      <PageHeader icon={AlertTriangle} title="Delayed & Pending Orders" subtitle="Orders not completed that are late, should have started, are close to their dispatch target or have not started." />
      <FilterBar filters={filters} stageOptions={[]} onPrint={print} loading={loading} onRefresh={reload} exportExtra={{ report: "delayed", issue: issue ?? undefined }} />
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="note">More than 2,000 orders match — only the newest 2,000 are included.</div>}

      {!data && loading ? (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : !data ? <ErrorState error={error} onRetry={reload} /> : (
        <>
          <div className="grid shrink-0 gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6" data-pt-issue-kpis>
            {ISSUES.map((i) => (
              <button key={i.kind} type="button" onClick={() => setIssue(issue === i.kind ? null : i.kind)} aria-pressed={issue === i.kind} title={i.hint}
                className={cn("flex items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm hover:border-blue-400", issue === i.kind && "border-blue-600 ring-2 ring-blue-600/30")} data-issue={i.kind}>
                <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ring-1", i.cls)}><i.icon className="h-4 w-4" /></span>
                <span className="min-w-0"><span className="block text-xl font-bold tabular-nums">{data.counts[i.kind] ?? 0}</span><span className="block truncate text-xs text-muted-foreground">{i.label}</span></span>
              </button>
            ))}
          </div>

          <div className="flex min-h-[480px] shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm" data-pt-grid>
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <span className="text-sm font-semibold">{issue ? ISSUE[issue].label : "All orders needing attention"}</span>
              <span className="text-xs text-muted-foreground" data-pt-count>{data.rows.length} of {data.total} order{data.total === 1 ? "" : "s"}</span>
              {issue && <Button size="sm" variant="ghost" className="pt-no-print h-7 text-xs" onClick={() => setIssue(null)}>Show all</Button>}
            </div>
            {data.rows.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1 p-10 text-center" data-pt-empty>
                <p className="text-sm font-medium">{data.total === 0 ? "No delayed or pending orders" : "No order has this issue"}</p>
                <p className="text-xs text-muted-foreground">For the selected filters.</p>
              </div>
            ) : (
              <div className="pt-scroll max-h-[75vh] min-h-0 flex-1 overflow-auto">
                <table className="w-full border-separate border-spacing-0 text-xs" data-pt-delayed-table>
                  <thead><tr>
                    <th className={th}>Order No</th><th className={th}>Customer</th><th className={th}>Style</th><th className={cn(th, "text-right")}>Order Qty</th>
                    <th className={th}>Dispatch Target</th><th className={cn(th, "text-right")}>Days Left</th><th className={th}>Completion</th><th className={th}>Current Stage</th>
                    <th className={th}>Issues</th><th className={th}>Status</th><th className={cn(th, "pt-no-print")} />
                  </tr></thead>
                  <tbody>
                    {data.rows.map((r) => {
                      const isOpen = open === r.id;
                      return (
                        <Fragment key={r.id}>
                          <tr className={cn("hover:bg-muted/40", isOpen && "bg-blue-50 dark:bg-slate-900")} data-delayed-row={r.id}>
                            <td className={cn(td, "font-semibold")}>{r.workOrderNo}</td>
                            <td className={cn(td, "max-w-[150px] truncate")} title={r.customer ?? undefined}>{r.customer ?? "—"}</td>
                            <td className={td}>{r.style ?? "—"}</td>
                            <td className={cn(td, "text-right tabular-nums")}>{fmtQty(r.orderQty)}</td>
                            <td className={td}>{fmtDate(r.deliveryDate)}</td>
                            <td className={cn(td, "text-right tabular-nums font-semibold", r.daysToDelivery != null && r.daysToDelivery < 0 ? "text-red-700 dark:text-red-300" : r.daysToDelivery != null && r.daysToDelivery <= 7 ? "text-amber-700 dark:text-amber-300" : "")} data-days-left>
                              {r.daysToDelivery == null ? "—" : r.daysToDelivery < 0 ? `${-r.daysToDelivery} d over` : `${r.daysToDelivery} d`}
                            </td>
                            <td className={cn(td, "w-28")}><div className="mb-0.5 text-[11px]">{r.completion != null ? `${r.completion}%` : "—"}</div><ProgressBar percent={r.completion} status={r.status} /></td>
                            <td className={td}>{r.currentStage ?? <span className="text-muted-foreground">Not started</span>}</td>
                            <td className={cn(td, "min-w-[240px]")}>
                              <div className="flex flex-wrap gap-1">
                                {r.issues.map((x, k) => {
                                  const t = ISSUE[x.kind];
                                  return (
                                    <span key={k} className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", t.cls)} data-issue-chip={x.kind}
                                      title={[t.hint, x.planStart && `Planned start ${fmtDate(x.planStart)}`, x.planEnd && `Planned end ${fmtDate(x.planEnd)}`, x.remaining != null && `Remaining ${fmtQty(x.remaining)}${x.unit ? ` ${x.unit}` : ""}`].filter(Boolean).join(" · ")}>
                                      <t.icon className="h-3 w-3" />{x.stage ? `${x.stage}` : t.label}{x.delayDays ? ` · ${x.delayDays} d` : ""}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td className={td}><StatusBadge status={r.status} /></td>
                            <td className={cn(td, "pt-no-print text-center")}>
                              <Button size="sm" variant="outline" className="h-7 border-blue-600/30 text-xs text-blue-700 dark:text-blue-300" onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen} data-view-details={r.id}>
                                Details{isOpen ? <ChevronUp className="ml-1 h-3.5 w-3.5" /> : <ChevronDown className="ml-1 h-3.5 w-3.5" />}
                              </Button>
                            </td>
                          </tr>
                          {isOpen && (
                            <tr data-order-detail={r.id}><td colSpan={11} className="border-b bg-blue-50/30 p-3 dark:bg-blue-950/10"><OrderLifecycle orderId={r.id} /></td></tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">Chips show the stage and how many days late it is; hover a chip for the planned dates and what remains.</p>
          </div>
        </>
      )}
    </div>
  );
}
