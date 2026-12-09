import type { NavGroup } from "@/components/layout/sidebar/nav-main";
import {
  LayoutDashboard, ListChecks, Route, Factory, PackageSearch, CalendarRange, AlertTriangle, Truck,
} from "lucide-react";
import { productionTrackingApi } from "@/lib/nexuscore-api";

// PRODUCTION TRACKING — its own top-level sidebar module (not a Reports submenu). Merged into the
// sidebar's groups like the Finance module (mergeFinanceErpModule): there are no backend menu-items
// rows for it. Shown only to users holding production-tracking:read (useProductionTrackingAccess).
// Phase 1 pages are live; the Phase 2 reports are listed as "coming soon" (isComing keeps them out
// of the launcher and search instead of opening an empty page).
export const PRODUCTION_TRACKING_BASE = "/production-tracking";

export const PRODUCTION_TRACKING_NAV_GROUP: NavGroup = {
  title: "Production Tracking",
  items: [
    { title: "Production Overview", href: `${PRODUCTION_TRACKING_BASE}`, icon: LayoutDashboard },
    { title: "Multi-Order Progress", href: `${PRODUCTION_TRACKING_BASE}/orders`, icon: ListChecks },
    { title: "Order Lifecycle Details", href: `${PRODUCTION_TRACKING_BASE}/lifecycle`, icon: Route },
    { title: "Department-wise Production", href: `${PRODUCTION_TRACKING_BASE}/departments`, icon: Factory, isComing: true },
    { title: "Material Planning & Availability", href: `${PRODUCTION_TRACKING_BASE}/materials`, icon: PackageSearch, isComing: true },
    { title: "Daily Production Plan vs Actual", href: `${PRODUCTION_TRACKING_BASE}/daily`, icon: CalendarRange, isComing: true },
    { title: "Delayed & Pending Orders", href: `${PRODUCTION_TRACKING_BASE}/delayed`, icon: AlertTriangle, isComing: true },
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
