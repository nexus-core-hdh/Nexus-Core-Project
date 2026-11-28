"use client";

import { useEffect, useRef, useState } from "react";
import { BookText, ChevronLeft, ChevronRight, FilePlus2, FolderOpen, MousePointerClick, Play, RefreshCw, Search, TriangleAlert, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab, replaceWorkspaceUrl } from "@/lib/workspace/navigate";
import { resolveTabKey } from "@/lib/workspace/registry";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { useLookupRequestWaiting, useWorkspaceLookupStore } from "@/lib/store/workspace-lookup-store";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { GL_RECEIPT_PATH, GL_RECEIPTS_LIST_PATH, glReceiptStatus, showDate, type GlReceiptRow } from "@/lib/finance-erp/general-ledger/gl-receipt";

// GL Receipts list — the company's GL_Receipt rows (legacyErpApi.glReceipts, server-paged and
// searched by Receipt No / Document / Explanation). Double-click opens the GL Receipt screen.
// Opened with ?mode=lookup (the GL Receipt screen's Receipt No search icon), it hands the chosen
// receipt back instead.
const LIST_PATH = GL_RECEIPTS_LIST_PATH;
const FORM_PATH = GL_RECEIPT_PATH;
const PAGE_SIZE = 50;

export default function GlReceiptsListPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const requestId = params.get("requestId") || undefined;
  // Selection mode only while the GL Receipt that asked is still waiting for the pick. The tab can
  // keep mode=lookup after its requester is gone (restored from the saved workspace after a reload,
  // or the requesting tab was closed); acting as a picker then sent the pick nowhere, closed this
  // list and jumped back to the old receipt — so double-click never opened the clicked receipt.
  const requesterWaiting = useLookupRequestWaiting(requestId);
  const lookupMode = params.get("mode") === "lookup" && requesterWaiting;
  const returnTab = params.get("returnTab") ? decodeURIComponent(params.get("returnTab")!) : undefined;
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const activateTab = useWorkspaceStore((s) => s.activateTab);
  const resolveLookup = useWorkspaceLookupStore((s) => s.resolve);
  useWorkspaceTabTitle(lookupMode ? undefined : "GL Receipts List");

  const { format, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

  const [rows, setRows] = useState<GlReceiptRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const loadSeq = useRef(0);

  const load = async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const r: any = await legacyErpApi.glReceipts.list(applied || undefined, { page, pageSize: PAGE_SIZE });
      if (seq !== loadSeq.current) return;
      setRows(Array.isArray(r?.rows) ? r.rows : []);
      setTotal(Number(r?.total ?? 0));
    } catch (e: any) {
      if (seq === loadSeq.current) setError(e?.message || "Could not load GL receipts");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [applied, page]);

  // Search as you type (debounced), back to page 1.
  useEffect(() => {
    const t = setTimeout(() => { setPage(1); setApplied(search.trim()); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const selected = rows.find((r) => r.id === selectedId) ?? null;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const open = (r: GlReceiptRow) => navigateOrOpenTab(router, `${FORM_PATH}?id=${r.id}&mode=${r.readOnlyReason ? "view" : "edit"}`);
  const create = () => navigateOrOpenTab(router, `${FORM_PATH}?mode=create`);

  const closeSelf = () => {
    closeTab(tabCtx?.tabKey ?? LIST_PATH);
    if (returnTab) {
      const [returnPath] = returnTab.split("?");
      activateTab(resolveTabKey(returnPath, returnTab));
      replaceWorkspaceUrl(router, returnTab);
    } else {
      router.back();
    }
  };
  const choose = (r: GlReceiptRow) => {
    if (!lookupMode || !requestId) return open(r);
    resolveLookup(requestId, { id: r.id, code: r.receiptNo, name: r.receiptNo });
    closeSelf();
  };

  const btn = "h-7 px-2 text-xs";
  const th = "border-b border-r px-2 py-1 font-normal whitespace-nowrap";
  const td = "border-b border-r px-2 py-[3px]";

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-1">
        <BookText className="mr-1 h-4 w-4 text-primary" />
        <span className="mr-2 text-sm font-semibold">GL Receipts</span>
        {lookupMode ? (
          <>
            <Button size="sm" className={btn} disabled={!selected} onClick={() => selected && choose(selected)}><MousePointerClick className="mr-1 h-3.5 w-3.5" />Select</Button>
            <Button variant="outline" size="sm" className={btn} onClick={closeSelf}><XCircle className="mr-1 h-3.5 w-3.5" />Close</Button>
          </>
        ) : (
          <>
            <Button size="sm" className={btn} onClick={create}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
            <Button variant="outline" size="sm" className={btn} disabled={!selected} onClick={() => selected && open(selected)}><FolderOpen className="mr-1 h-3.5 w-3.5" />Open</Button>
          </>
        )}
        <Button variant="ghost" size="sm" className={btn} onClick={load} disabled={loading} title="Refresh"><RefreshCw className="h-3.5 w-3.5" /></Button>
        {lookupMode && <span className="ml-2 text-xs text-muted-foreground">Double-click a GL receipt, or press Select, to choose it</span>}
      </div>

      <div className="relative">
        <Input placeholder="Search Receipt No, Document or Explanation" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 rounded-sm pr-8 text-sm" />
        <Search className="absolute right-2.5 top-2 h-4 w-4 text-muted-foreground" />
      </div>

      <div className="min-h-[320px] flex-1 overflow-auto rounded-sm border bg-background">
        <table className="w-full min-w-[900px] border-collapse text-[13px]">
          <thead className="sticky top-0 z-10 bg-muted">
            <tr className="text-left">
              <th className="w-5 border-b border-r" />
              <th className={cn(th, "w-[110px]")}>Receipt No</th>
              <th className={cn(th, "w-[100px]")}>Receipt Date</th>
              <th className={cn(th, "w-[180px]")}>Receipt Type</th>
              <th className={cn(th, "w-[130px]")}>Document</th>
              <th className={th}>Explanation</th>
              <th className={cn(th, "w-[130px] text-right")}>Debit</th>
              <th className={cn(th, "w-[130px] text-right")}>Credit</th>
              <th className="w-[90px] border-b px-2 py-1 font-normal">Status</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 8 }).map((_, i) => <tr key={i}><td colSpan={9} className="border-b px-2 py-1"><Skeleton className="h-4 w-full" /></td></tr>)
            ) : error ? (
              <tr><td colSpan={9}>
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><TriangleAlert /></EmptyMedia>
                    <EmptyTitle>Could not load GL receipts</EmptyTitle>
                    <EmptyDescription>{error}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent><Button size="sm" variant="outline" onClick={load}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Retry</Button></EmptyContent>
                </Empty>
              </td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={9}>
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon"><BookText /></EmptyMedia>
                    <EmptyTitle>{applied ? "No matching GL receipts" : "No GL receipts yet"}</EmptyTitle>
                    <EmptyDescription>{applied ? "Try a different search." : "Create the first GL receipt with New."}</EmptyDescription>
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
                    onClick={() => setSelectedId(r.id)}
                    onDoubleClick={() => choose(r)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); choose(r); } }}
                    className={cn("cursor-pointer outline-none hover:bg-muted/50", isSel && "bg-selected hover:bg-selected-hover dark:bg-selected")}
                  >
                    <td className="border-b border-r text-center text-primary">{isSel && <Play className="mx-auto h-2.5 w-2.5 fill-current" />}</td>
                    <td className={cn(td, "font-mono text-[12px]")}>{r.receiptNo}</td>
                    <td className={td}>{showDate(r.receiptDate)}</td>
                    <td className={cn(td, "truncate")}>{r.receiptType}-{r.receiptTypeLabel}</td>
                    <td className={cn(td, "truncate")}>{r.documentNo}</td>
                    <td className={cn(td, "max-w-0 truncate")} title={r.explanation ?? undefined}>{r.explanation}</td>
                    <td className={cn(td, "text-right tabular-nums")}>{format(r.debit, "amount")}</td>
                    <td className={cn(td, "text-right tabular-nums")}>{format(r.credit, "amount")}</td>
                    <td className="border-b px-2 py-[3px]">{glReceiptStatus(r)}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{total} GL receipt{total === 1 ? "" : "s"}</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 px-1.5" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
          <span>Page {page} of {pageCount}</span>
          <Button variant="ghost" size="sm" className="h-6 px-1.5" disabled={page >= pageCount || loading} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></Button>
        </div>
      </div>
    </div>
  );
}
