"use client";

// Production Tracking → Multi-Order Progress. Every matching Work Order on one screen with each
// stage's completed / planned (own unit), % and bar; server-side paging and sorting, column
// visibility (kept in this browser), sticky header and identification columns, and View Details
// expanding the order's full lifecycle right under its row.
import { Fragment, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty, type OrderSnapshot, type StageColumn } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, StageCell, StatusBadge, usePrint, useReport, useTrackingFilters } from "./shared";
import { OrderLifecycle } from "./order-lifecycle";
import { OrderLinesCell, useOrderLines } from "./line-tna/order-lines";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronUp, Columns3, ListChecks, Loader2 } from "lucide-react";

type Sort = "orderNo" | "orderDate" | "deliveryDate" | "customer" | "quantity" | "completion" | "status";
interface ListResult { today: string; truncated: boolean; total: number; page: number; pageSize: number; pages: number; columns: StageColumn[]; rows: OrderSnapshot[] }

const HIDDEN_KEY = "pt-multi-order-hidden-columns";

export function MultiOrderReport() {
  const filters = useTrackingFilters("orders");
  const { ref, print } = usePrint();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<{ key: Sort; dir: "asc" | "desc" }>({ key: "orderDate", dir: "desc" });
  const [expanded, setExpanded] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]")); } catch { return new Set(); }
  });
  useEffect(() => { try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden])); } catch { /* storage unavailable */ } }, [hidden]);
  useEffect(() => { setPage(1); }, [filters.params]);

  const { data, loading, error, reload } = useReport<ListResult>(
    () => productionTrackingApi.orders({ ...filters.params, page, pageSize, sort: sort.key, dir: sort.dir }) as Promise<ListResult>,
    [filters.params, page, pageSize, sort.key, sort.dir],
  );
  const columns = useMemo(() => (data?.columns ?? []).filter((c) => !hidden.has(c.key)), [data?.columns, hidden]);
  // Line-wise TNA figures of the page's orders (shown only to users who may read Line-wise TNA).
  const lineFigures = useOrderLines(useMemo(() => (data?.rows ?? []).map((r) => r.id), [data?.rows]));
  const toggleSort = (key: Sort) => setSort((s) => ({ key, dir: s.key === key && s.dir === "desc" ? "asc" : "desc" }));
  const SortIcon = ({ k }: { k: Sort }) => (sort.key !== k ? <ArrowUpDown className="h-3 w-3 opacity-40" /> : sort.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />);
  const th = "sticky top-0 z-20 border-b border-white/10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const sortTh = (k: Sort, label: string, extra = "") => (
    <th className={cn(th, extra)} aria-sort={sort.key === k ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleSort(k)} data-sort={k}>{label}<SortIcon k={k} /></button>
    </th>
  );

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-y-auto p-4 lg:p-6" data-pt-page="orders">
      <PageHeader icon={ListChecks} title="Multi-Order Progress" subtitle="Every order's production by stage — completed / planned in each stage's own unit, from the ERP's transactions." />
      <FilterBar filters={filters} stageOptions={data?.columns ?? []} onPrint={print} loading={loading} onRefresh={reload} />
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="note">More than 2,000 orders match — only the newest 2,000 are included. Narrow the filters.</div>}

      <div className="flex h-full min-h-[320px] shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm" data-pt-grid>
        <div className="pt-no-print flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <span className="text-sm font-semibold">Orders Details — Production Breakdown</span>
          {data && <span className="text-xs text-muted-foreground" data-pt-count>{data.total} order{data.total === 1 ? "" : "s"}</span>}
          {loading && data && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" variant="outline" className="ml-auto h-7 text-xs" data-pt-columns><Columns3 className="mr-1 h-3.5 w-3.5" />Columns</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 overflow-auto">
              <DropdownMenuLabel className="text-xs">Stage columns</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {(data?.columns ?? []).map((c) => (
                <DropdownMenuCheckboxItem key={c.key} checked={!hidden.has(c.key)} onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(v) => setHidden((h) => { const n = new Set(h); if (v) n.delete(c.key); else n.add(c.key); return n; })} className="text-xs">
                  {c.name}{c.unit && !c.name.includes(c.unit) ? ` (${c.unit})` : ""}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {!data && loading ? (
          <div className="space-y-2 p-3" aria-busy="true">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : !data ? (
          <div className="p-3"><ErrorState error={error} onRetry={reload} /></div>
        ) : data.rows.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 p-10 text-center" data-pt-empty>
            <p className="text-sm font-medium">No orders match these filters</p>
            <p className="text-xs text-muted-foreground">Change or reset the filters. Orders are the Work Orders of your company.</p>
          </div>
        ) : (
          <div className="pt-scroll min-h-0 flex-1 overflow-auto" data-pt-table-scroll>
            <table className="w-full border-separate border-spacing-0 text-xs" data-pt-orders-table>
              <thead>
                <tr>
                  <th className={cn(th, "sticky left-0 z-30 w-10 min-w-10 max-w-10")}>#</th>
                  {sortTh("orderNo", "Order No", "sticky left-10 z-30 min-w-[120px]")}
                  {sortTh("customer", "Customer", "min-w-[140px]")}
                  <th className={cn(th, "min-w-[110px]")}>Style</th>
                  {sortTh("orderDate", "Order Date")}
                  {sortTh("quantity", "Order Qty", "text-right")}
                  {columns.map((c) => <th key={c.key} className={cn(th, "min-w-[112px] text-center")} title={c.unit && !c.name.includes(c.unit) ? `${c.name} (${c.unit})` : c.name} data-col={c.key}>{c.name}</th>)}
                  {sortTh("deliveryDate", "Dispatch Date")}
                  {sortTh("completion", "Completion")}
                  {sortTh("status", "Status")}
                  {lineFigures && <th className={th} data-col="lines">Production Lines</th>}
                  <th className={cn(th, "pt-no-print text-center")}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, i) => {
                  const open = expanded === r.id;
                  const td = "border-b px-2 py-2 align-middle";
                  return (
                    <Fragment key={r.id}>
                      <tr className={cn("group bg-card hover:bg-muted/40", open && "bg-blue-50 dark:bg-slate-900")} data-order-row={r.id}>
                        <td className={cn(td, "sticky left-0 z-10 w-10 min-w-10 max-w-10 text-muted-foreground", open ? "bg-blue-50 dark:bg-slate-900" : "bg-card group-hover:bg-muted")}>{(data.page - 1) * data.pageSize + i + 1}</td>
                        <td className={cn(td, "sticky left-10 z-10 font-semibold", open ? "bg-blue-50 dark:bg-slate-900" : "bg-card group-hover:bg-muted")}>
                          <button type="button" className="inline-flex items-center gap-1" onClick={() => setExpanded(open ? null : r.id)}>
                            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{r.workOrderNo ?? `#${r.id}`}
                          </button>
                        </td>
                        <td className={cn(td, "max-w-[180px] truncate")} title={r.customer.name ?? undefined}>{r.customer.name ?? "—"}</td>
                        <td className={cn(td, "max-w-[150px] truncate")} title={[r.style.code, r.style.name].filter(Boolean).join(" — ") || undefined}>{r.style.code ?? r.style.name ?? "—"}</td>
                        <td className={cn(td, "whitespace-nowrap")}>{fmtDate(r.orderDate)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(r.orderQty)}</td>
                        {columns.map((c) => <td key={c.key} className={cn(td, "px-1.5")}><StageCell stage={r.stages.find((s) => s.key === c.key)} /></td>)}
                        <td className={cn(td, "whitespace-nowrap")}>{fmtDate(r.deliveryDate)}</td>
                        <td className={cn(td, "tabular-nums")}>{r.completion != null ? `${r.completion}%` : "—"}</td>
                        <td className={td}><StatusBadge status={r.status} /></td>
                        {lineFigures && <td className={td}><OrderLinesCell v={lineFigures[r.id]} delivery={r.deliveryDate} /></td>}
                        <td className={cn(td, "pt-no-print text-center")}>
                          <Button size="sm" variant="outline" className="h-7 border-blue-600/30 text-xs text-blue-700 dark:text-blue-300" onClick={() => setExpanded(open ? null : r.id)} aria-expanded={open} data-view-details={r.id}>
                            View Details{open ? <ChevronUp className="ml-1 h-3.5 w-3.5" /> : <ChevronDown className="ml-1 h-3.5 w-3.5" />}
                          </Button>
                        </td>
                      </tr>
                      {open && (
                        <tr data-order-detail={r.id}>
                          <td colSpan={columns.length + 10 + (lineFigures ? 1 : 0)} className="border-b bg-blue-50/30 p-3 dark:bg-blue-950/10">
                            <div className="sticky left-3 max-w-[calc(100vw-120px)]"><OrderLifecycle orderId={r.id} initial={r} /></div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > 0 && (
          <div className="pt-no-print flex flex-wrap items-center gap-2 border-t px-3 py-2 text-xs" data-pt-pager>
            <span className="text-muted-foreground">Page {data.page} of {data.pages}</span>
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={data.page <= 1 || loading} onClick={() => setPage(data.page - 1)}>Previous</Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={data.page >= data.pages || loading} onClick={() => setPage(data.page + 1)} data-pt-next>Next</Button>
            <span className="ml-auto text-muted-foreground">Rows per page</span>
            <Select value={String(pageSize)} onValueChange={(v) => { setPageSize(Number(v)); setPage(1); }}>
              <SelectTrigger className="h-7 w-20 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>{[10, 25, 50, 100].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
      </div>
    </div>
  );
}
