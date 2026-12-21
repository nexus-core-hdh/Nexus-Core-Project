"use client";

// Line-wise TNA, Phase C — the line figures the existing order reports show (A Order Lifecycle, B Multi-Order Progress,
// F Dispatch Tracking): per order its approved lines, allocated quantity, finished (good of each line's last process),
// planned line finish and last line entry (GET line-tna/reports/order-lines). A user without line-tna:read, or a
// database without the line tables, simply gets no line column: the order reports work exactly as before.
import { useEffect, useState } from "react";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtNum } from "./common";

export interface OrderLines {
  lines: number; lineCodes: string[]; allocated: number; finished: number; percent: number | null;
  plannedFinish: string | null; lastEntry: string | null; delayed: number; completed: boolean; handedOver: number;
}

/** Line figures per order id; null while unknown or when the user may not read Line-wise TNA. */
export function useOrderLines(ids: number[]): Record<string, OrderLines> | null {
  const [data, setData] = useState<Record<string, OrderLines> | null>(null);
  const key = ids.join(",");
  useEffect(() => {
    if (!key) { setData(null); return; }
    let live = true;
    lineTnaApi.orderLines(key.split(",").map(Number))
      .then((r) => { if (live) setData(r as Record<string, OrderLines>); })
      .catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [key]);
  return data;
}

/** One order's line figures in a table cell. */
export function OrderLinesCell({ v, delivery }: { v: OrderLines | undefined; delivery?: string | null }) {
  if (!v) return <span className="text-muted-foreground">—</span>;
  const late = !!delivery && !!v.plannedFinish && v.plannedFinish > delivery && !v.completed;
  return (
    <div className="min-w-[120px] text-[11px] leading-tight" data-order-lines title={`Lines ${v.lineCodes.join(", ")} · allocated ${fmtNum(v.allocated)} · finished ${fmtNum(v.finished)}`}>
      <div className="font-medium">{v.lines} line{v.lines === 1 ? "" : "s"} · {v.percent == null ? "—" : `${v.percent}%`}</div>
      <div className={cn("text-muted-foreground", late && "text-red-600")}>finish {fmtDate(v.plannedFinish)}{v.delayed ? <span className="text-red-600"> · {v.delayed} late</span> : null}</div>
    </div>
  );
}

/** Report A's line breakdown: each approved line × process of one order (GET line-tna/reports/line-tracking). Nothing is
 *  shown when the order has no approved line or the user may not read Line-wise TNA. */
export function OrderLinePanel({ orderId, version }: { orderId: number; version?: number }) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    let live = true;
    lineTnaApi.report("line-tracking", { workOrderIds: String(orderId) })
      .then((r) => { if (live) setRows(r.rows ?? []); })
      .catch(() => { if (live) setRows(null); });
    return () => { live = false; };
  }, [orderId, version]);
  if (!rows?.length) return null;
  const tone: Record<string, string> = { completed: "text-emerald-700 dark:text-emerald-300", delayed: "text-red-600", "in-progress": "text-blue-700 dark:text-blue-300", due: "text-amber-700 dark:text-amber-300", planned: "text-muted-foreground" };
  const label: Record<string, string> = { completed: "Completed", delayed: "Delayed", "in-progress": "In Progress", due: "Due", planned: "Planned" };
  return (
    <section className="space-y-1.5" data-order-line-panel={orderId}>
      <h4 className="text-xs font-semibold">Production lines <span className="font-normal text-muted-foreground">— line-wise plan and the line&apos;s own daily actuals</span></h4>
      <div className="overflow-auto rounded-lg border bg-card">
        <table className="w-full min-w-[900px] text-[11px]">
          <thead><tr className="text-left [&>th]:bg-muted/60 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-semibold">
            <th>Line</th><th>Colour / Size</th><th>Process</th><th className="text-right">Planned</th><th>Plan</th><th className="text-right">Good</th>
            <th className="text-right">Rejected</th><th className="text-right">Balance</th><th className="text-right">%</th><th>Actual</th><th>Status</th><th>Supervisor / Team</th><th className="text-right">Handed Over</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t [&>td]:px-2 [&>td]:py-1" data-order-line-row={r.id}>
                <td className="whitespace-nowrap font-medium">{r.lineCode}</td>
                <td>{[r.color, r.size, r.lotNo].filter(Boolean).join(" · ") || "All"}</td>
                <td className="whitespace-nowrap">{r.itemNo}. {r.processName}</td>
                <td className="text-right tabular-nums">{fmtNum(r.plannedQty)}{r.unitCode ? ` ${r.unitCode}` : ""}</td>
                <td className="whitespace-nowrap">{fmtDate(r.plannedStart)} – {fmtDate(r.plannedEnd)}</td>
                <td className="text-right tabular-nums">{fmtNum(r.good)}</td>
                <td className={cn("text-right tabular-nums", r.rejected > 0 && "text-red-600")}>{fmtNum(r.rejected)}</td>
                <td className="text-right tabular-nums">{fmtNum(r.balance)}</td>
                <td className="text-right tabular-nums">{r.percent == null ? "—" : `${r.percent}%`}</td>
                <td className="whitespace-nowrap">{r.actualStart ? `${fmtDate(r.actualStart)} – ${fmtDate(r.completedOn ?? r.lastEntry)}` : "—"}</td>
                <td className={cn("whitespace-nowrap font-medium", tone[r.status])}>{label[r.status]}{r.delayDays ? ` · ${r.delayDays} d` : ""}</td>
                <td>{[r.supervisorName, r.teamName].filter(Boolean).join(" · ") || "—"}</td>
                <td className="text-right tabular-nums">{fmtNum(r.handedOver)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
