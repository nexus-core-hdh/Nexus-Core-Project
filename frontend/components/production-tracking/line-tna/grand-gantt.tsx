"use client";

// Production Tracking → Line-wise Grand Gantt. Every APPROVED line process (WorkOrderLineProcess — the persisted
// schedule, never recomputed here) on one timeline, filtered on the server: orders, lines, process, department,
// team, employee (supervisor or team member), date range, critical path only. Views group the rows by order → line,
// by line, or by department; zoom day / week / month. Bars: status colour (completed / in progress / due / delayed
// / planned), critical processes outlined red, the float window (latest finish) drawn behind the bar, dependency
// arrows within each line, non-working days shaded, today and each order's delivery date marked. Actual progress
// is Production Tracking's ORDER-level figure (Order Manufacturing Entry has no line before Phase B) and is
// labelled so. Excel / PDF come from the server with the same filters; Print prints the chart.
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { FileSpreadsheet, FileText, GanttChartSquare, Loader2, Printer, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { lineTnaApi, type LineTnaGanttQuery } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader, usePrint } from "../shared";
import { TnaLookup, optionLabel } from "../tna/tna-lookup";
import { GANTT_STATUS_LABEL, GANTT_STATUS_TONE, NoAccess, fmtDate, fmtNum, useLineTnaAccess, type GanttData, type GanttRow, type GanttStatus } from "./common";

type Chip = { id: string; label: string };
interface Filters {
  orders: Chip[]; lines: Chip[]; process: Chip | null; department: Chip | null; team: Chip | null; employee: Chip | null;
  from: string; to: string; criticalOnly: boolean;
}
const EMPTY: Filters = { orders: [], lines: [], process: null, department: null, team: null, employee: null, from: "", to: "", criticalOnly: false };
type View = "order" | "line" | "department";
const ZOOM = { day: 30, week: 14, month: 5 } as const;
type Zoom = keyof typeof ZOOM;
const ROW_H = 30, LEFT_W = 520, HEAD_H = 46;

const DAY = 86_400_000;
const toMs = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((toMs(b) - toMs(a)) / DAY);

function queryOf(f: Filters): LineTnaGanttQuery {
  return {
    workOrderIds: f.orders.map((c) => c.id).join(",") || undefined, lineIds: f.lines.map((c) => c.id).join(",") || undefined,
    processIds: f.process?.id, departmentIds: f.department?.id, teamIds: f.team?.id, employeeId: f.employee?.id,
    from: f.from || undefined, to: f.to || undefined, criticalOnly: f.criticalOnly ? "true" : undefined,
  };
}

type Item = { kind: "group"; label: string; sub: string } | { kind: "row"; row: GanttRow };

export function LineGanttScreen() {
  const params = useWorkspaceSearchParams();
  const { access, error: accessError } = useLineTnaAccess();
  const [draft, setDraft] = useState<Filters>(() => {
    const wo = Number(params.get("wo"));
    return Number.isInteger(wo) && wo > 0 ? { ...EMPTY, orders: [{ id: String(wo), label: `Order ${wo}` }] } : EMPTY;
  });
  const [applied, setApplied] = useState<Filters>(draft);
  const [data, setData] = useState<GanttData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("order");
  const [zoom, setZoom] = useState<Zoom>("day");
  const [showDeps, setShowDeps] = useState(true);
  const [exporting, setExporting] = useState<null | "xlsx" | "pdf">(null);
  const { ref: printRef, print } = usePrint();

  useEffect(() => {
    if (!access?.read) return;
    let live = true;
    setLoading(true); setError(null);
    lineTnaApi.gantt(queryOf(applied))
      .then((d: GanttData) => {
        if (!live) return;
        setData(d);
        // A link's order chip shows its number once the data names it.
        setDraft((f) => ({ ...f, orders: f.orders.map((c) => ({ ...c, label: d.orders.find((o) => String(o.id) === c.id)?.no ?? c.label })) }));
      })
      .catch((e) => { if (live) setError(e?.message ?? "Couldn't load the chart"); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [applied, access?.read]);

  const exportAs = async (format: "xlsx" | "pdf") => {
    setExporting(format);
    try { await lineTnaApi.exportGantt(queryOf(applied), format); }
    catch (e: any) { toast.error(e?.message ?? "Export failed"); }
    finally { setExporting(null); }
  };

  const items = useMemo<Item[]>(() => {
    if (!data) return [];
    const keyOf = (r: GanttRow) => view === "order" ? `${r.workOrderNo ?? r.workOrderId}|${r.lineCode}|${r.allocationId}` : view === "line" ? `${r.lineCode}|${r.plannedStart}` : `${r.departmentName ?? "~"}|${r.plannedStart}`;
    const rows = [...data.rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)) || a.plannedStart.localeCompare(b.plannedStart) || a.itemNo - b.itemNo);
    const out: Item[] = [];
    let last = "";
    for (const r of rows) {
      const g = view === "order" ? `${r.workOrderId}|${r.allocationId}` : view === "line" ? String(r.lineId) : r.departmentCardId ?? "";
      if (g !== last) {
        last = g;
        if (view === "order") out.push({ kind: "group", label: `${r.workOrderNo ?? r.workOrderId} · Line ${r.lineCode}`, sub: `${fmtNum(r.lineQty)} pcs${[r.color, r.size, r.lotNo].some(Boolean) ? ` · ${[r.color, r.size, r.lotNo].filter(Boolean).join(" / ")}` : ""}${r.deliveryDate ? ` · delivery ${fmtDate(r.deliveryDate)}` : ""}` });
        else if (view === "line") out.push({ kind: "group", label: `Line ${r.lineCode}`, sub: r.lineName });
        else out.push({ kind: "group", label: r.departmentName ?? "No department", sub: "" });
      }
      out.push({ kind: "row", row: r });
    }
    return out;
  }, [data, view]);

  const range = useMemo(() => {
    if (!data?.range) return null;
    let from = applied.from && applied.from > data.range.from ? applied.from : data.range.from;
    let to = applied.to && applied.to < data.range.to ? applied.to : data.range.to;
    for (const o of data.orders) if (o.deliveryDate && o.deliveryDate > to && daysBetween(to, o.deliveryDate) < 60) to = o.deliveryDate;
    if (data.today < from && daysBetween(data.today, from) < 14) from = data.today;
    if (data.today > to && daysBetween(to, data.today) < 14) to = data.today;
    from = toIso(toMs(from) - 2 * DAY); to = toIso(toMs(to) + 3 * DAY);
    return { from, to, days: daysBetween(from, to) + 1 };
  }, [data, applied.from, applied.to]);

  const dayW = ZOOM[zoom];
  const x = useCallback((d: string) => (range ? daysBetween(range.from, d) * dayW : 0), [range, dayW]);
  const width = range ? range.days * dayW : 0;
  const working = useMemo(() => new Set(data?.workingDays ?? [1, 2, 3, 4, 5, 6]), [data]);

  const arrows = useMemo(() => {
    if (!showDeps || !data) return [];
    const at = new Map<string, number>();
    items.forEach((it, i) => { if (it.kind === "row") at.set(`${it.row.allocationId}:${it.row.itemNo}`, i); });
    const out: { d: string; critical: boolean }[] = [];
    items.forEach((it, i) => {
      if (it.kind !== "row") return;
      const r = it.row;
      for (const dep of r.deps) {
        const j = at.get(`${r.allocationId}:${dep.itemNo}`);
        if (j == null) continue;
        const p = (items[j] as { row: GanttRow }).row;
        const fromX = dep.type === "SS" || dep.type === "SF" ? x(p.plannedStart) : x(p.plannedEnd) + dayW;
        const toX = dep.type === "FF" || dep.type === "SF" ? x(r.plannedEnd) + dayW : x(r.plannedStart);
        const y1 = j * ROW_H + ROW_H / 2, y2 = i * ROW_H + ROW_H / 2;
        const mid = Math.max(fromX, toX) + (toX >= fromX ? -Math.min(8, (toX - fromX) / 2) : 8);
        out.push({ d: `M${fromX},${y1} H${mid} V${y2} H${toX}`, critical: p.critical && r.critical });
      }
    });
    return out;
  }, [items, showDeps, data, x, dayW]);

  const months = useMemo(() => {
    if (!range) return [];
    const out: { label: string; left: number; width: number }[] = [];
    let cur = range.from;
    while (cur <= range.to) {
      const d = new Date(toMs(cur));
      const next = toIso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
      const end = next > range.to ? toIso(toMs(range.to) + DAY) : next;
      out.push({ label: d.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }), left: x(cur), width: daysBetween(cur, end) * dayW });
      cur = next;
    }
    return out;
  }, [range, x, dayW]);

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="the Line-wise Gantt" />;
  const chipList = (list: Chip[], remove: (id: string) => void) => list.map((c) => (
    <span key={c.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">{c.label}
      <button type="button" aria-label={`Remove ${c.label}`} className="rounded-full p-0.5 hover:bg-background" onClick={() => remove(c.id)}><X className="h-3 w-3" /></button></span>
  ));
  const single = (kind: string, label: string, key: "process" | "department" | "team" | "employee", source: "tna" | "line-tna" = "line-tna") => (
    <div className="w-48">
      <span className="mb-0.5 block text-[11px] font-medium text-muted-foreground">{label}</span>
      <TnaLookup source={source} kind={kind} compact value={draft[key]?.id ?? null} display={draft[key]?.label ?? ""} placeholder="All" ariaLabel={`${label} filter`}
        onChange={(o) => setDraft((f) => ({ ...f, [key]: o ? { id: String(o.id), label: optionLabel(o) } : null }))} />
    </div>
  );
  const today = data?.today;

  return (
    <div className="space-y-4 p-4 md:p-6" ref={printRef} data-line-gantt>
      <PageHeader icon={GanttChartSquare} title="Line-wise Grand Gantt" subtitle="Approved line schedules across orders — planned dates from the scheduling engine, actuals from Production Tracking">
        <div className="pt-no-print flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void exportAs("xlsx")} disabled={!!exporting || !data?.rows.length}>
            {exporting === "xlsx" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />}Excel
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportAs("pdf")} disabled={!!exporting || !data?.rows.length}>
            {exporting === "pdf" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileText className="mr-1.5 h-3.5 w-3.5" />}PDF
          </Button>
          <Button variant="outline" size="sm" onClick={print}><Printer className="mr-1.5 h-3.5 w-3.5" />Print</Button>
        </div>
      </PageHeader>

      <section className="pt-no-print space-y-2 rounded-xl border bg-card p-3" data-gantt-filters>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <span className="mb-0.5 block text-[11px] font-medium text-muted-foreground">Orders</span>
            <TnaLookup source="line-tna" kind="work-order" compact value={null} display="" placeholder="Add an order…" allowClear={false} ariaLabel="Add order filter"
              renderOption={(o) => <span className="truncate">{String(o.no ?? o.id)} <span className="text-muted-foreground">{String(o.customer ?? "")}</span></span>}
              onChange={(o) => o && setDraft((f) => (f.orders.some((c) => c.id === String(o.id)) ? f : { ...f, orders: [...f.orders, { id: String(o.id), label: String(o.no ?? o.id) }] }))} />
          </div>
          <div className="w-48">
            <span className="mb-0.5 block text-[11px] font-medium text-muted-foreground">Lines</span>
            <TnaLookup source="line-tna" kind="line" compact value={null} display="" placeholder="Add a line…" allowClear={false} ariaLabel="Add line filter"
              onChange={(o) => o && setDraft((f) => (f.lines.some((c) => c.id === String(o.id)) ? f : { ...f, lines: [...f.lines, { id: String(o.id), label: String(o.code ?? o.id) }] }))} />
          </div>
          {single("process", "Process", "process", "tna")}
          {single("department", "Department", "department")}
          {single("team", "Team", "team")}
          {single("employee", "Employee", "employee")}
          <label className="text-xs"><span className="mb-0.5 block text-[11px] font-medium text-muted-foreground">From</span>
            <input type="date" className="h-7 rounded-md border bg-background px-2 text-xs" value={draft.from} onChange={(e) => setDraft((f) => ({ ...f, from: e.target.value }))} aria-label="From date" /></label>
          <label className="text-xs"><span className="mb-0.5 block text-[11px] font-medium text-muted-foreground">To</span>
            <input type="date" className="h-7 rounded-md border bg-background px-2 text-xs" value={draft.to} min={draft.from || undefined} onChange={(e) => setDraft((f) => ({ ...f, to: e.target.value }))} aria-label="To date" /></label>
          <label className="flex items-center gap-1.5 pb-1 text-xs"><Checkbox checked={draft.criticalOnly} onCheckedChange={(v) => setDraft((f) => ({ ...f, criticalOnly: v === true }))} aria-label="Critical path only" />Critical path only</label>
          <Button size="sm" onClick={() => setApplied({ ...draft })} disabled={loading}>{loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}Generate</Button>
          <Button size="sm" variant="ghost" onClick={() => { setDraft(EMPTY); setApplied(EMPTY); }}>Reset</Button>
        </div>
        {(draft.orders.length > 0 || draft.lines.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {chipList(draft.orders, (id) => setDraft((f) => ({ ...f, orders: f.orders.filter((c) => c.id !== id) })))}
            {chipList(draft.lines, (id) => setDraft((f) => ({ ...f, lines: f.lines.filter((c) => c.id !== id) })))}
          </div>
        )}
      </section>

      {data && (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-gantt-summary>
          {[["Orders", data.summary.orders], ["Lines", data.summary.lines], ["Processes", data.summary.processes], ["Critical", data.summary.critical], ["Delayed", data.summary.delayed], ["Completed", data.summary.completed]].map(([l, v]) => (
            <span key={String(l)} className="rounded-md border bg-card px-2 py-1"><span className="text-muted-foreground">{l}</span> <b className="tabular-nums">{v}</b></span>
          ))}
          <div className="pt-no-print ml-auto flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="View">
              {(["order", "line", "department"] as View[]).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn("rounded px-2 py-0.5 font-medium", view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
                  {v === "order" ? "Order → Line" : v === "line" ? "By Line" : "By Department"}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Zoom">
              {(Object.keys(ZOOM) as Zoom[]).map((z) => (
                <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)} className={cn("rounded px-2 py-0.5 font-medium capitalize", zoom === z ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{z}</button>
              ))}
            </div>
            <label className="flex items-center gap-1.5"><Checkbox checked={showDeps} onCheckedChange={(v) => setShowDeps(v === true)} aria-label="Show dependencies" />Dependencies</label>
          </div>
        </div>
      )}
      {data?.truncated && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">Only the first 3,000 processes are shown — narrow the filter.</p>}
      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}
      {loading && !data && <Skeleton className="h-64 w-full rounded-xl" />}
      {data && !data.rows.length && <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">No approved line schedule matches the filter. Approve a line allocation on the Line-wise TNA screen.</div>}

      {data && range && data.rows.length > 0 && (
        <div className="pt-scroll max-h-[70vh] overflow-auto rounded-xl border bg-card" data-gantt-chart>
          <div className="relative" style={{ width: LEFT_W + width }}>
            {/* header */}
            <div className="sticky top-0 z-20 flex border-b bg-muted/80 backdrop-blur" style={{ height: HEAD_H }}>
              <div className="sticky left-0 z-30 grid shrink-0 grid-cols-[28px_1fr_70px_74px_74px_78px] items-end gap-2 border-r bg-muted px-2 pb-1 text-[11px] font-semibold" style={{ width: LEFT_W }}>
                <span>#</span><span>Process</span><span className="text-right">Qty</span><span>Start</span><span>End</span><span>Status</span>
              </div>
              <div className="relative" style={{ width }}>
                {months.map((m) => <div key={m.left} className="absolute top-0 truncate border-l px-1 text-[11px] font-semibold" style={{ left: m.left, width: m.width, height: 22 }}>{m.label}</div>)}
                {Array.from({ length: range.days }, (_, i) => {
                  const d = toIso(toMs(range.from) + i * DAY);
                  const dow = new Date(toMs(d)).getUTCDay();
                  const show = zoom === "day" || (zoom === "week" && dow === 1) || (zoom === "month" && d.endsWith("-01"));
                  return show ? <div key={d} className="absolute bottom-0 border-l pl-0.5 text-[10px] text-muted-foreground" style={{ left: i * dayW, height: 22, width: zoom === "day" ? dayW : undefined }}>{Number(d.slice(8))}</div> : null;
                })}
              </div>
            </div>
            {/* body */}
            <div className="relative flex">
              <div className="sticky left-0 z-10 shrink-0 border-r bg-card" style={{ width: LEFT_W }}>
                {items.map((it, i) => it.kind === "group" ? (
                  <div key={`g${i}`} className="flex items-center gap-2 truncate border-b bg-muted/50 px-2 text-xs font-semibold" style={{ height: ROW_H }} title={it.sub}>
                    {it.label}<span className="truncate font-normal text-muted-foreground">{it.sub}</span>
                  </div>
                ) : (
                  <GanttLeftRow key={it.row.id} r={it.row} view={view} />
                ))}
              </div>
              <div className="relative overflow-hidden" style={{ width, height: items.length * ROW_H }}>
                {/* non-working days + today */}
                {Array.from({ length: range.days }, (_, i) => {
                  const dow = new Date(toMs(range.from) + i * DAY).getUTCDay();
                  return working.has(dow) ? null : <div key={i} className="absolute inset-y-0 bg-muted/50" style={{ left: i * dayW, width: dayW }} />;
                })}
                {today && today >= range.from && today <= range.to && <div className="absolute inset-y-0 z-[1] w-px bg-primary" style={{ left: x(today) + dayW / 2 }} title={`Today ${fmtDate(today)}`} />}
                {data.orders.map((o) => o.deliveryDate && o.deliveryDate >= range.from && o.deliveryDate <= range.to ? (
                  <div key={o.id} className="absolute inset-y-0 z-[1] border-l-2 border-dashed border-orange-500/70" style={{ left: x(o.deliveryDate) + dayW }} title={`${o.no} delivery ${fmtDate(o.deliveryDate)}`} />
                ) : null)}
                {items.map((it, i) => it.kind === "group" ? <div key={`gb${i}`} className="absolute inset-x-0 border-b bg-muted/30" style={{ top: i * ROW_H, height: ROW_H }} /> : (
                  <div key={it.row.id} className="absolute inset-x-0 border-b border-border/40" style={{ top: i * ROW_H, height: ROW_H }}>
                    <GanttBar r={it.row} x={x} dayW={dayW} />
                  </div>
                ))}
                {arrows.length > 0 && (
                  <svg className="pointer-events-none absolute inset-0 z-[2]" width={width} height={items.length * ROW_H} aria-hidden>
                    <defs><marker id="lg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" className="fill-slate-500" /></marker></defs>
                    {arrows.map((a, k) => <path key={k} d={a.d} fill="none" strokeWidth={a.critical ? 1.6 : 1} className={a.critical ? "stroke-red-500" : "stroke-slate-400"} markerEnd="url(#lg-arrow)" />)}
                  </svg>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {data && data.rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground" data-gantt-legend>
          {(Object.keys(GANTT_STATUS_LABEL) as GanttStatus[]).map((s) => <span key={s} className="inline-flex items-center gap-1"><span className={cn("h-2.5 w-4 rounded-sm", GANTT_STATUS_TONE[s].bar)} />{GANTT_STATUS_LABEL[s]}</span>)}
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-4 rounded-sm ring-2 ring-red-500" />Critical path</span>
          <span className="inline-flex items-center gap-1"><span className="h-2.5 w-4 rounded-sm bg-slate-300/50 ring-1 ring-slate-300" />Float (latest finish)</span>
          <span className="inline-flex items-center gap-1"><span className="h-3 w-px bg-primary" />Today</span>
          <span className="inline-flex items-center gap-1"><span className="h-3 border-l-2 border-dashed border-orange-500" />Delivery date</span>
          <span>Progress shading = the line&apos;s own daily actuals (a process in its own unit, e.g. kg, shows the order-level figure).</span>
        </div>
      )}
    </div>
  );
}

function GanttLeftRow({ r, view }: { r: GanttRow; view: View }) {
  const tone = GANTT_STATUS_TONE[r.status];
  return (
    <div className="grid grid-cols-[28px_1fr_70px_74px_74px_78px] items-center gap-2 border-b border-border/40 px-2 text-xs" style={{ height: ROW_H }} data-gantt-row={`${r.workOrderNo}/${r.lineCode}/${r.itemNo}`}>
      <span className="tabular-nums text-muted-foreground">{r.itemNo}</span>
      <span className="truncate" title={`${r.processName ?? ""} · ${r.workOrderNo} · line ${r.lineCode}${r.supervisorName ? ` · ${r.supervisorName}` : ""}${r.teamName ? ` · ${r.teamName}` : ""}`}>
        {r.critical && <span className="mr-1 font-bold text-red-600" title="Critical path">●</span>}
        {r.processName}{view !== "order" && <span className="text-muted-foreground"> · {r.workOrderNo} / {r.lineCode}</span>}
      </span>
      <span className="text-right tabular-nums">{fmtNum(r.plannedQty)}{r.unitCode ? <span className="text-muted-foreground"> {r.unitCode}</span> : null}</span>
      <span className="tabular-nums">{fmtDate(r.plannedStart).slice(0, 6)}</span>
      <span className="tabular-nums">{fmtDate(r.plannedEnd).slice(0, 6)}</span>
      <span className={cn("truncate rounded px-1 text-[10px] font-medium", tone.soft, tone.text)}>{GANTT_STATUS_LABEL[r.status]}{r.delayDays ? ` +${r.delayDays}d` : ""}</span>
    </div>
  );
}

function GanttBar({ r, x, dayW }: { r: GanttRow; x: (d: string) => number; dayW: number }) {
  const left = x(r.plannedStart);
  const w = Math.max(dayW, x(r.plannedEnd) + dayW - left);
  const floatEnd = r.latestFinish && r.latestFinish > r.plannedEnd ? x(r.latestFinish) + dayW : null;
  // The line's own daily actuals (Phase B); a process planned in its own unit has no line % and shows the order's figure.
  const pct = r.lineActual?.percent ?? (r.lineActual?.entries ? null : r.orderActual?.percent);
  const la = r.lineActual;
  const title = [
    `${r.processName} — ${r.workOrderNo} · line ${r.lineCode}`,
    `Planned ${fmtDate(r.plannedStart)} – ${fmtDate(r.plannedEnd)} (${r.windowDays} days)`,
    r.plannedQty != null ? `Qty ${fmtNum(r.plannedQty)}${r.unitCode ? ` ${r.unitCode}` : ""}` : null,
    r.latestFinish ? `Latest finish ${fmtDate(r.latestFinish)} · float ${r.floatDays} d${r.critical ? " · critical" : ""}` : null,
    `Status ${GANTT_STATUS_LABEL[r.status]}${r.delayDays ? ` (${r.delayDays} working days late)` : ""}`,
    la?.entries ? `Line actual: good ${fmtNum(la.good)}${r.plannedQty != null && la.percent != null ? ` / ${fmtNum(r.plannedQty)} (${la.percent}%)` : ""} · rejected ${fmtNum(la.rejected)} · rework ${fmtNum(la.rework)}${la.start ? ` · ${fmtDate(la.start)} – ${fmtDate(la.last)}` : ""}` : "Line actual: none yet",
    r.orderActual ? `Order actual (all lines): ${fmtNum(r.orderActual.completed)}${r.orderActual.planned != null ? ` / ${fmtNum(r.orderActual.planned)}` : ""}${r.orderActual.unit ? ` ${r.orderActual.unit}` : ""}${pct != null ? ` (${Math.round(pct)}%)` : ""}${r.orderActual.start ? ` · started ${fmtDate(r.orderActual.start)}` : ""}` : null,
    r.supervisorName ? `Supervisor ${r.supervisorName}` : null, r.teamName ? `Team ${r.teamName}` : null,
  ].filter(Boolean).join("\n");
  return (
    <>
      {floatEnd != null && <div className="absolute rounded-sm bg-slate-300/40 ring-1 ring-slate-300/60" style={{ left, width: floatEnd - left, top: 9, height: ROW_H - 18 }} />}
      <div className={cn("absolute overflow-hidden rounded-sm", GANTT_STATUS_TONE[r.status].bar, r.critical && "ring-2 ring-red-500 ring-offset-1")} style={{ left, width: w, top: 7, height: ROW_H - 14 }} title={title} data-gantt-bar={r.status}>
        {pct != null && pct > 0 && <div className="h-full bg-black/20" style={{ width: `${Math.min(100, pct)}%` }} />}
      </div>
    </>
  );
}
