"use client";

// PLM → Sample Management → Sample Production Tracking — the "Sample Tracking Dashboard" (Phase 1). A sample's
// production route is its ACTIVE Sampling Flow (one per Colorway); each flow task is a process with its own Unit and
// Planned Qty. Left: KPI cards, Sample Type tabs (the types come from the PLM Template), the sample list and three
// charts (status distribution, weekly started / completed trend, top customers). Right: the chosen sample —
// overview (donut, process-wise flow), its process table with the actions the signed-in user's sample-production
// rights allow (the server checks every call again), history, and quick actions. Every rule shown here is enforced
// by the backend (sample-production.calc.ts).
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { cn } from "@/lib/utils";
import {
  sampleProductionApi, requestKey,
  type FlowDetail, type FlowStatus, type Kpis, type ProcessState, type ProcessView, type RegisterCharts, type RegisterFilters, type RegisterResult, type SampleProductionAccess,
} from "@/lib/sample-production/api";
import { loadSampleProductionAccess } from "@/lib/sample-production/nav";
import { ReplanDialog, sampleReplanProps } from "@/components/production-tracking/replan-dialog";
import {
  AlertTriangle, Box, CalendarCheck, CalendarClock, CalendarDays, Check, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CircleDashed, ClipboardCheck, ClipboardList, Clock, Cog,
  Eye, FileDown, FileSpreadsheet, Filter, History as HistoryIcon, Loader2, Lock, PackageCheck, PencilLine, PlayCircle, Printer, RefreshCw, RotateCcw, Search, Send, Shirt, ShieldCheck,
  SlidersHorizontal, Undo2, X, XCircle,
} from "lucide-react";

// ── formatting ──
export const fmtDate = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "—");
export const fmtQty = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 3 }));
const pct = (p: number) => `${Math.round(p)}%`;

const FLOW_LABEL: Record<FlowStatus, string> = { "not-started": "Not started", "in-production": "In production", completed: "Completed", blocked: "Blocked" };
const PROC_LABEL: Record<ProcessState, string> = { planned: "Planned", "in-progress": "In progress", completed: "Completed", blocked: "Blocked" };
const TONE: Record<FlowStatus | ProcessState, { chip: string; dot: string; bar: string; node: string }> = {
  "not-started": { chip: "bg-slate-500/10 text-slate-700 ring-slate-500/20 dark:text-slate-300", dot: "bg-slate-400", bar: "bg-slate-400", node: "border-slate-300 bg-card" },
  planned: { chip: "bg-slate-500/10 text-slate-700 ring-slate-500/20 dark:text-slate-300", dot: "bg-slate-400", bar: "bg-slate-400", node: "border-slate-300 bg-card" },
  "in-production": { chip: "bg-blue-500/10 text-blue-700 ring-blue-500/20 dark:text-blue-300", dot: "bg-blue-500", bar: "bg-blue-500", node: "border-blue-400 bg-blue-500/5" },
  "in-progress": { chip: "bg-blue-500/10 text-blue-700 ring-blue-500/20 dark:text-blue-300", dot: "bg-blue-500", bar: "bg-blue-500", node: "border-blue-400 bg-blue-500/5" },
  completed: { chip: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300", dot: "bg-emerald-500", bar: "bg-emerald-500", node: "border-emerald-400 bg-emerald-500/5" },
  blocked: { chip: "bg-red-500/10 text-red-700 ring-red-500/20 dark:text-red-300", dot: "bg-red-500", bar: "bg-red-500", node: "border-red-400 bg-red-500/5" },
};

function StatusChip({ status, label }: { status: FlowStatus | ProcessState; label: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", TONE[status].chip)} data-status={status}>
      <span className={cn("h-1.5 w-1.5 rounded-full", TONE[status].dot)} />{label}
    </span>
  );
}
function Bar({ value, status }: { value: number; status: FlowStatus | ProcessState }) {
  const w = Math.max(0, Math.min(100, value));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(w)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full", TONE[status].bar)} style={{ width: `${w}%` }} />
    </div>
  );
}
const errMsg = (e: any) => e?.message || "Something went wrong";


// ── page ──
type Tone = "blue" | "green" | "red" | "amber" | "violet" | "slate";
const ICON_TONE: Record<Tone, string> = {
  blue: "bg-blue-500/10 text-blue-600 dark:text-blue-300",
  green: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300",
  red: "bg-red-500/10 text-red-600 dark:text-red-300",
  amber: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
  violet: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
  slate: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
};
// The six headline cards (each filters the list by its status); Awaiting receipt rides along under In Production.
// Approved / Rejected / Pending Review come with Sample Submission & Approval (Phase 2) — not shown until then.
const KPI_CARDS: { key: keyof Kpis; label: string; status?: string; icon: typeof Box; tone: Tone; sub?: { key: keyof Kpis; label: string; status: string } }[] = [
  { key: "total", label: "Total Samples", icon: Box, tone: "blue" },
  { key: "inProduction", label: "In Production", status: "in-production", icon: PlayCircle, tone: "green", sub: { key: "awaitingReceipt", label: "awaiting receipt", status: "awaiting-receipt" } },
  { key: "completed", label: "Completed", status: "completed", icon: CheckCircle2, tone: "green" },
  { key: "blocked", label: "Blocked (QC failed)", status: "blocked", icon: XCircle, tone: "red" },
  { key: "notStarted", label: "Not Started", status: "not-started", icon: Clock, tone: "amber" },
  { key: "delayed", label: "Delayed", status: "delayed", icon: AlertTriangle, tone: "red" },
];
const STATUS_OPTIONS = [
  { value: "all", label: "All Status" }, { value: "not-started", label: "Not started" }, { value: "in-production", label: "In production" },
  { value: "completed", label: "Completed" }, { value: "blocked", label: "Blocked" }, { value: "delayed", label: "Delayed" }, { value: "awaiting-receipt", label: "Awaiting receipt" },
];
// Sample Type chips: a fixed colour per type name (the same type always gets the same colour).
const TYPE_CHIPS = [
  "bg-blue-500/10 text-blue-700 dark:text-blue-300", "bg-violet-500/10 text-violet-700 dark:text-violet-300", "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  "bg-amber-500/15 text-amber-800 dark:text-amber-300", "bg-cyan-500/10 text-cyan-700 dark:text-cyan-300", "bg-pink-500/10 text-pink-700 dark:text-pink-300",
];
const typeChip = (name: string | null) => TYPE_CHIPS[[...(name ?? "")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % TYPE_CHIPS.length];

/** `focus`: a sample chosen on the TNA Sheet / Gantt tab (sample-tracking-tabs.tsx) — shown in the detail panel.
 *  `reloadKey`: bumped when those tabs changed a flow (Re-plan), so the list reloads. */
export function SampleTracking({ focus, reloadKey = 0 }: { focus?: { flowId: string; n: number } | null; reloadKey?: number } = {}) {
  const params = useWorkspaceSearchParams();
  const [access, setAccess] = useState<SampleProductionAccess | null>(null);
  const [filters, setFilters] = useState<RegisterFilters>({ page: 1, pageSize: 10 });
  const [search, setSearch] = useState("");
  const [data, setData] = useState<RegisterResult | null>(null);
  const [error, setError] = useState<{ message: string; status?: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [flowId, setFlowId] = useState<string | null>(params?.get("flow") ?? null);
  const [moreFilters, setMoreFilters] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | "print" | null>(null);

  useEffect(() => { let live = true; void loadSampleProductionAccess().then((a) => { if (live) setAccess(a); }); return () => { live = false; }; }, []);
  useEffect(() => { const f = params?.get("flow"); if (f) setFlowId(f); }, [params]);
  // Typing searches after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.search === (search.trim() || undefined) ? f : { ...f, search: search.trim() || undefined, page: 1 })), 350);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await sampleProductionApi.register(filters)); setError(null); }
    catch (e: any) { setError({ message: errMsg(e), status: e?.status }); }
    finally { setLoading(false); }
  }, [filters]);
  useEffect(() => { if (access?.read) void load(); }, [access, load, reloadKey]);
  useEffect(() => { if (focus) setFlowId(focus.flowId); }, [focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first sample is shown when nothing was chosen yet.
  useEffect(() => { if (!flowId && data?.rows.length) setFlowId(data.rows[0].flowId); }, [data, flowId]);

  if (!access) return <div className="flex h-40 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  if (!access.read || error?.status === 403) {
    return (
      <div className="m-6 flex flex-col items-center gap-2 rounded-xl border bg-card p-10 text-center" role="alert" data-sp-no-access>
        <Lock className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium">You don&apos;t have access to Sample Production Tracking</p>
        <p className="max-w-md text-xs text-muted-foreground">Ask an administrator to grant the “sample-production: read” permission to your role.</p>
      </div>
    );
  }
  const page = filters.page ?? 1;
  const size = typeof data?.pageSize === "number" ? data.pageSize : 10;
  const pages = data ? Math.max(1, Math.ceil(data.total / size)) : 1;
  const from = data && data.total ? (page - 1) * size + 1 : 0;
  const to = data ? Math.min(data.total, page * size) : 0;
  const pageButtons = pageWindow(page, pages);
  const setStatus = (status?: string) => setFilters((f) => ({ ...f, status, page: 1 }));
  const goPage = (p: number) => setFilters((f) => ({ ...f, page: Math.min(pages, Math.max(1, p)) }));
  const filtered = !!(filters.status || filters.search || filters.from || filters.to || filters.sampleTypeId);
  const rowsOnPage = data?.rows ?? [];
  const allChecked = rowsOnPage.length > 0 && rowsOnPage.every((r) => checked.has(r.flowId));

  // Export Excel / PDF / Print: the server's report (summary, samples, every process, entries, handovers,
  // inspections, audit) of the ticked samples, or of every sample under the current filters.
  const exportReport = async (format: "xlsx" | "pdf" | "print") => {
    const { page: _p, pageSize: _s, sort: _o, dir: _d, ...rest } = filters;
    const f = { ...rest, ...(checked.size ? { flowIds: [...checked].join(",") } : {}) };
    setExporting(format);
    try {
      if (format === "print") await sampleProductionApi.printFile(f);
      else { await sampleProductionApi.exportFile(f, format); toast.success(`${format === "xlsx" ? "Excel" : "PDF"} exported`); }
    } catch (e: any) { toast.error(errMsg(e)); } finally { setExporting(null); }
  };

  return (
    <div className="flex flex-col gap-4 bg-muted/30 p-4" data-sample-tracking>
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 flex items-center gap-1 text-xs text-muted-foreground"><span>Sample Management</span><ChevronRight className="h-3 w-3" /><span>Sample Tracking</span></div>
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-300"><ClipboardList className="h-6 w-6" /></div>
            <div>
              <h1 className="text-xl font-semibold leading-tight">Sample Tracking Dashboard</h1>
              <p className="text-sm text-muted-foreground">Monitor the complete journey of your samples, process by process</p>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1" data-sp-dates title="Flow start date range">
            <CalendarDays className="h-4 w-4 text-muted-foreground" />
            <Input type="date" aria-label="Start from" className="h-7 w-[132px] border-0 px-1 text-sm shadow-none" value={filters.from ?? ""} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value || undefined, page: 1 }))} />
            <span className="text-muted-foreground">–</span>
            <Input type="date" aria-label="Start to" className="h-7 w-[132px] border-0 px-1 text-sm shadow-none" value={filters.to ?? ""} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value || undefined, page: 1 }))} />
          </div>
          <Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className={cn("mr-1.5 h-4 w-4", loading && "animate-spin")} />Refresh</Button>
          {([
            { f: "xlsx", label: "Export Excel", icon: FileSpreadsheet, cls: "bg-emerald-600 text-white hover:bg-emerald-700 hover:text-white" },
            { f: "pdf", label: "Export PDF", icon: FileDown, cls: "bg-blue-600 text-white hover:bg-blue-700 hover:text-white" },
            { f: "print", label: "Print", icon: Printer, cls: "" },
          ] as const).map(({ f, label, icon: Icon, cls }) => (
            <Button key={f} variant="outline" className={cls} onClick={() => void exportReport(f)} disabled={!!exporting || !data?.total} data-export={f}
              title={checked.size ? `${label}: the ${checked.size} ticked sample(s)` : `${label}: every sample under the current filters (summary, processes, entries, handovers, inspections, audit)`}>
              {exporting === f ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Icon className="mr-1.5 h-4 w-4" />}{label}{checked.size ? ` (${checked.size})` : ""}
            </Button>
          ))}
        </div>
      </div>

      {error && error.status !== 403 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center" role="alert" data-sp-error>
          <AlertTriangle className="h-6 w-6 text-destructive" />
          <p className="max-w-xl text-sm">{error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" />Retry</Button>
        </div>
      ) : null}

      {/* KPI cards — a card filters the list by its status. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6" data-sp-kpis>
        {KPI_CARDS.map((k) => {
          const active = k.status ? filters.status === k.status : !filters.status;
          const Icon = k.icon;
          return (
            <div key={k.key} className={cn("relative flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm transition-colors", active && "border-blue-500/50 ring-1 ring-blue-500/25")}>
              <button type="button" data-kpi={k.key} onClick={() => setStatus(k.status)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-full", ICON_TONE[k.tone])}><Icon className="h-6 w-6" /></span>
                <span className="min-w-0">
                  <span className="block truncate text-sm text-muted-foreground">{k.label}</span>
                  <span className="block text-2xl font-semibold tabular-nums">{data ? data.kpis[k.key] : "—"}</span>
                </span>
              </button>
              {k.sub ? (
                <button type="button" data-kpi={k.sub.key} onClick={() => setStatus(k.sub!.status)}
                  className={cn("absolute bottom-2 right-2 rounded-md px-1.5 py-0.5 text-right text-[11px] text-muted-foreground hover:bg-muted", filters.status === k.sub.status && "bg-muted text-foreground")}>
                  <span className="font-semibold tabular-nums">{data ? data.kpis[k.sub.key] : "—"}</span> {k.sub.label}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_460px]">
        <div className="flex min-w-0 flex-col gap-4">
          {/* Sample Type tabs + the sample list */}
          <div className="rounded-xl border bg-card shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3" data-sp-filters>
              <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Sample Types" data-sp-type-tabs>
                {/* The Sample Types come from the PLM Templates (the types chosen when each flow started). */}
                {[{ id: undefined as string | undefined, label: "All Samples", count: data ? data.allTotal ?? data.kpis.total : null },
                  ...(data?.typeCounts ?? []).map((t) => ({ id: t.id as string | undefined, label: t.name, count: t.count as number | null }))].map((t) => {
                  const on = (filters.sampleTypeId ?? undefined) === t.id;
                  return (
                    <button key={t.id ?? "all"} type="button" role="tab" aria-selected={on} data-type-tab={t.id ?? "all"}
                      onClick={() => setFilters((f) => ({ ...f, sampleTypeId: t.id, page: 1 }))}
                      className={cn("rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors", on ? "border-blue-600 bg-blue-600 text-white" : "bg-card hover:bg-muted")}>
                      {t.label} <span className={cn("text-xs", on ? "text-white/80" : "text-muted-foreground")}>({t.count ?? "…"})</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-[230px]">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input className="h-9 pl-8 text-sm" placeholder="Search by Sample ID, Style…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search samples" />
                </div>
                <Button variant="outline" className={cn("h-9", (moreFilters || filters.status) && "border-blue-500/50 text-blue-700 dark:text-blue-300")} aria-expanded={moreFilters} onClick={() => setMoreFilters((v) => !v)} data-more-filters>
                  <Filter className="mr-1.5 h-4 w-4" />More Filters
                </Button>
                {filtered ? (
                  <Button variant="ghost" className="h-9" onClick={() => { setSearch(""); setChecked(new Set()); setFilters({ page: 1, pageSize: filters.pageSize }); }}><RotateCcw className="mr-1 h-3.5 w-3.5" />Reset</Button>
                ) : null}
              </div>
            </div>
            {moreFilters ? (
              <div className="flex flex-wrap items-center gap-2 px-4 pt-2" data-sp-more>
                <Label className="text-xs text-muted-foreground">Status</Label>
                <Select value={filters.status ?? "all"} onValueChange={(v) => setStatus(v === "all" ? undefined : v)}>
                  <SelectTrigger className="h-8 w-[170px] text-sm" aria-label="Status"><SelectValue /></SelectTrigger>
                  <SelectContent>{STATUS_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="mt-3 max-h-[440px] overflow-auto border-y">
              <table className="w-full min-w-[980px] text-sm" data-sp-register>
                <thead className="sticky top-0 z-10 bg-muted/90 text-left text-xs font-semibold text-foreground/80 backdrop-blur">
                  <tr>
                    <th className="w-9 px-3 py-2.5"><Checkbox aria-label="Tick every sample on this page" checked={allChecked}
                      onCheckedChange={(v) => setChecked((s) => { const n = new Set(s); rowsOnPage.forEach((r) => (v ? n.add(r.flowId) : n.delete(r.flowId))); return n; })} /></th>
                    {["#", "Sample ID", "Type", "Style", "Customer", "Quantity", "Delivery Date", "Status", "Progress", "Revisions", "Action"].map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2.5 font-semibold">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rowsOnPage.map((r, i) => (
                    <tr key={r.flowId} data-flow-row={r.flowId} onClick={() => setFlowId(r.flowId)}
                      className={cn("cursor-pointer border-t hover:bg-muted/40", flowId === r.flowId && "bg-blue-500/[0.07]")}>
                      <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                        <Checkbox aria-label={`Tick ${r.sampleNumber}`} checked={checked.has(r.flowId)}
                          onCheckedChange={(v) => setChecked((s) => { const n = new Set(s); if (v) n.add(r.flowId); else n.delete(r.flowId); return n; })} />
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">{from + i}</td>
                      <td className="whitespace-nowrap px-3 py-2" title={r.title ?? undefined}>
                        <div className="font-medium">{r.sampleNumber}</div>
                        {r.colorway ? <div className="text-[11px] text-muted-foreground">{r.colorway}</div> : null}
                      </td>
                      <td className="px-3 py-2">{r.sampleType ? <span className={cn("whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium", typeChip(r.sampleType))}>{r.sampleType}</span> : "—"}</td>
                      <td className="px-3 py-2">{r.style ?? "—"}</td>
                      <td className="px-3 py-2">{r.customer ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{fmtQty(r.sampleQuantity)} Pcs</td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">{fmtDate(r.deliveryDate)}</td>
                      <td className="px-3 py-2">
                        <StatusChip status={r.status} label={FLOW_LABEL[r.status]} />
                        {r.delayed ? <div className="mt-0.5 whitespace-nowrap text-[11px] text-red-700 dark:text-red-300">{r.maxDelayDays} d late</div> : null}
                        {r.awaitingReceipt ? <div className="mt-0.5 whitespace-nowrap text-[11px] text-amber-700 dark:text-amber-300">Awaiting receipt</div> : null}
                      </td>
                      <td className="w-[140px] px-3 py-2" title={r.currentProcess ? `Current: ${r.currentProcess}` : undefined}>
                        <div className="flex items-center gap-2"><Bar value={r.progress} status={r.status} /><span className="w-9 shrink-0 text-right text-[11px] tabular-nums">{pct(r.progress)}</span></div>
                        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{r.counts.completed}/{r.counts.total} · {r.currentProcess ?? "—"}</div>
                      </td>
                      <td className="px-3 py-2 text-center tabular-nums">{r.revisions ?? Math.max(0, r.version - 1)}</td>
                      <td className="px-3 py-2">
                        <Button size="sm" variant="outline" className="h-7 border-blue-500/40 px-2 text-xs text-blue-700 hover:bg-blue-500/10 dark:text-blue-300" data-view={r.flowId}
                          onClick={(e) => { e.stopPropagation(); setFlowId(r.flowId); }}><Eye className="mr-1 h-3.5 w-3.5" />View</Button>
                      </td>
                    </tr>
                  ))}
                  {data && !data.rows.length ? (
                    <tr><td colSpan={12} className="px-3 py-10 text-center text-sm text-muted-foreground" data-sp-empty>No active sampling flows match these filters.</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
              <span className="text-muted-foreground" data-sp-count>{data ? `Showing ${from} to ${to} of ${data.total} entries${data.truncated ? " (first 5000 by start date)" : ""}` : ""}</span>
              <div className="flex items-center gap-1">
                <Button size="icon" variant="outline" className="h-8 w-8" aria-label="First page" disabled={page <= 1} onClick={() => goPage(1)}><ChevronsLeft className="h-4 w-4" /></Button>
                <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous page" disabled={page <= 1} onClick={() => goPage(page - 1)}><ChevronLeft className="h-4 w-4" /></Button>
                {pageButtons.map((p, i) => p == null ? <span key={`gap${i}`} className="px-1 text-muted-foreground">…</span> : (
                  <Button key={p} size="icon" variant={p === page ? "default" : "outline"} className={cn("h-8 w-8 tabular-nums", p === page && "bg-blue-600 hover:bg-blue-600")} aria-label={`Page ${p}`} aria-current={p === page ? "page" : undefined}
                    onClick={() => goPage(p)}>{p}</Button>
                ))}
                <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next page" disabled={page >= pages} onClick={() => goPage(page + 1)}><ChevronRight className="h-4 w-4" /></Button>
                <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Last page" disabled={page >= pages} onClick={() => goPage(pages)}><ChevronsRight className="h-4 w-4" /></Button>
              </div>
            </div>
          </div>

          {data ? <Charts kpis={data.kpis} charts={data.charts} /> : null}
        </div>

        <div className="xl:sticky xl:top-4">
          {flowId ? <FlowPanel key={`${flowId}:${reloadKey}`} flowId={flowId} access={access} onClose={() => setFlowId(null)} onChanged={() => void load()} />
            : <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">Choose a sample to see its production.</div>}
        </div>
      </div>
    </div>
  );
}

// ── charts (dataviz: one hue per status, a legend + values beside every mark, titles for hover) ──
const STATUS_SLICES: { key: keyof Kpis; label: string; color: string; dot: string }[] = [
  { key: "completed", label: "Completed", color: "#10b981", dot: "bg-emerald-500" },
  { key: "inProduction", label: "In Production", color: "#3b82f6", dot: "bg-blue-500" },
  { key: "blocked", label: "Blocked", color: "#ef4444", dot: "bg-red-500" },
  { key: "notStarted", label: "Not Started", color: "#94a3b8", dot: "bg-slate-400" },
];

function Charts({ kpis, charts }: { kpis: Kpis; charts?: RegisterCharts }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3" data-sp-charts>
      <ChartCard title="Sample Status Distribution"><StatusDonut kpis={kpis} /></ChartCard>
      <ChartCard title="Production Trend" note="Samples started and completed per week"><TrendChart trend={charts?.trend ?? []} /></ChartCard>
      <ChartCard title="Top Customers" note="Samples per customer"><CustomerBars customers={charts?.customers ?? []} /></ChartCard>
    </div>
  );
}
function ChartCard({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {note ? <p className="text-[11px] text-muted-foreground">{note}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}
function StatusDonut({ kpis }: { kpis: Kpis }) {
  const total = STATUS_SLICES.reduce((n, s) => n + kpis[s.key], 0);
  const r = 48; const c = 2 * Math.PI * r; const gap = total > 1 ? 2 : 0;
  let at = 0;
  return (
    <div className="flex items-center gap-4" data-status-donut>
      <div className="relative h-[124px] w-[124px] shrink-0">
        <svg viewBox="0 0 124 124" className="h-full w-full -rotate-90" role="img" aria-label="Samples by status">
          <circle cx="62" cy="62" r={r} fill="none" strokeWidth="16" className="stroke-muted" />
          {total ? STATUS_SLICES.map((s) => {
            const len = (kpis[s.key] / total) * c;
            const el = len > 0 ? (
              <circle key={s.key} cx="62" cy="62" r={r} fill="none" strokeWidth="16" stroke={s.color} strokeDasharray={`${Math.max(0, len - gap)} ${c}`} strokeDashoffset={-at}>
                <title>{`${s.label}: ${kpis[s.key]} (${pct((kpis[s.key] / total) * 100)})`}</title>
              </circle>
            ) : null;
            at += len;
            return el;
          }) : null}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center"><span className="text-2xl font-semibold tabular-nums">{kpis.total}</span><span className="text-[11px] text-muted-foreground">Total</span></div>
      </div>
      <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
        {STATUS_SLICES.map((s) => (
          <li key={s.key} className="flex items-center gap-2"><span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", s.dot)} /><span className="flex-1 truncate">{s.label}</span>
            <span className="font-semibold tabular-nums">{total ? pct((kpis[s.key] / total) * 100) : "—"}</span></li>
        ))}
      </ul>
    </div>
  );
}
function TrendChart({ trend }: { trend: RegisterCharts["trend"] }) {
  if (!trend.length) return <p className="py-10 text-center text-xs text-muted-foreground">No data</p>;
  const W = 300; const H = 140; const L = 26; const R = 18; const B = 20; const T = 8;
  const max = Math.max(1, ...trend.flatMap((w) => [w.started, w.completed]));
  const x = (i: number) => L + 8 + (trend.length === 1 ? (W - L - R - 8) / 2 : (i * (W - L - R - 8)) / (trend.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const line = (k: "started" | "completed") => trend.map((w, i) => `${i ? "L" : "M"}${x(i)},${y(w[k])}`).join(" ");
  const ticks = [0, Math.ceil(max / 2), max].filter((v, i, a) => a.indexOf(v) === i);
  const series = [{ k: "started" as const, label: "Started", color: "#3b82f6", dot: "bg-blue-500" }, { k: "completed" as const, label: "Completed", color: "#10b981", dot: "bg-emerald-500" }];
  return (
    <div data-trend-chart>
      <div className="mb-1 flex gap-4 text-[11px]">{series.map((s) => <span key={s.k} className="flex items-center gap-1.5"><span className={cn("h-2 w-2 rounded-full", s.dot)} />{s.label}</span>)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-[150px] w-full" role="img" aria-label="Samples started and completed per week">
        {ticks.map((v) => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} className="stroke-border" strokeWidth="1" /><text x={L - 6} y={y(v) + 3} textAnchor="end" className="fill-muted-foreground text-[9px]">{v}</text></g>)}
        {series.map((s) => <path key={s.k} d={line(s.k)} fill="none" stroke={s.color} strokeWidth="2" />)}
        {series.map((s) => trend.map((w, i) => (
          <circle key={`${s.k}${i}`} cx={x(i)} cy={y(w[s.k])} r="4" fill={s.color} className="stroke-card" strokeWidth="2">
            <title>{`Week of ${fmtDate(w.weekStart)} — ${s.label}: ${w[s.k]}`}</title>
          </circle>
        )))}
        {trend.map((w, i) => <text key={w.weekStart} x={x(i)} y={H - 5} textAnchor="middle" className="fill-muted-foreground text-[9px]">{fmtDate(w.weekStart).slice(0, 5)}</text>)}
      </svg>
    </div>
  );
}
function CustomerBars({ customers }: { customers: RegisterCharts["customers"] }) {
  if (!customers.length) return <p className="py-10 text-center text-xs text-muted-foreground">No customers on these samples</p>;
  const max = Math.max(...customers.map((c) => c.count));
  return (
    <ul className="space-y-2.5 text-sm" data-customer-bars>
      {customers.map((c) => (
        <li key={c.name} className="grid grid-cols-[minmax(0,1fr)_100px_28px] items-center gap-2" title={`${c.name}: ${c.count}`}>
          <span className="truncate">{c.name}</span>
          <span className="h-2 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-blue-500" style={{ width: `${(c.count / max) * 100}%` }} /></span>
          <span className="text-right font-semibold tabular-nums">{c.count}</span>
        </li>
      ))}
    </ul>
  );
}

/** Page numbers to show: first, last and the two around the current page; null = a gap. */
function pageWindow(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const out: (number | null)[] = [];
  [...keep].sort((a, b) => a - b).forEach((p, i, all) => { if (i && p - all[i - 1] > 1) out.push(null); out.push(p); });
  return out;
}

// ── one flow ──
type ActionKind = "plan" | "entry" | "handover" | "receive" | "cancel" | "inspect" | "complete" | "reopen" | "reverse";
type Action = { kind: ActionKind; process?: ProcessView; handover?: any; entry?: any };

/** What should happen next on this flow (from its own state; the server still checks every action). */
function nextAction(d: FlowDetail): { text: string; action?: Action } | null {
  const cur = d.processes.find((p) => p.id === d.overview.currentTaskId) ?? null;
  const waiting = d.handovers.find((h) => h.status === "issued");
  if (waiting) return { text: `Receive ${fmtQty(waiting.qty)} ${waiting.fromUnitCode ?? ""} from ${waiting.from} into ${waiting.to}`, action: { kind: "receive", handover: waiting, process: d.processes.find((p) => p.id === waiting.toTaskId) } };
  if (!cur) return d.overview.status === "completed" ? { text: "All processes are completed." } : null;
  if (!cur.unitCode || cur.plannedQty == null) return { text: `Set the Unit and Planned Qty of ${cur.name}`, action: { kind: "plan", process: cur } };
  if (cur.latestInspection === "fail") return { text: `${cur.name} failed inspection: record a passing inspection`, action: { kind: "inspect", process: cur } };
  if ((cur.pending ?? 0) > 0) return { text: `Record production for ${cur.name} (${fmtQty(cur.pending)} ${cur.unitCode} remaining)`, action: { kind: "entry", process: cur } };
  if (cur.inspectionRequired && cur.latestInspection !== "pass") return { text: `Inspect ${cur.name} before handing over`, action: { kind: "inspect", process: cur } };
  if (cur.handoverable > 0 && cur.followers.length) return { text: `Hand over ${fmtQty(cur.handoverable)} ${cur.unitCode} from ${cur.name}`, action: { kind: "handover", process: cur } };
  return { text: `Complete ${cur.name}`, action: { kind: "complete", process: cur } };
}
const NEEDS: Record<ActionKind, keyof SampleProductionAccess> = {
  plan: "plan", entry: "entry", handover: "handover", receive: "handover", cancel: "handover", inspect: "inspect", complete: "complete", reopen: "complete", reverse: "correct",
};

function FlowPanel({ flowId, access, onClose, onChanged }: { flowId: string; access: SampleProductionAccess; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const [d, setD] = useState<FlowDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [tab, setTab] = useState("overview");
  const [replan, setReplan] = useState(false);

  const load = useCallback(async () => {
    try { setD(await sampleProductionApi.detail(flowId)); setError(null); } catch (e: any) { setError(errMsg(e)); }
  }, [flowId]);
  useEffect(() => { void load(); }, [load]);
  const done = (next: FlowDetail) => { setD(next); setAction(null); onChanged(); };

  if (error) return <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm" role="alert">{error}</div>;
  if (!d) return <div className="flex h-32 items-center justify-center rounded-xl border bg-card"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  const ov = d.overview;
  const byId = new Map(d.processes.map((p) => [p.id, p]));
  const pendingHandovers = d.handovers.filter((h) => h.status === "issued");
  const next = nextAction(d);
  const cur = d.processes.find((p) => p.id === ov.currentTaskId) ?? null;
  const can = (a: Action | undefined) => !!a && !!access[NEEDS[a.kind]];
  const types = d.flow.sampleTypes?.map((t) => t.name).join(", ") || null;

  const processTable = (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-max min-w-full text-xs" data-process-table>
        <thead className="bg-muted/60 text-left text-[11px] font-semibold text-foreground/80">
          <tr>
            {["Item", "Process", "Unit", "Planned", "Received", "Available", "Input", "Good", "Rejected", "Rework", "Handed over", "Pending", "QC", "Status", "Planned dates", "Actions"].map((h) => (
              <th key={h} className={cn("whitespace-nowrap px-2 py-2 font-semibold", h === "Actions" && "sticky right-0 bg-muted text-right shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.15)]")}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {d.processes.map((p) => (
            <tr key={p.id} className="border-t align-top" data-process-row={p.itemNo}>
              <td className="px-2 py-1.5 tabular-nums">{p.itemNo}{p.previousItemNo != null ? <div className="text-[10.5px] text-muted-foreground">after {p.previousItemNo}</div> : null}</td>
              <td className="whitespace-nowrap px-2 py-1.5"><div className="font-medium">{p.name}</div><div className="text-[10.5px] text-muted-foreground">{p.department ?? ""}</div></td>
              <td className="px-2 py-1.5">{p.unitCode ?? <span className="text-amber-700 dark:text-amber-300">Not set</span>}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.plannedQty)}</td>
              <td className="px-2 py-1.5 tabular-nums">{p.isFirst ? "—" : fmtQty(p.received)}{p.awaitingReceipt > 0 ? <div className="text-[10.5px] text-amber-700 dark:text-amber-300">{fmtQty(p.awaitingReceipt)} in transit</div> : null}</td>
              <td className="px-2 py-1.5 tabular-nums" data-available>{p.available == null ? "—" : fmtQty(p.available)}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.input)}</td>
              <td className="px-2 py-1.5 tabular-nums font-medium">{fmtQty(p.good)}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.rejected)}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.rework)}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.handedOver)}</td>
              <td className="px-2 py-1.5 tabular-nums">{fmtQty(p.pending)}</td>
              <td className="px-2 py-1.5">{p.inspectionRequired || p.latestInspection ? (p.latestInspection === "pass" ? <span className="text-emerald-700 dark:text-emerald-300">Passed</span> : p.latestInspection === "fail" ? <span className="text-red-700 dark:text-red-300">Failed</span> : <span className="text-muted-foreground">Required</span>) : "—"}</td>
              <td className="px-2 py-1.5"><StatusChip status={p.state} label={PROC_LABEL[p.state]} />{p.closeReason ? <div className="mt-0.5 max-w-[160px] text-[10.5px] text-muted-foreground" title={p.closeReason}>Closed short: {p.closeReason}</div> : null}{p.delayed ? <div className="text-[10.5px] text-red-700 dark:text-red-300">{p.delayDays} d late</div> : null}</td>
              <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{fmtDate(p.plannedStart).slice(0, 5)} – {fmtDate(p.plannedEnd).slice(0, 5)}{p.actualEnd ? <div className="text-[10.5px] text-muted-foreground">Done {fmtDate(p.actualEnd)}</div> : null}</td>
              <td className="sticky right-0 bg-card px-2 py-1.5 shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.15)]">
                <div className="flex flex-nowrap justify-end gap-1">
                  {p.status !== "completed" ? <>
                    {access.entry ? <Act compact icon={PencilLine} label="Entry" onClick={() => setAction({ kind: "entry", process: p })} /> : null}
                    {access.handover && p.followers.length && p.handoverable > 0 ? <Act compact icon={Send} label="Handover" onClick={() => setAction({ kind: "handover", process: p })} /> : null}
                    {access.inspect ? <Act compact icon={ClipboardCheck} label="QC" onClick={() => setAction({ kind: "inspect", process: p })} /> : null}
                    {access.complete ? <Act compact icon={CheckCircle2} label="Complete" onClick={() => setAction({ kind: "complete", process: p })} /> : null}
                    {access.plan ? <Act compact icon={SlidersHorizontal} label="Plan" onClick={() => setAction({ kind: "plan", process: p })} /> : null}
                  </> : <>
                    {access.handover && p.followers.length && p.handoverable > 0 ? <Act compact icon={Send} label="Handover" onClick={() => setAction({ kind: "handover", process: p })} /> : null}
                    {access.complete ? <Act compact icon={Undo2} label="Reopen" onClick={() => setAction({ kind: "reopen", process: p })} /> : null}
                  </>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="flex flex-col gap-4" data-flow-panel={flowId}>
      {replan ? <ReplanDialog open onOpenChange={(o) => !o && setReplan(false)} {...sampleReplanProps(flowId, d.card?.sampleNumber ?? "Sample")} canApply={access.plan} onApplied={() => { void load(); onChanged(); }} /> : null}
      <section className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm" aria-label="Sample production detail">
        <div className="flex items-start gap-3">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-slate-900/90 text-white dark:bg-slate-700"><Shirt className="h-9 w-9" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-lg font-semibold">{d.card?.sampleNumber ?? "Sample"}</h2>
              <StatusChip status={ov.status} label={FLOW_LABEL[ov.status]} />
              {ov.delayed ? <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-700 dark:text-red-300" data-flow-delayed>Delayed {ov.maxDelayDays} d</span> : null}
            </div>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {[d.card?.styleCard?.styleNumber && `Style: ${d.card.styleCard.styleNumber}`, `Qty: ${fmtQty(d.flow.sampleQuantity)} Pcs`, d.flow.colorway?.name, `Flow v${d.flow.version}`].filter(Boolean).join("  |  ")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {d.flow.status === "active" && ov.status !== "completed" ? (
              <Button size="sm" variant="outline" className={cn("h-8", ov.delayed && "border-amber-400 text-amber-800 hover:text-amber-900 dark:text-amber-300")} onClick={() => setReplan(true)}
                title="Move the not-started processes after a late one (preview first)" data-replan-open>
                <CalendarClock className="mr-1 h-3.5 w-3.5" />Re-plan
              </Button>
            ) : null}
            {d.card ? <Button size="icon" variant="ghost" className="h-8 w-8" title="Open Sample Card" aria-label="Open Sample Card" onClick={() => navigateOrOpenTab(router, `/plm/sample-cards?id=${d.card!.id}&mode=edit`)}><Eye className="h-4 w-4" /></Button> : null}
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></Button>
          </div>
        </div>

        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <TabsList className="w-full justify-start" data-panel-tabs>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="flow">Production Flow</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-3 space-y-4">
            <ProgressDonut progress={ov.progress} counts={ov.counts} />
            <div>
              <div className="mb-2 text-sm font-semibold">Production Flow</div>
              {/* One row per process in route order; a row opens the process table. */}
              <ol className="relative space-y-0.5" data-process-flow>
                {d.processes.map((p, i) => <FlowStep key={p.id} p={p} last={i === d.processes.length - 1} current={ov.currentTaskId === p.id} onOpen={() => setTab("flow")} />)}
              </ol>
            </div>
            {next ? (
              <div data-next-action>
                <div className="mb-1.5 text-sm font-semibold">Next Action</div>
                <button type="button" disabled={!can(next.action)} onClick={() => next.action && setAction(next.action)}
                  className="flex w-full items-start gap-2 rounded-lg border border-blue-500/30 bg-blue-500/5 p-3 text-left text-sm text-blue-800 enabled:hover:bg-blue-500/10 disabled:cursor-default dark:text-blue-200">
                  <CalendarCheck className="mt-0.5 h-4 w-4 shrink-0" /><span>{next.text}</span>
                </button>
              </div>
            ) : null}
            <div data-sample-info>
              <div className="mb-1.5 text-sm font-semibold">Sample Information</div>
              <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-sm">
                <InfoRow label="Customer" value={d.card?.customerName} />
                <InfoRow label="Product Style" value={d.card?.styleCard?.styleNumber} />
                <InfoRow label="Sample Type" value={types} />
                <InfoRow label="Department" value={d.card?.department?.name} />
                <InfoRow label="Colorway" value={d.flow.colorway?.name} />
                <InfoRow label="Start Date" value={fmtDate(d.flow.startDate)} />
                <InfoRow label="Delivery Date" value={fmtDate(d.flow.deliveryDate)} />
                <InfoRow label="Progress" value={<span data-flow-progress>{pct(ov.progress * 100)} · {ov.counts.completed}/{ov.counts.total} done</span>} />
              </dl>
            </div>
          </TabsContent>

          <TabsContent value="flow" className="mt-3 space-y-3">
            {pendingHandovers.length ? (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs" data-pending-handovers>
                <div className="mb-1 font-medium">Waiting to be received</div>
                {pendingHandovers.map((h) => (
                  <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-0.5" data-handover={h.id}>
                    <span>{h.from} → {h.to}: <b className="tabular-nums">{fmtQty(h.qty)} {h.fromUnitCode ?? ""}</b> · issued {fmtDate(h.issuedOn)} by {h.issuedByName ?? "—"}</span>
                    {access.handover ? (
                      <span className="flex gap-1">
                        <Act icon={PackageCheck} label="Receive" onClick={() => setAction({ kind: "receive", handover: h, process: byId.get(h.toTaskId) })} />
                        <Act icon={X} label="Cancel" onClick={() => setAction({ kind: "cancel", handover: h })} />
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            {processTable}
          </TabsContent>

          <TabsContent value="history" className="mt-3">
            <History d={d} access={access} onReverse={(entry) => setAction({ kind: "reverse", entry })} />
          </TabsContent>
        </Tabs>
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-sm" data-quick-actions>
        <h3 className="mb-2 text-sm font-semibold">Quick Actions</h3>
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" className="bg-blue-600 hover:bg-blue-700" disabled={!access.entry || !cur || cur.status === "completed"} data-quick="entry"
            onClick={() => cur && setAction({ kind: "entry", process: cur })}><PencilLine className="mr-1.5 h-4 w-4" />Update Production</Button>
          <Button size="sm" variant="outline" data-quick="history" onClick={() => setTab("history")}><HistoryIcon className="mr-1.5 h-4 w-4" />View History</Button>
          <Button size="sm" variant="outline" disabled={!access.inspect || !cur || cur.status === "completed"} data-quick="inspect"
            onClick={() => cur && setAction({ kind: "inspect", process: cur })}><ClipboardCheck className="mr-1.5 h-4 w-4" />Record Inspection</Button>
          <Button size="sm" variant="outline" disabled title="Buyer approval and revisions come with Phase 2 (Sample Submission & Approval)." data-quick="revision">
            <RefreshCw className="mr-1.5 h-4 w-4" />Request Revision
          </Button>
          <Button size="sm" variant="outline" disabled title="Sample Submission & Approval comes with Phase 2." data-quick="submit" className="col-span-2">
            <Send className="mr-1.5 h-4 w-4" />Submit for Approval
          </Button>
        </div>
      </section>

      {action ? <ActionDialog flowId={flowId} d={d} action={action} onClose={() => setAction(null)} onDone={done} /> : null}
    </div>
  );
}

/** Overall progress (average of the processes' Good / Planned) and the process count per state. */
function ProgressDonut({ progress, counts }: { progress: number; counts: FlowDetail["overview"]["counts"] }) {
  const r = 52; const c = 2 * Math.PI * r; const v = Math.max(0, Math.min(1, progress));
  const legend: [string, number, string][] = [["Completed", counts.completed, "bg-emerald-500"], ["In Progress", counts.inProgress, "bg-blue-500"], ["Pending", counts.pending, "bg-slate-300 dark:bg-slate-600"]];
  if (counts.blocked) legend.push(["Blocked", counts.blocked, "bg-red-500"]);
  return (
    <div className="flex items-center gap-5" data-progress-donut>
      <div className="relative h-[128px] w-[128px] shrink-0">
        <svg viewBox="0 0 136 136" className="h-full w-full -rotate-90" aria-hidden>
          <circle cx="68" cy="68" r={r} fill="none" strokeWidth="14" className="stroke-muted" />
          <circle cx="68" cy="68" r={r} fill="none" strokeWidth="14" strokeLinecap="round" className="stroke-emerald-500" strokeDasharray={`${c * v} ${c}`} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-semibold tabular-nums">{pct(v * 100)}</span>
          <span className="text-center text-[11px] leading-tight text-muted-foreground">Overall<br />Progress</span>
        </div>
      </div>
      <ul className="min-w-0 flex-1 space-y-2 text-sm">
        {legend.map(([label, n, dot]) => (
          <li key={label} className="flex items-center gap-2 rounded-md border px-2 py-1"><span className={cn("h-2.5 w-2.5 rounded-full", dot)} /><span className="flex-1">{label}</span><span className="font-semibold tabular-nums">{n}</span></li>
        ))}
      </ul>
    </div>
  );
}

const NODE_STYLE: Record<ProcessState, { ring: string; icon: string; text: string; chip: string }> = {
  completed: { ring: "border-emerald-500 bg-emerald-500 text-white", icon: "text-white", text: "text-emerald-700 dark:text-emerald-300", chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  "in-progress": { ring: "border-blue-500 bg-blue-500 text-white ring-4 ring-blue-500/15", icon: "text-white", text: "text-blue-700 dark:text-blue-300", chip: "bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  blocked: { ring: "border-red-500 bg-red-500 text-white", icon: "text-white", text: "text-red-700 dark:text-red-300", chip: "bg-red-500/10 text-red-700 dark:text-red-300" },
  planned: { ring: "border-border bg-card", icon: "text-muted-foreground", text: "text-muted-foreground", chip: "bg-muted text-muted-foreground" },
};
/** One process of the vertical Production Flow: its state, date and good / planned quantity in its own unit. */
function FlowStep({ p, last, current, onOpen }: { p: ProcessView; last: boolean; current: boolean; onOpen: () => void }) {
  const s = NODE_STYLE[p.state];
  const Icon = p.state === "completed" ? Check : p.state === "blocked" ? XCircle : p.inspectionRequired && p.state === "planned" ? ShieldCheck : p.state === "in-progress" ? Cog : CircleDashed;
  const date = p.actualEnd ?? p.actualStart ?? null;
  return (
    <li className="relative flex items-start gap-3" data-node={p.itemNo} data-state={p.state}>
      {!last ? <span className="absolute left-[11px] top-6 h-[calc(100%-12px)] w-px bg-border" aria-hidden /> : null}
      <span className={cn("relative z-10 mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2", s.ring, current && p.state === "planned" && "ring-4 ring-blue-500/15")}>
        <Icon className={cn("h-3.5 w-3.5", s.icon)} />
      </span>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-muted/50"
        title={`Item ${p.itemNo}${p.previousItemNo != null ? ` (after ${p.previousItemNo})` : ""} · ${PROC_LABEL[p.state]}`}>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{p.itemNo}. {p.name}</span>
          <span className={cn("block text-[11px]", s.text)}>{PROC_LABEL[p.state]}{date ? ` • ${fmtDate(date)}` : p.state === "planned" ? ` • due ${fmtDate(p.plannedEnd)}` : ""}</span>
        </span>
        <span className={cn("shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums", s.chip)}>
          {p.state === "planned" && !p.good ? "Pending" : `${fmtQty(p.good)} / ${fmtQty(p.plannedQty)} ${p.unitCode ?? ""}`}
        </span>
      </button>
    </li>
  );
}

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return <><dt className="text-muted-foreground">{label}</dt><dd className="truncate font-medium">{value || "—"}</dd></>;
}

function Act({ icon: Icon, label, onClick, compact }: { icon: typeof Send; label: string; onClick: () => void; compact?: boolean }) {
  if (compact) {
    return <Button size="icon" variant="outline" className="h-7 w-7" onClick={onClick} data-action={label} title={ACT_TITLE[label] ?? label} aria-label={ACT_TITLE[label] ?? label}><Icon className="h-3.5 w-3.5" /></Button>;
  }
  return <Button size="sm" variant="outline" className="h-6 px-1.5 text-[11px]" onClick={onClick} data-action={label}><Icon className="mr-0.5 h-3 w-3" />{label}</Button>;
}
const ACT_TITLE: Record<string, string> = { Entry: "Daily production entry", Handover: "Hand over to the next process", QC: "Record inspection", Complete: "Complete process", Plan: "Unit / Planned Qty / QC", Reopen: "Reopen process" };

function History({ d, access, onReverse }: { d: FlowDetail; access: SampleProductionAccess; onReverse: (e: any) => void }) {
  const cell = "px-2 py-1 whitespace-nowrap";
  return (
    <Tabs defaultValue="entries" className="w-full">
      <TabsList className="h-auto flex-wrap">
        <TabsTrigger value="entries">Daily entries ({d.entries.length})</TabsTrigger>
        <TabsTrigger value="handovers">Handovers ({d.handovers.length})</TabsTrigger>
        <TabsTrigger value="inspections">Inspections ({d.inspections.length})</TabsTrigger>
        <TabsTrigger value="audit">Audit trail</TabsTrigger>
      </TabsList>
      <TabsContent value="entries">
        <HistoryTable heads={["Date", "Process", "Shift", "Input", "Good", "Rejected", "Rework", "Unit", "Team / Machine", "By", "Remarks", ""]} empty="No production recorded yet.">
          {d.entries.map((e) => (
            <tr key={e.id} className={cn("border-t", (e.reversed || e.reversalOf) && "text-muted-foreground")} data-entry={e.id}>
              <td className={cell}>{fmtDate(e.entryDate)}</td><td className={cell}>{e.process}</td><td className={cell}>{e.shift ?? "—"}</td>
              <td className={cn(cell, "tabular-nums")}>{fmtQty(e.inputQty)}</td><td className={cn(cell, "tabular-nums")}>{fmtQty(e.goodQty)}</td>
              <td className={cn(cell, "tabular-nums")}>{fmtQty(e.rejectedQty)}</td><td className={cn(cell, "tabular-nums")}>{fmtQty(e.reworkQty)}</td>
              <td className={cell}>{e.unitCode ?? "—"}</td><td className={cell}>{[e.team, e.machine].filter(Boolean).join(" · ") || "—"}</td>
              <td className={cell}>{e.createdByName ?? "—"}</td>
              <td className="px-2 py-1">{e.reversalOf ? `Correction: ${e.reason}` : e.reversed ? "Reversed" : e.remarks ?? ""}</td>
              <td className={cell}>{access.correct && !e.reversalOf && !e.reversed ? <Act icon={Undo2} label="Reverse" onClick={() => onReverse(e)} /> : null}</td>
            </tr>
          ))}
        </HistoryTable>
      </TabsContent>
      <TabsContent value="handovers">
        <HistoryTable heads={["Issued", "From → To", "Qty", "Status", "Received", "Accepted", "Rejected", "By", "Remarks"]} empty="No handovers yet.">
          {d.handovers.map((h) => (
            <tr key={h.id} className="border-t">
              <td className={cell}>{fmtDate(h.issuedOn)}</td><td className={cell}>{h.from} → {h.to}</td>
              <td className={cn(cell, "tabular-nums")}>{fmtQty(h.qty)} {h.fromUnitCode ?? ""}</td><td className={cell}>{h.status}</td>
              <td className={cn(cell, "tabular-nums")}>{h.receivedOn ? `${fmtQty(h.receivedQty)} ${h.toUnitCode ?? ""} · ${fmtDate(h.receivedOn)}` : "—"}</td>
              <td className={cn(cell, "tabular-nums")}>{fmtQty(h.acceptedQty)}</td><td className={cn(cell, "tabular-nums")}>{fmtQty(h.rejectedQty)}</td>
              <td className={cell}>{h.issuedByName ?? "—"}{h.receivedByName ? ` / ${h.receivedByName}` : ""}</td>
              <td className="px-2 py-1">{[h.remarks, h.receiveRemarks].filter(Boolean).join(" · ")}</td>
            </tr>
          ))}
        </HistoryTable>
      </TabsContent>
      <TabsContent value="inspections">
        <HistoryTable heads={["Date", "Process", "Result", "Inspector", "Defect", "Accepted", "Rejected", "Checklist", "Remarks"]} empty="No inspections yet.">
          {d.inspections.map((i) => (
            <tr key={i.id} className="border-t">
              <td className={cell}>{fmtDate(i.inspectedOn)}</td><td className={cell}>{i.process}</td>
              <td className={cn(cell, i.result === "pass" ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300")}>{i.result === "pass" ? "Pass" : "Fail"}</td>
              <td className={cell}>{i.inspector?.name ?? i.createdByName ?? "—"}</td>
              <td className="px-2 py-1">{[i.defectCategory, i.defectDescription].filter(Boolean).join(": ") || "—"}{i.reworkRequired ? " · rework" : ""}</td>
              <td className={cn(cell, "tabular-nums")}>{fmtQty(i.acceptedQty)}</td><td className={cn(cell, "tabular-nums")}>{fmtQty(i.rejectedQty)}</td>
              <td className="px-2 py-1">{Array.isArray(i.checklist) && i.checklist.length ? i.checklist.map((c: any) => `${c.ok ? "✓" : "✗"} ${c.item}`).join(", ") : "—"}</td>
              <td className="px-2 py-1">{i.remarks ?? ""}</td>
            </tr>
          ))}
        </HistoryTable>
      </TabsContent>
      <TabsContent value="audit">
        <HistoryTable heads={["When", "Who", "Action", "Process", "Details"]} empty="Nothing recorded yet.">
          {d.audit.map((a) => (
            <tr key={a.id} className="border-t">
              <td className={cell}>{new Date(a.at).toLocaleString()}</td><td className={cell}>{a.actor ?? "—"}</td><td className={cell}>{a.action}</td>
              <td className={cell}>{a.process ?? "—"}</td>
              <td className="max-w-[480px] truncate px-2 py-1 font-mono text-[10.5px]" title={JSON.stringify(a.details)}>{JSON.stringify(a.details)}</td>
            </tr>
          ))}
        </HistoryTable>
      </TabsContent>
    </Tabs>
  );
}
function HistoryTable({ heads, empty, children }: { heads: string[]; empty: string; children: ReactNode[] }) {
  return (
    <div className="max-h-[300px] overflow-auto rounded-lg border">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-muted/80 text-[10.5px] uppercase tracking-wide text-muted-foreground"><tr>{heads.map((h, i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 text-left font-medium">{h}</th>)}</tr></thead>
        <tbody>{children.length ? children : <tr><td colSpan={heads.length} className="px-2 py-6 text-center text-muted-foreground">{empty}</td></tr>}</tbody>
      </table>
    </div>
  );
}

// ── the action dialogs (one component, one form per action) ──
const TITLES: Record<ActionKind, string> = {
  plan: "Process plan", entry: "Daily production entry", handover: "Hand over to the next process", receive: "Receive handover",
  cancel: "Cancel handover", inspect: "Quality inspection", complete: "Complete process", reopen: "Reopen process", reverse: "Reverse entry",
};

function ActionDialog({ flowId, d, action, onClose, onDone }: { flowId: string; d: FlowDetail; action: Action; onClose: () => void; onDone: (d: FlowDetail) => void }) {
  const p = action.process;
  const [f, setF] = useState<Record<string, any>>(() => initial(action, d));
  const [checklist, setChecklist] = useState<{ item: string; ok: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [key] = useState(requestKey); // one key per dialog: a double click / retry records once
  const set = (k: string, v: any) => setF((x) => ({ ...x, [k]: v }));
  const followers = useMemo(() => (p ? d.processes.filter((x) => p.followers.includes(x.id)) : []), [d, p]);
  const sumOk = action.kind !== "entry" || Math.abs((+f.goodQty || 0) + (+f.rejectedQty || 0) + (+f.reworkQty || 0) - (+f.inputQty || 0)) < 0.0005;
  const short = action.kind === "complete" && p && p.plannedQty != null && p.good < p.plannedQty;

  const submit = async () => {
    setBusy(true);
    try {
      let r: FlowDetail;
      switch (action.kind) {
        case "plan": r = await sampleProductionApi.setPlan(flowId, p!.id, { unitId: f.unitId ?? null, plannedQty: f.plannedQty === "" ? null : f.plannedQty, inspectionRequired: !!f.inspectionRequired }); break;
        case "entry": r = await sampleProductionApi.addEntry(flowId, { requestKey: key, taskId: p!.id, entryDate: f.entryDate, shift: f.shift, inputQty: f.inputQty, goodQty: f.goodQty || 0, rejectedQty: f.rejectedQty || 0, reworkQty: f.reworkQty || 0, team: f.team, machine: f.machine, remarks: f.remarks }); break;
        case "handover": r = await sampleProductionApi.issueHandover(flowId, { requestKey: key, fromTaskId: p!.id, toTaskId: f.toTaskId, qty: f.qty, issuedOn: f.issuedOn, remarks: f.remarks }); break;
        case "receive": r = await sampleProductionApi.receiveHandover(flowId, action.handover.id, { receivedQty: f.receivedQty, rejectedQty: f.rejectedQty || 0, receivedOn: f.receivedOn, remarks: f.remarks }); break;
        case "cancel": r = await sampleProductionApi.cancelHandover(flowId, action.handover.id, f.reason); break;
        case "inspect": r = await sampleProductionApi.addInspection(flowId, { requestKey: key, taskId: p!.id, result: f.result, inspectedOn: f.inspectedOn, defectCategory: f.defectCategory, defectDescription: f.defectDescription, acceptedQty: f.acceptedQty, rejectedQty: f.rejectedQty, reworkRequired: !!f.reworkRequired, remarks: f.remarks, checklist: checklist.filter((c) => c.item.trim()) }); break;
        case "complete": r = await sampleProductionApi.complete(flowId, p!.id, { reason: f.reason, completedOn: f.completedOn }); break;
        case "reopen": r = await sampleProductionApi.reopen(flowId, p!.id, f.reason); break;
        case "reverse": r = await sampleProductionApi.reverseEntry(flowId, action.entry.id, f.reason); break;
      }
      toast.success("Saved");
      onDone(r);
    } catch (e: any) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const num = (k: string, label: string, extra?: ReactNode) => (
    <Field label={label}>
      <Input type="number" inputMode="decimal" min={0} step="0.001" className="h-8" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} name={k} aria-label={label} />
      {extra}
    </Field>
  );
  const date = (k: string, label: string) => <Field label={label}><Input type="date" className="h-8" max={d.today} value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} name={k} aria-label={label} /></Field>;
  const text = (k: string, label: string, area = false) => (
    <Field label={label} wide={area}>{area ? <Textarea rows={2} value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} name={k} aria-label={label} /> : <Input className="h-8" value={f[k] ?? ""} onChange={(e) => set(k, e.target.value)} name={k} aria-label={label} />}</Field>
  );
  const unit = p?.unitCode ?? "";

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-[560px]" data-action-dialog={action.kind}>
        <DialogHeader>
          <DialogTitle>{TITLES[action.kind]}</DialogTitle>
          <DialogDescription>
            {p ? `Item ${p.itemNo} · ${p.name}${p.unitCode ? ` · unit ${p.unitCode}` : ""}` : action.handover ? `${action.handover.from} → ${action.handover.to}` : action.entry ? `${action.entry.process} · ${fmtDate(action.entry.entryDate)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {action.kind === "plan" ? <>
            <div className="col-span-2">
              <MasterAutocompleteField label="Unit" masterKey="unit" displayValue={f.unitCode ?? ""}
                onSelect={(o) => { set("unitId", Number(o.id)); set("unitCode", o.code || o.name); }} onClear={() => { set("unitId", null); set("unitCode", ""); }} />
            </div>
            {num("plannedQty", "Planned Qty")}
            <label className="flex items-center gap-2 self-end pb-2 text-sm"><Checkbox checked={!!f.inspectionRequired} onCheckedChange={(v) => set("inspectionRequired", v === true)} />Inspection required</label>
          </> : null}

          {action.kind === "entry" ? <>
            {date("entryDate", "Production date")}
            {text("shift", "Shift")}
            {num("inputQty", `Input Qty${unit ? ` (${unit})` : ""}`, p && p.available != null ? <span className="text-[11px] text-muted-foreground">Available: {fmtQty(p.available)} {unit}</span> : null)}
            {num("goodQty", "Good Qty")}
            {num("rejectedQty", "Rejected Qty")}
            {num("reworkQty", "Rework Qty", <span className="text-[11px] text-muted-foreground">Returns to this process to be reprocessed.</span>)}
            {!sumOk ? <p className="col-span-2 text-xs text-red-700 dark:text-red-300" role="alert">Good + Rejected + Rework must equal the Input Qty.</p> : null}
            {text("team", "Team / operator")}
            {text("machine", "Machine")}
            {text("remarks", "Remarks", true)}
          </> : null}

          {action.kind === "handover" ? <>
            <Field label="To process">
              <Select value={f.toTaskId ?? ""} onValueChange={(v) => set("toTaskId", v)}>
                <SelectTrigger className="h-8" aria-label="To process"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{followers.map((x) => <SelectItem key={x.id} value={x.id}>Item {x.itemNo} · {x.name}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            {num("qty", `Qty${unit ? ` (${unit})` : ""}`, <span className="text-[11px] text-muted-foreground">Good output left: {fmtQty(p?.handoverable)} {unit}</span>)}
            {date("issuedOn", "Handover date")}
            {text("remarks", "Remarks", true)}
          </> : null}

          {action.kind === "receive" ? <>
            <p className="col-span-2 text-xs text-muted-foreground">Issued: <b>{fmtQty(action.handover.qty)} {action.handover.fromUnitCode ?? ""}</b>. Record what arrived in the receiving process&apos;s own unit{p?.unitCode ? ` (${p.unitCode})` : ""}.</p>
            {num("receivedQty", `Received Qty${p?.unitCode ? ` (${p.unitCode})` : ""}`)}
            {num("rejectedQty", "Rejected at receipt")}
            {date("receivedOn", "Receipt date")}
            {text("remarks", "Remarks", true)}
          </> : null}

          {action.kind === "inspect" ? <>
            <Field label="Result">
              <Select value={f.result ?? ""} onValueChange={(v) => set("result", v)}>
                <SelectTrigger className="h-8" aria-label="Result"><SelectValue placeholder="Pass / Fail" /></SelectTrigger>
                <SelectContent><SelectItem value="pass">Pass</SelectItem><SelectItem value="fail">Fail</SelectItem></SelectContent>
              </Select>
            </Field>
            {date("inspectedOn", "Inspection date")}
            {f.result === "fail" ? <>{text("defectCategory", "Defect category")}{text("defectDescription", "Defect description")}</> : null}
            {num("acceptedQty", "Accepted Qty")}
            {num("rejectedQty", "Rejected Qty")}
            <div className="col-span-2 space-y-1">
              <Label className="text-xs">Checklist</Label>
              {checklist.map((c, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Checkbox checked={c.ok} onCheckedChange={(v) => setChecklist((l) => l.map((x, j) => (j === i ? { ...x, ok: v === true } : x)))} aria-label={`Checklist item ${i + 1} OK`} />
                  <Input className="h-7 text-xs" value={c.item} onChange={(e) => setChecklist((l) => l.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)))} aria-label={`Checklist item ${i + 1}`} />
                  <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove checklist item ${i + 1}`} onClick={() => setChecklist((l) => l.filter((_, j) => j !== i))}><X className="h-3.5 w-3.5" /></Button>
                </div>
              ))}
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setChecklist((l) => [...l, { item: "", ok: true }])}>Add checklist item</Button>
            </div>
            <label className="col-span-2 flex items-center gap-2 text-sm"><Checkbox checked={!!f.reworkRequired} onCheckedChange={(v) => set("reworkRequired", v === true)} />Rework required</label>
            {text("remarks", "Remarks", true)}
          </> : null}

          {action.kind === "complete" ? <>
            <p className="col-span-2 text-xs text-muted-foreground">Good {fmtQty(p?.good)} of planned {fmtQty(p?.plannedQty)} {unit}.{short ? " This closes the process short: give a reason (the balance stays on record)." : ""}</p>
            {date("completedOn", "Completion date")}
            {short ? text("reason", "Reason for closing short", true) : null}
          </> : null}

          {action.kind === "reopen" || action.kind === "cancel" || action.kind === "reverse" ? text("reason", "Reason", true) : null}
          {action.kind === "reverse" ? <p className="col-span-2 text-xs text-muted-foreground">A correction entry with the opposite quantities is added; the original stays on record.</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy || !sumOk} data-submit>{busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function initial(a: Action, d: FlowDetail): Record<string, any> {
  const p = a.process;
  switch (a.kind) {
    case "plan": return { unitId: p?.unitId ?? null, unitCode: p?.unitCode ?? "", plannedQty: p?.plannedQty ?? "", inspectionRequired: p?.inspectionRequired ?? false };
    case "entry": return { entryDate: d.today };
    case "handover": {
      const only = p ? d.processes.filter((x) => p.followers.includes(x.id)) : [];
      return { issuedOn: d.today, toTaskId: only.length === 1 ? only[0].id : undefined, qty: p?.handoverable ?? "" };
    }
    case "receive": {
      const same = (a.handover?.fromUnitCode ?? "").toUpperCase() === (p?.unitCode ?? "").toUpperCase();
      return { receivedOn: d.today, receivedQty: same ? a.handover?.qty : "" };
    }
    case "inspect": return { inspectedOn: d.today };
    case "complete": return { completedOn: d.today };
    default: return {};
  }
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={cn("flex flex-col gap-1", wide && "col-span-2")}><Label className="text-xs">{label}</Label>{children}</div>;
}
