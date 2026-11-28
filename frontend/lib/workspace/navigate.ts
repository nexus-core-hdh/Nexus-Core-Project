import type { useRouter } from "@/lib/app-navigation";

import { toBrowserPath } from "@/lib/company-path";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { findWorkspaceModule, isCreateHref, resolveTabKey } from "@/lib/workspace/registry";
import { requestRouteScreen } from "@/lib/workspace/route-screens";

type Router = ReturnType<typeof useRouter>;

/**
 * Single call-in point used by both the sidebar (nav-main.tsx) and the global
 * search command palette (search.tsx): if `href` belongs to a registered
 * workspace module, open/activate its tab instead of letting Next.js unmount the
 * current page and mount a new one. Anything not registered falls back to a
 * normal `router.push`, so every other screen in the app is unaffected.
 *
 * `options.title` is an optional explicit tab label for callers that already
 * know it (e.g. a list row's "Edit" action opening a specific record) — see
 * lib/workspace/resolve-tab-title.ts, priority 1. Omit it and the tab bar
 * resolves a title automatically from the menu/route.
 */
export function navigateOrOpenTab(router: Router, href: string, options?: { title?: string }) {
  const [pathname] = href.split("?");
  const mod = findWorkspaceModule(pathname);
  if (!mod) {
    router.push(href);
    return;
  }
  useWorkspaceStore.getState().openTab({ key: resolveTabKey(mod.path, href), href, title: options?.title });
  replaceWorkspaceUrl(router, href);
}

/**
 * The standard "List" action of a card / entry screen: opens or activates its list screen.
 *
 * Inactive workspace tabs stay mounted (WorkspaceContentStack hides them with CSS), and openTab keeps
 * a tab's mount when its href is unchanged — so when the list is already open for the SAME context
 * (every query param `listHref` carries, e.g. `receiptType=2`, has that value in the open tab's
 * href), it is re-activated with its own href: its search, filters, sorting and paging are kept.
 * Otherwise (not open yet, or open for another context such as another receipt type or bank) it is
 * opened / re-pointed at `listHref`, exactly like navigateOrOpenTab. Navigation only — never saves.
 */
export function openListTab(router: Router, listHref: string) {
  const [pathname, query = ""] = listHref.split("?");
  const mod = findWorkspaceModule(pathname);
  if (mod) {
    const key = resolveTabKey(mod.path, listHref);
    const existing = useWorkspaceStore.getState().tabs.find((t) => t.key === key);
    if (existing) {
      const have = new URLSearchParams(existing.href.split("?")[1] ?? "");
      const sameContext = [...new URLSearchParams(query)].every(([k, v]) => have.get(k) === v);
      if (sameContext) { navigateOrOpenTab(router, existing.href); return; }
    }
  }
  navigateOrOpenTab(router, listHref);
}

/**
 * Points the address bar at `href` after a tab has been opened/activated in the store.
 *
 * A tab's screen is rendered by WorkspaceContentStack straight from the registry, never from the
 * Next.js route tree, so for a workspace route a real navigation (router.replace) is pure
 * overhead: a server round-trip for a route payload nobody renders (and, in dev, compiling that
 * route first). history.replaceState just updates the URL — Next.js keeps usePathname/
 * useSearchParams in sync with it, which is all ContentContainer and the content stack need — so
 * the URL still matches the tab for refresh and bookmarks. Anything that is not a workspace
 * route (the default dashboard after closing every tab, dynamic [id] pages, ...) really does
 * need its route rendered, so it still gets a real navigation.
 */
export function replaceWorkspaceUrl(router: Router, href: string) {
  const mod = findWorkspaceModule(href.split("?")[0]);
  if (!mod) {
    router.replace(href, { scroll: false });
    return;
  }
  // A route-loaded screen (lib/workspace/route-screens.tsx) that has not registered yet is loaded
  // through its own route: one real navigation (deduped — no loops), which compiles that route on
  // first use and registers the screen. From then on it behaves like every other tab (below).
  if (mod.routeLoaded && requestRouteScreen(router, mod.path, href)) return;
  // `href` is an app path; the address bar carries the company slug (lib/company-path.ts).
  const browserHref = toBrowserPath(href);
  if (window.location.pathname + window.location.search !== browserHref) {
    window.history.replaceState(null, "", browserHref);
  }
}

/**
 * Route -> tab sync for workspace module routes (WorkspaceContentStack runs it on every URL change):
 * opens/activates the tab for the URL now showing — one per list screen, one per record (`?id=`).
 * A create form that saved and moved its URL to the new record (`?mode=create` -> `?id=9`) takes
 * that record's identity in place, without remounting mid-save, instead of opening a second tab
 * and leaving a stale "New ..." one behind.
 */
export function syncModuleRouteTab(pathname: string, query: string) {
  const mod = findWorkspaceModule(pathname);
  if (!mod) return;
  const href = query ? `${pathname}?${query}` : pathname;
  const key = resolveTabKey(mod.path, href);
  const { tabs, activeKey, openTab, replaceTab } = useWorkspaceStore.getState();
  const alreadyOpen = tabs.some((t) => t.key === key);
  if (alreadyOpen && activeKey === key) return;
  const current = tabs.find((t) => t.key === activeKey);
  if (!alreadyOpen && current && key !== mod.path && findWorkspaceModule(current.key) === mod && isCreateHref(current.href)) {
    replaceTab(current.key, { key, href });
    return;
  }
  openTab({ key, href });
}
