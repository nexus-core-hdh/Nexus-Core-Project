"use client";

// Production Tracking → Production Lines. The legacy line master (MA_Line + MA_LineItem = the resources /
// machines on the line), company-owned and soft-deleted like every legacy master. Daily Capacity drives the
// "Qty ÷ line capacity" duration rule of the Line-wise TNA; Department / Supervisor / Team are the line's defaults.
// A line with live allocations cannot be deleted (the server refuses it). Backend: legacy-erp/line-tna.service.ts.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Factory, Loader2, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup, optionLabel } from "../tna/tna-lookup";
import { NoAccess, fmtNum, useLineTnaAccess, type ProductionLine } from "./common";

interface LineForm {
  id: number | null; code: string; name: string; explanation: string; dailyCapacity: string; inUse: boolean;
  departmentCardId: string | null; departmentLabel: string; supervisorEmployeeId: string | null; supervisorLabel: string;
  teamId: number | null; teamLabel: string; resources: { id: number; code: string | null; name: string | null }[];
}
const EMPTY: LineForm = {
  id: null, code: "", name: "", explanation: "", dailyCapacity: "", inUse: true, departmentCardId: null, departmentLabel: "",
  supervisorEmployeeId: null, supervisorLabel: "", teamId: null, teamLabel: "", resources: [],
};

export function ProductionLinesScreen() {
  const { access, error: accessError } = useLineTnaAccess();
  const [rows, setRows] = useState<ProductionLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [inUse, setInUse] = useState<"" | "true" | "false">("");
  const [form, setForm] = useState<LineForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ProductionLine | null>(null);

  const load = useCallback(() => {
    let live = true;
    setError(null);
    const t = setTimeout(() => {
      lineTnaApi.lines({ search: search.trim() || undefined, inUse: inUse || undefined })
        .then((r) => { if (live) setRows(r as ProductionLine[]); })
        .catch((e) => { if (live) setError(e?.message ?? "Couldn't load the production lines"); });
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [search, inUse]);
  useEffect(() => { if (access?.read) return load(); }, [access?.read, load]);

  const open = async (l: ProductionLine | null) => {
    if (!l) { setForm({ ...EMPTY }); return; }
    try {
      const full: any = await lineTnaApi.line(l.id);
      setForm({
        id: l.id, code: full.code ?? "", name: full.name ?? "", explanation: full.explanation ?? "", dailyCapacity: full.dailyCapacity == null ? "" : String(full.dailyCapacity),
        inUse: full.inUse !== false, departmentCardId: full.departmentCardId, departmentLabel: full.departmentName ?? "", supervisorEmployeeId: full.supervisorEmployeeId,
        supervisorLabel: full.supervisorName ?? "", teamId: full.teamId, teamLabel: full.teamName ?? "", resources: full.resources ?? [],
      });
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't open the line");
    }
  };

  const save = async () => {
    if (!form || saving) return;
    if (!form.code.trim() || !form.name.trim()) { toast.error("Line Code and Line Name are required"); return; }
    if (form.dailyCapacity.trim() && !(Number(form.dailyCapacity) >= 0)) { toast.error("Daily Capacity must be 0 or more"); return; }
    setSaving(true);
    try {
      await lineTnaApi.saveLine(form.id, {
        code: form.code.trim(), name: form.name.trim(), explanation: form.explanation.trim() || null,
        dailyCapacity: form.dailyCapacity.trim() === "" ? null : Number(form.dailyCapacity), inUse: form.inUse,
        departmentCardId: form.departmentCardId, supervisorEmployeeId: form.supervisorEmployeeId, teamId: form.teamId,
        resourceIds: form.resources.map((r) => r.id),
      });
      toast.success(form.id ? `Line ${form.code.trim()} saved` : `Line ${form.code.trim()} created`);
      setForm(null);
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the line");
    } finally {
      setSaving(false);
    }
  };
  const doDelete = async () => {
    if (!confirmDelete) return;
    setSaving(true);
    try {
      await lineTnaApi.removeLine(confirmDelete.id);
      toast.success(`Line ${confirmDelete.code} deleted`);
      setConfirmDelete(null); setForm(null);
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't delete the line");
      setConfirmDelete(null);
    } finally {
      setSaving(false);
    }
  };

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Production Lines" />;
  const canSave = form ? (form.id ? access?.update : access?.create) : false;
  return (
    <div className="space-y-4 p-4 md:p-6" data-production-lines>
      <PageHeader icon={Factory} title="Production Lines" subtitle="Lines that production orders are allocated to — capacity, supervisor, team and resources">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => load()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Refresh</Button>
          <Button size="sm" onClick={() => void open(null)} disabled={!access?.create}><Plus className="mr-1.5 h-3.5 w-3.5" />New Line</Button>
        </div>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search code, name, department, supervisor…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search lines" />
        </div>
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={inUse} onChange={(e) => setInUse(e.target.value as typeof inUse)} aria-label="In Use filter">
          <option value="">All lines</option><option value="true">In Use</option><option value="false">Not In Use</option>
        </select>
      </div>

      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}
      <div className="overflow-auto rounded-xl border bg-card">
        <table className="w-full min-w-[960px] text-sm">
          <thead className="bg-muted/60 text-left text-xs text-foreground/80">
            <tr>
              <th className="px-3 py-2 font-semibold">Line Code</th><th className="px-3 py-2 font-semibold">Line Name</th>
              <th className="px-3 py-2 text-right font-semibold">Daily Capacity</th><th className="px-3 py-2 font-semibold">Department</th>
              <th className="px-3 py-2 font-semibold">Supervisor</th><th className="px-3 py-2 font-semibold">Team</th>
              <th className="px-3 py-2 text-right font-semibold">Resources</th><th className="px-3 py-2 text-right font-semibold">Allocations</th>
              <th className="px-3 py-2 text-center font-semibold">In Use</th>
            </tr>
          </thead>
          <tbody>
            {rows == null && !error && [0, 1, 2].map((i) => <tr key={i}><td colSpan={9} className="px-3 py-2"><Skeleton className="h-5 w-full" /></td></tr>)}
            {rows?.map((l) => (
              <tr key={l.id} className={cn("cursor-pointer border-t hover:bg-muted/40", !l.inUse && "text-muted-foreground")} onClick={() => void open(l)} data-line-row={l.code}>
                <td className="px-3 py-2 font-medium">{l.code}</td><td className="px-3 py-2">{l.name}</td>
                <td className="px-3 py-2 text-right tabular-nums">{l.dailyCapacity == null ? <span className="text-muted-foreground">not set</span> : fmtNum(l.dailyCapacity)}</td>
                <td className="px-3 py-2">{l.departmentName ?? "—"}</td><td className="px-3 py-2">{l.supervisorName ?? "—"}</td><td className="px-3 py-2">{l.teamName ?? "—"}</td>
                <td className="px-3 py-2 text-right tabular-nums">{l.resources}</td><td className="px-3 py-2 text-right tabular-nums">{l.allocations}</td>
                <td className="px-3 py-2 text-center">{l.inUse ? "Yes" : "No"}</td>
              </tr>
            ))}
            {rows?.length === 0 && <tr><td colSpan={9} className="px-3 py-10 text-center text-xs text-muted-foreground">No production lines{search || inUse ? " match the filter" : " yet — use New Line"}.</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => { if (!o && !saving) setForm(null); }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? `Production Line ${form.code}` : "New Production Line"}</DialogTitle>
            <DialogDescription>Daily Capacity is the pieces a line produces per working day — the &quot;Qty ÷ line capacity&quot; processes are planned from it.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Line Code <span className="text-destructive">*</span></span>
                <Input value={form.code} maxLength={25} disabled={!canSave} onChange={(e) => setForm({ ...form, code: e.target.value })} aria-label="Line Code" /></label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Line Name <span className="text-destructive">*</span></span>
                <Input value={form.name} maxLength={250} disabled={!canSave} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Line Name" /></label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Daily Capacity (pcs / working day)</span>
                <Input value={form.dailyCapacity} inputMode="decimal" disabled={!canSave} onChange={(e) => setForm({ ...form, dailyCapacity: e.target.value.replace(/[^\d.]/g, "") })} aria-label="Daily Capacity" /></label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Explanation</span>
                <Input value={form.explanation} maxLength={100} disabled={!canSave} onChange={(e) => setForm({ ...form, explanation: e.target.value })} aria-label="Explanation" /></label>
              <div className="text-sm"><span className="mb-1 block text-xs font-medium">Department</span>
                <TnaLookup source="line-tna" kind="department" value={form.departmentCardId} display={form.departmentLabel} disabled={!canSave} ariaLabel="Department"
                  onChange={(o) => setForm({ ...form, departmentCardId: o ? String(o.id) : null, departmentLabel: optionLabel(o) })} /></div>
              <div className="text-sm"><span className="mb-1 block text-xs font-medium">Supervisor</span>
                <TnaLookup source="line-tna" kind="employee" value={form.supervisorEmployeeId} display={form.supervisorLabel} disabled={!canSave} ariaLabel="Supervisor"
                  onChange={(o) => setForm({ ...form, supervisorEmployeeId: o ? String(o.id) : null, supervisorLabel: (o?.name as string) ?? "" })} /></div>
              <div className="text-sm"><span className="mb-1 block text-xs font-medium">Team</span>
                <TnaLookup source="line-tna" kind="team" value={form.teamId} display={form.teamLabel} disabled={!canSave} ariaLabel="Team"
                  onChange={(o) => setForm({ ...form, teamId: o ? Number(o.id) : null, teamLabel: (o?.name as string) ?? "" })} /></div>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <Checkbox checked={form.inUse} disabled={!canSave} onCheckedChange={(v) => setForm({ ...form, inUse: v === true })} aria-label="In Use" />In Use
              </label>
              <div className="sm:col-span-2">
                <span className="mb-1 block text-xs font-medium">Resources / machines on the line</span>
                <div className="flex flex-wrap gap-1.5 rounded-md border p-2" data-line-resources>
                  {form.resources.map((r) => (
                    <span key={r.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                      {optionLabel(r)}
                      {canSave && <button type="button" aria-label={`Remove ${r.code ?? r.name}`} className="rounded-full p-0.5 hover:bg-background" onClick={() => setForm({ ...form, resources: form.resources.filter((x) => x.id !== r.id) })}><X className="h-3 w-3" /></button>}
                    </span>
                  ))}
                  {!form.resources.length && <span className="text-xs text-muted-foreground">No resources.</span>}
                </div>
                {canSave && (
                  <div className="mt-1.5 w-72">
                    <TnaLookup source="line-tna" kind="resource" compact value={null} display="" placeholder="Add a resource…" ariaLabel="Add resource" allowClear={false}
                      onChange={(o) => { if (o && !form.resources.some((r) => r.id === Number(o.id))) setForm({ ...form, resources: [...form.resources, { id: Number(o.id), code: (o.code as string) ?? null, name: (o.name as string) ?? null }] }); }} />
                  </div>
                )}
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:justify-between">
            <div>
              {form?.id && access?.delete && (
                <Button variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/5 hover:text-destructive" disabled={saving}
                  onClick={() => { const l = rows?.find((x) => x.id === form.id); if (l) setConfirmDelete(l); }}>
                  <Trash2 className="mr-1.5 h-4 w-4" />Delete
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setForm(null)} disabled={saving}>Close</Button>
              <Button onClick={() => void save()} disabled={!canSave || saving}>{saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirmDelete} onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete line {confirmDelete?.code}?</AlertDialogTitle>
            <AlertDialogDescription>The line is removed from the lists (kept in the database as deleted). A line with live allocations cannot be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void doDelete(); }} disabled={saving}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
