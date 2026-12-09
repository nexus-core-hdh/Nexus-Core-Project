"use client";

// Production Tracking → Production Overview. Management KPIs and charts over the filtered orders —
// every figure from the backend's overview (the ERP's own transactions). Quantities are only ever
// charted within one unit: the Planned vs Completed chart shows the piece stages (Pcs); yarn and
// fabric (Kg …) are their own tiles, per unit; department progress is in %.
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { STATUS_LABEL, STATUS_TONE, fmtCompact, fmtDate, fmtQty, type OrderStatus, type StageColumn } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, ProgressBar, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { AlertTriangle, CheckCircle2, ClipboardList, Clock, Gauge, LayoutDashboard, Package, ShoppingCart, Timer, Truck, Waves, Layers } from "lucide-react";

interface Dept { key: string; name: string; group: string; unit: string | null; orders: number; planned: number; completed: number; pending: number; percent: number | null; delayed: number }
interface Overview {
  today: string; truncated: boolean;
  kpis: {
    totalOrders: number; activeOrders: number; orderQty: number; completed: number; inProgress: number; pending: number; delayed: number;
    cutQty: number; packedQty: number; dispatchedQty: number; pendingDispatchQty: number; averageCompletion: number | null; nearDeadline: number;
    yarn: { unit: string; planned: number; completed: number }[]; fabric: { unit: string; planned: number; completed: number }[];
  };
  departments: Dept[];
  statusDistribution: { status: OrderStatus; orders: number }[];
  customers: { customer: string; orders: number; quantity: number; dispatched: number }[];
  delayedOrders: { id: number; workOrderNo: string | null; customer: string | null; deliveryDate: string | null; stages: string[]; maxDelayDays: number | null }[];
  nearDeadlineOrders: { id: number; workOrderNo: string | null; customer: string | null; deliveryDate: string | null; completion: number | null }[];
  dispatchPerformance: { due: number; onTime: number; late: number; open: number };
}

// Validated two-series palette (dataviz validator, light + dark): Planned blue, Completed green.
const SERIES = "[--pt-planned:#2563eb] [--pt-done:#059669] dark:[--pt-planned:#3b82f6] dark:[--pt-done:#10b981]";
const AXIS = { fontSize: 11, fill: "var(--muted-foreground)" };

function Kpi({ icon: Icon, label, value, sub, tone = "blue", ring }: { icon: typeof Gauge; label: string; value: string; sub?: string; tone?: "blue" | "green" | "orange" | "red" | "violet" | "slate"; ring?: number | null }) {
  const tones = {
    blue: "from-blue-50 text-blue-700 dark:from-blue-950/40 dark:text-blue-300", green: "from-emerald-50 text-emerald-700 dark:from-emerald-950/40 dark:text-emerald-300",
    orange: "from-orange-50 text-orange-700 dark:from-orange-950/40 dark:text-orange-300", red: "from-red-50 text-red-700 dark:from-red-950/40 dark:text-red-300",
    violet: "from-violet-50 text-violet-700 dark:from-violet-950/40 dark:text-violet-300", slate: "from-slate-50 text-slate-700 dark:from-slate-900/50 dark:text-slate-300",
  }[tone];
  return (
    <div className={cn("flex items-center gap-3 rounded-xl border bg-gradient-to-br to-card p-3 shadow-sm", tones)} data-kpi={label}>
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/70 shadow-sm dark:bg-white/10"><Icon className="h-5 w-5" /></div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-foreground/80">{label}</div>
        <div className="text-xl font-bold leading-tight text-foreground tabular-nums" data-kpi-value>{value}</div>
        {sub && <div className="truncate text-[11px]">{sub}</div>}
      </div>
      {ring != null && (
        <svg viewBox="0 0 36 36" className="h-12 w-12 shrink-0 -rotate-90" aria-label={`${ring}%`}>
          <circle cx="18" cy="18" r="15" fill="none" className="stroke-muted" strokeWidth="3.5" />
          <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeDasharray={`${(Math.min(100, ring) / 100) * 94.2} 94.2`} />
          <text x="18" y="18" className="rotate-90 fill-foreground text-[8px] font-semibold" textAnchor="middle" dominantBaseline="central" transform="rotate(90 18 18)">{Math.round(ring)}%</text>
        </svg>
      )}
    </div>
  );
}

function Panel({ title, icon: Icon, children, className, action }: { title: string; icon: typeof Gauge; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <section className={cn("rounded-xl border bg-card p-4 shadow-sm", className)}>
      <div className="mb-3 flex items-center gap-2"><Icon className="h-4 w-4 text-blue-700 dark:text-blue-300" /><h2 className="text-sm font-semibold">{title}</h2>{action && <div className="ml-auto">{action}</div>}</div>
      {children}
    </section>
  );
}

const Empty = ({ text }: { text: string }) => <p className="py-8 text-center text-xs text-muted-foreground">{text}</p>;

export function OverviewDashboard() {
  const filters = useTrackingFilters("overview");
  const { ref, print } = usePrint();
  const { data, loading, error, reload } = useReport<Overview>(() => productionTrackingApi.overview(filters.params) as Promise<Overview>, [filters.params]);
  const k = data?.kpis;
  const pct = (n: number) => (k && k.totalOrders ? Math.round((n / k.totalOrders) * 100) : 0);
  const stageOptions: StageColumn[] = (data?.departments ?? []).map((d) => ({ key: d.key, name: d.name, group: d.group as StageColumn["group"], unit: d.unit }));
  const pcsStages = (data?.departments ?? []).filter((d) => d.unit === "Pcs" && d.orders > 0);

  return (
    <div ref={ref} className="flex flex-col gap-4 p-4 lg:p-6" data-pt-page="overview">
      <PageHeader icon={LayoutDashboard} title="Order to Dispatch — Production Overview" subtitle="Complete tracking of the selected orders from order date to dispatch." />
      <FilterBar filters={filters} stageOptions={stageOptions} onPrint={print} loading={loading} onRefresh={reload} />
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="note">More than 2,000 orders match — only the newest 2,000 are included.</div>}

      {!data && loading ? (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">{Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : !data || !k ? (
        <ErrorState error={error} onRetry={reload} />
      ) : k.totalOrders === 0 ? (
        <div className="rounded-xl border bg-card p-10 text-center" data-pt-empty><p className="text-sm font-medium">No orders match these filters</p><p className="text-xs text-muted-foreground">Change or reset the filters.</p></div>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5" data-pt-kpis>
            <Kpi icon={ShoppingCart} label="Total Orders" value={fmtQty(k.totalOrders)} sub={`${k.activeOrders} active (open, not dispatched)`} />
            <Kpi icon={CheckCircle2} label="Completed" value={fmtQty(k.completed)} sub={`${pct(k.completed)}% of orders`} tone="green" ring={pct(k.completed)} />
            <Kpi icon={Clock} label="In Progress" value={fmtQty(k.inProgress)} sub={`${pct(k.inProgress)}% of orders · ${k.pending} not started`} tone="orange" ring={pct(k.inProgress)} />
            <Kpi icon={AlertTriangle} label="Delayed" value={fmtQty(k.delayed)} sub={`${pct(k.delayed)}% of orders`} tone="red" ring={pct(k.delayed)} />
            <Kpi icon={Truck} label="Dispatched" value={`${fmtQty(k.dispatchedQty)} Pcs`} sub={`of ${fmtQty(k.orderQty)} Pcs ordered`} tone="violet" ring={k.orderQty ? (k.dispatchedQty / k.orderQty) * 100 : null} />
            <Kpi icon={ClipboardList} label="Total Order Quantity" value={`${fmtQty(k.orderQty)} Pcs`} tone="slate" />
            <Kpi icon={Package} label="Pending Dispatch" value={`${fmtQty(k.pendingDispatchQty)} Pcs`} sub={`${fmtQty(k.packedQty)} Pcs packed`} tone="orange" />
            <Kpi icon={Gauge} label="Average Order Completion" value={k.averageCompletion != null ? `${k.averageCompletion}%` : "—"} sub="mean of the stages planned per order" tone="blue" />
            <Kpi icon={Timer} label="Near Dispatch Deadline" value={fmtQty(k.nearDeadline)} sub="target within 7 days, not dispatched" tone="red" />
            <div className="flex flex-col justify-center gap-1 rounded-xl border bg-card p-3 text-xs shadow-sm" data-kpi="materials">
              <div className="flex items-center gap-1 font-medium"><Waves className="h-3.5 w-3.5 text-blue-700" />Yarn received / required</div>
              {k.yarn.length ? k.yarn.map((y) => <div key={y.unit} className="tabular-nums">{fmtQty(y.completed)} / {fmtQty(y.planned)} {y.unit}</div>) : <div className="text-muted-foreground">No yarn requirement</div>}
              <div className="mt-1 flex items-center gap-1 font-medium"><Layers className="h-3.5 w-3.5 text-blue-700" />Fabric received / required</div>
              {k.fabric.length ? k.fabric.map((y) => <div key={y.unit} className="tabular-nums">{fmtQty(y.completed)} / {fmtQty(y.planned)} {y.unit}</div>) : <div className="text-muted-foreground">No fabric requirement</div>}
            </div>
          </div>

          <div className={cn("grid gap-4 xl:grid-cols-5", SERIES)}>
            <Panel title="Production Planned vs Completed (Pcs)" icon={Gauge} className="xl:col-span-3">
              {pcsStages.length ? (
                <div className="h-72" data-chart="planned-vs-completed">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={pcsStages} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="name" tick={AXIS} interval={0} tickLine={false} axisLine={{ stroke: "var(--border)" }} />
                      <YAxis tick={AXIS} tickFormatter={fmtCompact} tickLine={false} axisLine={false} width={44} />
                      <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} formatter={(v: number, n: string) => [`${fmtQty(v)} Pcs`, n]} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                      <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" />
                      <Bar dataKey="planned" name="Planned" fill="var(--pt-planned)" radius={[4, 4, 0, 0]} maxBarSize={22} />
                      <Bar dataKey="completed" name="Completed" fill="var(--pt-done)" radius={[4, 4, 0, 0]} maxBarSize={22} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty text="No piece stages planned for these orders." />}
            </Panel>

            <Panel title="Order Status Distribution" icon={ClipboardList} className="xl:col-span-2">
              <div className="space-y-3" data-chart="status-distribution">
                {data.statusDistribution.map((s) => (
                  <div key={s.status}>
                    <div className="mb-1 flex items-center justify-between text-xs"><StatusBadge status={s.status} /><span className="tabular-nums font-semibold">{s.orders} <span className="font-normal text-muted-foreground">({pct(s.orders)}%)</span></span></div>
                    <ProgressBar percent={pct(s.orders)} status={s.status} className="h-2" />
                  </div>
                ))}
              </div>
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title="Department-wise Progress" icon={Gauge}>
              <div className="space-y-2" data-chart="department-progress">
                {data.departments.filter((d) => d.orders > 0).map((d) => {
                  const st = d.delayed > 0 ? "delayed" : d.percent != null && d.percent >= 100 ? "completed" : d.completed > 0 ? "in-progress" : "pending";
                  return (
                    <div key={d.key} className="grid grid-cols-[minmax(120px,1fr)_2fr_auto] items-center gap-3 text-xs" title={`${d.orders} order(s) · ${fmtQty(d.pending)} ${d.unit ?? ""} remaining${d.delayed ? ` · ${d.delayed} delayed` : ""}`}>
                      <span className="truncate font-medium">{d.name}</span>
                      <ProgressBar percent={d.percent} status={st} className="h-2" />
                      <span className="w-44 text-right tabular-nums"><b className={STATUS_TONE[st].text}>{d.percent != null ? `${d.percent}%` : "—"}</b> <span className="text-muted-foreground">{fmtQty(d.completed)} / {fmtQty(d.planned)} {d.unit ?? ""}</span></span>
                    </div>
                  );
                })}
                {!data.departments.some((d) => d.orders > 0) && <Empty text="Nothing planned or booked yet." />}
              </div>
            </Panel>

            <Panel title="Customer-wise Order Quantity (Pcs)" icon={ShoppingCart}>
              {data.customers.length ? (
                <div style={{ height: Math.max(160, Math.min(10, data.customers.length) * 34 + 30) }} data-chart="customers">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.customers.slice(0, 10)} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                      <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis type="number" tick={AXIS} tickFormatter={fmtCompact} tickLine={false} axisLine={false} />
                      <YAxis type="category" dataKey="customer" tick={AXIS} width={130} tickLine={false} axisLine={false} />
                      <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} contentStyle={{ fontSize: 12, borderRadius: 8 }}
                        formatter={(v: number, _n, p: any) => [`${fmtQty(v)} Pcs · ${p.payload.orders} order(s) · ${fmtQty(p.payload.dispatched)} dispatched`, "Order quantity"]} />
                      <Bar dataKey="quantity" name="Order quantity" fill="#2563eb" radius={[0, 4, 4, 0]} maxBarSize={18}>
                        {data.customers.slice(0, 10).map((c) => <Cell key={c.customer} fill="#2563eb" />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty text="No customers." />}
              {data.customers.length > 10 && <p className="mt-1 text-[11px] text-muted-foreground">Top 10 of {data.customers.length} customers.</p>}
            </Panel>
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Panel title="Delayed Orders" icon={AlertTriangle} className="xl:col-span-2">
              {data.delayedOrders.length ? (
                <table className="w-full text-xs" data-chart="delayed-orders">
                  <thead><tr className="text-left text-[10.5px] uppercase tracking-wide text-muted-foreground"><th className="py-1">Order</th><th>Customer</th><th>Dispatch Target</th><th>Delayed stages</th><th className="text-right">Max delay</th></tr></thead>
                  <tbody>{data.delayedOrders.map((o) => (
                    <tr key={o.id} className="border-t"><td className="py-1.5 font-medium">{o.workOrderNo}</td><td>{o.customer ?? "—"}</td><td>{fmtDate(o.deliveryDate)}</td><td>{o.stages.join(", ")}</td><td className="text-right font-semibold text-red-700 dark:text-red-300">{o.maxDelayDays != null ? `${o.maxDelayDays} d` : "—"}</td></tr>
                  ))}</tbody>
                </table>
              ) : <Empty text="No delayed orders — nothing is past its Production Plan or Dispatch Target." />}
              <Link href="/production-tracking/orders" className="mt-2 inline-block text-xs text-blue-700 hover:underline dark:text-blue-300">Open Multi-Order Progress →</Link>
            </Panel>

            <Panel title="Dispatch Performance" icon={Truck}>
              <div className="grid grid-cols-2 gap-2 text-xs" data-chart="dispatch-performance">
                {([["Due (target passed)", data.dispatchPerformance.due, "pending"], ["Dispatched on time", data.dispatchPerformance.onTime, "completed"], ["Dispatched late", data.dispatchPerformance.late, "attention"], ["Still open", data.dispatchPerformance.open, "delayed"]] as const).map(([l, v, st]) => (
                  <div key={l} className={cn("rounded-lg p-3", STATUS_TONE[st].soft)}><div className="text-muted-foreground">{l}</div><div className={cn("text-xl font-bold tabular-nums", STATUS_TONE[st].text)}>{v}</div></div>
                ))}
              </div>
              <h3 className="mb-1 mt-3 text-xs font-semibold">Near the deadline (7 days)</h3>
              {data.nearDeadlineOrders.length ? data.nearDeadlineOrders.map((o) => (
                <div key={o.id} className="flex items-center justify-between border-t py-1 text-xs"><span className="font-medium">{o.workOrderNo}</span><span>{fmtDate(o.deliveryDate)}</span><span className="tabular-nums">{o.completion != null ? `${o.completion}%` : "—"}</span></div>
              )) : <p className="text-xs text-muted-foreground">None.</p>}
            </Panel>
          </div>
          <p className="text-[11px] text-muted-foreground">Generated {fmtDate(data.today)} · {STATUS_LABEL.completed} = fully dispatched; {STATUS_LABEL.delayed} = a stage past its Production Plan end or the Dispatch Target passed.</p>
        </>
      )}
    </div>
  );
}
