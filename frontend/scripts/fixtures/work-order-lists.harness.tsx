// Browser harness for scripts/work-order-lists.browser.test.mjs: mounts the REAL Purchase Orders / Subcontract Orders /
// Subcontract Receipts / Inventory Receipts list screens against a recording API (the test's stub of
// @/lib/nexuscore-api). window.__open(name, params) remounts one with those link params. StrictMode, as next dev.
import React, { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import PurchaseOrdersList from "@/app/[company]/(auth)/legacy-erp/purchase-orders-list/page";
import SubcontractOrdersList from "@/app/[company]/(auth)/legacy-erp/subcontract-orders-list/page";
import SubcontractReceiptsList from "@/app/[company]/(auth)/legacy-erp/subcontract-receipts-list/page";
import InventoryReceiptsList from "@/app/[company]/(auth)/legacy-erp/inventory-receipts-list/page";

const PAGES: Record<string, React.ComponentType> = {
  "purchase-orders": PurchaseOrdersList, "subcontract-orders": SubcontractOrdersList,
  "subcontract-receipts": SubcontractReceiptsList, "inventory-receipts": InventoryReceiptsList,
};
const w = window as any;
let generation = 0;
function App() {
  const [cur, setCur] = useState<{ name: string; gen: number } | null>(null);
  w.__open = (name: string, params: Record<string, string>) => {
    const gen = ++generation;
    w.__params = params; w.__calls = [];
    setCur(null);
    setTimeout(() => setCur({ name, gen }), 30);
    return gen;
  };
  const Page = cur ? PAGES[cur.name] : null;
  return <div id="screen" data-gen={cur?.gen ?? 0}>{Page && <Page key={cur!.gen} />}</div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
