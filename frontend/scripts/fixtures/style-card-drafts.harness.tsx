// Browser harness for scripts/style-card-drafts.browser.test.mjs: the REAL Workspace tab bar and the
// REAL Style Card record page (app/[company]/(auth)/plm/style-cards/[id]/page.tsx — General, BOM,
// Explanation, Wash & Care, ...) against an in-memory backend (window.__db; @/lib/nexuscore-api is
// stubbed by the test). Like the app, a record page is NOT kept mounted by the workspace: the screen
// below renders only the active tab's record, keyed by it, so switching tabs unmounts the page and
// switching back mounts it fresh — exactly what lost unsaved edits before drafts existed.
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { WorkspaceTabBar } from "@/components/layout/workspace/workspace-tab-bar";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import StyleCardDetailPage from "@/app/[company]/(auth)/plm/style-cards/[id]/page";
import { BomTab } from "@/app/[company]/(auth)/plm/style-cards/[id]/_components/bom-tab";

/** One BOM instance whose card changes IN PLACE (same component, new styleCardId) — window.__probe(id). */
function Probe() {
  const [id, setId] = useState<string | null>(null);
  w.__probe = setId;
  if (!id) return null;
  return (
    <div id="probe" data-card={id}>
      <BomTab styleCardId={id} card={w.__db.cards[id]} onReloadCard={() => {}} />
    </div>
  );
}

const w = window as any;

/** Opens (or switches to) the workspace tab of a Style Card — or of the Style Cards list ("list"). */
w.__openTab = (id: string) => {
  const key = id === "list" ? "/plm/style-cards" : `/plm/style-cards/${id}`;
  const store = useWorkspaceStore.getState();
  if (store.tabs.some((t) => t.key === key)) store.activateTab(key);
  else store.openTab({ key, href: key, title: id === "list" ? "Style Cards" : `Style Card | ${id}` });
};
w.__store = useWorkspaceStore;

function Screen() {
  const activeKey = useWorkspaceStore((s) => s.activeKey);
  const match = activeKey?.match(/^\/plm\/style-cards\/([^/?]+)$/);
  w.__routeId = match?.[1] ?? null;
  if (!activeKey) return <div id="screen">no tab</div>;
  if (!match) return <div id="screen" data-screen="list">Style Cards list</div>;
  return (
    <div id="screen" data-card={match[1]}>
      <StyleCardDetailPage key={activeKey} />
    </div>
  );
}

function App() {
  return (
    <div>
      <WorkspaceTabBar />
      <Screen />
      <Probe />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
