"use client";

// Users & Roles — the signed-in user's screen access on the client (backend: GET /access/me).
// The server decides everything (RolesGuard, /permission-settings/check); this store only drives what the UI shows:
// the sidebar, the page guard (ScreenGate) and buttons (useScreenAccess). Admin and users still on an unmanaged role
// ("legacy") see everything, as before.
import { useEffect } from "react";
import { create } from "zustand";
import { accessApi, type MyAccess } from "@/lib/nexuscore-api";
import { getCurrentUser } from "@/lib/auth";

interface AccessState {
  me: MyAccess | null;
  loading: boolean;
  /** The first load has finished (with or without an answer). */
  settled: boolean;
  load: (force?: boolean) => Promise<MyAccess | null>;
}

export const useAccessStore = create<AccessState>((set, get) => ({
  me: null,
  loading: false,
  settled: false,
  load: async (force = false) => {
    if (!force && (get().me || get().loading)) return get().me;
    if (!getCurrentUser()) { set({ settled: true }); return null; }
    set({ loading: true });
    try {
      const me = await accessApi.me();
      set({ me });
      return me;
    } catch {
      // Unknown access: show the UI as before — the server still refuses what the user may not do.
      set({ me: null });
      return null;
    } finally {
      set({ loading: false, settled: true });
    }
  },
}));

/** Loads the user's access once (shared by every consumer). */
export function useMyAccess(): MyAccess | null {
  const me = useAccessStore((s) => s.me);
  const load = useAccessStore((s) => s.load);
  useEffect(() => { void load(); }, [load]);
  return me;
}

/** Has the user's access been asked for yet? (the page guard waits for it so a closed screen never mounts) */
export function useAccessSettled(): boolean {
  useMyAccess();
  return useAccessStore((s) => s.settled || !!s.me);
}

/** The key a screen is stored under — the same normalisation as the backend (screen-access.ts screenKey). */
export function screenKey(href: string): string {
  return href.startsWith("/") ? href.replace("/", "").replace(/\//g, ".") : href.replace(/\//g, ".");
}

const pathOf = (href: string) => {
  const p = href.split(/[?#]/)[0].trim().toLowerCase().replace(/\/+$/, "");
  return p.startsWith("/") ? p : `/${p}`;
};
const queryOf = (href: string) => new URLSearchParams(href.split("?")[1]?.split("#")[0] ?? "");

/** Does this user filter screens at all? (false for admin, legacy, or while unknown) */
export function filtersScreens(me: MyAccess | null | undefined): me is MyAccess {
  return !!me && me.ready && !me.admin && !me.legacy;
}

/**
 * The governed screens a route belongs to: the longest catalog path that is the route or its parent
 * (/legacy-erp/work-orders-list/12 → /legacy-erp/work-orders-list). Screens told apart by a query
 * (?type=16 / ?type=101) match only their own query; when the route carries none of them, all are returned.
 */
export function governingScreens(me: MyAccess, href: string): string[] {
  const path = pathOf(href);
  const q = queryOf(href);
  let best = -1;
  let found: string[] = [];
  for (const g of me.governed) {
    const gp = pathOf(g);
    if (path !== gp && !path.startsWith(`${gp}/`)) continue;
    if (gp.length < best) continue;
    if (gp.length > best) { best = gp.length; found = []; }
    found.push(g);
  }
  if (!found.length) return [];
  const withQuery = found.filter((g) => g.includes("?"));
  const exact = withQuery.filter((g) => [...queryOf(g).entries()].every(([k, v]) => q.get(k) === v));
  if (exact.length) return exact;
  const plain = found.filter((g) => !g.includes("?"));
  return plain.length ? plain : withQuery;
}

/** The actions this user holds on the screen a route belongs to; null = not governed by the matrix (or no filtering). */
export function screenActionsFor(me: MyAccess | null | undefined, href: string): Set<string> | null {
  if (!filtersScreens(me)) return null;
  const screens = governingScreens(me, href);
  if (!screens.length) return null;
  const out = new Set<string>();
  for (const g of screens) for (const a of me.screens[screenKey(g)] ?? []) out.add(a);
  return out;
}

/** May the user open this route? (true when it is not governed, or the user is not filtered) */
export function canOpen(me: MyAccess | null | undefined, href: string): boolean {
  const acts = screenActionsFor(me, href);
  return !acts || acts.has("view");
}

/**
 * Button-level access of a screen: `can("create")`, `can("approve")`, `can("x:reallocate")` …
 * Returns true while unknown / for admin / legacy users / screens outside the matrix — the server still decides.
 */
export function useScreenAccess(href: string) {
  const me = useMyAccess();
  const acts = screenActionsFor(me, href);
  return { governed: !!acts, can: (action: string) => !acts || acts.has(action) };
}
