"use client";

import { useEffect, useRef, useState } from "react";
import { Building2, FilePlus2, FolderOpen, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { ManagedGrid, type ManagedColumn } from "@/components/finance-erp/managed-grid";
import { BANK_CARD_PATH, codeName } from "@/lib/finance-erp/general-ledger/bank-card";

// Bank Cards list — the company's FI_Bank rows (legacyErpApi.bankCards, server-paged, sorted and searched
// by code / name / branch). Double-click / Enter / Open opens the Bank Card; New opens a blank one.
const PAGE_SIZE = 100;
const COLUMNS: ManagedColumn<any>[] = [
  { key: "bankCode", label: "Code", width: 100, sortBy: "bankCode", value: (r) => r.bankCode },
  { key: "bankName", label: "Name", width: 240, sortBy: "bankName", value: (r) => r.bankName },
  { key: "branchCode", label: "Branch Code", width: 100, value: (r) => r.branchCode },
  { key: "branchName", label: "Branch Name", width: 180, sortBy: "branchName", value: (r) => r.branchName },
  { key: "swiftCode", label: "SWIFT Code", width: 110, sortBy: "swiftCode", value: (r) => r.swiftCode },
  { key: "metaBank", label: "Main Bank", width: 160, defaultHidden: true, value: (r) => codeName(r.metaBankCode, r.metaBankName) },
  { key: "specialCode", label: "Special Code", width: 100, defaultHidden: true, value: (r) => r.specialCode },
  { key: "accessCode", label: "Access Code", width: 100, defaultHidden: true, value: (r) => r.accessCode },
  { key: "contactPerson", label: "Contact Person", width: 150, defaultHidden: true, value: (r) => r.contactPerson },
  { key: "accountCount", label: "Bank Accounts", width: 100, align: "right", value: (r) => r.accountCount },
  { key: "inUse", label: "In Use", width: 70, align: "center", value: (r) => (r.inUse ? "Yes" : "No") },
];

export default function BankCardsListPage() {
  const router = useRouter();
  useWorkspaceTabTitle("Bank Cards List");
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [sort, setSort] = useState<{ by: string; dir: "asc" | "desc" }>({ by: "bankCode", dir: "asc" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const seq = useRef(0);

  const load = async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const r: any = await legacyErpApi.bankCards.list(applied || undefined, { page: 1, pageSize: PAGE_SIZE, sortBy: sort.by, sortDir: sort.dir });
      if (n === seq.current) setRows(Array.isArray(r?.rows) ? r.rows : []);
    } catch (e: any) {
      if (n === seq.current) setError(e?.message || "Could not load bank cards");
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [applied, sort]);
  useEffect(() => { const t = setTimeout(() => setApplied(search.trim()), 300); return () => clearTimeout(t); }, [search]);

  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const open = (r: any) => navigateOrOpenTab(router, `${BANK_CARD_PATH}?id=${r.id}`);
  const btn = "h-7 px-2 text-xs";

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-1">
        <Building2 className="mr-1 h-4 w-4 text-primary" />
        <span className="mr-2 text-sm font-semibold">Bank Cards</span>
        <Button size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${BANK_CARD_PATH}?mode=create`)} data-testid="bc-new"><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
        <Button variant="outline" size="sm" className={btn} disabled={!selected} onClick={() => selected && open(selected)}><FolderOpen className="mr-1 h-3.5 w-3.5" />Open</Button>
        <Button variant="ghost" size="sm" className={btn} onClick={load} disabled={loading} aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
      </div>
      <div className="relative">
        <Input placeholder="Search Code, Name or Branch" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 rounded-sm pr-8 text-sm" data-testid="bc-search" />
        <Search className="absolute right-2.5 top-2 h-4 w-4 text-muted-foreground" />
      </div>
      <div className="flex min-h-[320px] flex-1 flex-col rounded-sm border bg-background">
        <ManagedGrid
          storageKey="bankCardsList" columns={COLUMNS} rows={rows} rowKey={(r) => r.id} required="bankCode" loading={loading} testId="bc-list"
          selectedKey={selectedId} onSelect={(r) => setSelectedId(r.id)} onOpen={open}
          sort={{ ...sort, onSort: (by) => setSort((s) => ({ by, dir: s.by === by && s.dir === "asc" ? "desc" : "asc" })) }}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">{error ? <TriangleAlert /> : <Building2 />}</EmptyMedia>
                <EmptyTitle>{error ? "Could not load bank cards" : applied ? "No matching bank cards" : "No bank cards yet"}</EmptyTitle>
                <EmptyDescription>{error ?? (applied ? "Try a different search." : "Create the first bank card with New.")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          }
        />
      </div>
      <div className="text-xs text-muted-foreground">{rows.length} bank card{rows.length === 1 ? "" : "s"}</div>
    </div>
  );
}
