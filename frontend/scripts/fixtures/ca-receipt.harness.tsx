// Browser harness for scripts/ca-receipt.browser.test.mjs: mounts the REAL Current Account Receipt screen
// (finance-erp/general-ledger/current-account-receipts/page.tsx with its real grid) or the REAL list
// against an in-memory API shaped like current-account-receipt.controller.ts. No database.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import CaReceiptPage from "@/app/[company]/(auth)/finance-erp/general-ledger/current-account-receipts/page";
import CaReceiptsListPage from "@/app/[company]/(auth)/finance-erp/general-ledger/current-account-receipts-list/page";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const fail = (m: string) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));
const db = () => w.__db;

const TYPES = [
  [1, "Cash Payment", "debit"], [2, "Cash Collection", "credit"], [3, "Debit Note", "both"], [4, "Credit Note", "both"],
].map(([receiptType, label, amountSide]) => ({ receiptType, label, amountSide }));
const typeOf = (t: number) => TYPES.find((x) => x.receiptType === t)!;
const acc = (id: number | null) => db().accounts.find((a: any) => a.id === id);
const lineView = (l: any) => ({
  ...l, currentAccountCode: acc(l.currentAccountId)?.code ?? null, currentAccountName: acc(l.currentAccountId)?.name ?? null,
  dealerCode: acc(l.dealerId)?.code ?? null, dealerName: acc(l.dealerId)?.name ?? null,
  forexCode: db().forex.find((x: any) => x.id === l.forexId)?.code ?? null,
});
const headerView = (r: any) => {
  const { lines: _l, ...h } = r;
  const cash = db().cash.find((c: any) => c.id === r.cashId);
  return { ...h, receiptTypeLabel: typeOf(r.receiptType).label, amountSide: typeOf(r.receiptType).amountSide, cashCode: cash?.code ?? null, cashName: cash?.name ?? null };
};
const receipt = (id: number) => db().receipts.find((r: any) => r.id === id && !r.deleted);

w.__api = {
  accounts: { list: () => out(w.__emptyAccounts ? [] : db().accounts) },
  worklistFields: { list: (primary?: string) => { log(["worklistFields", primary]); return out(primary === "current-account-receipt-list" ? [{ source: "current-account-receipt", label: "Current Account Receipt List", fields: ["ReceiptType", "ReceiptNo", "ReceiptDate", "DocumentNo", "ControlCode", "SpecialCode", "AccessCode", "Explanation", "CostCenterId", "ForexId", "ForexRate", "CashId", "WorkplaceId", "GLReceiptId", "Debit", "Credit", "IsApproved", "IsLocked", "IsClosed", "IsCancelled"] }] : []); } },
  lookupTable: (key: string) => out(key === "forex" ? db().forex : key === "cash" ? db().cash : []),
  currentAccountReceipts: {
    types: () => out(TYPES),
    list: (search?: string, filters: any = {}, paging?: any) => {
      log(["list", search ?? null, filters, paging ?? null]);
      let rows = db().receipts.filter((r: any) => !r.deleted && (!filters.receiptType || r.receiptType === filters.receiptType)).map(headerView);
      if (paging?.sortBy) { const k = paging.sortBy; const d = paging.sortDir === "desc" ? -1 : 1; rows = rows.sort((a: any, b: any) => (a[k] > b[k] ? d : a[k] < b[k] ? -d : 0)); }
      return out({ rows, total: rows.length, page: 1, pageSize: 50, pageCount: 1 });
    },
    get: (id: number) => { const r = receipt(id); return r ? out(headerView(r)) : fail("not found"); },
    getByReceiptNo: () => fail("not found"),
    previewNextReceiptNo: () => out({ receiptNo: "00000006" }),
    paymentCards: () => out([]),
    accountBalance: (id: number) => { log(["balance", id]); return out({ available: false }); },
    create: (d: any) => { log(["create", d]); const r = { id: 50, receiptNo: d.receiptNo ?? "00000006", workplaceName: "Main", readOnlyReason: null, lines: [], ...d }; db().receipts.push(r); return out(headerView(r)); },
    update: (id: number, d: any) => { log(["update", id, d]); Object.assign(receipt(id), d); return out(headerView(receipt(id))); },
    delete: (id: number) => { receipt(id).deleted = true; return out({}); },
    listItems: (id: number) => out(receipt(id).lines.map(lineView)),
    createItem: (id: number, d: any) => {
      log(["createItem", id, d]);
      if (!d.currentAccountId) return fail("Current account is required");
      const l = { id: 900 + receipt(id).lines.length, itemOrderNo: receipt(id).lines.length + 1, ...d };
      receipt(id).lines.push(l);
      return out(lineView(l));
    },
    updateItem: (id: number, itemId: number, d: any) => { log(["updateItem", id, itemId, d]); const l = receipt(id).lines.find((x: any) => x.id === itemId); Object.assign(l, d); return out(lineView(l)); },
    removeItem: () => out({}),
    listAttachments: () => out([]), uploadAttachment: () => out({}), removeAttachment: () => out({}), attachmentContentUrl: () => "about:blank",
  },
};

let generation = 0;
function App() {
  const [state, setState] = useState<{ n: number; screen: "form" | "list" }>({ n: 0, screen: "form" });
  w.__open = (o: { screen?: "form" | "list"; params?: Record<string, string> } = {}) => {
    const gen = ++generation;
    w.__params = o.params ?? {};
    setState({ n: 0, screen: o.screen ?? "form" });
    setTimeout(() => setState((s) => ({ ...s, n: gen })), 30);
    return gen;
  };
  return (
    <div id="screen" data-gen={state.n} style={{ width: 1400, height: 800, overflow: "auto" }}>
      {state.n > 0 && (state.screen === "list" ? <CaReceiptsListPage key={state.n} /> : <CaReceiptPage key={state.n} />)}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
