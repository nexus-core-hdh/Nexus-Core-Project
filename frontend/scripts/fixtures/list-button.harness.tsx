// Browser harness for scripts/list-button.browser.test.mjs: the REAL ListButton, openListTab
// (lib/workspace/navigate.ts), workspace registry (registry.tsx) and workspace tab store, with a small
// route table instead of the generated one. Open tabs are rendered exactly like WorkspaceContentStack
// does (inactive tabs stay mounted, hidden; React key `${mount.key}:${mount.href}`), and every list
// screen keeps a local search box state — so a test can see whether List kept the list's state or
// opened it afresh. window.__store is the real store.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ListButton } from "@/components/shared/list-button";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { findWorkspaceModule } from "@/lib/workspace/registry";

const w = window as any;
w.__store = useWorkspaceStore;
// The harness page has no app origin: record the address-bar updates instead of performing them.
w.history.replaceState = (_s: unknown, _t: string, url: string) => { (w.__urls = w.__urls || []).push(url); };

function ListScreen({ tabKey, href }: { tabKey: string; href: string }) {
  const [search, setSearch] = useState("");
  return (
    <div data-testid={`screen:${tabKey}`} data-href={href}>
      <input aria-label={`search ${tabKey}`} value={search} onChange={(e) => setSearch(e.target.value)} />
    </div>
  );
}

function Stack() {
  const tabs = useWorkspaceStore((s) => s.tabs);
  const activeKey = useWorkspaceStore((s) => s.activeKey);
  return (
    <div id="stack">
      {tabs.map((tab) => {
        if (!findWorkspaceModule(tab.key.split("?")[0])) return null;
        const mount = tab.mount ?? { key: tab.key, href: tab.href };
        return (
          <div key={mount.key} data-tab={tab.key} style={{ display: tab.key === activeKey ? "block" : "none" }}>
            <ListScreen key={`${mount.key}:${mount.href}`} tabKey={tab.key} href={mount.href} />
          </div>
        );
      })}
    </div>
  );
}

function App() {
  const [href, setHref] = useState("/legacy-erp/purchase-orders-list");
  w.__setListHref = setHref;
  return (
    <div id="screen">
      <div id="toolbar"><ListButton href={href} className="h-7 text-xs" /></div>
      <Stack />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
