// Browser harness for scripts/po-vat.browser.test.mjs: mounts the REAL Purchase Order line grid
// (purchase-order-line-grid.tsx) against an in-memory API (no database). window.__open({ orderId,
// defaults, prefill }) remounts it; every API call is logged to window.__calls.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PurchaseOrderLineGrid } from "@/components/legacy-erp/purchase-order-line-grid";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));

const api = {
  listItems: (id: number) => { log(["listItems", id]); return out(w.__db.lines); },
  createItem: (_id: number, d: any) => { log(["createItem", d]); return out({ id: 900 + (w.__calls?.length ?? 0), ...d }); },
  updateItem: (_id: number, itemId: number, d: any) => { log(["updateItem", itemId, d]); return out({ id: itemId, ...d }); },
  removeItem: (_id: number, itemId: number) => { log(["removeItem", itemId]); return out({ message: "Deleted" }); },
  update: (id: number, d: any) => { log(["update", id, d]); return out({ id, ...d }); },
};

type State = { n: number; orderId: number | null; defaults: { rate: string | null; mode: 0 | 1 | null } | null; prefill: any[] | undefined };

function App() {
  const [s, setS] = useState<State>({ n: 0, orderId: null, defaults: null, prefill: undefined });
  w.__open = (p: { orderId?: number | null; defaults?: State["defaults"]; prefill?: any[] } = {}) => {
    setS({ n: 0, orderId: null, defaults: null, prefill: undefined });
    setTimeout(() => setS((x) => ({ n: x.n + 1 || 1, orderId: p.orderId ?? null, defaults: p.defaults ?? null, prefill: p.prefill })), 30);
  };
  return (
    <div id="screen">
      {s.n > 0 && <PurchaseOrderLineGrid key={s.n} ref={(g) => { w.__grid = g; }} orderReceiptId={s.orderId} api={api} vatDefaults={s.defaults} initialLines={s.prefill} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
