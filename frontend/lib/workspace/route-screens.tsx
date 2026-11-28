"use client";

// Route-loaded workspace screens.
//
// Why: the Workspace stack keeps every open tab mounted (that is what preserves unsaved forms and
// scroll/filter state across tab switches). It used to get each screen's component from a registry of
// `dynamic(() => import(".../page"))` entries imported by the shared (auth) layout — and Turbopack
// compiles every import() a route can reach, so the FIRST page opened after `next dev` starts (even
// the Dashboard) compiled all 272 screens (~29 s; measured from next dev's own trace). `next dev`
// compiles on demand per ROUTE, so a route-loaded screen is reachable only through its own route:
//
//   1. The registry entry has no import: `{ path, routeLoaded: true }`.
//   2. The screen's folder has a generated `template.tsx` that imports `./page` and renders
//      <WorkspaceRouteScreen path Screen> — compiled only when Next renders that route.
//   3. Opening the tab the first time does a real router navigation to the route (requestRouteScreen);
//      ContentContainer renders Next's route children in a hidden slot whose context names the exact
//      screen path to register. The registrar then REGISTERS the page component here and renders
//      nothing — it never mounts the page itself — and the stack mounts it like any other tab.
//   4. Later activations need no navigation (history.replaceState, as before): the component is known.
//
// Registration is idempotent (same component → no change) and keyed by the screen's app path. Nothing
// here holds data — only component references — and it lives in the browser only.

import * as React from "react";

type Listener = () => void;
const screens = new Map<string, React.ComponentType>();
const failures = new Map<string, string>();
const requested = new Map<string, number>(); // path → when its route was last requested
const listeners = new Set<Listener>();
let version = 0;
const emit = () => { version++; for (const l of listeners) l(); };

/** Registers a route-loaded screen's component. Same component again → no-op (no re-render). */
export function registerRouteScreen(path: string, Component: React.ComponentType) {
  if (screens.get(path) === Component && !failures.has(path)) return;
  screens.set(path, Component);
  failures.delete(path);
  requested.delete(path);
  emit();
}

export function isRouteScreenRegistered(path: string): boolean {
  return screens.has(path);
}

/** A screen's route failed to render (its module threw, or the route errored). Shown with Retry. */
export function reportRouteScreenFailure(path: string, message: string) {
  if (failures.get(path) === message) return;
  failures.set(path, message);
  // `requested` is kept: a failed route is NOT requested again automatically (no retry loop) — only Retry does.
  emit();
}

/** Retry: forget the failure (the Retry navigation then renders the route again — see SlotErrorBoundary). */
export function clearRouteScreenFailure(path: string) {
  if (!failures.delete(path)) return;
  emit();
}

/** How long a requested route counts as "in flight" — a second request inside it is ignored (no loops). */
export const ROUTE_REQUEST_DEDUPE_MS = 15_000;

/**
 * Asks Next to render a route-loaded screen's route (which compiles it on first use and registers it).
 * Does nothing when the screen is already registered, or when its route was requested within
 * ROUTE_REQUEST_DEDUPE_MS (unless `force`, used by Retry). Returns whether a navigation was made.
 */
export function requestRouteScreen(router: { replace: (href: string, opts?: { scroll?: boolean }) => void }, path: string, href: string, opts: { force?: boolean; now?: number } = {}): boolean {
  if (screens.has(path)) return false;
  const now = opts.now ?? Date.now();
  const last = requested.get(path);
  if (!opts.force && last !== undefined && now - last < ROUTE_REQUEST_DEDUPE_MS) return false;
  requested.set(path, now);
  router.replace(href, { scroll: false });
  return true;
}

function subscribe(l: Listener) { listeners.add(l); return () => { listeners.delete(l); }; }
const getVersion = () => version;

/** The registered component (if any) and the failure message (if any) of one screen. */
export function useRouteScreen(path: string): { Component: React.ComponentType | undefined; error: string | undefined } {
  React.useSyncExternalStore(subscribe, getVersion, getVersion);
  return { Component: screens.get(path), error: failures.get(path) };
}

/** Test-only: forget every registration / failure / request. */
export function resetRouteScreensForTests() {
  screens.clear(); failures.clear(); requested.clear(); emit();
}

/**
 * The hidden slot ContentContainer renders Next's route children into: the exact app path whose screen
 * should register. null (no slot) everywhere else — the registrar then simply renders its children.
 */
export const RouteScreenRegisterContext = React.createContext<string | null>(null);

/**
 * Rendered by each route-loaded screen's generated template.tsx. In the register slot for its own
 * path it registers the page component and renders nothing (the Workspace stack mounts it). Anywhere
 * else — a record route nested under the screen, another screen nested under it, a page rendered
 * outside the workspace — it renders its children unchanged.
 */
export function WorkspaceRouteScreen({ path, Screen, children }: { path: string; Screen: React.ComponentType; children?: React.ReactNode }) {
  const registerPath = React.useContext(RouteScreenRegisterContext);
  const registering = registerPath === path;
  React.useEffect(() => {
    if (registering) registerRouteScreen(path, Screen);
  }, [registering, path, Screen]);
  return registering ? null : <>{children}</>;
}

/**
 * Catches a route that throws while rendering in the hidden slot, so the tab shows Retry. It tries
 * again only when NEW route children arrive (Retry's navigation delivers a fresh route tree) — never by
 * re-rendering the same failed tree, which would just fail again.
 */
class SlotErrorBoundary extends React.Component<{ path: string; children?: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    reportRouteScreenFailure(this.props.path, error instanceof Error ? error.message : String(error));
  }
  componentDidUpdate(prev: { path: string; children?: React.ReactNode }) {
    if (this.state.failed && (prev.path !== this.props.path || prev.children !== this.props.children)) this.setState({ failed: false });
  }
  render() { return this.state.failed ? null : this.props.children; }
}

/** ContentContainer's hidden slot: Next's route children for `path`, in register mode, never visible. */
export function RouteScreenSlot({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <div hidden aria-hidden="true" data-route-screen-slot={path}>
      <RouteScreenRegisterContext.Provider value={path}>
        <SlotErrorBoundary key={path} path={path}>{children}</SlotErrorBoundary>
      </RouteScreenRegisterContext.Provider>
    </div>
  );
}
