"use client";

// PLM → Critical Path Chart → "Critical Paths" tab: the original one-path Gantt (CriticalPath / CriticalPathTask),
// kept as it was, with its broken wiring fixed (2026-12-02):
//   • GET critical-path/:id/gantt answers { criticalPath, gantt, ... } — the screen expected a bare array, so
//     the tasks never appeared;
//   • New Path / Add Task sent fields those tables don't have (title / createdBy / name / duration ...), so
//     saving failed — they now send the table's own fields (name, title, plannedStart / plannedEnd ...);
//   • dates are shown as calendar days ("01 Dec 2026"), never shifted by the browser's timezone.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { DatePicker } from "@/components/ui/date-picker";
import { plmApi } from "@/lib/nexuscore-api";
import { dayDiff, parseChartDate } from "@/lib/plm/critical-path-chart";
import { toast } from "sonner";
import { Plus } from "lucide-react";

const showDate = (v: unknown) => { const d = parseChartDate(v); return d.kind === "ok" ? d.text : d.kind === "missing" ? "—" : "Invalid date"; };

export function CriticalPathGantt() {
  const [paths, setPaths] = useState<any[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [gantt, setGantt] = useState<any[]>([]);
  const [styleCards, setStyleCards] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [form, setForm] = useState<any>({ title: "", styleCardId: "", startDate: "", endDate: "" });
  const [taskForm, setTaskForm] = useState<any>({ name: "", plannedStart: "", plannedEnd: "", department: "" });
  const [saving, setSaving] = useState(false);

  const loadPaths = async (pick?: string) => {
    setLoading(true);
    try {
      const [cp, sc] = await Promise.all([plmApi.criticalPath.list({}), plmApi.styleCards.list({ limit: "200" })]);
      const list: any[] = Array.isArray(cp) ? cp : ((cp as any)?.data ?? []);
      setPaths(list);
      setStyleCards((sc as any)?.data ?? []);
      setSelected((cur) => pick || cur || list[0]?.id || "");
    } catch (e: any) {
      toast.error(e?.message || "Couldn't load critical paths");
    } finally { setLoading(false); }
  };
  useEffect(() => { void loadPaths(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const loadGantt = (id: string) =>
    plmApi.criticalPath.gantt(id)
      .then((r: any) => setGantt(Array.isArray(r) ? r : Array.isArray(r?.gantt) ? r.gantt : []))
      .catch((e: any) => { setGantt([]); toast.error(e?.message || "Couldn't load the critical path"); });
  useEffect(() => { if (selected) void loadGantt(selected); }, [selected]);

  const createPath = async () => {
    if (!form.title.trim() || !form.styleCardId) return toast.error("Title and style required");
    if (!form.startDate || !form.endDate) return toast.error("Start and end dates required");
    setSaving(true);
    try {
      const r: any = await plmApi.criticalPath.create({ styleCardId: form.styleCardId, name: form.title.trim(), startDate: form.startDate, endDate: form.endDate });
      toast.success("Critical path created");
      setOpen(false);
      await loadPaths(r?.id);
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  const addTask = async () => {
    if (!taskForm.name.trim() || !selected) return toast.error("Task name required");
    if (!taskForm.plannedStart || !taskForm.plannedEnd) return toast.error("Planned start and end required");
    setSaving(true);
    try {
      await plmApi.criticalPath.addTask(selected, { title: taskForm.name.trim(), plannedStart: taskForm.plannedStart, plannedEnd: taskForm.plannedEnd, departmentId: taskForm.department.trim() || undefined });
      toast.success("Task added");
      setTaskOpen(false);
      await loadGantt(selected);
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  const selectedPath = paths.find((p) => p.id === selected);
  // Bar geometry in whole calendar days (inclusive), from the planned dates.
  const valid = gantt.filter((t) => parseChartDate(t.plannedStart).kind === "ok" && parseChartDate(t.plannedEnd).kind === "ok");
  const iso = (v: unknown) => { const d = parseChartDate(v); return d.kind === "ok" ? d.iso : ""; };
  const minDate = valid.length ? valid.map((t) => iso(t.plannedStart)).sort()[0] : null;
  const maxDate = valid.length ? valid.map((t) => iso(t.plannedEnd)).sort().slice(-1)[0] : null;
  const totalDays = minDate && maxDate ? (dayDiff(minDate, maxDate) ?? 0) + 1 : 0;
  const pct = (from: unknown) => (totalDays && minDate ? ((dayDiff(minDate, from) ?? 0) / totalDays) * 100 : 0);
  const span = (a: unknown, b: unknown) => (totalDays ? (((dayDiff(a, b) ?? 0) + 1) / totalDays) * 100 : 0);

  return (
    <div className="space-y-4" data-critical-path-gantt>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {paths.length > 0 && (
            <Select value={selected} onValueChange={setSelected}>
              <SelectTrigger className="h-8 w-72"><SelectValue placeholder="Select critical path" /></SelectTrigger>
              <SelectContent>{paths.map((p) => <SelectItem key={p.id} value={p.id}>{p.name ?? p.title}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {selectedPath?.styleCard && <Badge variant="outline">{selectedPath.styleCard.styleNumber} — {selectedPath.styleCard.title}</Badge>}
        </div>
        <div className="flex gap-2">
          {selected && <Button size="sm" variant="outline" onClick={() => { setTaskForm({ name: "", plannedStart: "", plannedEnd: "", department: "" }); setTaskOpen(true); }}><Plus className="mr-1 h-4 w-4" />Add Task</Button>}
          <Button size="sm" onClick={() => { setForm({ title: "", styleCardId: "", startDate: "", endDate: "" }); setOpen(true); }}><Plus className="mr-1 h-4 w-4" />New Path</Button>
        </div>
      </div>

      {loading ? <Skeleton className="h-64 w-full" /> : gantt.length === 0 ? (
        <div className="rounded-lg border py-16 text-center text-sm text-muted-foreground">
          {paths.length === 0 ? "No critical paths yet. Create one to get started." : "No tasks in this critical path. Add tasks to build the Gantt chart."}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <div className="flex items-center gap-4 border-b bg-muted/50 px-4 py-2">
            <span className="w-48 shrink-0 text-xs text-muted-foreground">Task</span>
            <div className="flex flex-1 justify-between text-xs text-muted-foreground">
              <span>{minDate ? showDate(minDate) : ""}</span>
              <span>{maxDate ? showDate(maxDate) : ""}</span>
            </div>
          </div>
          <div className="divide-y">
            {gantt.map((task) => {
              const ok = parseChartDate(task.plannedStart).kind === "ok" && parseChartDate(task.plannedEnd).kind === "ok";
              const hasActual = parseChartDate(task.actualStart).kind === "ok" && parseChartDate(task.actualEnd).kind === "ok";
              return (
                <div key={task.id} className="flex items-center gap-4 px-4 py-2 hover:bg-muted/20" data-gantt-task={task.id}>
                  <div className="w-48 shrink-0">
                    <p className="text-sm font-medium">{task.title ?? task.name}</p>
                    {task.departmentId && <p className="text-xs text-muted-foreground">{task.departmentId}</p>}
                  </div>
                  <div className="relative h-8 flex-1">
                    {ok ? (
                      <div className="absolute top-0.5 h-3 rounded bg-blue-300 opacity-80 dark:bg-blue-700" style={{ left: `${pct(task.plannedStart)}%`, width: `${span(task.plannedStart, task.plannedEnd)}%` }} title={`Planned: ${showDate(task.plannedStart)} → ${showDate(task.plannedEnd)}`} />
                    ) : (
                      <span className="text-xs text-muted-foreground" title={`Planned: ${String(task.plannedStart ?? "")} → ${String(task.plannedEnd ?? "")}`}>No valid planned dates</span>
                    )}
                    {hasActual && <div className="absolute bottom-0.5 h-3 rounded bg-green-400 dark:bg-green-600" style={{ left: `${pct(task.actualStart)}%`, width: `${span(task.actualStart, task.actualEnd)}%` }} title={`Actual: ${showDate(task.actualStart)} → ${showDate(task.actualEnd)}`} />}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex gap-4 border-t bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-4 rounded bg-blue-300 dark:bg-blue-700" /> Planned</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-4 rounded bg-green-400 dark:bg-green-600" /> Actual</span>
          </div>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>New Critical Path</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Title *</Label><Input value={form.title} onChange={(e) => setForm((p: any) => ({ ...p, title: e.target.value }))} /></div>
            <div><Label>Style Card *</Label>
              <Select value={form.styleCardId} onValueChange={(v) => setForm((p: any) => ({ ...p, styleCardId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select style" /></SelectTrigger>
                <SelectContent>{styleCards.map((s) => <SelectItem key={s.id} value={s.id}>{s.styleNumber} — {s.title}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Start Date *</Label><DatePicker value={form.startDate} onChange={(e) => setForm((p: any) => ({ ...p, startDate: e.target.value }))} /></div>
              <div><Label>End Date *</Label><DatePicker value={form.endDate} onChange={(e) => setForm((p: any) => ({ ...p, endDate: e.target.value }))} /></div>
            </div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={createPath} disabled={saving}>Create</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={taskOpen} onOpenChange={setTaskOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add Critical Path Task</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Task Name *</Label><Input value={taskForm.name} onChange={(e) => setTaskForm((p: any) => ({ ...p, name: e.target.value }))} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Planned Start *</Label><DatePicker value={taskForm.plannedStart} onChange={(e) => setTaskForm((p: any) => ({ ...p, plannedStart: e.target.value }))} /></div>
              <div><Label>Planned End *</Label><DatePicker value={taskForm.plannedEnd} onChange={(e) => setTaskForm((p: any) => ({ ...p, plannedEnd: e.target.value }))} /></div>
            </div>
            <div><Label>Department</Label><Input value={taskForm.department} onChange={(e) => setTaskForm((p: any) => ({ ...p, department: e.target.value }))} /></div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setTaskOpen(false)}>Cancel</Button><Button onClick={addTask} disabled={saving}>Add</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
