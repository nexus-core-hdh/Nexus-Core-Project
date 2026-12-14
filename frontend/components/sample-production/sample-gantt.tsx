"use client";

// Sample Production Tracking → Gantt Chart (user decision 2026-12-14): the Production TNA Gantt for samples. One
// summary row per sample (its active Sampling Flow) and one row per process under it. Each process shows its planned
// bar (the flow's planned dates) and, under it, its actual bar (first daily entry → Complete; still running = up to
// today, striped). Days past the planned end are hatched red; the diamond is the flow's Delivery date. Nothing is
// invented: a process with nothing recorded has no actual bar. Re-plan opens the preview / confirm dialog.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Crosshair, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import { TNA_STATUS_TONE, type TnaStatus } from "@/lib/production-tna/types";
import type { SampleProductionAccess, TnaProcess, TnaSample } from "@/lib/sample-production/api";
import { SAMPLE_OVERALL_LABEL, SAMPLE_OVERALL_TONE, sampleOverall, sampleProcessText, sampleProcessTone } from "@/lib/sample-production/tna";
import { ReplanDialog, sampleReplanProps } from "@/components/production-tracking/replan-dialog";
import { SampleTnaEmpty, SampleTnaFilters, useSampleTna, watchOf } from "./sample-tna-sheet";

// ── Calendar-day arithmetic on ISO dates (UTC day numbers: never shifted by the browser's timezone) ──
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const dn = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
const dateOf = (n: number) => new Date(n * DAY);

type Zoom = "day" | "week" | "month";
const PX: Record<Zoom, number> = { day: 32, week: 14, month: 5 };
const ZOOM_LABEL: Record<Zoom, string> = { day: "Days", week: "Weeks", month: "Months" };
const LEFT = 400;
const ROW_SAMPLE = 44;
const ROW_LINE = 36;
const STRIPES = "repeating-linear-gradient(45deg, rgba(255,255,255,.4) 0 4px, transparent 4px 8px)";
const HATCH = "repeating-linear-gradient(45deg, rgb(239 68 68 / .55) 0 3px, rgb(239 68 68 / .15) 3px 7px)";
const STATE_LABEL: Record<TnaStatus, string> = { completed: "Completed", "in-progress": "In Progress", delayed: "Delayed", "on-hold": "Blocked", "not-started": "Not Started" };

function lineBars(p: TnaProcess, today: number) {
  const ps = p.plannedStart ? dn(p.plannedStart) : null;
  const pe = p.plannedEnd ? dn(p.plannedEnd) : null;
  const as = p.actualStart ? dn(p.actualStart) : null;
  const done = p.state === "completed";
  const ongoing = as != null && !done;
  const ae = done && p.actualEnd ? dn(p.actualEnd) : ongoing ? Math.max(as!, today) : null;
  const lateTo = done ? (p.actualEnd ? dn(p.actualEnd) : null) : today;
  const overdue = pe != null && lateTo != null && lateTo > pe && (p.delayed || p.state === "blocked" || done) ? { from: pe + 1, to: lateTo } : null;
  return { ps, pe, as, ae, ongoing, overdue };
}

function sampleSpan(s: TnaSample, today: number) {
  const ps = s.processes.flatMap((p) => (p.plannedStart ? [dn(p.plannedStart)] : []));
  const pe = s.processes.flatMap((p) => (p.plannedEnd ? [dn(p.plannedEnd)] : []));
  const as = s.processes.flatMap((p) => (p.actualStart ? [dn(p.actualStart)] : []));
  const ae = s.processes.flatMap((p) => (p.state === "completed" && p.actualEnd ? [dn(p.actualEnd)] : p.actualStart ? [Math.max(dn(p.actualStart), today)] : []));
  return {
    ps: ps.length ? Math.min(...ps) : s.startDate ? dn(s.startDate) : today,
    pe: pe.length ? Math.max(...pe) : null,
    as: as.length ? Math.min(...as) : null,
    ae: ae.length ? Math.max(...ae) : null,
    delivery: s.deliveryDate ? dn(s.deliveryDate) : null,
  };
}

type Hover = { x: number; y: number; sample: TnaSample; p: TnaProcess | null };

export function SampleGantt({ access, reloadKey, onOpenSample, onChanged }: {
  access: SampleProductionAccess;
  reloadKey: number;
  onOpenSample: (flowId: string) => void;
  onChanged: () => void;
}) {
  const t = useSampleTna(reloadKey);
  const { data } = t;
  const [zoom, setZoom] = useState<Zoom>("day");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<Hover | null>(null);
  const [replan, setReplan] = useState<TnaSample | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const today = data ? dn(data.today) : dn(new Date().toISOString());
  const px = PX[zoom];
  const working = useMemo(() => new Set(data?.workingDays?.length ? data.workingDays : [1, 2, 3, 4, 5, 6]), [data]);

  const range = useMemo(() => {
    if (!data?.samples.length) return null;
    const all: number[] = [today];
    for (const s of data.samples) {
      const sp = sampleSpan(s, today);
      all.push(sp.ps);
      for (const v of [sp.pe, sp.as, sp.ae, sp.delivery]) if (v != null) all.push(v);
    }
    const from = Math.min(...all) - 3;
    const to = Math.max(...all) + 6;
    return { from, to, days: to - from + 1 };
  }, [data, today]);

  const x = (n: number) => (range ? (n - range.from) * px : 0);
  const w = (a: number, b: number) => (b - a + 1) * px;
  const width = range ? range.days * px : 0;

  const months = useMemo(() => {
    if (!range) return [];
    const out: { key: string; from: number; days: number; label: string }[] = [];
    for (let n = range.from; n <= range.to; n++) {
      const d = dateOf(n);
      const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
      const last = out[out.length - 1];
      if (last?.key === key) last.days++;
      else out.push({ key, from: n, days: 1, label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` });
    }
    return out;
  }, [range]);
  const ticks = useMemo(() => {
    if (!range) return [];
    const out: { n: number; label: string; sub?: string }[] = [];
    for (let n = range.from; n <= range.to; n++) {
      const d = dateOf(n);
      if (zoom === "day") out.push({ n, label: String(d.getUTCDate()), sub: WEEKDAY[d.getUTCDay()] });
      else if (d.getUTCDay() === 1) out.push({ n, label: zoom === "week" ? `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]}` : String(d.getUTCDate()) });
    }
    return out;
  }, [range, zoom]);
  const offDays = useMemo(() => {
    if (!range) return [];
    const out: number[] = [];
    for (let n = range.from; n <= range.to; n++) if (!working.has(dateOf(n).getUTCDay())) out.push(n);
    return out;
  }, [range, working]);

  const scrollToToday = useCallback(() => {
    const el = scroller.current;
    if (!el || !range) return;
    el.scrollLeft = Math.max(0, x(today) - (el.clientWidth - LEFT) / 2);
  }, [range, today, px]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { scrollToToday(); }, [scrollToToday, data]);

  const toggle = (id: string) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allCollapsed = !!data?.samples.length && data.samples.every((s) => collapsed.has(s.flowId));
  const onHover = (e: React.MouseEvent, sample: TnaSample, p: TnaProcess | null) => setHover({ x: e.clientX, y: e.clientY, sample, p });

  return (
    <div className="space-y-3" data-sample-gantt>
      <div className="flex flex-wrap items-center gap-2">
        <SampleTnaFilters t={t} />
        <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs" role="radiogroup" aria-label="Zoom">
          {(Object.keys(PX) as Zoom[]).map((z) => (
            <button key={z} type="button" role="radio" aria-checked={zoom === z} onClick={() => setZoom(z)}
              className={cn("rounded-md px-2.5 py-1 font-medium transition-colors", zoom === z ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {ZOOM_LABEL[z]}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" className="h-8" onClick={scrollToToday} disabled={!range}><Crosshair className="mr-1 h-3.5 w-3.5" />Today</Button>
        <Button size="sm" variant="outline" className="h-8" disabled={!data?.samples.length}
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(data!.samples.map((s) => s.flowId)))}>
          {allCollapsed ? <><ChevronsUpDown className="mr-1 h-3.5 w-3.5" />Expand all</> : <><ChevronsDownUp className="mr-1 h-3.5 w-3.5" />Collapse all</>}
        </Button>
      </div>

      <Legend />

      {t.error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{t.error}</span>
          <Button size="sm" variant="outline" onClick={() => void t.load()}>Retry</Button>
        </div>
      )}
      {t.loading && !data && <Skeleton className="h-80 w-full" />}
      {data?.truncated && <p className="text-xs text-amber-700">Showing the first 300 samples — narrow the search to see others.</p>}
      {data && !data.samples.length && !t.loading && <SampleTnaEmpty filtered={t.filtered} />}

      {data && range && data.samples.length > 0 && (
        <div ref={scroller} className={cn("relative max-h-[70vh] overflow-auto rounded-lg border bg-background", t.loading && "opacity-60")}
          onMouseLeave={() => setHover(null)} data-gantt-scroll>
          <div className="relative text-xs" style={{ width: LEFT + width }}>
            <div className="sticky top-0 z-30 flex border-b bg-muted/80 backdrop-blur">
              <div className="sticky left-0 z-40 flex shrink-0 items-end border-r bg-muted px-3 pb-1.5 text-[11px] font-semibold text-foreground/80" style={{ width: LEFT, height: 48 }}>
                <span className="flex-1">Sample / Process</span>
                <span className="w-16 text-center" title="Planned / actual duration (working days)">Dur. P / A</span>
                <span className="w-24 text-right">Status</span>
              </div>
              <div className="relative" style={{ width, height: 48 }}>
                {months.map((m) => (
                  <div key={m.key} className="absolute top-0 h-6 truncate border-l px-1.5 pt-1 text-[11px] font-semibold" style={{ left: x(m.from), width: w(m.from, m.from + m.days - 1) }}>
                    {m.days * px >= 48 ? m.label : ""}
                  </div>
                ))}
                {ticks.map((tk) => (
                  <div key={tk.n} className={cn("absolute top-6 flex h-6 flex-col items-center justify-center border-l text-[10px] leading-none tabular-nums",
                    zoom !== "day" && "items-start pl-1", !working.has(dateOf(tk.n).getUTCDay()) && "text-muted-foreground/60", tk.n === today && "font-bold text-red-600")}
                    style={{ left: x(tk.n), width: zoom === "day" ? px : 7 * px }}>
                    <span>{tk.label}</span>{tk.sub && <span className="mt-0.5 text-[9px] text-muted-foreground">{tk.sub}</span>}
                  </div>
                ))}
                <div className="absolute bottom-0 z-10 -translate-x-1/2 rounded-t bg-red-600 px-1 text-[9px] font-semibold text-white" style={{ left: x(today) + px / 2 }}>Today</div>
              </div>
            </div>

            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0" style={{ left: LEFT, width }} aria-hidden>
                {offDays.map((n) => <div key={n} className="absolute inset-y-0 bg-muted/60" style={{ left: x(n), width: px }} />)}
                {months.map((m) => <div key={m.key} className="absolute inset-y-0 border-l border-border/70" style={{ left: x(m.from) }} />)}
                <div className="absolute inset-y-0 z-20 w-0.5 bg-red-600/80" style={{ left: x(today) + px / 2 - 1 }} data-today-line />
              </div>

              {data.samples.map((s) => {
                const open = !collapsed.has(s.flowId);
                const sp = sampleSpan(s, today);
                const overall = sampleOverall(s.processes);
                const tone = SAMPLE_OVERALL_TONE[overall];
                const lateForDelivery = sp.delivery != null && sp.pe != null && sp.pe >= sp.delivery;
                const done = s.processes.filter((p) => p.state === "completed").length;
                return (
                  <div key={s.flowId} data-gantt-sample={s.sampleNumber}>
                    <div className="flex border-b bg-muted/30" style={{ height: ROW_SAMPLE }}>
                      <div className="sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r bg-muted px-2" style={{ width: LEFT }}>
                        <button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground" onClick={() => toggle(s.flowId)}
                          aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${s.sampleNumber}`}>
                          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <button type="button" className="truncate text-[13px] font-semibold hover:underline" onClick={() => onOpenSample(s.flowId)} title="Open on the Dashboard">{s.sampleNumber}</button>
                            <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                            {overall !== "ready" && (
                              <button type="button" className={cn("inline-flex items-center gap-0.5 rounded px-1 text-[10.5px] hover:bg-background", overall === "overdue" ? "text-amber-700" : "text-muted-foreground")}
                                onClick={() => setReplan(s)} title="Re-plan following processes (preview first)" data-gantt-replan={s.sampleNumber}>
                                <CalendarClock className="h-3 w-3" />Re-plan
                              </button>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">{[s.colorway, s.customer, s.style, `v${s.version}`].filter(Boolean).join(" · ")}</div>
                        </div>
                        <span className="w-16 text-center text-[11px] text-muted-foreground tabular-nums">{done}/{s.processes.length}</span>
                        <span className={cn("w-24 text-right text-[11px] font-semibold", TNA_STATUS_TONE[tone].text)} title={SAMPLE_OVERALL_LABEL[overall]}>{Math.round(s.progress)}%</span>
                      </div>
                      <div className="relative" style={{ width }} onMouseMove={(e) => onHover(e, s, null)}>
                        {sp.pe != null && (
                          <div className="absolute top-[10px] h-[14px] overflow-hidden rounded-sm bg-foreground/15 ring-1 ring-foreground/25" style={{ left: x(sp.ps), width: w(sp.ps, sp.pe) }} data-bar="sample-planned">
                            <div className={cn("h-full", TNA_STATUS_TONE[tone].bar)} style={{ width: `${Math.max(0, Math.min(100, s.progress))}%` }} />
                          </div>
                        )}
                        {sp.as != null && sp.ae != null && (
                          <div className={cn("absolute top-[28px] h-[5px] rounded-full opacity-70", TNA_STATUS_TONE[tone].bar)} style={{ left: x(sp.as), width: w(sp.as, sp.ae) }} data-bar="sample-actual" />
                        )}
                        {sp.delivery != null && (
                          <div className={cn("absolute top-[11px] z-10 h-3 w-3 -translate-x-1/2 rotate-45 rounded-[2px] ring-2 ring-background", lateForDelivery ? "bg-red-600" : "bg-foreground")}
                            style={{ left: x(sp.delivery) + px / 2 }} data-delivery title={`Delivery ${fmtDate(s.deliveryDate)}`} />
                        )}
                      </div>
                    </div>

                    {open && s.processes.map((p) => {
                      const b = lineBars(p, today);
                      const pt = sampleProcessTone(p);
                      const wt = watchOf(p, data.today);
                      return (
                        <div key={p.id} className={cn("flex border-b hover:bg-muted/20", wt === "delayed" && p.state !== "completed" && "bg-red-50/60 dark:bg-red-950/20")} style={{ height: ROW_LINE }} data-gantt-line={p.name} data-row-watch={wt ?? undefined}>
                          <div className={cn("sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r pl-8 pr-2",
                            wt === "delayed" && p.state !== "completed" ? "border-l-4 border-l-red-500 bg-red-50 dark:bg-red-950/40" : wt === "due" ? "border-l-4 border-l-amber-400 bg-amber-50 dark:bg-amber-950/30" : "bg-background")} style={{ width: LEFT }}>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">{p.itemNo}. {p.processCode ? `${p.processCode} ` : ""}{p.name}</div>
                              {p.department && <div className="truncate text-[10px] text-muted-foreground">{p.department}</div>}
                            </div>
                            <span className="w-16 text-center tabular-nums">
                              {p.plannedDuration ?? "—"} / <span className={cn(p.actualDuration != null && p.plannedDuration != null && p.actualDuration > p.plannedDuration && "font-semibold text-red-600")}>{p.actualDuration ?? "—"}</span>
                            </span>
                            <span className="flex w-24 items-center justify-end gap-1">
                              <span className={cn("h-2 w-2 rounded-full", TNA_STATUS_TONE[pt].dot)} />
                              <span className={cn("text-[11px]", TNA_STATUS_TONE[pt].text)}>{STATE_LABEL[pt]}</span>
                            </span>
                          </div>
                          <div className="relative" style={{ width }} onMouseMove={(e) => onHover(e, s, p)}>
                            {b.ps != null && b.pe != null && (
                              <div className="absolute top-[7px] h-[10px] rounded-sm bg-slate-300 ring-1 ring-slate-400/70 dark:bg-slate-600 dark:ring-slate-500" style={{ left: x(b.ps), width: w(b.ps, b.pe) }} data-bar="planned" />
                            )}
                            {b.overdue && (
                              <div className="absolute top-[7px] h-[10px] rounded-sm" style={{ left: x(b.overdue.from), width: w(b.overdue.from, b.overdue.to), backgroundImage: HATCH }} data-bar="overdue" />
                            )}
                            {b.as != null && b.ae != null && (
                              <div className={cn("absolute top-[19px] h-[10px] rounded-sm", TNA_STATUS_TONE[pt].bar)}
                                style={{ left: x(b.as), width: w(b.as, b.ae), backgroundImage: b.ongoing ? STRIPES : undefined }} data-bar="actual" />
                            )}
                            {(b.pe != null || b.ae != null) && (
                              <span className="absolute top-[10px] whitespace-nowrap pl-1 text-[10px] font-medium tabular-nums text-muted-foreground"
                                style={{ left: x(Math.max(b.pe ?? -Infinity, b.ae ?? -Infinity, b.overdue?.to ?? -Infinity)) + px }}>
                                {Math.round(p.completion)}%
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {data && data.samples.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          Planned = the Sampling Flow&apos;s planned dates · Actual = first daily entry to Complete · durations in working days · shaded days are non-working · as of {fmtDate(data.today)}
        </p>
      )}

      {hover && <HoverCard hover={hover} />}
      {replan && (
        <ReplanDialog open onOpenChange={(o) => !o && setReplan(null)} {...sampleReplanProps(replan.flowId, replan.sampleNumber)} canApply={access.plan}
          onApplied={() => { void t.load(); onChanged(); }} />
      )}
    </div>
  );
}

function Legend() {
  const item = "inline-flex items-center gap-1.5";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground" aria-label="Legend">
      <span className={item}><span className="h-2.5 w-6 rounded-sm bg-slate-300 ring-1 ring-slate-400/70 dark:bg-slate-600" />Planned</span>
      {(["completed", "in-progress", "delayed", "on-hold"] as TnaStatus[]).map((s) => (
        <span key={s} className={item}><span className={cn("h-2.5 w-6 rounded-sm", TNA_STATUS_TONE[s].bar)} />Actual · {STATE_LABEL[s]}</span>
      ))}
      <span className={item}><span className="h-2.5 w-6 rounded-sm bg-blue-500" style={{ backgroundImage: STRIPES }} />Still running</span>
      <span className={item}><span className="h-2.5 w-6 rounded-sm" style={{ backgroundImage: HATCH }} />Past planned end</span>
      <span className={item}><span className="h-2.5 w-2.5 rotate-45 rounded-[2px] bg-foreground" />Delivery date</span>
      <span className={item}><span className="h-3 w-0.5 bg-red-600" />Today</span>
    </div>
  );
}

function HoverCard({ hover }: { hover: Hover }) {
  const { sample: s, p } = hover;
  const W = 300;
  const left = Math.min(hover.x + 16, (typeof window !== "undefined" ? window.innerWidth : 1600) - W - 8);
  const top = Math.min(hover.y + 16, (typeof window !== "undefined" ? window.innerHeight : 900) - 260);
  const row = (k: string, v: React.ReactNode) => (<><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></>);
  return (
    <div className="pointer-events-none fixed z-50 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-lg" style={{ left, top, width: W }} role="tooltip" data-gantt-hover>
      {p ? (
        <>
          <div className="mb-1 font-semibold">{p.itemNo}. {p.processCode ? `${p.processCode} ` : ""}{p.name}</div>
          <div className="mb-1 truncate text-[11px] text-muted-foreground">{s.sampleNumber}{p.department ? ` · ${p.department}` : ""}</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {row("Status", sampleProcessText(p))}
            {p.previousItemNo != null && row("After item", p.previousItemNo)}
            {row("Planned", `${fmtDate(p.plannedStart)} → ${fmtDate(p.plannedEnd)}`)}
            {row("Actual", `${fmtDate(p.actualStart)} → ${p.state === "completed" ? fmtDate(p.actualEnd) : "—"}`)}
            {row("Duration (P / A)", `${p.plannedDuration ?? "—"} / ${p.actualDuration ?? "—"} days`)}
            {row("Delay", p.delayDays ? <span className="font-semibold text-red-600">{p.delayDays} days</span> : "—")}
            {row("Good", `${fmtQty(p.good)} of ${fmtQty(p.plannedQty)}${p.unitCode ? ` ${p.unitCode}` : ""}`)}
            {(p.inspectionRequired || p.latestInspection) && row("QC", p.latestInspection === "pass" ? "Passed" : p.latestInspection === "fail" ? "Failed" : "Required")}
          </dl>
          {p.closeReason && <p className="mt-1.5 text-[11px] text-amber-700">Closed short: {p.closeReason}</p>}
        </>
      ) : (
        <>
          <div className="mb-1 font-semibold">{s.sampleNumber}</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {row("Customer", s.customer ?? "—")}
            {row("Style", s.style ?? "—")}
            {row("Colorway", s.colorway ?? "—")}
            {row("Sample Type", s.sampleType ?? "—")}
            {row("Qty", fmtQty(s.sampleQuantity))}
            {row("Flow", `v${s.version} from ${fmtDate(s.startDate)}`)}
            {row("Delivery", fmtDate(s.deliveryDate))}
            {row("Status", SAMPLE_OVERALL_LABEL[sampleOverall(s.processes)])}
            {row("Progress", `${Math.round(s.progress)}%`)}
          </dl>
        </>
      )}
    </div>
  );
}
