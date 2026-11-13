"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, FilePlus2, Filter, FolderOpen, Wallet, Play, RefreshCw, Search, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { useWorklist } from "@/hooks/legacy-erp/use-worklist";
import { WorklistBar } from "@/components/legacy-erp/worklist-bar";
import { WorklistDesignModal } from "@/components/legacy-erp/worklist-design-modal";
import { worklistListColumns, type ReceiptListColumn } from "@/lib/finance-erp/general-ledger/receipt-worklist";
import { CA_RECEIPT_PATH, showDate, typeLabel, type CaReceiptRow, type CaReceiptType } from "@/lib/finance-erp/general-ledger/current-account-receipt";

// Current Account Receipts list — the company's FI_Receipt rows of every configured type
// (legacyErpApi.currentAccountReceipts, server-paged, sorted and searched by Receipt No / Document /
// Explanation / Cash Code). The Filter panel narrows by receipt type and date range. Double-click /
// Enter / Open opens a receipt; New opens a blank receipt of the type chosen below the grid.
const PAGE_SIZE = 50;
// Customize Worklist: the server sort keys of this list (worklist columns outside them aren't sortable).
const SORTABLE = ["receiptType", "receiptNo", "receiptDate", "documentNo", "cashCode"];
const COLUMNS: ReceiptListColumn[] = [
  // The legacy list columns (screenshot): Receipt Type, Receipt No, Receipt Date, Document No, Cash Code.
  { key: "receiptType", label: "Receipt Type", sortBy: "receiptType", className: "w-[170px]", value: (r) => typeLabel(r) },
  { key: "receiptNo", label: "Receipt No", sortBy: "receiptNo", className: "w-[120px]", cellClass: "font-mono text-[12px]", value: (r) => r.receiptNo ?? "" },
  { key: "receiptDate", label: "Receipt Date", sortBy: "receiptDate", className: "w-[120px]", value: (r) => showDate(r.receiptDate) },
  { key: "documentNo", label: "Document No", sortBy: "documentNo", className: "w-[120px]", value: (r) => r.documentNo ?? "" },
  { key: "cashCode", label: "Cash Code", sortBy: "cashCode", className: "w-[120px]", value: (r) => r.cashCode ?? "" },
];

export default function CurrentAccountReceiptsListPage() {
  const router = useRouter();
  useWorkspaceTabTitle("Current Account Receipts List");

  const [types, setTypes] = useState<CaReceiptType[]>([]);
  const [newType, setNewType] = useState<number | null>(null);
  const [rows, setRows] = useState<CaReceiptRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ by: string; dir: "asc" | "desc" }>({ by: "receiptDate", dir: "desc" });
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [draft, setDraft] = useState({ receiptType: "", dateFrom: "", dateTo: "" });
  const [filters, setFilters] = useState(draft);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const loadSeq = useRef(0);
  // Customize Worklist — named column sets saved per user (UserSettings.tablePreferences).
  const wl = useWorklist({ storageKey: "currentAccountReceiptsListWorklists" });
  const listColumns: ReceiptListColumn[] = wl.activeWorklist ? worklistListColumns(wl.columnsFor([]), (k) => wl.columnLabel(k), SORTABLE) : COLUMNS;

  useEffect(() => {
    legacyErpApi.currentAccountReceipts.types()
      .then((t: any) => { const list = Array.isArray(t) ? t : []; setTypes(list); setNewType((p) => p ?? list[0]?.receiptType ?? null); })
      .catch(() => setTypes([]));
  }, []);

  const load = async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const r: any = await legacyErpApi.currentAccountReceipts.list(
        applied || undefined,
        { receiptType: filters.receiptType ? Number(filters.receiptType) : null, dateFrom: filters.dateFrom || undefined, dateTo: filters.dateTo || undefined },
        { page, pageSize: PAGE_SIZE, sortBy: sort.by, sortDir: sort.dir },
      );
      if (seq !== loadSeq.current) return;
      setRows(Array.isArray(r?.rows) ? r.rows : []);
      setTotal(Number(r?.total ?? 0));
    } catch (e: any) {
      if (seq === loadSeq.current) setError(e?.message || "Could not load current account receipts");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [applied, page, sort, filters]);

  // Search as you type (debounced), back to page 1.
  useEffect(() => {
    const t = setTimeout(() => { setPage(1); setApplied(search.trim()); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const toggleSort = (by: string) => { setPage(1); setSort((s) => ({ by, dir: s.by === by && s.dir === "asc" ? "desc" : "asc" })); };
  const applyFilters = () => { setPage(1); setFilters(draft); };
  const clearFilters = () => { const empty = { receiptType: "", dateFrom: "", dateTo: "" }; setDraft(empty); setPage(1); setFilters(empty); };
  const activeFilters = [filters.receiptType, filters.dateFrom, filters.dateTo].filter(Boolean).length;

  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const open = (r: CaReceiptRow) => navigateOrOpenTab(router, `${CA_RECEIPT_PATH}?id=${r.id}&mode=${r.readOnlyReason ? "view" : "edit"}`);
  const create = () => newType && navigateOrOpenTab(router, `${CA_RECEIPT_PATH}?mode=create&receiptType=${newType}`);

  const btn = "h-7 px-2 text-xs";
  const th = "border-b border-r px-2 py-1 font-normal whitespace-nowrap";
  const td = "border-b border-r px-2 py-[3px]";
  const field = "h-7 w-full rounded-sm border border-input bg-background px-1.5 text-[12px] outline-none focus:border-primary";

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-1">
        <Wallet className="mr-1 h-4 w-4 text-primary" />
        <span className="mr-2 text-sm font-semibold">Current Account Receipts</span>
        <Button size="sm" className={btn} onClick={create} disabled={!newType} data-testid="car-new"><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
        <Button variant="outline" size="sm" className={btn} disabled={!selected} onClick={() => selected && open(selected)}><FolderOpen className="mr-1 h-3.5 w-3.5" />Open</Button>
        <Button variant="ghost" size="sm" className={btn} onClick={load} disabled={loading} title="Refresh" aria-label="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
      </div>

      <div className="relative">
        <Input placeholder="Search Receipt No, Document, Explanation or Cash Code" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 rounded-sm pr-8 text-sm" data-testid="car-search" />
        <Search className="absolute right-2.5 top-2 h-4 w-4 text-muted-foreground" />
      </div>

      <div className="flex min-h-[320px] flex-1 gap-2">
        {/* Filter panel: a vertical tab on the left (legacy layout) that opens the filters. */}
        <div className={cn("flex shrink-0 rounded-sm border bg-background", filterOpen ? "w-[220px]" : "w-7")}>
          <button type="button" onClick={() => setFilterOpen((o) => !o)} aria-expanded={filterOpen} aria-controls="car-filter-panel" data-testid="car-filter-toggle"
            className="flex w-7 shrink-0 flex-col items-center gap-1 py-2 text-[11px] tracking-[0.2em] text-primary hover:bg-muted/60">
            <Filter className="h-3 w-3" />
            <span style={{ writingMode: "vertical-rl" }}>Filter{activeFilters ? ` (${activeFilters})` : ""}</span>
          </button>
          {filterOpen && (
            <div id="car-filter-panel" className="flex min-w-0 flex-1 flex-col gap-2 border-l p-2 text-[12px]">
              <label className="grid gap-1">
                <span>Receipt Type</span>
                <select aria-label="Filter by receipt type" className={field} value={draft.receiptType} onChange={(e) => setDraft((d) => ({ ...d, receiptType: e.target.value }))}>
                  <option value="">All types</option>
                  {types.map((t) => <option key={t.receiptType} value={t.receiptType}>{typeLabel(t)}</option>)}
                </select>
              </label>
              <label className="grid gap-1">
                <span>Receipt Date from</span>
                <input type="date" aria-label="Receipt date from" className={field} value={draft.dateFrom} onChange={(e) => setDraft((d) => ({ ...d, dateFrom: e.target.value }))} />
              </label>
              <label className="grid gap-1">
                <span>Receipt Date to</span>
                <input type="date" aria-label="Receipt date to" className={field} value={draft.dateTo} onChange={(e) => setDraft((d) => ({ ...d, dateTo: e.target.value }))} />
              </label>
              <div className="flex gap-1">
                <Button size="sm" className={btn} onClick={applyFilters} data-testid="car-filter-apply">Apply</Button>
                <Button variant="ghost" size="sm" className={btn} onClick={clearFilters} disabled={!activeFilters && !draft.receiptType && !draft.dateFrom && !draft.dateTo}><X className="mr-1 h-3.5 w-3.5" />Clear</Button>
              </div>
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1 overflow-auto rounded-sm border bg-background" onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
          <table className="w-full min-w-[640px] table-fixed border-collapse text-[13px]" data-testid="car-list">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr className="text-left">
                <th className="w-5 border-b border-r" />
                {listColumns.map((c) => (
                  <th key={c.key} data-col={c.key} className={cn(th, c.className)} aria-sort={c.sortBy && sort.by === c.sortBy ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                    {c.sortBy ? (
                      <button type="button" onClick={() => toggleSort(c.sortBy!)} className="inline-flex items-center gap-1 hover:text-primary">
                        {c.label}
                        {sort.by === c.sortBy && (sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                      </button>
                    ) : c.label}
                  </th>
                ))}
                <th className="border-b" />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => <tr key={i}><td colSpan={listColumns.length + 2} className="border-b px-2 py-1"><Skeleton className="h-4 w-full" /></td></tr>)
              ) : error ? (
                <tr><td colSpan={listColumns.length + 2}>
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><TriangleAlert /></EmptyMedia>
                      <EmptyTitle>Could not load current account receipts</EmptyTitle>
                      <EmptyDescription>{error}</EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent><Button size="sm" variant="outline" onClick={load}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Retry</Button></EmptyContent>
                  </Empty>
                </td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={listColumns.length + 2}>
                  <Empty>
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><Wallet /></EmptyMedia>
                      <EmptyTitle>{applied || activeFilters ? "No matching receipts" : "No current account receipts yet"}</EmptyTitle>
                      <EmptyDescription>{applied || activeFilters ? "Try a different search or filter." : "Pick a receipt type below and press New."}</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </td></tr>
              ) : (
                rows.map((r) => {
                  const isSel = r.id === selectedId;
                  return (
                    <tr
                      key={r.id}
                      tabIndex={0}
                      aria-selected={isSel}
                      data-id={r.id}
                      onClick={() => setSelectedId(r.id)}
                      onDoubleClick={() => open(r)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); open(r); } }}
                      className={cn("cursor-pointer outline-none hover:bg-muted/50", isSel && "bg-selected hover:bg-selected-hover dark:bg-selected")}
                    >
                      <td className="border-b border-r text-center text-primary">{isSel && <Play className="mx-auto h-2.5 w-2.5 fill-current" />}</td>
                      {listColumns.map((c) => { const v = c.value(r); return <td key={c.key} className={cn(td, "max-w-0 truncate", c.cellClass)} title={v || undefined}>{v}</td>; })}
                      <td className="border-b" />
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2" data-testid="car-worklist">
        <div className="[&>div]:border-t-0 [&>div]:pt-0">
          <WorklistBar worklists={wl.worklists} activeWorklistId={wl.activeWorklistId} onActiveWorklistChange={wl.setActiveWorklistId} onDesignOpen={() => wl.setDesignOpen(true)} />
        </div>
        <label className="flex items-center gap-2">
          <span>Receipt type for New</span>
          <select aria-label="Receipt type for New" data-testid="car-new-type" className="h-7 w-[220px] rounded-sm border border-input bg-background px-1.5 text-[12px] text-foreground"
            value={newType ?? ""} onChange={(e) => setNewType(e.target.value ? Number(e.target.value) : null)}>
            {types.map((t) => <option key={t.receiptType} value={t.receiptType}>{typeLabel(t)}</option>)}
          </select>
        </label>
        </div>
        <div className="flex items-center gap-3">
          <span>{total} receipt{total === 1 ? "" : "s"}</span>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-6 px-1.5" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
            <span>Page {page} of {pageCount}</span>
            <Button variant="ghost" size="sm" className="h-6 px-1.5" disabled={page >= pageCount || loading} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></Button>
          </div>
        </div>
      </div>

      <WorklistDesignModal
        open={wl.designOpen}
        onOpenChange={wl.setDesignOpen}
        worklists={wl.worklists}
        activeWorklistId={wl.activeWorklistId}
        activeTableSource="current-account-receipt"
        primaryScope="current-account-receipt-list"
        gridLabel="the Current Account Receipts grid"
        onSave={async (next) => { await wl.saveWorklists(next); }}
      />
    </div>
  );
}
