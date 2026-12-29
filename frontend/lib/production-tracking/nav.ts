import type { NavGroup } from "@/components/layout/sidebar/nav-main";
import {
  LayoutDashboard, ListChecks, Route, Factory, PackageSearch, CalendarRange, AlertTriangle, Truck, Timer, Layers, GanttChartSquare, Rows3, Users,
  CalendarCheck, ArrowRightLeft, Gauge, BarChart3, ClipboardCheck,
} from "lucide-react";
import { productionTrackingApi } from "@/lib/nexuscore-api";

// PRODUCTION TRACKING — its own top-level sidebar module (not a Reports submenu). Merged into the
// sidebar's groups like the Finance module (mergeFinanceErpModule): there are no backend menu-items
// rows for it. Shown only to users holding production-tracking:read (useProductionTrackingAccess).
// All eight report pages are live (Phase 2 reports added 2026-12-09), plus Production TNA (2026-12-12; its own
// production-tna permissions are checked on the screen and by the API). Line-wise TNA (2026-12-19): Line-wise TNA,
// Line-wise Gantt, Production Lines, Production Teams — their line-tna permissions are checked on the screen and by the API.
// Phase B (2026-12-21): Line Daily Production (daily plan + actual) and Line Handovers, same line-tna permissions.
// Phase C (2026-12-21): the TNA screens move to their own sidebar section, PRODUCTION TNA (below), with the TNA Dashboard
// and the line-wise Production Tracking Reports; the order reports stay here. Same routes, so links and tabs keep working.
// Process Flow, Dependencies and Order TNA planning are tabs / steps of the TNA Template screen, not separate pages.
export const PRODUCTION_TRACKING_BASE = "/production-tracking";

export const PRODUCTION_TRACKING_NAV_GROUP: NavGroup = {
  title: "Production Tracking",
  items: [
    { title: "Production Overview", href: `${PRODUCTION_TRACKING_BASE}`, icon: LayoutDashboard },
    { title: "Multi-Order Progress", href: `${PRODUCTION_TRACKING_BASE}/orders`, icon: ListChecks },
    { title: "Order Lifecycle Details", href: `${PRODUCTION_TRACKING_BASE}/lifecycle`, icon: Route },
    { title: "Department-wise Production", href: `${PRODUCTION_TRACKING_BASE}/departments`, icon: Factory },
    { title: "Material Planning & Availability", href: `${PRODUCTION_TRACKING_BASE}/materials`, icon: PackageSearch },
    { title: "Daily Production Plan vs Actual", href: `${PRODUCTION_TRACKING_BASE}/daily`, icon: CalendarRange },
    { title: "Delayed & Pending Orders", href: `${PRODUCTION_TRACKING_BASE}/delayed`, icon: AlertTriangle },
    { title: "Dispatch Tracking", href: `${PRODUCTION_TRACKING_BASE}/dispatch`, icon: Truck },
  ],
};

/** Task Center (2026-12-28): My / Department / Company TNA tasks; task-center permissions. */
export const TASK_CENTER_HREF = `${PRODUCTION_TRACKING_BASE}/task-center`;

/** PRODUCTION TNA — the brief's sidebar section (Line-wise TNA Phase C). Each screen checks its own permissions
 *  (production-tna / line-tna) on the screen and in the API. */
export const PRODUCTION_TNA_NAV_GROUP: NavGroup = {
  title: "Production TNA",
  items: [
    { title: "TNA Dashboard", href: `${PRODUCTION_TRACKING_BASE}/tna-dashboard`, icon: Gauge },
    { title: "Task Center", href: TASK_CENTER_HREF, icon: ClipboardCheck },
    { title: "Production TNA", href: `${PRODUCTION_TRACKING_BASE}/tna`, icon: Timer },
    { title: "Line-wise TNA", href: `${PRODUCTION_TRACKING_BASE}/line-tna`, icon: Layers },
    { title: "Line Daily Production", href: `${PRODUCTION_TRACKING_BASE}/line-daily`, icon: CalendarCheck },
    { title: "Line Handovers", href: `${PRODUCTION_TRACKING_BASE}/line-handovers`, icon: ArrowRightLeft },
    { title: "Line-wise Gantt", href: `${PRODUCTION_TRACKING_BASE}/line-gantt`, icon: GanttChartSquare },
    { title: "Production Tracking Reports", href: `${PRODUCTION_TRACKING_BASE}/line-reports`, icon: BarChart3 },
    { title: "Production Lines", href: `${PRODUCTION_TRACKING_BASE}/lines`, icon: Rows3 },
    { title: "Production Teams", href: `${PRODUCTION_TRACKING_BASE}/teams`, icon: Users },
  ],
};

/** Adds the modules after the existing groups (once each); left out when the user may not read Production Tracking.
 *  With Task Center alone (task-center:read, no production-tracking:read) only the Production TNA section with Task Center is added. */
export function mergeProductionTrackingModule(groups: NavGroup[], canRead: boolean, taskCenter = false): NavGroup[] {
  if (!canRead) {
    if (!taskCenter || groups.some((x) => x.title === PRODUCTION_TNA_NAV_GROUP.title)) return groups;
    return [...groups, { ...PRODUCTION_TNA_NAV_GROUP, items: PRODUCTION_TNA_NAV_GROUP.items.filter((i) => i.href === TASK_CENTER_HREF) }];
  }
  const out = [...groups];
  for (const g of [PRODUCTION_TRACKING_NAV_GROUP, PRODUCTION_TNA_NAV_GROUP]) if (!out.some((x) => x.title === g.title)) out.push(g);
  return out;
}

let accessPromise: Promise<{ read: boolean; updatePlan: boolean; taskCenter?: boolean }> | null = null;
/** The signed-in user's Production Tracking rights, asked once per page load (a failure = no access, asked again next time). */
export function loadProductionTrackingAccess() {
  accessPromise ??= productionTrackingApi.access().catch(() => { accessPromise = null; return { read: false, updatePlan: false }; });
  return accessPromise;
}
