import type { NavGroup, NavItem } from "@/components/layout/sidebar/nav-main";
import { communicationAccessApi, type CommunicationAccess } from "@/lib/email/api";

// Communication → Email Accounts and Reports → Scheduled Reports. Like Production Tracking (lib/production-tracking/nav.ts)
// there are no backend menu-items rows for them: they are merged in on the client, each only for users who may open it.
export const EMAIL_ACCOUNTS_HREF = "/communication/email-accounts";
export const SCHEDULED_REPORTS_HREF = "/reports/scheduled-reports";

const has = (items: NavItem[] | undefined, href: string): boolean => !!items?.some((i) => i.href === href || has(i.items, href));

function addTo(groups: NavGroup[], groupTitle: string, item: NavItem): NavGroup[] {
  if (groups.some((g) => has(g.items, item.href))) return groups;
  const at = groups.findIndex((g) => g.title === groupTitle);
  if (at < 0) return [...groups, { title: groupTitle, items: [item] }];
  return groups.map((g, i) => (i === at ? { ...g, items: [...g.items, item] } : g));
}

export function mergeCommunicationModule(groups: NavGroup[], access: CommunicationAccess): NavGroup[] {
  let out = groups;
  if (access.emailAccounts.view) out = addTo(out, "Communication", { title: "Email Accounts", href: EMAIL_ACCOUNTS_HREF });
  if (access.schedules.view) out = addTo(out, "Reports", { title: "Scheduled Reports", href: SCHEDULED_REPORTS_HREF });
  return out;
}

export const NO_COMMUNICATION_ACCESS: CommunicationAccess = {
  ready: false,
  schedules: { view: false, create: false, update: false, delete: false, run: false },
  emailAccounts: { view: false, create: false, admin: false, remove: false },
};
let accessPromise: Promise<CommunicationAccess> | null = null;
/** Asked once per page load; a failure = no access, asked again next time. */
export function loadCommunicationAccess() {
  accessPromise ??= Promise.resolve().then(() => communicationAccessApi.get()).catch(() => { accessPromise = null; return NO_COMMUNICATION_ACCESS; });
  return accessPromise;
}
export function resetCommunicationAccess() { accessPromise = null; }
