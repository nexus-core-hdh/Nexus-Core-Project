"use client";

import * as React from "react";
import { toast } from "sonner";
import { CalendarClock, Pause, Play, Pencil, Plus, RefreshCw, RotateCcw, Send, Trash2, FlaskConical, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  reportSchedulesApi, type CommunicationAccess, type ReportSchedule, type ScheduleDashboard, type ScheduleRun,
} from "@/lib/email/api";
import { loadCommunicationAccess, NO_COMMUNICATION_ACCESS } from "@/lib/email/nav";
import { errorText, fmtDateTime, useConfirm } from "./confirm-dialog";
import { ScheduleForm } from "./schedule-form";

// Reports → Scheduled Reports: Overview (real counts only), Schedules, Run History. Every action is checked again by the
// server; the buttons only follow the user's rights.

const SCHEDULE_STATUS: Record<ReportSchedule["status"], { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  active: { label: "Active", variant: "default" },
  paused: { label: "Paused", variant: "secondary" },
  ended: { label: "Ended", variant: "outline" },
  disabled: { label: "Stopped", variant: "destructive" },
};
const RUN_STATUS: Record<ScheduleRun["status"], { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  succeeded: { label: "Sent", variant: "default" },
  partial: { label: "Partly sent", variant: "secondary" },
  failed: { label: "Failed", variant: "destructive" },
  running: { label: "Running", variant: "outline" },
};
const KIND: Record<ScheduleRun["kind"], string> = { scheduled: "Scheduled", manual: "Run now", test: "Test email", retry: "Retry" };

function describeRule(s: ReportSchedule) {
  const every = s.interval > 1 ? `every ${s.interval} ` : "";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  switch (s.frequency) {
    case "once": return `Once on ${s.startDate} at ${s.time}`;
    case "daily": return `${every ? `Every ${s.interval} days` : "Daily"} at ${s.time}`;
    case "weekly": return `${every ? `Every ${s.interval} weeks` : "Weekly"} on ${(s.weekdays ?? []).map((d) => days[d]).join(", ")} at ${s.time}`;
    case "monthly": return `${every ? `Every ${s.interval} months` : "Monthly"} on day ${s.monthDay} at ${s.time}`;
    case "yearly": return `${every ? `Every ${s.interval} years` : "Yearly"} on ${s.monthDay}/${s.month} at ${s.time}`;
  }
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card data-stat={label}>
      <CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl">{value}</CardTitle></CardHeader>
      {hint && <CardContent className="pt-0 text-xs text-muted-foreground">{hint}</CardContent>}
    </Card>
  );
}

function RunHistory({ access, scheduleId, refreshKey, onChanged }: { access: CommunicationAccess; scheduleId?: string; refreshKey: number; onChanged: () => void }) {
  const [status, setStatus] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [data, setData] = React.useState<{ rows: ScheduleRun[]; total: number; pageCount: number } | null>(null);
  const { ask, dialog } = useConfirm();

  const load = React.useCallback(async () => {
    try { setData(await reportSchedulesApi.runs({ scheduleId, status: status || undefined, page, pageSize: 25 })); }
    catch (e) { toast.error(errorText(e)); }
  }, [scheduleId, status, page]);
  React.useEffect(() => { void load(); }, [load, refreshKey]);

  const retry = (r: ScheduleRun) => {
    const ambiguous = r.deliveryStatus === "ambiguous";
    ask({
      title: ambiguous ? "This email may already have been delivered" : "Retry this run?",
      action: ambiguous ? "Send again anyway" : "Retry",
      destructive: ambiguous,
      description: ambiguous
        ? "The mail server dropped the connection while the message was being sent, so it may have arrived. Check with the recipients first — retrying can send a duplicate."
        : "The report is generated again with today's data and sent to the schedule's current recipients.",
      run: async () => {
        try {
          const out = await reportSchedulesApi.retry(r.id, ambiguous);
          if (out?.status === "succeeded") toast.success("Report sent"); else toast.error(out?.errorMessage || "The retry did not succeed");
        } catch (e) { toast.error(errorText(e)); }
        await load();
        onChanged();
      },
    });
  };

  return (
    <div className="space-y-3" data-run-history>
      <div className="flex items-center gap-2">
        <NativeSelect value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44" data-run-status-filter>
          <option value="">All runs</option><option value="succeeded">Sent</option><option value="failed">Failed / partly sent</option><option value="running">Running</option>
        </NativeSelect>
        <Button variant="outline" size="sm" onClick={load}><RefreshCw className="size-4" /></Button>
        {data && <span className="text-sm text-muted-foreground">{data.total} run(s)</span>}
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Started</TableHead>{!scheduleId && <TableHead>Schedule</TableHead>}<TableHead>Kind</TableHead><TableHead>Result</TableHead>
            <TableHead>File</TableHead><TableHead>Recipients</TableHead><TableHead>Details</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {data?.rows.length === 0 && <TableRow><TableCell colSpan={8} className="text-muted-foreground">No runs yet.</TableCell></TableRow>}
            {data?.rows.map((r) => {
              const st = RUN_STATUS[r.status] ?? { label: r.status, variant: "secondary" as const };
              const canRetry = access.schedules.run && r.kind !== "test" && (r.status === "failed" || r.status === "partial");
              return (
                <TableRow key={r.id} data-run-row={r.id} data-run-status={r.status}>
                  <TableCell className="whitespace-nowrap text-sm">{fmtDateTime(r.startedAt)}{r.skippedOccurrences > 0 && <div className="text-xs text-amber-600">{r.skippedOccurrences} missed run(s) caught up</div>}</TableCell>
                  {!scheduleId && <TableCell className="text-sm">{r.scheduleName}</TableCell>}
                  <TableCell className="text-sm">{KIND[r.kind]}{r.triggeredByName && <div className="text-xs text-muted-foreground">{r.triggeredByName}</div>}</TableCell>
                  <TableCell>
                    <Badge variant={st.variant}>{st.label}</Badge>
                    {r.deliveryStatus === "ambiguous" && <div className="text-xs text-amber-600">Delivery unknown</div>}
                  </TableCell>
                  <TableCell className="text-sm">{r.fileName ?? "—"}{r.fileSize != null && <div className="text-xs text-muted-foreground">{Math.ceil(r.fileSize / 1024)} KB{r.rowCount != null ? ` · ${r.rowCount} rows` : ""}{r.truncated ? " · cut to the row limit" : ""}</div>}</TableCell>
                  <TableCell className="max-w-56 text-xs">
                    {r.recipients ? [...r.recipients.to, ...r.recipients.cc].join(", ") : "—"}
                    {r.recipients?.rejected?.length ? <div className="text-destructive">Refused: {r.recipients.rejected.join(", ")}</div> : null}
                  </TableCell>
                  <TableCell className="max-w-72 text-xs">{r.errorMessage ? <span className="text-destructive" data-run-error>{r.errorMessage}</span> : r.sentFrom ? `From ${r.sentFrom}` : ""}</TableCell>
                  <TableCell className="text-right">{canRetry && <Button size="sm" variant="outline" onClick={() => retry(r)} data-run-retry><RotateCcw className="size-4" />Retry</Button>}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent></Card>
      {data && data.pageCount > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page} of {data.pageCount}</span>
          <Button size="sm" variant="outline" disabled={page >= data.pageCount} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      {dialog}
    </div>
  );
}

export function ScheduledReports() {
  const [access, setAccess] = React.useState<CommunicationAccess | null>(null);
  const [tab, setTab] = React.useState("schedules");
  const [dash, setDash] = React.useState<ScheduleDashboard | null>(null);
  const [rows, setRows] = React.useState<ReportSchedule[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState("all");
  const [search, setSearch] = React.useState("");
  const [editing, setEditing] = React.useState<{ open: boolean; schedule: ReportSchedule | null }>({ open: false, schedule: null });
  const [historyOf, setHistoryOf] = React.useState<ReportSchedule | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const { ask, dialog } = useConfirm();

  React.useEffect(() => { void loadCommunicationAccess().then(setAccess); }, []);
  const a = access ?? NO_COMMUNICATION_ACCESS;

  const load = React.useCallback(async () => {
    try {
      const [d, list] = await Promise.all([reportSchedulesApi.dashboard(), reportSchedulesApi.list({ status, search: search.trim() || undefined })]);
      setDash(d); setRows(list); setError(null);
    } catch (e) { setError(errorText(e)); }
  }, [status, search]);
  React.useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  const changed = () => { void load(); setRefreshKey((k) => k + 1); };

  const act = async (id: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(id);
    try { await fn(); toast.success(ok); } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); changed(); }
  };
  const runAndReport = async (id: string, fn: () => Promise<ScheduleRun>, label: string) => {
    setBusy(id);
    try {
      const r = await fn();
      if (r?.status === "succeeded") toast.success(`${label}: sent`);
      else if (r?.status === "partial") toast.warning(`${label}: some recipients were refused`);
      else toast.error(`${label}: ${r?.errorMessage || "failed"}`);
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(null); changed(); }
  };

  if (access && !access.schedules.view) {
    return <div className="p-4"><Card><CardContent className="py-6 text-sm">You do not have access to Scheduled Reports.</CardContent></Card></div>;
  }

  return (
    <div className="space-y-4 p-4" data-scheduled-reports>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Scheduled Reports</h1>
          <p className="text-sm text-muted-foreground">Saved reports generated on a schedule and emailed as attachments.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={changed}><RefreshCw className="size-4" /></Button>
          {a.schedules.create && <Button size="sm" onClick={() => setEditing({ open: true, schedule: null })} data-new-schedule><Plus className="size-4" />New schedule</Button>}
        </div>
      </div>

      {error && <Card><CardContent className="py-6 text-sm text-destructive" data-load-error>{error}</CardContent></Card>}

      {dash && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" data-schedule-dashboard>
          <Stat label="Active" value={dash.schedules.active} hint={`${dash.schedules.total} schedule(s) in all`} />
          <Stat label="Paused" value={dash.schedules.paused} />
          <Stat label="Stopped / ended" value={dash.schedules.stopped} />
          <Stat label="Last 30 days" value={<span>{dash.last30Days.sent} sent · <span className={dash.last30Days.failed ? "text-destructive" : ""}>{dash.last30Days.failed} failed</span></span>} />
          <Stat label="Next run" value={<span className="text-base">{dash.nextRun ? fmtDateTime(dash.nextRun.nextRunAt, dash.nextRun.timezone) : "—"}</span>} hint={dash.nextRun?.name} />
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList><TabsTrigger value="schedules"><CalendarClock className="size-4" />Schedules</TabsTrigger><TabsTrigger value="runs" data-tab-runs><History className="size-4" />Run history</TabsTrigger></TabsList>

        <TabsContent value="schedules" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect value={status} onChange={(e) => setStatus(e.target.value)} className="w-44" data-schedule-status-filter>
              <option value="all">All schedules</option><option value="active">Active</option><option value="paused">Paused</option>
              <option value="disabled">Stopped</option><option value="ended">Ended</option><option value="failed">Last run failed</option>
            </NativeSelect>
            <Input className="w-64" placeholder="Search name or report" value={search} onChange={(e) => setSearch(e.target.value)} data-schedule-search />
          </div>
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Schedule</TableHead><TableHead>Report</TableHead><TableHead>When</TableHead><TableHead>Status</TableHead>
                <TableHead>Next run</TableHead><TableHead>Last run</TableHead><TableHead className="text-right">Actions</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows?.length === 0 && <TableRow><TableCell colSpan={7} className="text-muted-foreground">No scheduled reports{status !== "all" || search ? " match" : " yet"}.</TableCell></TableRow>}
                {rows?.map((s) => {
                  const st = SCHEDULE_STATUS[s.status];
                  const last = s.lastRunStatus ? RUN_STATUS[s.lastRunStatus] : null;
                  const b = busy === s.id;
                  return (
                    <TableRow key={s.id} data-schedule-row={s.name} data-schedule-status={s.status}>
                      <TableCell><div className="font-medium">{s.name}</div><div className="text-xs text-muted-foreground">{s.to.length + s.cc.length + s.bcc.length} recipient(s) · from {s.emailAccount?.emailAddress ?? "—"}{s.emailAccount && !s.emailAccount.connected ? " (disconnected)" : ""}</div></TableCell>
                      <TableCell className="text-sm">{s.reportName ?? <span className="text-destructive">Report deleted</span>}<div className="text-xs text-muted-foreground">{s.reportModuleLabel} · {s.format.toUpperCase()}</div></TableCell>
                      <TableCell className="text-sm">{describeRule(s)}<div className="text-xs text-muted-foreground">{s.timezone}</div></TableCell>
                      <TableCell><Badge variant={st.variant}>{st.label}</Badge>{s.statusReason && s.status === "disabled" && <div className="mt-1 max-w-56 text-xs text-destructive" data-schedule-reason>{s.statusReason}</div>}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{s.status === "active" ? fmtDateTime(s.nextRunAt, s.timezone) : "—"}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm">{s.lastRunAt ? <>{fmtDateTime(s.lastRunAt, s.timezone)} {last && <Badge variant={last.variant} className="ml-1">{last.label}</Badge>}</> : "Never"}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {a.schedules.run && s.status !== "disabled" && (
                            <Button size="sm" variant="ghost" aria-label="Run now" title="Run now" disabled={b} data-run-now onClick={() => ask({
                              title: `Send "${s.name}" now?`, action: "Run now",
                              description: `The report is generated and emailed to all ${s.to.length + s.cc.length + s.bcc.length} recipient(s) now. The schedule itself does not change.`,
                              run: () => runAndReport(s.id, () => reportSchedulesApi.runNow(s.id), "Run now"),
                            })}><Send className="size-4" /></Button>
                          )}
                          {a.schedules.run && (
                            <Button size="sm" variant="ghost" aria-label="Send test email to me" title="Send test email to me" disabled={b} data-test-email
                              onClick={() => runAndReport(s.id, () => reportSchedulesApi.testEmail(s.id), "Test email")}><FlaskConical className="size-4" /></Button>
                          )}
                          {a.schedules.update && s.status === "active" && (
                            <Button size="sm" variant="ghost" aria-label="Pause" title="Pause" disabled={b} data-pause onClick={() => act(s.id, () => reportSchedulesApi.pause(s.id), "Paused")}><Pause className="size-4" /></Button>
                          )}
                          {a.schedules.update && s.status === "paused" && (
                            <Button size="sm" variant="ghost" aria-label="Resume" title="Resume" disabled={b} data-resume onClick={() => ask({
                              title: `Resume "${s.name}"?`, action: "Resume",
                              description: "It continues from now. Runs missed while it was paused are not sent.",
                              run: () => act(s.id, () => reportSchedulesApi.resume(s.id), "Resumed"),
                            })}><Play className="size-4" /></Button>
                          )}
                          {a.schedules.update && <Button size="sm" variant="ghost" aria-label="Edit" title="Edit" onClick={() => setEditing({ open: true, schedule: s })} data-edit-schedule><Pencil className="size-4" /></Button>}
                          <Button size="sm" variant="ghost" aria-label="Run history" title="Run history" onClick={() => setHistoryOf(s)}><History className="size-4" /></Button>
                          {a.schedules.delete && (
                            <Button size="sm" variant="ghost" aria-label="Delete" title="Delete" data-delete-schedule onClick={() => ask({
                              title: `Delete "${s.name}"?`, action: "Delete", destructive: true,
                              description: "It stops running. Its run history is kept for the audit trail.",
                              run: () => act(s.id, () => reportSchedulesApi.remove(s.id), "Deleted"),
                            })}><Trash2 className="size-4" /></Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent></Card>
          {historyOf && (
            <Card data-schedule-history={historyOf.name}>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="text-base">Run history — {historyOf.name}</CardTitle>
                <Button size="sm" variant="ghost" onClick={() => setHistoryOf(null)}>Close</Button>
              </CardHeader>
              <CardContent><RunHistory access={a} scheduleId={historyOf.id} refreshKey={refreshKey} onChanged={changed} /></CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="runs"><RunHistory access={a} refreshKey={refreshKey} onChanged={changed} /></TabsContent>
      </Tabs>

      <ScheduleForm open={editing.open} schedule={editing.schedule} onClose={() => setEditing({ open: false, schedule: null })} onSaved={changed} />
      {dialog}
    </div>
  );
}
