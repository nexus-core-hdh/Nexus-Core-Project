import type { NavGroup, NavItem } from "@/components/layout/sidebar/nav-main";
import { FlaskConical } from "lucide-react";
import { sampleProductionApi, type SampleProductionAccess } from "@/lib/sample-production/api";

// PLM → Sample Management → Sample Production Tracking. There are no backend menu-items rows for it (like
// Production Tracking, lib/production-tracking/nav.ts): it is merged into the PLM group on the client, after the
// user's own sidebar selection, and only for users holding sample-production:read.
export const SAMPLE_TRACKING_HREF = "/plm/sample-tracking";

export const SAMPLE_MANAGEMENT_ITEM: NavItem = {
  title: "Sample Management",
  href: "#",
  icon: FlaskConical,
  items: [{ title: "Sample Production Tracking", href: SAMPLE_TRACKING_HREF }],
};

const has = (items: NavItem[] | undefined): boolean => !!items?.some((i) => i.href === SAMPLE_TRACKING_HREF || has(i.items));

/** Adds "Sample Management" to the PLM group (a group of its own when there is no PLM group); once only. */
export function mergeSampleProductionModule(groups: NavGroup[], canRead: boolean): NavGroup[] {
  if (!canRead || groups.some((g) => has(g.items))) return groups;
  const plm = groups.findIndex((g) => g.title === "PLM");
  if (plm < 0) return [...groups, { title: "Sample Management", items: SAMPLE_MANAGEMENT_ITEM.items! }];
  return groups.map((g, i) => (i === plm ? { ...g, items: [...g.items, SAMPLE_MANAGEMENT_ITEM] } : g));
}

const NONE: SampleProductionAccess = { read: false, plan: false, entry: false, correct: false, handover: false, inspect: false, complete: false };
let accessPromise: Promise<SampleProductionAccess> | null = null;
/** The signed-in user's Sample Production rights, asked once per page load (a failure = no access, asked again next time). */
export function loadSampleProductionAccess() {
  accessPromise ??= Promise.resolve().then(() => sampleProductionApi.access()).then((a) => ({ ...NONE, ...(a ?? {}) })).catch(() => { accessPromise = null; return NONE; });
  return accessPromise;
}
