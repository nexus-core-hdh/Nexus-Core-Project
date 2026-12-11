"use client";

// Production Tracking — the pieces every page shares: page header, status badge, compact progress
// bar / stage cell, the filter bar (Generate Report / Reset / Export Excel / Export PDF / Print) with
// its session-persisted state, the print helper and the no-access / error states.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CustomerAccountField } from "@/components/plm/customer-account-field";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import {
  ORDER_STATUSES, STATUS_LABEL, STATUS_TONE, filterParams, fmtQty,
  type Stage, type StageColumn, type StageStatus, type TrackingFilters,
} from "@/lib/production-tracking/types";
import { FileSpreadsheet, FileText, Loader2, Lock, Printer, RefreshCw, RotateCcw, Search, AlertTriangle, Play } from "lucide-react";

export function PageHeader({ icon: Icon, title, subtitle, children }: { icon: typeof Play; title: string; subtitle: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600/15 to-blue-600/5 ring-1 ring-blue-600/15">
          <Icon className="h-5 w-5 text-blue-700 dark:text-blue-300" />
        </div>
        <div>
          <h1 className="text-lg font-semibold leading-tight">{title}</h1>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

export function StatusBadge({ status, className }: { status: StageStatus; className?: string }) {
  const t = STATUS_TONE[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", t.soft, t.text, t.ring, className)} data-status={status}>
      <span className={cn("h-1.5 w-1.5 rounded-full", t.dot)} />{STATUS_LABEL[status]}
    </span>
  );
}

export function ProgressBar({ percent, status, className }: { percent: number | null; status: StageStatus; className?: string }) {
  const w = percent == null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-valuenow={percent ?? undefined} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full transition-[width]", STATUS_TONE[status].bar)} style={{ width: `${w}%` }} />
    </div>
  );
}

/** Compact stage cell of the multi-order table: %, completed / planned unit, bar. */
export function StageCell({ stage }: { stage: Stage | undefined }) {
  if (!stage || stage.status === "no-data") return <span className="text-xs text-muted-foreground" data-stage-empty>—</span>;
  const t = STATUS_TONE[stage.status];
  const title = [
    `${stage.name}: ${fmtQty(stage.completed)} / ${fmtQty(stage.planned)}${stage.unit ? ` ${stage.unit}` : ""}`,
    `Remaining ${fmtQty(stage.remaining)} · ${STATUS_LABEL[stage.status]}${stage.delayDays ? ` · ${stage.delayDays} d late` : ""}`,
  ].join("\n");
  return (
    <div className="min-w-0 space-y-0.5" title={title} data-stage={stage.key} data-status={stage.status}>
      <div className={cn("text-center text-[11px] font-semibold leading-none", t.text)}>{stage.percent != null ? `${Math.round(stage.percent)}%` : "—"}</div>
      <div className="truncate text-center text-[10.5px] leading-tight text-muted-foreground">
        {fmtQty(stage.completed)} / {fmtQty(stage.planned)}{stage.unit ? ` ${stage.unit}` : ""}
      </div>
      <ProgressBar percent={stage.percent} status={stage.status} />
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: { message?: string; status?: number } | null; onRetry?: () => void }) {
  if (error?.status === 403) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border bg-card p-10 text-center" role="alert" data-pt-no-access>
        <Lock className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium">You don&apos;t have access to Production Tracking</p>
        <p className="max-w-md text-xs text-muted-foreground">Ask an administrator to grant the “production-tracking: read” permission to your role.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center" role="alert">
      <AlertTriangle className="h-6 w-6 text-destructive" />
      <p className="text-sm font-medium">Couldn&apos;t load the report</p>
      <p className="max-w-md text-xs text-muted-foreground">{error?.message}</p>
      {onRetry && <Button size="sm" variant="outline" onClick={onRetry}><RefreshCw className="mr-1 h-3.5 w-3.5" />Retry</Button>}
    </div>
  );
}

/** Prints only `root` (see the Production Tracking print styles in globals.css). */
export function usePrint() {
  const ref = useRef<HTMLDivElement>(null);
  const print = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.dataset.ptPrintRoot = "1";
    document.body.classList.add("pt-printing");
    const done = () => { document.body.classList.remove("pt-printing"); delete el.dataset.ptPrintRoot; window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 1000);
  }, []);
  return { ref, print };
}

/** Applied filters (session-persisted per page) and the draft being edited; the search applies itself (debounced). */
export function useTrackingFilters(storageKey: string) {
  const key = `pt-filters:${storageKey}`;
  const read = (): TrackingFilters => {
    if (typeof window === "undefined") return {};
    try { return JSON.parse(sessionStorage.getItem(key) || "{}"); } catch { return {}; }
  };
  const [applied, setApplied] = useState<TrackingFilters>(read);
  const [draft, setDraft] = useState<TrackingFilters>(applied);
  useEffect(() => { try { sessionStorage.setItem(key, JSON.stringify(applied)); } catch { /* storage unavailable */ } }, [key, applied]);
  // Debounced search: typing applies after a pause, without pressing Generate Report.
  useEffect(() => {
    if ((draft.search ?? "") === (applied.search ?? "")) return;
    const t = setTimeout(() => setApplied((a) => ({ ...a, search: draft.search })), 350);
    return () => clearTimeout(t);
  }, [draft.search, applied.search]);
  const apply = useCallback(() => setApplied({ ...draft }), [draft]);
  const reset = useCallback(() => { setDraft({}); setApplied({}); }, []);
  const set = useCallback(<K extends keyof TrackingFilters>(k: K, v: TrackingFilters[K]) => setDraft((d) => ({ ...d, [k]: v })), []);
  return { applied, draft, set, apply, reset, params: useMemo(() => filterParams(applied), [applied]) };
}

export function FilterBar({ filters, stageOptions, showStatus = true, onPrint, exportable = true, loading, onRefresh, exportExtra }: {
  filters: ReturnType<typeof useTrackingFilters>;
  stageOptions: StageColumn[];
  showStatus?: boolean;
  onPrint: () => void;
  exportable?: boolean;
  loading?: boolean;
  onRefresh?: () => void;
  /** Sent along with the filters to the export (e.g. report: "daily", from, to). */
  exportExtra?: Record<string, string | number | undefined>;
}) {
  const { draft, set, apply, reset, params } = filters;
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null);
  const doExport = async (format: "xlsx" | "pdf") => {
    setExporting(format);
    try { await productionTrackingApi.exportFile({ ...params, ...exportExtra }, format); toast.success(`${format === "xlsx" ? "Excel" : "PDF"} downloaded`); }
    catch (e: any) { toast.error(e?.message || "Export failed"); }
    finally { setExporting(null); }
  };
  const field = "h-8 text-xs";
  const label = "mb-1 block text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground";
  const dates: [keyof TrackingFilters, string][] = [["orderDateFrom", "From Order Date"], ["orderDateTo", "To Order Date"], ["deliveryDateFrom", "From Dispatch Date"], ["deliveryDateTo", "To Dispatch Date"]];
  return (
    <div className="pt-no-print space-y-3 rounded-xl border bg-card p-3 shadow-sm" data-pt-filters>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        {dates.map(([k, l]) => (
          <label key={k}><span className={label}>{l}</span>
            <Input type="date" className={field} value={(draft[k] as string) ?? ""} onChange={(e) => set(k, e.target.value || undefined)} data-filter={k} />
          </label>
        ))}
        <label><span className={label}>Order No</span><Input className={field} value={draft.orderNo ?? ""} onChange={(e) => set("orderNo", e.target.value)} placeholder="e.g. W/O-0012" data-filter="orderNo" /></label>
        <label><span className={label}>Style</span><Input className={field} value={draft.style ?? ""} onChange={(e) => set("style", e.target.value)} placeholder="Code or name" data-filter="style" /></label>
        <div><span className={label}>Department</span>
          <Select value={draft.stage || "all"} onValueChange={(v) => set("stage", v === "all" ? undefined : v)}>
            <SelectTrigger className={field} data-filter="stage"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All departments</SelectItem>
              {stageOptions.map((s) => <SelectItem key={s.key} value={s.key}>{s.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div><span className={label}>Order Status</span>
          <Select value={draft.orderState || "all"} onValueChange={(v) => set("orderState", v === "all" ? undefined : (v as TrackingFilters["orderState"]))}>
            <SelectTrigger className={field} data-filter="orderState"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Open & closed</SelectItem><SelectItem value="open">Open</SelectItem><SelectItem value="closed">Closed</SelectItem></SelectContent>
          </Select>
        </div>
        {showStatus && (
          <div><span className={label}>Production Status</span>
            <Select value={draft.status || "all"} onValueChange={(v) => set("status", v === "all" ? undefined : (v as TrackingFilters["status"]))}>
              <SelectTrigger className={field} data-filter="status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {ORDER_STATUSES.map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="col-span-2 [&_label]:mb-1 [&_label]:block [&_label]:text-[10.5px] [&_label]:font-medium [&_label]:uppercase [&_label]:tracking-wide [&_label]:text-muted-foreground" data-filter="customer">
          <CustomerAccountField
            account={draft.customerId ? { id: draft.customerId, code: null, name: draft.customerName ?? `#${draft.customerId}` } : null}
            onChange={(a) => { set("customerId", a?.id); set("customerName", a ? (a.code ? `${a.code} — ${a.name}` : a.name ?? undefined) : undefined); }}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 w-64 pl-7 text-xs" value={draft.search ?? ""} onChange={(e) => set("search", e.target.value)} placeholder="Search order, customer or style…" aria-label="Search orders" data-filter="search" />
        </div>
        <Button size="sm" className="h-8 bg-blue-700 text-xs hover:bg-blue-800" onClick={apply} data-pt-generate><Play className="mr-1 h-3.5 w-3.5" />Generate Report</Button>
        <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={reset} data-pt-reset><RotateCcw className="mr-1 h-3.5 w-3.5" />Reset Filters</Button>
        {onRefresh && <Button size="sm" variant="outline" className="h-8 text-xs" onClick={onRefresh} disabled={loading}>{loading ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}Refresh</Button>}
        <div className="ml-auto flex flex-wrap gap-2">
          {exportable && <>
            <Button size="sm" variant="outline" className="h-8 border-emerald-600/30 text-xs text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300" onClick={() => void doExport("xlsx")} disabled={!!exporting} data-pt-export="xlsx">
              {exporting === "xlsx" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1 h-3.5 w-3.5" />}Export Excel
            </Button>
            <Button size="sm" variant="outline" className="h-8 border-red-600/30 text-xs text-red-700 hover:bg-red-50 dark:text-red-300" onClick={() => void doExport("pdf")} disabled={!!exporting} data-pt-export="pdf">
              {exporting === "pdf" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileText className="mr-1 h-3.5 w-3.5" />}Export PDF
            </Button>
          </>}
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={onPrint} data-pt-print><Printer className="mr-1 h-3.5 w-3.5" />Print</Button>
        </div>
      </div>
    </div>
  );
}

/** A request whose answer is kept until the next one returns (a stale answer is dropped). */
export function useReport<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: { message?: string; status?: number } | null }>({ data: null, loading: true, error: null });
  const seq = useRef(0);
  const run = useCallback(() => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    load().then(
      (data) => { if (n === seq.current) setState({ data, loading: false, error: null }); },
      (e: any) => { if (n === seq.current) setState((s) => ({ data: s.data, loading: false, error: { message: e?.message, status: e?.status } })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); }, [run]);
  return { ...state, reload: run };
}
