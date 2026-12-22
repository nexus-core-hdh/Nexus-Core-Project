"use client";

// Production TNA → Production Tracking Reports (Line-wise TNA, Phase C). The line-wise reports of the brief:
//   C Line-wise Production Tracking · D Process-wise Production Detail · E Planned vs Actual · G Delay & Bottleneck
//   H Line Efficiency · I Employee & Team Performance · Production Expense (pieces × price per piece of every
//   Manufacturing IN entry, per line / order / process)
// Entries booked to a line WITHOUT a TNA plan count in D, H, I (teams) and the Expense report, never in plan figures.
// A (Order), B (Multi-Order) and F (Order-to-Dispatch) are the existing Production Tracking pages, linked from here; they
// show the line figures too. Every number is computed by the server (legacy-erp/line-tna-reports.service.ts) from the
// same records the daily actual writes, so a saved entry shows here at once. Excel export = the same rows.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, Download, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { lineTnaApi, type LineReportKey, type LineReportQuery } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup } from "../tna/tna-lookup";
import { GANTT_STATUS_LABEL, GANTT_STATUS_TONE, NoAccess, fmtDate, fmtNum, useLineTnaAccess, type GanttStatus } from "./common";

export const LINE_REPORT_TABS: { key: LineReportKey; letter: string; title: string; hint: string }[] = [
  { key: "line-tracking", letter: "C", title: "Line-wise Tracking", hint: "Every approved line process: plan, good, balance, efficiency, handover, with order and line totals." },
  { key: "process-detail", letter: "D", title: "Process Detail", hint: "Every daily actual in the period, with sizes, employee, machine, downtime and delay reason." },
  { key: "plan-vs-actual", letter: "E", title: "Planned vs Actual", hint: "Planned (daily plans, or the schedule spread over its working days) against good, per day." },
  { key: "delays", letter: "G", title: "Delays & Bottlenecks", hint: "Line processes past their planned end or behind their plan, and the processes where work piles up." },
  { key: "efficiency", letter: "H", title: "Line Efficiency", hint: "Good against planned in the period, quality, rework, downtime and capacity utilisation per line." },
  { key: "people", letter: "I", title: "Employee & Team", hint: "Output, quality and efficiency per employee (from the daily actuals), team and supervisor." },
  { key: "expense", letter: "J", title: "Production Expense", hint: "Every Order Manufacturing Entry of the period (IN, OUT, Repair): pieces × price per piece, per transaction, line, order and process. Entries without a price add nothing and are counted as unpriced." },
];
const RANGED: LineReportKey[] = ["process-detail", "plan-vs-actual", "efficiency", "people", "expense"];
export const fmtMoney = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const LINE_KIND: Record<string, string> = { planned: "Planned", "without-plan": "Without plan", none: "No line" };
const MODE_LABEL: Record<string, string> = { in: "Manufacturing IN", out: "Manufacturing OUT", "repair-sent": "Sent (Repair)", "repair-received": "Received (Repair)" };

const pad = (n: number) => String(n).padStart(2, "0");
const day = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const fmtPct = (n: number | null | undefined) => (n == null ? "—" : `${(Math.round(n * 10) / 10).toLocaleString("en-US")}%`);
const SERIES = "[--lr-plan:#2563eb] [--lr-good:#059669] dark:[--lr-plan:#3b82f6] dark:[--lr-good:#10b981]";
const AXIS = { fontSize: 11, fill: "var(--muted-foreground)" };

export function StatusPill({ status }: { status: GanttStatus }) {
  const t = GANTT_STATUS_TONE[status];
  return <span className={cn("whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium", t.soft, t.text)} data-status={status}>{GANTT_STATUS_LABEL[status]}</span>;
}

export interface Col<T> { key: string; header: string; num?: boolean; cell?: (r: T) => ReactNode; className?: string }
export function ReportTable<T extends Record<string, any>>({ rows, cols, rowKey, empty, name, maxHeight = "60vh" }: {
  rows: T[]; cols: Col<T>[]; rowKey: (r: T) => string | number; empty: string; name: string; maxHeight?: string;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const x = a[sort.key]; const y = b[sort.key];
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, sort]);
  if (!rows.length) return <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground" data-report-empty={name}>{empty}</p>;
  return (
    <div className="overflow-auto rounded-lg border bg-card" style={{ maxHeight }}>
      <table className="w-full text-xs" data-report-table={name}>
        <thead><tr>
          {cols.map((c) => (
            <th key={c.key} className={cn("sticky top-0 z-10 whitespace-nowrap bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white", c.num && "text-right")}>
              <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={() => setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))}
                aria-label={`Sort by ${c.header}`}>{c.header}{sort?.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}</button>
            </th>
          ))}
        </tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={rowKey(r)} className="border-b last:border-0 hover:bg-muted/40" data-report-row={rowKey(r)}>
              {cols.map((c) => (
                <td key={c.key} className={cn("px-2 py-1.5 align-middle", c.num && "text-right tabular-nums", c.className)}>
                  {c.cell ? c.cell(r) : c.num ? fmtNum(r[c.key]) : (r[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: "bad" | "good" }) {
  return (
    <div className="rounded-lg border bg-card px-3 py-2">
      <p className="text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("text-lg font-semibold tabular-nums", tone === "bad" && "text-red-600", tone === "good" && "text-emerald-600")}>{value}</p>
    </div>
  );
}
const Section = ({ title, children, note }: { title: string; children: ReactNode; note?: string }) => (
  <section className="space-y-2">
    <div className="flex flex-wrap items-baseline gap-2"><h3 className="text-sm font-semibold">{title}</h3>{note && <p className="text-[11px] text-muted-foreground">{note}</p>}</div>
    {children}
  </section>
);

type Pick = { id: number | string | null; label: string };
const none: Pick = { id: null, label: "" };

export function LineReportsScreen() {
  const { access, error: accessError } = useLineTnaAccess();
  const [tab, setTab] = useState<LineReportKey>("line-tracking");
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("report");
    if (r && LINE_REPORT_TABS.some((t) => t.key === r)) setTab(r as LineReportKey);
  }, []);
  const [from, setFrom] = useState(() => day(-29));
  const [to, setTo] = useState(() => day(0));
  const [order, setOrder] = useState<Pick>(none);
  const [line, setLine] = useState<Pick>(none);
  const [team, setTeam] = useState<Pick>(none);
  const [employee, setEmployee] = useState<Pick>(none);
  const [status, setStatus] = useState("");
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const seq = useRef(0);
  const ranged = RANGED.includes(tab);
  // Line-wise tracking and delays look at every approved line process unless a range is given on purpose.
  const [useRange, setUseRange] = useState(false);

  const query: LineReportQuery = useMemo(() => ({
    from: ranged || useRange ? from : undefined, to: ranged || useRange ? to : undefined,
    workOrderIds: order.id ? String(order.id) : undefined, lineIds: line.id ? String(line.id) : undefined, teamIds: team.id ? String(team.id) : undefined,
    employeeId: tab === "process-detail" && employee.id ? String(employee.id) : undefined, status: tab === "line-tracking" && status ? status : undefined,
  }), [ranged, useRange, from, to, order.id, line.id, team.id, employee.id, status, tab]);

  const load = useCallback(() => {
    const my = ++seq.current;
    setLoading(true); setError(null);
    lineTnaApi.report(tab, query)
      .then((r) => { if (my === seq.current) setData({ tab, ...r }); })
      .catch((e) => { if (my === seq.current) { setData(null); setError(e?.message ?? "Couldn't load the report"); } })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [tab, query]);
  useEffect(() => { if (access?.read) load(); }, [access?.read, load]);

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Production Tracking Reports" />;
  const meta = LINE_REPORT_TABS.find((t) => t.key === tab)!;
  const label = "mb-1 block text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground";
  const current = data?.tab === tab ? data : null;

  return (
    <div className="space-y-4 p-4 md:p-6" data-line-reports data-report={tab}>
      <PageHeader icon={BarChart3} title="Production Tracking Reports" subtitle="Line-wise production, from the daily actuals of every line">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
          <Button variant="outline" size="sm" disabled={exporting || !current} data-report-export
            onClick={() => { setExporting(true); lineTnaApi.exportReport(tab, query).catch((e) => setError(e?.message ?? "Export failed")).finally(() => setExporting(false)); }}>
            <Download className="mr-1.5 h-3.5 w-3.5" />Excel
          </Button>
        </div>
      </PageHeader>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Report">
        {LINE_REPORT_TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} data-report-tab={t.key}
            className={cn("rounded-md border px-3 py-1.5 text-xs font-medium transition-colors", tab === t.key ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted")}
            onClick={() => { setTab(t.key); setData(null); }}>
            <span className="mr-1 opacity-70">{t.letter}.</span>{t.title}
          </button>
        ))}
        <span className="mx-1 self-center text-[11px] text-muted-foreground">Order reports:</span>
        {[["A", "Order", "/production-tracking/lifecycle"], ["B", "Multi-Order", "/production-tracking/orders"], ["F", "Order-to-Dispatch", "/production-tracking/dispatch"]].map(([l, t, p]) => (
          <Link key={l} href={p} className="inline-flex items-center gap-1 rounded-md border bg-card px-2.5 py-1.5 text-xs hover:bg-muted" data-report-link={l}>
            <span className="opacity-70">{l}.</span>{t}<ExternalLink className="h-3 w-3 opacity-60" />
          </Link>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{meta.hint}</p>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3 shadow-sm" data-report-filters>
        {!ranged && (
          <label className="flex items-center gap-2 self-center text-xs"><input type="checkbox" checked={useRange} onChange={(e) => setUseRange(e.target.checked)} data-filter="use-range" />Planned window in range</label>
        )}
        <label><span className={label}>From Date</span><Input type="date" className="h-8 w-40 text-xs" value={from} disabled={!ranged && !useRange} onChange={(e) => setFrom(e.target.value)} data-filter="from" /></label>
        <label><span className={label}>To Date</span><Input type="date" className="h-8 w-40 text-xs" value={to} disabled={!ranged && !useRange} onChange={(e) => setTo(e.target.value)} data-filter="to" /></label>
        <div className="w-52"><span className={label}>Order</span><TnaLookup source="line-tna" kind="work-order" compact value={order.id as any} display={order.label} placeholder="All orders" ariaLabel="Order filter"
          onChange={(o) => setOrder(o ? { id: Number(o.id), label: String(o.no ?? o.id) } : none)} /></div>
        <div className="w-48"><span className={label}>Line</span><TnaLookup source="line-tna" kind="line" compact value={line.id as any} display={line.label} placeholder="All lines" ariaLabel="Line filter"
          onChange={(o) => setLine(o ? { id: Number(o.id), label: `${o.code} — ${o.name}` } : none)} /></div>
        <div className="w-48"><span className={label}>Team</span><TnaLookup source="line-tna" kind="team" compact value={team.id as any} display={team.label} placeholder="All teams" ariaLabel="Team filter"
          onChange={(o) => setTeam(o ? { id: Number(o.id), label: String(o.name ?? o.code) } : none)} /></div>
        {tab === "process-detail" && (
          <div className="w-48"><span className={label}>Employee</span><TnaLookup source="line-tna" kind="employee" compact value={employee.id as any} display={employee.label} placeholder="All employees" ariaLabel="Employee filter"
            onChange={(o) => setEmployee(o ? { id: String(o.id), label: String(o.name ?? o.id) } : none)} /></div>
        )}
        {tab === "line-tracking" && (
          <label><span className={label}>Status</span>
            <select className="h-8 rounded-md border bg-background px-2 text-xs" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter" data-filter="status">
              <option value="">All</option>
              {(Object.keys(GANTT_STATUS_LABEL) as GanttStatus[]).map((s) => <option key={s} value={s}>{GANTT_STATUS_LABEL[s]}</option>)}
            </select>
          </label>
        )}
      </div>

      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert" data-report-error>{error}</div>}
      {!current && !error ? <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-64 w-full" /></div> : current && (
        <div className="space-y-5">
          {current.truncated && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">Only the first rows are shown. Narrow the filters to see everything.</p>}
          {tab === "line-tracking" && <LineTracking d={current} />}
          {tab === "process-detail" && <ProcessDetail d={current} />}
          {tab === "plan-vs-actual" && <PlanVsActual d={current} />}
          {tab === "delays" && <Delays d={current} />}
          {tab === "efficiency" && <Efficiency d={current} />}
          {tab === "people" && <People d={current} />}
          {tab === "expense" && <Expense d={current} />}
        </div>
      )}
    </div>
  );
}

const lpCols = <T extends Record<string, any>>(): Col<T>[] => [
  { key: "workOrderNo", header: "Order", className: "whitespace-nowrap font-medium" },
  { key: "lineCode", header: "Line", className: "whitespace-nowrap" },
  { key: "color", header: "Colour / Size", cell: (r) => [r.color, r.size, r.lotNo].filter(Boolean).join(" · ") || "All" },
  { key: "itemNo", header: "Process", cell: (r) => (r.itemNo == null ? r.processName ?? "" : `${r.itemNo}. ${r.processName ?? ""}`), className: "whitespace-nowrap" },
];

function LineTracking({ d }: { d: any }) {
  const s = d.summary;
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8" data-report-summary>
        <Stat label="Orders" value={s.orders} /><Stat label="Lines" value={s.lines} /><Stat label="Line processes" value={s.processes} />
        <Stat label="Completed" value={s.completed} tone="good" /><Stat label="In progress" value={s.inProgress} /><Stat label="Delayed" value={s.delayed} tone={s.delayed ? "bad" : undefined} />
        <Stat label="Good" value={fmtNum(s.good)} /><Stat label="Rejected" value={fmtNum(s.rejected)} tone={s.rejected ? "bad" : undefined} />
      </div>
      <Section title="Line-wise processes" note="Good = the line's Order Manufacturing Entry receipts. Planned to date = its daily plans so far, or its schedule spread over the working days.">
        <ReportTable name="lines" rows={d.rows} rowKey={(r) => r.id} empty="No approved line processes match these filters." cols={[
          ...lpCols(),
          { key: "plannedQty", header: "Planned", num: true, cell: (r) => (r.plannedQty == null ? "—" : `${fmtNum(r.plannedQty)}${r.unitCode ? ` ${r.unitCode}` : ""}`) },
          { key: "plannedStart", header: "Plan Start", cell: (r) => fmtDate(r.plannedStart), className: "whitespace-nowrap" },
          { key: "plannedEnd", header: "Plan End", cell: (r) => fmtDate(r.plannedEnd), className: "whitespace-nowrap" },
          { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rej.", num: true }, { key: "rework", header: "Rework", num: true },
          { key: "balance", header: "Balance", num: true }, { key: "percent", header: "% Done", num: true, cell: (r) => fmtPct(r.percent) },
          { key: "efficiency", header: "Efficiency", num: true, cell: (r) => fmtPct(r.efficiency) },
          { key: "actualStart", header: "Actual Start", cell: (r) => (r.actualStart ? fmtDate(r.actualStart) : "—"), className: "whitespace-nowrap" },
          { key: "completedOn", header: "Completed", cell: (r) => (r.completedOn ? fmtDate(r.completedOn) : r.lastEntry ? `last ${fmtDate(r.lastEntry)}` : "—"), className: "whitespace-nowrap" },
          { key: "status", header: "Status", cell: (r) => <StatusPill status={r.status} /> },
          { key: "delayDays", header: "Delay", num: true, cell: (r) => (r.delayDays ? `${r.delayDays} d` : "") },
          { key: "handedOver", header: "Handed Over", num: true },
          { key: "awaitingReceipt", header: "Waiting In", num: true, cell: (r) => (r.awaitingReceipt ? fmtNum(r.awaitingReceipt) : "") },
          { key: "teamName", header: "Supervisor / Team", cell: (r) => [r.supervisorName, r.teamName].filter(Boolean).join(" · ") || "—" },
        ]} />
      </Section>
      <Section title="Consolidated order totals" note="Each process over every line of the order (pieces only).">
        <ReportTable name="order-totals" rows={d.orderTotals} rowKey={(r) => `${r.workOrderId}:${r.processId}`} empty="No orders." maxHeight="40vh" cols={[
          { key: "workOrderNo", header: "Order", className: "font-medium" }, { key: "customer", header: "Customer" },
          { key: "deliveryDate", header: "Delivery", cell: (r) => fmtDate(r.deliveryDate) },
          { key: "itemNo", header: "Process", cell: (r) => `${r.itemNo}. ${r.processName ?? ""}` }, { key: "lines", header: "Lines", num: true },
          { key: "plannedQty", header: "Planned", num: true }, { key: "good", header: "Good", num: true }, { key: "balance", header: "Balance", num: true },
          { key: "percent", header: "% Done", num: true, cell: (r) => fmtPct(r.percent) },
          { key: "plannedEnd", header: "Plan End", cell: (r) => fmtDate(r.plannedEnd) },
          { key: "completedOn", header: "Completed", cell: (r) => (r.completedOn ? fmtDate(r.completedOn) : "—") },
          { key: "delayed", header: "Delayed Lines", num: true, cell: (r) => (r.delayed ? <span className="text-red-600">{r.delayed}</span> : "") },
        ]} />
      </Section>
      <Section title="Line totals">
        <ReportTable name="line-totals" rows={d.lineTotals} rowKey={(r) => r.lineId} empty="No lines." maxHeight="40vh" cols={[
          { key: "lineCode", header: "Line", className: "font-medium" }, { key: "lineName", header: "Name" }, { key: "orders", header: "Orders", num: true },
          { key: "processes", header: "Processes", num: true }, { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rejected", num: true },
          { key: "plannedToDate", header: "Planned to Date", num: true }, { key: "efficiency", header: "Efficiency", num: true, cell: (r) => fmtPct(r.efficiency) },
          { key: "completed", header: "Completed", num: true }, { key: "delayed", header: "Delayed", num: true },
        ]} />
      </Section>
    </>
  );
}

function ProcessDetail({ d }: { d: any }) {
  return (
    <>
      <Section title="By process" note={`${fmtDate(d.range.from)} – ${fmtDate(d.range.to)}`}>
        <ReportTable name="processes" rows={d.processes} rowKey={(r) => r.processId} empty="No daily actuals in this period." maxHeight="40vh" cols={[
          { key: "processName", header: "Process", className: "font-medium" }, { key: "entries", header: "Entries", num: true }, { key: "orders", header: "Orders", num: true },
          { key: "lines", header: "Lines", num: true }, { key: "good", header: "Good", num: true, cell: (r) => `${fmtNum(r.good)}${r.unitCode ? ` ${r.unitCode}` : ""}` },
          { key: "rejected", header: "Rejected", num: true }, { key: "rework", header: "Rework", num: true }, { key: "quality", header: "Quality", num: true, cell: (r) => fmtPct(r.quality) },
          { key: "downtimeMinutes", header: "Downtime (min)", num: true }, { key: "first", header: "First", cell: (r) => fmtDate(r.first) }, { key: "last", header: "Last", cell: (r) => fmtDate(r.last) },
          { key: "withoutPlan", header: "Good w/o Plan", num: true, cell: (r) => (r.withoutPlan ? fmtNum(r.withoutPlan) : "") },
          { key: "amount", header: "Amount", num: true, cell: (r) => (r.amount ? fmtMoney(r.amount) : "") },
        ]} />
      </Section>
      <Section title="Daily actual entries">
        <ReportTable name="entries" rows={d.rows} rowKey={(r) => r.id} empty="No daily actuals in this period." cols={[
          { key: "actualDate", header: "Date", cell: (r) => fmtDate(r.actualDate), className: "whitespace-nowrap" }, { key: "documentNo", header: "Doc No" },
          ...lpCols(),
          { key: "sizes", header: "Sizes", cell: (r) => Object.entries(r.sizes ?? {}).map(([k, v]) => `${k} ${fmtNum(v as number)}`).join(" · ") },
          { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rej.", num: true }, { key: "rework", header: "Rework", num: true },
          { key: "downtimeMinutes", header: "Down (min)", num: true, cell: (r) => (r.downtimeMinutes ? r.downtimeMinutes : "") },
          { key: "shiftName", header: "Shift" }, { key: "employeeName", header: "Employee" }, { key: "resourceCode", header: "Machine" },
          { key: "delayReason", header: "Delay Reason", className: "max-w-[200px] truncate" },
          { key: "planned", header: "Plan", cell: (r) => (r.planned === false ? <span className="text-amber-700 dark:text-amber-300" data-without-plan>Without plan</span> : "Planned") },
          { key: "unitPrice", header: "Price / Pc", num: true, cell: (r) => fmtMoney(r.unitPrice) },
          { key: "amount", header: "Amount", num: true, cell: (r) => fmtMoney(r.amount) },
        ]} />
      </Section>
    </>
  );
}

function PlanVsActual({ d }: { d: any }) {
  const [pid, setPid] = useState<number | null>(null);
  const proc = d.processes.find((p: any) => p.processId === pid) ?? d.processes[0] ?? null;
  const chart = (proc?.series ?? []).map((s: any) => ({ ...s, label: s.date.slice(5) }));
  return (
    <>
      <div className="grid grid-cols-3 gap-2 md:max-w-xl" data-report-summary>
        <Stat label="Planned" value={fmtNum(d.totals.plan)} /><Stat label="Good" value={fmtNum(d.totals.good)} />
        <Stat label="Achievement" value={fmtPct(d.totals.achievement)} tone={d.totals.achievement != null && d.totals.achievement < 90 ? "bad" : "good"} />
      </div>
      {proc && (
        <Section title="Cumulative planned vs good" note="Bars: per day; lines: cumulative.">
          <div className="flex flex-wrap items-center gap-2">
            <select className="h-8 rounded-md border bg-background px-2 text-xs" value={proc.processId} onChange={(e) => setPid(Number(e.target.value))} aria-label="Process for the chart" data-pva-process>
              {d.processes.map((p: any) => <option key={p.processId} value={p.processId}>{p.processName} — {fmtPct(p.achievement)}</option>)}
            </select>
          </div>
          <div className={cn("h-64 rounded-lg border bg-card p-2", SERIES)} data-pva-chart>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} minTickGap={12} />
                <YAxis tick={AXIS} tickLine={false} axisLine={false} width={56} />
                <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: number) => fmtNum(v)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="plan" name="Planned (day)" fill="var(--lr-plan)" fillOpacity={0.35} radius={[4, 4, 0, 0]} />
                <Bar dataKey="good" name="Good (day)" fill="var(--lr-good)" fillOpacity={0.45} radius={[4, 4, 0, 0]} />
                <Line dataKey="cumPlan" name="Planned (cumulative)" stroke="var(--lr-plan)" strokeWidth={2} dot={false} />
                <Line dataKey="cumGood" name="Good (cumulative)" stroke="var(--lr-good)" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Section>
      )}
      <Section title="Per line process" note="Plan From: daily plan, or the schedule when the process has no daily plan.">
        <ReportTable name="pva" rows={d.rows} rowKey={(r) => r.id} empty="Nothing was planned or produced in this period." cols={[
          ...lpCols(),
          { key: "planSource", header: "Plan From" }, { key: "plan", header: "Planned", num: true }, { key: "good", header: "Good", num: true },
          { key: "variance", header: "Variance", num: true, cell: (r) => <span className={cn(r.variance < 0 ? "text-red-600" : "text-emerald-600")}>{r.variance > 0 ? "+" : ""}{fmtNum(r.variance)}</span> },
          { key: "achievement", header: "Achievement", num: true, cell: (r) => fmtPct(r.achievement) },
        ]} />
      </Section>
    </>
  );
}

function Delays({ d }: { d: any }) {
  const s = d.summary;
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-6" data-report-summary>
        <Stat label="Delayed" value={s.delayed} tone={s.delayed ? "bad" : undefined} /><Stat label="Behind plan" value={s.behindPlan} />
        <Stat label="Past delivery" value={s.pastDelivery} tone={s.pastDelivery ? "bad" : undefined} /><Stat label="Delay days" value={s.delayDays} />
        <Stat label="Orders" value={s.orders} /><Stat label="Lines" value={s.lines} />
      </div>
      <Section title="Bottlenecks by process" note="Where line processes are late, short of plan, or have handovers waiting.">
        <ReportTable name="bottlenecks" rows={d.bottlenecks} rowKey={(r) => r.processId} empty="No bottlenecks: nothing is late or behind plan." maxHeight="40vh" cols={[
          { key: "processName", header: "Process", className: "font-medium" }, { key: "lineProcesses", header: "Line Processes", num: true },
          { key: "delayed", header: "Delayed", num: true }, { key: "behindPlan", header: "Behind Plan", num: true }, { key: "delayDays", header: "Delay Days", num: true },
          { key: "maxDelayDays", header: "Max Delay", num: true }, { key: "balance", header: "Balance", num: true }, { key: "behind", header: "Short of Plan", num: true },
          { key: "downtimeMinutes", header: "Downtime (min)", num: true }, { key: "awaitingReceipt", header: "Waiting In", num: true },
          { key: "topReasons", header: "Top Reasons", cell: (r) => r.topReasons.map((x: any) => `${x.reason} (${x.count})`).join(", ") || "—" },
        ]} />
      </Section>
      <Section title="Late line processes">
        <ReportTable name="delays" rows={d.rows} rowKey={(r) => r.id} empty="No line process is late or behind plan." cols={[
          ...lpCols(),
          { key: "kind", header: "Kind", cell: (r) => (r.kind === "delayed" ? <StatusPill status="delayed" /> : <span className="text-amber-700 dark:text-amber-300">Behind plan</span>) },
          { key: "plannedEnd", header: "Plan End", cell: (r) => fmtDate(r.plannedEnd), className: "whitespace-nowrap" },
          { key: "deliveryDate", header: "Delivery", cell: (r) => <span className={cn(r.pastDelivery && "font-medium text-red-600")}>{fmtDate(r.deliveryDate)}</span> },
          { key: "delayDays", header: "Delay", num: true, cell: (r) => (r.delayDays ? `${r.delayDays} d` : "") },
          { key: "balance", header: "Balance", num: true }, { key: "behind", header: "Short of Plan", num: true },
          { key: "downtimeMinutes", header: "Down (min)", num: true },
          { key: "reasons", header: "Delay Reasons", cell: (r) => r.reasons.map((x: any) => `${x.reason} (${x.count})`).join(", ") || "—" },
          { key: "supervisorName", header: "Supervisor / Team", cell: (r) => [r.supervisorName, r.teamName].filter(Boolean).join(" · ") || "—" },
        ]} />
      </Section>
    </>
  );
}

function Efficiency({ d }: { d: any }) {
  const t = d.totals;
  const processes = d.lines.flatMap((l: any) => l.processes.map((p: any) => ({ ...p, lineCode: l.lineCode, key: `${l.lineId}:${p.processId}` })));
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-6" data-report-summary>
        <Stat label="Planned" value={fmtNum(t.planned)} /><Stat label="Good" value={fmtNum(t.good)} />
        <Stat label="Efficiency" value={fmtPct(t.efficiency)} /><Stat label="Quality" value={fmtPct(t.quality)} />
        <Stat label="Rejected" value={fmtNum(t.rejected)} /><Stat label="Expense" value={fmtMoney(t.amount)} />
      </div>
      <Section title="Lines" note="Efficiency = good ÷ planned in the period (processes in pieces). Quality = good ÷ (good + rejected). Good w/o Plan = entries booked to the line without a TNA plan (no efficiency).">
        <ReportTable name="efficiency" rows={d.lines} rowKey={(r) => r.lineId} empty="No line planned or produced anything in this period." maxHeight="40vh" cols={[
          { key: "lineCode", header: "Line", className: "font-medium" }, { key: "lineName", header: "Name" }, { key: "orders", header: "Orders", num: true },
          { key: "planned", header: "Planned", num: true }, { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rejected", num: true }, { key: "rework", header: "Rework", num: true },
          { key: "efficiency", header: "Efficiency", num: true, cell: (r) => <EffCell v={r.efficiency} /> },
          { key: "quality", header: "Quality", num: true, cell: (r) => fmtPct(r.quality) }, { key: "reworkRate", header: "Rework Rate", num: true, cell: (r) => fmtPct(r.reworkRate) },
          { key: "downtimeMinutes", header: "Downtime (min)", num: true }, { key: "activeDays", header: "Active Days", num: true },
          { key: "withoutPlan", header: "Good w/o Plan", num: true, cell: (r) => (r.withoutPlan ? fmtNum(r.withoutPlan) : "") },
          { key: "amount", header: "Expense", num: true, cell: (r) => fmtMoney(r.amount) },
          { key: "costPerPiece", header: "Cost / Pc", num: true, cell: (r) => fmtMoney(r.costPerPiece) },
        ]} />
      </Section>
      <Section title="Line × process" note="Utilisation = good per active day ÷ the process's daily capacity on that line.">
        <ReportTable name="efficiency-processes" rows={processes} rowKey={(r) => r.key} empty="Nothing in this period." cols={[
          { key: "lineCode", header: "Line", className: "font-medium" }, { key: "processName", header: "Process" },
          { key: "planned", header: "Planned", num: true }, { key: "good", header: "Good", num: true, cell: (r) => `${fmtNum(r.good)}${r.unitCode ? ` ${r.unitCode}` : ""}` },
          { key: "efficiency", header: "Efficiency", num: true, cell: (r) => <EffCell v={r.efficiency} /> }, { key: "activeDays", header: "Active Days", num: true },
          { key: "perDay", header: "Good / Day", num: true }, { key: "dailyCapacity", header: "Capacity / Day", num: true },
          { key: "utilization", header: "Utilisation", num: true, cell: (r) => fmtPct(r.utilization) },
          { key: "withoutPlan", header: "Good w/o Plan", num: true, cell: (r) => (r.withoutPlan ? fmtNum(r.withoutPlan) : "") },
          { key: "amount", header: "Expense", num: true, cell: (r) => fmtMoney(r.amount) },
        ]} />
      </Section>
    </>
  );
}

export function EffCell({ v }: { v: number | null }) {
  if (v == null) return <>—</>;
  return <span className={cn("font-medium", v >= 95 ? "text-emerald-600" : v >= 80 ? "text-amber-600" : "text-red-600")}>{fmtPct(v)}</span>;
}

function People({ d }: { d: any }) {
  const grp: Col<any>[] = [
    { key: "name", header: "Name", className: "font-medium" }, { key: "lines", header: "Lines", num: true }, { key: "orders", header: "Orders", num: true },
    { key: "planned", header: "Planned", num: true }, { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rejected", num: true },
    { key: "rework", header: "Rework", num: true }, { key: "efficiency", header: "Efficiency", num: true, cell: (r) => <EffCell v={r.efficiency} /> },
    { key: "quality", header: "Quality", num: true, cell: (r) => fmtPct(r.quality) }, { key: "downtimeMinutes", header: "Downtime (min)", num: true },
    { key: "amount", header: "Expense", num: true, cell: (r) => fmtMoney(r.amount) },
  ];
  return (
    <>
      <Section title="Employees" note="From the employee recorded on each daily actual.">
        <ReportTable name="employees" rows={d.employees} rowKey={(r) => r.id ?? "none"} empty="No daily actuals in this period." maxHeight="40vh" cols={[
          { key: "name", header: "Employee", className: "font-medium", cell: (r) => (r.id == null ? <span className="italic text-muted-foreground">No employee recorded</span> : `${r.name ?? ""}${r.code ? ` (${r.code})` : ""}`) },
          { key: "entries", header: "Entries", num: true }, { key: "days", header: "Days", num: true }, { key: "processNames", header: "Processes" },
          { key: "good", header: "Good", num: true }, { key: "rejected", header: "Rejected", num: true }, { key: "rework", header: "Rework", num: true },
          { key: "perDay", header: "Good / Day", num: true }, { key: "quality", header: "Quality", num: true, cell: (r) => fmtPct(r.quality) },
          { key: "downtimeMinutes", header: "Downtime (min)", num: true },
        ]} />
      </Section>
      <Section title="Teams" note={d.unassigned.teamless ? `${d.unassigned.teamless} line process(es) in the period have no team.` : undefined}>
        <ReportTable name="teams" rows={d.teams} rowKey={(r) => r.id} empty="No line process in this period has a team." maxHeight="40vh" cols={grp} />
      </Section>
      <Section title="Supervisors">
        <ReportTable name="supervisors" rows={d.supervisors} rowKey={(r) => r.id} empty="No line process in this period has a supervisor." maxHeight="40vh" cols={grp} />
      </Section>
    </>
  );
}

function Expense({ d }: { d: any }) {
  const t = d.totals;
  const sums: Col<any>[] = [
    { key: "entries", header: "Entries", num: true }, { key: "qty", header: "Pieces", num: true },
    { key: "avgPrice", header: "Avg Price / Pc", num: true, cell: (r) => fmtMoney(r.avgPrice) },
    { key: "amount", header: "Expense", num: true, cell: (r) => <span className="font-medium">{fmtMoney(r.amount)}</span> },
    { key: "unpriced", header: "Unpriced", num: true, cell: (r) => (r.unpriced ? <span className="text-amber-700 dark:text-amber-300">{r.unpriced}</span> : "") },
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-6" data-report-summary>
        <Stat label="Expense" value={fmtMoney(t.amount)} /><Stat label="Pieces" value={fmtNum(t.qty)} />
        <Stat label="Avg Price / Pc" value={fmtMoney(t.avgPrice)} /><Stat label="Entries" value={t.entries} />
        <Stat label="Lines" value={t.lines} /><Stat label="Unpriced entries" value={t.unpriced} tone={t.unpriced ? "bad" : undefined} />
      </div>
      <Section title="By transaction" note={`${fmtDate(d.range.from)} – ${fmtDate(d.range.to)} · amounts in company currency · Avg price = expense ÷ priced pieces`}>
        <ReportTable name="expense-modes" rows={d.byMode ?? []} rowKey={(r) => r.mode} empty="No entries in this period." maxHeight="30vh" cols={[
          { key: "modeLabel", header: "Transaction", className: "font-medium" }, ...sums,
        ]} />
      </Section>
      <Section title="By line" note="Lines are booked on Manufacturing IN; other transactions show under No line.">
        <ReportTable name="expense-lines" rows={d.byLine} rowKey={(r) => r.lineId ?? "none"} empty="No entries in this period." maxHeight="40vh" cols={[
          { key: "lineCode", header: "Line", className: "font-medium", cell: (r) => (r.lineId == null ? <span className="italic text-muted-foreground">No line</span> : r.lineCode) },
          { key: "lineName", header: "Name" }, { key: "orders", header: "Orders", num: true }, ...sums,
          { key: "withoutPlanQty", header: "Pieces w/o Plan", num: true, cell: (r) => (r.withoutPlanQty ? fmtNum(r.withoutPlanQty) : "") },
        ]} />
      </Section>
      <Section title="By order">
        <ReportTable name="expense-orders" rows={d.byOrder} rowKey={(r) => r.workOrderId} empty="No Manufacturing IN entries in this period." maxHeight="40vh" cols={[
          { key: "workOrderNo", header: "Order", className: "font-medium" }, { key: "customer", header: "Customer" }, { key: "lines", header: "Lines", num: true }, ...sums,
        ]} />
      </Section>
      <Section title="By process">
        <ReportTable name="expense-processes" rows={d.byProcess} rowKey={(r) => r.processId ?? "none"} empty="No Manufacturing IN entries in this period." maxHeight="40vh" cols={[
          { key: "processName", header: "Process", className: "font-medium" }, { key: "lines", header: "Lines", num: true }, ...sums,
        ]} />
      </Section>
      <Section title="Entries">
        <ReportTable name="expense-entries" rows={d.rows} rowKey={(r) => r.id} empty="No Manufacturing IN entries in this period." cols={[
          { key: "date", header: "Date", cell: (r) => fmtDate(r.date), className: "whitespace-nowrap" },
          { key: "mode", header: "Transaction", cell: (r) => MODE_LABEL[r.mode] ?? r.mode ?? "—", className: "whitespace-nowrap" }, { key: "documentNo", header: "Doc No" },
          { key: "workOrderNo", header: "Order", className: "whitespace-nowrap font-medium" }, { key: "processName", header: "Process" }, { key: "color", header: "Colour" },
          { key: "factoryName", header: "Factory" },
          { key: "lineCode", header: "Line", cell: (r) => r.lineCode ?? "—" },
          { key: "lineKind", header: "Line Plan", cell: (r) => <span className={cn(r.lineKind === "without-plan" && "text-amber-700 dark:text-amber-300", r.lineKind === "none" && "text-muted-foreground")}>{LINE_KIND[r.lineKind] ?? r.lineKind}</span> },
          { key: "qty", header: "Pieces", num: true }, { key: "unitPrice", header: "Price / Pc", num: true, cell: (r) => fmtMoney(r.unitPrice) },
          { key: "amount", header: "Amount", num: true, cell: (r) => fmtMoney(r.amount) },
        ]} />
      </Section>
    </>
  );
}
