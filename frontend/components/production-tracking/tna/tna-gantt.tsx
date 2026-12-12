"use client";

// Production TNA → Gantt Chart. Order-wise: one summary row per Production Order using a TNA (this TNA, or every
// TNA) and one row per process under it. Each process shows its planned bar (the order's live Production Plan,
// as TNA vs Actual) and, under it, its actual bar from Production Tracking (Order Manufacturing Entry: first
// entry → last receipt; still running = up to today, striped). Days past the planned end are hatched red. Nothing
// is invented: a process with nothing recorded has no actual bar. Read-only — the same data as TNA vs Actual.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { AlertTriangle, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Crosshair, ExternalLink, PauseCircle, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import {
  TNA_STATUSES, TNA_STATUS_LABEL, TNA_STATUS_TONE, type TnaStatus, type TnaTrackingLine, type TnaTrackingOrder, type TnaTrackingReport,
} from "@/lib/production-tna/types";
import { TnaStatusBadge } from "./tna-vs-actual";

// ── Calendar-day arithmetic on ISO dates (UTC day numbers: never shifted by the browser's timezone) ──────────────
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const dn = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
const dateOf = (n: number) => new Date(n * DAY);

type Zoom = "day" | "week" | "month";
const PX: Record<Zoom, number> = { day: 32, week: 14, month: 5 };
const ZOOM_LABEL: Record<Zoom, string> = { day: "Days", week: "Weeks", month: "Months" };
const LEFT = 400; // the frozen detail columns
const ROW_ORDER = 44;
const ROW_LINE = 36;
const STRIPES = "repeating-linear-gradient(45deg, rgba(255,255,255,.4) 0 4px, transparent 4px 8px)";
const HATCH = "repeating-linear-gradient(45deg, rgb(239 68 68 / .55) 0 3px, rgb(239 68 68 / .15) 3px 7px)";

const orderTone = (o: TnaTrackingOrder): TnaStatus =>
  o.counts.delayed ? "delayed" : o.counts.total && o.counts.completed === o.counts.total ? "completed" : o.counts.onHold ? "on-hold" : o.counts.inProgress || o.counts.completed ? "in-progress" : "not-started";

/** The bars of one process, in day numbers (inclusive). */
function lineBars(l: TnaTrackingLine, today: number) {
  const ps = l.plannedStart ? dn(l.plannedStart) : null;
  const pe = l.plannedEnd ? dn(l.plannedEnd) : null;
  const as = l.actualStart ? dn(l.actualStart) : null;
  const ongoing = as != null && !l.actualEnd;
  const ae = l.actualEnd ? dn(l.actualEnd) : ongoing ? Math.max(as!, today) : null;
  // Past the planned end: finished late, or still not finished after it.
  const lateTo = l.actualEnd ? dn(l.actualEnd) : l.status === "completed" ? null : today;
  const overdue = pe != null && lateTo != null && lateTo > pe && (l.status === "delayed" || l.status === "on-hold" || l.status === "completed")
    ? { from: pe + 1, to: lateTo } : null;
  return { ps, pe, as, ae, ongoing, overdue };
}

function orderSpan(o: TnaTrackingOrder, today: number) {
  const starts = o.lines.flatMap((l) => (l.plannedStart ? [dn(l.plannedStart)] : []));
  const ends = o.lines.flatMap((l) => (l.plannedEnd ? [dn(l.plannedEnd)] : []));
  const aStarts = o.lines.flatMap((l) => (l.actualStart ? [dn(l.actualStart)] : []));
  const aEnds = o.lines.flatMap((l) => (l.actualEnd ? [dn(l.actualEnd)] : l.actualStart ? [Math.max(dn(l.actualStart), today)] : []));
  return {
    ps: starts.length ? Math.min(...starts) : dn(o.startDate),
    pe: ends.length ? Math.max(...ends) : null,
    as: aStarts.length ? Math.min(...aStarts) : null,
    ae: aEnds.length ? Math.max(...aEnds) : null,
    delivery: o.deliveryDate ? dn(o.deliveryDate) : null,
  };
}

type Hover = { x: number; y: number; order: TnaTrackingOrder; line: TnaTrackingLine | null };

export function TnaGantt({ tna, reloadKey }: {
  /** The TNA open on the screen (null = every TNA). */
  tna: { id: number; tnaNo: string } | null;
  reloadKey: number;
}) {
  const router = useRouter();
  const [scope, setScope] = useState<"this" | "all">(tna ? "this" : "all");
  const [status, setStatus] = useState<TnaStatus | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [zoom, setZoom] = useState<Zoom>("day");
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [data, setData] = useState<TnaTrackingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => { setScope(tna ? "this" : "all"); }, [tna?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);

  const tnaId = scope === "this" && tna ? tna.id : undefined;
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await productionTnaApi.tracking({ tnaId, status: status || undefined, search: q || undefined }));
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't load the Gantt chart");
    } finally {
      setLoading(false);
    }
  }, [tnaId, status, q]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const today = data ? dn(data.today) : dn(new Date().toISOString());
  const px = PX[zoom];
  const working = useMemo(() => new Set(data?.workingDays?.length ? data.workingDays : [1, 2, 3, 4, 5, 6]), [data]);

  // The timeline: every date shown (planned, actual, delivery, today), with a little room either side.
  const range = useMemo(() => {
    if (!data?.orders.length) return null;
    const all: number[] = [today];
    for (const o of data.orders) {
      const s = orderSpan(o, today);
      all.push(s.ps);
      for (const v of [s.pe, s.as, s.ae, s.delivery]) if (v != null) all.push(v);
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

  const toggle = (id: number) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allCollapsed = !!data?.orders.length && data.orders.every((o) => collapsed.has(o.assignmentId));
  const openLifecycle = (o: TnaTrackingOrder) => {
    try { sessionStorage.setItem("pt-lifecycle-order", String(o.workOrderId)); } catch { /* storage unavailable */ }
    window.dispatchEvent(new CustomEvent("pt-lifecycle-select", { detail: o.workOrderId }));
    navigateOrOpenTab(router, "/production-tracking/lifecycle");
  };
  const onHover = (e: React.MouseEvent, order: TnaTrackingOrder, line: TnaTrackingLine | null) => setHover({ x: e.clientX, y: e.clientY, order, line });

  return (
    <div className="space-y-3" data-tna-gantt>
      <div className="pt-no-print flex flex-wrap items-center gap-2">
        {tna && (
          <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs" role="radiogroup" aria-label="Orders shown">
            {(["this", "all"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => setScope(v)}
                className={cn("rounded-md px-2.5 py-1 font-medium transition-colors", scope === v ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {v === "this" ? `TNA ${tna.tnaNo}` : "All TNAs"}
              </button>
            ))}
          </div>
        )}
        <div className="relative w-64">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-8 pl-8 text-xs" placeholder="Order no., customer, style, TNA…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search orders" />
        </div>
        <select className="h-8 rounded-md border bg-background px-2 text-xs" value={status} onChange={(e) => setStatus(e.target.value as TnaStatus | "")} aria-label="Status">
          <option value="">All statuses</option>
          {TNA_STATUSES.map((s) => <option key={s} value={s}>{TNA_STATUS_LABEL[s]}</option>)}
        </select>
        <div className="inline-flex rounded-lg border bg-muted/40 p-0.5 text-xs" role="radiogroup" aria-label="Zoom">
          {(Object.keys(PX) as Zoom[]).map((z) => (
            <button key={z} type="button" role="radio" aria-checked={zoom === z} onClick={() => setZoom(z)}
              className={cn("rounded-md px-2.5 py-1 font-medium transition-colors", zoom === z ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {ZOOM_LABEL[z]}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" className="h-8" onClick={scrollToToday} disabled={!range}><Crosshair className="mr-1 h-3.5 w-3.5" />Today</Button>
        <Button size="sm" variant="outline" className="h-8" disabled={!data?.orders.length}
          onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(data!.orders.map((o) => o.assignmentId)))}>
          {allCollapsed ? <><ChevronsUpDown className="mr-1 h-3.5 w-3.5" />Expand all</> : <><ChevronsDownUp className="mr-1 h-3.5 w-3.5" />Collapse all</>}
        </Button>
        <Button size="sm" variant="outline" className="h-8" onClick={() => void load()} disabled={loading}><RefreshCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
      </div>

      <Legend />

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{error}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {loading && !data && <Skeleton className="h-80 w-full" />}
      {data?.truncated && <p className="text-xs text-amber-700">Showing the latest 200 orders — narrow the search to see others.</p>}
      {data && !data.orders.length && !loading && (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <p className="text-sm font-medium">{status || q ? "No order matches these filters" : tnaId ? `No Production Order uses TNA ${tna?.tnaNo} yet` : "No Production Order has a TNA yet"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Assign a TNA to a Production Order to see its processes on the chart.</p>
        </div>
      )}

      {data && range && data.orders.length > 0 && (
        <div ref={scroller} className={cn("pt-scroll relative max-h-[70vh] overflow-auto rounded-lg border bg-background print:max-h-none print:overflow-visible", loading && "opacity-60")}
          onMouseLeave={() => setHover(null)} data-gantt-scroll>
          <div className="relative text-xs" style={{ width: LEFT + width }}>
            {/* Header: months, then days / weeks */}
            <div className="sticky top-0 z-30 flex border-b bg-muted/80 backdrop-blur">
              <div className="sticky left-0 z-40 flex shrink-0 items-end border-r bg-muted px-3 pb-1.5 text-[11px] font-semibold text-foreground/80" style={{ width: LEFT, height: 48 }}>
                <span className="flex-1">Production Order / Process</span>
                <span className="w-16 text-center" title="Planned / actual duration (working days)">Dur. P / A</span>
                <span className="w-24 text-right">Status</span>
              </div>
              <div className="relative" style={{ width, height: 48 }}>
                {months.map((m) => (
                  <div key={m.key} className="absolute top-0 h-6 truncate border-l px-1.5 pt-1 text-[11px] font-semibold" style={{ left: x(m.from), width: w(m.from, m.from + m.days - 1) }}>
                    {m.days * px >= 48 ? m.label : ""}
                  </div>
                ))}
                {ticks.map((t) => (
                  <div key={t.n} className={cn("absolute top-6 flex h-6 flex-col items-center justify-center border-l text-[10px] leading-none tabular-nums",
                    zoom !== "day" && "items-start pl-1", !working.has(dateOf(t.n).getUTCDay()) && "text-muted-foreground/60", t.n === today && "font-bold text-red-600")}
                    style={{ left: x(t.n), width: zoom === "day" ? px : 7 * px }}>
                    <span>{t.label}</span>{t.sub && <span className="mt-0.5 text-[9px] text-muted-foreground">{t.sub}</span>}
                  </div>
                ))}
                <div className="absolute bottom-0 z-10 -translate-x-1/2 rounded-t bg-red-600 px-1 text-[9px] font-semibold text-white" style={{ left: x(today) + px / 2 }}>Today</div>
              </div>
            </div>

            {/* Body */}
            <div className="relative">
              <div className="pointer-events-none absolute inset-y-0" style={{ left: LEFT, width }} aria-hidden>
                {offDays.map((n) => <div key={n} className="absolute inset-y-0 bg-muted/60" style={{ left: x(n), width: px }} />)}
                {months.map((m) => <div key={m.key} className="absolute inset-y-0 border-l border-border/70" style={{ left: x(m.from) }} />)}
                <div className="absolute inset-y-0 z-20 w-0.5 bg-red-600/80" style={{ left: x(today) + px / 2 - 1 }} data-today-line />
              </div>

              {data.orders.map((o) => {
                const open = !collapsed.has(o.assignmentId);
                const s = orderSpan(o, today);
                const tone = orderTone(o);
                const lateForDelivery = s.delivery != null && s.pe != null && s.pe > s.delivery;
                return (
                  <div key={o.assignmentId} data-gantt-order={o.workOrderNo}>
                    <div className="flex border-b bg-muted/30" style={{ height: ROW_ORDER }}>
                      <div className="sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r bg-muted px-2" style={{ width: LEFT }}>
                        <button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground" onClick={() => toggle(o.assignmentId)}
                          aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${o.workOrderNo}`}>
                          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <button type="button" className="truncate text-[13px] font-semibold hover:underline" onClick={() => openLifecycle(o)} title="Open in Order Lifecycle">{o.workOrderNo}</button>
                            <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="truncate text-[11px] text-muted-foreground">TNA {o.tnaNo}</span>
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">{[o.customer, o.style.code ?? o.style.name].filter(Boolean).join(" · ") || "—"}</div>
                        </div>
                        <span className="w-16 text-center text-[11px] text-muted-foreground tabular-nums">{o.counts.completed}/{o.counts.total}</span>
                        <span className={cn("w-24 text-right text-[12px] font-semibold tabular-nums", TNA_STATUS_TONE[tone].text)}>{o.progress == null ? "—" : `${Math.round(o.progress)}%`}</span>
                      </div>
                      <div className="relative" style={{ width }} onMouseMove={(e) => onHover(e, o, null)}>
                        {s.pe != null && (
                          <div className="absolute top-[10px] h-[14px] overflow-hidden rounded-sm bg-foreground/15 ring-1 ring-foreground/25" style={{ left: x(s.ps), width: w(s.ps, s.pe) }} data-bar="order-planned">
                            <div className={cn("h-full", TNA_STATUS_TONE[tone].bar)} style={{ width: `${Math.max(0, Math.min(100, o.progress ?? 0))}%` }} />
                          </div>
                        )}
                        {s.as != null && s.ae != null && (
                          <div className={cn("absolute top-[28px] h-[5px] rounded-full opacity-70", TNA_STATUS_TONE[tone].bar)} style={{ left: x(s.as), width: w(s.as, s.ae) }} data-bar="order-actual" />
                        )}
                        {s.delivery != null && (
                          <div className={cn("absolute top-[11px] z-10 h-3 w-3 -translate-x-1/2 rotate-45 rounded-[2px] ring-2 ring-background", lateForDelivery ? "bg-red-600" : "bg-foreground")}
                            style={{ left: x(s.delivery) + px / 2 }} data-delivery title={`Delivery ${fmtDate(o.deliveryDate)}`} />
                        )}
                      </div>
                    </div>

                    {open && o.lines.map((l) => {
                      const b = lineBars(l, today);
                      const sub = [l.activityExplanation && l.activityExplanation !== l.processName ? l.activityExplanation : null, l.resourceName].filter(Boolean).join(" · ");
                      return (
                        <div key={l.id} className="flex border-b hover:bg-muted/20" style={{ height: ROW_LINE }} data-gantt-line={l.processName}>
                          <div className="sticky left-0 z-20 flex shrink-0 items-center gap-1 border-r bg-background pl-8 pr-2" style={{ width: LEFT }}>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">{l.itemNo}. {l.processCode ? `${l.processCode} ` : ""}{l.processName}</div>
                              {sub && <div className="truncate text-[10px] text-muted-foreground">{sub}</div>}
                            </div>
                            <span className="w-16 text-center tabular-nums">
                              {l.plannedDuration} / <span className={cn(l.actualDuration != null && l.actualDuration > l.plannedDuration && "font-semibold text-red-600")}>{l.actualDuration ?? "—"}</span>
                            </span>
                            <span className="flex w-24 items-center justify-end gap-1">
                              {l.onHold && <PauseCircle className="h-3.5 w-3.5 text-amber-600" aria-label="On hold" />}
                              <span className={cn("h-2 w-2 rounded-full", TNA_STATUS_TONE[l.status].dot)} />
                              <span className={cn("text-[11px]", TNA_STATUS_TONE[l.status].text)}>{TNA_STATUS_LABEL[l.status]}</span>
                            </span>
                          </div>
                          <div className="relative" style={{ width }} onMouseMove={(e) => onHover(e, o, l)}>
                            {b.ps != null && b.pe != null && (
                              <div className={cn("absolute top-[7px] h-[10px] rounded-sm bg-slate-300 ring-1 ring-slate-400/70 dark:bg-slate-600 dark:ring-slate-500", !l.inPlan && "border border-dashed border-amber-500 bg-transparent")}
                                style={{ left: x(b.ps), width: w(b.ps, b.pe) }} data-bar="planned" />
                            )}
                            {b.overdue && (
                              <div className="absolute top-[7px] h-[10px] rounded-sm" style={{ left: x(b.overdue.from), width: w(b.overdue.from, b.overdue.to), backgroundImage: HATCH }} data-bar="overdue" />
                            )}
                            {b.as != null && b.ae != null && (
                              <div className={cn("absolute top-[19px] h-[10px] rounded-sm", TNA_STATUS_TONE[l.status].bar)}
                                style={{ left: x(b.as), width: w(b.as, b.ae), backgroundImage: b.ongoing ? STRIPES : undefined }} data-bar="actual" />
                            )}
                            {l.completion != null && (b.pe != null || b.ae != null) && (
                              <span className="absolute top-[10px] whitespace-nowrap pl-1 text-[10px] font-medium tabular-nums text-muted-foreground"
                                style={{ left: x(Math.max(b.pe ?? -Infinity, b.ae ?? -Infinity, b.overdue?.to ?? -Infinity)) + px }}>
                                {Math.round(l.completion)}%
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
      {data && data.orders.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          Planned = the order&apos;s Production Plan{data.orders.some((o) => o.lines.some((l) => !l.inPlan)) ? " (dashed: removed from the plan, TNA dates shown)" : ""} · Actual = Order Manufacturing Entry, first entry to last receipt · durations in working days · shaded days are non-working · as of {fmtDate(data.today)}
        </p>
      )}

      {hover && <HoverCard hover={hover} />}
    </div>
  );
}

function Legend() {
  const item = "inline-flex items-center gap-1.5";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground" aria-label="Legend">
      <span className={item}><span className="h-2.5 w-6 rounded-sm bg-slate-300 ring-1 ring-slate-400/70 dark:bg-slate-600" />Planned</span>
      {(["completed", "in-progress", "delayed", "on-hold"] as TnaStatus[]).map((s) => (
        <span key={s} className={item}><span className={cn("h-2.5 w-6 rounded-sm", TNA_STATUS_TONE[s].bar)} />Actual · {TNA_STATUS_LABEL[s]}</span>
      ))}
      <span className={item}><span className="h-2.5 w-6 rounded-sm bg-blue-500" style={{ backgroundImage: STRIPES }} />Still running</span>
      <span className={item}><span className="h-2.5 w-6 rounded-sm" style={{ backgroundImage: HATCH }} />Past planned end</span>
      <span className={item}><span className="h-2.5 w-2.5 rotate-45 rounded-[2px] bg-foreground" />Delivery date</span>
      <span className={item}><span className="h-3 w-0.5 bg-red-600" />Today</span>
    </div>
  );
}

function HoverCard({ hover }: { hover: Hover }) {
  const { order: o, line: l } = hover;
  const W = 300;
  const left = Math.min(hover.x + 16, (typeof window !== "undefined" ? window.innerWidth : 1600) - W - 8);
  const top = Math.min(hover.y + 16, (typeof window !== "undefined" ? window.innerHeight : 900) - 260);
  const row = (k: string, v: React.ReactNode) => (<><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></>);
  return (
    <div className="pointer-events-none fixed z-50 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-lg" style={{ left, top, width: W }} role="tooltip" data-gantt-hover>
      {l ? (
        <>
          <div className="mb-1 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold">{l.itemNo}. {l.processCode ? `${l.processCode} ` : ""}{l.processName}</div>
              <div className="truncate text-[11px] text-muted-foreground">{o.workOrderNo} · TNA {o.tnaNo}</div>
            </div>
            <TnaStatusBadge status={l.status} due={l.due} />
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {l.activityExplanation && l.activityExplanation !== l.processName && row("Activity", l.activityExplanation)}
            {l.resourceName && row("Resource", l.resourceName)}
            {l.previousOrderNo && row("After row", l.previousOrderNo)}
            {row("Planned", `${fmtDate(l.plannedStart)} → ${fmtDate(l.plannedEnd)}`)}
            {row("Actual", `${fmtDate(l.actualStart)} → ${fmtDate(l.actualEnd)}`)}
            {row("Duration (P / A)", `${l.plannedDuration} / ${l.actualDuration ?? "—"} days`)}
            {row("Delay", l.delayDays ? <span className="font-semibold text-red-600">{l.delayDays} days</span> : "—")}
            {row("Completion", `${l.completion == null ? "—" : `${Math.round(l.completion)}%`} · ${fmtQty(l.completedQty)} of ${fmtQty(l.plannedQty)}${l.unit ? ` ${l.unit}` : ""}`)}
          </dl>
          {l.onHold && l.holdReason && <p className="mt-1.5 text-[11px] text-amber-700">On hold: {l.holdReason}</p>}
          {!l.inPlan && <p className="mt-1.5 text-[11px] text-amber-700">No longer in the order&apos;s Production Plan — the TNA&apos;s dates are shown.</p>}
        </>
      ) : (
        <>
          <div className="mb-1 font-semibold">{o.workOrderNo}</div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {row("Customer", o.customer ?? "—")}
            {row("Style", o.style.code ?? o.style.name ?? "—")}
            {row("TNA", `${o.tnaNo} from ${fmtDate(o.startDate)}`)}
            {row("Delivery", fmtDate(o.deliveryDate))}
            {row("Progress", o.progress == null ? "—" : `${Math.round(o.progress)}%`)}
            {row("Processes", `${o.counts.completed}/${o.counts.total} completed`)}
            {o.counts.delayed > 0 && row("Delayed", <span className="font-semibold text-red-600">{o.counts.delayed}</span>)}
            {o.counts.onHold > 0 && row("On hold", o.counts.onHold)}
          </dl>
          {o.warnings.length > 0 && <p className="mt-1.5 text-[11px] text-amber-700">{o.warnings.join(" · ")}</p>}
        </>
      )}
    </div>
  );
}
