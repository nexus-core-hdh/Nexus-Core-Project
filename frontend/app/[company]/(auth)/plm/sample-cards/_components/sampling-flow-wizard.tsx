"use client";

// Sample Card → Start Sampling Flow: Confirm transaction → Colorway (with Colorway flows: one of the card's saved
// Colorways that has no active flow yet — each Colorway gets its own independent flow) → PLM Templates (the Sample Card's saved Department)
// → Sample Types → Request Tasks → OK (saves) / Cancel Sampling Flow (discards). Revise opens straight on the
// Request Tasks of the active flow and saves a new version. The template is never changed, and nothing is
// written before OK. Dates are recalculated live with lib/plm/sample-flow-schedule.ts — the same rules the
// server applies again on save (it recomputes from the saved template; this grid only sends the user's choices).
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { LookupDialog } from "@/components/legacy-erp/lookup-dialog";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { plmApi, legacyErpApi } from "@/lib/nexuscore-api";
import { computeSchedule, earliestStartAfter, shiftPastRemoved } from "@/lib/plm/sample-flow-schedule";
import { describeWorkingDays, workingDaysOrDefault } from "@/lib/plm/working-days";
import { isSessionExpiredError } from "@/lib/session-expiry";
import { cn } from "@/lib/utils";
import { Search, AlertTriangle, Loader2 } from "lucide-react";

type Step = "confirm" | "colorway" | "template" | "types" | "tasks";
export interface WizardColorway { id: string; name: string; pantoneCode: string | null; flowId: string | null }
/** A task's resource: a Resource Card (MA_Resource RecId) or — on templates saved before Resource Cards — an
 *  Employee Card. The two ids are never mixed. */
type Resource =
  | { kind: "resource"; id: number; code: string; name: string; resourceType?: number | null }
  | { kind: "employee"; id: string; code: string; name: string }
  | null;
const RESOURCE_TYPE_LABEL: Record<number, string> = { 1: "Employee", 2: "Vehicle", 3: "Machine" };
interface Line {
  key: string; itemNo: number; previousOrderNo: string | null; sampleTypeId: string | null;
  sampleType: { id: string; code: string; name: string } | null;
  process: { id: string; code: string; name: string } | null;
  explanation: string | null; mandatory: boolean; duration: number | null; resource: Resource;
  /** Sample Production (once its staged tables exist): the line's Unit, QC flag and Qty. */
  unitId?: number | null; unitCode?: string | null; inspectionRequired?: boolean; quantity?: number | null;
}
interface TemplateDetail {
  template: { id: string; code: string | null; name: string; department: { code: string; name: string } | null };
  sampleTypes: { id: string; code: string; name: string; tasks: number }[];
  lines: Line[];
  /** The company's Working Days (0 = Sunday … 6 = Saturday) — the server schedules Confirm with the same ones. */
  workingDays?: number[];
  /** Sample Production columns exist: each task gets a Unit, Planned Qty and QC flag. */
  production?: boolean;
}
/** `prev` = this flow's Previous Order No (starts as the template line's; editable here, the template is never changed). */
interface Row {
  line: Line; prev: string; start: string; duration: string; resource: Resource; deleted: boolean;
  /** Sample Production: this flow's Unit / Planned Qty ("" = the default) / QC flag for the process. */
  unitId?: number | null; unitCode?: string; plannedQty?: string; inspection?: boolean;
}
/** A PCS-like unit: its Planned Qty defaults to the Sample Quantity (the server's isPieceUnit). */
const isPieceUnit = (code: string | null | undefined) => /^(pcs?|pieces?|nos?|pc\.?)$/i.test(String(code ?? "").trim());
const planOfLine = (l: Line) => ({ unitId: l.unitId ?? null, unitCode: l.unitCode ?? "", plannedQty: "", inspection: !!l.inspectionRequired });

/** Today in the user's own calendar (never shifted by UTC). */
export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** "2026-12-01" → "01.12.2026". */
export const shortDate = (iso: string | null | undefined) => (iso ? iso.split("-").reverse().join(".") : "");
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const listOf = (r: any) => (Array.isArray(r) ? r : r?.data || []);

const HEAD = "sticky top-0 z-10 whitespace-nowrap border-b border-r bg-muted px-2 py-1 text-left text-[10px] font-semibold uppercase tracking-wide text-muted-foreground";
const CELL = "whitespace-nowrap border-b border-r px-2 py-0.5 text-[12px]";

export interface SamplingFlowWizardProps {
  open: boolean;
  sampleCardId: string;
  /** Revise: the active flow (opens on its Request Tasks; OK saves the next version — of the same Colorway). */
  revise?: any | null;
  /** The database has Colorway flows: a new flow starts by choosing one of the card's saved Colorways. */
  colorwayFlows?: boolean;
  /** The card's saved Colorways, each with its active flow's id (null = none yet). */
  colorways?: WizardColorway[];
  /** Preselects this Colorway (started from its row in the schedule panel). */
  initialColorwayId?: string | null;
  onClose: () => void;
  onSaved: (flow: any) => void;
}

export function SamplingFlowWizard({ open, sampleCardId, revise, colorwayFlows = false, colorways = [], initialColorwayId = null, onClose, onSaved }: SamplingFlowWizardProps) {
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Colorway: chosen first (a new flow); a revision keeps its flow's Colorway and never sends another.
  const [colorwayId, setColorwayId] = useState<string | null>(null);
  const colorway = colorways.find((c) => c.id === colorwayId) ?? null;
  const flowColorwayName = revise ? revise.colorway?.name ?? null : colorway?.name ?? null;
  const colorwayPrefix = colorwayFlows && flowColorwayName ? `Colorway ${flowColorwayName} — ` : "";

  // Template picker
  const [search, setSearch] = useState("");
  const [picker, setPicker] = useState<{ status: "loading" | "ready" | "error"; templates: any[]; message: string | null; department: any; error?: string; sessionExpired?: boolean }>({ status: "loading", templates: [], message: null, department: null });
  const [loadingTemplate, setLoadingTemplate] = useState(false);
  const [detail, setDetail] = useState<TemplateDetail | null>(null);

  // Sample Types
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [typesError, setTypesError] = useState<string | null>(null);

  // Request Tasks
  const [startDate, setStartDate] = useState(localToday());
  const [rows, setRows] = useState<Row[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [resourceOpen, setResourceOpen] = useState(false);
  // Whether flow tasks can keep a Resource Card on this database (else Assign Resource lists Employee Cards).
  const [resourceCards, setResourceCards] = useState(false);
  useEffect(() => {
    if (!open) return;
    plmApi.templates.resourceLinkStatus().then((s) => setResourceCards(s?.available === true)).catch(() => setResourceCards(false));
  }, [open]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const requestKey = useRef(newKey());

  const reset = () => {
    setError(null); setSearch(""); setDetail(null); setSelectedTypes([]); setTypesError(null);
    setStartDate(localToday()); setRows([]); setSelectedKey(null); setQuantity("1"); setSaving(false);
    savingRef.current = false; requestKey.current = newKey();
    const pre = colorways.find((c) => c.id === initialColorwayId && !c.flowId) ?? (colorways.filter((c) => !c.flowId).length === 1 ? colorways.find((c) => !c.flowId) : null);
    setColorwayId(pre?.id ?? null);
  };
  // After "Yes": the Colorway step (Colorway flows), else straight to the templates.
  const afterConfirm = () => setStep(colorwayFlows ? "colorway" : "template");
  const chooseColorway = () => {
    if (!colorway || colorway.flowId) { setError("Select a Colorway without an active sampling flow."); return; }
    setError(null);
    setStep("template");
  };

  // Opening: a new flow starts with "Would you like to confirm transaction?"; Revise loads the active flow.
  useEffect(() => {
    if (!open) { setStep(null); return; }
    reset();
    if (!revise) { setStep("confirm"); return; }
    void (async () => {
      setStep("tasks");
      if (!revise.template?.id) { setError("This flow's PLM Template no longer exists, so the flow can't be revised."); return; }
      setLoadingTemplate(true);
      try {
        const d: TemplateDetail = await plmApi.sampleFlows.template(sampleCardId, revise.template.id) as any;
        const types = (revise.sampleTypes || []).map((t: any) => t.id);
        const inFlow = new Map<string, any>((revise.tasks || []).map((t: any) => [t.templateLineId, t]));
        // A saved dependent task whose start is later than its predecessor allowed was given a manual start: keep it.
        const savedByItem = new Map<number, any>((revise.tasks || []).map((t: any) => [t.itemNo, t]));
        const wd = workingDaysOrDefault(d.workingDays);
        const manualStartOf = (t: any): string => {
          const p = t.previousItemNo != null ? savedByItem.get(t.previousItemNo) : null;
          const earliest = p?.plannedEnd ? earliestStartAfter(p.plannedEnd, wd) : null;
          return earliest && t.plannedStart && t.plannedStart > earliest ? t.plannedStart : "";
        };
        setDetail(d);
        setSelectedTypes(types);
        setStartDate(revise.startDate || localToday());
        setQuantity(String(revise.sampleQuantity ?? 1));
        setRows(d.lines.filter((l) => l.sampleTypeId == null || types.includes(l.sampleTypeId)).map((l) => {
          const t = inFlow.get(l.key);
          const prev = String((t ? t.previousOrderNo : l.previousOrderNo) ?? "");
          return {
            line: l, prev, start: !t ? "" : !prev.trim() ? t.plannedStart : manualStartOf(t), duration: String(t ? t.duration : l.duration ?? ""), resource: t ? t.resource : l.resource, deleted: !t,
            // A revision keeps the version's own Unit / Planned Qty / QC flag.
            ...(t ? { unitId: t.unitId ?? null, unitCode: t.unitCode ?? "", plannedQty: t.plannedQty == null ? "" : String(t.plannedQty), inspection: !!t.inspectionRequired } : planOfLine(l)),
          };
        }));
      } catch (e: any) {
        setError(e?.message || "Couldn't load the flow's template");
      } finally {
        setLoadingTemplate(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const loadTemplates = async (term = search) => {
    setPicker((p) => ({ ...p, status: "loading", error: undefined }));
    try {
      const r: any = await plmApi.sampleFlows.templates(sampleCardId, term.trim() || undefined);
      setPicker({ status: "ready", templates: r?.templates || [], message: r?.message || null, department: r?.department || null });
    } catch (e: any) {
      setPicker({ status: "error", templates: [], message: null, department: null, error: e?.message || "Request failed", sessionExpired: isSessionExpiredError(e) });
    }
  };
  useEffect(() => { if (step === "template") void loadTemplates(""); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [step]);
  // Search as you type (debounced).
  useEffect(() => {
    if (step !== "template") return;
    const h = setTimeout(() => void loadTemplates(search), 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const chooseTemplate = async (t: any) => {
    if (loadingTemplate) return;
    setLoadingTemplate(true);
    setError(null);
    try {
      const d: TemplateDetail = await plmApi.sampleFlows.template(sampleCardId, t.id) as any;
      setDetail(d);
      setSelectedTypes([]);
      setTypesError(null);
      setStep("types");
    } catch (e: any) {
      setError(e?.message || "Couldn't load the template");
    } finally {
      setLoadingTemplate(false);
    }
  };

  const confirmTypes = () => {
    if (!detail) return;
    if (!selectedTypes.length) { setTypesError("Select at least one Sample Type."); return; }
    setRows(detail.lines.filter((l) => l.sampleTypeId == null || selectedTypes.includes(l.sampleTypeId)).map((l) => ({
      line: l, prev: String(l.previousOrderNo ?? ""), start: "", duration: l.duration == null ? "" : String(l.duration), resource: l.resource, deleted: false,
      ...planOfLine(l),
    })));
    setSelectedKey(null);
    setStep("tasks");
  };

  // Auto-shift past removed rows (the same shiftPastRemoved the server applies on OK): a kept row whose P names a
  // removed row follows the nearest earlier kept row (by O) instead. Rows keep their own P (un-ticking Delete restores it); the
  // shifted value is what is shown, scheduled and sent.
  const shift = useMemo(() => shiftPastRemoved(rows.map((r) => ({ key: r.line.key, itemNo: r.line.itemNo, previousOrderNo: r.prev, removed: r.deleted }))), [rows]);
  const shiftOf = useMemo(() => new Map(shift.shifts.map((x) => [x.key, x])), [shift]);
  const prevOf = (r: Row) => (r.deleted ? r.prev : shift.previousOrderNo.get(r.line.key) ?? "");
  const isRoot = (r: Row) => !prevOf(r).trim();
  // The first root task (lowest Item No without a Previous Order No) carries the flow's Start Date; other
  // root tasks start on it too unless given their own start.
  const firstRootKey = useMemo(() => rows.filter((r) => !r.deleted && isRoot(r))
    .sort((a, b) => a.line.itemNo - b.line.itemNo)[0]?.line.key ?? null, [rows, shift]); // eslint-disable-line react-hooks/exhaustive-deps
  // The company's working-day calendar, as the server sent it (the default when an older server sends none).
  const workingDays = useMemo(() => workingDaysOrDefault(detail?.workingDays), [detail]);
  // Live schedule of the rows kept (removed rows take no part), on the company's working days.
  const schedule = useMemo(() => computeSchedule(
    rows.filter((r) => !r.deleted).map((r) => ({
      key: r.line.key, itemNo: r.line.itemNo, previousOrderNo: prevOf(r),
      duration: r.duration.trim() === "" ? null : Number(r.duration), start: r.line.key === firstRootKey ? null : r.start || null,
    })),
    startDate,
    workingDays,
  ), [rows, shift, startDate, firstRootKey, workingDays]); // eslint-disable-line react-hooks/exhaustive-deps
  const planned = useMemo(() => new Map(schedule.tasks.map((t) => [t.key, t])), [schedule]);
  // Display order = the template's own Detail order (Item No). The schedule (dependency order) only gives the
  // dates — changing a Previous Order No, Duration or Start Date never moves a row.
  const ordered = useMemo(() => [...rows].sort((a, b) => a.line.itemNo - b.line.itemNo), [rows]);
  // Sample Type first, then its processes: the type is named once, on the first row of each run of its rows.
  const typeGroupStart = useMemo(() => new Set(ordered.filter((r, i) => i === 0 || (ordered[i - 1].line.sampleTypeId ?? null) !== (r.line.sampleTypeId ?? null)).map((r) => r.line.key)), [ordered]);
  const update = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.line.key === key ? { ...r, ...patch } : r)));
  const selected = rows.find((r) => r.line.key === selectedKey) || null;

  const confirmFlow = async () => {
    if (savingRef.current || !detail) return;
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1) { setError("Sample Quantity must be a whole number of 1 or more."); return; }
    if (schedule.errors.length) { setError(schedule.errors.join(" ")); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const flow = await plmApi.sampleFlows.create(sampleCardId, {
        requestKey: requestKey.current,
        templateId: detail.template.id,
        sampleTypeIds: selectedTypes,
        startDate,
        sampleQuantity: qty,
        previousFlowId: revise?.id ?? null,
        // A new flow names its Colorway; a revision keeps its flow's own (the server refuses a different one).
        ...(colorwayFlows && !revise ? { colorwayId } : {}),
        tasks: rows.map((r) => ({
          key: r.line.key,
          deleted: r.deleted || undefined,
          // A root's own start, or a dependent task's manual start (the server refuses one before its predecessor ends).
          start: r.line.key !== firstRootKey && r.start ? r.start : undefined,
          previousOrderNo: (r.deleted ? r.prev : prevOf(r)).trim() || null,
          duration: r.duration.trim() === "" ? null : Number(r.duration),
          resourceId: r.resource?.kind === "resource" ? r.resource.id : null,
          resourceEmployeeId: r.resource?.kind === "employee" ? r.resource.id : null,
          // Sample Production: the chosen Unit / QC flag; Planned Qty only when typed (blank = the server's default).
          ...(detail.production && !r.deleted ? {
            unitId: r.unitId ?? null, inspectionRequired: !!r.inspection,
            plannedQty: r.plannedQty?.trim() ? r.plannedQty.trim() : undefined,
          } : {}),
        })),
      });
      onSaved(flow);
    } catch (e: any) {
      // Kept: every choice stays on screen for a retry (the same request key — a retry never duplicates).
      setError(e?.message || "The sampling flow was not saved");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const close = () => { if (!saving) onClose(); };
  const ErrorLine = ({ text }: { text: string | null }) => (text ? (
    <p role="alert" data-flow-error className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-[12px] text-destructive">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{text}
    </p>
  ) : null);

  return (
    <>
      {/* 1. Would you like to confirm transaction? */}
      <AlertDialog open={open && step === "confirm"} onOpenChange={(o) => !o && close()}>
        <AlertDialogContent data-flow-step="confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Start Sampling Flow</AlertDialogTitle>
            <AlertDialogDescription>Would you like to confirm transaction?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={close}>No</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); afterConfirm(); }}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 1b. Colorway — the card's saved Colorways; one already having an active flow can't be chosen (Revise it). */}
      <Dialog open={open && step === "colorway"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-flow-step="colorway">
          <DialogHeader>
            <DialogTitle>Select Colorway</DialogTitle>
            <DialogDescription>Each Colorway of this Sample Card has its own independent sampling flow.</DialogDescription>
          </DialogHeader>
          {!colorways.length ? (
            <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground" data-colorway-empty>
              This Sample Card has no Colorway. Add a Colorway on the General tab and save the card, then start its sampling flow.
            </p>
          ) : (
            <div className="max-h-72 overflow-auto rounded-md border">
              <table className="w-full border-collapse">
                <thead><tr><th className={cn(HEAD, "w-10")} /><th className={HEAD}>Colorway</th><th className={HEAD}>Pantone</th><th className={HEAD}>Sampling Flow</th></tr></thead>
                <tbody>
                  {colorways.map((c) => {
                    const taken = !!c.flowId;
                    const on = colorwayId === c.id;
                    return (
                      <tr key={c.id} data-colorway-option={c.id} aria-disabled={taken} tabIndex={taken ? -1 : 0}
                        onClick={() => { if (!taken) { setColorwayId(c.id); setError(null); } }}
                        onKeyDown={(e) => { if (!taken && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setColorwayId(c.id); setError(null); } }}
                        className={cn(taken ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer hover:bg-accent", on && "bg-primary/10")}>
                        <td className={cn(CELL, "text-center")}><input type="radio" name="flow-colorway" aria-label={`Colorway ${c.name}`} checked={on} disabled={taken} onChange={() => { setColorwayId(c.id); setError(null); }} /></td>
                        <td className={CELL}>{c.name}</td>
                        <td className={cn(CELL, "font-mono")}>{c.pantoneCode || ""}</td>
                        <td className={CELL}>{taken ? "Active flow (use Revise)" : "Not started"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {colorways.length > 0 && colorways.every((c) => c.flowId) && (
            <p className="text-xs text-muted-foreground" data-colorway-all-started>Every Colorway already has an active sampling flow. Revise a flow from the schedule panel to change it.</p>
          )}
          <ErrorLine text={error} />
          <DialogFooter>
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button onClick={chooseColorway} disabled={!colorway || !!colorway.flowId}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 2. PLM Templates of the Sample Card's Department */}
      <Dialog open={open && step === "template"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-2xl" data-flow-step="template">
          <DialogHeader>
            <DialogTitle>PLM Templates</DialogTitle>
            <DialogDescription>
              {colorwayPrefix}{picker.department ? `Templates of department ${picker.department.code} — ${picker.department.name}` : "Templates of this Sample Card's department"}
            </DialogDescription>
          </DialogHeader>
          <InputGroup className="h-8">
            <InputGroupAddon><Search className="h-3.5 w-3.5 text-muted-foreground" /></InputGroupAddon>
            <InputGroupInput aria-label="Search templates" placeholder="Search by Flow Code or Explanation..." value={search} onChange={(e) => setSearch(e.target.value)} className="text-sm" />
          </InputGroup>
          <div className="max-h-80 min-h-40 overflow-auto rounded-md border" data-picker-state={picker.status}>
            {picker.status === "loading" ? (
              <p className="flex items-center gap-2 p-3 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading templates…</p>
            ) : picker.status === "error" ? (
              <div className="space-y-2 p-3">
                <ErrorLine text={picker.sessionExpired ? picker.error! : `Couldn't load PLM Templates: ${picker.error}`} />
                <Button size="sm" variant="outline" onClick={() => void loadTemplates()}>Retry</Button>
              </div>
            ) : picker.message ? (
              <p className="p-3 text-xs text-muted-foreground" data-picker-empty>{picker.message}</p>
            ) : !picker.templates.length ? (
              <p className="p-3 text-xs text-muted-foreground" data-picker-empty>
                {search.trim() ? `No template of this department matches "${search.trim()}".` : "No in-use PLM Template has this Sample Card's department."}
              </p>
            ) : (
              <table className="w-full border-collapse">
                <thead><tr><th className={HEAD}>Flow Code</th><th className={HEAD}>Explanation</th><th className={HEAD}>Department Code</th></tr></thead>
                <tbody>
                  {picker.templates.map((t) => (
                    <tr key={t.id} data-template-id={t.id} tabIndex={0} onClick={() => void chooseTemplate(t)} onKeyDown={(e) => e.key === "Enter" && void chooseTemplate(t)}
                      className="cursor-pointer hover:bg-accent focus:bg-accent focus:outline-none">
                      <td className={cn(CELL, "font-mono")}>{t.code || "(no code)"}</td>
                      <td className={CELL}>{t.name}</td>
                      <td className={CELL}>{t.department?.code}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {loadingTemplate && <p className="text-xs text-muted-foreground">Loading the template…</p>}
          <ErrorLine text={error} />
          <DialogFooter><Button variant="outline" onClick={close}>Cancel</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 3. Select Sample Type */}
      <Dialog open={open && step === "types"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-flow-step="types">
          <DialogHeader>
            <DialogTitle>Options</DialogTitle>
            <DialogDescription>{colorwayPrefix}Select Sample Type — {detail?.template.code || ""} {detail?.template.name}</DialogDescription>
          </DialogHeader>
          {!detail?.sampleTypes.length ? (
            <p className="text-xs text-muted-foreground" data-types-empty>
              This template&apos;s in-use detail rows have no Sample Type. Set the Sample Types on the PLM Template first.
            </p>
          ) : (
            <div className="max-h-72 overflow-auto rounded-md border">
              <table className="w-full border-collapse">
                <thead><tr><th className={HEAD}>Sample Type</th><th className={cn(HEAD, "w-20 text-center")}>Tasks</th><th className={cn(HEAD, "w-24 text-center")}>Selection</th></tr></thead>
                <tbody>
                  {detail.sampleTypes.map((t) => {
                    const on = selectedTypes.includes(t.id);
                    return (
                      <tr key={t.id} data-sample-type={t.id} className={cn(on && "bg-accent/50")}>
                        <td className={CELL}>{t.code} - {t.name}</td>
                        <td className={cn(CELL, "text-center tabular-nums")}>{t.tasks}</td>
                        <td className={cn(CELL, "text-center")}>
                          <Checkbox aria-label={`Select ${t.name}`} checked={on}
                            onCheckedChange={(v) => { setTypesError(null); setSelectedTypes((s) => (v ? (s.includes(t.id) ? s : [...s, t.id]) : s.filter((x) => x !== t.id))); }} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <ErrorLine text={typesError} />
          <DialogFooter>
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button onClick={confirmTypes} disabled={!detail?.sampleTypes.length}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 4. Request Tasks */}
      <Dialog open={open && step === "tasks"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-[min(1200px,calc(100vw-2rem))] sm:max-w-[min(1200px,calc(100vw-2rem))]" data-flow-step="tasks">
          <DialogHeader>
            <DialogTitle>{revise ? `Revise Sampling Flow (version ${(revise.version ?? 1) + 1})` : "Request Tasks"}</DialogTitle>
            <DialogDescription>
              {detail ? `${colorwayPrefix}${detail.template.code || ""} ${detail.template.name} — ${detail.sampleTypes.filter((t) => selectedTypes.includes(t.id)).map((t) => t.name).join(", ")}` : "Loading…"}
            </DialogDescription>
          </DialogHeader>
          {loadingTemplate ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading…</p>
          ) : detail && (
            <>
              <div className="max-h-[45vh] overflow-auto rounded-md border" data-request-tasks>
                <table className="w-max min-w-full border-collapse">
                  <thead>
                    <tr>
                      <th className={HEAD}>Sample Type</th><th className={HEAD}>Process</th><th className={HEAD}>Resource Code</th><th className={HEAD}>Resource Name</th>
                      <th className={HEAD}>Start</th><th className={HEAD}>Duration</th>
                      {detail?.production ? <><th className={HEAD} title="Sample Production: the process's unit">Unit</th><th className={HEAD} title="Planned quantity in that unit (blank = the default)">Planned Qty</th><th className={cn(HEAD, "text-center")} title="A passing inspection is required">QC</th></> : null}
                      <th className={cn(HEAD, "text-center")}>Mandatory</th>
                      <th className={cn(HEAD, "text-center")}>Delete</th><th className={cn(HEAD, "text-right")} title="Item No">O</th>
                      <th className={cn(HEAD, "text-right")} title="Previous Order No">P</th><th className={HEAD}>Explanation</th><th className={HEAD}>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ordered.map((r) => {
                      const s = planned.get(r.line.key);
                      const root = isRoot(r);
                      const moved = shiftOf.get(r.line.key);
                      // Only a mandatory row can't be removed; the rows following a removed row are shifted.
                      const cannotDelete = r.line.mandatory;
                      return (
                        <tr key={r.line.key} data-task-item={r.line.itemNo} onClick={() => setSelectedKey(r.line.key)}
                          className={cn("cursor-pointer", selectedKey === r.line.key ? "bg-primary/10" : "hover:bg-accent/50", r.deleted && "text-muted-foreground line-through", typeGroupStart.has(r.line.key) && "border-t-2 border-t-border")}>
                          <td className={cn(CELL, "whitespace-nowrap font-semibold text-violet-800 dark:text-violet-200", typeGroupStart.has(r.line.key) && "bg-violet-100 dark:bg-violet-950/50")} data-task-type={r.line.sampleTypeId ?? "all"}>
                            {typeGroupStart.has(r.line.key) ? (r.line.sampleType ? `${r.line.sampleType.code} - ${r.line.sampleType.name}` : "All") : ""}
                          </td>
                          <td className={CELL}>{r.line.process ? `${r.line.process.code}-${r.line.process.name}` : r.line.explanation || "—"}</td>
                          <td className={cn(CELL, "font-mono")} data-resource-code>{r.resource?.code || ""}</td>
                          <td className={CELL} data-resource-name title={r.resource?.kind === "resource" && r.resource.resourceType ? RESOURCE_TYPE_LABEL[r.resource.resourceType] : r.resource?.kind === "employee" ? "Employee Card" : undefined}>{r.resource?.name || ""}</td>
                          <td className={CELL} data-start>
                            {root && !r.deleted ? (
                              <Input type="date" aria-label={`Start of item ${r.line.itemNo}`} className="h-7 w-36 text-[12px]"
                                value={r.line.key === firstRootKey ? startDate : r.start || startDate}
                                onChange={(e) => { const v = e.target.value; if (r.line.key === firstRootKey) setStartDate(v); else update(r.line.key, { start: v }); }} />
                            ) : !r.deleted && (r.start || s?.start) ? (
                              // A dependent task: its automatic date (after its predecessor ends), or a manual one the user
                              // chose — not before that earliest date (the row shows an error otherwise).
                              <span className="inline-flex items-center gap-1">
                                <Input type="date" aria-label={`Start of item ${r.line.itemNo}`} data-dependent-start data-manual-start={r.start ? "1" : undefined}
                                  className={cn("h-7 w-36 text-[12px]", r.start && "border-amber-400 bg-amber-50 dark:bg-amber-950/40")}
                                  title={r.start ? "Manual start date" : "Automatic: the first working day after the previous task ends. Change it to set your own date."}
                                  value={r.start || s?.start || ""} onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => update(r.line.key, { start: e.target.value })} />
                                {r.start ? (
                                  <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" aria-label={`Automatic start of item ${r.line.itemNo}`}
                                    title="Back to the automatic date" onClick={(e) => { e.stopPropagation(); update(r.line.key, { start: "" }); }}>Auto</Button>
                                ) : null}
                              </span>
                            ) : <span className={cn(!s?.start && "text-muted-foreground")}>{r.deleted ? "" : shortDate(s?.start) || "—"}</span>}
                            {/* A chosen start on a weekly off-day: the task starts on the next working day. */}
                            {!r.deleted && s?.start && (root || r.start) && s.start !== (root ? (r.line.key === firstRootKey ? startDate : r.start || startDate) : r.start) ? (
                              <span className="ml-1 whitespace-nowrap text-[11px] text-muted-foreground" data-moved-start title="Not a working day: the task starts on the next working day.">→ {shortDate(s.start)}</span>
                            ) : null}
                          </td>
                          <td className={CELL}>
                            <Input type="number" min={0} aria-label={`Duration of item ${r.line.itemNo}`} className="h-7 w-16 text-right text-[12px] tabular-nums" disabled={r.deleted}
                              value={r.duration} onChange={(e) => update(r.line.key, { duration: e.target.value })} />
                          </td>
                          {detail?.production ? <>
                            <td className={cn(CELL, "min-w-28")} data-task-unit onClick={(e) => e.stopPropagation()}>
                              {r.deleted ? null : (
                                <MasterAutocompleteField compact label={`Unit of item ${r.line.itemNo}`} masterKey="unit" displayValue={r.unitCode ?? ""}
                                  onSelect={(o) => update(r.line.key, { unitId: Number(o.id), unitCode: o.code || o.name })}
                                  onClear={() => update(r.line.key, { unitId: null, unitCode: "" })} />
                              )}
                            </td>
                            <td className={CELL}>
                              <Input type="number" min={0} step="0.001" aria-label={`Planned Qty of item ${r.line.itemNo}`} data-planned-qty className="h-7 w-20 text-right text-[12px] tabular-nums" disabled={r.deleted}
                                placeholder={r.line.quantity != null && r.line.quantity > 0 ? String(r.line.quantity) : isPieceUnit(r.unitCode) ? quantity : ""}
                                value={r.plannedQty ?? ""} onClick={(e) => e.stopPropagation()} onChange={(e) => update(r.line.key, { plannedQty: e.target.value })} />
                            </td>
                            <td className={cn(CELL, "text-center")}>
                              <Checkbox aria-label={`Inspection required, item ${r.line.itemNo}`} checked={!!r.inspection} disabled={r.deleted}
                                onCheckedChange={(v) => update(r.line.key, { inspection: v === true })} />
                            </td>
                          </> : null}
                          <td className={cn(CELL, "text-center")}><Checkbox checked={r.line.mandatory} disabled aria-label="Mandatory" /></td>
                          <td className={cn(CELL, "text-center")} title={r.line.mandatory ? "Mandatory — can't be removed" : "Remove from this flow"}>
                            <Checkbox aria-label={`Delete item ${r.line.itemNo}`} checked={r.deleted} disabled={cannotDelete}
                              onCheckedChange={(v) => update(r.line.key, { deleted: !!v })} />
                          </td>
                          <td className={cn(CELL, "text-right tabular-nums")}>{r.line.itemNo}</td>
                          <td className={cn(CELL, "text-right")} data-prev data-shifted-from={moved ? moved.from : undefined}
                            title={moved ? `Was ${moved.from}: Item ${moved.from} is removed, so this task ${moved.to == null ? "now starts on its own" : `now follows Item ${moved.to}`}.` : undefined}>
                            <Input inputMode="numeric" aria-label={`Previous Order No of item ${r.line.itemNo}`} className={cn("h-7 w-14 text-right text-[12px] tabular-nums", moved && "border-amber-400 bg-amber-50 dark:bg-amber-950/40")} disabled={r.deleted}
                              value={r.deleted ? r.prev : prevOf(r)} placeholder=""
                              onClick={(e) => e.stopPropagation()} onChange={(e) => {
                                const prev = e.target.value.replace(/[^0-9]/g, "").slice(0, 6);
                                // Becoming a root / a dependent changes what the row's own start means: start it fresh.
                                update(r.line.key, isRoot(r) !== !prev.trim() ? { prev, start: "" } : { prev });
                              }} />
                          </td>
                          <td className={cn(CELL, "max-w-64 truncate")} title={r.line.explanation || ""}>{r.line.explanation || ""}</td>
                          <td className={cn(CELL, "text-destructive")} data-row-error>{r.deleted ? "" : s?.error || ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" size="sm" disabled={!selected || selected.deleted} onClick={() => setResourceOpen(true)}>Assign Resource</Button>
                <Button variant="outline" size="sm" disabled={!selected?.resource || selected.deleted} onClick={() => selected && update(selected.line.key, { resource: null })}>Clear Resource</Button>
                <span className="text-xs text-muted-foreground">Delivery Date</span>
                <span className="rounded border px-2 py-1 text-xs tabular-nums" data-delivery-date>{shortDate(schedule.deliveryDate) || "—"}</span>
                <span className="text-[11px] text-muted-foreground" data-working-days title="The company's Working Days (Companies screen). Dates skip the other weekdays.">Working days: {describeWorkingDays(workingDays)}</span>
                <span className="ml-auto text-xs text-muted-foreground">Sample Quantity</span>
                <Input type="number" min={1} aria-label="Sample Quantity" className="h-8 w-20 text-right" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
              </div>
              {shift.shifts.length > 0 && (
                <p className="rounded-md border border-amber-300/70 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" role="status" data-dependency-shifts>
                  {shift.shifts.length === 1 ? "1 dependency was" : `${shift.shifts.length} dependencies were`} updated automatically because of removed tasks:{" "}
                  {shift.shifts.map((x) => `Item ${x.itemNo} ${x.to == null ? "now starts on its own" : `now follows Item ${x.to}`} (was ${x.from})`).join("; ")}.
                </p>
              )}
              {schedule.errors.length > 0 && <ErrorLine text={schedule.errors.join(" ")} />}
            </>
          )}
          <ErrorLine text={error} />
          <DialogFooter className="sm:justify-between">
            <Button variant="outline" onClick={close} disabled={saving}>{revise ? "Cancel" : "Cancel Sampling Flow"}</Button>
            <Button onClick={() => void confirmFlow()} disabled={saving || loadingTemplate || !detail}>{saving ? "Saving…" : "OK"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assign Resource: the company's in-use Resource Cards (Employee / Vehicle / Machine) once tasks can keep one
          (staged migration 20261202000000_plm_resource_card_link); before that, the Employee Cards as earlier. */}
      <LookupDialog
        open={resourceOpen}
        onOpenChange={setResourceOpen}
        title={resourceCards ? "Resource Card" : "Resource"}
        fetchOptions={(t) => (resourceCards
          ? legacyErpApi.resourceCards.list(t || undefined, undefined, { inUse: true }).then((r: any) => (Array.isArray(r) ? r : r?.rows || []))
          : plmApi.employees.list().then((r: any) => listOf(r).filter((e: any) => !t || `${e.employeeNumber} ${e.name}`.toLowerCase().includes(t.toLowerCase()))))}
        getLabel={(o: any) => (resourceCards ? `${o.code} — ${o.explanation ?? ""}${o.resourceTypeName ? ` (${o.resourceTypeName})` : ""}` : `${o.employeeNumber} — ${o.name}`)}
        getValue={(o: any) => o.id}
        onSelect={(o: any) => {
          if (!selected) return;
          update(selected.line.key, { resource: resourceCards
            ? { kind: "resource", id: o.id, code: o.code, name: o.explanation ?? "", resourceType: o.resourceType ?? null }
            : { kind: "employee", id: o.id, code: o.employeeNumber, name: o.name } });
        }}
      />
    </>
  );
}
