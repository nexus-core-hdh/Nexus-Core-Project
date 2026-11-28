// Browser harness for scripts/gl-receipt-workspace.browser.test.mjs: the GL Receipts list → GL Receipt
// flow through the REAL workspace tab system — lib/workspace/navigate.ts (navigateOrOpenTab,
// replaceWorkspaceUrl, syncModuleRouteTab), lib/workspace/registry.tsx (tab keys), the persisted
// workspace store, WorkspaceContentStack + tab context (what each tab's screen reads as its params),
// the lookup store / useMasterLookupField, and the REAL list and receipt pages. Stubbed by the test:
// next/navigation (an in-memory URL that history.replaceState updates), company-path (no slug), the
// generated registry (just these two real screens), the settings API (saved workspace) and the data
// API — the in-memory one of gl-receipt.harness.tsx, imported for it (its own screen renders into a
// hidden #root and is not used here).
import "./gl-receipt.harness";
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

// The tab strip: what the real tab bar shows / does (goTo = activateTab + replaceWorkspaceUrl).
function Tabs() {
  const tabs = useWorkspaceStore((s) => s.tabs);
  const active = useWorkspaceStore((s) => s.activeKey);
  return (
    <ul id="tabs">
      {tabs.map((t) => <li key={t.key} data-key={t.key} data-href={t.href} data-active={t.key === active ? "1" : "0"}>{t.key}</li>)}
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
    const s = useWorkspaceStore.getState();
    return { active: s.activeKey, tabs: s.tabs.map((t) => ({ key: t.key, href: t.href })) };
  },
};

createRoot(document.getElementById("ws-root")!).render(
  <>
    <Tabs />
    <div id="ws" style={{ width: 1280, height: 760, position: "relative" }}><WorkspaceContentStack /></div>
  </>,
);
