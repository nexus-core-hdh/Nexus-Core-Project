"use client";

// Line-wise handovers — the receive and cancel dialogs, shared by the Line Daily Production process panel and the
// Line Handovers register. The server checks every rule (accepted + rejected ≤ handed over, date not before the
// handover or in the future, only a waiting handover is received / cancelled): line-tna-daily.service.ts.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { fmtDate, fmtNum, type HandoverRow } from "./common";

export function ReceiveHandoverDialog({ handover, today, onClose, onDone }: { handover: HandoverRow | null; today: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ accepted: "", rejected: "", date: today, remarks: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (handover) setF({ accepted: String(handover.qty), rejected: "0", date: today, remarks: "" }); }, [handover, today]);
  const accepted = Number(f.accepted) || 0;
  const rejected = Number(f.rejected) || 0;
  const over = handover ? accepted + rejected > handover.qty + 1e-9 : false;
  const submit = async () => {
    if (!handover || busy) return;
    setBusy(true);
    try {
      await lineTnaApi.receiveHandover(handover.id, { acceptedQty: accepted, rejectedQty: rejected, receivedDate: f.date, remarks: f.remarks.trim() || null });
      toast.success(`Received ${fmtNum(accepted + rejected)} at ${handover.toLine} ${handover.toProcess ?? ""}`);
      onDone();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't receive the handover");
    } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!handover} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md" data-receive-dialog>
        <DialogHeader>
          <DialogTitle>Receive handover</DialogTitle>
          <DialogDescription>
            {handover && <>{fmtNum(handover.qty)} from {handover.fromLine} {handover.fromProcess} to {handover.toLine} {handover.toProcess}, handed over {fmtDate(handover.handoverDate)}.</>}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-3">
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Accepted</span>
            <Input type="number" min={0} step="any" value={f.accepted} onChange={(e) => setF({ ...f, accepted: e.target.value })} aria-label="Accepted quantity" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Rejected</span>
            <Input type="number" min={0} step="any" value={f.rejected} onChange={(e) => setF({ ...f, rejected: e.target.value })} aria-label="Rejected quantity" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Date</span>
            <Input type="date" max={today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Receipt date" /></label>
        </div>
        {over && <p className="text-xs text-destructive" role="alert">Accepted + rejected is more than the {fmtNum(handover?.qty)} handed over.</p>}
        <label className="text-sm"><span className="mb-1 block text-xs font-medium">Remarks</span>
          <Textarea value={f.remarks} maxLength={500} onChange={(e) => setF({ ...f, remarks: e.target.value })} aria-label="Receipt remarks" /></label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Back</Button>
          <Button onClick={() => void submit()} disabled={busy || over || accepted + rejected <= 0 || !f.date}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Receive</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CancelHandoverDialog({ handover, onClose, onDone }: { handover: HandoverRow | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (handover) setReason(""); }, [handover]);
  const submit = async () => {
    if (!handover || busy) return;
    setBusy(true);
    try {
      await lineTnaApi.cancelHandover(handover.id, reason.trim());
      toast.success("Handover cancelled");
      onDone();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't cancel the handover");
    } finally { setBusy(false); }
  };
  return (
    <Dialog open={!!handover} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md" data-cancel-handover-dialog>
        <DialogHeader>
          <DialogTitle>Cancel handover?</DialogTitle>
          <DialogDescription>{handover && <>{fmtNum(handover.qty)} from {handover.fromLine} {handover.fromProcess} goes back to that process&apos;s output. A received handover can&apos;t be cancelled.</>}</DialogDescription>
        </DialogHeader>
        <label className="text-sm"><span className="mb-1 block text-xs font-medium">Reason <span className="text-destructive">*</span></span>
          <Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Cancel handover reason" /></label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Back</Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy || !reason.trim()}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Cancel handover</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
