// Browser harness for scripts/dashboard-kpi-cards.browser.test.mjs: the REAL dashboard KPI card row
// (kpi-cards.tsx) inside the REAL date-range provider, with a range the test can change
// (window.__setRange). dashboardApi is stubbed by the test (window.__api.*).
import * as React from "react";
import { createRoot } from "react-dom/client";
import { DashboardDateRangeProvider, useDashboardDateRange } from "@/app/[company]/(auth)/default/components/dashboard-date-range";
import { KpiCards } from "@/app/[company]/(auth)/default/components/kpi-cards";
import { formatPkr, formatPkrCompact, trendPct } from "@/app/[company]/(auth)/default/components/purchase-inventory-kpi-data";

(window as any).__fmt = { formatPkr, formatPkrCompact, trendPct };

function RangeControl() {
  const { setRange } = useDashboardDateRange();
  React.useEffect(() => {
    (window as any).__setRange = (from: string, to: string) => setRange({ from: new Date(from), to: new Date(to) });
  }, [setRange]);
  return null;
}

createRoot(document.getElementById("root")!).render(
  <DashboardDateRangeProvider>
    <RangeControl />
    <div style={{ width: 1200 }}><KpiCards /></div>
  </DashboardDateRangeProvider>,
);
