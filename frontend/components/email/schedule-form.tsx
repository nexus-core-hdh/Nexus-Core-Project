"use client";

import * as React from "react";
import { toast } from "sonner";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  emailAccountsApi, reportSchedulesApi,
  type Frequency, type ReportFormat, type ReportPrompt, type ReportSchedule, type SchedulableReport, type ScheduleInput,
} from "@/lib/email/api";
import { errorText } from "./confirm-dialog";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FREQ: { value: Frequency; label: string }[] = [
  { value: "once", label: "Once" }, { value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" }, { value: "yearly", label: "Yearly" },
];
const FORMAT_LABEL: Record<ReportFormat, string> = { pdf: "PDF", xlsx: "Excel (XLSX)", csv: "CSV" };

const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
const timeZones = (): string[] => {
  try { return (Intl as any).supportedValuesOf?.("timeZone") ?? [localTz(), "UTC"]; } catch { return [localTz(), "UTC"]; }
};
const todayIn = (tz: string) => {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
};
/** Splits a recipient box on commas, semicolons, spaces and new lines. */
export const splitEmails = (v: string) => v.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);

interface FormState {
  name: string; report: string; params: Record<string, { value?: string; value2?: string }>; format: ReportFormat;
  frequency: Frequency; interval: string; weekdays: number[]; monthDay: string; month: string; time: string; timezone: string;
  startDate: string; endDate: string; to: string; cc: string; bcc: string; emailAccountId: string; subject: string; message: string;
}

function fromSchedule(s: ReportSchedule | null): FormState {
  const tz = s?.timezone ?? localTz();
  return {
    name: s?.name ?? "", report: s ? `${s.reportModule}|${s.reportId}` : "", params: s?.params ?? {}, format: s?.format ?? "pdf",
    frequency: s?.frequency ?? "weekly", interval: String(s?.interval ?? 1), weekdays: s?.weekdays ?? [1],
    monthDay: String(s?.monthDay ?? 1), month: String(s?.month ?? 1), time: s?.time ?? "08:00", timezone: tz,
    startDate: s?.startDate ?? todayIn(tz), endDate: s?.endDate ?? "",
    to: (s?.to ?? []).join(", "), cc: (s?.cc ?? []).join(", "), bcc: (s?.bcc ?? []).join(", "),
    emailAccountId: s?.emailAccountId ?? "", subject: s?.subject ?? "", message: s?.message ?? "",
  };
}

export function ScheduleForm({ open, schedule, onClose, onSaved }: {
  open: boolean; schedule: ReportSchedule | null; onClose: () => void; onSaved: (s: ReportSchedule) => void;
}) {
  const [f, setF] = React.useState<FormState>(() => fromSchedule(null));
  const [reports, setReports] = React.useState<SchedulableReport[]>([]);
  const [reportSearch, setReportSearch] = React.useState("");
  const [senders, setSenders] = React.useState<{ id: string; displayName: string; emailAddress: string; isDefault: boolean; status: string }[]>([]);
  const [prompts, setPrompts] = React.useState<ReportPrompt[]>([]);
  const [saving, setSaving] = React.useState(false);
  const zones = React.useMemo(timeZones, []);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));

  React.useEffect(() => {
    if (!open) return;
    setReportSearch("");
    const base = fromSchedule(schedule);
    setF(base);
    reportSchedulesApi.reports().then(setReports).catch((e) => toast.error(errorText(e)));
    emailAccountsApi.senders().then((list) => {
      setSenders(list);
      if (!schedule) {
        const def = list.find((a) => a.isDefault) ?? list[0];
        if (def) setF((x) => (x.emailAccountId ? x : { ...x, emailAccountId: def.id }));
      }
    }).catch(() => setSenders([]));
  }, [open, schedule]);

  React.useEffect(() => {
    if (!open || !f.report) { setPrompts([]); return; }
    const [module, id] = f.report.split("|");
    let live = true;
    reportSchedulesApi.prompts(module, id).then((p) => { if (live) setPrompts(p); }).catch(() => { if (live) setPrompts([]); });
    return () => { live = false; };
  }, [open, f.report]);

  const byModule = React.useMemo(() => {
    const m = new Map<string, SchedulableReport[]>();
    // Search by report name (or module): every word must match; the chosen report always stays listed.
    const words = reportSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    for (const r of reports) {
      const hay = `${r.name} ${r.moduleLabel}`.toLowerCase();
      if (words.length && !words.every((w) => hay.includes(w)) && `${r.module}|${r.id}` !== f.report) continue;
      m.set(r.moduleLabel, [...(m.get(r.moduleLabel) ?? []), r]);
    }
    return [...m.entries()];
  }, [reports, reportSearch, f.report]);
  const matchCount = byModule.reduce((n, [, list]) => n + list.length, 0);
  const selected = reports.find((r) => `${r.module}|${r.id}` === f.report);
  // A schedule whose sender was disconnected or is no longer shared with this user still shows it (so the save error is clear).
  const senderMissing = !!f.emailAccountId && !senders.some((s) => s.id === f.emailAccountId);

  const save = async () => {
    const [reportModule, reportId] = f.report.split("|");
    const body: ScheduleInput = {
      name: f.name.trim(), reportModule, reportId, params: f.params, format: f.format,
      frequency: f.frequency, interval: Number(f.interval) || 1,
      weekdays: f.frequency === "weekly" ? [...f.weekdays].sort() : null,
      monthDay: f.frequency === "monthly" || f.frequency === "yearly" ? Number(f.monthDay) : null,
      month: f.frequency === "yearly" ? Number(f.month) : null,
      time: f.time, timezone: f.timezone, startDate: f.startDate, endDate: f.frequency === "once" ? null : f.endDate || null,
      to: splitEmails(f.to), cc: splitEmails(f.cc), bcc: splitEmails(f.bcc),
      emailAccountId: f.emailAccountId, subject: f.subject.trim(), message: f.message.trim() || null,
    };
    setSaving(true);
    try {
      const saved = schedule ? await reportSchedulesApi.update(schedule.id, body) : await reportSchedulesApi.create(body);
      toast.success(schedule ? "Scheduled report saved" : "Scheduled report created");
      onSaved(saved);
      onClose();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const setParam = (id: string, key: "value" | "value2", v: string) =>
    setF((x) => ({ ...x, params: { ...x.params, [id]: { ...x.params[id], [key]: v } } }));

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-schedule-form>
        <DialogHeader>
          <DialogTitle>{schedule ? "Edit scheduled report" : "New scheduled report"}</DialogTitle>
          <DialogDescription>The report is generated with your rights when it runs, and emailed as an attachment.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="sr-name">Schedule name</Label>
            <Input id="sr-name" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="Weekly order status" /></div>

          <div className="space-y-1"><Label htmlFor="sr-report">Report</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={reportSearch} onChange={(e) => {
                const q = e.target.value; setReportSearch(q);
                // Exactly one report matches → choose it, so typing its name is enough.
                const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
                const hits = words.length ? reports.filter((r) => words.every((w) => `${r.name} ${r.moduleLabel}`.toLowerCase().includes(w))) : [];
                if (hits.length === 1 && `${hits[0].module}|${hits[0].id}` !== f.report) setF((x) => ({ ...x, report: `${hits[0].module}|${hits[0].id}`, params: {} }));
              }}
                placeholder="Search reports by name…" className="h-8 pl-7 text-sm" aria-label="Search reports" data-schedule-report-search />
            </div>
            {reportSearch.trim() && <p className="text-xs text-muted-foreground" data-schedule-report-matches>{matchCount === 0 ? "No report matches" : `${matchCount} match${matchCount === 1 ? "" : "es"}`}</p>}
            <NativeSelect id="sr-report" value={f.report} onChange={(e) => setF((x) => ({ ...x, report: e.target.value, params: {} }))} data-schedule-report>
              <option value="">Choose a saved report…</option>
              {byModule.map(([label, list]) => (
                <optgroup key={label} label={label}>{list.map((r) => <option key={r.id} value={`${r.module}|${r.id}`}>{r.name}</option>)}</optgroup>
              ))}
            </NativeSelect>
            {reports.length === 0 && <p className="text-xs text-muted-foreground">No saved reports you may export. Build one in Report Builder first.</p>}
          </div>
          <div className="space-y-1"><Label htmlFor="sr-format">Attachment format</Label>
            <NativeSelect id="sr-format" value={f.format} onChange={(e) => set("format", e.target.value as ReportFormat)}>
              {(selected?.formats ?? (["pdf", "xlsx", "csv"] as ReportFormat[])).map((x) => <option key={x} value={x}>{FORMAT_LABEL[x]}</option>)}
            </NativeSelect></div>

          {prompts.length > 0 && (
            <div className="space-y-2 rounded-md border p-3 sm:col-span-2" data-schedule-prompts>
              <div className="text-sm font-medium">Report parameters</div>
              {prompts.map((p) => (
                <div key={p.id} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr_1fr]">
                  <Label className="text-sm">{p.label} <span className="text-muted-foreground">{p.operatorLabel}</span></Label>
                  {p.needsValue ? (
                    <Input type={p.type === "date" ? "date" : p.type === "number" ? "number" : "text"} value={f.params[p.id]?.value ?? ""}
                      onChange={(e) => setParam(p.id, "value", e.target.value)} placeholder="Empty = all" />
                  ) : <span className="text-xs text-muted-foreground">No value needed</span>}
                  {p.needsSecondValue && (
                    <Input type={p.type === "date" ? "date" : p.type === "number" ? "number" : "text"} value={f.params[p.id]?.value2 ?? ""}
                      onChange={(e) => setParam(p.id, "value2", e.target.value)} placeholder="and" />
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1"><Label htmlFor="sr-freq">Repeat</Label>
            <NativeSelect id="sr-freq" value={f.frequency} onChange={(e) => set("frequency", e.target.value as Frequency)} data-schedule-frequency>
              {FREQ.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
            </NativeSelect></div>
          {f.frequency !== "once" && (
            <div className="space-y-1"><Label htmlFor="sr-interval">Every</Label>
              <div className="flex items-center gap-2">
                <Input id="sr-interval" className="w-24" inputMode="numeric" value={f.interval} onChange={(e) => set("interval", e.target.value.replace(/\D/g, ""))} />
                <span className="text-sm text-muted-foreground">{{ daily: "day(s)", weekly: "week(s)", monthly: "month(s)", yearly: "year(s)" }[f.frequency]}</span>
              </div></div>
          )}

          {f.frequency === "weekly" && (
            <div className="space-y-1 sm:col-span-2"><Label>On</Label>
              <div className="flex flex-wrap gap-1" data-schedule-weekdays>
                {WEEKDAYS.map((d, i) => {
                  const on = f.weekdays.includes(i);
                  return <Button key={d} type="button" size="sm" variant={on ? "default" : "outline"} aria-pressed={on}
                    onClick={() => set("weekdays", on ? f.weekdays.filter((x) => x !== i) : [...f.weekdays, i])}>{d}</Button>;
                })}
              </div></div>
          )}
          {f.frequency === "yearly" && (
            <div className="space-y-1"><Label htmlFor="sr-month">Month</Label>
              <NativeSelect id="sr-month" value={f.month} onChange={(e) => set("month", e.target.value)}>
                {MONTHS.map((m, i) => <option key={m} value={String(i + 1)}>{m}</option>)}
              </NativeSelect></div>
          )}
          {(f.frequency === "monthly" || f.frequency === "yearly") && (
            <div className="space-y-1"><Label htmlFor="sr-day">Day of month</Label>
              <Input id="sr-day" inputMode="numeric" value={f.monthDay} onChange={(e) => set("monthDay", e.target.value.replace(/\D/g, ""))} />
              <p className="text-xs text-muted-foreground">29–31 runs on the month&apos;s last day when the month is shorter.</p></div>
          )}

          <div className="space-y-1"><Label htmlFor="sr-time">Time</Label>
            <Input id="sr-time" type="time" value={f.time} onChange={(e) => set("time", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="sr-tz">Time zone</Label>
            <NativeSelect id="sr-tz" value={f.timezone} onChange={(e) => set("timezone", e.target.value)}>
              {(zones.includes(f.timezone) ? zones : [f.timezone, ...zones]).map((z) => <option key={z} value={z}>{z}</option>)}
            </NativeSelect></div>
          <div className="space-y-1"><Label htmlFor="sr-start">{f.frequency === "once" ? "Date" : "Starts on"}</Label>
            <Input id="sr-start" type="date" value={f.startDate} onChange={(e) => set("startDate", e.target.value)} /></div>
          {f.frequency !== "once" && (
            <div className="space-y-1"><Label htmlFor="sr-end">Ends on (optional)</Label>
              <Input id="sr-end" type="date" value={f.endDate} onChange={(e) => set("endDate", e.target.value)} /></div>
          )}

          <div className="space-y-1 sm:col-span-2"><Label htmlFor="sr-from">Send from</Label>
            <NativeSelect id="sr-from" value={f.emailAccountId} onChange={(e) => set("emailAccountId", e.target.value)} data-schedule-sender>
              <option value="">Choose a mailbox…</option>
              {senderMissing && <option value={f.emailAccountId}>{schedule?.emailAccount?.emailAddress ?? "Current mailbox"} (not available to you)</option>}
              {senders.map((s) => <option key={s.id} value={s.id}>{s.displayName} &lt;{s.emailAddress}&gt;{s.status !== "active" ? ` — ${s.status}` : ""}</option>)}
            </NativeSelect>
            {senders.length === 0 && <p className="text-xs text-muted-foreground">No mailbox is shared with you. Ask an email administrator (Communication → Email Accounts).</p>}
          </div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="sr-to">To</Label>
            <Textarea id="sr-to" rows={2} value={f.to} onChange={(e) => set("to", e.target.value)} placeholder="name@company.com, other@company.com" /></div>
          <div className="space-y-1"><Label htmlFor="sr-cc">Cc</Label>
            <Input id="sr-cc" value={f.cc} onChange={(e) => set("cc", e.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor="sr-bcc">Bcc</Label>
            <Input id="sr-bcc" value={f.bcc} onChange={(e) => set("bcc", e.target.value)} /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="sr-subject">Subject</Label>
            <Input id="sr-subject" value={f.subject} onChange={(e) => set("subject", e.target.value)} placeholder="Weekly order status" /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="sr-message">Message (optional)</Label>
            <Textarea id="sr-message" rows={3} value={f.message} onChange={(e) => set("message", e.target.value)} /></div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving || !f.report} data-schedule-save>{saving ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
