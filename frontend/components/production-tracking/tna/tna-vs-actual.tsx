"use client";

// Production TNA → TNA vs Actual Tracking. One group per Production Order using a TNA (this TNA, or every TNA):
// planned dates (the order's live Production Plan), actual dates / completion from Production Tracking (Order
// Manufacturing Entry — never invented: blank until recorded), planned vs actual duration, delay days, status.
// On Hold is set by hand with a reason (update right). Read-only otherwise: nothing here writes production.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, ExternalLink, Link2, Loader2, PauseCircle, PlayCircle, RefreshCw, Search, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { ReplanDialog, tnaReplanProps } from "@/components/production-tracking/replan-dialog";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import {
  TNA_STATUSES, TNA_STATUS_LABEL, TNA_STATUS_TONE, type TnaStatus, type TnaTrackingLine, type TnaTrackingOrder, type TnaTrackingReport,
} from "@/lib/production-tna/types";

export function TnaStatusBadge({ status, due }: { status: TnaStatus; due?: boolean }) {
  const t = TNA_STATUS_TONE[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", t.soft, t.text, t.ring)} data-tna-status={status}
      title={due ? "Its planned start has come and nothing is recorded yet" : undefined}>
      <span className={cn("h-1.5 w-1.5 rounded-full", t.dot)} />{TNA_STATUS_LABEL[status]}{due ? " · due" : ""}
    </span>
  );
}

function Progress({ value, status }: { value: number | null; status: TnaStatus }) {
  const w = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={value ?? undefined} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn("h-full rounded-full", TNA_STATUS_TONE[status].bar)} style={{ width: `${w}%` }} />
      </div>
      <span className="w-10 text-right tabular-nums">{value == null ? "—" : `${Math.round(value)}%`}</span>
    </div>
  );
}

const orderTone = (o: TnaTrackingOrder): TnaStatus =>
  o.counts.delayed ? "delayed" : o.counts.total && o.counts.completed === o.counts.total ? "completed" : o.counts.onHold ? "on-hold" : o.counts.inProgress || o.counts.completed ? "in-progress" : "not-started";

export function TnaVsActual({ tna, canUpdate, reloadKey, onAssign, onReassign, onAverages }: {
  /** The TNA open on the screen (null = every TNA). */
  tna: { id: number; tnaNo: string } | null;
  canUpdate: boolean;
  reloadKey: number;
  onAssign: (() => void) | null;
  onReassign: (o: TnaTrackingOrder) => void;
  /** The template grid's Actual Duration averages (only when showing one TNA). */
  onAverages: (a: Record<string, number | null>) => void;
}) {
  const router = useRouter();
  const [scope, setScope] = useState<"this" | "all">(tna ? "this" : "all");
  const [status, setStatus] = useState<TnaStatus | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<TnaTrackingReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hold, setHold] = useState<TnaTrackingLine | null>(null);
  const [holdReason, setHoldReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [unassign, setUnassign] = useState<TnaTrackingOrder | null>(null);
  const [replan, setReplan] = useState<TnaTrackingOrder | null>(null);

  useEffect(() => { setScope(tna ? "this" : "all"); }, [tna?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t); }, [search]);

  const tnaId = scope === "this" && tna ? tna.id : undefined;
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r: TnaTrackingReport = await productionTnaApi.tracking({ tnaId, status: status || undefined, search: q || undefined });
      setData(r); setError(null);
      if (tnaId && !status && !q) onAverages(r.lineAverages);
    } catch (e: any) {
      setError(e?.message ?? "Couldn't load TNA vs Actual");
    } finally {
      setLoading(false);
    }
  }, [tnaId, status, q, onAverages]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const saveHold = async (line: TnaTrackingLine, onHold: boolean, reason?: string) => {
    setBusy(true);
    try {
      await productionTnaApi.hold(line.id, { onHold, reason });
      toast.success(onHold ? `${line.processName} put on hold` : `${line.processName} released`);
      setHold(null);
      await load();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't change On Hold"); } finally { setBusy(false); }
  };
  const doUnassign = async (o: TnaTrackingOrder) => {
    setBusy(true);
    try {
      await productionTnaApi.unassign(o.assignmentId);
      toast.success(`TNA removed from ${o.workOrderNo}`, { description: "Its Production Plan dates stay as they are." });
      setUnassign(null);
      await load();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't remove the TNA"); } finally { setBusy(false); }
  };
  const openLifecycle = (o: TnaTrackingOrder) => {
    try { sessionStorage.setItem("pt-lifecycle-order", String(o.workOrderId)); } catch { /* storage unavailable */ }
    window.dispatchEvent(new CustomEvent("pt-lifecycle-select", { detail: o.workOrderId }));
    navigateOrOpenTab(router, "/production-tracking/lifecycle");
  };

  const s = data?.summary;
  const kpis = useMemo(() => s ? [
    { label: "Orders", value: s.orders, tone: "" },
    { label: "Avg. Progress", value: s.averageProgress == null ? "—" : `${Math.round(s.averageProgress)}%`, tone: "" },
    { label: "Completed", value: s.completed, tone: TNA_STATUS_TONE.completed.text },
    { label: "In Progress", value: s.inProgress, tone: TNA_STATUS_TONE["in-progress"].text },
    { label: "Not Started", value: s.notStarted, tone: TNA_STATUS_TONE["not-started"].text },
    { label: "Delayed", value: s.delayed, tone: TNA_STATUS_TONE.delayed.text },
    { label: "On Hold", value: s.onHold, tone: TNA_STATUS_TONE["on-hold"].text },
  ] : [], [s]);

  const th = "sticky top-0 z-10 border-b bg-muted/70 px-2 py-2 text-left text-[11px] font-semibold leading-tight text-foreground/80 backdrop-blur";
  return (
    <div className="space-y-3" data-tna-vs-actual>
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
          {TNA_STATUSES.map((x) => <option key={x} value={x}>{TNA_STATUS_LABEL[x]}</option>)}
        </select>
        <Button size="sm" variant="outline" className="h-8" onClick={() => void load()} disabled={loading}><RefreshCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
        <div className="flex-1" />
        {onAssign && <Button size="sm" className="h-8" onClick={onAssign}><Link2 className="mr-1 h-3.5 w-3.5" />Assign to Production Order</Button>}
      </div>

      {kpis.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-lg border bg-card px-3 py-2">
              <div className="text-[11px] text-muted-foreground">{k.label}</div>
              <div className={cn("text-lg font-semibold tabular-nums", k.tone)}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" />{error}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      )}
      {loading && !data && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>}
      {data?.truncated && <p className="text-xs text-amber-700">Showing the latest 200 orders — narrow the search to see others.</p>}
      {data && !data.orders.length && !loading && (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <p className="text-sm font-medium">{status || q ? "No order matches these filters" : tnaId ? `No Production Order uses TNA ${tna?.tnaNo} yet` : "No Production Order has a TNA yet"}</p>
          <p className="mt-1 text-xs text-muted-foreground">Assign a TNA to a Production Order to plan its processes and follow them against actual production here.</p>
        </div>
      )}

      {data && data.orders.length > 0 && (
        <div className={cn("pt-scroll overflow-auto rounded-lg border", loading && "opacity-60")} data-pt-grid>
          <table className="w-full min-w-[1320px] border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th className={th}>Production Order No.</th><th className={th}>Style</th><th className={th}>Process</th>
                <th className={th}>Planned Start</th><th className={th}>Planned End</th><th className={th}>Actual Start</th><th className={th}>Actual End</th>
                <th className={cn(th, "text-center")}>Planned<br />Duration</th><th className={cn(th, "text-center")}>Actual<br />Duration</th>
                <th className={cn(th, "text-center")}>Delay<br />Days</th><th className={th}>Completion</th><th className={th}>Status</th>
                {canUpdate && <th className={cn(th, "pt-no-print w-10")} />}
              </tr>
            </thead>
            {data.orders.map((o) => (
              <tbody key={o.assignmentId} data-order={o.workOrderNo}>
                <tr className="bg-primary/[0.04] [&>td]:border-b [&>td]:px-2 [&>td]:py-2">
                  <td colSpan={canUpdate ? 13 : 12}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="text-sm font-semibold">{o.workOrderNo}</span>
                      <span className="text-muted-foreground">{o.customer ?? "No customer"}</span>
                      <span className="text-muted-foreground">TNA <b className="text-foreground">{o.tnaNo}</b> from {fmtDate(o.startDate)}</span>
                      {o.deliveryDate && <span className="text-muted-foreground">Delivery {fmtDate(o.deliveryDate)}</span>}
                      <span className="flex items-center gap-2"><span className="text-muted-foreground">Progress</span><Progress value={o.progress} status={orderTone(o)} /></span>
                      <span className="text-muted-foreground">{o.counts.completed}/{o.counts.total} completed{o.counts.delayed ? ` · ${o.counts.delayed} delayed` : ""}{o.counts.onHold ? ` · ${o.counts.onHold} on hold` : ""}</span>
                      <span className="pt-no-print ml-auto flex items-center gap-1">
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => openLifecycle(o)}><ExternalLink className="mr-1 h-3 w-3" />Lifecycle</Button>
                        <Button size="sm" variant="ghost" className={cn("h-7 px-2 text-xs", o.counts.delayed > 0 && "text-amber-700 hover:text-amber-800")} onClick={() => setReplan(o)} title="Move the not-started processes after a late one (preview first)"><CalendarClock className="mr-1 h-3 w-3" />Re-plan</Button>
                        {canUpdate && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onReassign(o)}><RefreshCw className="mr-1 h-3 w-3" />Re-assign</Button>}
                        {canUpdate && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-destructive hover:text-destructive" onClick={() => setUnassign(o)}><Unlink className="mr-1 h-3 w-3" />Remove</Button>}
                      </span>
                    </div>
                    {o.warnings.length > 0 && <p className="mt-1 text-[11px] text-amber-700">{o.warnings.join(" · ")}</p>}
                  </td>
                </tr>
                {o.lines.map((l) => (
                  <tr key={l.id} className="[&>td]:border-b [&>td]:px-2 [&>td]:py-1.5" data-line={l.processName}>
                    <td className="text-muted-foreground">{o.workOrderNo}</td>
                    <td className="max-w-40 truncate text-muted-foreground" title={o.style.name ?? undefined}>{o.style.code ?? o.style.name ?? "—"}</td>
                    <td>
                      <div className="font-medium">{l.itemNo}. {l.processCode ? `${l.processCode} ` : ""}{l.processName}</div>
                      {(l.activityExplanation && l.activityExplanation !== l.processName) || l.resourceName ? (
                        <div className="text-[11px] text-muted-foreground">{[l.activityExplanation !== l.processName ? l.activityExplanation : null, l.resourceName].filter(Boolean).join(" · ")}</div>
                      ) : null}
                      {l.onHold && l.holdReason && <div className="text-[11px] text-amber-700">On hold: {l.holdReason}</div>}
                    </td>
                    <td className="tabular-nums">{fmtDate(l.plannedStart)}</td>
                    <td className="tabular-nums" title={!l.inPlan ? "This process is no longer in the order's Production Plan — the dates the TNA generated are shown" : undefined}>
                      {fmtDate(l.plannedEnd)}{!l.inPlan && <span className="ml-1 text-amber-600">*</span>}
                    </td>
                    <td className="tabular-nums">{fmtDate(l.actualStart)}</td>
                    <td className="tabular-nums">{fmtDate(l.actualEnd)}</td>
                    <td className="text-center tabular-nums">{l.plannedDuration}</td>
                    <td className={cn("text-center tabular-nums", l.actualDuration != null && l.actualDuration > l.plannedDuration && "font-medium text-red-600")}>{l.actualDuration ?? "—"}</td>
                    <td className={cn("text-center tabular-nums", l.delayDays ? "font-semibold text-red-600" : "text-muted-foreground")}>{l.delayDays ?? "—"}</td>
                    <td title={`${fmtQty(l.completedQty)} of ${fmtQty(l.plannedQty)}${l.unit ? ` ${l.unit}` : ""}`}><Progress value={l.completion} status={l.status} /></td>
                    <td><TnaStatusBadge status={l.status} due={l.due} /></td>
                    {canUpdate && (
                      <td className="pt-no-print text-center">
                        {l.status !== "completed" && (
                          l.onHold
                            ? <button type="button" className="rounded p-1 text-amber-600 hover:bg-amber-50" title="Release" aria-label={`Release ${l.processName}`} disabled={busy} onClick={() => void saveHold(l, false)}><PlayCircle className="h-4 w-4" /></button>
                            : <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" title="Put on hold" aria-label={`Put ${l.processName} on hold`} onClick={() => { setHold(l); setHoldReason(""); }}><PauseCircle className="h-4 w-4" /></button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      {data && <p className="text-[11px] text-muted-foreground">Actuals from Order Manufacturing Entry (as Production Tracking) · Planned dates = the order&apos;s Production Plan{data.orders.some((o) => o.lines.some((l) => !l.inPlan)) ? " (* removed from the plan: TNA dates shown)" : ""} · durations in working days · as of {fmtDate(data.today)}</p>}

      <Dialog open={!!hold} onOpenChange={(o) => !o && !busy && setHold(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Put {hold?.processName} on hold</DialogTitle>
            <DialogDescription>It shows On Hold in TNA vs Actual until released. Production entries are not affected.</DialogDescription>
          </DialogHeader>
          <Textarea autoFocus placeholder="Reason (required)" value={holdReason} maxLength={500} onChange={(e) => setHoldReason(e.target.value)} aria-label="Reason" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setHold(null)} disabled={busy}>Cancel</Button>
            <Button onClick={() => hold && void saveHold(hold, true, holdReason.trim())} disabled={busy || !holdReason.trim()}>{busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Put on hold</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!unassign} onOpenChange={(o) => !o && !busy && setUnassign(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove TNA {unassign?.tnaNo} from {unassign?.workOrderNo}?</AlertDialogTitle>
            <AlertDialogDescription>The order stops showing in TNA vs Actual. Its Production Plan dates and every production entry stay as they are; the assignment is kept in history.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); if (unassign) void doUnassign(unassign); }}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {replan && <ReplanDialog open onOpenChange={(o) => !o && setReplan(null)} {...tnaReplanProps(replan.assignmentId, replan.workOrderNo ?? `Order ${replan.workOrderId}`)} canApply={canUpdate} onApplied={() => void load()} />}
    </div>
  );
}
