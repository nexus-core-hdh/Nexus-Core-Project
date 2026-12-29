"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "@/lib/app-navigation";
import { ScreenGate } from "@/components/access/screen-gate";
import { clearRouteScreenFailure, requestRouteScreen, useRouteScreen } from "@/lib/workspace/route-screens";

import { cn } from "@/lib/utils";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { findWorkspaceModule, isWorkspaceRoute } from "@/lib/workspace/registry";
import { syncModuleRouteTab } from "@/lib/workspace/navigate";
import { WorkspaceTabContext } from "./workspace-tab-context";

/**
 * Renders every open tab's registered screen component simultaneously, toggling
 * visibility with a CSS class instead of conditionally unmounting — this is what
 * makes tab switching preserve scroll position, form state, and internal tab
 * selection for free, with zero per-screen effort. Each instance is keyed by
 * `${tab.key}:${tab.href}` so navigating the *same* tab to a different record
 * (e.g. viewing a different Current Account) still does one clean remount/fresh
 * load, while switching *between* tabs never remounts anything.
 *
 * Only visible when the current route belongs to a registered workspace module —
 * on any other route this renders nothing, so unrelated pages are unaffected and
 * the real `{children}` for that route shows through normally.
 */
/** After this long without the screen registering, the loading state offers Retry (dev compiles can be slow). */
export const ROUTE_SCREEN_SLOW_MS = 20_000;

/**
 * A route-loaded tab (lib/workspace/route-screens.tsx): its registered component, mounted and kept like
 * any other tab. Until it registers: nothing while inactive (e.g. a tab restored at login — loaded when
 * first opened), a loading state while active (its route is requested once — no loops), and a
 * recoverable error / slow-load state with Retry.
 */
function RouteLoadedScreen({ path, href, active }: { path: string; href: string; active: boolean }) {
  const { Component, error } = useRouteScreen(path);
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (Component || !active || error) return; // a failed load waits for Retry — never re-requested automatically
    requestRouteScreen(router, path, href); // deduped: a no-op when navigateOrOpenTab already asked
    setSlow(false);
    const t = setTimeout(() => setSlow(true), ROUTE_SCREEN_SLOW_MS);
    return () => clearTimeout(t);
  }, [Component, active, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (Component) return <Component />;
  if (!active) return null;
  const retry = () => {
    clearRouteScreenFailure(path);
    setSlow(false);
    requestRouteScreen(router, path, href, { force: true });
    setAttempt((a) => a + 1);
  };
  if (error || slow) {
    return (
      <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-3 p-6 text-center" role="alert" data-testid="route-screen-problem">
        <p className="text-sm font-medium">{error ? "This screen could not be loaded." : "This screen is taking longer than usual to load."}</p>
        {error && <p className="max-w-lg text-xs text-muted-foreground">{error}</p>}
        <button type="button" onClick={retry} className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted" data-testid="route-screen-retry">Retry</button>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-[200px] items-center justify-center p-6 text-sm text-muted-foreground" role="status" data-testid="route-screen-loading">
      Loading screen…
    </div>
  );
}

export function WorkspaceContentStack() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabs = useWorkspaceStore((s) => s.tabs);
  const activeKey = useWorkspaceStore((s) => s.activeKey);

  // Landing directly on a workspace route (deep link, bookmark, browser refresh, a list row,
  // Back/Forward) with no matching tab already open — auto-open/activate it, same as clicking
  // it from the sidebar would.
  useEffect(() => {
    syncModuleRouteTab(pathname, searchParams.toString());
  }, [pathname, searchParams]);

  if (!isWorkspaceRoute(pathname) || tabs.length === 0) return null;

  return (
    <div className="relative h-full min-h-0">
      {tabs.map((tab) => {
        const mod = findWorkspaceModule(tab.key);
        if (!mod) return null;
        // A tab re-keyed in place (replaceTab) keeps the instance it was mounted as — see WorkspaceTab.mount.
        const mount = tab.mount ?? { key: tab.key, href: tab.href };
        const [, query] = mount.href.split("?");
        const Component = mod.Component;
        const active = tab.key === activeKey;
        return (
          <div key={mount.key} className={cn("absolute inset-0", active ? "block" : "hidden")}>
            <WorkspaceTabContext.Provider
              key={`${mount.key}:${mount.href}`}
              value={{ tabKey: tab.key, params: new URLSearchParams(query ?? "") }}
            >
              <ScreenGate href={tab.href}>
                {Component ? <Component /> : <RouteLoadedScreen path={mod.path} href={tab.href} active={active} />}
              </ScreenGate>
            </WorkspaceTabContext.Provider>
          </div>
        );
      })}
    </div>
  );
}
