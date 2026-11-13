// Browser harness for scripts/receipt-vat-defaults.browser.test.mjs: mounts the REAL Inventory Receipt
// line grid with the company default VAT (vatDefaults prop) against an in-memory lines API.
// window.__open({ receiptId, defaults }) remounts it; window.__grid is the grid's imperative handle
// (importLines = the Pending Orders import path); window.__totals holds the last onTotalsChange.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { InventoryReceiptLineGrid, type InventoryReceiptLineGridHandle } from "@/app/[company]/(auth)/legacy-erp/inventory-receipts/_components/inventory-receipt-line-grid";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));

const api = {
  listItems: (id: number) => { log(["listItems", id]); return out(w.__db.lines); },
  createItem: (_id: number, d: any) => { log(["createItem", d]); return out({ id: 999, ...d }); },
  updateItem: (_id: number, itemId: number, d: any) => { log(["updateItem", itemId, d]); return out({ id: itemId, ...d }); },
  removeItem: () => out({ message: "Deleted" }),
};

type State = { n: number; receiptId: number | null; defaults: { rate: string | null; mode: 0 | 1 | null } | null };

function App() {
  const [state, setState] = useState<State>({ n: 0, receiptId: null, defaults: null });
  const grid = useRef<InventoryReceiptLineGridHandle>(null);
  w.__grid = grid;
  w.__open = (params: { receiptId?: number | null; defaults?: State["defaults"] } = {}) => {
    setState({ n: 0, receiptId: null, defaults: null });
    setTimeout(() => setState((s) => ({ n: s.n + 1 || 1, receiptId: params.receiptId ?? null, defaults: params.defaults ?? null })), 30);
  };
  return (
    <div id="screen">
      {state.n > 0 && (
        <InventoryReceiptLineGrid key={state.n} ref={grid} inventoryReceiptId={state.receiptId} api={api} vatDefaults={state.defaults}
          onTotalsChange={(t) => { w.__totals = t; }} />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
