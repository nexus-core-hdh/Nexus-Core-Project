// Browser harness for scripts/gl-receipt.browser.test.mjs: mounts the REAL GL Receipt screen
// (finance-erp/general-ledger/gl-receipts/page.tsx, with its real line grid) or the REAL GL
// Receipts list (gl-receipts-list/page.tsx) against an in-memory API shaped like
// gl-receipt.controller.ts's responses (lines carry accountCode/accountName of their GL_Account,
// header Debit/Credit = sum of lines, accountBalance = Σ debit − Σ credit of the account's lines).
// window.__open({ screen, params }) remounts one of them. No database is used.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import GlReceiptPage from "@/app/[company]/(auth)/finance-erp/general-ledger/gl-receipts/page";
import GlReceiptsListPage from "@/app/[company]/(auth)/finance-erp/general-ledger/gl-receipts-list/page";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const fail = (m: string) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));
const db = () => w.__db;

const lineView = (l: any) => {
  const a = db().gl.find((g: any) => g.id === l.accountId);
  const c = db().cc.find((x: any) => x.id === l.costCenterId);
  return { ...l, accountCode: a?.accountCode ?? null, accountName: a?.accountName ?? null, costCenterCode: c?.code ?? null, costCenterName: c?.name ?? null };
};
const headerView = (r: any) => {
  const live = r.lines.filter((l: any) => !l.deleted);
  const { lines: _lines, ...h } = r;
  return {
    ...h, receiptTypeLabel: "General Ledger Receipt",
    debit: live.reduce((s: number, l: any) => s + (l.debit || 0), 0),
    credit: live.reduce((s: number, l: any) => s + (l.credit || 0), 0),
  };
};
const receipt = (id: number) => db().receipts.find((r: any) => r.id === id && !r.deleted);
const lineFields = ["accountId", "costCenterId", "explanation", "manufacturingOrderNo", "termDate", "documentNo", "debit", "credit"];

w.__api = {
  glAccounts: { list: () => out(db().gl) },
  lookupTable: (key: string, term?: string) => {
    const src = key === "cost-center" ? db().cc : key === "manufacturing-order" ? db().wo : key === "project" ? db().projects : [];
    const t = (term ?? "").toLowerCase();
    return out(src.filter((o: any) => !t || `${o.code} ${o.name}`.toLowerCase().includes(t)));
  },
  glReceipts: {
    list: (search?: string, paging?: any) => {
      log(["list", search ?? null, paging?.page ?? null]);
      const rows = db().receipts.filter((r: any) => !r.deleted && (!search || r.receiptNo.includes(search))).map(headerView);
      return out({ rows, total: rows.length, page: 1, pageSize: 50, pageCount: 1 });
    },
    get: (id: number) => { log(["get", id]); const r = receipt(id); return r ? out(headerView(r)) : fail("GL receipt not found"); },
    previewNextReceiptNo: () => out({ receiptNo: "00000003" }),
    accountBalance: (accountId: number) => {
      log(["accountBalance", accountId]);
      const ls = db().receipts.filter((r: any) => !r.deleted).flatMap((r: any) => r.lines).filter((l: any) => !l.deleted && l.accountId === accountId);
      const bal = ls.reduce((s: number, l: any) => s + (l.debit || 0) - (l.credit || 0), 0);
      return out({ id: accountId, balance: Math.abs(bal), side: bal > 0 ? "DB" : bal < 0 ? "CR" : "" });
    },
    create: (d: any) => {
      log(["create", d]);
      const r = { id: 50, receiptType: 1, receiptNo: d.receiptNo ?? "00000003", workplaceName: "Main Factory", resource: null, readOnlyReason: null, regBookNo: null, lines: [], ...d };
      db().receipts.push(r);
      return out(headerView(r));
    },
    update: (id: number, d: any) => { log(["update", id, d]); Object.assign(receipt(id), d); return out(headerView(receipt(id))); },
    delete: (id: number) => { log(["delete", id]); receipt(id).deleted = true; return out({ message: "Deleted" }); },
    listItems: (id: number) => { log(["listItems", id]); return out(receipt(id).lines.filter((l: any) => !l.deleted).map(lineView)); },
    createItem: (id: number, d: any) => {
      log(["createItem", id, d]);
      if (!d.accountId) return fail("Account is required");
      if (d.debit > 0 && d.credit > 0) return fail("A line can have a debit or a credit amount, not both");
      const l = { id: ++db().nextLineId, itemOrderNo: receipt(id).lines.length + 1, ...Object.fromEntries(lineFields.map((k) => [k, d[k] ?? null])) };
      receipt(id).lines.push(l);
      return out(lineView(l));
    },
    updateItem: (id: number, itemId: number, d: any) => {
      log(["updateItem", id, itemId, d]);
      if (d.debit > 0 && d.credit > 0) return fail("A line can have a debit or a credit amount, not both");
      const l = receipt(id).lines.find((x: any) => x.id === itemId);
      Object.assign(l, Object.fromEntries(lineFields.filter((k) => k in d).map((k) => [k, d[k]])));
      return out(lineView(l));
    },
    removeItem: (id: number, itemId: number) => { log(["removeItem", id, itemId]); receipt(id).lines.find((x: any) => x.id === itemId).deleted = true; return out({ message: "Deleted" }); },
    listAttachments: () => out([]),
    uploadAttachment: () => out({}),
    removeAttachment: () => out({}),
    attachmentContentUrl: () => "about:blank",
  },
};

// Each __open() returns a new generation number; #screen carries data-gen of the mounted screen,
// so a test can wait for exactly that mount (never the previous screen's DOM).
let generation = 0;
function App() {
  type Size = { width: number; height: number };
  const [state, setState] = useState<{ n: number; screen: "form" | "list"; size: Size }>({ n: 0, screen: "form", size: { width: 1280, height: 760 } });
  // o.size / __resize set the workspace pane's box; like the app's pane it scrolls when the screen
  // is taller than it (the screen itself is h-full inside it).
  w.__open = (o: { screen?: "form" | "list"; params?: Record<string, string>; size?: Size } = {}) => {
    const gen = ++generation;
    w.__params = o.params ?? {};
    setState({ n: 0, screen: o.screen ?? "form", size: o.size ?? { width: 1280, height: 760 } });
    setTimeout(() => setState((s) => ({ ...s, n: gen })), 30);
    return gen;
  };
  w.__resize = (size: Size) => setState((s) => ({ ...s, size }));
  return (
    <div id="screen" data-gen={state.n} style={{ width: state.size.width, height: state.size.height, overflow: "auto" }}>
      {state.n > 0 && (state.screen === "list" ? <GlReceiptsListPage key={state.n} /> : <GlReceiptPage key={state.n} />)}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
