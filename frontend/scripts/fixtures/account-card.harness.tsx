// Browser harness for scripts/account-card.browser.test.mjs: mounts the REAL Account Card screen
// (app/[company]/(auth)/finance-erp/general-ledger/account-card/page.tsx) against an in-memory API shaped
// like gl-account.controller.ts (get / list / create / update, and the read-only monthly / forex-breakdown
// views built from window.__db.ledger — posted lines only). No database. window.__open(params) remounts it.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import AccountCardPage from "@/app/[company]/(auth)/finance-erp/general-ledger/account-card/page";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const fail = (m: string) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));
const db = () => w.__db;
const view = (a: any) => ({ ...a, forexCode: db().forex.find((f: any) => f.id === a.forexId)?.code ?? null });

w.__api = {
  lookupTable: (key: string) => out(key === "forex" ? db().forex : []),
  glAccounts: {
    list: (search?: string) => { log(["list", search ?? null]); return out(db().accounts.filter((a: any) => !search || a.accountCode.includes(search)).map(view)); },
    get: (id: number) => { log(["get", id]); const a = db().accounts.find((x: any) => x.id === id); return a ? out(view(a)) : fail("Account not found"); },
    create: (d: any) => {
      log(["create", d]);
      if (db().accounts.some((a: any) => a.accountCode.toLowerCase() === d.accountCode.toLowerCase())) return fail(`Account code "${d.accountCode}" already exists.`);
      const a = { id: 100 + db().accounts.length, ...d }; db().accounts.push(a); return out(view(a));
    },
    update: (id: number, d: any) => { log(["update", id, d]); const a = db().accounts.find((x: any) => x.id === id); Object.assign(a, d); return out(view(a)); },
    monthly: (id: number, q: any) => {
      log(["monthly", id, q]);
      if (db().monthlyFail) return fail("Server unavailable");
      const lines = db().ledger.filter((l: any) => l.accountId === id && (!q.forexId || l.forexId === q.forexId));
      const inYear = lines.filter((l: any) => l.year === q.year);
      const rows = Array.from({ length: 12 }, (_, i) => {
        const m = inYear.filter((l: any) => l.month === i + 1);
        const debit = m.reduce((s: number, l: any) => s + (l.debit ?? 0), 0);
        const credit = m.reduce((s: number, l: any) => s + (l.credit ?? 0), 0);
        return { month: i + 1, debit: String(debit), credit: String(credit), balance: String(debit - credit) };
      });
      const sum = (k: string) => rows.reduce((s, r: any) => s + Number(r[k]), 0);
      return out({
        accountId: id, year: q.year, forexId: q.forexId ?? null, forexCode: db().forex.find((f: any) => f.id === q.forexId)?.code ?? null, basis: "posted",
        rows, totals: { debit: String(sum("debit")), credit: String(sum("credit")), balance: String(sum("balance")) },
        years: [...new Set(lines.map((l: any) => l.year))].sort(),
      });
    },
    forexBreakdown: (id: number, q: any) => { log(["forexBreakdown", id, q]); return out(db().breakdown.filter((r: any) => r.accountId === id).map(({ accountId: _a, ...r }: any) => ({ ...r, year: q.yearBased ? r.year : null }))); },
  },
};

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
  return <div id="screen" data-gen={n} style={{ width: 1200, height: 700, overflow: "auto" }}>{n > 0 && <AccountCardPage key={n} />}</div>;
}
createRoot(document.getElementById("root")!).render(<App />);
