"use client";

import * as React from "react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import { ArrowDown, ArrowUp, Boxes, ShoppingBag, ShoppingCart, TrendingUp } from "lucide-react";

import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { kpis, type Kpi } from "./dashboard-data";
import { useDashboardDateRange } from "./dashboard-date-range";
import { toDayBounds } from "./order-kpi-data";
import { fetchInventoryValueKpi, fetchPurchaseKpi, formatPkr, formatPkrCompact, type InventoryValueKpi, type PurchaseKpi } from "./purchase-inventory-kpi-data";
import { TruncatedTitle } from "./truncated-title";

const ICONS: Record<Kpi["icon"], typeof ShoppingBag> = {
  sales: ShoppingBag,
  purchases: ShoppingCart,
  profit: TrendingUp,
  inventory: Boxes
};

const ICON_STYLES: Record<Kpi["icon"], string> = {
  sales: "bg-violet-100 text-violet-600 dark:bg-violet-500/15 dark:text-violet-400",
  purchases: "bg-blue-100 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400",
  profit: "bg-emerald-100 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400",
  inventory: "bg-orange-100 text-orange-600 dark:bg-orange-500/15 dark:text-orange-400"
};

/** The one card layout every KPI here uses (unchanged design): icon, label, value, footer, sparkline. */
function KpiCardShell({ id, icon, label, value, valueTitle, footer, spark, up, testId }: {
  id: string;
  icon: Kpi["icon"];
  label: string;
  value: React.ReactNode;
  valueTitle?: string;
  footer: React.ReactNode;
  spark: number[] | null; // null = no sparkline (no history for it)
  up: boolean;
  testId?: string;
}) {
  const Icon = ICONS[icon];
  const sparkData = (spark ?? []).map((v, i) => ({ i, v }));
  return (
    <Card className="gap-3 py-4" data-testid={testId}>
      <CardContent className="px-4">
        <div className="flex items-center gap-3">
          <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", ICON_STYLES[icon])}>
            <Icon className="size-5" />
          </div>
          <div className="min-w-0">
            <TruncatedTitle as="p" className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {label}
            </TruncatedTitle>
            {/* A div, not a p: while loading, the value is a Skeleton (a div), which a <p> may not contain. */}
            <div className="text-xl leading-tight font-semibold tabular-nums" title={valueTitle} data-kpi-value>{value}</div>
          </div>
        </div>
        <div className="mt-3 flex min-h-8 items-center justify-between gap-2">
          {footer}
          {spark && (
            <div className="h-8 w-16 shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={sparkData} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={up ? "var(--chart-1)" : "var(--destructive)"} stopOpacity={0.35} />
                      <stop offset="100%" stopColor={up ? "var(--chart-1)" : "var(--destructive)"} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <Area
                    type="monotone"
                    dataKey="v"
                    stroke={up ? "var(--chart-1)" : "var(--destructive)"}
                    strokeWidth={1.5}
                    fill={`url(#spark-${id})`}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Total Sales / Total Profit — still the static placeholder data (dashboard-data.ts), rendered as before. */
function StaticKpiCard({ kpi }: { kpi: Kpi }) {
  return (
    <KpiCardShell
      id={kpi.key}
      icon={kpi.icon}
      label={kpi.label}
      value={kpi.value}
      up={kpi.trend === "up"}
      spark={kpi.spark}
      footer={
        <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", kpi.trend === "up" ? "text-emerald-600" : "text-red-600")}>
          {kpi.trend === "up" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
          {kpi.change}
          <span className="text-muted-foreground font-normal">&nbsp;from last month</span>
        </span>
      }
    />
  );
}

const Muted = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <span className={cn("text-muted-foreground text-[11px] leading-tight", className)}>{children}</span>
);
const LoadingValue = () => <Skeleton className="mt-0.5 h-6 w-28" />;
const LoadingFooter = () => <Skeleton className="h-3 w-24" />;

/** Re-reads when the browser tab becomes visible again (data may have changed in another window). */
function useVisibleRefresh() {
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") setTick((t) => t + 1); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return tick;
}

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

/** Total Purchases — NET booked (approved + posted) purchase invoices − purchase returns in the dashboard's date range. */
function PurchasesKpiCard({ refresh }: { refresh: number }) {
  const { range } = useDashboardDateRange();
  const bounds = toDayBounds(range);
  const fromMs = bounds?.from.getTime();
  const toMs = bounds?.to.getTime();
  const [state, setState] = React.useState<Load<PurchaseKpi>>({ status: "loading" });

  React.useEffect(() => {
    if (fromMs === undefined || toMs === undefined) return; // range cleared — keep the last result
    let cancelled = false;
    setState((s) => (s.status === "ready" ? s : { status: "loading" }));
    fetchPurchaseKpi(new Date(fromMs), new Date(toMs))
      .then((data) => { if (!cancelled) setState({ status: "ready", data }); })
      .catch((e: any) => { if (!cancelled) setState({ status: "error", message: e?.message || "Could not load purchases" }); });
    return () => { cancelled = true; };
  }, [fromMs, toMs, refresh]);

  const label = kpiLabel("purchases");
  if (state.status !== "ready") {
    return (
      <KpiCardShell id="purchases" icon="purchases" label={label} up spark={null} testId="kpi-purchases"
        value={state.status === "loading" ? <LoadingValue /> : "—"}
        footer={state.status === "loading" ? <LoadingFooter /> : <Muted className="text-red-600" >Couldn&apos;t load purchases</Muted>} />
    );
  }
  const k = state.data;
  const up = k.trendPct === null || k.trendPct >= 0;
  return (
    <KpiCardShell id="purchases" icon="purchases" label={label} up={up} spark={k.spark} testId="kpi-purchases"
      value={formatPkrCompact(k.total)}
      valueTitle={k.returnCount
        ? `Net ${formatPkr(k.total)} = purchases ${formatPkr(k.purchasesTotal)} (${k.count} invoice${k.count === 1 ? "" : "s"}) − returns ${formatPkr(k.returnsTotal)} (${k.returnCount} return${k.returnCount === 1 ? "" : "s"}), posted, in the selected period`
        : `${formatPkr(k.total)} — ${k.count} posted purchase invoice${k.count === 1 ? "" : "s"} in the selected period`}
      footer={
        k.trendPct !== null ? (
          <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", up ? "text-emerald-600" : "text-red-600")}>
            {up ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
            {Math.abs(k.trendPct)}%
            <span className="text-muted-foreground font-normal">&nbsp;vs previous period</span>
          </span>
        ) : k.count === 0 && k.returnCount === 0 ? (
          <Muted>No posted purchases in this period</Muted>
        ) : (
          <Muted>No prior-period data</Muted>
        )
      }
    />
  );
}

/** Inventory Value — today's stock value (Inventory Card Stock Value, summed); a snapshot, so no trend. */
function InventoryValueKpiCard({ refresh }: { refresh: number }) {
  const [state, setState] = React.useState<Load<InventoryValueKpi>>({ status: "loading" });
  React.useEffect(() => {
    let cancelled = false;
    fetchInventoryValueKpi()
      .then((data) => { if (!cancelled) setState({ status: "ready", data }); })
      .catch((e: any) => { if (!cancelled) setState({ status: "error", message: e?.message || "Could not load inventory value" }); });
    return () => { cancelled = true; };
  }, [refresh]);

  const label = kpiLabel("inventory");
  if (state.status !== "ready") {
    return (
      <KpiCardShell id="inventory" icon="inventory" label={label} up spark={null} testId="kpi-inventory"
        value={state.status === "loading" ? <LoadingValue /> : "—"}
        footer={state.status === "loading" ? <LoadingFooter /> : <Muted className="text-red-600">Couldn&apos;t load inventory value</Muted>} />
    );
  }
  const k = state.data;
  const notes = [
    k.unpricedItems ? `${k.unpricedItems} item${k.unpricedItems === 1 ? "" : "s"} in stock without a cost — not included` : null,
    k.negativeStockItems ? `${k.negativeStockItems} item${k.negativeStockItems === 1 ? "" : "s"} with negative stock — valued 0` : null,
  ].filter(Boolean) as string[];
  return (
    <KpiCardShell id="inventory" icon="inventory" label={label} up spark={null} testId="kpi-inventory"
      value={formatPkrCompact(k.value)}
      valueTitle={`${formatPkr(k.value)} — ${k.valuedItems} item${k.valuedItems === 1 ? "" : "s"} valued at their latest receipt price`}
      footer={
        k.unpricedItems ? (
          <Muted className="text-amber-700 dark:text-amber-400"><span title={notes.join("\n")}>Excludes {k.unpricedItems} unpriced item{k.unpricedItems === 1 ? "" : "s"}</span></Muted>
        ) : k.valuedItems === 0 ? (
          <Muted>No stock in hand</Muted>
        ) : (
          <Muted><span title={notes.join("\n") || undefined}>Current stock value</span></Muted>
        )
      }
    />
  );
}

const kpiLabel = (icon: Kpi["icon"]) => ({ sales: "Total Sales", purchases: "Total Purchases", profit: "Total Profit", inventory: "Inventory Value" })[icon];

export function KpiCards() {
  const refresh = useVisibleRefresh();
  const sales = kpis.find((k) => k.key === "sales")!;
  const profit = kpis.find((k) => k.key === "profit")!;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <StaticKpiCard kpi={sales} />
      <PurchasesKpiCard refresh={refresh} />
      <StaticKpiCard kpi={profit} />
      <InventoryValueKpiCard refresh={refresh} />
    </div>
  );
}
