// Browser harness for scripts/plm-templates-list.browser.test.mjs: the PLM Templates list → template form
// flow through the REAL workspace tab system — lib/workspace/navigate.ts (navigateOrOpenTab, openListTab),
// lib/workspace/registry.tsx (tab keys), the persisted workspace store, WorkspaceContentStack + tab context
// (what each tab's screen reads as its params), the dirty / record-id hooks, and the REAL list and form
// pages, in React.StrictMode as `next dev` renders them. Stubbed by the test: next/navigation (an in-memory
// URL), company-path (no slug), the generated registry (just these two real screens), the settings API and
// the data API (an in-memory backend, window.__db, that keeps what Save writes).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceContentStack } from "@/components/layout/workspace/workspace-content-stack";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { navigateOrOpenTab, replaceWorkspaceUrl } from "@/lib/workspace/navigate";

const w = window as any;
w.__router = {
  push: (h: string) => (w.__pushed = w.__pushed || []).push(h),
  replace: (h: string) => (w.__pushed = w.__pushed || []).push(h),
  prefetch: () => {},
  back: () => (w.__pushed = w.__pushed || []).push("back"),
};

function Tabs() {
  const tabs = useWorkspaceStore((s) => s.tabs);
  const active = useWorkspaceStore((s) => s.activeKey);
  return (
    <ul id="tabs">
      {tabs.map((t) => <li key={t.key} data-key={t.key} data-href={t.href} data-active={t.key === active ? "1" : "0"} data-dirty={t.dirty ? "1" : "0"}>{t.key}</li>)}
    </ul>
  );
}

w.__ws = {
  hydrated: () => !!(useWorkspaceStore as any).persist?.hasHydrated?.(),
  open: (href: string) => navigateOrOpenTab(w.__router, href),
  goTo: (key: string) => {
    const tab = useWorkspaceStore.getState().tabs.find((t) => t.key === key);
    if (!tab) throw new Error(`no tab ${key}`);
    useWorkspaceStore.getState().activateTab(tab.key);
    replaceWorkspaceUrl(w.__router, tab.href);
  },
  close: (key: string) => useWorkspaceStore.getState().closeTab(key),
  state: () => {
    const s: any = useWorkspaceStore.getState();
    return { active: s.activeKey, tabs: s.tabs.map((t: any) => ({ key: t.key, href: t.href, dirty: !!t.dirty })) };
  },
  /** The tab's registered Save & Close handler (what the tab bar runs), or null. */
  saveHandler: (key: string) => {
    const s: any = useWorkspaceStore.getState();
    return s.saveHandlers?.[key] ?? null;
  },
};

createRoot(document.getElementById("ws-root")!).render(
  <StrictMode>
    <Tabs />
    <div id="ws" style={{ width: 1500, height: 820, position: "relative" }}><WorkspaceContentStack /></div>
  </StrictMode>,
);
