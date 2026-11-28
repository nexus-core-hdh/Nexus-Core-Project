"use client";

// PLM Template screen — redesigned to match the legacy ERP reference screenshot (dense "No" +
// General header, grouped-by-Sample-Type Detail grid). Reuses the existing PlmTemplate backend
// module end to end (plmApi.templates / plm-definitions.service.ts); the only change below the
// data layer was extending PlmTemplate with the header FKs the reference needs and adding a real
// PlmTemplateLine detail table — no new module, no duplicate CRUD. See schema.prisma's "PLM —
// Templates" section and plm-definitions.service.ts's own "PLM Templates" section for the data
// model this screen is bound to.
//
// The template FORM. The saved templates are listed on /plm/templates (the Current Accounts list pattern);
// a row there opens this form in its own workspace tab (`?id=<template id>&mode=edit` — one tab per template,
// so two templates never share one form's state) and "+ Create New" opens it blank (`?mode=create`). No record
// is created until Save; every successful Save / Duplicate / Delete tells an open list to reload.
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceRecordLabel } from "@/hooks/use-workspace-tab-title";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { navigateOrOpenTab, openListTab } from "@/lib/workspace/navigate";
import { ListButton } from "@/components/shared/list-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { plmApi } from "@/lib/nexuscore-api";
import { customerApi } from "@/lib/api";
import { toast } from "sonner";
import { LookupField } from "@/components/legacy-erp/lookup-field";
import { LookupDialog } from "@/components/legacy-erp/lookup-dialog";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Plus, Trash2, Save, FilePlus2, Copy, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { processLabel, processOptions, type ProcessCardOption } from "../_lib/process-options";
import { PLM_TEMPLATES_LIST_PATH, notifyTemplatesChanged, templateEditorHref } from "../_lib/template-events";

/** The backend's staged migration that adds PlmTemplateLine.processId (named in the disabled-PROCESS note). */
const LINE_PROCESS_MIGRATION = "20261123000000_plm_template_line_process";

interface LineRow {
  clientId: string;
  __rowId: string | null;
  previousOrderNo: string;
  sampleTypeId: string;
  /** The line's own Process (ProcessCard id) — "" when none. */
  processId: string;
  activityTypeId: string;
  mandatory: boolean;
  selectSampleType: boolean;
  duration: string;
  resourceEmployeeId: string;
  quantity: string;
  explanation: string;
  specialCode: string;
  inUse: boolean;
}

const uid = () => Math.random().toString(36).slice(2, 10);
const emptyLine = (): LineRow => ({
  clientId: uid(), __rowId: null, previousOrderNo: "", sampleTypeId: "", processId: "", activityTypeId: "",
  mandatory: false, selectSampleType: false, duration: "", resourceEmployeeId: "",
  quantity: "", explanation: "", specialCode: "", inUse: true,
});

const emptyHeader = {
  id: "", code: "", name: "", description: "", isActive: true,
  departmentId: "", customerId: "", styleCardId: "", styleGroup: "", brand: "", styleDepartmentId: "", styleSpecialCode: "",
};

function HField({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={cn("space-y-0.5", wide && "col-span-2")}>
      <Label className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

const inCls = "h-7 text-[13px]";
const CELL = "border-r border-b border-border px-1.5 py-0.5 text-[12px]";
const HEAD = "sticky top-0 z-10 border-r border-b border-border px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground bg-muted whitespace-nowrap";

/** What makes the form "changed": header values + line values (not the per-render clientIds). */
const snapshotOf = (header: any, lines: LineRow[]) =>
  JSON.stringify([header, lines.map(({ clientId: _c, ...rest }) => rest)]);
const EMPTY_SNAPSHOT = snapshotOf(emptyHeader, [emptyLine()]);

export default function PlmTemplateScreen() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id") || "";
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((s) => s.closeTab);

  const [header, setHeader] = useState<any>(emptyHeader);
  const [customerLabel, setCustomerLabel] = useState("");
  const [styleLabel, setStyleLabel] = useState("");
  const [lines, setLines] = useState<LineRow[]>(() => [emptyLine()]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!initialId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmDeleteRow, setConfirmDeleteRow] = useState<string | null>(null);
  const [confirmDeleteTemplate, setConfirmDeleteTemplate] = useState(false);
  const [noLookupOpen, setNoLookupOpen] = useState(false);
  // Repeated clicks on Save while one is in flight never send a second create (the state flag alone can lag a render).
  const savingRef = useRef(false);
  // Unsaved-change tracking: the snapshot of the last loaded / saved state (a new form = its defaults).
  const [baseline, setBaseline] = useState(EMPTY_SNAPSHOT);
  const isDirty = !loading && !loadError && snapshotOf(header, lines) !== baseline;

  useWorkspaceRecordId(header.id || null);
  useWorkspaceRecordLabel(header.id ? [header.code, header.name].filter(Boolean).join(" — ") || undefined : undefined);

  const [departments, setDepartments] = useState<any[]>([]);
  const [sampleTypes, setSampleTypes] = useState<any[]>([]);
  const [activityTypes, setActivityTypes] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const [deps, st, at, emp] = await Promise.all([
          plmApi.departments.list(), plmApi.sampleTypes.list(), plmApi.activityTypes.list(), plmApi.employees.list(),
        ]);
        setDepartments(Array.isArray(deps) ? deps : (deps as any)?.data || []);
        setSampleTypes(Array.isArray(st) ? st : (st as any)?.data || []);
        setActivityTypes(Array.isArray(at) ? at : (at as any)?.data || []);
        setEmployees(Array.isArray(emp) ? emp : (emp as any)?.data || []);
      } catch (e: any) {
        toast.error(e.message || "Failed to load lookups");
      }
    })();
  }, []);

  // PROCESS options — the PLM process master (ProcessCard), loaded on its own so its loading / empty /
  // failed states show in the dropdown itself. `lineProcessStatus` = whether this database can keep a line
  // Process (the backend's staged migration). PROCESS is a dropdown ONLY once that is confirmed; while
  // checking, when the column is absent, or when the check fails it is a plain read-only cell (no arrow,
  // no options) and — for the last two — a visible note above the grid says why. Never selectable values
  // that could not be saved.
  const [processCards, setProcessCards] = useState<ProcessCardOption[]>([]);
  const [processState, setProcessState] = useState<"loading" | "ready" | "error">("loading");
  const [lineProcessStatus, setLineProcessStatus] = useState<"checking" | "available" | "unavailable" | "unknown">("checking");
  const lineProcessAvailable = lineProcessStatus === "available";
  const processDisabledReason =
    lineProcessStatus === "unavailable"
      ? `Process selection is disabled: this database can't save a process on template lines yet. The staged database migration ${LINE_PROCESS_MIGRATION} must be approved and applied first.`
      : lineProcessStatus === "unknown"
        ? "Process selection is disabled: couldn't confirm that this database can save a process on template lines."
        : lineProcessStatus === "checking" ? "Checking whether a process can be saved on template lines…" : "";
  const loadProcesses = async () => {
    setProcessState("loading");
    try {
      const r: any = await plmApi.processCards.list();
      setProcessCards(Array.isArray(r) ? r : r?.data || []);
      setProcessState("ready");
    } catch (e: any) {
      setProcessCards([]);
      setProcessState("error");
      toast.error(e?.message || "Failed to load processes");
    }
  };
  useEffect(() => {
    void loadProcesses();
    plmApi.templates.lineProcessStatus()
      .then((s) => setLineProcessStatus(s?.available === true ? "available" : "unavailable"))
      .catch(() => setLineProcessStatus("unknown"));
  }, []);
  const processOpts = useMemo(() => processOptions(processCards, lines.map((l) => l.processId)), [processCards, lines]);
  const processById = useMemo(() => new Map(processCards.map((p) => [p.id, p])), [processCards]);

  const sampleTypeById = useMemo(() => new Map(sampleTypes.map((s) => [s.id, s])), [sampleTypes]);
  const activityTypeById = useMemo(() => new Map(activityTypes.map((a) => [a.id, a])), [activityTypes]);
  const employeeById = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);

  const hydrateFromRecord = (t: any) => {
    const nextHeader = {
      id: t.id, code: t.code || "", name: t.name || "", description: t.description || "", isActive: t.isActive ?? true,
      departmentId: t.departmentId || "", customerId: t.customerId || "", styleCardId: t.styleCardId || "",
      styleGroup: t.styleGroup || "", brand: t.brand || "", styleDepartmentId: t.styleDepartmentId || "", styleSpecialCode: t.styleSpecialCode || "",
    };
    setHeader(nextHeader);
    setCustomerLabel(t.customer?.name || "");
    setStyleLabel(t.styleCard ? `${t.styleCard.styleNumber} — ${t.styleCard.title}` : "");
    const ls = Array.isArray(t.lines) ? t.lines : [];
    const nextLines: LineRow[] = ls.length ? ls.map((l: any) => ({
      clientId: uid(), __rowId: l.id,
      previousOrderNo: l.previousOrderNo || "", sampleTypeId: l.sampleTypeId || "", processId: l.processId || "", activityTypeId: l.activityTypeId || "",
      mandatory: !!l.mandatory, selectSampleType: !!l.selectSampleType,
      duration: l.duration != null ? String(l.duration) : "", resourceEmployeeId: l.resourceEmployeeId || "",
      quantity: l.quantity != null ? String(l.quantity) : "", explanation: l.explanation || "", specialCode: l.specialCode || "", inUse: l.inUse ?? true,
    })) : [emptyLine()];
    setLines(nextLines);
    setBaseline(snapshotOf(nextHeader, nextLines));
  };

  /** Loads a saved template into this form. A failed load is shown on the form (with Retry), never a blank form. */
  const openTemplate = async (id: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const t = await plmApi.templates.get(id);
      hydrateFromRecord(t);
      return true;
    } catch (e: any) {
      setLoadError(e?.message || "Failed to load template");
      return false;
    } finally {
      setLoading(false);
    }
  };
  // Opened from the list (?id=…): load that template's saved header and Detail rows.
  useEffect(() => {
    if (initialId) void openTemplate(initialId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialId]);

  /** "New" — a clean template in its own tab (this tab keeps its own template and any unsaved edits). */
  const startNew = () => navigateOrOpenTab(router, templateEditorHref());
  /** Another saved template (the No lookup) opens in its own tab — never loaded over this form's values. */
  const openOther = (id: string) => {
    if (id === header.id) return;
    navigateOrOpenTab(router, templateEditorHref(id));
  };

  const set = (patch: any) => setHeader((h: any) => ({ ...h, ...patch }));

  const addRow = () => setLines((prev) => [...prev, emptyLine()]);
  const removeRow = (clientId: string) => setLines((prev) => prev.filter((r) => r.clientId !== clientId));
  // Copy Line: the line's values as a new line (fresh clientId, no saved row id); save() rewrites the list.
  const copyRow = (clientId: string) => setLines((prev) => { const i = prev.findIndex((r) => r.clientId === clientId); return i < 0 ? prev : insertCopyAfter(prev, i, { ...prev[i], clientId: uid(), __rowId: null }); });
  const updateRow = (clientId: string, patch: Partial<LineRow>) =>
    setLines((prev) => prev.map((r) => (r.clientId === clientId ? { ...r, ...patch } : r)));

  const isBlank = (r: LineRow) => !r.sampleTypeId && !r.processId && !r.activityTypeId && !r.previousOrderNo && !r.explanation;

  /** true once the template (header + Detail lines) is saved. A new template is created once: if the header
   *  was created but the lines failed, the form keeps the new id, so retrying updates it instead of creating another. */
  const save = async (): Promise<boolean> => {
    if (savingRef.current) return false;
    if (!header.code.trim()) { toast.error("No (Template Code) is required"); return false; }
    if (!header.name.trim()) { toast.error("Name required"); return false; }
    savingRef.current = true;
    setSaving(true);
    const savedSnapshot = snapshotOf(header, lines);
    try {
      const payload = {
        code: header.code.trim(),
        name: header.name.trim(),
        description: header.description || null,
        isActive: header.isActive,
        departmentId: header.departmentId || null,
        customerId: header.customerId || null,
        styleCardId: header.styleCardId || null,
        styleGroup: header.styleGroup || null,
        brand: header.brand || null,
        styleDepartmentId: header.styleDepartmentId || null,
        styleSpecialCode: header.styleSpecialCode || null,
        // Required-but-unused-by-this-screen legacy fields on the generic template registry —
        // defaulted rather than dropped, so the column's NOT NULL constraint stays satisfied.
        type: "style-card",
        structure: {},
        // The branch is the signed-in user's own, set by the server (never sent from here).
      };
      let id = header.id;
      if (id) {
        await plmApi.templates.update(id, payload);
      } else {
        const created: any = await plmApi.templates.create(payload);
        id = created.id;
        setHeader((h: any) => ({ ...h, id }));
      }
      const realLines = lines.filter((r) => !isBlank(r));
      const linesPayload = realLines.map((r, i) => ({
        sequence: i,
        previousOrderNo: r.previousOrderNo || null,
        sampleTypeId: r.sampleTypeId || null,
        processId: r.processId || null,
        activityTypeId: r.activityTypeId || null,
        mandatory: r.mandatory,
        selectSampleType: r.selectSampleType,
        duration: r.duration === "" ? null : Number(r.duration),
        resourceEmployeeId: r.resourceEmployeeId || null,
        quantity: r.quantity === "" ? null : Number(r.quantity),
        explanation: r.explanation || null,
        specialCode: r.specialCode || null,
        inUse: r.inUse,
      }));
      await plmApi.templates.upsertLines(id, linesPayload);
      setBaseline(savedSnapshot);
      toast.success("Saved");
      notifyTemplatesChanged();
      // Reload what the server kept (line ids, names); a failed reload leaves the saved values on the form.
      await openTemplate(id).then((ok) => { if (!ok) setLoadError(null); });
      return true;
    } catch (e: any) {
      toast.error(e.message || "Failed to save");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  // Closing the tab with unsaved changes offers Save & Close; a failed save keeps the tab open.
  useWorkspaceDirty(isDirty, async () => {
    if (!(await save())) throw new Error("The template was not saved");
  });

  /** The copy opens in its own tab (this one keeps showing the original). */
  const duplicate = async () => {
    if (!header.id) return;
    try {
      const copy: any = await plmApi.templates.duplicate(header.id);
      toast.success("Duplicated");
      notifyTemplatesChanged();
      navigateOrOpenTab(router, templateEditorHref(copy.id));
    } catch (e: any) {
      toast.error(e.message || "Failed to duplicate");
    }
  };

  /** After a confirmed delete: back to the list (refreshed) and this template's tab closes. */
  const remove = async () => {
    if (!header.id) return;
    try {
      await plmApi.templates.delete(header.id);
      toast.success("Deleted");
      setBaseline(snapshotOf(header, lines));
      notifyTemplatesChanged();
      const ownTab = tabCtx?.tabKey;
      openListTab(router, PLM_TEMPLATES_LIST_PATH);
      if (ownTab) closeTab(ownTab);
    } catch (e: any) {
      toast.error(e.message || "Failed to delete");
    }
  };

  // Visual grouping by Sample Type — consecutive rows sharing the same sampleTypeId only show
  // the Sample Type / Sample Type Explanation values on the group's first row, matching the
  // reference screenshot. Reuses the existing per-line sampleTypeId, no separate group entity.
  const groupStarts = useMemo(() => {
    const starts = new Set<string>();
    let lastType: string | null = null;
    for (const r of lines) {
      if (r.sampleTypeId && r.sampleTypeId !== lastType) { starts.add(r.clientId); lastType = r.sampleTypeId; }
      else if (!r.sampleTypeId) lastType = null;
    }
    return starts;
  }, [lines]);

  return (
    <div className="flex h-[calc(100vh-56px)] flex-col overflow-hidden bg-background text-sm">
      {/* No / top bar */}
      <div className="flex items-center gap-3 border-b bg-card px-3 py-2">
        <div className="w-72 space-y-0.5">
          <Label className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">No</Label>
          <InputGroup className="h-7 cursor-text">
            <InputGroupInput
              value={header.code}
              onChange={(e) => set({ code: e.target.value })}
              placeholder="e.g. TAO NEW Merchandising"
              className="text-[13px]"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-xs" aria-label="Find template" onClick={() => setNoLookupOpen(true)}>
                <Search className="h-3.5 w-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <LookupDialog
            open={noLookupOpen}
            onOpenChange={setNoLookupOpen}
            title="PLM Template"
            fetchOptions={(t) => plmApi.templates.list({}).then((r: any) => (Array.isArray(r) ? r : r?.data || []).filter((x: any) =>
              !t || x.code?.toLowerCase().includes(t.toLowerCase()) || x.name?.toLowerCase().includes(t.toLowerCase())))}
            getLabel={(o: any) => `${o.code || "(no code)"} — ${o.name}`}
            getValue={(o: any) => o.id}
            onSelect={(o: any) => openOther(o.id)}
          />
        </div>
        <div className="flex-1" />
        <ListButton href={PLM_TEMPLATES_LIST_PATH} />
        <Button variant="outline" size="sm" onClick={startNew}><FilePlus2 className="h-3.5 w-3.5 mr-1.5" />New</Button>
        <Button variant="outline" size="sm" onClick={duplicate} disabled={!header.id || loading}><Copy className="h-3.5 w-3.5 mr-1.5" />Duplicate</Button>
        <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirmDeleteTemplate(true)} disabled={!header.id || loading}><Trash2 className="h-3.5 w-3.5 mr-1.5" />Delete</Button>
        <Button size="sm" onClick={() => void save()} disabled={saving || loading || (!!loadError && !header.id)}><Save className="h-3.5 w-3.5 mr-1.5" />{saving ? "Saving..." : "Save"}</Button>
      </div>

      {loading && (
        <p className="border-b bg-muted/30 px-3 py-1 text-[11px] text-muted-foreground" data-editor-state="loading">Loading template…</p>
      )}
      {loadError && (
        <p role="alert" data-editor-state="error" className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/5 px-3 py-1.5 text-[12px] text-destructive">
          Couldn&apos;t load this template: {loadError}
          <Button variant="outline" size="sm" className="h-6 text-[11px]" onClick={() => void openTemplate(initialId || header.id)}>Retry</Button>
        </p>
      )}

      {/* General */}
      <div className="border-b bg-card px-3 py-2">
        <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">General</p>
        <div className="grid grid-cols-6 gap-x-3 gap-y-1.5">
          <HField label="Explanation" wide>
            <Input className={inCls} value={header.name} onChange={(e) => set({ name: e.target.value })} placeholder="Template name" />
          </HField>
          <HField label="Department">
            <Select value={header.departmentId || "none"} onValueChange={(v) => set({ departmentId: v === "none" ? "" : v })}>
              <SelectTrigger className={inCls}><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent><SelectItem value="none">—</SelectItem>{departments.map((d) => <SelectItem key={d.id} value={d.id}>{d.code} — {d.name}</SelectItem>)}</SelectContent>
            </Select>
          </HField>
          <HField label="Customer">
            <LookupField
              label="" displayValue={customerLabel}
              fetchOptions={(t) => customerApi.getCustomers({ search: t }).then((r: any) => (Array.isArray(r) ? r : r?.data || []))}
              getLabel={(o: any) => o.name} getValue={(o: any) => o.id}
              onSelect={(o: any) => { set({ customerId: String(o.id) }); setCustomerLabel(o.name); }}
            />
          </HField>
          <HField label="Style">
            <LookupField
              label="" displayValue={styleLabel}
              fetchOptions={(t) => plmApi.styleCards.list({ search: t }).then((r: any) => r?.data || [])}
              getLabel={(o: any) => `${o.styleNumber} — ${o.title}`} getValue={(o: any) => o.id}
              onSelect={(o: any) => { set({ styleCardId: String(o.id) }); setStyleLabel(`${o.styleNumber} — ${o.title}`); }}
            />
          </HField>
          <HField label="Style Group">
            <Input className={inCls} value={header.styleGroup} onChange={(e) => set({ styleGroup: e.target.value })} />
          </HField>
          <HField label="Brand">
            <Input className={inCls} value={header.brand} onChange={(e) => set({ brand: e.target.value })} />
          </HField>
          <HField label="Style Department">
            <Select value={header.styleDepartmentId || "none"} onValueChange={(v) => set({ styleDepartmentId: v === "none" ? "" : v })}>
              <SelectTrigger className={inCls}><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent><SelectItem value="none">—</SelectItem>{departments.map((d) => <SelectItem key={d.id} value={d.id}>{d.code} — {d.name}</SelectItem>)}</SelectContent>
            </Select>
          </HField>
          <HField label="Style Special Code">
            <Input className={inCls} value={header.styleSpecialCode} onChange={(e) => set({ styleSpecialCode: e.target.value })} />
          </HField>
          <div className="flex items-end gap-1.5 pb-0.5">
            <Switch checked={header.isActive} onCheckedChange={(v) => set({ isActive: v })} />
            <Label className="text-[11px]">In Use</Label>
          </div>
        </div>
      </div>

      {/* Detail */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Detail</span>
          <Button variant="outline" size="sm" className="h-6 text-[11px]" onClick={addRow}><Plus className="h-3 w-3 mr-1" />Add Row</Button>
        </div>
        {(lineProcessStatus === "unavailable" || lineProcessStatus === "unknown") && (
          <p role="note" data-testid="process-unavailable-note" className="border-b border-amber-300/60 bg-amber-50 px-3 py-1 text-[11px] text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200">
            {processDisabledReason}
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-max min-w-full border-collapse text-left">
            <thead>
              <tr>
                <th className={cn(HEAD, "w-14 text-right")}>Item</th>
                <th className={cn(HEAD, "w-24")}>Prev Order No</th>
                <th className={cn(HEAD, "w-16")}>Sample Type</th>
                <th className={cn(HEAD, "w-40")}>Sample Type Explanation</th>
                <th className={cn(HEAD, "w-28")}>Process</th>
                <th className={cn(HEAD, "w-56")}>Activity Explanation</th>
                <th className={cn(HEAD, "w-16 text-center")}>Mandatory</th>
                <th className={cn(HEAD, "w-16 text-center")}>Select Sample Type</th>
                <th className={cn(HEAD, "w-16 text-right")}>Duration</th>
                <th className={cn(HEAD, "w-20")}>Resource</th>
                <th className={cn(HEAD, "w-44")}>Resource Explanation</th>
                <th className={cn(HEAD, "w-20 text-right")}>Quantity</th>
                <th className={cn(HEAD, "w-32")}>Explanation</th>
                <th className={cn(HEAD, "w-24")}>Special Code</th>
                <th className={cn(HEAD, "w-14 text-center")}>In Use</th>
                <th className={cn(HEAD, "w-14")} />
              </tr>
            </thead>
            <tbody>
              {lines.map((r, idx) => {
                const showGroup = groupStarts.has(r.clientId);
                const sampleType = sampleTypeById.get(r.sampleTypeId);
                const activityType = activityTypeById.get(r.activityTypeId);
                const resourceEmp = employeeById.get(r.resourceEmployeeId);
                return (
                  <tr key={r.clientId} className={cn("group hover:bg-primary/5", showGroup && "bg-muted/20")}>
                    <td className={cn(CELL, "text-right tabular-nums text-muted-foreground")}>{idx + 1}</td>
                    <td className={CELL}>
                      <Input className={cn(inCls, "border-0 shadow-none px-1")} value={r.previousOrderNo} onChange={(e) => updateRow(r.clientId, { previousOrderNo: e.target.value })} />
                    </td>
                    <td className={CELL}>
                      <Select value={r.sampleTypeId || "none"} onValueChange={(v) => updateRow(r.clientId, { sampleTypeId: v === "none" ? "" : v })}>
                        <SelectTrigger className={cn(inCls, "border-0 shadow-none px-1", !showGroup && "text-transparent")}><SelectValue placeholder="—" /></SelectTrigger>
                        <SelectContent><SelectItem value="none">—</SelectItem>{sampleTypes.map((s) => <SelectItem key={s.id} value={s.id}>{s.code}</SelectItem>)}</SelectContent>
                      </Select>
                    </td>
                    <td className={cn(CELL, "truncate text-muted-foreground")}>{showGroup ? (sampleType?.name || sampleType?.description || "") : ""}</td>
                    <td className={CELL} data-testid="process-cell">
                      {/* The line's own Process (PLM process master). With none chosen, the Activity's
                          process still shows as the hint, as this column showed before. Not confirmed
                          savable (checking / column absent / check failed) → a plain read-only cell. */}
                      {!lineProcessAvailable ? (
                        <div
                          aria-label={`Process for line ${idx + 1}`}
                          aria-disabled="true"
                          data-disabled=""
                          title={processDisabledReason}
                          className={cn(inCls, "flex cursor-not-allowed select-none items-center truncate px-1 text-muted-foreground")}
                        >
                          {processLabel(activityType?.process) || "—"}
                        </div>
                      ) : (
                      <Select
                        value={r.processId || "none"}
                        onValueChange={(v) => updateRow(r.clientId, { processId: v === "none" ? "" : v })}
                      >
                        <SelectTrigger
                          aria-label={`Process for line ${idx + 1}`}
                          className={cn(inCls, "border-0 shadow-none px-1")}
                          title={r.processId ? processLabel(processById.get(r.processId)) : processLabel(activityType?.process)}
                        >
                          <SelectValue placeholder={activityType?.process ? processLabel(activityType.process) : "—"} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">—</SelectItem>
                          {r.processId && !processById.has(r.processId) && processState !== "ready" && (
                            <SelectItem value={r.processId} disabled>{r.processId}</SelectItem>
                          )}
                          {processState === "loading" ? (
                            <SelectItem value="__loading" disabled>Loading processes…</SelectItem>
                          ) : processState === "error" ? (
                            <SelectItem value="__error" disabled>Couldn&apos;t load processes</SelectItem>
                          ) : processOpts.length === 0 ? (
                            <SelectItem value="__empty" disabled>No processes in the Process master</SelectItem>
                          ) : processOpts.map((p) => (
                            <SelectItem key={p.id} value={p.id}>{p.label}{p.inactive ? " (inactive)" : ""}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      )}
                    </td>
                    <td className={CELL}>
                      <Select value={r.activityTypeId || "none"} onValueChange={(v) => {
                        const id = v === "none" ? "" : v;
                        const procId = activityTypeById.get(id)?.process?.id;
                        // A newly chosen Activity's process fills an EMPTY Process (never replaces a chosen one).
                        updateRow(r.clientId, { activityTypeId: id, ...(lineProcessAvailable && !r.processId && procId ? { processId: procId } : {}) });
                      }}>
                        <SelectTrigger className={cn(inCls, "border-0 shadow-none px-1")}><SelectValue placeholder="Select activity..." /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">—</SelectItem>
                          {activityTypes.map((a) => <SelectItem key={a.id} value={a.id}>{a.code}-{a.explanation || a.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className={cn(CELL, "text-center")}>
                      <Switch className="scale-75" checked={r.mandatory} onCheckedChange={(v) => updateRow(r.clientId, { mandatory: v })} />
                    </td>
                    <td className={cn(CELL, "text-center")}>
                      <Switch className="scale-75" checked={r.selectSampleType} onCheckedChange={(v) => updateRow(r.clientId, { selectSampleType: v })} />
                    </td>
                    <td className={CELL}>
                      <Input type="number" className={cn(inCls, "border-0 shadow-none px-1 text-right tabular-nums")} value={r.duration} onChange={(e) => updateRow(r.clientId, { duration: e.target.value })} />
                    </td>
                    <td className={CELL}>
                      <Select value={r.resourceEmployeeId || "none"} onValueChange={(v) => updateRow(r.clientId, { resourceEmployeeId: v === "none" ? "" : v })}>
                        <SelectTrigger className={cn(inCls, "border-0 shadow-none px-1")}><SelectValue placeholder="—" /></SelectTrigger>
                        <SelectContent><SelectItem value="none">—</SelectItem>{employees.map((e) => <SelectItem key={e.id} value={e.id}>{e.employeeNumber}</SelectItem>)}</SelectContent>
                      </Select>
                    </td>
                    <td className={cn(CELL, "truncate text-muted-foreground")}>{resourceEmp?.name || ""}</td>
                    <td className={CELL}>
                      <Input type="number" className={cn(inCls, "border-0 shadow-none px-1 text-right tabular-nums")} value={r.quantity} onChange={(e) => updateRow(r.clientId, { quantity: e.target.value })} />
                    </td>
                    <td className={CELL}>
                      <Input className={cn(inCls, "border-0 shadow-none px-1")} value={r.explanation} onChange={(e) => updateRow(r.clientId, { explanation: e.target.value })} />
                    </td>
                    <td className={CELL}>
                      <Input className={cn(inCls, "border-0 shadow-none px-1")} value={r.specialCode} onChange={(e) => updateRow(r.clientId, { specialCode: e.target.value })} />
                    </td>
                    <td className={cn(CELL, "text-center")}>
                      <Switch className="scale-75" checked={r.inUse} onCheckedChange={(v) => updateRow(r.clientId, { inUse: v })} />
                    </td>
                    <td className={cn(CELL, "px-0.5")}>
                      <div className="flex items-center">
                        <CopyLineButton className="h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" iconClassName="h-3 w-3" onCopy={() => copyRow(r.clientId)} />
                        <Button variant="ghost" size="icon" className="h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" title="Delete" aria-label="Delete line" onClick={() => setConfirmDeleteRow(r.clientId)}>
                          <Trash2 className="h-3 w-3 text-destructive" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <AlertDialog open={!!confirmDeleteRow} onOpenChange={(o) => !o && setConfirmDeleteRow(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete line</AlertDialogTitle>
            <AlertDialogDescription>Remove this detail row? This takes effect when you Save.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => { if (confirmDeleteRow) removeRow(confirmDeleteRow); setConfirmDeleteRow(null); }}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDeleteTemplate} onOpenChange={setConfirmDeleteTemplate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template</AlertDialogTitle>
            <AlertDialogDescription>Delete template {header.code || header.name} and its Detail rows?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={() => { setConfirmDeleteTemplate(false); void remove(); }}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
