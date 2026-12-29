"use client";

import { useEffect, useState } from "react";
import { PlmCrudTable } from "../../_components/plm-crud-table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { legacyErpApi, plmApi } from "@/lib/nexuscore-api";
import { toast } from "sonner";

interface Process {
  id: string; name: string; code: string; departmentId: string; isActive: boolean; standardTime?: number; legacyProcessId?: number | null; department?: { name: string };
  workMode?: WorkMode | null; subcontractTypeId?: number | null; subcontractTypeName?: string | null; requirementType?: string | null;
}
/** "Work done by" — decides where the Task Center reads this process's progress from (production entries,
 *  Subcontract Sent vs Received of its Subcontract Type, or the requirement vs Purchase Receipts). */
type WorkMode = "inhouse" | "subcontract" | "purchase";
const WORK_MODE_LABEL: Record<WorkMode, string> = { inhouse: "In-house", subcontract: "Subcontract", purchase: "Purchase" };
const REQUIREMENTS = [["fabric", "Fabric"], ["yarn", "Yarn"], ["trim", "Trim"], ["ornament", "Ornament"]] as const;
const requirementLabel = (v?: string | null) => REQUIREMENTS.find(([k]) => k === v)?.[1] ?? "";
const EMPTY = { name: '', code: '', departmentId: '', standardTime: '', isActive: true, legacyProcessId: '', workMode: '', subcontractTypeId: '', requirementType: '' };
/** A legacy process (MA_Process) — what Order Manufacturing Entry records a Route process under. */
interface LegacyProcess { id: number; code: string | null; name: string | null }
const legacyLabel = (p?: LegacyProcess) => (p ? [p.code, p.name].filter(Boolean).join(" ") : "");

export default function ProcessCardsPage() {
  const [data, setData] = useState<Process[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [legacy, setLegacy] = useState<LegacyProcess[]>([]);
  const [subTypes, setSubTypes] = useState<{ id: number; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      // Legacy processes: the same MA_Process master Order Manufacturing Entry's Process dropdown reads.
      const [r, d, l, s] = await Promise.all([plmApi.processCards.list(), plmApi.departments.list(), legacyErpApi.lookupTable("process").catch(() => []),
        legacyErpApi.lookupTable("subcontract-type").catch(() => [])]);
      setSubTypes(Array.isArray(s) ? (s as any[]).map((x) => ({ id: Number(x.id), name: String(x.name ?? x.code ?? x.id) })) : []);
      setData(Array.isArray(r) ? r : []);
      setDepts(Array.isArray(d) ? d : []);
      setLegacy(Array.isArray(l) ? (l as any[]).map((x) => ({ id: Number(x.id), code: x.code ?? null, name: x.name ?? null })) : []);
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    if (!form.name || !form.code) return toast.error("Name and code required");
    if (form.workMode === "subcontract" && !form.subcontractTypeId) return toast.error("Choose the Subcontract Type");
    if (form.workMode === "purchase" && !form.requirementType) return toast.error("Choose the Requirement this process buys");
    setSaving(true);
    try {
      const payload = { ...form, standardTime: form.standardTime ? parseFloat(form.standardTime) : undefined, legacyProcessId: form.legacyProcessId ? Number(form.legacyProcessId) : null,
        workMode: form.workMode || null, subcontractTypeId: form.subcontractTypeId ? Number(form.subcontractTypeId) : null, requirementType: form.requirementType || null };
      if (editing) { await plmApi.processCards.update(editing, payload); toast.success("Updated"); }
      else { await plmApi.processCards.create(payload); toast.success("Created"); }
      setOpen(false); load();
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  return (
    <div className="p-6">
      <div className="mb-2"><p className="text-xs text-muted-foreground">General Definitions › Process Cards</p><h1 className="text-lg font-semibold">Process Cards</h1></div>
      <PlmCrudTable title="" storageKey="processCards" data={data} loading={loading} searchKey="name"
        onAdd={() => { setForm(EMPTY); setEditing(null); setOpen(true); }}
        onEdit={(r) => { setForm({ name: r.name, code: r.code, departmentId: r.departmentId, standardTime: r.standardTime || '', isActive: r.isActive, legacyProcessId: r.legacyProcessId != null ? String(r.legacyProcessId) : '',
          workMode: r.workMode ?? '', subcontractTypeId: r.subcontractTypeId != null ? String(r.subcontractTypeId) : '', requirementType: r.requirementType ?? '' }); setEditing(r.id); setOpen(true); }}
        onDelete={async (r) => { await plmApi.processCards.delete(r.id); load(); }}
        columns={[
          { key: 'name', label: 'Process' },
          { key: 'code', label: 'Code', render: (r) => <Badge variant="outline">{r.code}</Badge> },
          { key: 'department', label: 'Department', render: (r) => r.department?.name || '—' },
          { key: 'standardTime', label: 'Std Time (min)', render: (r) => r.standardTime ? `${r.standardTime}` : '—' },
          { key: 'legacyProcessId', label: 'Legacy Process', render: (r) => (r.legacyProcessId != null ? legacyLabel(legacy.find((l) => l.id === r.legacyProcessId)) || `#${r.legacyProcessId}` : '—') },
          { key: 'workMode', label: 'Work Done By', render: (r) => r.workMode
            ? [WORK_MODE_LABEL[r.workMode], r.workMode === 'subcontract' ? r.subcontractTypeName : null, requirementLabel(r.requirementType) || null].filter(Boolean).join(' · ')
            : '—' },
          { key: 'isActive', label: 'Status', render: (r) => <Badge variant={r.isActive ? 'default' : 'secondary'}>{r.isActive ? 'Active' : 'Inactive'}</Badge> },
        ]}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editing ? 'Edit' : 'Add'} Process</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm((p: any) => ({ ...p, name: e.target.value }))} /></div>
            <div><Label>Code *</Label><Input value={form.code} onChange={(e) => setForm((p: any) => ({ ...p, code: e.target.value.toUpperCase() }))} /></div>
            <div><Label>Department</Label>
              <Select value={form.departmentId || "__none__"} onValueChange={(v) => setForm((p: any) => ({ ...p, departmentId: v === "__none__" ? "" : v }))}>
                <SelectTrigger><SelectValue placeholder="Select department" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— None —</SelectItem>
                  {depts.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Standard Time (min)</Label><Input type="number" value={form.standardTime} onChange={(e) => setForm((p: any) => ({ ...p, standardTime: e.target.value }))} /></div>
            <div><Label>Legacy Process (Order Manufacturing)</Label>
              <Select value={form.legacyProcessId || "__none__"} onValueChange={(v) => setForm((p: any) => ({ ...p, legacyProcessId: v === "__none__" ? "" : v }))}>
                <SelectTrigger><SelectValue placeholder="Not linked" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— Not linked —</SelectItem>
                  {legacy.map((l) => <SelectItem key={l.id} value={String(l.id)}>{legacyLabel(l)}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">The process Order Manufacturing Entry records this Route process under.</p>
            </div>
            <div><Label>Work Done By</Label>
              <Select value={form.workMode || "__none__"} onValueChange={(v) => setForm((p: any) => ({ ...p, workMode: v === "__none__" ? "" : v,
                subcontractTypeId: v === "subcontract" ? p.subcontractTypeId : "", requirementType: v === "inhouse" || v === "__none__" ? "" : p.requirementType }))}>
                <SelectTrigger aria-label="Work Done By"><SelectValue placeholder="Not set" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— Not set —</SelectItem>
                  {(Object.keys(WORK_MODE_LABEL) as WorkMode[]).map((k) => <SelectItem key={k} value={k}>{WORK_MODE_LABEL[k]}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                {form.workMode === "subcontract" ? "Task Center progress = Received ÷ (Sent − Sent Return) of this Subcontract Type for the Work Order."
                  : form.workMode === "purchase" ? "Task Center progress = Purchase Receipts ÷ the saved requirement of the Work Order."
                    : "Task Center progress = production entries (Order Manufacturing Entry)."}
              </p>
            </div>
            {form.workMode === "subcontract" && (
              <div><Label>Subcontract Type *</Label>
                <Select value={form.subcontractTypeId || "__none__"} onValueChange={(v) => setForm((p: any) => ({ ...p, subcontractTypeId: v === "__none__" ? "" : v }))}>
                  <SelectTrigger aria-label="Subcontract Type"><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Select —</SelectItem>
                    {subTypes.map((s) => <SelectItem key={s.id} value={String(s.id)}>{s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {(form.workMode === "subcontract" || form.workMode === "purchase") && (
              <div><Label>Requirement{form.workMode === "purchase" ? " *" : ""}</Label>
                <Select value={form.requirementType || "__none__"} onValueChange={(v) => setForm((p: any) => ({ ...p, requirementType: v === "__none__" ? "" : v }))}>
                  <SelectTrigger aria-label="Requirement"><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— None —</SelectItem>
                    {REQUIREMENTS.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}
                  </SelectContent>
                </Select>
                {form.workMode === "subcontract" && <p className="mt-1 text-xs text-muted-foreground">Optional: the requirement the task's Requirements link opens.</p>}
              </div>
            )}
            <div className="flex items-center gap-2"><Switch checked={form.isActive} onCheckedChange={(v) => setForm((p: any) => ({ ...p, isActive: v }))} /><Label>Active</Label></div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={save} disabled={saving}>Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
