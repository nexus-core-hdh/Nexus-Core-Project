// Browser harness for scripts/bank-receipt.browser.test.mjs: mounts the REAL Bank Receipt screen
// (finance-erp/general-ledger/bank-receipts/page.tsx with its real line grid) or the REAL Bank
// Receipts list (bank-receipts-list/page.tsx) against an in-memory API shaped like
// bank-receipt.controller.ts's responses (lines carry the joined bank account / current account / GL
// account / cost center / forex codes and names; header Debit/Credit = Σ lines). No database.
// window.__open({ screen, params }) remounts one of them.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import BankReceiptPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-receipts/page";
import BankReceiptsListPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-receipts-list/page";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const fail = (m: string) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));
const db = () => w.__db;

const TYPES = [
  [1, "Bank Transaction Receipt"], [2, "Remittance Receipt"], [3, "Money Order Received"], [4, "Bank Payment"], [5, "Bank Special Receipt"],
  [6, "Opening Receipt"], [8, "Forex Selling Document"], [9, "Forex Purchase Document"], [13, "Cheque Collection"], [14, "Cheque Payment"],
].map(([receiptType, label]) => ({ receiptType, label, amountSide: receiptType === 4 ? "credit" : "both" }));
const typeOf = (t: number) => TYPES.find((x) => x.receiptType === t)!;

const lineView = (l: any) => {
  const ba = db().bankAccounts.find((x: any) => x.id === l.bankAccountId);
  const gl = db().gl.find((x: any) => x.id === l.glAccountId);
  const ca = db().accounts.find((x: any) => x.id === l.currentAccountId);
  const cc = db().cc.find((x: any) => x.id === l.costCenterId);
  const fx = db().forex.find((x: any) => x.id === l.forexId);
  return {
    ...l,
    bankAccountCode: ba?.code ?? null, bankAccountName: ba?.name ?? null, bankAccountSpecialCode: ba?.specialCode ?? null,
    bankAccountAccountNo: ba?.accountNo ?? null, bankAccountIbanNo: ba?.ibanNo ?? null,
    glAccountCode: gl?.accountCode ?? null, glAccountName: gl?.accountName ?? null,
    currentAccountCode: ca?.code ?? null, currentAccountName: ca?.name ?? null,
    costCenterCode: cc?.code ?? null, costCenterName: cc?.name ?? null, forexCode: fx?.code ?? null,
  };
};
const headerView = (r: any) => {
  const live = r.lines.filter((l: any) => !l.deleted);
  const { lines: _lines, ...h } = r;
  return {
    ...h, receiptTypeLabel: typeOf(r.receiptType).label, amountSide: typeOf(r.receiptType).amountSide,
    debit: live.reduce((s: number, l: any) => s + (l.debit || 0), 0),
    credit: live.reduce((s: number, l: any) => s + (l.credit || 0), 0),
  };
};
const receipt = (id: number) => db().receipts.find((r: any) => r.id === id && !r.deleted);
const LINE_FIELDS = ["bankAccountId", "currentAccountId", "glAccountId", "costCenterId", "projectId", "forexId", "currentAccountBank", "currentAccountBankBranch",
  "currentAccountAccountNo", "ibanNo", "isAdvancePayment", "controlCode", "documentNo", "explanation", "debit", "credit", "forexRate", "forexDebit", "forexCredit"];

w.__api = {
  glAccounts: { list: () => out(db().gl) },
  worklistFields: { list: (primary?: string) => { log(["worklistFields", primary]); return out(primary === "bank-receipt-list" ? [{ source: "bank-receipt", label: "Bank Receipt List", fields: ["ReceiptType", "ReceiptNo", "ReceiptDate", "DocumentNo", "ControlCode", "SpecialCode", "AccessCode", "Explanation", "CostCenterId", "ForexId", "ForexRate", "CashId", "WorkplaceId", "GLReceiptId", "Debit", "Credit", "IsApproved", "IsLocked", "IsClosed", "IsCancelled"] }] : []); } },
  accounts: { list: () => out(db().accounts) },
  lookupTable: (key: string, term?: string) => {
    const src = key === "cost-center" ? db().cc : key === "forex" ? db().forex : [];
    const t = (term ?? "").toLowerCase();
    return out(src.filter((o: any) => !t || `${o.code} ${o.name}`.toLowerCase().includes(t)));
  },
  bankReceipts: {
    types: () => out(TYPES),
    list: (search?: string, filters: any = {}, paging?: any) => {
      log(["list", search ?? null, filters, paging ?? null]);
      let rows = db().receipts.filter((r: any) => !r.deleted && (!search || `${r.receiptNo} ${r.explanation ?? ""}`.includes(search))
        && (!filters.receiptType || r.receiptType === filters.receiptType)).map(headerView);
      if (paging?.sortBy) {
        const k = paging.sortBy; const d = paging.sortDir === "desc" ? -1 : 1;
        rows = rows.sort((a: any, b: any) => (a[k] > b[k] ? d : a[k] < b[k] ? -d : 0));
      }
      return out({ rows, total: rows.length, page: 1, pageSize: 50, pageCount: 1 });
    },
    get: (id: number) => {
      log(["get", id]);
      const r = receipt(id);
      if (!r) return fail("Bank receipt not found");
      return out({ ...headerView(r), ...(w.__glLink ? { glReceiptNo: "00000007", glReceiptDate: "2026-03-26" } : {}) });
    },
    getByReceiptNo: (t: number, no: string) => { const r = db().receipts.find((x: any) => x.receiptType === t && x.receiptNo === no); return r ? out(headerView(r)) : fail("Bank receipt not found"); },
    previewNextReceiptNo: (t: number) => { log(["preview", t]); return out({ receiptNo: "00000009" }); },
    bankAccounts: () => out(w.__emptyBanks ? [] : db().bankAccounts),
    create: (d: any) => {
      log(["create", d]);
      const r = { id: 50, receiptNo: d.receiptNo ?? "00000009", workplaceName: "Main", readOnlyReason: null, lines: [], ...d };
      db().receipts.push(r);
      return out(headerView(r));
    },
    update: (id: number, d: any) => { log(["update", id, d]); Object.assign(receipt(id), d); return out(headerView(receipt(id))); },
    delete: (id: number) => { log(["delete", id]); receipt(id).deleted = true; return out({ message: "Deleted" }); },
    listItems: (id: number) => { log(["listItems", id]); return out(receipt(id).lines.filter((l: any) => !l.deleted).map(lineView)); },
    createItem: (id: number, d: any) => {
      log(["createItem", id, d]);
      if (!d.bankAccountId) return fail("Bank account is required");
      const l = { id: ++db().nextLineId, itemOrderNo: receipt(id).lines.length + 1, ...Object.fromEntries(LINE_FIELDS.map((k) => [k, d[k] ?? null])) };
      receipt(id).lines.push(l);
      return out(lineView(l));
    },
    updateItem: (id: number, itemId: number, d: any) => {
      log(["updateItem", id, itemId, d]);
      const l = receipt(id).lines.find((x: any) => x.id === itemId);
      Object.assign(l, Object.fromEntries(LINE_FIELDS.filter((k) => k in d).map((k) => [k, d[k]])));
      return out(lineView(l));
    },
    removeItem: (id: number, itemId: number) => { log(["removeItem", id, itemId]); receipt(id).lines.find((x: any) => x.id === itemId).deleted = true; return out({ message: "Deleted" }); },
    // Approval / posting — the server's state changes (bank-receipt.service.ts / bank-receipt-posting.service.ts).
    approve: (id: number) => { log(["approve", id]); Object.assign(receipt(id), { isApproved: true, readOnlyReason: "approved" }); return out(headerView(receipt(id))); },
    unapprove: (id: number) => { log(["unapprove", id]); Object.assign(receipt(id), { isApproved: false, readOnlyReason: null }); return out(headerView(receipt(id))); },
    postingPreview: (id: number) => {
      log(["postingPreview", id]);
      const r = receipt(id);
      const amount = r.lines.filter((l: any) => !l.deleted).reduce((s: number, l: any) => s + (l.credit || 0), 0).toFixed(4);
      return out(w.__preview ?? {
        receiptNo: r.receiptNo, postable: true, status: "approved", errors: [], warnings: [],
        lines: [
          { receiptLine: 1, side: "opposite", accountCode: "02-01", accountName: "Payable", debit: amount, credit: "0" },
          { receiptLine: 1, side: "bank", accountCode: "02-01-01", accountName: "Meezan current Account", debit: "0", credit: amount },
        ],
        totalDebit: amount, totalCredit: amount,
      });
    },
    post: (id: number) => {
      log(["post", id]);
      Object.assign(receipt(id), { glReceiptId: 77, glReceiptNo: "00000012", glReceiptDate: "2026-03-26", isLocked: true, readOnlyReason: "posted to the general ledger" });
      return out({ receiptNo: receipt(id).receiptNo, glReceiptId: 77, glReceiptNo: "00000012", warnings: (w.__preview?.warnings ?? []) });
    },
    reverse: (id: number) => {
      log(["reverse", id]);
      Object.assign(receipt(id), { glReceiptId: null, glReceiptNo: null, glReceiptDate: null, isLocked: false, readOnlyReason: "approved" });
      return out({ receiptNo: receipt(id).receiptNo, reversal: { id: 78, receiptNo: "00000013" } });
    },
    listAttachments: () => out([]),
    uploadAttachment: () => out({}),
    removeAttachment: () => out({}),
    attachmentContentUrl: () => "about:blank",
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
      {state.n > 0 && (state.screen === "list" ? <BankReceiptsListPage key={state.n} /> : <BankReceiptPage key={state.n} />)}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
