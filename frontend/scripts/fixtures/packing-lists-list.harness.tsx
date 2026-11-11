// Browser harness for scripts/packing-lists-list.browser.test.mjs: mounts the REAL Packing List list
// screen (app/[company]/(auth)/legacy-erp/packing-lists-list/page.tsx) against an in-memory list API.
// window.__open(params) remounts it with those search params (e.g. selection mode).
import { useState } from "react";
import { createRoot } from "react-dom/client";
import PackingListListPage from "@/app/[company]/(auth)/legacy-erp/packing-lists-list/page";

const w = window as any;

function App() {
  const [mounted, setMounted] = useState(1);
  w.__open = (params: Record<string, string>) => {
    w.__params = params;
    setMounted(0);
    setTimeout(() => setMounted((n) => n + 1), 30);
  };
  return <div id="screen">{mounted > 0 && <PackingListListPage key={mounted} />}</div>;
}

createRoot(document.getElementById("root")!).render(<App />);
