import type { NavGroup } from "@/components/layout/sidebar/nav-main";
import {
  LayoutDashboard, ListChecks, Route, Factory, PackageSearch, CalendarRange, AlertTriangle, Truck, Timer, Layers, GanttChartSquare, Rows3, Users,
  CalendarCheck, ArrowRightLeft,
} from "lucide-react";
import { productionTrackingApi } from "@/lib/nexuscore-api";

// PRODUCTION TRACKING — its own top-level sidebar module (not a Reports submenu). Merged into the
// sidebar's groups like the Finance module (mergeFinanceErpModule): there are no backend menu-items
// rows for it. Shown only to users holding production-tracking:read (useProductionTrackingAccess).
// All eight report pages are live (Phase 2 reports added 2026-12-09), plus Production TNA (2026-12-12; its own
// production-tna permissions are checked on the screen and by the API). Line-wise TNA (2026-12-19): Line-wise TNA,
// Line-wise Gantt, Production Lines, Production Teams — their line-tna permissions are checked on the screen and by the API.
// Phase B (2026-12-21): Line Daily Production (daily plan + actual) and Line Handovers, same line-tna permissions.
export const PRODUCTION_TRACKING_BASE = "/production-tracking";

export const PRODUCTION_TRACKING_NAV_GROUP: NavGroup = {
  title: "Production Tracking",
  items: [
    { title: "Production Overview", href: `${PRODUCTION_TRACKING_BASE}`, icon: LayoutDashboard },
    { title: "Production TNA", href: `${PRODUCTION_TRACKING_BASE}/tna`, icon: Timer },
    { title: "Line-wise TNA", href: `${PRODUCTION_TRACKING_BASE}/line-tna`, icon: Layers },
    { title: "Line-wise Gantt", href: `${PRODUCTION_TRACKING_BASE}/line-gantt`, icon: GanttChartSquare },
    { title: "Line Daily Production", href: `${PRODUCTION_TRACKING_BASE}/line-daily`, icon: CalendarCheck },
    { title: "Line Handovers", href: `${PRODUCTION_TRACKING_BASE}/line-handovers`, icon: ArrowRightLeft },
    { title: "Production Lines", href: `${PRODUCTION_TRACKING_BASE}/lines`, icon: Rows3 },
    { title: "Production Teams", href: `${PRODUCTION_TRACKING_BASE}/teams`, icon: Users },
    { title: "Multi-Order Progress", href: `${PRODUCTION_TRACKING_BASE}/orders`, icon: ListChecks },
    { title: "Order Lifecycle Details", href: `${PRODUCTION_TRACKING_BASE}/lifecycle`, icon: Route },
    { title: "Department-wise Production", href: `${PRODUCTION_TRACKING_BASE}/departments`, icon: Factory },
    { title: "Material Planning & Availability", href: `${PRODUCTION_TRACKING_BASE}/materials`, icon: PackageSearch },
    { title: "Daily Production Plan vs Actual", href: `${PRODUCTION_TRACKING_BASE}/daily`, icon: CalendarRange },
    { title: "Delayed & Pending Orders", href: `${PRODUCTION_TRACKING_BASE}/delayed`, icon: AlertTriangle },
    { title: "Dispatch Tracking", href: `${PRODUCTION_TRACKING_BASE}/dispatch`, icon: Truck },
  ],
};

/** Adds the module after the existing groups (once); left out when the user may not read it. */
export function mergeProductionTrackingModule(groups: NavGroup[], canRead: boolean): NavGroup[] {
  if (!canRead || groups.some((g) => g.title === PRODUCTION_TRACKING_NAV_GROUP.title)) return groups;
  return [...groups, PRODUCTION_TRACKING_NAV_GROUP];
}

let accessPromise: Promise<{ read: boolean; updatePlan: boolean }> | null = null;
/** The signed-in user's Production Tracking rights, asked once per page load (a failure = no access, asked again next time). */
export function loadProductionTrackingAccess() {
  accessPromise ??= productionTrackingApi.access().catch(() => { accessPromise = null; return { read: false, updatePlan: false }; });
  return accessPromise;
}
