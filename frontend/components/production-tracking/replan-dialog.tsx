"use client";

// "Re-plan following processes" (user decision 2026-12-14): a late process pushes the not-started processes after it
// forward, keeping their working-day durations. Shared by Production TNA (moves the Work Order's Production Plan) and
// Sample Production Tracking (moves the Sampling Flow's planned dates and Delivery). The dialog shows the server's
// preview; nothing is written until Confirm, and Confirm sends the previewed version, so a plan that changed in
// between is refused (409) and the fresh preview is shown instead. Actual dates are never changed.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, CalendarClock, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/production-tracking/types";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { sampleProductionApi } from "@/lib/sample-production/api";

export interface ReplanPreview {
  version: string;
  changes: { key: string; itemNo: number; after: number; processName: string | null; afterName: string | null; from: { start: string; end: string }; to: { start: string; end: string }; shiftDays: number }[];
  /** Sample flows: the Delivery date follows the last process. */
  deliveryDate?: { from: string | null; to: string | null } | null;
  /** Production orders: the order's delivery and whether the projected finish passes it (it is not changed). */
  orderDelivery?: string | null;
  projectedFinish?: string | null;
  lateForDelivery?: boolean;
  /** False when the flow / order can't be re-planned (e.g. not the active flow). */
  active?: boolean;
}

export function ReplanDialog({ open, onOpenChange, subject, load, apply, canApply, onApplied }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** e.g. "W/O 1234" or "Sample SPC-001". */
  subject: string;
  load: () => Promise<ReplanPreview>;
  apply: (version: string) => Promise<unknown>;
  canApply: boolean;
  onApplied: () => void;
}) {
  const [preview, setPreview] = useState<ReplanPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchPreview = useCallback(async () => {
    setLoading(true);
    try { setPreview(await load()); setError(null); }
    catch (e: any) { setError(e?.message ?? "Couldn't prepare the re-plan"); }
    finally { setLoading(false); }
  }, [load]);

  useEffect(() => {
    if (!open) return;
    setPreview(null); setNotice(null);
    void fetchPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await apply(preview.version);
      toast.success(`${preview.changes.length} process${preview.changes.length === 1 ? "" : "es"} re-planned`);
      onOpenChange(false);
      onApplied();
    } catch (e: any) {
      if (e?.status === 409) {
        setNotice("The dates changed since this preview (a new entry or edit). Here is the updated re-plan — review it and confirm again.");
        await fetchPreview();
      } else toast.error(e?.message ?? "Couldn't re-plan");
    } finally { setBusy(false); }
  };

  const changes = preview?.changes ?? [];
  const delivery = preview?.deliveryDate;
  const deliveryMoves = !!delivery?.to && delivery.to !== delivery.from;
  const inactive = preview?.active === false;

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-3xl" data-testid="replan-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarClock className="h-4 w-4" />Re-plan following processes — {subject}</DialogTitle>
          <DialogDescription>
            A late process pushes the processes after it that haven&apos;t started yet; each keeps its working-day duration.
            Started and completed processes keep their dates, and actual dates are never changed. Nothing is saved until you confirm.
          </DialogDescription>
        </DialogHeader>
        {notice && <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">{notice}</div>}
        {loading && !preview ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Working out the new dates…</div>
        ) : error ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-3 text-sm text-destructive">
            {error} <Button size="sm" variant="outline" className="ml-2 h-7" onClick={() => void fetchPreview()}>Retry</Button>
          </div>
        ) : preview && !changes.length ? (
          <div className="rounded-md border bg-muted/30 px-3 py-6 text-center text-sm text-muted-foreground" data-testid="replan-nothing">
            Nothing to move — every process that hasn&apos;t started can still begin on its planned date.
          </div>
        ) : preview ? (
          <div className="max-h-[50vh] overflow-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted/70 text-left">
                <tr>
                  <th className="px-2 py-1.5">#</th><th className="px-2 py-1.5">Process</th><th className="whitespace-nowrap px-2 py-1.5">Pushed by</th>
                  <th className="px-2 py-1.5">Planned (now)</th><th className="px-2 py-1.5" /><th className="px-2 py-1.5">New planned</th><th className="px-2 py-1.5 text-right">Shift</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((c) => (
                  <tr key={c.key} className="border-t" data-replan-row={c.processName ?? c.itemNo}>
                    <td className="px-2 py-1.5 text-muted-foreground">{c.itemNo}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-medium">{c.processName ?? `Item ${c.itemNo}`}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{c.afterName ?? `Item ${c.after}`}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground line-through">{fmtDate(c.from.start)} – {fmtDate(c.from.end)}</td>
                    <td className="px-1"><ArrowRight className="h-3 w-3 text-muted-foreground" /></td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-medium text-blue-700">{fmtDate(c.to.start)} – {fmtDate(c.to.end)}</td>
                    <td className="px-2 py-1.5 text-right text-amber-700">+{c.shiftDays} d</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {preview && changes.length > 0 && (
          <div className="space-y-1 text-xs">
            {delivery && (deliveryMoves
              ? <div data-testid="replan-delivery">Delivery date: <span className="text-muted-foreground line-through">{fmtDate(delivery.from)}</span> → <span className="font-medium text-blue-700">{fmtDate(delivery.to)}</span></div>
              : <div className="text-muted-foreground">Delivery date stays {fmtDate(delivery.from)}.</div>)}
            {preview.orderDelivery !== undefined && (
              <div className={preview.lateForDelivery ? "flex items-center gap-1 text-destructive" : "text-muted-foreground"}>
                {preview.lateForDelivery && <AlertTriangle className="h-3.5 w-3.5" />}
                Projected finish {fmtDate(preview.projectedFinish ?? null)} · order delivery {fmtDate(preview.orderDelivery ?? null)}
                {preview.lateForDelivery ? " — past the delivery date (the order's delivery date is not changed)" : ""}
              </div>
            )}
            {inactive && <div className="text-destructive">Only the active flow can be re-planned.</div>}
            {!canApply && <div className="text-muted-foreground">You can see the re-plan but not save it (no planning permission).</div>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>{changes.length ? "Cancel" : "Close"}</Button>
          {changes.length > 0 && (
            <Button onClick={() => void confirm()} disabled={busy || loading || !canApply || inactive} data-testid="replan-confirm">
              {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Confirm re-plan ({changes.length})
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's load / apply for a Production TNA order (moves the Work Order's Production Plan). */
export function tnaReplanProps(assignmentId: number, workOrderNo: string) {
  return {
    subject: workOrderNo,
    load: async (): Promise<ReplanPreview> => {
      const r: any = await productionTnaApi.replanPreview(assignmentId);
      return { version: r.version, changes: r.changes, orderDelivery: r.deliveryDate ?? null, projectedFinish: r.projectedFinish ?? null, lateForDelivery: !!r.lateForDelivery };
    },
    apply: (version: string) => productionTnaApi.replan(assignmentId, version),
  };
}

/** The dialog's load / apply for a sample's active Sampling Flow (moves its planned dates and Delivery). */
export function sampleReplanProps(flowId: string, sampleNumber: string) {
  return {
    subject: sampleNumber,
    load: async (): Promise<ReplanPreview> => {
      const r = await sampleProductionApi.replanPreview(flowId);
      return { version: r.version, changes: r.changes, deliveryDate: r.deliveryDate, active: r.active };
    },
    apply: (version: string) => sampleProductionApi.replan(flowId, version),
  };
}
