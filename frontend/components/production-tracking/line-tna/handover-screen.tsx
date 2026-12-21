"use client";

// Production Tracking → Line Handovers (Line-wise TNA, Phase B): every handover of good output from a line process to
// a following process (on its own or another line), filtered by status, line and order; waiting ones are received
// (accepted + rejected) or cancelled here. A handover is issued from the process panel of Line Daily Production,
// where the giving process and its good output are known. Rules are checked by the server (line-tna-daily.service.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightLeft, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup } from "../tna/tna-lookup";
import { HANDOVER_STATUS_LABEL, NoAccess, fmtNum, useLineTnaAccess, type HandoverRow } from "./common";
import { HandoverTable } from "./daily-screen";
import { CancelHandoverDialog, ReceiveHandoverDialog } from "./handover-dialogs";

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function LineHandoversScreen() {
  const { access, error: accessError } = useLineTnaAccess();
  const [status, setStatus] = useState<"" | HandoverRow["status"]>("issued");
  const [line, setLine] = useState<{ id: number | null; label: string }>({ id: null, label: "" });
  const [order, setOrder] = useState<{ id: number | null; label: string }>({ id: null, label: "" });
  const [rows, setRows] = useState<HandoverRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [receiving, setReceiving] = useState<HandoverRow | null>(null);
  const [cancelling, setCancelling] = useState<HandoverRow | null>(null);
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    setLoading(true); setError(null);
    lineTnaApi.handovers({ status: status || undefined, lineId: line.id ?? undefined, workOrderId: order.id ?? undefined })
      .then((r) => { if (my === seq.current) setRows(r as HandoverRow[]); })
      .catch((e) => { if (my === seq.current) { setRows(null); setError(e?.message ?? "Couldn't load the handovers"); } })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [status, line.id, order.id]);
  useEffect(() => { if (access?.read) load(); }, [access?.read, load]);

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Line Handovers" />;
  const waiting = (rows ?? []).filter((r) => r.status === "issued");
  return (
    <div className="space-y-4 p-4 md:p-6" data-line-handovers>
      <PageHeader icon={ArrowRightLeft} title="Line Handovers" subtitle="Good output passed between processes and lines">
        <div className="flex flex-wrap items-center gap-2">
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value as any)} aria-label="Status filter">
            <option value="">All statuses</option>
            {(Object.keys(HANDOVER_STATUS_LABEL) as HandoverRow["status"][]).map((s) => <option key={s} value={s}>{HANDOVER_STATUS_LABEL[s]}</option>)}
          </select>
          <div className="w-52"><TnaLookup source="line-tna" kind="line" value={line.id} display={line.label} placeholder="All lines" ariaLabel="Line filter"
            onChange={(o) => setLine({ id: o ? Number(o.id) : null, label: o ? `${o.code} — ${o.name}` : "" })} /></div>
          <div className="w-56"><TnaLookup source="line-tna" kind="work-order" value={order.id} display={order.label} placeholder="All orders" ariaLabel="Order filter"
            renderOption={(o) => <span className="flex min-w-0 gap-2"><span className="font-medium">{String(o.no ?? o.id)}</span><span className="truncate text-muted-foreground">{String(o.customer ?? "")}</span></span>}
            onChange={(o) => setOrder({ id: o ? Number(o.id) : null, label: o ? String(o.no ?? o.id) : "" })} /></div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
        </div>
      </PageHeader>
      {rows && (
        <p className="text-xs text-muted-foreground" data-handover-summary>
          {rows.length} handover{rows.length === 1 ? "" : "s"}{waiting.length ? ` · ${waiting.length} waiting receipt (${fmtNum(waiting.reduce((t, r) => t + r.qty, 0))})` : ""}. New handovers are issued from Line Daily Production → Open → Handovers.
        </p>
      )}
      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}
      {rows == null && !error ? <Skeleton className="h-32 w-full" /> : rows && (
        <HandoverTable rows={rows} canAct={!!access?.update} onReceive={setReceiving} onCancel={setCancelling} />
      )}
      <ReceiveHandoverDialog handover={receiving} today={localToday()} onClose={() => setReceiving(null)} onDone={() => { setReceiving(null); load(); }} />
      <CancelHandoverDialog handover={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); load(); }} />
    </div>
  );
}
