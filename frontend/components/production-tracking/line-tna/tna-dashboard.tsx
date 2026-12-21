"use client";

// Production TNA → TNA Dashboard (Line-wise TNA, Phase C): today's state of every approved line process — KPIs, the
// 14-day planned vs good trend, line efficiency (last 30 days), bottleneck processes and orders at risk. Every figure is
// computed by the server (legacy-erp/line-tna-reports.service.ts dashboard) from the daily plans and the line's Order
// Manufacturing Entry receipts, so a saved daily actual shows here on the next refresh.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, ArrowRightLeft, CheckCircle2, Factory, Gauge, LayoutDashboard, RefreshCw, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup } from "../tna/tna-lookup";
import { GANTT_STATUS_LABEL, GANTT_STATUS_TONE, NoAccess, fmtDate, fmtNum, useLineTnaAccess, type GanttStatus } from "./common";
import { EffCell, ReportTable, fmtPct } from "./line-reports-screen";

// The module's validated two-series pair (same as Daily Plan vs Actual): Planned blue, Good green.
const SERIES = "[--lr-plan:#2563eb] [--lr-good:#059669] dark:[--lr-plan:#3b82f6] dark:[--lr-good:#10b981]";
const AXIS = { fontSize: 11, fill: "var(--muted-foreground)" };

function Kpi({ icon: Icon, label, value, sub, tone, href }: { icon: typeof Gauge; label: string; value: ReactNode; sub?: ReactNode; tone?: "bad" | "good" | "warn"; href?: string }) {
  const body = (
    <div className={cn("h-full rounded-xl border bg-card p-3 shadow-sm", href && "transition-colors hover:bg-muted/50")}>
      <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"><Icon className="h-3.5 w-3.5" />{label}</div>
      <p className={cn("mt-1 text-2xl font-semibold tabular-nums", tone === "bad" && "text-red-600", tone === "good" && "text-emerald-600", tone === "warn" && "text-amber-600")}>{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
  return href ? <Link href={href} className="block" data-kpi-link={label}>{body}</Link> : body;
}

export function TnaDashboard() {
  const { access, error: accessError } = useLineTnaAccess();
  const [line, setLine] = useState<{ id: number | null; label: string }>({ id: null, label: "" });
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const load = useCallback(() => {
    const my = ++seq.current;
    setLoading(true); setError(null);
    lineTnaApi.dashboard({ lineIds: line.id ? String(line.id) : undefined })
      .then((r) => { if (my === seq.current) setData(r); })
      .catch((e) => { if (my === seq.current) { setData(null); setError(e?.message ?? "Couldn't load the dashboard"); } })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [line.id]);
  useEffect(() => { if (access?.read) load(); }, [access?.read, load]);

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="the TNA Dashboard" />;
  const k = data?.kpis;
  const trend = (data?.trend ?? []).map((t: any) => ({ ...t, label: t.date.slice(8) + "/" + t.date.slice(5, 7) }));
  const lines = (data?.lines ?? []).filter((l: any) => l.efficiency != null).map((l: any) => ({ ...l, label: l.lineCode }));

  return (
    <div className="space-y-4 p-4 md:p-6" data-tna-dashboard>
      <PageHeader icon={LayoutDashboard} title="TNA Dashboard" subtitle="Line-wise production against the TNA, from today's plans and actuals">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52"><TnaLookup source="line-tna" kind="line" value={line.id} display={line.label} placeholder="All lines" ariaLabel="Line filter"
            onChange={(o) => setLine({ id: o ? Number(o.id) : null, label: o ? `${o.code} — ${o.name}` : "" })} /></div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
        </div>
      </PageHeader>
      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}
      {!data && !error ? (
        <div className="grid gap-3 md:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : data && (
        <>
          {data.truncated && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">There are more line processes than the dashboard reads at once; filter by line for exact figures.</p>}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8" data-dashboard-kpis>
            <Kpi icon={Factory} label="Open orders" value={k.orders} sub={`${k.lines} line(s) at work`} href="/production-tracking/line-tna" />
            <Kpi icon={Timer} label="In progress" value={k.inProgress} sub={`${k.due} due to start`} href="/production-tracking/line-daily" />
            <Kpi icon={AlertTriangle} label="Delayed" value={k.delayed} tone={k.delayed ? "bad" : undefined} sub={`${k.critical} open critical`} href="/production-tracking/line-reports?report=delays" />
            <Kpi icon={CheckCircle2} label="Completed" value={k.completed} tone="good" sub={`of ${k.processes} line processes`} />
            <Kpi icon={Gauge} label="Today" value={fmtNum(k.todayGood)} sub={`planned ${fmtNum(k.todayPlan)}`} tone={k.todayPlan && k.todayGood < k.todayPlan ? "warn" : undefined} />
            <Kpi icon={Gauge} label="Last 7 days" value={fmtPct(k.weekAchievement)} sub={`${fmtNum(k.weekGood)} of ${fmtNum(k.weekPlan)}`} />
            <Kpi icon={Gauge} label="Efficiency 30 d" value={fmtPct(k.efficiency30)} sub={`quality ${fmtPct(k.quality30)}`} href="/production-tracking/line-reports?report=efficiency" />
            <Kpi icon={ArrowRightLeft} label="Handovers waiting" value={k.waitingHandovers} sub={`${fmtNum(k.waitingQty)} pcs`} tone={k.waitingHandovers ? "warn" : undefined} href="/production-tracking/line-handovers" />
          </div>

          <div className="flex flex-wrap gap-1.5" data-status-counts>
            {data.statusCounts.map((s: { status: GanttStatus; count: number }) => (
              <span key={s.status} className={cn("rounded-md px-2 py-1 text-xs", GANTT_STATUS_TONE[s.status].soft, GANTT_STATUS_TONE[s.status].text)} data-status-count={s.status}>
                {GANTT_STATUS_LABEL[s.status]} <b className="tabular-nums">{s.count}</b>
              </span>
            ))}
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <section className="rounded-xl border bg-card p-3 shadow-sm">
              <h3 className="text-sm font-semibold">Planned vs good — last 14 days</h3>
              <p className="mb-2 text-[11px] text-muted-foreground">All line processes measured in pieces. Planned = daily plans, or the schedule spread over its working days.</p>
              <div className={cn("h-60", SERIES)} data-dashboard-trend>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
                    <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} />
                    <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: number) => fmtNum(v)} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="plan" name="Planned" fill="var(--lr-plan)" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="good" name="Good" fill="var(--lr-good)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
            <section className="rounded-xl border bg-card p-3 shadow-sm">
              <h3 className="text-sm font-semibold">Line efficiency — last 30 days</h3>
              <p className="mb-2 text-[11px] text-muted-foreground">Good ÷ planned in the period.</p>
              {lines.length ? (
                <div className={cn("h-60", SERIES)} data-dashboard-efficiency>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={lines} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid vertical={false} stroke="var(--border)" />
                      <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} />
                      <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} unit="%" />
                      <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: number) => fmtPct(v)} labelFormatter={(l) => `Line ${l}`} />
                      <Bar dataKey="efficiency" name="Efficiency" fill="var(--lr-plan)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <p className="py-16 text-center text-sm text-muted-foreground">No line had a plan in the last 30 days.</p>}
            </section>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Orders at risk</h3>
              <ReportTable name="at-risk" rows={data.atRisk} rowKey={(r) => r.workOrderId} empty="No order has delayed line processes or a line finish after its delivery date." maxHeight="40vh" cols={[
                { key: "workOrderNo", header: "Order", className: "font-medium", cell: (r) => <Link href={`/production-tracking/line-tna?wo=${r.workOrderId}`} className="text-blue-700 hover:underline dark:text-blue-300">{r.workOrderNo}</Link> },
                { key: "customer", header: "Customer" }, { key: "deliveryDate", header: "Delivery", cell: (r) => fmtDate(r.deliveryDate) },
                { key: "plannedFinish", header: "Line Finish", cell: (r) => <span className={cn(r.deliveryDate && r.plannedFinish > r.deliveryDate && "font-medium text-red-600")}>{fmtDate(r.plannedFinish)}</span> },
                { key: "delayed", header: "Delayed", num: true }, { key: "maxDelayDays", header: "Max Delay", num: true, cell: (r) => (r.maxDelayDays ? `${r.maxDelayDays} d` : "") },
              ]} />
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Bottleneck processes</h3>
              <ReportTable name="bottlenecks" rows={data.bottlenecks} rowKey={(r) => r.processId} empty="No process is late or behind plan." maxHeight="40vh" cols={[
                { key: "processName", header: "Process", className: "font-medium" }, { key: "delayed", header: "Delayed", num: true },
                { key: "behindPlan", header: "Behind", num: true }, { key: "delayDays", header: "Delay Days", num: true }, { key: "balance", header: "Balance", num: true },
                { key: "awaitingReceipt", header: "Waiting In", num: true },
                { key: "topReasons", header: "Top Reason", cell: (r) => r.topReasons[0]?.reason ?? "—" },
              ]} />
            </section>
          </div>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Lines — last 30 days</h3>
            <ReportTable name="dashboard-lines" rows={data.lines} rowKey={(r) => r.lineId} empty="No line planned or produced anything in the last 30 days." maxHeight="40vh" cols={[
              { key: "lineCode", header: "Line", className: "font-medium" }, { key: "lineName", header: "Name" }, { key: "planned", header: "Planned", num: true },
              { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rejected", num: true },
              { key: "efficiency", header: "Efficiency", num: true, cell: (r) => <EffCell v={r.efficiency} /> },
              { key: "quality", header: "Quality", num: true, cell: (r) => fmtPct(r.quality) }, { key: "downtimeMinutes", header: "Downtime (min)", num: true },
            ]} />
          </section>
        </>
      )}
    </div>
  );
}
