"use client";

import { useEffect, useRef, useState } from "react";
import { CreditCard, FilePlus2, FolderOpen, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { ManagedGrid, type ManagedColumn } from "@/components/finance-erp/managed-grid";
import { BANK_ACCOUNT_CARD_PATH } from "@/lib/finance-erp/general-ledger/bank-card";

// Bank Account Cards list — FI_BankAccount rows of the company's banks (legacyErpApi.bankAccountCards).
// Opened from a Bank Card's "Bank Accounts" button with ?bankId= (that bank's accounts only; New then
// creates one for that bank), or on its own for every bank. Double-click / Enter / Open opens the card.
const PAGE_SIZE = 200;
const COLUMNS: ManagedColumn<any>[] = [
  { key: "accountCode", label: "Account Code", width: 110, sortBy: "accountCode", value: (r) => r.accountCode },
  { key: "accountName", label: "Account Name", width: 300, sortBy: "accountName", value: (r) => r.accountName },
  { key: "bankCode", label: "Bank Code", width: 100, sortBy: "bankCode", value: (r) => r.bankCode },
  { key: "bankName", label: "Bank Name", width: 200, defaultHidden: true, value: (r) => r.bankName },
  { key: "forexCode", label: "Forex", width: 70, sortBy: "forexCode", value: (r) => r.forexCode },
  { key: "accountNo", label: "Account No", width: 140, value: (r) => r.accountNo },
  { key: "ibanNo", label: "IBAN", width: 200, defaultHidden: true, value: (r) => r.ibanNo },
  { key: "specialCode", label: "Special Code", width: 100, defaultHidden: true, value: (r) => r.specialCode },
  { key: "accessCode", label: "Access Code", width: 100, defaultHidden: true, value: (r) => r.accessCode },
  { key: "forCreditCard", label: "Credit Card", width: 90, align: "center", defaultHidden: true, value: (r) => (r.forCreditCard ? "Yes" : "No") },
  { key: "inUse", label: "In Use", width: 70, align: "center", value: (r) => (r.inUse ? "Yes" : "No") },
];

export default function BankAccountCardsListPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const bankId = Number(params.get("bankId")) || null;
  const [bank, setBank] = useState<{ bankCode: string; bankName: string } | null>(null);
  useWorkspaceTabTitle(bank ? `Bank Account Cards List - ${bank.bankCode}` : "Bank Account Cards List");
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [sort, setSort] = useState<{ by: string; dir: "asc" | "desc" }>({ by: "accountCode", dir: "asc" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!bankId) return;
    Promise.resolve().then(() => legacyErpApi.bankCards.get(bankId)).then((b: any) => setBank(b)).catch(() => setBank(null));
  }, [bankId]);

  const load = async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r: any = await legacyErpApi.bankAccountCards.list(applied || undefined, bankId, { page: 1, pageSize: PAGE_SIZE, sortBy: sort.by, sortDir: sort.dir });
      if (n === seq.current) setRows(Array.isArray(r?.rows) ? r.rows : []);
    } catch (e: any) {
      if (n === seq.current) setError(e?.message || "Could not load bank accounts");
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [applied, sort, bankId]);
  useEffect(() => { const t = setTimeout(() => setApplied(search.trim()), 300); return () => clearTimeout(t); }, [search]);

  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const open = (r: any) => navigateOrOpenTab(router, `${BANK_ACCOUNT_CARD_PATH}?id=${r.id}`);
  const btn = "h-7 px-2 text-xs";

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-1">
        <CreditCard className="mr-1 h-4 w-4 text-primary" />
        <span className="mr-2 text-sm font-semibold">Bank Account Cards{bank ? ` — ${bank.bankCode} ${bank.bankName}` : ""}</span>
        <Button size="sm" className={btn} disabled={!bankId} title={bankId ? undefined : "Open the list from a Bank Card to add an account to that bank"}
          onClick={() => bankId && navigateOrOpenTab(router, `${BANK_ACCOUNT_CARD_PATH}?mode=create&bankId=${bankId}`)} data-testid="bac-new">
          <FilePlus2 className="mr-1 h-3.5 w-3.5" />New
        </Button>
        <Button variant="outline" size="sm" className={btn} disabled={!selected} onClick={() => selected && open(selected)}><FolderOpen className="mr-1 h-3.5 w-3.5" />Open</Button>
        <Button variant="ghost" size="sm" className={btn} onClick={load} disabled={loading} aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
      </div>
      <div className="relative">
        <Input placeholder="Search Account Code, Name, Account No or IBAN" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 rounded-sm pr-8 text-sm" data-testid="bac-search" />
        <Search className="absolute right-2.5 top-2 h-4 w-4 text-muted-foreground" />
      </div>
      <div className="flex min-h-[320px] flex-1 flex-col rounded-sm border bg-background">
        <ManagedGrid
          storageKey="bankAccountCardsList" columns={COLUMNS} rows={rows} rowKey={(r) => r.id} required="accountCode" loading={loading} testId="bac-list"
          selectedKey={selectedId} onSelect={(r) => setSelectedId(r.id)} onOpen={open}
          sort={{ ...sort, onSort: (by) => setSort((s) => ({ by, dir: s.by === by && s.dir === "asc" ? "desc" : "asc" })) }}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">{error ? <TriangleAlert /> : <CreditCard />}</EmptyMedia>
                <EmptyTitle>{error ? "Could not load bank accounts" : applied ? "No matching bank accounts" : "No bank accounts yet"}</EmptyTitle>
                <EmptyDescription>{error ?? (applied ? "Try a different search." : bankId ? "Add this bank's first account with New." : "Open a Bank Card and use Bank Accounts to add one.")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          }
        />
      </div>
      <div className="text-xs text-muted-foreground">{rows.length} bank account{rows.length === 1 ? "" : "s"}</div>
    </div>
  );
}
