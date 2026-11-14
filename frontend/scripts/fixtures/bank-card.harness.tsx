// Browser harness for scripts/bank-card.browser.test.mjs: mounts the REAL Bank Cards list, Bank Card,
// Bank Account Cards list and Bank Account Card screens against an in-memory API shaped like
// bank-card.controller.ts. No database. window.__open({ screen, params }) remounts one of them.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import BankCardsListPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-cards-list/page";
import BankCardPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-cards/page";
import BankAccountCardsListPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-account-cards-list/page";
import BankAccountCardPage from "@/app/[company]/(auth)/finance-erp/general-ledger/bank-account-cards/page";

const w = window as any;
const clone = (v: any) => JSON.parse(JSON.stringify(v));
const out = (v: any) => new Promise((r) => setTimeout(() => r(clone(v)), 5));
const fail = (m: string) => new Promise((_, j) => setTimeout(() => j(new Error(m)), 5));
const log = (c: any) => (w.__calls = w.__calls || []).push(clone(c));
const db = () => w.__db;
const bankView = (b: any) => ({ ...b, accountCount: db().accounts.filter((a: any) => a.bankId === b.id).length });
const accountView = (a: any) => { const b = db().banks.find((x: any) => x.id === a.bankId); return { ...a, bankCode: b?.bankCode, bankName: b?.bankName }; };

w.__api = {
  lookupTable: (key: string) => out(key === "forex" ? db().forex : []),
  bankCards: {
    list: (search?: string, paging?: any) => { log(["banks", search ?? null, paging]); return out({ rows: db().banks.map(bankView), total: db().banks.length }); },
    get: (id: number) => { const b = db().banks.find((x: any) => x.id === id); return b ? out(bankView(b)) : fail("Bank not found"); },
    getByCode: (code: string) => { const b = db().banks.find((x: any) => x.bankCode === code); return b ? out(bankView(b)) : fail("Bank not found"); },
    create: (d: any) => { log(["createBank", d]); const b = { id: 90, ...d, readOnly: false }; db().banks.push(b); return out(bankView(b)); },
    update: (id: number, d: any) => { log(["updateBank", id, d]); const b = db().banks.find((x: any) => x.id === id); Object.assign(b, d); return out(bankView(b)); },
    delete: () => out({}),
    forexBreakdown: (id: number, q: any) => { log(["bankForex", id, q]); return out(db().bankForex); },
    refs: (kind: string) => out(kind === "main-bank" ? db().mainBanks : []),
  },
  bankAccountCards: {
    list: (search?: string, bankId?: number | null) => { log(["accounts", search ?? null, bankId ?? null]); const rows = db().accounts.filter((a: any) => !bankId || a.bankId === bankId).map(accountView); return out({ rows, total: rows.length }); },
    get: (id: number) => { const a = db().accounts.find((x: any) => x.id === id); return a ? out(accountView(a)) : fail("Bank account not found"); },
    getByCode: () => fail("not found"),
    create: (d: any) => { log(["createAccount", d]); const a = { id: 91, ...d, readOnly: false }; db().accounts.push(a); return out(accountView(a)); },
    update: (id: number, d: any) => { log(["updateAccount", id, d]); const a = db().accounts.find((x: any) => x.id === id); Object.assign(a, d); return out(accountView(a)); },
    delete: () => out({}),
    integration: () => out(db().integration),
    totalsMeta: () => out({ years: [2026], types: [1] }),
    status: (id: number, q: any) => { log(["status", id, q]); return out(db().status); },
    monthly: (id: number, q: any) => { log(["monthly", id, q]); return out(db().monthly); },
    forexBreakdown: (id: number, q: any) => { log(["accountForex", id, q]); return out(q.yearBased ? db().accountForexYears : db().accountForex); },
  },
};

const SCREENS: Record<string, any> = { banks: BankCardsListPage, bank: BankCardPage, accounts: BankAccountCardsListPage, account: BankAccountCardPage };
let generation = 0;
function App() {
  const [state, setState] = useState<{ n: number; screen: string }>({ n: 0, screen: "banks" });
  w.__open = (o: { screen: string; params?: Record<string, string> }) => {
    const gen = ++generation;
    w.__params = o.params ?? {};
    setState({ n: 0, screen: o.screen });
    setTimeout(() => setState((s) => ({ ...s, n: gen })), 30);
    return gen;
  };
  const Screen = SCREENS[state.screen];
  return <div id="screen" data-gen={state.n} style={{ width: 1400, height: 800, overflow: "auto" }}>{state.n > 0 && <Screen key={state.n} />}</div>;
}
createRoot(document.getElementById("root")!).render(<App />);
