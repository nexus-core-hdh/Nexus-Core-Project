"use client";

// Production TNA → Assign to Production Order. Shows exactly what will happen before anything is written: the dates
// each process gets (Start Date + durations on the company's working days, Previous Order No chain), the Production
// Plan that will be replaced (user decision 2026-12-12: replace only after confirmation; a kept process keeps its
// planned quantity), the order's current TNA, and which processes already have production entries.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, Info, Link2, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import type { AssignPreview, RefOption } from "@/lib/production-tna/types";
import { TnaLookup } from "./tna-lookup";

export function AssignDialog({ open, onOpenChange, tna, initialWorkOrder, onAssigned }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  tna: { id: number; tnaNo: string; explanation: string };
  /** Re-assign: the order is preselected. */
  initialWorkOrder?: { id: number; no: string | null } | null;
  onAssigned: () => void;
}) {
  const [wo, setWo] = useState<{ id: number; label: string; orderDate?: string | null } | null>(null);
  const [startDate, setStartDate] = useState("");
  const [preview, setPreview] = useState<AssignPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setWo(initialWorkOrder ? { id: initialWorkOrder.id, label: initialWorkOrder.no ?? `#${initialWorkOrder.id}` } : null);
    setStartDate(""); setPreview(null); setError(null); setConfirm(false);
  }, [open, initialWorkOrder]);

  useEffect(() => {
    if (!open || !wo) { setPreview(null); return; }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      productionTnaApi.preview(tna.id, { workOrderId: wo.id, startDate: startDate || undefined })
        .then((p: AssignPreview) => { if (!live) return; setPreview(p); setError(null); if (!startDate) setStartDate(p.startDate); setConfirm(false); })
        .catch((e) => { if (live) { setPreview(null); setError(e?.message ?? "Couldn't prepare the assignment"); } })
        .finally(() => { if (live) setLoading(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [open, wo, startDate, tna.id]);

  const canAssign = !!preview && !preview.errors.length && (!preview.needsConfirm || confirm) && !saving && !loading;
  const assign = async () => {
    if (!preview || !wo) return;
    setSaving(true);
    try {
      await productionTnaApi.assign(tna.id, { workOrderId: wo.id, startDate: preview.startDate, confirm: preview.needsConfirm ? true : undefined });
      toast.success(`TNA ${tna.tnaNo} assigned to ${preview.workOrder.no}`, { description: "Order process records and Production Plan dates created." });
      onAssigned();
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't assign the TNA");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-tna-assign>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Link2 className="h-4 w-4 text-primary" />Assign TNA {tna.tnaNo} to a Production Order</DialogTitle>
          <DialogDescription>{tna.explanation} — the order gets its own copy of the processes with planned dates; later edits to this TNA never change it.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <div className="space-y-1.5">
            <Label className="text-xs">Production Order <span className="text-destructive">*</span></Label>
            <TnaLookup kind="work-order" value={wo?.id ?? null} display={wo?.label ?? ""} placeholder="Search order no., customer or style…" allowClear={!initialWorkOrder}
              disabled={!!initialWorkOrder || saving}
              onChange={(o: RefOption | null) => { setWo(o ? { id: Number(o.id), label: String(o.no ?? o.id), orderDate: (o.orderDate as string) ?? null } : null); setStartDate(""); }}
              renderOption={(o) => (
                <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span className="truncate"><b>{String(o.no ?? "")}</b>{o.customer ? ` · ${o.customer}` : ""}{o.styleCode ? ` · ${o.styleCode}` : ""}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{o.closed ? "Closed" : o.currentTnaNo ? `TNA ${o.currentTnaNo}` : ""}</span>
                </div>
              )} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="tna-start">Start Date</Label>
            <Input id="tna-start" type="date" className="h-9" value={startDate} disabled={!wo || saving} onChange={(e) => setStartDate(e.target.value)} />
          </div>
        </div>

        {!wo && <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">Choose the Production Order this TNA plans.</p>}
        {wo && loading && <div className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Calculating the plan…</div>}
        {wo && !loading && error && <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">{error}</p>}

        {preview && !loading && (
          <div className="space-y-3">
            {preview.errors.map((m) => <p key={m} className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive" role="alert"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{m}</p>)}
            {preview.warnings.map((m) => <p key={m} className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{m}</p>)}

            <div className="rounded-lg border">
              <div className="flex items-center justify-between border-b bg-muted/40 px-3 py-2 text-xs">
                <span className="flex items-center gap-1.5 font-medium"><CalendarClock className="h-3.5 w-3.5" />Planned processes for {preview.workOrder.no}</span>
                <span className="text-muted-foreground">Finish {fmtDate(preview.finishDate)}</span>
              </div>
              <div className="max-h-56 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-background text-[11px] text-muted-foreground">
                    <tr className="[&>th]:px-3 [&>th]:py-1.5 [&>th]:text-left"><th>#</th><th>Process</th><th>Follows</th><th className="!text-center">Days</th><th>Planned Start</th><th>Planned End</th></tr>
                  </thead>
                  <tbody>
                    {preview.lines.map((l) => (
                      <tr key={l.itemNo} className="border-t [&>td]:px-3 [&>td]:py-1.5">
                        <td className="tabular-nums">{l.itemNo}</td>
                        <td>{l.processCode ? `${l.processCode} ` : ""}{l.processName}{l.activityExplanation && l.activityExplanation !== l.processName ? <span className="text-muted-foreground"> · {l.activityExplanation}</span> : null}</td>
                        <td className="tabular-nums text-muted-foreground">{l.previousOrderNo ?? "—"}</td>
                        <td className="text-center tabular-nums">{l.durationDays}</td>
                        <td className="tabular-nums">{fmtDate(l.start)}</td>
                        <td className="tabular-nums">{fmtDate(l.end)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {preview.needsConfirm && (
              <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-50/60 p-3 text-xs dark:bg-amber-950/20" data-tna-replace>
                <p className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200"><AlertTriangle className="h-3.5 w-3.5" />This order already has a plan</p>
                {preview.currentAssignment && <p>It uses TNA <b>{preview.currentAssignment.tnaNo}</b> (from {fmtDate(preview.currentAssignment.startDate)}). That assignment is closed and kept in history.</p>}
                {preview.existingPlan.length > 0 && (
                  <div>
                    <p className="mb-1">Its Production Plan below is replaced by the dates above. Processes not in this TNA are removed from the plan (kept in history). A planned quantity of a process that stays is kept.</p>
                    <ul className="grid gap-0.5 sm:grid-cols-2">
                      {preview.existingPlan.map((p) => <li key={p.id} className="truncate">• {p.processName ?? `Process ${p.processId}`}: {fmtDate(p.start)} → {fmtDate(p.end)}{p.quantity != null ? ` · ${fmtQty(p.quantity)}` : ""}</li>)}
                    </ul>
                  </div>
                )}
                {preview.processesWithProduction.length > 0 && <p>Production is already recorded for: <b>{preview.processesWithProduction.join(", ")}</b>. It is never changed — only the plan dates are.</p>}
                <label className="flex cursor-pointer items-center gap-2 pt-1 font-medium">
                  <Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} aria-label="Confirm replacing the existing plan" />
                  Replace the existing plan of {preview.workOrder.no}
                </label>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={assign} disabled={!canAssign}>{saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Assign TNA</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
