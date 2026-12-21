"use client";

// One order's complete production journey: header figures, a horizontal timeline of connected stages
// (green completed · blue in progress · grey pending · red delayed · orange attention), a stage
// breakdown table, the selected stage's transactions (loaded on click) and — for users allowed to —
// the Production Plan editor (planned quantity / start / end per Process, saved to the Work Order).
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { loadProductionTrackingAccess } from "@/lib/production-tracking/nav";
import { OrderLinePanel } from "./line-tna/order-lines";
import { cn } from "@/lib/utils";
import {
  PLANNED_FROM, STATUS_LABEL, STATUS_TONE, fmtDate, fmtQty, fmtShortDate, qtyWithUnit,
  type OrderSnapshot, type Stage,
} from "@/lib/production-tracking/types";
import { ErrorState, ProgressBar, StatusBadge, useReport } from "./shared";
import {
  AlertTriangle, CalendarDays, Check, Clock, Flag, Layers, Loader2, Package, Scissors,
  Shirt, Truck, Box, Waves, CalendarCog, Info,
} from "lucide-react";

const GROUP_ICON: Record<Stage["group"], typeof Check> = {
  yarn: Waves, fabric: Layers, cutting: Scissors, process: Shirt, outside: Box, packing: Package, dispatch: Truck,
};

function dateRange(s: Stage) {
  const start = s.actualStart ?? s.plan?.start ?? null;
  const end = s.actualEnd ?? s.plan?.end ?? null;
  if (!start && !end) return null;
  return `${fmtShortDate(start)} – ${fmtShortDate(end)}`;
}

export function OrderLifecycle({ orderId, initial, compact = false }: { orderId: number; initial?: OrderSnapshot; compact?: boolean }) {
  const [version, setVersion] = useState(0);
  const { data, loading, error, reload } = useReport<OrderSnapshot>(
    () => (version === 0 && initial ? Promise.resolve(initial) : (productionTrackingApi.order(orderId) as Promise<OrderSnapshot>)),
    [orderId, version],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [canPlan, setCanPlan] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  useEffect(() => { void loadProductionTrackingAccess().then((a) => setCanPlan(a.updatePlan)); }, []);

  if (!data && loading) return <div className="space-y-2 p-3" aria-busy="true"><Skeleton className="h-16 w-full" /><Skeleton className="h-24 w-full" /></div>;
  if (!data) return <ErrorState error={error} onRetry={reload} />;

  const stages = data.stages.filter((s) => s.status !== "no-data");
  const hidden = data.stages.length - stages.length;
  const dispatch = data.stages.find((s) => s.group === "dispatch");
  const sel = data.stages.find((s) => s.key === selected) ?? null;

  return (
    <div className="space-y-3" data-order-lifecycle={data.id}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-2 flex items-center gap-2 border-l-4 border-blue-600 pl-2">
          <span className="text-sm font-semibold">Order {data.workOrderNo ?? `#${data.id}`} — Complete Production Journey</span>
          <StatusBadge status={data.status} />
        </div>
        <Fact icon={Package} label="Order Qty" value={qtyWithUnit(data.orderQty, "Pcs")} hint={data.orderQtySource === "header" ? "Work Order quantity (no Manufacturing Quantities entered)" : data.orderQtySource === "none" ? "No order quantity entered" : "Manufacturing Quantities"} />
        <Fact icon={Truck} label="Dispatch Balance" value={qtyWithUnit(dispatch?.remaining ?? null, "Pcs")} />
        <Fact icon={CalendarDays} label="Order Date" value={fmtDate(data.orderDate)} />
        <Fact icon={Flag} label="Dispatch Target" value={fmtDate(data.deliveryDate)} />
        {!compact && <Fact icon={Shirt} label="Customer · Style" value={`${data.customer.name ?? "—"} · ${data.style.code ?? data.style.name ?? "—"}`} />}
        {canPlan && (
          <Button size="sm" variant="outline" className="pt-no-print ml-auto h-8 text-xs" onClick={() => setPlanOpen(true)} data-open-plan>
            <CalendarCog className="mr-1 h-3.5 w-3.5" />Production Plan
          </Button>
        )}
      </div>
      {data.warnings.length > 0 && (
        <div className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200" role="note">
          {data.warnings.map((w) => <div key={w}>{w}</div>)}
        </div>
      )}

      {/* Timeline */}
      {stages.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground" data-lifecycle-empty>
          Nothing has been planned or booked for this order yet (no quantities, production entries or packing lists).
        </div>
      ) : (
        <div className="pt-scroll overflow-x-auto rounded-xl border bg-gradient-to-b from-blue-50/40 to-transparent p-4 dark:from-blue-950/20" data-lifecycle-timeline>
          <ol className="flex min-w-max items-start">
            {stages.map((s, i) => {
              const t = STATUS_TONE[s.status];
              const Icon = s.status === "completed" ? Check : s.status === "delayed" ? AlertTriangle : s.status === "attention" ? Clock : GROUP_ICON[s.group];
              const range = dateRange(s);
              const next = stages[i + 1];
              return (
                <li key={s.key} className="relative flex w-40 flex-col items-center px-1 text-center">
                  {next && <span aria-hidden className={cn("absolute left-1/2 top-4 h-0.5 w-full", s.status === "completed" ? "bg-emerald-500" : "bg-border")} />}
                  <button type="button" onClick={() => setSelected((k) => (k === s.key ? null : s.key))} aria-pressed={selected === s.key}
                    className={cn("relative z-10 flex h-8 w-8 items-center justify-center rounded-full text-white shadow-sm ring-4 ring-background transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-primary", t.bar, selected === s.key && "outline outline-2 outline-offset-2 outline-primary")}
                    title={`${s.name} — ${STATUS_LABEL[s.status]} (click for details)`} data-timeline-stage={s.key} data-status={s.status}>
                    <Icon className="h-4 w-4" />
                  </button>
                  <div className={cn("mt-2 text-xs font-semibold leading-tight", t.text)}>{s.name}</div>
                  <div className="text-[11px] leading-tight">{fmtQty(s.completed)} / {fmtQty(s.planned)}{s.unit ? ` ${s.unit}` : ""}</div>
                  <div className={cn("text-[11px] leading-tight", t.text)}>{s.percent != null ? `(${s.percent}%)` : ""}{s.delayDays ? ` +${s.delayDays} d` : ""}</div>
                  {range && <div className="mt-0.5 text-[10.5px] text-muted-foreground">{range}</div>}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {hidden > 0 && <p className="text-[11px] text-muted-foreground">{hidden} stage{hidden === 1 ? "" : "s"} with nothing planned or booked for this order {hidden === 1 ? "is" : "are"} not shown.</p>}

      {/* Breakdown */}
      {!compact && stages.length > 0 && <StageTable stages={stages} selected={selected} onSelect={setSelected} />}
      {sel && <StageDetail orderId={data.id} stage={sel} onClose={() => setSelected(null)} />}
      {!compact && <OrderLinePanel orderId={data.id} version={version} />}

      {canPlan && planOpen && (
        <ProductionPlanDialog orderId={data.id} orderNo={data.workOrderNo} orderQty={data.orderQty} open={planOpen}
          onClose={(saved) => { setPlanOpen(false); if (saved) setVersion((v) => v + 1); }} />
      )}
      {loading && data && <p className="pt-no-print flex items-center gap-1 text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Updating…</p>}
    </div>
  );
}

function Fact({ icon: Icon, label, value, hint }: { icon: typeof Check; label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5" title={hint}>
      <Icon className="h-4 w-4 text-blue-700 dark:text-blue-300" />
      <div className="leading-tight"><div className="text-[10.5px] text-muted-foreground">{label}</div><div className="text-xs font-semibold">{value}</div></div>
    </div>
  );
}

function StageTable({ stages, selected, onSelect }: { stages: Stage[]; selected: string | null; onSelect: (k: string) => void }) {
  const th = "px-2 py-1.5 text-left text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground";
  const td = "px-2 py-1.5 text-xs";
  return (
    <div className="pt-scroll overflow-x-auto rounded-lg border" data-stage-table>
      <table className="w-full min-w-[980px] border-collapse">
        <thead className="bg-muted/60"><tr>
          <th className={th}>Stage</th><th className={cn(th, "text-right")}>Planned</th><th className={cn(th, "text-right")}>Completed</th><th className={cn(th, "text-right")}>Remaining</th>
          <th className={th}>Progress</th><th className={th}>Planned Start</th><th className={th}>Planned End</th><th className={th}>Actual Start</th><th className={th}>Actual End</th><th className={th}>Status</th>
        </tr></thead>
        <tbody>
          {stages.map((s) => (
            <tr key={s.key} onClick={() => onSelect(s.key)} className={cn("cursor-pointer border-t hover:bg-muted/40", selected === s.key && "bg-blue-50/60 dark:bg-blue-950/30")} data-stage-row={s.key}>
              <td className={cn(td, "font-medium")}>
                {s.name}{s.unit && !s.name.includes(`${s.unit}`) && <span className="ml-1 text-muted-foreground">({s.unit})</span>}
                {s.plannedSource && <div className="text-[10.5px] font-normal text-muted-foreground">Planned: {PLANNED_FROM[s.plannedSource]}</div>}
              </td>
              <td className={cn(td, "text-right tabular-nums")}>{fmtQty(s.planned)}</td>
              <td className={cn(td, "text-right tabular-nums")}>{fmtQty(s.completed)}</td>
              <td className={cn(td, "text-right tabular-nums")}>{fmtQty(s.remaining)}</td>
              <td className={cn(td, "w-36")}><div className="mb-0.5 text-[11px]">{s.percent != null ? `${s.percent}%` : "—"}</div><ProgressBar percent={s.percent} status={s.status} /></td>
              <td className={td}>{fmtDate(s.plan?.start)}</td>
              <td className={td}>{fmtDate(s.plan?.end)}</td>
              <td className={td}>{fmtDate(s.actualStart)}</td>
              <td className={td}>{fmtDate(s.actualEnd)}</td>
              <td className={td}><StatusBadge status={s.status} />{s.delayDays ? <span className="ml-1 text-[11px] font-medium text-red-700 dark:text-red-300">{s.delayDays} d late</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TX_COLUMNS: Record<string, { key: string; label: string; num?: boolean; date?: boolean }[]> = {
  process: [{ key: "date", label: "Date", date: true }, { key: "movement", label: "Movement" }, { key: "factory", label: "Factory" }, { key: "color", label: "Color" }, { key: "quality", label: "Quality" }, { key: "documentNo", label: "Document No" }, { key: "quantity", label: "Quantity (Pcs)", num: true }],
  packing: [{ key: "packagingNo", label: "Packing No" }, { key: "packagingDate", label: "Packing Date", date: true }, { key: "packedQty", label: "Packed (Pcs)", num: true }, { key: "shipped", label: "Shipped" }, { key: "receiptNo", label: "Dispatch Ref." }],
  dispatch: [{ key: "packagingNo", label: "Packing No" }, { key: "receiptNo", label: "Dispatch Ref." }, { key: "receiptDate", label: "Dispatch Date", date: true }, { key: "shipmentDate", label: "Shipment Date", date: true }, { key: "packedQty", label: "Dispatched (Pcs)", num: true }],
  cutting: [{ key: "color", label: "Color" }, { key: "orderQty", label: "Order (Pcs)", num: true }, { key: "willBeCutQty", label: "Will Be Cut", num: true }, { key: "cutQty", label: "Cut", num: true }],
  yarn: [{ key: "code", label: "Code" }, { key: "name", label: "Material" }, { key: "unit", label: "Unit" }, { key: "required", label: "Required", num: true }, { key: "ordered", label: "Ordered", num: true }, { key: "received", label: "Received", num: true }, { key: "balance", label: "Balance", num: true }],
  fabric: [{ key: "code", label: "Code" }, { key: "name", label: "Material" }, { key: "materialColor", label: "Color" }, { key: "unit", label: "Unit" }, { key: "required", label: "Required", num: true }, { key: "ordered", label: "Ordered", num: true }, { key: "received", label: "Received", num: true }, { key: "balance", label: "Balance", num: true }],
  outside: [{ key: "receiptNo", label: "Receipt No" }, { key: "date", label: "Date", date: true }, { key: "subcontractor", label: "Subcontractor" }, { key: "partyNo", label: "Party No" }, { key: "item", label: "Item" }, { key: "sent", label: "Sent", num: true }, { key: "received", label: "Received", num: true }, { key: "returned", label: "Returned", num: true }],
};

function StageDetail({ orderId, stage, onClose }: { orderId: number; stage: Stage; onClose: () => void }) {
  const { data, loading, error, reload } = useReport<any>(() => productionTrackingApi.stage(orderId, stage.key), [orderId, stage.key]);
  const cols = TX_COLUMNS[data?.kind ?? stage.group] ?? [];
  return (
    <div className="rounded-lg border bg-card p-3" data-stage-detail={stage.key}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{stage.name}</span>
        <StatusBadge status={stage.status} />
        <span className="text-xs text-muted-foreground">Planned {qtyWithUnit(stage.planned, stage.unit)} · Completed {qtyWithUnit(stage.completed, stage.unit)} · Remaining {qtyWithUnit(stage.remaining, stage.unit)}</span>
        {stage.extra && stage.group === "process" && (
          <span className="text-xs text-muted-foreground">· Sent {fmtQty(stage.extra.sent)} · Received {fmtQty(stage.extra.received)} · Returned (repair) {fmtQty(stage.extra.returned)}</span>
        )}
        <Button size="sm" variant="ghost" className="pt-no-print ml-auto h-7 text-xs" onClick={onClose}>Close</Button>
      </div>
      {stage.group === "process" && (
        <p className="mb-2 flex items-start gap-1 text-[11px] text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />Completed = Received − pieces sent back for repair (Order Manufacturing Entry). A piece is counted once even when booked in several entries.</p>
      )}
      {loading && !data ? <Skeleton className="h-16 w-full" /> : error ? <ErrorState error={error} onRetry={reload} /> : !data?.rows?.length ? (
        <p className="py-3 text-center text-xs text-muted-foreground" data-stage-tx-empty>No transactions for this stage yet.</p>
      ) : (
        <div className="pt-scroll max-h-72 overflow-auto rounded border">
          <table className="w-full border-collapse text-xs" data-stage-tx>
            <thead className="sticky top-0 bg-muted"><tr>{cols.map((c) => <th key={c.key} className={cn("px-2 py-1 text-left font-semibold", c.num && "text-right")}>{c.label}</th>)}</tr></thead>
            <tbody>
              {data.rows.map((r: any, i: number) => (
                <tr key={r.id ?? i} className="border-t">
                  {cols.map((c) => {
                    const v = r[c.key];
                    return <td key={c.key} className={cn("px-2 py-1", c.num && "text-right tabular-nums")}>{c.num ? fmtQty(v) : c.date ? fmtDate(v) : typeof v === "boolean" ? (v ? "Yes" : "No") : v ?? "—"}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data?.source === "calculated" && <p className="mt-1 text-[11px] text-muted-foreground">Requirement calculated live from the BOM — not saved on the Requirements screen yet.</p>}
    </div>
  );
}

interface PlanDraft { processId: number; name: string; quantity: string; start: string; end: string; explanation: string }

export function ProductionPlanDialog({ orderId, orderNo, orderQty, open, onClose }: { orderId: number; orderNo: string | null; orderQty: number; open: boolean; onClose: (saved: boolean) => void }) {
  const [rows, setRows] = useState<PlanDraft[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([productionTrackingApi.processes(), productionTrackingApi.plan(orderId)]).then(([procs, plan]: any[]) => {
      if (!live) return;
      const byProcess = new Map<number, any>((plan?.rows ?? []).map((r: any) => [r.processId, r]));
      setRows((procs ?? []).map((p: any) => {
        const r = byProcess.get(p.id);
        return { processId: p.id, name: p.name, quantity: r?.quantity != null ? String(r.quantity) : "", start: r?.start ?? "", end: r?.end ?? "", explanation: r?.explanation ?? "" };
      }));
    }).catch((e) => { if (live) setError(e?.message || "Couldn't load the plan"); });
    return () => { live = false; };
  }, [orderId]);
  const set = (i: number, k: keyof PlanDraft, v: string) => setRows((rs) => rs && rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const invalid = useMemo(() => (rows ?? []).find((r) => r.start && r.end && r.start > r.end), [rows]);
  const save = async () => {
    if (!rows || saving) return;
    setSaving(true); setError(null);
    try {
      const payload = rows.filter((r) => r.quantity.trim() || r.start || r.end).map((r) => ({
        processId: r.processId, quantity: r.quantity.trim() ? Number(r.quantity) : null, start: r.start || null, end: r.end || null, explanation: r.explanation.trim() || null,
      }));
      await productionTrackingApi.savePlan(orderId, payload);
      toast.success("Production Plan saved");
      onClose(true);
    } catch (e: any) {
      setError(e?.message || "Save failed");
    } finally { setSaving(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(false); }}>
      <DialogContent className="max-w-3xl" data-plan-dialog>
        <DialogHeader>
          <DialogTitle>Production Plan — {orderNo ?? `Order #${orderId}`}</DialogTitle>
          <DialogDescription>Planned quantity and dates per process. Leave a process empty when it is not planned. An empty quantity plans the order quantity ({fmtQty(orderQty)} Pcs). Saving changes no production figure.</DialogDescription>
        </DialogHeader>
        {!rows ? (error ? <p className="text-sm text-destructive">{error}</p> : <Skeleton className="h-40 w-full" />) : (
          <div className="max-h-[55vh] overflow-auto rounded border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted"><tr>
                <th className="px-2 py-1.5 text-left">Process</th><th className="px-2 py-1.5 text-left">Planned Qty (Pcs)</th><th className="px-2 py-1.5 text-left">Planned Start</th><th className="px-2 py-1.5 text-left">Planned End</th><th className="px-2 py-1.5 text-left">Explanation</th>
              </tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.processId} className="border-t" data-plan-row={r.processId}>
                    <td className="px-2 py-1 font-medium">{r.name}</td>
                    <td className="px-2 py-1"><Input type="number" min={0} className="h-7 w-28 text-xs" value={r.quantity} onChange={(e) => set(i, "quantity", e.target.value)} placeholder={fmtQty(orderQty)} data-plan-field="quantity" /></td>
                    <td className="px-2 py-1"><Input type="date" className="h-7 text-xs" value={r.start} onChange={(e) => set(i, "start", e.target.value)} data-plan-field="start" /></td>
                    <td className="px-2 py-1"><Input type="date" className={cn("h-7 text-xs", r.start && r.end && r.start > r.end && "border-destructive")} value={r.end} onChange={(e) => set(i, "end", e.target.value)} data-plan-field="end" /></td>
                    <td className="px-2 py-1"><Input className="h-7 text-xs" value={r.explanation} onChange={(e) => set(i, "explanation", e.target.value)} maxLength={500} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {invalid && <p className="text-xs text-destructive">{invalid.name}: Planned Start must be on or before Planned End.</p>}
        {error && rows && <p className="text-xs text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose(false)} disabled={saving}>Cancel</Button>
          <Button onClick={() => void save()} disabled={!rows || saving || !!invalid} data-plan-save>{saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Save Plan</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

