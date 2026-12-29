"use client";

// Production Tracking → Line Daily Production (Line-wise TNA, Phase B). One date at a time:
//   • the board lists every approved line process due that day (in its scheduled window, planned or reported that
//     day, or overdue and unfinished) with the day's plan, the day's good / rejected / rework, the cumulative good
//     against the plan to date, the balance and the status;
//   • the day's plan is edited in place (a day planned by shift is edited in the process panel); Generate fills the
//     empty working days of the chosen processes from their capacity (a saved day is never overwritten);
//   • Enter Actual posts a daily actual — it IS an Order Manufacturing Entry receipt (good per size of the order's
//     colour) plus the line detail (rejected, rework, shift, employee, machine, downtime, delay reason);
//   • the process panel lists its actuals (correct / delete with a reason), its daily plan and its handovers (issue
//     good output to a following process, receive, cancel).
// Every rule is checked by the server (line-tna-daily.service.ts); posting needs line-tna:update AND
// order-manufacturing:update.
// Link (Task Center, 2026-12-29): ?date=YYYY-MM-DD&lineId=&line=<label>&wo=&woNo=&lp=<line process id> opens the board on
// that day, filtered to that line + order, with the process row highlighted. Without a link: today, all lines (as before).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CalendarCheck, ChevronLeft, ChevronRight, ClipboardPlus, Loader2, PackageCheck, Pencil, RefreshCw, Send, Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup } from "../tna/tna-lookup";
import {
  GANTT_STATUS_LABEL, GANTT_STATUS_TONE, HANDOVER_STATUS_LABEL, NoAccess, fmtDate, fmtNum, requestKey, useLineTnaAccess,
  type ActualRow, type Board, type BoardRow, type HandoverRow, type LineTnaAccess, type ProcessContext,
} from "./common";
import { CancelHandoverDialog, ReceiveHandoverDialog } from "./handover-dialogs";

const th = "border-b bg-muted/60 px-2 py-2 text-left text-[11px] font-semibold text-foreground/80";
const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:opacity-60";
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function StatusBadge({ status }: { status: BoardRow["status"] }) {
  const t = GANTT_STATUS_TONE[status];
  return <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", t.soft, t.text)}>{GANTT_STATUS_LABEL[status]}</span>;
}
function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg border bg-card px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn("text-base font-semibold tabular-nums", tone)}>{value}</div>
    </div>
  );
}

/** The day's plan cell: saves on Enter / blur; a day planned by shift is read-only here. */
function DayPlanCell({ row, date, canEdit, onSaved }: { row: BoardRow; date: string; canEdit: boolean; onSaved: () => void }) {
  const initial = row.dayPlan == null || row.dayPlanRows === 0 ? "" : String(row.dayPlan);
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(initial), [initial]);
  if (!canEdit || row.dayShiftRows > 0) {
    return <span className="tabular-nums" title={row.dayShiftRows > 0 ? "Planned by shift — edit it in the process panel" : undefined}>{row.dayPlanRows ? fmtNum(row.dayPlan) : "—"}{row.dayShiftRows > 0 ? " ⋯" : ""}</span>;
  }
  const save = async () => {
    if (v.trim() === initial.trim() || busy) return;
    const qty = v.trim() === "" ? null : Number(v);
    if (qty != null && (!Number.isFinite(qty) || qty < 0)) { toast.error("The plan must be 0 or more"); setV(initial); return; }
    setBusy(true);
    try {
      await lineTnaApi.savePlans([{ lineProcessId: row.id, planDate: date, plannedQty: qty }]);
      onSaved();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the plan"); setV(initial);
    } finally { setBusy(false); }
  };
  return (
    <input className="h-7 w-20 rounded border bg-background px-1.5 text-right text-xs tabular-nums outline-none focus:border-primary" inputMode="decimal" value={v} disabled={busy}
      aria-label={`Day plan ${row.lineCode} ${row.processName}`} onChange={(e) => setV(e.target.value)} onBlur={() => void save()}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setV(initial); }} />
  );
}

type DailyLink = { date: string | null; line: { id: number; label: string } | null; order: { id: number; label: string } | null; lp: number | null };
export function readDailyLink(p: { get: (k: string) => string | null }): DailyLink {
  const d = p.get("date");
  const num = (k: string) => { const n = Number(p.get(k)); return Number.isInteger(n) && n > 0 ? n : null; };
  const lineId = num("lineId"), wo = num("wo");
  return {
    date: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null,
    line: lineId ? { id: lineId, label: p.get("line") || `Line ${lineId}` } : null,
    order: wo ? { id: wo, label: p.get("woNo") || String(wo) } : null,
    lp: num("lp"),
  };
}

export function LineDailyScreen() {
  const { access, error: accessError } = useLineTnaAccess();
  const params = useWorkspaceSearchParams();
  const linkKey = params.toString();
  const [first] = useState(() => readDailyLink(params));
  const [date, setDate] = useState(() => first.date ?? localToday());
  const [line, setLine] = useState<{ id: number | null; label: string }>(() => first.line ?? { id: null, label: "" });
  const [order, setOrder] = useState<{ id: number | null; label: string }>(() => first.order ?? { id: null, label: "" });
  const [focusLp, setFocusLp] = useState<number | null>(first.lp);
  // The tab re-pointed at another task's link (Task Center opened it again): apply that link.
  const seenLink = useRef(linkKey);
  useEffect(() => {
    if (seenLink.current === linkKey) return;
    seenLink.current = linkKey;
    const l = readDailyLink(params);
    if (!l.date && !l.line && !l.order && !l.lp) return;
    setDate(l.date ?? localToday());
    setLine(l.line ?? { id: null, label: "" });
    setOrder(l.order ?? { id: null, label: "" });
    setFocusLp(l.lp);
  }, [linkKey, params]);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [actualFor, setActualFor] = useState<{ ctx: ProcessContext; edit: ActualRow | null } | null>(null);
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    setLoading(true); setError(null);
    lineTnaApi.dailyBoard({ date, lineId: line.id ?? undefined, workOrderId: order.id ?? undefined })
      .then((b: Board) => { if (my === seq.current) setBoard(b); })
      .catch((e) => { if (my === seq.current) { setBoard(null); setError(e?.message ?? "Couldn't load the board"); } })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [date, line.id, order.id]);
  useEffect(() => { if (access?.read) load(); }, [access?.read, load]);

  // Bring the linked process row into view once the board shows it.
  useEffect(() => {
    if (focusLp == null || !board?.rows.some((r) => r.id === focusLp)) return;
    document.querySelector(`[data-board-lp="${focusLp}"]`)?.scrollIntoView({ block: "center" });
  }, [board, focusLp]);

  const unplanned = useMemo(() => (board?.rows ?? []).filter((r) => !r.hasPlan && r.plannedQty), [board]);
  const generate = async () => {
    if (!unplanned.length || generating) return;
    setGenerating(true);
    try {
      const r: any = await lineTnaApi.generatePlans(unplanned.map((x) => x.id));
      toast.success(`${r.created} day plan${r.created === 1 ? "" : "s"} created`, { description: r.skipped?.length ? r.skipped.map((s: any) => s.reason).join(" · ") : undefined });
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't generate the plans");
    } finally { setGenerating(false); }
  };
  const openActual = async (row: BoardRow) => {
    try {
      setActualFor({ ctx: (await lineTnaApi.dailyProcess(row.id)) as ProcessContext, edit: null });
    } catch (e: any) { toast.error(e?.message ?? "Couldn't open the process"); }
  };

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Line Daily Production" />;
  const canPost = !!access?.update && !!access?.postProduction;
  const s = board?.summary;
  return (
    <div className="space-y-4 p-4 md:p-6" data-line-daily>
      <PageHeader icon={CalendarCheck} title="Line Daily Production" subtitle="Each line's plan and actual production for the day">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Previous day" onClick={() => setDate((d) => addDays(d, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <Input type="date" className="w-40" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Date" />
            <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Next day" onClick={() => setDate((d) => addDays(d, 1))}><ChevronRight className="h-4 w-4" /></Button>
          </div>
          <div className="w-52"><TnaLookup source="line-tna" kind="line" value={line.id} display={line.label} placeholder="All lines" ariaLabel="Line filter"
            onChange={(o) => setLine({ id: o ? Number(o.id) : null, label: o ? `${o.code} — ${o.name}` : "" })} /></div>
          <div className="w-56"><TnaLookup source="line-tna" kind="work-order" value={order.id} display={order.label} placeholder="All orders" ariaLabel="Order filter"
            renderOption={(o) => <span className="flex min-w-0 gap-2"><span className="font-medium">{String(o.no ?? o.id)}</span><span className="truncate text-muted-foreground">{String(o.customer ?? "")}</span></span>}
            onChange={(o) => setOrder({ id: o ? Number(o.id) : null, label: o ? String(o.no ?? o.id) : "" })} /></div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} />Refresh</Button>
          {access?.update && (
            <Button variant="outline" size="sm" onClick={() => void generate()} disabled={!unplanned.length || generating}
              title={unplanned.length ? `Plan ${unplanned.length} process${unplanned.length === 1 ? "" : "es"} with no daily plan yet, from their capacity` : "Every process shown already has a daily plan"}>
              {generating ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Wand2 className="mr-1.5 h-3.5 w-3.5" />}Generate plans{unplanned.length ? ` (${unplanned.length})` : ""}
            </Button>
          )}
        </div>
      </PageHeader>

      {s && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" data-daily-summary>
          <Stat label="Processes due" value={String(s.processes)} />
          <Stat label="Lines" value={String(s.lines)} />
          <Stat label="Day plan" value={fmtNum(s.dayPlan)} />
          <Stat label="Day good" value={fmtNum(s.dayGood)} tone={s.dayPlan && s.dayGood < s.dayPlan ? "text-amber-600" : "text-emerald-600"} />
          <Stat label="Rejected" value={fmtNum(s.dayRejected)} tone={s.dayRejected ? "text-red-600" : undefined} />
          <Stat label="Rework" value={fmtNum(s.dayRework)} />
          <Stat label="Delayed" value={String(s.delayed)} tone={s.delayed ? "text-red-600" : undefined} />
        </div>
      )}
      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}

      <div className="overflow-auto rounded-xl border bg-card">
        <table className="w-full min-w-[1400px] border-separate border-spacing-0 text-xs" data-daily-board>
          <thead>
            <tr>
              <th className={th}>Line</th><th className={th}>Order</th><th className={th}>Process</th><th className={th}>Colour / Size / Lot</th><th className={th}>Window</th>
              <th className={cn(th, "text-right")}>Planned</th><th className={cn(th, "text-right")}>Day plan</th><th className={cn(th, "text-right")}>Day good</th>
              <th className={cn(th, "text-right")}>Rejected</th><th className={cn(th, "text-right")}>Rework</th><th className={cn(th, "text-right")} title="Good to this date against the plan to this date">Good / plan to date</th>
              <th className={cn(th, "text-right")}>Balance</th><th className={cn(th, "text-right")}>%</th><th className={th}>Status</th><th className={th} />
            </tr>
          </thead>
          <tbody>
            {loading && !board && [0, 1, 2].map((i) => <tr key={i}><td colSpan={15} className="px-3 py-2"><Skeleton className="h-5 w-full" /></td></tr>)}
            {board?.rows.map((r) => {
              const behind = r.planToDate != null && r.goodToDate + 1e-9 < r.planToDate;
              return (
                <tr key={r.id} className={cn("[&>td]:border-b [&>td]:px-2 [&>td]:py-1.5", !r.inWindow && "bg-red-50/40 dark:bg-red-950/10")} data-board-row={`${r.lineCode}/${r.workOrderNo}/${r.itemNo}`}
                  data-board-lp={r.id} data-row-highlight={focusLp === r.id ? "" : undefined}>
                  <td className="font-medium">{r.lineCode}</td>
                  <td>{r.workOrderNo}</td>
                  <td><span className="text-muted-foreground">{r.itemNo}.</span> {r.processName}{r.critical && <span className="ml-1 font-bold text-red-600" title="Critical path">●</span>}</td>
                  <td className="text-muted-foreground">{[r.color, r.size, r.lotNo].filter(Boolean).join(" / ") || "—"}</td>
                  <td className="whitespace-nowrap tabular-nums">{fmtDate(r.plannedStart).slice(0, 6)} – {fmtDate(r.plannedEnd).slice(0, 6)}</td>
                  <td className="text-right tabular-nums">{fmtNum(r.plannedQty)}{r.unitCode ? ` ${r.unitCode}` : ""}</td>
                  <td className="text-right"><DayPlanCell row={r} date={board.date} canEdit={!!access?.update} onSaved={load} /></td>
                  <td className="text-right font-medium tabular-nums">{r.day.entries ? fmtNum(r.day.good) : "—"}</td>
                  <td className={cn("text-right tabular-nums", r.day.rejected > 0 && "text-red-600")}>{r.day.entries ? fmtNum(r.day.rejected) : ""}</td>
                  <td className="text-right tabular-nums">{r.day.entries ? fmtNum(r.day.rework) : ""}</td>
                  <td className={cn("text-right tabular-nums", behind && "text-amber-700 dark:text-amber-300")}>{fmtNum(r.goodToDate)} / {r.planToDate == null ? "—" : fmtNum(r.planToDate)}</td>
                  <td className="text-right tabular-nums">{fmtNum(r.balance)}</td>
                  <td className="text-right tabular-nums">{r.percent == null ? "—" : `${r.percent}%`}</td>
                  <td><StatusBadge status={r.status} /></td>
                  <td className="whitespace-nowrap text-right">
                    {canPost && !r.orderLocked && <Button size="sm" variant="ghost" className="h-7" onClick={() => void openActual(r)}><ClipboardPlus className="mr-1 h-3.5 w-3.5" />Actual</Button>}
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => setOpenId(r.id)}>Open</Button>
                  </td>
                </tr>
              );
            })}
            {board && !board.rows.length && <tr><td colSpan={15} className="px-3 py-10 text-center text-muted-foreground">No approved line process is due on {fmtDate(board.date)}{line.id || order.id ? " for this filter" : ""}.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Red rows are outside their planned window (overdue, or reported on another day). Good is the received quantity of the line&apos;s Order Manufacturing Entries.</p>

      <ProcessPanel id={openId} access={access} boardDate={date} onClose={() => setOpenId(null)} onChanged={load}
        onEnterActual={(ctx, edit) => setActualFor({ ctx, edit })} />
      <ActualDialog state={actualFor} defaultDate={date} onClose={() => setActualFor(null)} onSaved={(id) => { setActualFor(null); load(); if (openId === id) setOpenId(null); setTimeout(() => setOpenId(id), 0); }} />
    </div>
  );
}

// ─────────────────────────────── process panel ───────────────────────────────

function ProcessPanel({ id, access, boardDate, onClose, onChanged, onEnterActual }: {
  id: number | null; access: LineTnaAccess | null; boardDate: string; onClose: () => void; onChanged: () => void;
  onEnterActual: (ctx: ProcessContext, edit: ActualRow | null) => void;
}) {
  const [ctx, setCtx] = useState<ProcessContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"actuals" | "plan" | "handovers">("actuals");
  const [deleting, setDeleting] = useState<ActualRow | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [receiving, setReceiving] = useState<HandoverRow | null>(null);
  const [cancelling, setCancelling] = useState<HandoverRow | null>(null);
  const [issue, setIssue] = useState({ toId: "", qty: "", date: "", remarks: "" });
  const [newPlan, setNewPlan] = useState({ date: "", shiftId: "", qty: "" });
  const issueKey = useRef(requestKey());

  const reload = useCallback(() => {
    if (id == null) return;
    setError(null);
    lineTnaApi.dailyProcess(id).then((c: ProcessContext) => setCtx(c)).catch((e) => setError(e?.message ?? "Couldn't load the process"));
  }, [id]);
  useEffect(() => {
    setCtx(null); setTab("actuals");
    if (id != null) reload();
  }, [id, reload]);
  useEffect(() => {
    if (!ctx) return;
    setIssue({ toId: ctx.successors.length === 1 ? String(ctx.successors[0].id) : "", qty: ctx.handoverable > 0 ? String(ctx.handoverable) : "", date: ctx.today, remarks: "" });
    setNewPlan((p) => ({ ...p, date: p.date || boardDate }));
  }, [ctx, boardDate]);
  const changed = () => { reload(); onChanged(); };

  const p = ctx?.process;
  const canPost = !!access?.update && !!access?.postProduction && !p?.orderLocked && p?.allocationStatus === "approved";
  const canPlan = !!access?.update && p?.allocationStatus === "approved";

  const doDelete = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await lineTnaApi.deleteActual(deleting.id, deleteReason.trim());
      toast.success("Daily actual deleted");
      setDeleting(null); changed();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't delete"); } finally { setBusy(false); }
  };
  const doIssue = async () => {
    if (!ctx || busy) return;
    const qty = Number(issue.qty);
    if (!issue.toId) { toast.error("Choose the receiving process"); return; }
    if (!(qty > 0)) { toast.error("Enter the handover quantity"); return; }
    setBusy(true);
    try {
      await lineTnaApi.issueHandover({ fromLineProcessId: ctx.process.id, toLineProcessId: Number(issue.toId), qty, handoverDate: issue.date, remarks: issue.remarks.trim() || null, requestKey: issueKey.current });
      issueKey.current = requestKey();
      toast.success(`Handed over ${fmtNum(qty)}`);
      changed();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't hand over"); } finally { setBusy(false); }
  };
  const savePlan = async (entry: { planDate: string; shiftId: string | null; plannedQty: number | null }) => {
    if (!ctx) return;
    setBusy(true);
    try {
      await lineTnaApi.savePlans([{ lineProcessId: ctx.process.id, ...entry }]);
      changed();
      return true;
    } catch (e: any) { toast.error(e?.message ?? "Couldn't save the plan"); return false; } finally { setBusy(false); }
  };
  const generate = async () => {
    if (!ctx) return;
    setBusy(true);
    try {
      const r: any = await lineTnaApi.generatePlans([ctx.process.id]);
      toast.success(`${r.created} day plan${r.created === 1 ? "" : "s"} created`, { description: r.skipped?.map((s: any) => s.reason).join(" · ") || undefined });
      changed();
    } catch (e: any) { toast.error(e?.message ?? "Couldn't generate"); } finally { setBusy(false); }
  };

  const g = ctx?.progress;
  return (
    <Dialog open={id != null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-auto sm:max-w-5xl" data-process-panel>
        <DialogHeader>
          <DialogTitle>{p ? <>{p.lineCode} · {p.itemNo}. {p.processName} <span className="font-normal text-muted-foreground">— {p.workOrderNo}</span></> : "Line process"}</DialogTitle>
          <DialogDescription>
            {p ? <>Planned {fmtNum(p.plannedQty)}{p.unitCode ? ` ${p.unitCode}` : ""} · {fmtDate(p.plannedStart)} – {fmtDate(p.plannedEnd)}{[p.color, p.size, p.lotNo].some(Boolean) ? ` · ${[p.color, p.size, p.lotNo].filter(Boolean).join(" / ")}` : ""}{p.supervisorName ? ` · ${p.supervisorName}` : ""}{p.teamName ? ` · ${p.teamName}` : ""}{p.allocationStatus !== "approved" ? ` · allocation ${p.allocationStatus}` : ""}{p.orderLocked ? " · order closed / locked" : ""}</> : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {error && <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive" role="alert">{error}</div>}
        {!ctx && !error && <Skeleton className="h-40 w-full" />}
        {ctx && g && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              <Stat label="Good" value={fmtNum(g.good)} tone="text-emerald-600" />
              <Stat label="Rejected" value={fmtNum(g.rejected)} tone={g.rejected ? "text-red-600" : undefined} />
              <Stat label="Rework" value={fmtNum(g.rework)} />
              <Stat label="Handed over" value={fmtNum(g.handedOver)} />
              <Stat label="Received (accepted)" value={fmtNum(g.receivedAccepted)} />
              <Stat label="Status" value={GANTT_STATUS_LABEL[ctx.status]} tone={GANTT_STATUS_TONE[ctx.status].text} />
            </div>
            <div className="flex gap-1 border-b" role="tablist">
              {([["actuals", `Actuals (${ctx.actuals.filter((a) => a.live).length})`], ["plan", `Daily plan (${ctx.plans.length})`], ["handovers", `Handovers (${ctx.handovers.length})`]] as const).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={cn("-mb-px border-b-2 px-3 py-1.5 text-sm", tab === k ? "border-primary font-medium text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>{label}</button>
              ))}
            </div>

            {tab === "actuals" && (
              <div className="space-y-2" data-tab="actuals">
                {canPost && <Button size="sm" onClick={() => onEnterActual(ctx, null)}><ClipboardPlus className="mr-1.5 h-3.5 w-3.5" />Enter Actual</Button>}
                <div className="overflow-auto rounded-lg border">
                  <table className="w-full min-w-[900px] text-xs">
                    <thead><tr className="text-left [&>th]:bg-muted/60 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-semibold">
                      <th>Date</th><th>Colour</th><th>Sizes</th><th className="text-right">Good</th><th className="text-right">Rejected</th><th className="text-right">Rework</th>
                      <th>Shift</th><th>Employee</th><th>Machine</th><th className="text-right">Downtime</th><th>Delay reason</th><th>Doc No</th><th />
                    </tr></thead>
                    <tbody>
                      {ctx.actuals.map((a) => (
                        <tr key={a.id} className={cn("border-t [&>td]:px-2 [&>td]:py-1", !a.live && "text-muted-foreground line-through decoration-muted-foreground/40")} data-actual-row={a.id}>
                          <td className="whitespace-nowrap">{fmtDate(a.actualDate)}</td><td>{a.color ?? "—"}</td>
                          <td className="whitespace-nowrap">{Object.entries(a.sizes).filter(([, q]) => q).map(([s, q]) => `${s} ${fmtNum(q)}`).join(", ") || "—"}</td>
                          <td className="text-right font-medium tabular-nums">{fmtNum(a.good)}</td><td className="text-right tabular-nums">{fmtNum(a.rejectedQty)}</td><td className="text-right tabular-nums">{fmtNum(a.reworkQty)}</td>
                          <td>{a.shiftName ?? ""}</td><td>{a.employeeName ?? ""}</td><td>{a.resourceCode ?? ""}</td>
                          <td className="text-right tabular-nums">{a.downtimeMinutes ? `${a.downtimeMinutes} min` : ""}</td><td>{a.delayReason ?? ""}</td><td>{a.documentNo ?? ""}</td>
                          <td className="whitespace-nowrap text-right no-underline">
                            {!a.live ? <span className="text-[10px] no-underline" title={a.deleteReason ?? undefined}>{a.deletedAt ? `Deleted — ${a.deleteReason ?? ""}` : "Deleted in Order Manufacturing Entry"}</span> : (
                              <>
                                {canPost && <Button size="sm" variant="ghost" className="h-6 px-1.5" aria-label="Correct actual" onClick={() => onEnterActual(ctx, a)}><Pencil className="h-3.5 w-3.5" /></Button>}
                                {access?.delete && access?.postProduction && !p?.orderLocked && <Button size="sm" variant="ghost" className="h-6 px-1.5 text-destructive" aria-label="Delete actual" onClick={() => { setDeleting(a); setDeleteReason(""); }}><Trash2 className="h-3.5 w-3.5" /></Button>}
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                      {!ctx.actuals.length && <tr><td colSpan={13} className="px-2 py-6 text-center text-muted-foreground">No daily actual yet.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tab === "plan" && (
              <div className="space-y-2" data-tab="plan">
                <div className="flex flex-wrap items-end gap-2">
                  <span className="text-xs text-muted-foreground">Planned {fmtNum(ctx.planTotal)} of {fmtNum(p?.plannedQty)} over {ctx.plans.length} day{ctx.plans.length === 1 ? "" : "s"}.</span>
                  {canPlan && <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => void generate()}><Wand2 className="mr-1.5 h-3.5 w-3.5" />Generate</Button>}
                </div>
                <div className="overflow-auto rounded-lg border">
                  <table className="w-full text-xs">
                    <thead><tr className="text-left [&>th]:bg-muted/60 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-semibold"><th>Date</th><th>Shift</th><th className="text-right">Planned</th><th>Source</th><th /></tr></thead>
                    <tbody>
                      {ctx.plans.map((pl) => (
                        <PlanRow key={pl.id} plan={pl} canEdit={canPlan && !busy} onSave={(q) => savePlan({ planDate: pl.planDate, shiftId: pl.shiftId, plannedQty: q })} />
                      ))}
                      {!ctx.plans.length && <tr><td colSpan={5} className="px-2 py-6 text-center text-muted-foreground">No daily plan yet{canPlan ? " — Generate fills it from the capacity, or add days below" : ""}.</td></tr>}
                    </tbody>
                  </table>
                </div>
                {canPlan && (
                  <div className="flex flex-wrap items-end gap-2 rounded-lg border p-2" data-add-plan>
                    <label className="text-xs"><span className="mb-1 block font-medium">Date</span><Input type="date" className="h-8 w-40" value={newPlan.date} onChange={(e) => setNewPlan({ ...newPlan, date: e.target.value })} aria-label="Plan date" /></label>
                    <label className="text-xs"><span className="mb-1 block font-medium">Shift</span>
                      <select className={cn(sel, "h-8 w-36")} value={newPlan.shiftId} onChange={(e) => setNewPlan({ ...newPlan, shiftId: e.target.value })} aria-label="Plan shift">
                        <option value="">Whole day</option>{ctx.shifts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select></label>
                    <label className="text-xs"><span className="mb-1 block font-medium">Planned</span><Input type="number" min={0} step="any" className="h-8 w-28" value={newPlan.qty} onChange={(e) => setNewPlan({ ...newPlan, qty: e.target.value })} aria-label="Plan quantity" /></label>
                    <Button size="sm" disabled={busy || !newPlan.date || newPlan.qty.trim() === ""} onClick={async () => {
                      if (await savePlan({ planDate: newPlan.date, shiftId: newPlan.shiftId || null, plannedQty: Number(newPlan.qty) })) setNewPlan({ ...newPlan, qty: "" });
                    }}>Save day</Button>
                  </div>
                )}
              </div>
            )}

            {tab === "handovers" && (
              <div className="space-y-2" data-tab="handovers">
                {access?.update && p?.allocationStatus === "approved" && (
                  ctx.successors.length ? (
                    <div className="flex flex-wrap items-end gap-2 rounded-lg border p-2" data-issue-handover>
                      <label className="text-xs"><span className="mb-1 block font-medium">Hand over to</span>
                        <select className={cn(sel, "h-8 w-64")} value={issue.toId} onChange={(e) => setIssue({ ...issue, toId: e.target.value })} aria-label="Receiving process">
                          <option value="">Choose…</option>
                          {ctx.successors.map((s) => <option key={s.id} value={s.id}>{s.lineCode} · {s.itemNo}. {s.processName}</option>)}
                        </select></label>
                      <label className="text-xs"><span className="mb-1 block font-medium">Quantity (max {fmtNum(ctx.handoverable)})</span><Input type="number" min={0} step="any" className="h-8 w-32" value={issue.qty} onChange={(e) => setIssue({ ...issue, qty: e.target.value })} aria-label="Handover quantity" /></label>
                      <label className="text-xs"><span className="mb-1 block font-medium">Date</span><Input type="date" max={ctx.today} className="h-8 w-40" value={issue.date} onChange={(e) => setIssue({ ...issue, date: e.target.value })} aria-label="Handover date" /></label>
                      <label className="min-w-40 flex-1 text-xs"><span className="mb-1 block font-medium">Remarks</span><Input className="h-8" maxLength={500} value={issue.remarks} onChange={(e) => setIssue({ ...issue, remarks: e.target.value })} aria-label="Handover remarks" /></label>
                      <Button size="sm" disabled={busy || ctx.handoverable <= 0} onClick={() => void doIssue()}><Send className="mr-1.5 h-3.5 w-3.5" />Hand over</Button>
                    </div>
                  ) : <p className="text-xs text-muted-foreground">No approved process follows this one, so there is nowhere to hand over to.</p>
                )}
                <HandoverTable rows={ctx.handovers} focusId={ctx.process.id} canAct={!!access?.update} onReceive={setReceiving} onCancel={setCancelling} />
              </div>
            )}
          </div>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>

      <Dialog open={!!deleting} onOpenChange={(o) => { if (!o && !busy) setDeleting(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this daily actual?</DialogTitle>
            <DialogDescription>Its Order Manufacturing Entry is deleted too; the line record is kept with your reason. Not possible if its good output was already handed over.</DialogDescription>
          </DialogHeader>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Reason <span className="text-destructive">*</span></span>
            <Textarea value={deleteReason} maxLength={500} onChange={(e) => setDeleteReason(e.target.value)} aria-label="Delete reason" /></label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)} disabled={busy}>Back</Button>
            <Button variant="destructive" onClick={() => void doDelete()} disabled={busy || !deleteReason.trim()}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ReceiveHandoverDialog handover={receiving} today={ctx?.today ?? localToday()} onClose={() => setReceiving(null)} onDone={() => { setReceiving(null); changed(); }} />
      <CancelHandoverDialog handover={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); changed(); }} />
    </Dialog>
  );
}

function PlanRow({ plan, canEdit, onSave }: { plan: ProcessContext["plans"][number]; canEdit: boolean; onSave: (q: number | null) => Promise<boolean | undefined> }) {
  const [v, setV] = useState(String(plan.plannedQty));
  useEffect(() => setV(String(plan.plannedQty)), [plan.plannedQty]);
  const commit = async () => {
    if (v.trim() === String(plan.plannedQty)) return;
    const q = v.trim() === "" ? null : Number(v);
    if (q != null && (!Number.isFinite(q) || q < 0)) { toast.error("The plan must be 0 or more"); setV(String(plan.plannedQty)); return; }
    if (!(await onSave(q))) setV(String(plan.plannedQty));
  };
  return (
    <tr className="border-t [&>td]:px-2 [&>td]:py-1" data-plan-row={plan.planDate}>
      <td className="whitespace-nowrap">{fmtDate(plan.planDate)}</td><td>{plan.shiftName ?? "Whole day"}</td>
      <td className="text-right">
        {canEdit ? (
          <input className="h-7 w-24 rounded border bg-background px-1.5 text-right tabular-nums outline-none focus:border-primary" inputMode="decimal" value={v}
            aria-label={`Plan ${plan.planDate}`} onChange={(e) => setV(e.target.value)} onBlur={() => void commit()} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
        ) : <span className="tabular-nums">{fmtNum(plan.plannedQty)}</span>}
      </td>
      <td className="text-muted-foreground">{plan.source === "generated" ? "Generated" : "Manual"}</td>
      <td className="text-right text-[10px] text-muted-foreground">{canEdit ? "clear to remove" : ""}</td>
    </tr>
  );
}

export function HandoverTable({ rows, focusId, canAct, onReceive, onCancel }: {
  rows: HandoverRow[]; focusId?: number; canAct: boolean; onReceive: (h: HandoverRow) => void; onCancel: (h: HandoverRow) => void;
}) {
  return (
    <div className="overflow-auto rounded-lg border">
      <table className="w-full min-w-[900px] text-xs" data-handover-table>
        <thead><tr className="text-left [&>th]:bg-muted/60 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-semibold">
          <th>Date</th><th>Order</th><th>From</th><th>To</th><th className="text-right">Qty</th><th>Status</th><th className="text-right">Accepted</th><th className="text-right">Rejected</th><th>Received</th><th>Remarks</th><th />
        </tr></thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id} className={cn("border-t [&>td]:px-2 [&>td]:py-1", h.status === "cancelled" && "text-muted-foreground")} data-handover-row={h.id} data-handover-status={h.status}>
              <td className="whitespace-nowrap">{fmtDate(h.handoverDate)}</td><td>{h.workOrderNo}</td>
              <td className={cn(focusId === h.fromLineProcessId && "font-medium")}>{h.fromLine} · {h.fromItemNo}. {h.fromProcess}</td>
              <td className={cn(focusId === h.toLineProcessId && "font-medium")}>{h.toLine} · {h.toItemNo}. {h.toProcess}</td>
              <td className="text-right tabular-nums">{fmtNum(h.qty)}</td>
              <td><span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", h.status === "issued" ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300" : h.status === "received" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" : "bg-muted")}>{HANDOVER_STATUS_LABEL[h.status]}</span></td>
              <td className="text-right tabular-nums">{h.acceptedQty == null ? "" : fmtNum(h.acceptedQty)}</td>
              <td className={cn("text-right tabular-nums", (h.rejectedQty ?? 0) > 0 && "text-red-600")}>{h.rejectedQty == null ? "" : fmtNum(h.rejectedQty)}</td>
              <td className="whitespace-nowrap">{h.receivedDate ? fmtDate(h.receivedDate) : ""}</td>
              <td className="max-w-[220px] truncate" title={[h.remarks, h.receiveRemarks, h.cancelReason].filter(Boolean).join(" · ")}>{h.status === "cancelled" ? `Cancelled — ${h.cancelReason ?? ""}` : [h.remarks, h.receiveRemarks].filter(Boolean).join(" · ")}</td>
              <td className="whitespace-nowrap text-right">
                {canAct && h.status === "issued" && (
                  <>
                    <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={() => onReceive(h)}><PackageCheck className="mr-1 h-3.5 w-3.5" />Receive</Button>
                    <Button size="sm" variant="ghost" className="h-6 px-1.5 text-destructive" onClick={() => onCancel(h)}>Cancel</Button>
                  </>
                )}
              </td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={11} className="px-2 py-6 text-center text-muted-foreground">No handover.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

// ─────────────────────────────── actual form ───────────────────────────────

interface ActualForm {
  date: string; color: string; sizes: Record<string, string>; rejected: string; rework: string; shiftId: string; employeeId: string | null; employeeLabel: string;
  resourceId: number | null; resourceLabel: string; downtime: string; delayReason: string; documentNo: string; weight: string; remarks: string;
}

function ActualDialog({ state, defaultDate, onClose, onSaved }: { state: { ctx: ProcessContext; edit: ActualRow | null } | null; defaultDate: string; onClose: () => void; onSaved: (lineProcessId: number) => void }) {
  const [f, setF] = useState<ActualForm | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(requestKey());
  useEffect(() => {
    if (!state) { setF(null); return; }
    key.current = requestKey();
    const { ctx, edit } = state;
    const color = edit?.color ?? (ctx.colors.length === 1 ? ctx.colors[0].color : "");
    setF({
      date: edit?.actualDate ?? (defaultDate > ctx.today ? ctx.today : defaultDate), color,
      sizes: edit ? Object.fromEntries(Object.entries(edit.sizes).map(([s, q]) => [s, q ? String(q) : ""])) : {},
      rejected: edit ? String(edit.rejectedQty || "") : "", rework: edit ? String(edit.reworkQty || "") : "", shiftId: edit?.shiftId ?? "",
      employeeId: edit?.employeeId ?? null, employeeLabel: edit?.employeeName ?? "", resourceId: edit?.resourceId ?? null, resourceLabel: edit?.resourceCode ?? "",
      downtime: edit?.downtimeMinutes ? String(edit.downtimeMinutes) : "", delayReason: edit?.delayReason ?? "", documentNo: edit?.documentNo ?? "",
      weight: edit?.weight != null ? String(edit.weight) : "", remarks: edit?.remarks ?? "",
    });
  }, [state, defaultDate]);
  if (!state || !f) return null;
  const { ctx, edit } = state;
  const sizes = ctx.colors.find((c) => c.color === f.color)?.sizes ?? [];
  const good = sizes.reduce((t, s) => t + (Number(f.sizes[s]) || 0), 0);
  const total = good + (Number(f.rejected) || 0) + (Number(f.rework) || 0);
  const submit = async () => {
    if (busy) return;
    if (!f.color) { toast.error("Choose the colour"); return; }
    if (total <= 0) { toast.error("Enter the good, rejected or rework quantity"); return; }
    const body = {
      lineProcessId: ctx.process.id, actualDate: f.date, color: f.color,
      sizes: Object.fromEntries(sizes.map((s) => [s, Number(f.sizes[s]) || 0])),
      rejectedQty: Number(f.rejected) || 0, reworkQty: Number(f.rework) || 0, shiftId: f.shiftId || null, employeeId: f.employeeId, resourceId: f.resourceId,
      downtimeMinutes: f.downtime.trim() === "" ? 0 : Number(f.downtime), delayReason: f.delayReason.trim() || null, documentNo: f.documentNo.trim() || null,
      weight: f.weight.trim() === "" ? null : Number(f.weight), remarks: f.remarks.trim() || null, requestKey: key.current,
    };
    setBusy(true);
    try {
      const r: any = edit ? await lineTnaApi.updateActual(edit.id, body) : await lineTnaApi.postActual(body);
      toast.success(edit ? "Daily actual corrected" : `Actual posted — good ${fmtNum(good)}`);
      for (const w of r.warnings ?? []) toast.warning(w);
      onSaved(ctx.process.id);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the actual");
    } finally { setBusy(false); }
  };
  const p = ctx.process;
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-auto sm:max-w-2xl" data-actual-dialog>
        <DialogHeader>
          <DialogTitle>{edit ? "Correct daily actual" : "Enter daily actual"} — {p.lineCode} · {p.processName}</DialogTitle>
          <DialogDescription>
            {p.workOrderNo} · good so far {fmtNum(ctx.progress.good)} of {fmtNum(p.plannedQty)}{p.unitCode ? ` ${p.unitCode}` : ""}. Good is recorded as an Order Manufacturing Entry receipt of this process.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Production date *</span>
            <Input type="date" max={ctx.today} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Production date" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Colour *</span>
            <select className={sel} value={f.color} disabled={!!edit} onChange={(e) => setF({ ...f, color: e.target.value, sizes: {} })} aria-label="Colour">
              <option value="">Choose…</option>{ctx.colors.map((c) => <option key={c.color} value={c.color}>{c.color}</option>)}
            </select></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Shift</span>
            <select className={sel} value={f.shiftId} onChange={(e) => setF({ ...f, shiftId: e.target.value })} aria-label="Shift">
              <option value="">—</option>{ctx.shifts.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.startTime}–{s.endTime})</option>)}
            </select></label>
        </div>
        {!ctx.colors.length && <p className="text-xs text-destructive" role="alert">This order has no Production Colour / size quantities{p.color ? ` for ${p.color}` : ""} — enter them on the Work Order first.</p>}
        {sizes.length > 0 && (
          <div>
            <span className="mb-1 block text-xs font-medium">Good quantity by size</span>
            <div className="flex flex-wrap gap-2" data-size-grid>
              {sizes.map((s) => (
                <label key={s} className="text-xs"><span className="mb-0.5 block text-center text-muted-foreground">{s}</span>
                  <Input type="number" min={0} step="any" className="h-8 w-20 text-right" value={f.sizes[s] ?? ""} onChange={(e) => setF({ ...f, sizes: { ...f.sizes, [s]: e.target.value } })} aria-label={`Good ${s}`} /></label>
              ))}
              <div className="self-end pb-1.5 text-xs">Good <b className="tabular-nums">{fmtNum(good)}</b></div>
            </div>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Rejected</span><Input type="number" min={0} step="any" value={f.rejected} onChange={(e) => setF({ ...f, rejected: e.target.value })} aria-label="Rejected" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Rework</span><Input type="number" min={0} step="any" value={f.rework} onChange={(e) => setF({ ...f, rework: e.target.value })} aria-label="Rework" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Downtime (min)</span><Input type="number" min={0} max={1440} step={1} value={f.downtime} onChange={(e) => setF({ ...f, downtime: e.target.value })} aria-label="Downtime minutes" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Weight</span><Input type="number" min={0} step="any" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} aria-label="Weight" /></label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="text-sm"><span className="mb-1 block text-xs font-medium">Employee</span>
            <TnaLookup source="line-tna" kind="employee" value={f.employeeId} display={f.employeeLabel} ariaLabel="Employee"
              onChange={(o) => setF({ ...f, employeeId: o ? String(o.id) : null, employeeLabel: (o?.name as string) ?? "" })} /></div>
          <div className="text-sm"><span className="mb-1 block text-xs font-medium">Machine / resource</span>
            <TnaLookup source="line-tna" kind="resource" value={f.resourceId} display={f.resourceLabel} ariaLabel="Machine"
              onChange={(o) => setF({ ...f, resourceId: o ? Number(o.id) : null, resourceLabel: o ? String(o.code ?? o.name ?? "") : "" })} /></div>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Delay reason</span><Input maxLength={200} value={f.delayReason} onChange={(e) => setF({ ...f, delayReason: e.target.value })} aria-label="Delay reason" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs font-medium">Document No</span><Input maxLength={50} value={f.documentNo} onChange={(e) => setF({ ...f, documentNo: e.target.value })} aria-label="Document No" /></label>
        </div>
        <label className="text-sm"><span className="mb-1 block text-xs font-medium">Remarks</span><Textarea maxLength={500} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} aria-label="Remarks" /></label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy || !f.color || total <= 0 || !f.date}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}{edit ? "Save correction" : "Post actual"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
