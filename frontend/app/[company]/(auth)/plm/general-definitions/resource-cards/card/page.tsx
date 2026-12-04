"use client";

// Resource Card — one legacy resource (MA_Resource) in its own workspace tab: General (the reference screen's
// fields), Work Days (weekday set + shift times) and Attributes (MA_ResourceAttributeSet values). One Save
// writes what changed: the General fields (create / update), then — for a saved card — the Work Days and the
// Attributes, each through its own endpoint, so saving one never erases another. A failed save keeps every
// edit and the tab; closing with unsaved changes uses the workspace's Save & Close confirmation.
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { LookupDialog } from "@/components/legacy-erp/lookup-dialog";
import { ListButton } from "@/components/shared/list-button";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { navigateOrOpenTab, openListTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceRecordLabel } from "@/hooks/use-workspace-tab-title";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { Cpu, FilePlus2, Save, Search, Trash2, Lock, X } from "lucide-react";
import { RESOURCE_CARDS_LIST_PATH, RESOURCE_TYPES, WEEKDAYS, notifyResourceCardsChanged, resourceCardHref } from "../_lib/resource-card-events";

/** A linked record. Employee / Department are Employee / Department Cards (text ids); `legacy` marks an older
 *  link to the legacy HR_Employee / MD_Department tables (numeric ids), still shown and kept until replaced. */
type Ref = { id: number | string; code: string; name: string; legacy?: boolean } | null;
type PickerKind = "employee-card" | "department-card" | "workplace" | "address" | "vehicle" | "resource";
interface General {
  code: string; explanation: string; inUse: boolean; accessCode: string; specialCode: string; resourceType: string;
  employee: Ref; department: Ref; workplace: Ref; address: Ref; vehicle: Ref; parent: Ref;
  dailyWorkingTime: string; planningGroup: string; phone: string; capacity: string;
}
type Weekdays = Record<(typeof WEEKDAYS)[number]["key"], boolean>;
interface WorkDays { weekdays: Weekdays; shiftStart: string; shiftEnd: string }

const EMPTY_GENERAL: General = {
  code: "", explanation: "", inUse: true, accessCode: "", specialCode: "", resourceType: "1",
  employee: null, department: null, workplace: null, address: null, vehicle: null, parent: null,
  dailyWorkingTime: "", planningGroup: "", phone: "", capacity: "",
};
const NO_DAYS = Object.fromEntries(WEEKDAYS.map((d) => [d.key, false])) as Weekdays;
const EMPTY_WORK: WorkDays = { weekdays: NO_DAYS, shiftStart: "", shiftEnd: "" };
const ref = (id: any, code: any, name: any): Ref => (id ? { id: Number(id), code: code ?? "", name: name ?? "" } : null);
const s = (v: any) => (v == null ? "" : String(v));

function fromRecord(r: any): { general: General; work: WorkDays } {
  return {
    general: {
      code: s(r.code), explanation: s(r.explanation), inUse: !!r.inUse, accessCode: s(r.accessCode), specialCode: s(r.specialCode),
      resourceType: r.resourceType ? String(r.resourceType) : "",
      employee: r.employeeCardId ? { id: String(r.employeeCardId), code: s(r.employeeCardCode), name: s(r.employeeCardName) }
        : r.employeeId ? { ...ref(r.employeeId, r.employeeCode, r.employeeName)!, legacy: true } : null,
      department: r.departmentCardId ? { id: String(r.departmentCardId), code: s(r.departmentCardCode), name: s(r.departmentCardName) }
        : r.departmentId ? { ...ref(r.departmentId, r.departmentCode, r.departmentName)!, legacy: true } : null,
      workplace: ref(r.workplaceId, r.workplaceCode, r.workplaceName), address: ref(r.addressId, r.addressCode, r.addressName),
      vehicle: ref(r.vehicleId, r.vehicleCode, r.vehicleName), parent: ref(r.parentResourceId, r.parentResourceCode, r.parentResourceName),
      dailyWorkingTime: s(r.dailyWorkingTime), planningGroup: s(r.planningGroup), phone: s(r.phone), capacity: s(r.capacity),
    },
    work: { weekdays: { ...NO_DAYS, ...(r.weekdays || {}) }, shiftStart: s(r.shiftStart), shiftEnd: s(r.shiftEnd) },
  };
}

/** Label-left row, as on the reference screen. */
function Row({ label, children, hint, htmlFor }: { label: string; children: React.ReactNode; hint?: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[170px_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[170px_minmax(0,320px)_minmax(0,1fr)]">
      <Label htmlFor={htmlFor} className="justify-self-end text-right text-[13px] font-normal text-muted-foreground">{label}</Label>
      <div className="min-w-0">{children}</div>
      {hint ? <div className="col-start-2 text-xs text-muted-foreground sm:col-start-3">{hint}</div> : <div className="hidden sm:block" />}
    </div>
  );
}

export default function ResourceCardPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = Number(params.get("id")) || null;
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((st) => st.closeTab);

  const [id, setId] = useState<number | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [general, setGeneral] = useState<General>(EMPTY_GENERAL);
  const [work, setWork] = useState<WorkDays>(EMPTY_WORK);
  const [attrs, setAttrs] = useState<{ sets: any[]; values: Record<number, number | null> }>({ sets: [], values: {} });
  const [base, setBase] = useState({ general: JSON.stringify(EMPTY_GENERAL), work: JSON.stringify(EMPTY_WORK), attrs: "{}" });
  const [loading, setLoading] = useState(!!initialId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [tab, setTab] = useState("General");
  const [codeSearch, setCodeSearch] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const generalDirty = JSON.stringify(general) !== base.general;
  const workDirty = !!id && JSON.stringify(work) !== base.work;
  const attrsDirty = !!id && JSON.stringify(attrs.values) !== base.attrs;
  const isDirty = !loading && !loadError && !readOnly && (generalDirty || workDirty || attrsDirty);

  useWorkspaceRecordId(id);
  useWorkspaceRecordLabel(id ? [general.code, general.explanation].filter(Boolean).join(" — ") || undefined : undefined);

  const loadAttributes = async (rid: number) => {
    const a: any = await legacyErpApi.resourceCards.attributes(rid);
    const values: Record<number, number | null> = Object.fromEntries((a.sets || []).map((st: any) => [st.id, null]));
    for (const v of a.values || []) values[v.attributeSetId] = v.attributeSetItemId;
    setAttrs({ sets: a.sets || [], values });
    return values;
  };
  const show = async (r: any) => {
    const f = fromRecord(r);
    setId(r.id);
    setReadOnly(!!r.readOnly);
    setGeneral(f.general);
    setWork(f.work);
    const values = await loadAttributes(r.id).catch((e: any) => { toast.error(e?.message || "Couldn't load attributes"); return {}; });
    setBase({ general: JSON.stringify(f.general), work: JSON.stringify(f.work), attrs: JSON.stringify(values) });
  };
  const load = async (rid: number) => {
    setLoading(true);
    setLoadError(null);
    try { await show(await legacyErpApi.resourceCards.get(rid)); return true; }
    catch (e: any) { setLoadError(e?.message || "Couldn't load the resource card"); return false; }
    finally { setLoading(false); }
  };
  useEffect(() => { if (initialId) void load(initialId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [initialId]);

  const set = (patch: Partial<General>) => setGeneral((g) => ({ ...g, ...patch }));
  const type = Number(general.resourceType);

  const generalDto = () => ({
    code: general.code.trim(), explanation: general.explanation.trim(), inUse: general.inUse,
    accessCode: general.accessCode, specialCode: general.specialCode, resourceType: type || null,
    // An Employee / Department Card goes to its own column; an older legacy link is kept only while it is shown.
    employeeCardId: general.employee && !general.employee.legacy ? general.employee.id : null,
    employeeId: general.employee?.legacy ? general.employee.id : null,
    departmentCardId: general.department && !general.department.legacy ? general.department.id : null,
    departmentId: general.department?.legacy ? general.department.id : null,
    workplaceId: general.workplace?.id ?? null,
    addressId: general.address?.id ?? null, vehicleId: general.vehicle?.id ?? null, parentResourceId: general.parent?.id ?? null,
    dailyWorkingTime: general.dailyWorkingTime === "" ? null : Number(general.dailyWorkingTime),
    planningGroup: general.planningGroup, phone: general.phone, capacity: general.capacity === "" ? null : Number(general.capacity),
  });

  /** true once everything that changed is saved. A new card is created once (the id is kept on a later failure). */
  const save = async (): Promise<boolean> => {
    if (savingRef.current || readOnly) return false;
    if (!general.code.trim()) { toast.error("Code is required"); return false; }
    if (!general.explanation.trim()) { toast.error("Resource Explanation is required"); return false; }
    if (!type) { toast.error("Resource Type is required"); return false; }
    if (type === 1 && !general.employee) { toast.error("An Employee resource needs its Employee"); return false; }
    if (type === 2 && !general.vehicle) { toast.error("A Vehicle resource needs its Vehicle"); return false; }
    savingRef.current = true;
    setSaving(true);
    try {
      let rid = id;
      let saved: any = null;
      if (!rid) {
        saved = await legacyErpApi.resourceCards.create(generalDto());
        rid = saved.id as number;
        setId(rid);
        setBase((b) => ({ ...b, general: JSON.stringify(fromRecord(saved).general) }));
      } else if (generalDirty) {
        saved = await legacyErpApi.resourceCards.update(rid, generalDto());
        setBase((b) => ({ ...b, general: JSON.stringify(fromRecord(saved).general) }));
      }
      if (rid && workDirty) {
        saved = await legacyErpApi.resourceCards.updateWorkDays(rid, { weekdays: work.weekdays, shiftStart: work.shiftStart, shiftEnd: work.shiftEnd });
        setBase((b) => ({ ...b, work: JSON.stringify(fromRecord(saved).work) }));
      }
      if (rid && attrsDirty) {
        await legacyErpApi.resourceCards.updateAttributes(rid, Object.entries(attrs.values).map(([k, v]) => ({ attributeSetId: Number(k), attributeSetItemId: v })));
      }
      toast.success("Saved");
      notifyResourceCardsChanged();
      await load(rid!);
      return true;
    } catch (e: any) {
      toast.error(e?.message || "Failed to save");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  useWorkspaceDirty(isDirty, async () => { if (!(await save())) throw new Error("The resource card was not saved"); });

  const findByCode = async () => {
    const code = codeSearch.trim();
    if (!code) return;
    try {
      const r: any = await legacyErpApi.resourceCards.getByCode(code);
      if (r.id !== id) navigateOrOpenTab(router, resourceCardHref(r.id));
    } catch { toast.error(`No resource card with code ${code}`); }
  };

  const remove = async () => {
    if (!id) return;
    try {
      await legacyErpApi.resourceCards.delete(id);
      toast.success("Resource card deleted");
      setBase({ general: JSON.stringify(general), work: JSON.stringify(work), attrs: JSON.stringify(attrs.values) });
      notifyResourceCardsChanged();
      const own = tabCtx?.tabKey;
      openListTab(router, RESOURCE_CARDS_LIST_PATH);
      if (own) closeTab(own);
    } catch (e: any) {
      toast.error(e?.message || "Failed to delete");
    }
  };

  const [pickerOpen, setPickerOpen] = useState<string | null>(null);
  /** A linked record: shows "code — name"; the search button lists the company's records; × clears it. */
  /** Why a picker has nothing to offer — never an empty, silent list. */
  const emptyText = (kind: PickerKind, search: string) => {
    const match = search.trim() ? ` matching "${search.trim()}"` : "";
    if (kind === "employee-card") return `No active Employee Card${match} in your company. Employees are added on PLM → General Definitions → Employee Cards.`;
    if (kind === "department-card") return `No active Department Card${match} in your company. Departments are added on PLM → General Definitions → Department Cards.`;
    return `No ${kind === "workplace" ? "factory" : kind === "resource" ? "other resource" : kind}${match} in your company.`;
  };
  const picker = (kind: PickerKind, label: string, value: Ref, onChange: (r: Ref, option?: any) => void) => (
    <div data-picker={kind}>
      <InputGroup className="h-8">
        <InputGroupInput readOnly aria-label={label} value={value ? `${value.code}${value.name ? ` — ${value.name}` : ""}${value.legacy ? " (legacy)" : ""}` : ""} placeholder="—"
          onKeyDown={(e) => { if (e.key === "F2" || e.key === "Enter") { e.preventDefault(); setPickerOpen(kind); } }} className="text-sm" />
        <InputGroupAddon align="inline-end">
          {value && !readOnly && (
            <InputGroupButton size="icon-xs" aria-label={`Clear ${label}`} onClick={() => onChange(null)}><X className="h-3.5 w-3.5" /></InputGroupButton>
          )}
          <InputGroupButton size="icon-xs" aria-label={`Find ${label}`} disabled={readOnly} onClick={() => setPickerOpen(kind)}><Search className="h-3.5 w-3.5" /></InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <LookupDialog
        open={pickerOpen === kind}
        onOpenChange={(o) => setPickerOpen(o ? kind : null)}
        title={label}
        fetchOptions={(t) => legacyErpApi.resourceCards.refs(kind, t).then((rows: any) => (Array.isArray(rows) ? rows : []).filter((o: any) => !(kind === "resource" && o.id === id)))}
        getLabel={(o: any) => `${o.code ?? ""} — ${o.name ?? ""}${o.department ? ` · ${o.department.code}` : ""}`}
        getValue={(o: any) => o.id}
        emptyMessage={(t) => emptyText(kind, t)}
        onSelect={(o: any) => onChange({ id: kind.endsWith("-card") ? String(o.id) : Number(o.id), code: String(o.code ?? ""), name: String(o.name ?? "") }, o)}
      />
    </div>
  );

  const typeLabel = RESOURCE_TYPES.find((t) => t.value === type)?.label;
  const workSummary = useMemo(() => WEEKDAYS.filter((d) => work.weekdays[d.key]).map((d) => d.label.slice(0, 3)).join(", ") || "No work days", [work]);

  if (loadError && !id) {
    return (
      <div className="mx-auto max-w-[1600px] space-y-4 p-6 lg:p-8">
        <p role="alert" data-card-state="error" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          Couldn&apos;t load this resource card: {loadError}
        </p>
        <Button variant="outline" size="sm" onClick={() => initialId && void load(initialId)}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-5 p-6 lg:p-8" data-resource-card data-card-state={loading ? "loading" : "ready"}>
      <div className="flex flex-col gap-4 border-b pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <Cpu className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold leading-tight tracking-tight">{id ? `${general.code} ${general.explanation}` : "New Resource Card"}</h1>
            <div className="mt-1 flex items-center gap-2">
              <p className="text-xs text-muted-foreground">Resource Card{typeLabel ? ` · ${typeLabel}` : ""}</p>
              {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Shared legacy record — read only</Badge>}
              {isDirty && <Badge variant="outline" className="h-5 text-[11px] font-normal" data-unsaved>Unsaved changes</Badge>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-56 shrink-0">
            <InputGroupInput placeholder="Find by code..." aria-label="Find resource by code" value={codeSearch} onChange={(e) => setCodeSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void findByCode()} className="text-sm" />
            <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="Find" onClick={() => void findByCode()}><Search className="h-3.5 w-3.5" /></InputGroupButton></InputGroupAddon>
          </InputGroup>
          <ListButton href={RESOURCE_CARDS_LIST_PATH} />
          <Button variant="outline" size="sm" onClick={() => navigateOrOpenTab(router, resourceCardHref())}><FilePlus2 className="h-3.5 w-3.5 mr-2" />New</Button>
          {!readOnly && <Button size="sm" onClick={() => void save()} disabled={saving || loading}><Save className="h-3.5 w-3.5 mr-2" />{saving ? "Saving..." : "Save"}</Button>}
          {!readOnly && id && <Button variant="outline" size="sm" className="text-destructive" onClick={() => setConfirmDelete(true)}><Trash2 className="h-3.5 w-3.5 mr-2" />Delete</Button>}
        </div>
      </div>

      {loadError && <p role="alert" className="text-sm text-destructive">Couldn&apos;t reload: {loadError}</p>}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="General">General</TabsTrigger>
          <TabsTrigger value="Work Days">Work Days{workDirty ? " •" : ""}</TabsTrigger>
          <TabsTrigger value="Attributes">Attributes{attrsDirty ? " •" : ""}</TabsTrigger>
        </TabsList>

        <TabsContent value="General" className="pt-4">
          <fieldset disabled={readOnly || loading} className="max-w-4xl space-y-2.5" data-tab="general">
            <Row label="Code" htmlFor="rc-code"><Input id="rc-code" className="h-8 font-mono" value={general.code} onChange={(e) => set({ code: e.target.value })} maxLength={25} /></Row>
            <Row label="Resource Explanation" htmlFor="rc-expl"
              hint={<label className="flex items-center gap-2 text-[13px] text-foreground"><Switch checked={general.inUse} onCheckedChange={(v) => set({ inUse: v })} aria-label="In Use" />In Use</label>}>
              <Input id="rc-expl" className="h-8" value={general.explanation} onChange={(e) => set({ explanation: e.target.value })} maxLength={100} />
            </Row>
            <Row label="Access Code" htmlFor="rc-access"><Input id="rc-access" className="h-8" value={general.accessCode} onChange={(e) => set({ accessCode: e.target.value })} maxLength={15} /></Row>
            <Row label="Special Code" htmlFor="rc-special"><Input id="rc-special" className="h-8" value={general.specialCode} onChange={(e) => set({ specialCode: e.target.value })} maxLength={15} /></Row>
            <Row label="Employee" hint={type === 1 ? "Required for an Employee resource." : undefined}>{picker("employee-card", "Employee", general.employee, (r, o) => set({
              employee: r,
              // The employee's own Department Card fills an EMPTY Department (never replaces a chosen one).
              ...(r && o?.department && !general.department ? { department: { id: String(o.department.id), code: o.department.code, name: o.department.name } } : {}),
            }))}</Row>
            <Row label="Department">{picker("department-card", "Department", general.department, (r) => set({ department: r }))}</Row>
            <Row label="Factory">{picker("workplace", "Factory", general.workplace, (r) => set({ workplace: r }))}</Row>
            <Row label="Address">{picker("address", "Address", general.address, (r) => set({ address: r }))}</Row>
            <Row label="Daily Working Period" htmlFor="rc-dwp" hint="Minutes per day.">
              <Input id="rc-dwp" type="number" min={0} max={1440} className="h-8 w-32" value={general.dailyWorkingTime} onChange={(e) => set({ dailyWorkingTime: e.target.value })} />
            </Row>
            <Row label="Planning Group" htmlFor="rc-pg" hint="Separate groups by commas.">
              <Input id="rc-pg" className="h-8" value={general.planningGroup} onChange={(e) => set({ planningGroup: e.target.value })} maxLength={100} />
            </Row>
            <Row label="Main Resource">{picker("resource", "Main Resource", general.parent, (r) => set({ parent: r }))}</Row>
            <Row label="Phone" htmlFor="rc-phone"><Input id="rc-phone" className="h-8" value={general.phone} onChange={(e) => set({ phone: e.target.value })} maxLength={100} /></Row>
            <Row label="Resource Type" htmlFor="rc-type">
              <select id="rc-type" aria-label="Resource Type" value={general.resourceType} onChange={(e) => set({ resourceType: e.target.value })}
                className="h-8 w-48 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                <option value="">—</option>
                {RESOURCE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </Row>
            {/* Type-specific fields: shown for their type — and whenever a value is saved, so nothing is hidden. */}
            {(type === 2 || general.vehicle) && (
              <Row label="Vehicle" hint={type === 2 ? "Required for a Vehicle resource." : undefined}>{picker("vehicle", "Vehicle", general.vehicle, (r) => set({ vehicle: r }))}</Row>
            )}
            {(type === 3 || general.capacity !== "") && (
              <Row label="Capacity" htmlFor="rc-cap"><Input id="rc-cap" type="number" min={0} step="any" className="h-8 w-32" value={general.capacity} onChange={(e) => set({ capacity: e.target.value })} /></Row>
            )}
          </fieldset>
        </TabsContent>

        <TabsContent value="Work Days" className="pt-4">
          {!id ? (
            <p className="text-sm text-muted-foreground" data-tab="work-days">Save the resource card first to set its work days.</p>
          ) : (
            <fieldset disabled={readOnly || loading} className="max-w-xl space-y-4" data-tab="work-days">
              <div className="rounded-lg border p-4">
                <p className="mb-3 text-sm font-medium">Working days</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {WEEKDAYS.map((d) => (
                    <label key={d.key} className="flex items-center gap-2 text-sm">
                      <Checkbox aria-label={d.label} checked={work.weekdays[d.key]} onCheckedChange={(v) => setWork((w) => ({ ...w, weekdays: { ...w.weekdays, [d.key]: !!v } }))} />
                      {d.label}
                    </label>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted-foreground" data-work-summary>{workSummary}</p>
              </div>
              <div className="grid grid-cols-2 gap-4 rounded-lg border p-4">
                <div className="space-y-1"><Label htmlFor="rc-ss">Shift Start</Label><Input id="rc-ss" type="time" className="h-8" value={work.shiftStart} onChange={(e) => setWork((w) => ({ ...w, shiftStart: e.target.value }))} /></div>
                <div className="space-y-1"><Label htmlFor="rc-se">Shift End</Label><Input id="rc-se" type="time" className="h-8" value={work.shiftEnd} onChange={(e) => setWork((w) => ({ ...w, shiftEnd: e.target.value }))} /></div>
              </div>
            </fieldset>
          )}
        </TabsContent>

        <TabsContent value="Attributes" className="pt-4">
          {!id ? (
            <p className="text-sm text-muted-foreground" data-tab="attributes">Save the resource card first to set its attributes.</p>
          ) : !attrs.sets.length ? (
            <p className="text-sm text-muted-foreground" data-tab="attributes" data-attributes-empty>
              No resource attributes are defined{typeLabel ? ` for ${typeLabel} resources` : ""} (Resource Attribute Sets).
            </p>
          ) : (
            <fieldset disabled={readOnly || loading} className="max-w-2xl overflow-hidden rounded-lg border" data-tab="attributes">
              <table className="w-full text-sm">
                <thead className="bg-muted/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr><th className="px-3 py-2">Attribute</th><th className="px-3 py-2">Value</th></tr>
                </thead>
                <tbody>
                  {attrs.sets.map((st: any) => (
                    <tr key={st.id} className="border-t" data-attribute-set={st.id}>
                      <td className="px-3 py-1.5">{st.code} — {st.name}</td>
                      <td className="px-3 py-1.5">
                        <select aria-label={`Value of ${st.name}`} value={attrs.values[st.id] ?? ""}
                          onChange={(e) => setAttrs((a) => ({ ...a, values: { ...a.values, [st.id]: e.target.value ? Number(e.target.value) : null } }))}
                          className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm">
                          <option value="">—</option>
                          {st.items.map((i: any) => <option key={i.id} value={i.id}>{i.code} — {i.name}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </fieldset>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Resource Card</AlertDialogTitle>
            <AlertDialogDescription>Delete resource {general.code} — {general.explanation}? A resource still used elsewhere can&apos;t be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className={cn("bg-destructive hover:bg-destructive/90")} onClick={() => { setConfirmDelete(false); void remove(); }}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
