"use client";

// Production Tracking → Daily Production Plan vs Actual. Actual = Order Manufacturing Entries of the
// filtered orders per day and Process (the entries Process Follow-up counts): Completed = Received −
// pieces sent back for repair. Plan = each order's Production Plan: its quantity is DUE on its Planned
// End (the plan says what is due by when; nothing is spread over days). The cumulative chart compares
// Completed to date with Due to date; work before the range is the opening balance.
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtCompact, fmtDate, fmtQty, fmtShortDate, type StageStatus } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, ProgressBar, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { CalendarRange } from "lucide-react";

interface Point { date: string; sent: number; received: number; repairSent: number; completed: number; due: number; cumCompleted: number; cumDue: number }
interface Proc {
  id: number; code: string | null; name: string; unit: string; hasEntries: boolean;
  opening: { completed: number; due: number };
  totals: { sent: number; received: number; repairSent: number; completed: number; due: number };
  closing: { cumCompleted: number; cumDue: number; gap: number };
  series: Point[];
}
interface Plan {
  workOrderId: number; workOrderNo: string | null; customer: string | null; processId: number; process: string; planStart: string | null; planEnd: string | null;
  planned: number | null; plannedFromOrder: boolean; completed: number; remaining: number | null; percent: number | null; status: StageStatus; delayDays: number | null;
}
interface DailyResult { today: string; truncated: boolean; from: string; to: string; days: string[]; processes: Proc[]; plans: Plan[]; orders: number }

// Validated two-series palette (same as the Overview): Due blue, Completed green.
const SERIES = "[--pt-planned:#2563eb] [--pt-done:#059669] dark:[--pt-planned:#3b82f6] dark:[--pt-done:#10b981]";
const AXIS = { fontSize: 11, fill: "var(--muted-foreground)" };
const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

export function DailyReport() {
  const filters = useTrackingFilters("daily");
  const { ref, print } = usePrint();
  const [from, setFrom] = useState(() => localDay(-29));
  const [to, setTo] = useState(() => localDay(0));
  const [processId, setProcessId] = useState<number | null>(null);
  const rangeOk = !!from && !!to && from <= to;
  const { data, loading, error, reload } = useReport<DailyResult>(
    () => (rangeOk ? productionTrackingApi.daily({ ...filters.params, from, to }) as Promise<DailyResult> : Promise.reject(Object.assign(new Error("From Date must be on or before To Date"), { status: 400 }))),
    [filters.params, from, to],
  );
  const proc = useMemo(() => data?.processes.find((p) => p.id === processId) ?? data?.processes.find((p) => p.totals.completed || p.totals.due) ?? data?.processes.find((p) => p.hasEntries) ?? data?.processes[0] ?? null, [data, processId]);
  const chart = useMemo(() => (proc?.series ?? []).map((p) => ({ ...p, label: fmtShortDate(p.date) })), [proc]);
  const th = "sticky top-0 z-10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const td = "border-b px-2 py-1.5 align-middle";
  const label = "mb-1 block text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground";

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-y-auto p-4 lg:p-6" data-pt-page="daily">
      <PageHeader icon={CalendarRange} title="Daily Production Plan vs Actual" subtitle="Pieces completed each day per process against the Production Plan quantities due by their planned end." />
      <FilterBar filters={filters} stageOptions={[]} onPrint={print} loading={loading} onRefresh={reload} exportExtra={{ report: "daily", from, to }} />
      <div className="pt-no-print flex shrink-0 flex-wrap items-end gap-3 rounded-xl border bg-card p-3 shadow-sm" data-pt-daily-range>
        <label><span className={label}>From Date</span><Input type="date" className="h-8 w-40 text-xs" value={from} onChange={(e) => setFrom(e.target.value)} data-daily="from" /></label>
        <label><span className={label}>To Date</span><Input type="date" className="h-8 w-40 text-xs" value={to} onChange={(e) => setTo(e.target.value)} data-daily="to" /></label>
        <label className="min-w-[220px]"><span className={label}>Process (chart)</span>
          <Select value={proc ? String(proc.id) : ""} onValueChange={(v) => setProcessId(Number(v))} disabled={!data?.processes.length}>
            <SelectTrigger className="h-8 text-xs" data-daily="process"><SelectValue placeholder="No process activity" /></SelectTrigger>
            <SelectContent>{(data?.processes ?? []).map((p) => <SelectItem key={p.id} value={String(p.id)} data-process-option={p.id}>{p.name}{p.hasEntries ? "" : " (no entries)"}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <p className="ml-auto max-w-md text-[11px] text-muted-foreground">Up to 92 days. A plan&apos;s quantity counts as due on its Planned End date; entries before From Date are the opening balance.</p>
      </div>

      {!data && loading ? (
        <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-64" />)}</div>
      ) : !data || error ? <ErrorState error={error} onRetry={reload} /> : !data.processes.some((p) => p.hasEntries) ? (
        <div className="rounded-xl border bg-card p-10 text-center" data-pt-empty>
          <p className="text-sm font-medium">No process entries or plans for these orders in this period</p>
          <p className="text-xs text-muted-foreground">Entries come from Order Manufacturing Entry; plans from each order&apos;s Production Plan.</p>
        </div>
      ) : (
        <>
          {proc && (
            <div className={cn("grid shrink-0 gap-3 xl:grid-cols-2", SERIES)} data-pt-daily-process={proc.id}>
              <div className="rounded-xl border bg-card p-3 shadow-sm">
                <div className="mb-2 text-sm font-semibold">{proc.name} — completed per day (Pcs)</div>
                <div className="h-64" data-chart="daily-completed">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={12} />
                      <YAxis tick={AXIS} tickFormatter={fmtCompact} tickLine={false} axisLine={false} width={44} />
                      <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} formatter={(v: number, n: string) => [`${fmtQty(v)} Pcs`, n]} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                      <Bar dataKey="completed" name="Completed" fill="var(--pt-done)" radius={[4, 4, 0, 0]} maxBarSize={18} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="rounded-xl border bg-card p-3 shadow-sm">
                <div className="mb-2 flex flex-wrap items-baseline gap-2 text-sm font-semibold">
                  {proc.name} — completed vs due to date (Pcs)
                  <span className={cn("text-xs font-medium", proc.closing.gap < 0 ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300")} data-daily-gap>
                    {proc.closing.gap < 0 ? `${fmtQty(-proc.closing.gap)} behind plan` : proc.closing.cumDue > 0 ? `${fmtQty(proc.closing.gap)} ahead of plan` : "no plan due"}
                  </span>
                </div>
                <div className="h-64" data-chart="cumulative">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chart} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: "var(--border)" }} minTickGap={12} />
                      <YAxis tick={AXIS} tickFormatter={fmtCompact} tickLine={false} axisLine={false} width={44} />
                      <Tooltip formatter={(v: number, n: string) => [`${fmtQty(v)} Pcs`, n]} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" />
                      <Line type="stepAfter" dataKey="cumDue" name="Due (plan)" stroke="var(--pt-planned)" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="cumCompleted" name="Completed" stroke="var(--pt-done)" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}

          <div className="shrink-0 overflow-hidden rounded-xl border bg-card shadow-sm">
            <div className="border-b px-3 py-2 text-sm font-semibold">Per process — {fmtDate(data.from)} to {fmtDate(data.to)} ({data.orders} orders, Pcs)</div>
            <div className="pt-scroll overflow-auto">
              <table className="w-full border-separate border-spacing-0 text-xs" data-pt-daily-totals>
                <thead><tr>
                  <th className={th}>Process</th><th className={cn(th, "text-right")}>Opening Completed</th><th className={cn(th, "text-right")}>Sent</th><th className={cn(th, "text-right")}>Received</th>
                  <th className={cn(th, "text-right")}>Repair Sent</th><th className={cn(th, "text-right")}>Completed</th><th className={cn(th, "text-right")}>Due in Period</th>
                  <th className={cn(th, "text-right")}>Completed to Date</th><th className={cn(th, "text-right")}>Due to Date</th><th className={cn(th, "text-right")}>Ahead / Behind</th>
                </tr></thead>
                <tbody>
                  {data.processes.map((p) => (
                    <tr key={p.id} className={cn("cursor-pointer hover:bg-muted/40", proc?.id === p.id && "bg-blue-50 dark:bg-slate-900")} onClick={() => setProcessId(p.id)} data-daily-row={p.id}>
                      <td className={cn(td, "font-semibold")}>{p.name}{!p.hasEntries && <span className="ml-1 text-[11px] font-normal text-muted-foreground">(no entries)</span>}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.opening.completed)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.totals.sent)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.totals.received)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.totals.repairSent)}</td>
                      <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(p.totals.completed)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.totals.due)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.closing.cumCompleted)}</td>
                      <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.closing.cumDue)}</td>
                      <td className={cn(td, "text-right tabular-nums font-semibold", p.closing.gap < 0 ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300")}>{p.closing.cumDue > 0 || p.closing.gap ? (p.closing.gap > 0 ? `+${fmtQty(p.closing.gap)}` : fmtQty(p.closing.gap)) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex min-h-[360px] shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
            <div className="border-b px-3 py-2 text-sm font-semibold">Day by day — completed (due) per process</div>
            <div className="pt-scroll max-h-[60vh] min-h-0 flex-1 overflow-auto">
              <table className="w-full border-separate border-spacing-0 text-xs" data-pt-daily-days>
                <thead><tr>
                  <th className={cn(th, "sticky left-0 z-20")}>Date</th>
                  {data.processes.map((p) => <th key={p.id} className={cn(th, "text-right", !p.hasEntries && "text-white/60")}>{p.name}</th>)}
                </tr></thead>
                <tbody>
                  {data.days.map((d, i) => (
                    <tr key={d} className={cn("hover:bg-muted/40", d === data.today && "bg-blue-50 dark:bg-slate-900")} data-daily-day={d}>
                      <td className={cn(td, "sticky left-0 z-10 whitespace-nowrap bg-card font-medium")}>{fmtDate(d)}</td>
                      {data.processes.map((p) => {
                        const x = p.series[i];
                        return (
                          <td key={p.id} className={cn(td, "text-right tabular-nums")} title={`Sent ${fmtQty(x.sent)} · Received ${fmtQty(x.received)} · Repair sent ${fmtQty(x.repairSent)}`}>
                            {x.completed || x.due ? <>{x.completed ? fmtQty(x.completed) : "0"}{x.due ? <span className="ml-1 text-blue-700 dark:text-blue-300">({fmtQty(x.due)} due)</span> : null}</> : <span className="text-muted-foreground">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="shrink-0 overflow-hidden rounded-xl border bg-card shadow-sm">
            <div className="border-b px-3 py-2 text-sm font-semibold">Production Plans of these orders ({data.plans.length})</div>
            {data.plans.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground" data-pt-no-plans>No Production Plan entered for these orders — open an order in Multi-Order Progress and use “Production Plan”.</p>
            ) : (
              <div className="pt-scroll max-h-[50vh] overflow-auto">
                <table className="w-full border-separate border-spacing-0 text-xs" data-pt-daily-plans>
                  <thead><tr>
                    <th className={th}>Order No</th><th className={th}>Customer</th><th className={th}>Process</th><th className={th}>Planned Start</th><th className={th}>Planned End</th>
                    <th className={cn(th, "text-right")}>Planned (Pcs)</th><th className={cn(th, "text-right")}>Completed</th><th className={cn(th, "text-right")}>Remaining</th><th className={th}>Progress</th><th className={th}>Status</th>
                  </tr></thead>
                  <tbody>
                    {data.plans.map((p) => (
                      <tr key={`${p.workOrderId}-${p.processId}`} className="hover:bg-muted/40" data-daily-plan={`${p.workOrderNo}|${p.process}`}>
                        <td className={cn(td, "font-semibold")}>{p.workOrderNo}</td>
                        <td className={cn(td, "max-w-[150px] truncate")}>{p.customer ?? "—"}</td>
                        <td className={td}>{p.process}</td>
                        <td className={td}>{fmtDate(p.planStart)}</td>
                        <td className={td}>{fmtDate(p.planEnd)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.planned)}{p.plannedFromOrder && <span className="ml-1 text-[10px] text-muted-foreground" title="No plan quantity — the order quantity">(order)</span>}</td>
                        <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(p.completed)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(p.remaining)}</td>
                        <td className={cn(td, "w-28")}><div className="mb-0.5 text-[11px]">{p.percent != null ? `${p.percent}%` : "—"}</div><ProgressBar percent={p.percent} status={p.status} /></td>
                        <td className={td}><StatusBadge status={p.status} />{p.delayDays ? <span className="ml-1 text-[11px] text-red-700 dark:text-red-300">{p.delayDays} d late</span> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
