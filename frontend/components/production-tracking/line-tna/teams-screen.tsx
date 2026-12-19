"use client";

// Production Tracking → Production Teams (ProductionTeam + members = this company's Employee Cards). A team is the
// default crew of a line or a TNA process; the Grand Gantt's "employee" filter finds the processes of the teams an
// employee belongs to. A team still used by a line or a process cannot be deleted (the server refuses it).
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Plus, RefreshCw, Search, Trash2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { lineTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { PageHeader } from "../shared";
import { TnaLookup, optionLabel } from "../tna/tna-lookup";
import { NoAccess, useLineTnaAccess, type ProductionTeam } from "./common";

interface TeamForm {
  id: number | null; code: string; name: string; inUse: boolean; departmentCardId: string | null; departmentLabel: string;
  supervisorEmployeeId: string | null; supervisorLabel: string; members: { id: string; name: string; code: string | null }[];
}
const EMPTY: TeamForm = { id: null, code: "", name: "", inUse: true, departmentCardId: null, departmentLabel: "", supervisorEmployeeId: null, supervisorLabel: "", members: [] };

export function ProductionTeamsScreen() {
  const { access, error: accessError } = useLineTnaAccess();
  const [rows, setRows] = useState<ProductionTeam[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<TeamForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(() => {
    let live = true;
    setError(null);
    const t = setTimeout(() => {
      lineTnaApi.teams({ search: search.trim() || undefined })
        .then((r) => { if (live) setRows(r as ProductionTeam[]); })
        .catch((e) => { if (live) setError(e?.message ?? "Couldn't load the teams"); });
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [search]);
  useEffect(() => { if (access?.read) return load(); }, [access?.read, load]);

  const open = (t: ProductionTeam | null) => setForm(t ? {
    id: t.id, code: t.code, name: t.name, inUse: t.inUse !== false, departmentCardId: t.departmentCardId, departmentLabel: t.departmentName ?? "",
    supervisorEmployeeId: t.supervisorEmployeeId, supervisorLabel: t.supervisorName ?? "", members: t.members ?? [],
  } : { ...EMPTY });

  const save = async () => {
    if (!form || saving) return;
    if (!form.code.trim() || !form.name.trim()) { toast.error("Team Code and Team Name are required"); return; }
    setSaving(true);
    try {
      await lineTnaApi.saveTeam(form.id, {
        code: form.code.trim(), name: form.name.trim(), inUse: form.inUse, departmentCardId: form.departmentCardId,
        supervisorEmployeeId: form.supervisorEmployeeId, memberIds: form.members.map((m) => m.id),
      });
      toast.success(form.id ? `Team ${form.code.trim()} saved` : `Team ${form.code.trim()} created`);
      setForm(null);
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the team");
    } finally {
      setSaving(false);
    }
  };
  const doDelete = async () => {
    if (!form?.id) return;
    setSaving(true);
    try {
      await lineTnaApi.removeTeam(form.id);
      toast.success(`Team ${form.code} deleted`);
      setConfirmDelete(false); setForm(null);
      load();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't delete the team");
      setConfirmDelete(false);
    } finally {
      setSaving(false);
    }
  };

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) return <NoAccess what="Production Teams" />;
  const canSave = form ? (form.id ? access?.update : access?.create) : false;
  return (
    <div className="space-y-4 p-4 md:p-6" data-production-teams>
      <PageHeader icon={Users} title="Production Teams" subtitle="Crews assigned to production lines and TNA processes">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => load()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Refresh</Button>
          <Button size="sm" onClick={() => open(null)} disabled={!access?.create}><Plus className="mr-1.5 h-3.5 w-3.5" />New Team</Button>
        </div>
      </PageHeader>
      <div className="relative w-72">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input className="pl-8" placeholder="Search code, name, supervisor…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search teams" />
      </div>
      {error && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</div>}
      <div className="overflow-auto rounded-xl border bg-card">
        <table className="w-full min-w-[800px] text-sm">
          <thead className="bg-muted/60 text-left text-xs text-foreground/80">
            <tr>
              <th className="px-3 py-2 font-semibold">Team Code</th><th className="px-3 py-2 font-semibold">Team Name</th><th className="px-3 py-2 font-semibold">Department</th>
              <th className="px-3 py-2 font-semibold">Supervisor</th><th className="px-3 py-2 font-semibold">Members</th><th className="px-3 py-2 text-center font-semibold">In Use</th>
            </tr>
          </thead>
          <tbody>
            {rows == null && !error && [0, 1].map((i) => <tr key={i}><td colSpan={6} className="px-3 py-2"><Skeleton className="h-5 w-full" /></td></tr>)}
            {rows?.map((t) => (
              <tr key={t.id} className={cn("cursor-pointer border-t hover:bg-muted/40", !t.inUse && "text-muted-foreground")} onClick={() => open(t)} data-team-row={t.code}>
                <td className="px-3 py-2 font-medium">{t.code}</td><td className="px-3 py-2">{t.name}</td><td className="px-3 py-2">{t.departmentName ?? "—"}</td>
                <td className="px-3 py-2">{t.supervisorName ?? "—"}</td>
                <td className="max-w-[320px] truncate px-3 py-2" title={t.members.map((m) => m.name).join(", ")}>{t.members.length ? `${t.members.length} · ${t.members.slice(0, 3).map((m) => m.name).join(", ")}${t.members.length > 3 ? "…" : ""}` : "—"}</td>
                <td className="px-3 py-2 text-center">{t.inUse ? "Yes" : "No"}</td>
              </tr>
            ))}
            {rows?.length === 0 && <tr><td colSpan={6} className="px-3 py-10 text-center text-xs text-muted-foreground">No teams{search ? " match the search" : " yet — use New Team"}.</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={!!form} onOpenChange={(o) => { if (!o && !saving) setForm(null); }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? `Team ${form.code}` : "New Team"}</DialogTitle>
            <DialogDescription>Members are this company&apos;s Employee Cards.</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Team Code <span className="text-destructive">*</span></span>
                <Input value={form.code} maxLength={20} disabled={!canSave} onChange={(e) => setForm({ ...form, code: e.target.value })} aria-label="Team Code" /></label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium">Team Name <span className="text-destructive">*</span></span>
                <Input value={form.name} maxLength={100} disabled={!canSave} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Team Name" /></label>
              <div className="text-sm"><span className="mb-1 block text-xs font-medium">Department</span>
                <TnaLookup source="line-tna" kind="department" value={form.departmentCardId} display={form.departmentLabel} disabled={!canSave} ariaLabel="Department"
                  onChange={(o) => setForm({ ...form, departmentCardId: o ? String(o.id) : null, departmentLabel: optionLabel(o) })} /></div>
              <div className="text-sm"><span className="mb-1 block text-xs font-medium">Supervisor</span>
                <TnaLookup source="line-tna" kind="employee" value={form.supervisorEmployeeId} display={form.supervisorLabel} disabled={!canSave} ariaLabel="Supervisor"
                  onChange={(o) => setForm({ ...form, supervisorEmployeeId: o ? String(o.id) : null, supervisorLabel: (o?.name as string) ?? "" })} /></div>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <Checkbox checked={form.inUse} disabled={!canSave} onCheckedChange={(v) => setForm({ ...form, inUse: v === true })} aria-label="In Use" />In Use
              </label>
              <div className="sm:col-span-2">
                <span className="mb-1 block text-xs font-medium">Members ({form.members.length})</span>
                <div className="flex max-h-40 flex-wrap gap-1.5 overflow-auto rounded-md border p-2" data-team-members>
                  {form.members.map((m) => (
                    <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                      {m.name}{m.code ? <span className="text-muted-foreground">({m.code})</span> : null}
                      {canSave && <button type="button" aria-label={`Remove ${m.name}`} className="rounded-full p-0.5 hover:bg-background" onClick={() => setForm({ ...form, members: form.members.filter((x) => x.id !== m.id) })}><X className="h-3 w-3" /></button>}
                    </span>
                  ))}
                  {!form.members.length && <span className="text-xs text-muted-foreground">No members.</span>}
                </div>
                {canSave && (
                  <div className="mt-1.5 w-72">
                    <TnaLookup source="line-tna" kind="employee" compact value={null} display="" placeholder="Add a member…" ariaLabel="Add member" allowClear={false}
                      onChange={(o) => { if (o && !form.members.some((m) => m.id === String(o.id))) setForm({ ...form, members: [...form.members, { id: String(o.id), name: String(o.name ?? ""), code: (o.code as string) ?? null }] }); }} />
                  </div>
                )}
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:justify-between">
            <div>
              {form?.id && access?.delete && (
                <Button variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/5 hover:text-destructive" disabled={saving} onClick={() => setConfirmDelete(true)}>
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

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete team {form?.code}?</AlertDialogTitle>
            <AlertDialogDescription>A team still used by a production line or a TNA process cannot be deleted.</AlertDialogDescription>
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
