"use client";

// Sample Production Tracking → TNA Sheet (user decision 2026-12-14): the Production TNA Sheet's merch-tracker layout
// for samples. One row per sample (its active Sampling Flow), a column group per process (Target Start / Target End /
// Actual Start / Actual End / Status), then the sample's overall status, most days late, days to delivery. Read-only:
// every date and status comes from the flow (planned dates) and its production records (daily entries, QC,
// Complete) — nothing is filled in. Excel export: backend sample-production-export.service.ts tnaSheet().
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, Clock, FileSpreadsheet, Loader2, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import { TNA_STATUS_LABEL, TNA_STATUS_TONE, type TnaStatus } from "@/lib/production-tna/types";
import { sampleProductionApi, type ExportFilters, type SampleProductionAccess, type TnaResult, type TnaSample } from "@/lib/sample-production/api";
import { SAMPLE_OVERALL_LABEL, SAMPLE_OVERALL_TONE, processKeys, sampleOverall, sampleProcessText, sampleProcessTone, sampleSheetColumns } from "@/lib/sample-production/tna";
import { ReplanDialog, sampleReplanProps } from "@/components/production-tracking/replan-dialog";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "24-Jul-26", as on the workbook. */
const d = (iso: string | null | undefined) => {
  if (!iso) return "";
  const [y, m, day] = iso.slice(0, 10).split("-");
  return `${day}-${MONTHS[Number(m) - 1]}-${y.slice(2)}`;
};
const dayNo = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);
/** A process to watch: "delayed" (the server's flag — past its planned end, or finished late), "due" (not finished and its
 *  planned end is today or within the next 2 days). */
export function watchOf(p: { state: string; delayed: boolean; delayDays: number; plannedEnd: string | null }, today: string): "delayed" | "due" | null {
  if (p.delayed || (p.state !== "completed" && p.delayDays > 0)) return "delayed";
  if (p.state === "completed" || !p.plannedEnd) return null;
  const left = dayNo(p.plannedEnd) - dayNo(today);
  return left >= 0 && left <= 2 ? "due" : null;
}
const SUB = ["Target Start", "Target End", "Actual Start", "Actual End", "Status"];
export const SAMPLE_STATUS_FILTERS = [
  { value: "", label: "All statuses" }, { value: "not-started", label: "Not started" }, { value: "in-production", label: "In production" },
  { value: "completed", label: "Completed" }, { value: "blocked", label: "Blocked" }, { value: "delayed", label: "Delayed" },
];

/** Search + status filters and the server's TNA data for both sample TNA views. */
export function useSampleTna(reloadKey: number) {
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<TnaResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);
  const filters: ExportFilters = useMemo(() => ({ status: status || undefined, search: q || undefined }), [status, q]);
  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await sampleProductionApi.tna(filters)); setError(null); }
    catch (e: any) { setError(e?.message ?? "Couldn't load the samples"); }
    finally { setLoading(false); }
  }, [filters]);
  useEffect(() => { void load(); }, [load, reloadKey]);
  return { status, setStatus, search, setSearch, filters, data, loading, error, load, filtered: !!(status || q) };
}

export function SampleTnaFilters({ t, placeholder = "Sample no., customer, style…" }: { t: ReturnType<typeof useSampleTna>; placeholder?: string }) {
  return (
    <>
      <div className="relative w-64">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-8 pl-8 text-xs" placeholder={placeholder} value={t.search} onChange={(e) => t.setSearch(e.target.value)} aria-label="Search samples" />
      </div>
      <select className="h-8 rounded-md border bg-background px-2 text-xs" value={t.status} onChange={(e) => t.setStatus(e.target.value)} aria-label="Status">
        {SAMPLE_STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
      <Button size="sm" variant="outline" className="h-8" onClick={() => void t.load()} disabled={t.loading}><RefreshCw className={cn("mr-1 h-3.5 w-3.5", t.loading && "animate-spin")} />Refresh</Button>
    </>
  );
}

export function SampleTnaEmpty({ filtered }: { filtered: boolean }) {
  return (
    <div className="rounded-xl border border-dashed bg-card p-10 text-center">
      <p className="text-sm font-medium">{filtered ? "No sample matches these filters" : "No sample has an active Sampling Flow yet"}</p>
      <p className="mt-1 text-xs text-muted-foreground">Start a Sampling Flow on a Sample Card to track its processes here.</p>
    </div>
  );
}

export function SampleTnaSheet({ access, reloadKey, onOpenSample, onChanged }: {
  access: SampleProductionAccess;
  reloadKey: number;
  /** Opens the sample on the Dashboard tab. */
  onOpenSample: (flowId: string) => void;
  onChanged: () => void;
}) {
  const t = useSampleTna(reloadKey);
  const { data } = t;
  const [exporting, setExporting] = useState(false);
  const [replan, setReplan] = useState<TnaSample | null>(null);

  const cols = useMemo(() => (data ? sampleSheetColumns(data.samples) : []), [data]);
  const rows = useMemo(() => (data ? data.samples.map((s) => {
    const keys = processKeys(s.processes);
    return { s, st: sampleOverall(s.processes), cells: new Map(s.processes.map((p, i) => [keys[i], p])) };
  }) : []), [data]);
  const kpis = useMemo(() => {
    const n = (v: string) => rows.filter((r) => r.st === v).length;
    return [
      { label: "Total Samples", value: fmtQty(rows.length), tone: "" },
      { label: "Total Qty", value: fmtQty(rows.reduce((a, r) => a + (Number(r.s.sampleQuantity) || 0), 0)), tone: "" },
      { label: "Completed", value: n("ready"), tone: TNA_STATUS_TONE.completed.text },
      { label: "In Production", value: n("in-progress"), tone: TNA_STATUS_TONE["in-progress"].text },
      { label: "Overdue", value: n("overdue"), tone: TNA_STATUS_TONE.delayed.text, filter: "delayed" },
      { label: "Blocked", value: n("on-hold"), tone: TNA_STATUS_TONE["on-hold"].text },
    ];
  }, [rows]);

  const doExport = async () => {
    setExporting(true);
    try { await sampleProductionApi.exportTnaSheet(t.filters); toast.success("TNA Sheet exported"); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't export the TNA Sheet"); }
    finally { setExporting(false); }
  };

  const th = "border-b border-r border-white/15 bg-[#1F2D4A] px-2 py-1.5 text-center text-[10.5px] font-semibold uppercase leading-tight text-white";
  // Frozen columns (#, Sample No., Colorway): fixed widths, each offset = the widths before it.
  const FROZEN = [36, 128, 120];
  const sticky = (i: number) => { const w = FROZEN[i]; return { position: "sticky" as const, left: FROZEN.slice(0, i).reduce((a, b) => a + b, 0), zIndex: 2, width: w, minWidth: w, maxWidth: w }; };
  const td = "border-b border-r px-2 py-1.5 align-middle";
  return (
    <div className="space-y-3" data-sample-tna-sheet>
      <div className="flex flex-wrap items-center gap-2">
        <SampleTnaFilters t={t} />
        <div className="flex-1" />
        <Button size="sm" variant="outline" className="h-8" onClick={() => void doExport()} disabled={exporting || !data?.samples.length} data-sample-tna-export>
          {exporting ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1 h-3.5 w-3.5" />}Export Excel
        </Button>
      </div>

      {data && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {kpis.map((k) => {
            const f = (k as { filter?: string }).filter;
            const on = !!f && t.status === f;
            const body = <><div className="text-[11px] uppercase tracking-wide text-muted-foreground">{k.label}</div><div className={cn("text-lg font-semibold tabular-nums", k.tone)}>{k.value}</div></>;
            return f ? (
              <button key={k.label} type="button" onClick={() => t.setStatus(on ? "" : f)} title={on ? "Show every sample" : "Show only samples with a delayed process"} data-kpi-filter={f}
                className={cn("rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:border-red-300", on && "border-red-400 ring-1 ring-red-300")}>{body}</button>
            ) : <div key={k.label} className="rounded-lg border bg-card px-3 py-2">{body}</div>;
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground" aria-label="Legend">
        <span className="font-medium text-foreground/80">Legend:</span>
        {(["completed", "in-progress", "delayed", "on-hold", "not-started"] as TnaStatus[]).map((s) => (
          <span key={s} className={cn("rounded px-1.5 py-0.5", TNA_STATUS_TONE[s].soft, TNA_STATUS_TONE[s].text)}>{s === "on-hold" ? "Blocked (QC failed)" : TNA_STATUS_LABEL[s]}</span>
        ))}
        <span className="rounded bg-red-600 px-1.5 py-0.5 font-medium text-white">⚠ Past planned end</span>
        <span className="rounded bg-amber-200/70 px-1.5 py-0.5 text-amber-900">Due in ≤ 2 days</span>
        <span>· (+N d) = days late · click a sample to open it</span>
      </div>

      {t.error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{t.error}</span>
          <Button size="sm" variant="outline" onClick={() => void t.load()}>Retry</Button>
        </div>
      )}
      {t.loading && !data && <Skeleton className="h-72 w-full" />}
      {data?.truncated && <p className="text-xs text-amber-700">Showing the first 300 samples — narrow the search to see others.</p>}
      {data && !data.samples.length && !t.loading && <SampleTnaEmpty filtered={t.filtered} />}

      {data && data.samples.length > 0 && (
        <div className={cn("max-h-[70vh] overflow-auto rounded-lg border bg-background", t.loading && "opacity-60")} data-sample-sheet-grid>
          <table className="border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-10">
              <tr>
                <th colSpan={9} className={th}>Sample</th>
                {cols.map((c) => <th key={c.key} colSpan={SUB.length} className={th} data-sheet-process={c.title}>{c.title}</th>)}
                <th colSpan={4} className={th}>Overall</th>
              </tr>
              <tr>
                {["#", "Sample No.", "Colorway", "Customer", "Style", "Sample Type", "Qty", "Start", "Delivery"].map((h, i) => (
                  <th key={h} className={cn(th, "bg-[#2B3B5C] normal-case")} style={i < 3 ? { ...sticky(i), zIndex: 3 } : undefined}>{h}</th>
                ))}
                {cols.flatMap((c) => SUB.map((s) => <th key={`${c.key}-${s}`} className={cn(th, "min-w-[74px] bg-[#2B3B5C] normal-case", s === "Status" && "min-w-[130px]")}>{s}</th>))}
                {["Sample Status", "Dev (days)", "Days to Del.", ""].map((h, i) => <th key={i} className={cn(th, "bg-[#2B3B5C] normal-case")}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, st, cells }, i) => {
                const dev = Math.max(0, ...s.processes.map((p) => p.delayDays ?? 0));
                const toDel = s.deliveryDate ? dayNo(s.deliveryDate) - dayNo(data.today) : null;
                const watch = s.processes.map((p) => watchOf(p, data.today));
                const rowWatch = watch.includes("delayed") ? "delayed" : watch.includes("due") ? "due" : null;
                const frozenBg = rowWatch === "delayed" ? "bg-red-50 dark:bg-red-950/40" : rowWatch === "due" ? "bg-amber-50 dark:bg-amber-950/30" : "bg-background";
                return (
                  <tr key={s.flowId} className="hover:[&>td]:brightness-[.97]" data-sheet-sample={s.sampleNumber} data-row-watch={rowWatch ?? undefined}>
                    <td className={cn(td, frozenBg, "text-center text-muted-foreground", rowWatch === "delayed" && "border-l-4 border-l-red-500", rowWatch === "due" && "border-l-4 border-l-amber-400")} style={sticky(0)}>{i + 1}</td>
                    <td className={cn(td, "truncate whitespace-nowrap font-semibold", frozenBg, rowWatch === "delayed" && "text-red-700 dark:text-red-300")} style={sticky(1)}>
                      <button type="button" className="truncate hover:underline" onClick={() => onOpenSample(s.flowId)} title={`Open ${s.sampleNumber} (flow v${s.version})`}>{s.sampleNumber}</button>
                    </td>
                    <td className={cn(td, "truncate whitespace-nowrap", frozenBg)} style={sticky(2)} title={s.colorway ?? undefined}>{s.colorway ?? "—"}</td>
                    <td className={cn(td, "max-w-[140px] truncate")} title={s.customer ?? undefined}>{s.customer ?? ""}</td>
                    <td className={cn(td, "whitespace-nowrap")}>{s.style ?? ""}</td>
                    <td className={cn(td, "whitespace-nowrap")}>{s.sampleType ?? ""}</td>
                    <td className={cn(td, "text-right tabular-nums")}>{fmtQty(s.sampleQuantity)}</td>
                    <td className={cn(td, "whitespace-nowrap tabular-nums")}>{d(s.startDate)}</td>
                    <td className={cn(td, "whitespace-nowrap tabular-nums")}>{d(s.deliveryDate)}</td>
                    {cols.map((c) => {
                      const p = cells.get(c.key);
                      if (!p) return SUB.map((x) => <td key={`${c.key}-${x}`} className={cn(td, "bg-muted/20")} />);
                      const tone = sampleProcessTone(p);
                      const late = !!p.actualEnd && !!p.plannedEnd && p.actualEnd > p.plannedEnd;
                      const w = watchOf(p, data.today);
                      const open = w === "delayed" && p.state !== "completed"; // still running / not started past its end
                      const group = w === "delayed" ? "bg-red-50 dark:bg-red-950/40" : w === "due" ? "bg-amber-50/70 dark:bg-amber-950/20" : "";
                      const left = p.plannedEnd ? dayNo(p.plannedEnd) - dayNo(data.today) : null;
                      return [
                        <td key="ts" className={cn(td, "whitespace-nowrap tabular-nums text-muted-foreground", group, w === "delayed" && "border-l-2 border-l-red-400")}>{d(p.plannedStart)}</td>,
                        <td key="te" className={cn(td, "whitespace-nowrap tabular-nums font-medium", group, open && "font-bold text-red-700 dark:text-red-300", w === "due" && "font-semibold text-amber-800 dark:text-amber-300")}
                          title={open ? `Planned end passed ${p.delayDays} day(s) ago` : w === "due" ? (left === 0 ? "Due today" : `Due in ${left} day(s)`) : undefined} data-target-end={w ?? undefined}>
                          {d(p.plannedEnd)}
                          {w === "due" && <span className="ml-1 inline-flex items-center gap-0.5 rounded bg-amber-200/70 px-1 text-[9.5px] font-semibold uppercase text-amber-900"><Clock className="h-2.5 w-2.5" />{left === 0 ? "today" : `${left}d`}</span>}
                        </td>,
                        <td key="as" className={cn(td, "whitespace-nowrap tabular-nums", group)}>{d(p.actualStart)}</td>,
                        <td key="ae" className={cn(td, "whitespace-nowrap tabular-nums", group, late && "font-semibold text-red-600")}>{d(p.actualEnd)}</td>,
                        <td key="st" className={cn(td, "whitespace-nowrap font-semibold",
                          open ? "bg-red-600 text-white dark:bg-red-700" : cn(TNA_STATUS_TONE[tone].soft, TNA_STATUS_TONE[tone].text))}
                          title={[`${p.itemNo}. ${p.name}`, p.department, `Good ${fmtQty(p.good)} of ${fmtQty(p.plannedQty)}${p.unitCode ? ` ${p.unitCode}` : ""}`, p.closeReason ? `Closed short: ${p.closeReason}` : null].filter(Boolean).join(" · ")}
                          data-sheet-cell={`${s.sampleNumber}|${p.name}`}>
                          {open && <AlertTriangle className="mr-1 inline h-3.5 w-3.5 -translate-y-px" />}{sampleProcessText(p)}
                        </td>,
                      ];
                    })}
                    <td className={cn(td, "whitespace-nowrap font-semibold", TNA_STATUS_TONE[SAMPLE_OVERALL_TONE[st]].text)} data-sheet-overall>{SAMPLE_OVERALL_LABEL[st]}</td>
                    <td className={cn(td, "text-center tabular-nums", dev > 0 ? "font-semibold text-red-600" : "text-muted-foreground")}>{dev > 0 ? dev : "—"}</td>
                    <td className={cn(td, "text-center tabular-nums", toDel != null && toDel < 0 && st !== "ready" && "font-semibold text-red-600")}>{toDel ?? "—"}</td>
                    <td className={cn(td, "whitespace-nowrap")}>
                      {st !== "ready" && (
                        <Button size="sm" variant="ghost" className={cn("h-6 px-1.5 text-[11px]", dev > 0 && "text-amber-700")} onClick={() => setReplan(s)} data-sheet-replan={s.sampleNumber}>
                          <CalendarClock className="mr-1 h-3 w-3" />Re-plan
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.samples.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          Target = the Sampling Flow&apos;s planned dates · Actual = first daily entry to Complete · Dev = most days late · durations in working days · as of {fmtDate(data.today)}
        </p>
      )}

      {replan && (
        <ReplanDialog open onOpenChange={(o) => !o && setReplan(null)} {...sampleReplanProps(replan.flowId, replan.sampleNumber)} canApply={access.plan}
          onApplied={() => { void t.load(); onChanged(); }} />
      )}
    </div>
  );
}
