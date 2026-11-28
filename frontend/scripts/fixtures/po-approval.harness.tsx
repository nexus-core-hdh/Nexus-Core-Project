// Browser harness for scripts/po-approval.browser.test.mjs: mounts the REAL Purchase Order screen
// (app/[company]/(auth)/legacy-erp/purchase-orders/page.tsx) against an in-memory API whose approval
// status comes from window.__db (status / required), shaped like purchase-order.controller.ts. No
// database. window.__open(params) remounts it.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import PurchaseOrderPage from "@/app/[company]/(auth)/legacy-erp/purchase-orders/page";

const w = window as any;
let generation = 0;
function App() {
  const [n, setN] = useState(0);
  w.__open = (params: Record<string, string>) => {
    const gen = ++generation;
    w.__params = params;
    setN(0);
    setTimeout(() => setN(gen), 30);
    return gen;
  };
  return <div id="screen" data-gen={n} style={{ width: 1300, height: 800, overflow: "auto" }}>{n > 0 && <PurchaseOrderPage key={n} />}</div>;
}
createRoot(document.getElementById("root")!).render(<App />);
