"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type WheelEvent } from "react";
import { usePathname, useRouter } from "@/lib/app-navigation";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ListX, PanelRightClose, Pin, X, XSquare } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RowContextMenu, type RowAction } from "@/components/legacy-erp/row-actions";
import { useWorkspaceStore, type WorkspaceTab } from "@/lib/store/workspace-store";
import { useScreenIndexStore } from "@/lib/store/screen-index-store";
import { resolveWorkspaceTabTitle } from "@/lib/workspace/resolve-tab-title";
import { isWorkspaceRoute } from "@/lib/workspace/registry";

import { replaceWorkspaceUrl } from "@/lib/workspace/navigate";
import { anyDrafts, clearTabDrafts, getDraftsVersion, subscribeDrafts, tabHasDrafts } from "@/lib/drafts/record-drafts";
const DEFAULT_WORKSPACE_ROUTE = "/default";

type BulkCloseKind = "all" | "others" | "right";

interface PendingBulkClose {
  kind: BulkCloseKind;
  keys: string[];
  /** Tab to force-activate once the close completes, regardless of what closeTabs's own
   *  fallback would have picked (see requestCloseOthers/requestCloseRight below). */
  forceActiveKey?: string;
  dirtyCount: number;
}

const BULK_CLOSE_COPY: Record<BulkCloseKind, string> = {
  all: "close all tabs",
  others: "close the other tabs",
  right: "close the tabs to the right",
};

// Hides the scroller's native scrollbar across engines. `scrollbar-width` (a
// real CSS property, applied inline so it never depends on Tailwind's
// arbitrary-value scanning) covers Firefox; `::-webkit-scrollbar` can only be
// targeted via a stylesheet rule, hence this one scoped class + <style> tag —
// still no browser-visible scrollbar, on any engine, ever.
const SCROLLER_CLASS = "workspace-tab-scroller";
// The Inventory Receipt entry screen (any company slug) — not its -list worklist.
const INVENTORY_RECEIPT_PATH = /\/legacy-erp\/inventory-receipts$/;

// One arrow click scrolls by most (not all) of a viewport, so the tab that
// was at the edge stays partially visible as a scan anchor — the same
// convention VS Code's and most browsers' tab strips use.
const SCROLL_STEP_RATIO = 0.8;

export function WorkspaceTabBar() {
  const router = useRouter();
  const pathname = usePathname();
  // On a page that is not itself a tab (e.g. the default dashboard), no tab is shown as active —
  // highlighting the last-used tab there would point at a screen that is not on display.
  const onTabRoute = isWorkspaceRoute(pathname);
  const tabs = useWorkspaceStore((s) => s.tabs);
  const activeKey = useWorkspaceStore((s) => s.activeKey);
  const activateTab = useWorkspaceStore((s) => s.activateTab);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const myMenu = useWorkspaceStore((s) => s.myMenu);
  const pin = useWorkspaceStore((s) => s.pin);
  const unpin = useWorkspaceStore((s) => s.unpin);
  const saveHandlers = useWorkspaceStore((s) => s.saveHandlers);
  // Raw (not permission-filtered) menu index — just title/icon lookup for tabs
  // that are already open, so this doesn't fire the ~100-request permission-check
  // batch (that stays lazy, only for the search palette / My Menu).
  const rawEntries = useScreenIndexStore((s) => s.rawEntries);
  const loadRaw = useScreenIndexStore((s) => s.loadRaw);
  const [pendingClose, setPendingClose] = useState<WorkspaceTab | null>(null);
  const [pendingBulkClose, setPendingBulkClose] = useState<PendingBulkClose | null>(null);

  // Unsaved record drafts (lib/drafts/record-drafts.ts) — a record page (e.g. a Style Card) unmounts
  // when another tab is opened, but its unsaved edits are kept; its tab still counts as unsaved.
  const draftsVersion = useSyncExternalStore(subscribeDrafts, getDraftsVersion, () => 0);
  const isUnsaved = useCallback((tab: WorkspaceTab) => tab.dirty || tabHasDrafts(tab.key), [draftsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // A closed tab's drafts are discarded, however it was closed (tab bar, Close All, a screen closing itself).
  useEffect(
    () =>
      useWorkspaceStore.subscribe((state, prev) => {
        if (state.tabs === prev.tabs) return;
        const open = new Set(state.tabs.map((t) => t.key));
        prev.tabs.forEach((t) => { if (!open.has(t.key)) clearTabDrafts(t.key); });
      }),
    [],
  );
  // Drafts live in this browser tab only: closing or reloading it while some exist asks first.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!anyDrafts()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const tabElRef = useRef(new Map<string, HTMLDivElement>());
  const [hasOverflow, setHasOverflow] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => { void loadRaw(); }, [loadRaw]);

  // Exposes this bar's real, dynamic height (0 when no tabs are open, h-10
  // when they are) as a CSS custom property on the document root. The shared
  // `--content-full-height` variable (app/[company]/(auth)/layout.tsx) that
  // every fixed-height screen (Mail, Unit Sets, ...) sizes itself against
  // subtracts this — without it, those screens under-subtract whenever tabs
  // are open, claim more height than actually remains, and the surrounding
  // page (not just this component) ends up with extra scrollable space below
  // its real content. Setting it here — where the true value is known — beats
  // hardcoding a guessed height in the shared layout.
  useEffect(() => {
    document.documentElement.style.setProperty("--workspace-tab-bar-height", tabs.length > 0 ? "2.5rem" : "0px");
  }, [tabs.length]);

  // Title/icon are never duplicated in the workspace registry — they're looked
  // up live from the same menu data the sidebar renders, keyed by href (a tab's
  // key is always its module's path). Screens that aren't themselves menu items
  // (detail/create/edit forms reached via query params) fall through to
  // resolveWorkspaceTabTitle's menu-derived + humanized fallbacks below.
  const entryByHref = useMemo(() => new Map(rawEntries.map((e) => [e.href, e])), [rawEntries]);
  const pinnedKeys = useMemo(() => new Set(myMenu.map((m) => m.key)), [myMenu]);

  // Keeps the overflow arrows' visible/disabled state in sync with the actual
  // scroll position — re-measured on scroll, on resize (sidebar collapse,
  // window resize), and whenever the tab list or its labels change size.
  const updateScrollState = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    setHasOverflow(maxScroll > 1);
    setCanScrollLeft(el.scrollLeft > 1);
    setCanScrollRight(el.scrollLeft < maxScroll - 1);
  }, []);

  useEffect(() => {
    updateScrollState();
  }, [updateScrollState, tabs, rawEntries]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const resizeObserver = new ResizeObserver(updateScrollState);
    resizeObserver.observe(el);
    return () => resizeObserver.disconnect();
  }, [updateScrollState]);

  // Auto-scroll the active tab into view whenever it changes — opening a new
  // screen, activating an existing tab, and a search result opening a screen
  // all funnel through the same `activeKey` state, so this one effect covers
  // all three. `scrollIntoView({ inline: "nearest" })` is a no-op once the tab
  // is already fully visible, so switching between two on-screen tabs leaves
  // the scroll position untouched.
  useEffect(() => {
    if (!activeKey) return;
    tabElRef.current.get(activeKey)?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [activeKey]);

  const scrollByStep = (direction: 1 | -1) => {
    scrollerRef.current?.scrollBy({ left: direction * scrollerRef.current.clientWidth * SCROLL_STEP_RATIO, behavior: "smooth" });
  };

  // Mouse wheels report vertical movement as deltaY (and horizontal/shift+wheel
  // as deltaX, where the OS/browser supports it) — route whichever is non-zero
  // into horizontal scroll so a plain wheel already scrolls the tab strip
  // without requiring Shift.
  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    const delta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
    if (!el || delta === 0) return;
    el.scrollLeft += delta;
    e.preventDefault();
  };

  // Closes a group of tabs at once (Close All / Close Others / Close Tabs to the Right).
  // `forceActiveKey`, when given, wins over closeTabs's own "activate the closed tab's
  // previous neighbor" fallback — Close Others always wants the tab the user kept, and
  // Close Right wants it only when the active tab was itself one of the ones closed. Route
  // sync mirrors finishClose: land on the new active tab's href, or the default workspace
  // route once no tabs remain (nothing under app/[company]/(auth) registers that route as
  // a workspace module, so it can never become a tab itself — see lib/workspace/registry.tsx).
  const finishBulkClose = (keys: string[], forceActiveKey?: string) => {
    useWorkspaceStore.getState().closeTabs(keys);
    if (forceActiveKey) useWorkspaceStore.getState().activateTab(forceActiveKey);
    const { tabs: nextTabs, activeKey: nextActiveKey } = useWorkspaceStore.getState();
    if (nextTabs.length === 0) {
      replaceWorkspaceUrl(router, DEFAULT_WORKSPACE_ROUTE);
      return;
    }
    const nextTab = nextTabs.find((t) => t.key === nextActiveKey) ?? nextTabs[0];
    replaceWorkspaceUrl(router, nextTab.href);
  };

  // Shared dirty-check gate for all three bulk operations: closes immediately if nothing
  // in the affected group is dirty, otherwise defers to the confirmation dialog — same
  // "don't silently destroy unsaved changes" rule requestClose already applies per-tab.
  const requestBulkClose = (kind: BulkCloseKind, keys: string[], forceActiveKey?: string) => {
    if (keys.length === 0) return;
    const dirtyCount = tabs.filter((t) => keys.includes(t.key) && isUnsaved(t)).length;
    if (dirtyCount === 0) {
      finishBulkClose(keys, forceActiveKey);
      return;
    }
    setPendingBulkClose({ kind, keys, forceActiveKey, dirtyCount });
  };

  const requestCloseAll = () => {
    requestBulkClose("all", tabs.map((t) => t.key));
  };

  const requestCloseOthers = (tab: WorkspaceTab) => {
    const keys = tabs.filter((t) => t.key !== tab.key).map((t) => t.key);
    requestBulkClose("others", keys, tab.key);
  };

  const requestCloseRight = (tab: WorkspaceTab) => {
    const index = tabs.findIndex((t) => t.key === tab.key);
    const keys = tabs.slice(index + 1).map((t) => t.key);
    // Only force `tab` active if the closed group actually included whatever was active —
    // otherwise leave closeTabs's no-op fallback (activeKey untouched) alone.
    const forceActiveKey = activeKey && keys.includes(activeKey) ? tab.key : undefined;
    requestBulkClose("right", keys, forceActiveKey);
  };

  // Global "Close All" shortcut. A chorded combo (not a bare letter), so — like the
  // Universal Action Menu's own shortcuts (use-universal-action-shortcuts.ts) — it's safe to
  // fire even while a text field has focus; Chrome doesn't bind Ctrl+Shift+W itself, so this
  // doesn't shadow an existing browser/app shortcut.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        requestCloseAll();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  if (tabs.length === 0) return null;

  const goTo = (tab: WorkspaceTab) => {
    activateTab(tab.key);
    replaceWorkspaceUrl(router, tab.href);
  };

  const requestClose = (tab: WorkspaceTab) => {
    if (isUnsaved(tab)) {
      setPendingClose(tab);
      return;
    }
    finishClose(tab);
  };

  // Closing the active tab activates the tab before it (closeTab's rule) and moves the URL there.
  // The URL must follow the store's choice: navigating anywhere else makes the content stack
  // re-activate whichever tab owns that URL instead. Closing the last tab lands on the default
  // route rather than leaving the URL on the screen that was just closed. State is read fresh
  // from the store, since "Save & Close" calls this after an await.
  const finishClose = (tab: WorkspaceTab) => {
    const wasActive = useWorkspaceStore.getState().activeKey === tab.key;
    closeTab(tab.key);
    if (!wasActive) return;
    const { tabs: nextTabs, activeKey: nextActiveKey } = useWorkspaceStore.getState();
    const nextTab = nextTabs.find((t) => t.key === nextActiveKey);
    replaceWorkspaceUrl(router, nextTab ? nextTab.href : DEFAULT_WORKSPACE_ROUTE);
  };

  return (
    <>
      {/* `::-webkit-scrollbar` can only be reached via a stylesheet rule, not
          an inline style — this is the one place that's true, and it's scoped
          to this single class so it can't leak into any other scroll container
          in the app. */}
      <style>{`.${SCROLLER_CLASS}::-webkit-scrollbar { display: none; width: 0; height: 0; }`}</style>
      <div className="flex h-10 min-w-0 items-stretch border-b bg-muted/30">
        {hasOverflow && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Previous tabs"
            disabled={!canScrollLeft}
            onClick={() => scrollByStep(-1)}
            className="h-10 w-8 shrink-0 rounded-none border-r text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        )}

        <div
          ref={scrollerRef}
          onScroll={updateScrollState}
          onWheel={handleWheel}
          role="tablist"
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
          className={cn(SCROLLER_CLASS, "flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scroll-smooth px-2")}
        >
          {tabs.map((tab, tabIndex) => {
            const { title, icon: Icon } = resolveWorkspaceTabTitle(tab, entryByHref);
            // Inventory Receipt tabs carry the full legacy label ("{Type} [{n}-{Type}] [{Status}] -
            // {Subcontract Type} - {Receipt No}") — let them grow wider than other tabs, and split off
            // the trailing Receipt No so it never gets truncated: if space still runs out, the middle
            // of the label is ellipsised instead.
            const isReceiptTab = INVENTORY_RECEIPT_PATH.test(tab.href.split("?")[0]);
            const tailAt = isReceiptTab ? title.lastIndexOf(" - ") : -1;
            const isActive = onTabRoute && tab.key === activeKey;
            const pinned = pinnedKeys.has(tab.key);
            const tabMenuActions: RowAction[] = [
              { key: "close", label: "Close", icon: X, onSelect: () => requestClose(tab) },
              { key: "close-others", label: "Close Others", icon: XSquare, onSelect: () => requestCloseOthers(tab), disabled: tabs.length <= 1 },
              { key: "close-all", label: "Close All", icon: ListX, onSelect: requestCloseAll, shortcut: "Ctrl + Shift + W" },
              { key: "close-right", label: "Close Tabs to the Right", icon: PanelRightClose, onSelect: () => requestCloseRight(tab), disabled: tabIndex >= tabs.length - 1 },
            ];
            return (
              <RowContextMenu key={tab.key} actions={tabMenuActions}>
                <div
                  ref={(el) => {
                    if (el) tabElRef.current.set(tab.key, el);
                    else tabElRef.current.delete(tab.key);
                  }}
                  role="tab"
                  aria-selected={isActive}
                  aria-label={title}
                  onClick={() => goTo(tab)}
                  // Width follows the title (min 130px), capped well above a full record title
                  // ("Inventory Receipt [1-Purchase Receipt] - [Trim] - 00000595") but never past
                  // 70% of the viewport, so one tab can't swallow a narrow window. Tabs don't shrink
                  // — the strip scrolls instead — so the ellipsis only appears past that cap, and
                  // the label's `title` tooltip / this aria-label always carry the complete title.
                  className={cn(
                    "group/tab relative flex h-8 min-w-[130px] max-w-[min(40rem,70vw)] shrink-0 cursor-pointer items-center gap-2 rounded-md border border-transparent px-2.5 text-sm transition-colors duration-150",
                    // Inventory Receipt tabs only: a wider cap for their longer label (cn's twMerge
                    // lets this later max-w win over the default above).
                    isReceiptTab && "max-w-[min(64rem,85vw)]",
                    // Active tab: raised surface plus a primary accent bar along its bottom edge, so it
                    // stands out at a glance in both light and dark themes.
                    isActive
                      ? "border-border bg-background font-medium text-foreground shadow-sm after:absolute after:inset-x-2 after:-bottom-[5px] after:h-0.5 after:rounded-full after:bg-primary"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  )}
                >
                  {Icon && <Icon className={cn("h-3.5 w-3.5 shrink-0", isActive && "text-primary")} />}
                  {isUnsaved(tab) && (
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title="Unsaved changes" aria-label="Unsaved changes" data-testid="tab-unsaved" />
                  )}
                  {tailAt > 0 ? (
                    <span title={title} className="flex min-w-0 flex-1 whitespace-pre">
                      <span className="min-w-0 truncate">{title.slice(0, tailAt)}</span>
                      <span className="shrink-0">{title.slice(tailAt)}</span>
                    </span>
                  ) : (
                    <span title={title} className="min-w-0 flex-1 truncate">{title}</span>
                  )}
                  <button
                    type="button"
                    title={pinned ? "Unpin from My Menu" : "Pin to My Menu"}
                    onClick={(e) => { e.stopPropagation(); pinned ? unpin(tab.key) : pin(tab.key, tab.href); }}
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm transition-colors",
                      pinned ? "text-primary" : "text-muted-foreground/50 opacity-0 hover:text-foreground group-hover/tab:opacity-100"
                    )}
                  >
                    <Pin className={cn("h-3 w-3", pinned && "fill-current")} />
                  </button>
                  <button
                    type="button"
                    title="Close"
                    onClick={(e) => { e.stopPropagation(); requestClose(tab); }}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/50 opacity-0 transition-colors hover:bg-muted hover:text-foreground group-hover/tab:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </RowContextMenu>
            );
          })}
        </div>

        {hasOverflow && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Next tabs"
            disabled={!canScrollRight}
            onClick={() => scrollByStep(1)}
            className="h-10 w-8 shrink-0 rounded-none border-l text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        )}

        {hasOverflow && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="All open tabs"
                className="h-10 w-8 shrink-0 rounded-none border-l text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[60vh] w-96 max-w-[90vw] overflow-y-auto">
              {tabs.map((tab) => {
                const { title, icon: Icon } = resolveWorkspaceTabTitle(tab, entryByHref);
                const isActive = tab.key === activeKey;
                return (
                  <DropdownMenuItem key={tab.key} onSelect={() => goTo(tab)} className="gap-2">
                    {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <span className="w-3.5 shrink-0" />}
                    <span title={title} className="min-w-0 flex-1 truncate">{title}</span>
                    {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Close All Tabs (Ctrl+Shift+W)"
          title="Close All Tabs (Ctrl+Shift+W)"
          onClick={requestCloseAll}
          className="h-10 shrink-0 gap-1.5 rounded-none border-l px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ListX className="h-4 w-4" />
          <span className="text-xs font-medium">Close All</span>
          <kbd className="rounded border border-border/60 bg-muted/60 px-1 py-0.5 text-[10px] font-normal leading-none text-muted-foreground/70">
            Ctrl + Shift + W
          </kbd>
        </Button>
      </div>

      <AlertDialog open={!!pendingClose} onOpenChange={(open) => !open && setPendingClose(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unsaved Changes</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes. Do you want to close this screen?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingClose(null)}>Cancel</AlertDialogCancel>
            <Button
              variant="outline"
              onClick={() => {
                if (pendingClose) finishClose(pendingClose);
                setPendingClose(null);
              }}
            >
              Close Without Saving
            </Button>
            {/* Only when the screen registered a save: otherwise "Save & Close" would close
                without saving anything (e.g. a Style Card, whose sections each save separately). */}
            {pendingClose && saveHandlers[pendingClose.key] && (
              <AlertDialogAction
                onClick={async () => {
                  if (pendingClose) {
                    // A save handler that throws did NOT save (the screen reports why): the tab and its
                    // unsaved changes stay open instead of being closed and lost.
                    let saved = true;
                    try { await saveHandlers[pendingClose.key]?.(); } catch { saved = false; }
                    if (saved) finishClose(pendingClose);
                  }
                  setPendingClose(null);
                }}
              >
                Save &amp; Close
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!pendingBulkClose} onOpenChange={(open) => !open && setPendingBulkClose(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unsaved Changes</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingBulkClose?.dirtyCount === 1
                ? "1 tab has"
                : `${pendingBulkClose?.dirtyCount ?? 0} tabs have`}{" "}
              unsaved changes. Do you want to {pendingBulkClose ? BULK_CLOSE_COPY[pendingBulkClose.kind] : ""} and
              discard them?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingBulkClose(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingBulkClose) finishBulkClose(pendingBulkClose.keys, pendingBulkClose.forceActiveKey);
                setPendingBulkClose(null);
              }}
            >
              Discard &amp; Close
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
