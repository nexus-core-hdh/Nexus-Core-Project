"use client";

// Production Tracking → Line-wise TNA. One Production Order at a time:
//   1. pick an order that has a TNA (Production TNA → Assign to Order);
//   2. allocate its quantity to production lines (drafts: line, qty, colour / size / lot, planned start, target
//      completion, supervisor, team, the processes the line runs — any subset, so e.g. Knitting on one line and Dyeing
//      on another; each process's lines total ≤ the order quantity — and per-line quantities of "manual" processes);
//   3. Preview Schedule — the server schedules every draft on its line (duration rule, capacity, working days,
//      FS / SS / FF / SF + lag, AND / OR, critical path) and lists errors, warnings (delivery date, target date,
//      capacity conflicts with other orders on the line) and the Production Plan dates that will change;
//   4. Approve — after the user confirms those plan changes; the line's process records are generated.
// An approved allocation is cancelled with a reason (kept as history) while nothing was produced on it; once a line has
// daily actuals its unstarted quantity moves to another line with Reallocate (a new draft there, approved the normal
// way; history kept). Totals never exceed the order quantity (checked by the server). Backend: line-tna.service.ts,
// line-tna-daily.service.ts (reallocation).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowRightLeft, CalendarClock, CheckCircle2, ClipboardList, Eye, GanttChartSquare, Layers, Loader2, Plus, RefreshCw, Save, Trash2, XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { DURATION_RULE_LABEL, describeDependencies } from "@/lib/production-tna/types";
import { PageHeader } from "../shared";
import { TnaLookup } from "../tna/tna-lookup";
import { NoAccess, fmtDate, fmtDayMonth, fmtNum, useLineTnaAccess, type Allocation, type Preview, type Workspace } from "./common";

const OPEN_KEY = "line-tna-open-order";
let keySeq = 0;
const newKey = () => `d${Date.now().toString(36)}${++keySeq}`;

interface Draft {
  key: string; id: number | null; lineId: number | null; lineLabel: string; quantity: string; color: string; size: string; lotNo: string;
  plannedStart: string; targetEnd: string; supervisorEmployeeId: string | null; supervisorLabel: string; teamId: number | null; teamLabel: string;
  skipItemNos: number[]; manualQty: Record<string, string>; remarks: string;
}
const draftOf = (a: Allocation): Draft => ({
  key: `a${a.id}`, id: a.id, lineId: a.lineId, lineLabel: `${a.lineCode} — ${a.lineName}`, quantity: String(a.quantity), color: a.color ?? "", size: a.size ?? "",
  lotNo: a.lotNo ?? "", plannedStart: a.plannedStart ?? "", targetEnd: a.targetEnd ?? "", supervisorEmployeeId: a.supervisorEmployeeId, supervisorLabel: a.supervisorName ?? "",
  teamId: a.teamId, teamLabel: a.teamName ?? "", skipItemNos: a.skipItemNos ?? [],
  manualQty: Object.fromEntries(Object.entries(a.manualQty ?? {}).map(([k, v]) => [k, String(v)])), remarks: a.remarks ?? "",
});
const payloadOf = (d: Draft[]) => d.map((x) => ({
  id: x.id, lineId: x.lineId, quantity: x.quantity.trim() === "" ? null : Number(x.quantity), color: x.color.trim() || null, size: x.size.trim() || null,
  lotNo: x.lotNo.trim() || null, plannedStart: x.plannedStart || null, targetEnd: x.targetEnd || null, supervisorEmployeeId: x.supervisorEmployeeId,
  teamId: x.teamId, skipItemNos: [...x.skipItemNos].sort((a, b) => a - b),
  manualQty: Object.fromEntries(Object.entries(x.manualQty).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)])), remarks: x.remarks.trim() || null,
}));

const cell = "h-8 w-full min-w-0 rounded-md border bg-background px-2 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60";
const th = "border-b bg-muted/60 px-2 py-2 text-left text-[11px] font-semibold text-foreground/80";

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border bg-background px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn("text-base font-semibold tabular-nums", tone)}>{value}</div>
    </div>
  );
}

export function LineTnaScreen() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const { access, error: accessError } = useLineTnaAccess();
  const [workOrderId, setWorkOrderId] = useState<number | null>(() => {
    const fromLink = Number(params.get("wo"));
    if (Number.isInteger(fromLink) && fromLink > 0) return fromLink;
    if (typeof window === "undefined") return null;
    const saved = Number(sessionStorage.getItem(OPEN_KEY));
    return Number.isInteger(saved) && saved > 0 ? saved : null;
  });
  const [ws, setWs] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [baseline, setBaseline] = useState("[]");
  const [busy, setBusy] = useState<null | "save" | "preview" | "approve" | "cancel" | "reallocate">(null);
  const [moving, setMoving] = useState<Allocation | null>(null);
  const [move, setMove] = useState({ toLineId: null as number | null, toLineLabel: "", quantity: "", plannedStart: "", reason: "" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelling, setCancelling] = useState<Allocation | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const seq = useRef(0);

  const applyWs = useCallback((w: Workspace) => {
    setWs(w);
    const d = w.allocations.filter((a) => a.status === "draft").map(draftOf);
    setDrafts(d);
    setBaseline(JSON.stringify(payloadOf(d)));
  }, []);

  const load = useCallback((id: number) => {
    const my = ++seq.current;
    setLoading(true); setLoadError(null); setPreview(null);
    lineTnaApi.order(id)
      .then((w: Workspace) => { if (my === seq.current) applyWs(w); })
      .catch((e) => { if (my === seq.current) { setWs(null); setLoadError(e?.message ?? "Couldn't open the order"); } })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [applyWs]);

  useEffect(() => {
    try { if (workOrderId) sessionStorage.setItem(OPEN_KEY, String(workOrderId)); else sessionStorage.removeItem(OPEN_KEY); } catch { /* storage unavailable */ }
    if (!access?.read || !workOrderId) return;
    load(workOrderId);
  }, [workOrderId, access?.read, load]);

  const payload = useMemo(() => payloadOf(drafts), [drafts]);
  const dirty = JSON.stringify(payload) !== baseline;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const approved = ws?.allocations.filter((a) => a.status === "approved") ?? [];
  const cancelled = ws?.allocations.filter((a) => a.status === "cancelled") ?? [];
  const orderQty = ws?.totals.orderQty ?? 0;
  const processes = ws?.processes ?? [];
  // A line runs any subset of the processes, so quantities are counted per process: each process's lines never total
  // more than the order; the order figures follow the least-covered mandatory process (= plain sums when every line runs everything).
  const coverage = processes.map((p) => {
    const ap = approved.filter((a) => !a.skipItemNos.includes(p.itemNo)).reduce((t, a) => t + a.quantity, 0);
    const dr = drafts.filter((d) => !d.skipItemNos.includes(p.itemNo)).reduce((t, d) => t + (Number(d.quantity) || 0), 0);
    return { p, approved: ap, draft: dr, total: Math.round((ap + dr) * 10000) / 10000 };
  });
  const basis = coverage.some((c) => c.p.mandatory) ? coverage.filter((c) => c.p.mandatory) : coverage;
  const least = basis.length ? basis.reduce((m, c) => (c.total < m.total ? c : m), basis[0]) : null;
  const approvedTotal = least ? Math.min(...basis.map((c) => c.approved)) : ws?.totals.approved ?? 0;
  const draftTotal = least ? Math.max(0, least.total - approvedTotal) : drafts.reduce((t, d) => t + (Number(d.quantity) || 0), 0);
  const over = coverage.filter((c) => c.total - orderQty > 1e-6);
  const overBy = over.reduce((m, c) => Math.max(m, c.total - orderQty), 0);
  const remaining = least ? Math.round((orderQty - least.total) * 10000) / 10000 : Math.round((orderQty - approvedTotal - draftTotal) * 10000) / 10000;
  const manual = processes.filter((p) => p.quantityBasis === "manual");
  const processLabel = (skip: number[]) => {
    const runs = processes.filter((p) => !skip.includes(p.itemNo));
    if (!skip.length || runs.length === processes.length) return "All";
    return runs.length <= 3 ? runs.map((p) => p.processName).join(", ") : `${runs.length} of ${processes.length}`;
  };
  const canEdit = !!access?.update && !!ws?.assignment && !ws.workOrder.closed;

  const patch = (key: string, p: Partial<Draft>) => { setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...p } : d))); setPreview(null); };
  const addDraft = () => {
    if (!ws) return;
    setDrafts((ds) => [...ds, {
      key: newKey(), id: null, lineId: null, lineLabel: "", quantity: remaining > 0 ? String(remaining) : "", color: "", size: "", lotNo: "",
      plannedStart: ws.assignment?.startDate && ws.assignment.startDate > ws.today ? ws.assignment.startDate : ws.today, targetEnd: "",
      supervisorEmployeeId: null, supervisorLabel: "", teamId: null, teamLabel: "", skipItemNos: [], manualQty: {}, remarks: "",
    }]);
    setPreview(null);
  };

  /** Client checks (the server checks everything again). */
  const problems = useMemo(() => {
    const out: string[] = [];
    drafts.forEach((d, i) => {
      const at = `Line row ${i + 1}`;
      if (!d.lineId) out.push(`${at}: choose a production line`);
      if (!(Number(d.quantity) > 0)) out.push(`${at}: quantity must be more than 0`);
      if (!d.plannedStart) out.push(`${at}: enter the planned start`);
      if (d.targetEnd && d.plannedStart && d.targetEnd < d.plannedStart) out.push(`${at}: target completion is before the planned start`);
      if (processes.length && processes.every((p) => d.skipItemNos.includes(p.itemNo))) out.push(`${at}: tick at least one process`);
    });
    for (const c of over) out.push(`${c.p.processName}: the lines running it total ${fmtNum(c.total)} — more than the order quantity ${fmtNum(orderQty)} (over by ${fmtNum(c.total - orderQty)}).`);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drafts, ws, orderQty]);

  const saveDrafts = async (): Promise<Workspace | null> => {
    if (!ws) return null;
    if (problems.length) { toast.error(problems[0]); return null; }
    const w: Workspace = await lineTnaApi.saveDrafts(ws.workOrder.id, { allocations: payload, version: ws.version });
    applyWs(w);
    return w;
  };
  const onSave = async () => {
    if (busy) return;
    setBusy("save");
    try { if (await saveDrafts()) toast.success("Line allocation saved (draft)"); }
    catch (e: any) { toast.error(e?.message ?? "Couldn't save the allocation"); }
    finally { setBusy(null); }
  };
  // Save & Close (tab bar): throwing keeps the tab open — nothing was saved.
  useWorkspaceDirty(dirty, async () => {
    try { if (!(await saveDrafts())) throw new Error("not saved"); }
    catch (e: any) { if (e?.message !== "not saved") toast.error(e?.message ?? "Couldn't save the allocation"); throw e; }
  });
  const onPreview = async () => {
    if (busy || !ws) return;
    setBusy("preview");
    try {
      let w: Workspace | null = ws;
      if (dirty) w = await saveDrafts();
      if (!w) return;
      const p: Preview = await lineTnaApi.preview(w.workOrder.id, {});
      setPreview(p);
      if (p.errors.length) toast.error(p.errors[0]);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't schedule the allocation");
    } finally { setBusy(null); }
  };
  const onApprove = async () => {
    if (!ws || !preview || busy) return;
    setBusy("approve");
    try {
      const r: any = await lineTnaApi.approve(ws.workOrder.id, {
        allocationIds: preview.allocations.map((a) => a.allocationId), confirm: true, version: preview.version,
      });
      applyWs(r.workspace);
      setPreview(null); setConfirmOpen(false);
      toast.success(`${r.approved} line allocation${r.approved === 1 ? "" : "s"} approved${r.planChanges?.length ? ` · Production Plan dates updated for ${r.planChanges.length} process${r.planChanges.length === 1 ? "" : "es"}` : ""}`);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't approve");
      // Changed since the preview (409): schedule again so the user reviews the current state.
      if (e?.status === 409) { setConfirmOpen(false); load(ws.workOrder.id); }
    } finally { setBusy(null); }
  };
  const onCancel = async () => {
    if (!cancelling || busy) return;
    setBusy("cancel");
    try {
      await lineTnaApi.cancel(cancelling.id, cancelReason.trim() || undefined);
      toast.success(`Line ${cancelling.lineCode} allocation cancelled`);
      setCancelling(null); setCancelReason("");
      if (ws) load(ws.workOrder.id);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't cancel");
    } finally { setBusy(null); }
  };
  const openMove = (a: Allocation) => {
    const movable = Math.max(0, Math.round((a.quantity - (a.startedQty ?? 0)) * 10000) / 10000);
    setMoving(a);
    setMove({ toLineId: null, toLineLabel: "", quantity: String(movable), plannedStart: ws?.today ?? "", reason: "" });
  };
  const onReallocate = async () => {
    if (!moving || busy || !ws) return;
    const quantity = Number(move.quantity);
    if (!move.toLineId) { toast.error("Choose the line to move the quantity to"); return; }
    if (!(quantity > 0)) { toast.error("Enter the quantity to move"); return; }
    if (!move.plannedStart) { toast.error("Enter the planned start on the new line"); return; }
    if (!move.reason.trim()) { toast.error("Enter the reason"); return; }
    setBusy("reallocate");
    try {
      const r: any = await lineTnaApi.reallocate(moving.id, { toLineId: move.toLineId, quantity, plannedStart: move.plannedStart, reason: move.reason.trim() });
      applyWs(r.workspace as Workspace);
      setPreview(null); setMoving(null);
      toast.success(`${fmtNum(quantity)} moved from line ${moving.lineCode} to ${move.toLineLabel.split(" — ")[0]}`, { description: (r.notes ?? []).join(" ") || undefined });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't reallocate");
    } finally { setBusy(null); }
  };
  const pickOrder = (id: number | null) => {
    if (dirty && !window.confirm("Discard the unsaved line allocation changes?")) return;
    setWs(null); setDrafts([]); setBaseline("[]"); setPreview(null); setWorkOrderId(id);
  };

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Line-wise TNA" />;
  const pct = orderQty > 0 ? Math.min(100, ((approvedTotal + draftTotal) / orderQty) * 100) : 0;

  return (
    <div className="space-y-4 p-4 md:p-6" data-line-tna>
      <PageHeader icon={Layers} title="Line-wise Production TNA" subtitle="Allocate a production order to lines and plan each line's processes">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-80">
            <TnaLookup source="line-tna" kind="work-order" value={workOrderId} ariaLabel="Production Order"
              display={ws?.workOrder.no ? `${ws.workOrder.no}${ws.workOrder.customer ? ` — ${ws.workOrder.customer}` : ""}` : workOrderId ? (loadError ? `Order ${workOrderId}` : "Loading…") : ""}
              placeholder="Select a Production Order with a TNA…"
              renderOption={(o) => (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="font-medium">{String(o.no ?? o.id)}</span>
                  <span className="truncate text-muted-foreground">{[o.customer, o.styleCode, o.tnaNo && `TNA ${o.tnaNo}`].filter(Boolean).join(" · ")}</span>
                  {Number(o.approvedLines) > 0 && <span className="ml-auto shrink-0 rounded bg-emerald-100 px-1 text-[10px] text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">{String(o.approvedLines)} line{Number(o.approvedLines) === 1 ? "" : "s"}</span>}
                </span>
              )}
              onChange={(o) => pickOrder(o ? Number(o.id) : null)} />
          </div>
          <Button variant="outline" size="sm" disabled={!workOrderId || loading} onClick={() => workOrderId && (!dirty || window.confirm("Discard the unsaved changes?")) && load(workOrderId)}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />Reload
          </Button>
          <Button variant="outline" size="sm" onClick={() => navigateOrOpenTab(router, `/production-tracking/line-gantt${workOrderId ? `?wo=${workOrderId}` : ""}`)}>
            <GanttChartSquare className="mr-1.5 h-3.5 w-3.5" />Grand Gantt
          </Button>
        </div>
      </PageHeader>

      {!workOrderId && (
        <div className="rounded-xl border border-dashed bg-card p-10 text-center text-sm text-muted-foreground">
          Select a Production Order above. Only orders with a TNA are listed — assign one on the <button type="button" className="font-medium text-primary underline" onClick={() => navigateOrOpenTab(router, "/production-tracking/tna")}>Production TNA</button> screen.
        </div>
      )}
      {loadError && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{loadError}</div>}
      {loading && !ws && <Skeleton className="h-40 w-full rounded-xl" />}

      {ws && (
        <>
          <section className="rounded-xl border bg-card p-4 shadow-xs" data-order-summary>
            <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <span><span className="text-muted-foreground">Order</span> <b>{ws.workOrder.no}</b></span>
              <span><span className="text-muted-foreground">Customer</span> {ws.workOrder.customer ?? "—"}</span>
              <span><span className="text-muted-foreground">Style</span> {ws.workOrder.style?.code ?? "—"}{ws.workOrder.style?.name ? ` — ${ws.workOrder.style.name}` : ""}</span>
              <span><span className="text-muted-foreground">Delivery</span> {fmtDate(ws.workOrder.deliveryDate)}</span>
              {ws.assignment && <span><span className="text-muted-foreground">TNA</span> {ws.assignment.tnaNo} · start {fmtDate(ws.assignment.startDate)}</span>}
              {ws.workOrder.closed && <span className="rounded bg-muted px-1.5 text-xs font-medium">Closed</span>}
              {dirty && <span className="text-xs font-medium text-amber-600">● Unsaved changes</span>}
            </div>
            <div className="grid gap-2 sm:grid-cols-5">
              <Stat label="Order quantity" value={fmtNum(orderQty)} />
              <Stat label="Approved on lines" value={fmtNum(approvedTotal)} tone="text-emerald-700 dark:text-emerald-300" />
              <Stat label="Draft" value={fmtNum(draftTotal)} tone="text-blue-700 dark:text-blue-300" />
              <Stat label="Not allocated" value={fmtNum(Math.max(0, remaining))} tone={remaining > 0 ? "text-amber-700 dark:text-amber-300" : undefined} />
              <Stat label="Over-allocated" value={overBy > 0 ? fmtNum(overBy) : "0"} tone={overBy > 0 ? "text-destructive" : undefined} />
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" aria-label="Allocated share of the order">
              <div className={cn("h-full", overBy > 0 ? "bg-destructive" : "bg-primary")} style={{ width: `${pct}%` }} />
            </div>
            {!ws.assignment && (
              <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                This order has no TNA — assign one on the Production TNA screen first.
              </p>
            )}
          </section>

          {ws.assignment && (
            <section className="rounded-xl border bg-card p-4 shadow-xs">
              <h2 className="mb-2 text-[15px] font-semibold text-primary">Order TNA processes</h2>
              <div className="flex flex-wrap gap-1.5" data-order-processes>
                {ws.processes.map((p) => (
                  <span key={p.id} className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs", !p.mandatory && "border-dashed")}
                    data-process-item={p.itemNo}
                    title={`${p.planStart ? `Plan ${fmtDate(p.planStart)} – ${fmtDate(p.planEnd)} · ` : "Not planned yet · "}${DURATION_RULE_LABEL[p.durationRule]}${p.durationRule === "fixed" ? ` · ${p.durationDays} d` : p.dailyCapacity ? ` · ${fmtNum(p.dailyCapacity)}/day` : ""} · follows: ${describeDependencies(p.deps, p.dependencyCondition)}`}>
                    <b className="tabular-nums">{p.itemNo}</b> {p.processName}
                    <span className="text-muted-foreground">· {p.durationRule === "fixed" ? `${p.durationDays}d` : p.durationRule === "line" ? "line cap." : "qty÷cap."}</span>
                    <span className={cn("tabular-nums", p.planStart ? "text-foreground/80" : "text-muted-foreground italic")} data-process-plan>
                      · {p.planStart ? (p.planStart === p.planEnd ? fmtDayMonth(p.planStart) : `${fmtDayMonth(p.planStart)} – ${fmtDayMonth(p.planEnd)}`) : "not planned"}
                    </span>
                    {!p.mandatory && <span className="text-muted-foreground">(optional)</span>}
                    {(() => {
                      const c = coverage.find((x) => x.p.itemNo === p.itemNo);
                      if (!c) return null;
                      return (
                        <span className={cn("tabular-nums", c.total - orderQty > 1e-6 ? "text-destructive" : c.total >= orderQty - 1e-6 ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300")}
                          title="Quantity of the lines that run this process / order quantity" data-process-coverage>
                          · {fmtNum(c.total)}/{fmtNum(orderQty)}
                        </span>
                      );
                    })()}
                  </span>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-muted-foreground">Each line runs the processes ticked in its <b>Processes</b> cell — e.g. Knitting on one line and Garment Dyeing on another. Every process&apos;s lines together cover the order quantity.</p>
            </section>
          )}

          {ws.assignment && (
            <section className="rounded-xl border bg-card p-4 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="border-l-[3px] border-primary pl-2 text-[15px] font-semibold text-primary">Line Allocation</h2>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={addDraft} disabled={!canEdit || !!busy}><Plus className="mr-1 h-3.5 w-3.5" />Add Line</Button>
                  <Button size="sm" variant="outline" onClick={() => void onSave()} disabled={!canEdit || !dirty || !!busy}>
                    {busy === "save" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}Save Draft
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void onPreview()} disabled={!drafts.length || !!busy || (dirty && !canEdit)}>
                    {busy === "preview" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Eye className="mr-1 h-3.5 w-3.5" />}Preview Schedule
                  </Button>
                  <Button size="sm" onClick={() => setConfirmOpen(true)} disabled={!access?.approve || !preview || dirty || preview.errors.length > 0 || !!busy}
                    title={!access?.approve ? "You need the line-tna: approve permission" : !preview ? "Preview the schedule first" : undefined}>
                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" />Approve
                  </Button>
                </div>
              </div>

              {problems.length > 0 && drafts.length > 0 && (
                <ul className="mb-2 space-y-0.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                  {problems.slice(0, 5).map((m) => <li key={m}>{m}</li>)}
                </ul>
              )}

              <div className="overflow-auto rounded-lg border">
                <table className="w-full min-w-[1500px] border-separate border-spacing-0 text-xs" data-allocation-grid>
                  <thead>
                    <tr>
                      <th className={th}>Status</th><th className={cn(th, "w-56")}>Line *</th><th className={cn(th, "w-28 text-right")}>Quantity *</th>
                      <th className={cn(th, "w-24")}>Colour</th><th className={cn(th, "w-20")}>Size</th><th className={cn(th, "w-20")}>Lot</th>
                      <th className={cn(th, "w-36")}>Planned Start *</th><th className={cn(th, "w-36")}>Target Completion</th>
                      <th className={cn(th, "w-44")}>Supervisor</th><th className={cn(th, "w-36")}>Team</th><th className={cn(th, "w-36")}>Processes</th>
                      <th className={cn(th, "w-44")}>Remarks</th><th className={cn(th, "w-28")}>Planned Finish</th><th className={cn(th, "w-20")} />
                    </tr>
                  </thead>
                  <tbody>
                    {approved.map((a) => (
                      <tr key={a.id} className="bg-emerald-50/40 dark:bg-emerald-950/10 [&>td]:border-b [&>td]:px-2 [&>td]:py-1.5" data-allocation-status="approved">
                        <td>
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">Approved</span>
                          {(a.startedQty ?? 0) > 0 && <div className="mt-0.5 text-[10px] text-muted-foreground" data-started={a.startedQty}>Produced {fmtNum(a.startedQty)}</div>}
                        </td>
                        <td className="font-medium">{a.lineCode} — {a.lineName}</td><td className="text-right tabular-nums">{fmtNum(a.quantity)}</td>
                        <td>{a.color ?? ""}</td><td>{a.size ?? ""}</td><td>{a.lotNo ?? ""}</td>
                        <td>{fmtDate(a.plannedStart)}</td><td>{fmtDate(a.targetEnd)}</td><td>{a.supervisorName ?? "—"}</td><td>{a.teamName ?? "—"}</td>
                        <td title={processes.filter((p) => !a.skipItemNos.includes(p.itemNo)).map((p) => `${p.itemNo}. ${p.processName}`).join("\n")}>{processLabel(a.skipItemNos)}</td><td className="truncate" title={a.remarks ?? undefined}>{a.remarks ?? ""}</td>
                        <td className={cn("tabular-nums", a.plannedFinish && ws.workOrder.deliveryDate && a.plannedFinish > ws.workOrder.deliveryDate && "font-medium text-destructive")}>{fmtDate(a.plannedFinish)}</td>
                        <td className="whitespace-nowrap">
                          {access?.approve && ws.dailyReady && !ws.workOrder.closed && (
                            <Button size="sm" variant="ghost" className="h-7" disabled={dirty || (a.startedQty ?? 0) >= a.quantity}
                              title={dirty ? "Save or discard the draft changes first" : (a.startedQty ?? 0) >= a.quantity ? "Everything on this line is already produced" : "Move unstarted quantity to another line"}
                              onClick={() => openMove(a)}><ArrowRightLeft className="mr-1 h-3.5 w-3.5" />Reallocate</Button>
                          )}
                          {access?.delete && !(a.actualEntries || a.handovers) && <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setCancelling(a); setCancelReason(""); }}><XCircle className="mr-1 h-3.5 w-3.5" />Cancel</Button>}
                        </td>
                      </tr>
                    ))}
                    {drafts.map((d, i) => (
                      <tr key={d.key} className="[&>td]:border-b [&>td]:px-1.5 [&>td]:py-1" data-allocation-status="draft" data-draft-row={i + 1}>
                        <td><span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">Draft</span></td>
                        <td>
                          <TnaLookup source="line-tna" kind="line" compact value={d.lineId} display={d.lineLabel} disabled={!canEdit} ariaLabel={`Line row ${i + 1} Line`} invalid={!d.lineId}
                            renderOption={(o) => <span className="flex flex-1 justify-between gap-2"><span>{String(o.code)} — {String(o.name)}</span><span className="text-muted-foreground">{o.dailyCapacity != null ? `${fmtNum(Number(o.dailyCapacity))}/day` : "no capacity"}</span></span>}
                            onChange={(o) => patch(d.key, { lineId: o ? Number(o.id) : null, lineLabel: o ? `${o.code} — ${o.name}` : "" })} />
                        </td>
                        <td><input className={cn(cell, "text-right tabular-nums")} value={d.quantity} inputMode="decimal" disabled={!canEdit} aria-label={`Line row ${i + 1} Quantity`}
                          onChange={(e) => patch(d.key, { quantity: e.target.value.replace(/[^\d.]/g, "") })} /></td>
                        <td><input className={cell} value={d.color} maxLength={100} disabled={!canEdit} aria-label={`Line row ${i + 1} Colour`} onChange={(e) => patch(d.key, { color: e.target.value })} /></td>
                        <td><input className={cell} value={d.size} maxLength={50} disabled={!canEdit} aria-label={`Line row ${i + 1} Size`} onChange={(e) => patch(d.key, { size: e.target.value })} /></td>
                        <td><input className={cell} value={d.lotNo} maxLength={50} disabled={!canEdit} aria-label={`Line row ${i + 1} Lot`} onChange={(e) => patch(d.key, { lotNo: e.target.value })} /></td>
                        <td><input type="date" className={cell} value={d.plannedStart} disabled={!canEdit} aria-label={`Line row ${i + 1} Planned Start`} onChange={(e) => patch(d.key, { plannedStart: e.target.value })} /></td>
                        <td><input type="date" className={cell} value={d.targetEnd} min={d.plannedStart || undefined} disabled={!canEdit} aria-label={`Line row ${i + 1} Target Completion`} onChange={(e) => patch(d.key, { targetEnd: e.target.value })} /></td>
                        <td>
                          <TnaLookup source="line-tna" kind="employee" compact value={d.supervisorEmployeeId} display={d.supervisorLabel} disabled={!canEdit} ariaLabel={`Line row ${i + 1} Supervisor`}
                            onChange={(o) => patch(d.key, { supervisorEmployeeId: o ? String(o.id) : null, supervisorLabel: (o?.name as string) ?? "" })} />
                        </td>
                        <td>
                          <TnaLookup source="line-tna" kind="team" compact value={d.teamId} display={d.teamLabel} disabled={!canEdit} ariaLabel={`Line row ${i + 1} Team`}
                            onChange={(o) => patch(d.key, { teamId: o ? Number(o.id) : null, teamLabel: (o?.name as string) ?? "" })} />
                        </td>
                        <td>
                          {processes.length ? (
                            <Popover>
                              <PopoverTrigger asChild>
                                <button type="button" className={cn(cell, "truncate text-left", processes.every((p) => d.skipItemNos.includes(p.itemNo)) && "border-destructive")}
                                  aria-label={`Line row ${i + 1} Processes`} title={processes.filter((p) => !d.skipItemNos.includes(p.itemNo)).map((p) => `${p.itemNo}. ${p.processName}`).join("\n")}>
                                  {processes.every((p) => d.skipItemNos.includes(p.itemNo)) ? "None" : processLabel(d.skipItemNos)}{manual.length ? ` · ${manual.filter((p) => (d.manualQty[String(p.itemNo)] ?? "") !== "").length}/${manual.length} qty` : ""}
                                </button>
                              </PopoverTrigger>
                              <PopoverContent className="w-80 space-y-3 p-3" align="start">
                                <div>
                                  <div className="mb-1 flex items-center justify-between">
                                    <p className="text-xs font-semibold">Processes on this line</p>
                                    {canEdit && (
                                      <span className="flex gap-2 text-[11px]">
                                        <button type="button" className="text-primary hover:underline" onClick={() => patch(d.key, { skipItemNos: [] })}>All</button>
                                        <button type="button" className="text-primary hover:underline" onClick={() => patch(d.key, { skipItemNos: processes.map((p) => p.itemNo) })}>None</button>
                                      </span>
                                    )}
                                  </div>
                                  {processes.map((p) => {
                                    const c = coverage.find((x) => x.p.itemNo === p.itemNo);
                                    return (
                                      <label key={p.itemNo} className="flex items-center gap-2 py-0.5 text-xs">
                                        <Checkbox checked={!d.skipItemNos.includes(p.itemNo)} disabled={!canEdit} aria-label={`Line row ${i + 1} run ${p.processName}`}
                                          onCheckedChange={(v) => patch(d.key, { skipItemNos: v === true ? d.skipItemNos.filter((x) => x !== p.itemNo) : [...d.skipItemNos, p.itemNo] })} />
                                        <span className="flex-1">{p.itemNo}. {p.processName}{!p.mandatory && <span className="text-muted-foreground"> (optional)</span>}</span>
                                        {c && <span className="tabular-nums text-muted-foreground">{fmtNum(c.total)}/{fmtNum(orderQty)}</span>}
                                      </label>
                                    );
                                  })}
                                  <p className="mt-1 text-[11px] text-muted-foreground">Tick the processes this line runs; leave the others to other lines (Add Line). The next line&apos;s Planned Start should come after this line finishes.</p>
                                </div>
                                {manual.length > 0 && (
                                  <div>
                                    <p className="mb-1 text-xs font-semibold">Planned quantity per process</p>
                                    {manual.map((p) => (
                                      <label key={p.itemNo} className="mb-1 grid grid-cols-[1fr_6rem] items-center gap-2 text-xs">
                                        <span className="truncate">{p.itemNo}. {p.processName}{p.unitCode ? ` (${p.unitCode})` : ""}</span>
                                        <input className={cn(cell, "text-right")} value={d.manualQty[String(p.itemNo)] ?? ""} inputMode="decimal" disabled={!canEdit || d.skipItemNos.includes(p.itemNo)}
                                          aria-label={`Line row ${i + 1} ${p.processName} quantity`}
                                          onChange={(e) => patch(d.key, { manualQty: { ...d.manualQty, [String(p.itemNo)]: e.target.value.replace(/[^\d.]/g, "") } })} />
                                      </label>
                                    ))}
                                  </div>
                                )}
                              </PopoverContent>
                            </Popover>
                          ) : <span className="px-1 text-muted-foreground">All</span>}
                        </td>
                        <td><input className={cell} value={d.remarks} maxLength={500} disabled={!canEdit} aria-label={`Line row ${i + 1} Remarks`} onChange={(e) => patch(d.key, { remarks: e.target.value })} /></td>
                        <td className="tabular-nums text-muted-foreground">{fmtDate(preview?.allocations.find((a) => a.allocationId === d.id)?.finish ?? null)}</td>
                        <td>{canEdit && <button type="button" className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label={`Remove line row ${i + 1}`}
                          onClick={() => { setDrafts((ds) => ds.filter((x) => x.key !== d.key)); setPreview(null); }}><Trash2 className="h-3.5 w-3.5" /></button>}</td>
                      </tr>
                    ))}
                    {!approved.length && !drafts.length && (
                      <tr><td colSpan={14} className="px-3 py-8 text-center text-xs text-muted-foreground">No line allocation yet — use <b>Add Line</b>.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              {(ws.reallocations?.length ?? 0) > 0 && (
                <details className="mt-3 text-xs" data-reallocations>
                  <summary className="cursor-pointer text-muted-foreground">{ws.reallocations!.length} reallocation{ws.reallocations!.length === 1 ? "" : "s"} (history)</summary>
                  <ul className="mt-1 space-y-0.5 pl-4">
                    {ws.reallocations!.map((r) => <li key={r.id}>{fmtDate(r.createdAt)} · {fmtNum(r.quantity)} from {r.fromLine} (had {fmtNum(r.fromQtyBefore)}, produced {fmtNum(r.startedQty)}) to {r.toLine} — {r.reason}</li>)}
                  </ul>
                </details>
              )}
              {cancelled.length > 0 && (
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">{cancelled.length} cancelled allocation{cancelled.length === 1 ? "" : "s"} (history)</summary>
                  <ul className="mt-1 space-y-0.5 pl-4">
                    {cancelled.map((a) => <li key={a.id}>{a.lineCode} · {fmtNum(a.quantity)} · cancelled {fmtDate(a.cancelledAt)} — {a.cancelReason ?? ""}</li>)}
                  </ul>
                </details>
              )}
            </section>
          )}

          {preview && <PreviewPanel preview={preview} />}
        </>
      )}

      <Dialog open={confirmOpen && !!preview} onOpenChange={(o) => { if (!busy) setConfirmOpen(o); }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Approve {preview?.allocations.length} line allocation{preview?.allocations.length === 1 ? "" : "s"}?</DialogTitle>
            <DialogDescription>The line process records are generated from the schedule below. Production quantities are not changed.</DialogDescription>
          </DialogHeader>
          {preview && (
            <div className="max-h-[50vh] space-y-3 overflow-auto text-sm">
              {preview.planChanges.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-semibold">Production Plan dates that will change</p>
                  <table className="w-full text-xs" data-plan-changes>
                    <thead><tr className="text-left text-muted-foreground"><th className="py-1">Process</th><th>Now</th><th>After approval</th></tr></thead>
                    <tbody>
                      {preview.planChanges.map((c) => (
                        <tr key={c.processId} className="border-t">
                          <td className="py-1">{c.processName}</td>
                          <td>{c.before ? `${fmtDate(c.before.start)} – ${fmtDate(c.before.end)}` : "not planned"}</td>
                          <td className="font-medium">{fmtDate(c.after.start)} – {fmtDate(c.after.end)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.warnings.length > 0 && (
                <ul className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  {preview.warnings.map((w) => <li key={w} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</li>)}
                </ul>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={!!busy}>Back</Button>
            <Button onClick={() => void onApprove()} disabled={!!busy}>{busy === "approve" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Confirm &amp; Approve</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!cancelling} onOpenChange={(o) => { if (!o && !busy) setCancelling(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel line {cancelling?.lineCode} allocation?</DialogTitle>
            <DialogDescription>It is kept as history. Not possible once the line has production (use Reallocate then). The Production Plan dates follow the lines that stay approved.</DialogDescription>
          </DialogHeader>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Reason <span className="text-destructive">*</span></span>
            <Textarea value={cancelReason} maxLength={500} onChange={(e) => setCancelReason(e.target.value)} aria-label="Cancel reason" /></label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(null)} disabled={!!busy}>Back</Button>
            <Button variant="destructive" onClick={() => void onCancel()} disabled={!!busy || !cancelReason.trim()}>{busy === "cancel" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Cancel allocation</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!moving} onOpenChange={(o) => { if (!o && !busy) setMoving(null); }}>
        <DialogContent className="sm:max-w-md" data-reallocate-dialog>
          <DialogHeader>
            <DialogTitle>Reallocate from line {moving?.lineCode}</DialogTitle>
            <DialogDescription>
              Only quantity not yet produced on this line can move ({fmtNum(moving ? Math.max(0, moving.quantity - (moving.startedQty ?? 0)) : 0)} of {fmtNum(moving?.quantity)}).
              It becomes a draft on the new line — preview and approve it there. Daily actuals stay where they were recorded.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="text-sm"><span className="mb-1 block text-xs font-medium">To line <span className="text-destructive">*</span></span>
              <TnaLookup source="line-tna" kind="line" value={move.toLineId} display={move.toLineLabel} ariaLabel="Reallocate to line"
                onChange={(o) => setMove((m) => ({ ...m, toLineId: o ? Number(o.id) : null, toLineLabel: o ? `${o.code} — ${o.name}` : "" }))} /></div>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Quantity <span className="text-destructive">*</span></span>
                <Input type="number" min={0} step="any" value={move.quantity} onChange={(e) => setMove((m) => ({ ...m, quantity: e.target.value }))} aria-label="Quantity to move" /></label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Planned start <span className="text-destructive">*</span></span>
                <Input type="date" value={move.plannedStart} onChange={(e) => setMove((m) => ({ ...m, plannedStart: e.target.value }))} aria-label="Planned start on the new line" /></label>
            </div>
            <label className="text-sm"><span className="mb-1 block text-xs font-medium">Reason <span className="text-destructive">*</span></span>
              <Textarea value={move.reason} maxLength={500} onChange={(e) => setMove((m) => ({ ...m, reason: e.target.value }))} aria-label="Reallocation reason" /></label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMoving(null)} disabled={!!busy}>Back</Button>
            <Button onClick={() => void onReallocate()} disabled={!!busy || !move.toLineId || !move.reason.trim() || !(Number(move.quantity) > 0)}>
              {busy === "reallocate" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Reallocate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PreviewPanel({ preview }: { preview: Preview }) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" data-schedule-preview>
      <h2 className="flex items-center gap-2 text-[15px] font-semibold text-primary"><CalendarClock className="h-4 w-4" />Schedule preview <span className="text-xs font-normal text-muted-foreground">(dates are not applied until you approve)</span></h2>
      {preview.errors.length > 0 && (
        <ul className="space-y-0.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
          {preview.errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
      {preview.warnings.length > 0 && (
        <ul className="space-y-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-preview-warnings>
          {preview.warnings.map((w) => <li key={w} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</li>)}
        </ul>
      )}
      {preview.allocations.map((a) => (
        <div key={a.allocationId} className="rounded-lg border" data-preview-line={a.lineCode}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/40 px-3 py-2 text-xs">
            <b className="text-sm">{a.lineCode}</b><span>{a.lineName}</span><span>Qty {fmtNum(a.quantity)}</span>
            {[a.color, a.size, a.lotNo].some(Boolean) && <span>{[a.color, a.size, a.lotNo].filter(Boolean).join(" / ")}</span>}
            <span>Start {fmtDate(a.plannedStart)}</span>
            <span className={cn("font-medium", a.delayDays > 0 && "text-destructive")}>Finish {fmtDate(a.finish)}{a.targetEnd ? ` (target ${fmtDate(a.targetEnd)})` : ""}</span>
          </div>
          {a.processes.length > 0 ? (
            <table className="w-full text-xs">
              <thead><tr className="text-left text-muted-foreground [&>th]:px-3 [&>th]:py-1 [&>th]:font-medium">
                <th>#</th><th>Process</th><th>Follows</th><th>Rule</th><th className="text-right">Qty</th><th className="text-right">Working days</th><th>Start</th><th>End</th><th className="text-right">Float</th><th>Critical</th>
              </tr></thead>
              <tbody>
                {a.processes.map((p) => (
                  <tr key={p.itemNo} className={cn("border-t [&>td]:px-3 [&>td]:py-1", p.critical && "bg-red-50/60 dark:bg-red-950/20")}>
                    <td className="tabular-nums">{p.itemNo}</td><td className="font-medium">{p.processName}</td>
                    <td className="text-muted-foreground">{describeDependencies(p.deps, p.dependencyCondition)}</td>
                    <td>{DURATION_RULE_LABEL[p.durationRule]}{p.dailyCapacity ? ` · ${fmtNum(p.dailyCapacity)}/day` : ""}</td>
                    <td className="text-right tabular-nums">{fmtNum(p.plannedQty)}{p.unitCode ? ` ${p.unitCode}` : ""}</td>
                    <td className="text-right tabular-nums" title="Working days the process occupies">{p.productionDays}</td>
                    <td>{fmtDate(p.plannedStart)}</td><td>{fmtDate(p.plannedEnd)}</td>
                    <td className="text-right tabular-nums">{p.floatDays}</td>
                    <td>{p.critical ? <span className="font-medium text-red-700 dark:text-red-300">Critical</span> : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="px-3 py-3 text-xs text-muted-foreground">Not scheduled — fix the errors above.</p>}
        </div>
      ))}
      {preview.planChanges.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><ClipboardList className="h-3.5 w-3.5" />Approving updates the Production Plan dates of {preview.planChanges.length} process{preview.planChanges.length === 1 ? "" : "es"} (you confirm them first).</p>
      )}
    </section>
  );
}
