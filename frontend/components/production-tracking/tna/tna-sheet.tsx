"use client";

// Production TNA → TNA Sheet: the merchandising tracker layout of the "TNA SHEET MERCH" workbook. One row per
// Production Order using a TNA, a column group per process (Target Start / Target End / Submit-Start / Approved-Done /
// Status), then the overall TNA status, deviation days, days to delivery and remarks.
//   • Processes with production entries show Production Tracking's actuals (Order Manufacturing Entry) — read-only.
//   • Processes without (Lab Dip, Size Set, PPS approval, Testing …) are recorded here by hand (update right): status
//     with its round (V-1, V-2 …), Submit date, Approved / Received date, remarks. Never filled in for the user.
// Excel export (backend production-tna-export.service.ts) gives the same sheet plus every process's details.
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, FileSpreadsheet, Loader2, MessageSquareText, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import {
  MILESTONE_DONE, MILESTONE_LABEL, MILESTONE_NOT_APPLICABLE, MILESTONE_ROUNDED, MILESTONE_STATUSES, SHEET_ORDER_STATUS_LABEL, TNA_STATUSES, TNA_STATUS_LABEL,
  TNA_STATUS_TONE, sheetCellText, sheetColumns, sheetOrderStatus, type MilestoneStatus, type SheetOrderStatus, type TnaStatus, type TnaTrackingLine,
  type TnaTrackingOrder, type TnaTrackingReport,
} from "@/lib/production-tna/types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "24-Jul-26", as on the workbook. */
const d = (iso: string | null | undefined) => {
  if (!iso) return "";
  const [y, m, day] = iso.slice(0, 10).split("-");
  return `${day}-${MONTHS[Number(m) - 1]}-${y.slice(2)}`;
};
const dayNo = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);
const ORDER_TONE: Record<SheetOrderStatus, string> = {
  ready: "text-emerald-700 dark:text-emerald-300", overdue: "text-red-700 dark:text-red-300", "on-hold": "text-amber-700 dark:text-amber-300",
  "in-progress": "text-blue-700 dark:text-blue-300", "not-started": "text-slate-500",
};
const NA_TONE = "bg-stone-100 text-stone-500 dark:bg-stone-800/60 dark:text-stone-400";
const cellTone = (l: TnaTrackingLine) =>
  l.source === "milestone" && l.milestone.status && MILESTONE_NOT_APPLICABLE.includes(l.milestone.status) ? NA_TONE : cn(TNA_STATUS_TONE[l.status].soft, TNA_STATUS_TONE[l.status].text);
const SUB = ["Target Start", "Target End", "Submit / Start", "Approved / Done", "Status"];

export function TnaSheet({ tna, canUpdate, reloadKey }: {
  /** The TNA open on the screen (null = every TNA). */
  tna: { id: number; tnaNo: string } | null;
  canUpdate: boolean;
  reloadKey: number;
}) {
  const [scope, setScope] = useState<"this" | "all">(tna ? "this" : "all");
  const [status, setStatus] = useState<TnaStatus | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<TnaTrackingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [edit, setEdit] = useState<{ order: TnaTrackingOrder; line: TnaTrackingLine } | null>(null);
  const [remarksOf, setRemarksOf] = useState<TnaTrackingOrder | null>(null);

  useEffect(() => { setScope(tna ? "this" : "all"); }, [tna?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);

  const tnaId = scope === "this" && tna ? tna.id : undefined;
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await productionTnaApi.tracking({ tnaId, status: status || undefined, search: q || undefined }));
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't load the TNA Sheet");
    } finally {
      setLoading(false);
    }
  }, [tnaId, status, q]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const cols = useMemo(() => (data ? sheetColumns(data.orders) : []), [data]);
  const rows = useMemo(() => (data ? data.orders.map((o) => ({ o, st: sheetOrderStatus(o.lines) })) : []), [data]);
  const kpis = useMemo(() => {
    const n = (s: SheetOrderStatus) => rows.filter((r) => r.st === s).length;
    return [
      { label: "Total Orders", value: fmtQty(rows.length), tone: "" },
      { label: "Total Qty", value: fmtQty(rows.reduce((t, r) => t + (r.o.orderQty ?? 0), 0)), tone: "" },
      { label: "Production Ready", value: n("ready"), tone: ORDER_TONE.ready },
      { label: "In Progress", value: n("in-progress"), tone: ORDER_TONE["in-progress"] },
      { label: "Overdue", value: n("overdue"), tone: ORDER_TONE.overdue },
      { label: "On Hold", value: n("on-hold"), tone: ORDER_TONE["on-hold"] },
    ];
  }, [rows]);

  const doExport = async () => {
    setExporting(true);
    try { await productionTnaApi.exportSheet({ tnaId, status: status || undefined, search: q || undefined }); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't export the TNA Sheet"); }
    finally { setExporting(false); }
  };

  const th = "border-b border-r border-white/15 bg-[#1F2D4A] px-2 py-1.5 text-center text-[10.5px] font-semibold uppercase leading-tight text-white";
  // Frozen columns (#, WO #, Style): fixed widths, each offset = the widths before it.
  const FROZEN = [36, 112, 150];
  const sticky = (i: number) => { const w = FROZEN[i]; return { position: "sticky" as const, left: FROZEN.slice(0, i).reduce((a, b) => a + b, 0), zIndex: 2, width: w, minWidth: w, maxWidth: w }; };
  const td = "border-b border-r px-2 py-1.5 align-middle";
  return (
    <div className="space-y-3" data-tna-sheet>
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
        <Button size="sm" variant="outline" className="h-8" onClick={() => void load()} disabled={loading}><RefreshCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
        <div className="flex-1" />
        <Button size="sm" variant="outline" className="h-8" onClick={() => void doExport()} disabled={exporting || !data?.orders.length}>
          {exporting ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1 h-3.5 w-3.5" />}Export Excel
        </Button>
      </div>

      {data && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-lg border bg-card px-3 py-2">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{k.label}</div>
              <div className={cn("text-lg font-semibold tabular-nums", k.tone)}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground" aria-label="Legend">
        <span className="font-medium text-foreground/80">Legend:</span>
        {(["completed", "in-progress", "delayed", "on-hold", "not-started"] as TnaStatus[]).map((s) => (
          <span key={s} className={cn("rounded px-1.5 py-0.5", TNA_STATUS_TONE[s].soft, TNA_STATUS_TONE[s].text)}>{s === "completed" ? "Approved / Completed" : TNA_STATUS_LABEL[s]}</span>
        ))}
        <span className={cn("rounded px-1.5 py-0.5", NA_TONE)}>Not Required / Repeat</span>
        <span>· (+N d) = days late</span>
        {canUpdate && <span>· click a status to record a milestone</span>}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{error}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {loading && !data && <Skeleton className="h-72 w-full" />}
      {data?.truncated && <p className="text-xs text-amber-700">Showing the latest 200 orders — narrow the search to see others.</p>}
      {data && !data.orders.length && !loading && (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <p className="text-sm font-medium">{status || q ? "No order matches these filters" : tnaId ? `No Production Order uses TNA ${tna?.tnaNo} yet` : "No Production Order has a TNA yet"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Assign a TNA to a Production Order to track its processes and milestones here.</p>
        </div>
      )}

      {data && data.orders.length > 0 && (
        <div className={cn("pt-scroll max-h-[70vh] overflow-auto rounded-lg border print:max-h-none print:overflow-visible", loading && "opacity-60")} data-pt-grid>
          <table className="border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-10">
              <tr>
                <th colSpan={8} className={th}>Order</th>
                {cols.map((c) => <th key={c.processId} colSpan={SUB.length} className={th} data-sheet-process={c.processName}>{c.processCode ? `${c.processCode} — ` : ""}{c.processName}</th>)}
                <th colSpan={4} className={th}>Overall</th>
              </tr>
              <tr>
                {["#", "WO #", "Style", "PO #", "Customer", "Qty", "Del. Date", "TNA"].map((h, i) => (
                  <th key={h} className={cn(th, "bg-[#2B3B5C] normal-case")} style={i < 3 ? { ...sticky(i), zIndex: 3 } : undefined}>{h}</th>
                ))}
                {cols.flatMap((c) => SUB.map((s) => <th key={`${c.processId}-${s}`} className={cn(th, "min-w-[74px] bg-[#2B3B5C] normal-case", s === "Status" && "min-w-[120px]")}>{s}</th>))}
                {["TNA Status", "Dev (days)", "Days to Del.", "Remarks"].map((h) => <th key={h} className={cn(th, "bg-[#2B3B5C] normal-case")}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ o, st }, i) => {
                const dev = Math.max(0, ...o.lines.map((l) => l.delayDays ?? 0));
                const toDel = o.deliveryDate && data ? dayNo(o.deliveryDate) - dayNo(data.today) : null;
                return (
                  <tr key={o.assignmentId} className="hover:[&>td]:bg-muted/30" data-sheet-order={o.workOrderNo}>
                    <td className={cn(td, "bg-background text-center text-muted-foreground")} style={sticky(0)}>{i + 1}</td>
                    <td className={cn(td, "truncate whitespace-nowrap bg-background font-semibold")} style={sticky(1)} title={o.workOrderNo ?? undefined}>{o.workOrderNo}</td>
                    <td className={cn(td, "truncate whitespace-nowrap bg-background")} style={sticky(2)} title={[o.style.code, o.style.name].filter(Boolean).join(" — ")}>{o.style.name ?? o.style.code ?? "—"}</td>
                    <td className={cn(td, "whitespace-nowrap")}>{o.customerOrderNo ?? ""}</td>
                    <td className={cn(td, "max-w-[140px] truncate")} title={o.customer ?? undefined}>{o.customer ?? ""}</td>
                    <td className={cn(td, "text-right tabular-nums")}>{o.orderQty == null ? "" : fmtQty(o.orderQty)}</td>
                    <td className={cn(td, "whitespace-nowrap tabular-nums")}>{d(o.deliveryDate)}</td>
                    <td className={cn(td, "whitespace-nowrap text-muted-foreground")}>{o.tnaNo}</td>
                    {cols.map((c) => {
                      const l = o.lines.find((x) => x.processId === c.processId);
                      if (!l) return SUB.map((s) => <td key={`${c.processId}-${s}`} className={cn(td, "bg-muted/20")} />);
                      const late = (v: string | null) => !!v && !!l.plannedEnd && v > l.plannedEnd;
                      const editable = canUpdate && !l.hasProduction;
                      return [
                        <td key="ts" className={cn(td, "whitespace-nowrap tabular-nums text-muted-foreground")}>{d(l.plannedStart)}</td>,
                        <td key="te" className={cn(td, "whitespace-nowrap tabular-nums font-medium")} title={!l.inPlan ? "Removed from the Production Plan — the TNA's date" : undefined}>{d(l.plannedEnd)}{!l.inPlan && <span className="text-amber-600">*</span>}</td>,
                        <td key="as" className={cn(td, "whitespace-nowrap tabular-nums")}>{d(l.actualStart)}</td>,
                        <td key="ae" className={cn(td, "whitespace-nowrap tabular-nums", late(l.actualEnd) && "font-semibold text-red-600")}>{d(l.actualEnd)}</td>,
                        <td key="st" className={cn(td, "p-0")}>
                          <button type="button"
                            onClick={() => setEdit({ order: o, line: l })}
                            className={cn("flex h-full min-h-[30px] w-full items-center gap-1 whitespace-nowrap px-2 py-1.5 text-left font-semibold", cellTone(l), "cursor-pointer hover:brightness-95", editable && "underline decoration-dotted underline-offset-2")}
                            title={[l.source === "production" ? "From Order Manufacturing Entry" : l.source === "milestone" ? "Recorded milestone" : "Nothing recorded yet", l.holdReason ? `On hold: ${l.holdReason}` : null, l.milestone.remarks].filter(Boolean).join(" · ")}
                            data-sheet-cell={`${o.workOrderNo}|${l.processName}`}>
                            {sheetCellText(l)}{(l.milestone.remarks || l.holdReason) && <MessageSquareText className="h-3 w-3 shrink-0 opacity-70" />}
                          </button>
                        </td>,
                      ];
                    })}
                    <td className={cn(td, "whitespace-nowrap font-semibold", ORDER_TONE[st])}>{SHEET_ORDER_STATUS_LABEL[st]}</td>
                    <td className={cn(td, "text-center tabular-nums", dev > 0 ? "font-semibold text-red-600" : "text-muted-foreground")}>{dev > 0 ? dev : "—"}</td>
                    <td className={cn(td, "text-center tabular-nums", toDel != null && toDel < 0 && "font-semibold text-red-600")}>{toDel ?? "—"}</td>
                    <td className={cn(td, "min-w-[200px] max-w-[280px]")}>
                      {canUpdate
                        ? <button type="button" className="w-full truncate text-left hover:underline" onClick={() => setRemarksOf(o)} title={o.remarks ?? "Add remarks"} data-sheet-remarks={o.workOrderNo}>{o.remarks ?? <span className="text-muted-foreground">+ Remarks</span>}</button>
                        : <span className="block truncate" title={o.remarks ?? undefined}>{o.remarks ?? ""}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.orders.length > 0 && (
        <p className="text-[11px] text-muted-foreground">
          Target = the order&apos;s Production Plan (TNA dates when removed from it, *) · Processes with production entries take their actuals from Order Manufacturing Entry; the others are recorded as milestones · Dev = most days late · as of {fmtDate(data.today)}
        </p>
      )}

      {edit && <MilestoneDialog key={edit.line.id} order={edit.order} line={edit.line} today={data?.today ?? ""} canUpdate={canUpdate} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void load(); }} />}
      {remarksOf && <RemarksDialog key={remarksOf.assignmentId} order={remarksOf} onClose={() => setRemarksOf(null)} onSaved={() => { setRemarksOf(null); void load(); }} />}
    </div>
  );
}

export function MilestoneDialog({ order, line: l, today, canUpdate, onClose, onSaved }: {
  order: TnaTrackingOrder; line: TnaTrackingLine; today: string; canUpdate: boolean; onClose: () => void; onSaved: () => void;
}) {
  const m = l.milestone;
  const [status, setStatus] = useState<MilestoneStatus | "">(m.status ?? "");
  const [round, setRound] = useState(m.round ? String(m.round) : "");
  const [submittedAt, setSubmittedAt] = useState(m.submittedAt ?? "");
  const [doneAt, setDoneAt] = useState(m.doneAt ?? "");
  const [remarks, setRemarks] = useState(m.remarks ?? "");
  const [busy, setBusy] = useState(false);
  const st = status || null;
  const na = !!st && MILESTONE_NOT_APPLICABLE.includes(st);
  const done = !!st && MILESTONE_DONE.includes(st);
  const rounded = !!st && MILESTONE_ROUNDED.includes(st);
  const doneLabel = st === "received" ? "Received date" : "Approved date";
  const problem = !st ? null
    : done && !doneAt ? `Enter the ${doneLabel}`
      : !na && submittedAt && doneAt && doneAt < submittedAt ? `The ${doneLabel} can't be before the Submit date`
        : rounded && round && !(Number.isInteger(Number(round)) && Number(round) >= 1 && Number(round) <= 20) ? "Round is 1 to 20" : null;

  const save = async (clear = false) => {
    setBusy(true);
    try {
      await productionTnaApi.milestone(l.id, clear ? { status: null, remarks: remarks.trim() || null } : {
        status: st, round: rounded && round ? Number(round) : null, submittedAt: na ? null : submittedAt || null, doneAt: done ? doneAt || null : null, remarks: remarks.trim() || null,
      });
      toast.success(clear ? `${l.processName}: milestone cleared` : `${l.processName}: milestone saved`);
      onSaved();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save the milestone"); } finally { setBusy(false); }
  };
  const row = (k: string, v: React.ReactNode) => <div className="flex justify-between gap-3"><span className="text-muted-foreground">{k}</span><span className="text-right tabular-nums">{v}</span></div>;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" data-milestone-dialog>
        <DialogHeader>
          <DialogTitle>{l.itemNo}. {l.processName}</DialogTitle>
          <DialogDescription>{order.workOrderNo} · TNA {order.tnaNo}{order.customer ? ` · ${order.customer}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-xs">
          {row("Target", `${fmtDate(l.plannedStart)} → ${fmtDate(l.plannedEnd)}`)}
          {row("Status now", sheetCellText(l))}
          {l.activityExplanation && l.activityExplanation !== l.processName && row("Activity", l.activityExplanation)}
          {l.resourceName && row("Resource", l.resourceName)}
          {l.holdReason && row("On hold", l.holdReason)}
        </div>
        {l.hasProduction ? (
          <div className="space-y-1 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200" data-production-source>
            <p className="font-medium">This process has production entries — its actuals come from Order Manufacturing Entry.</p>
            {row("Actual", `${fmtDate(l.actualStart)} → ${fmtDate(l.actualEnd)}`)}
            {row("Completed", `${fmtQty(l.completedQty)} of ${fmtQty(l.plannedQty)}${l.unit ? ` ${l.unit}` : ""} (${l.completion == null ? "—" : `${Math.round(l.completion)}%`})`)}
          </div>
        ) : !canUpdate ? (
          <p className="text-xs text-muted-foreground">You can view this milestone; recording it needs production-tna: update.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="col-span-2 space-y-1 sm:col-span-1">
              <span className="font-medium">Status</span>
              <select className="h-9 w-full rounded-md border bg-background px-2" value={status} onChange={(e) => setStatus(e.target.value as MilestoneStatus | "")} aria-label="Milestone status">
                <option value="">— Not recorded —</option>
                {MILESTONE_STATUSES.map((s) => <option key={s} value={s}>{MILESTONE_LABEL[s]}</option>)}
              </select>
            </label>
            <label className={cn("col-span-2 space-y-1 sm:col-span-1", !rounded && "opacity-50")}>
              <span className="font-medium">Round (V-…)</span>
              <Input type="number" min={1} max={20} className="h-9" value={round} onChange={(e) => setRound(e.target.value)} disabled={!rounded} placeholder="e.g. 2 → V-2" aria-label="Round" />
            </label>
            <label className={cn("space-y-1", (na || !st) && "opacity-50")}>
              <span className="font-medium">Submit date</span>
              <Input type="date" className="h-9" max={today || undefined} value={submittedAt} onChange={(e) => setSubmittedAt(e.target.value)} disabled={na || !st} aria-label="Submit date" />
            </label>
            <label className={cn("space-y-1", !done && "opacity-50")}>
              <span className="font-medium">{doneLabel}{done && <span className="text-destructive"> *</span>}</span>
              <Input type="date" className="h-9" max={today || undefined} value={doneAt} onChange={(e) => setDoneAt(e.target.value)} disabled={!done} aria-label="Approved date" />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="font-medium">Remarks</span>
              <Textarea rows={2} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="e.g. 2nd round 4-July / sent by DHL" aria-label="Milestone remarks" />
            </label>
            {problem && <p className="col-span-2 text-destructive" role="alert">{problem}</p>}
          </div>
        )}
        <DialogFooter>
          {!l.hasProduction && canUpdate && m.status && <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" onClick={() => void save(true)} disabled={busy}>Clear</Button>}
          <Button variant="outline" onClick={onClose} disabled={busy}>{l.hasProduction || !canUpdate ? "Close" : "Cancel"}</Button>
          {!l.hasProduction && canUpdate && (
            <Button onClick={() => void save()} disabled={busy || !!problem || !st}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemarksDialog({ order, onClose, onSaved }: { order: TnaTrackingOrder; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(order.remarks ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await productionTnaApi.remarks(order.assignmentId, { remarks: text.trim() || null });
      toast.success(`Remarks saved for ${order.workOrderNo}`);
      onSaved();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save the remarks"); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remarks — {order.workOrderNo}</DialogTitle>
          <DialogDescription>Shown in the TNA Sheet&apos;s Remarks column and its Excel export.</DialogDescription>
        </DialogHeader>
        <Textarea autoFocus rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. KNIT DONE, PPS FABRIC HOLD" aria-label="Order remarks" />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void save()} disabled={busy}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
