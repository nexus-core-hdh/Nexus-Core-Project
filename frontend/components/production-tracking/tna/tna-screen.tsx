"use client";

// Production Tracking → Production TNA (Time & Action). Four tabs:
//   TNA Details              the TNA template: General Information + Process Details grid (New / Save / Delete /
//                            Search / Print, Add Row, Copy From Template, Reorder, row In Use).
//   TNA vs Actual Tracking   the Production Orders using TNAs, planned vs actual (tna-vs-actual.tsx).
//   TNA Sheet                the merchandising tracker layout (one row per order, a column group per process),
//                            hand-recorded milestones, remarks, Excel export (tna-sheet.tsx).
//   Gantt Chart              the same orders order-wise on a timeline: planned vs actual bars (tna-gantt.tsx).
// Flow: Production TNA → assigned to a Production Order (its own process records + Production Plan dates) → actual
// production (Order Manufacturing Entry, read by Production Tracking) → TNA vs Actual. Backend:
// legacy-erp/production-tna.service.ts. The open TNA is kept per browser session (sessionStorage), so the tab and a
// reload reopen it without making each TNA its own workspace tab; a link with ?id= opens that TNA.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { toast } from "sonner";
import {
  ArrowRight, ArrowUpDown, BarChart3, ClipboardList, Copy, Factory, FilePlus2, FolderOpen, Loader2, Lock, MoreHorizontal, Plus, Printer, RefreshCw, Save,
  Scale, Timer, Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { offsetPredecessors, parsePredecessors, remapPreviousOrderNos, syncDependencies, type RefOption, type Tna, type TnaAccess, type TnaTrackingOrder } from "@/lib/production-tna/types";
import { usePrint } from "../shared";
import { ProcessGrid, type GridRow } from "./process-grid";
import { ProcessFlow } from "./process-flow";
import { TnaLookup, optionLabel } from "./tna-lookup";
import { OpenTnaDialog } from "./open-tna-dialog";
import { AssignDialog } from "./assign-dialog";
import { TnaVsActual } from "./tna-vs-actual";
import { TnaGantt } from "./tna-gantt";
import { TnaSheet } from "./tna-sheet";

interface Header {
  explanation: string;
  customerAccountId: number | null; customerLabel: string;
  styleCardId: string | null; styleLabel: string;
  styleGroup: string; brand: string;
  styleDepartmentId: string | null; styleDepartmentLabel: string;
  inUse: boolean;
}
const EMPTY_HEADER: Header = { explanation: "", customerAccountId: null, customerLabel: "", styleCardId: null, styleLabel: "", styleGroup: "", brand: "", styleDepartmentId: null, styleDepartmentLabel: "", inUse: true };
const OPEN_KEY = "production-tna-open";
let keySeq = 0;
const newKey = () => `r${Date.now().toString(36)}${++keySeq}`;
const blankRow = (): GridRow => ({ key: newKey(), id: null, previousOrderNo: null, sampleTypeId: null, processId: null, activityExplanation: null, durationDays: 0, resourceId: null, capacity: null, explanation: null, specialCode: null, inUse: true,
  dependencies: [], dependencyCondition: "AND", parallelGroup: null, durationRule: "fixed", quantityBasis: "allocation", unitId: null, dailyCapacity: null,
  departmentCardId: null, supervisorEmployeeId: null, teamId: null, mandatory: true });

function headerOf(t: Tna): Header {
  return {
    explanation: t.explanation ?? "",
    customerAccountId: t.customerAccountId, customerLabel: optionLabel({ code: t.customerCode, name: t.customerName }),
    styleCardId: t.styleCardId, styleLabel: optionLabel({ code: t.styleCode, name: t.styleName }),
    styleGroup: t.styleGroup ?? "", brand: t.brand ?? "",
    styleDepartmentId: t.styleDepartmentId, styleDepartmentLabel: optionLabel({ code: t.styleDepartmentCode, name: t.styleDepartmentName }),
    inUse: t.inUse,
  };
}
const rowsOf = (t: Tna): GridRow[] => t.lines.map((l) => ({ ...l, key: `l${l.id}` }));
/** What a save sends — also the dirty-check fingerprint (display-only fields left out). */
const payloadOf = (h: Header, rows: GridRow[]) => ({
  explanation: h.explanation.trim(), customerAccountId: h.customerAccountId, styleCardId: h.styleCardId, styleGroup: h.styleGroup.trim() || null,
  brand: h.brand.trim() || null, styleDepartmentId: h.styleDepartmentId, inUse: h.inUse,
  lines: rows.map((r) => ({
    id: r.id ?? null, previousOrderNo: r.previousOrderNo || null, sampleTypeId: r.sampleTypeId, processId: r.processId, activityExplanation: r.activityExplanation?.trim() || null,
    durationDays: r.durationDays ?? 0, resourceId: r.resourceId, capacity: r.capacity === null || (r.capacity as unknown) === "" ? null : Number(r.capacity),
    explanation: r.explanation?.trim() || null, specialCode: r.specialCode?.trim() || null, inUse: r.inUse,
    // Line-wise TNA planning fields (sent every time, so a save never resets them to the defaults).
    dependencies: syncDependencies(r.previousOrderNo, r.dependencies).map((d) => ({ itemNo: d.itemNo, type: d.type, lagDays: Number(d.lagDays) || 0 })),
    dependencyCondition: r.dependencyCondition ?? "AND", parallelGroup: r.parallelGroup?.trim() || null, durationRule: r.durationRule ?? "fixed",
    quantityBasis: r.quantityBasis ?? "allocation", unitId: r.unitId ?? null,
    dailyCapacity: r.dailyCapacity === null || r.dailyCapacity === undefined || (r.dailyCapacity as unknown) === "" ? null : Number(r.dailyCapacity),
    departmentCardId: r.departmentCardId ?? null, supervisorEmployeeId: r.supervisorEmployeeId ?? null, teamId: r.teamId ?? null, mandatory: r.mandatory !== false,
  })),
});

/** Client-side checks (the server checks everything again). */
function validate(h: Header, rows: GridRow[]) {
  const rowErrors = new Map<number, string>();
  const headerErrors: string[] = [];
  if (!h.explanation.trim()) headerErrors.push("Explanation is required");
  if (!rows.length) headerErrors.push("Add at least one process row");
  const seen = new Map<number, number>();
  rows.forEach((r, i) => {
    const prevs = parsePredecessors(r.previousOrderNo);
    const badPrev = prevs?.find((p) => p === i + 1 || p < 1 || p > rows.length);
    const offPrev = prevs?.find((p) => p >= 1 && p <= rows.length && !rows[p - 1].inUse);
    const rule = r.durationRule ?? "fixed";
    if (!r.processId) rowErrors.set(i, "Process is required");
    else if (prevs == null) rowErrors.set(i, "Previous Order No. must be row numbers separated by commas (e.g. 5, 6)");
    else if (badPrev != null) rowErrors.set(i, `Previous Order No. ${badPrev} is not another row`);
    else if (offPrev != null && r.inUse) rowErrors.set(i, `Follows row ${offPrev}, which is not In Use`);
    else if (rule === "quantity" && !(Number(r.dailyCapacity) > 0)) rowErrors.set(i, "Qty ÷ process capacity needs a Daily Capacity above 0");
    else if (r.capacity != null && (r.capacity as unknown) !== "" && !(Number(r.capacity) >= 0)) rowErrors.set(i, "Capacity must be 0 or more");
    else if (r.inUse && seen.has(r.processId)) rowErrors.set(i, `This Process is already on row ${seen.get(r.processId)}`);
    if (r.processId && r.inUse && !seen.has(r.processId)) seen.set(r.processId, i + 1);
  });
  if (rows.length && !rows.some((r) => r.inUse)) headerErrors.push("At least one process row must be In Use");
  // A circular chain (1 → 2 → 3 → 1) can never be scheduled (the server refuses it too).
  const cycle = findCycle(rows.map((r) => parsePredecessors(r.previousOrderNo) ?? []));
  if (cycle) headerErrors.push(`Circular dependency: rows ${cycle.join(" → ")}`);
  return { headerErrors, rowErrors };
}

/** The first circular chain of row numbers, or null. preds[i] = the rows row i + 1 follows. */
function findCycle(preds: number[][]): number[] | null {
  const state = new Map<number, 1 | 2>();
  const path: number[] = [];
  const visit = (n: number): number[] | null => {
    if (state.get(n) === 2) return null;
    if (state.get(n) === 1) return [...path.slice(path.indexOf(n)), n];
    state.set(n, 1); path.push(n);
    for (const p of preds[n - 1] ?? []) { if (p >= 1 && p <= preds.length) { const c = visit(p); if (c) return c; } }
    path.pop(); state.set(n, 2);
    return null;
  };
  for (let n = 1; n <= preds.length; n++) { const c = visit(n); if (c) return c.reverse(); }
  return null;
}

function Section({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="border-l-[3px] border-primary pl-2 text-[15px] font-semibold text-primary">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}
function Field({ label, required, children, className }: { label: string; required?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("grid grid-cols-[120px_1fr] items-center gap-2 text-sm", className)}>
      <span className="text-[13px] font-medium text-foreground/80">{label}{required && <span className="text-destructive"> *</span>}</span>
      {children}
    </label>
  );
}

export function ProductionTnaScreen() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  // The open TNA: a link's ?id= first, else the one open last in this browser session (null = a new TNA).
  const [openId, setOpenId] = useState<number | null>(() => {
    const fromLink = Number(params.get("id"));
    if (Number.isInteger(fromLink) && fromLink > 0) return fromLink;
    if (typeof window === "undefined") return null;
    const saved = Number(sessionStorage.getItem(OPEN_KEY));
    return Number.isInteger(saved) && saved > 0 ? saved : null;
  });

  const [access, setAccess] = useState<TnaAccess | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [processes, setProcesses] = useState<RefOption[]>([]);
  const [sampleTypes, setSampleTypes] = useState<RefOption[]>([]);
  const [tna, setTna] = useState<Tna | null>(null);
  const [header, setHeader] = useState<Header>(EMPTY_HEADER);
  const [rows, setRows] = useState<GridRow[]>(() => [blankRow()]);
  const [baseline, setBaseline] = useState<string>(() => JSON.stringify(payloadOf(EMPTY_HEADER, [])));
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [reorder, setReorder] = useState(false);
  const [processView, setProcessView] = useState<"grid" | "flow">("grid");
  const [tab, setTab] = useState("details");
  const [openDialog, setOpenDialog] = useState<"open" | "copy" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [copySource, setCopySource] = useState<Tna | null>(null);
  const [assign, setAssign] = useState<{ workOrder: { id: number; no: string | null } | null } | null>(null);
  const [averages, setAverages] = useState<Record<string, number | null>>({});
  const [trackingKey, setTrackingKey] = useState(0);
  const { ref: printRef, print } = usePrint();
  const loadSeq = useRef(0);

  const readOnly = !access || (tna ? !access.update : !access.create);
  const payload = useMemo(() => payloadOf(header, rows), [header, rows]);
  // A brand-new TNA with only the untouched starter row is not "dirty".
  const dirty = JSON.stringify(payload) !== baseline && !(!tna && JSON.stringify(payloadOf(header, rows.filter((r) => r.processId || r.activityExplanation))) === baseline);
  const { headerErrors, rowErrors } = useMemo(() => validate(header, rows), [header, rows]);

  useEffect(() => {
    let live = true;
    productionTnaApi.access().then((a) => { if (live) setAccess(a); }).catch((e) => { if (live) setAccessError(e?.message ?? "Couldn't check your access"); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!access?.read) return;
    let live = true;
    Promise.all([productionTnaApi.refs("process"), productionTnaApi.refs("sample-type")])
      .then(([p, s]) => { if (live) { setProcesses(p ?? []); setSampleTypes(s ?? []); } })
      .catch((e) => { if (live) toast.error(e?.message ?? "Couldn't load processes / sample types"); });
    return () => { live = false; };
  }, [access?.read]);

  const applyTna = useCallback((t: Tna) => {
    setTna(t);
    const h = headerOf(t);
    const r = rowsOf(t);
    setHeader(h); setRows(r);
    setBaseline(JSON.stringify(payloadOf(h, r)));
    setShowErrors(false); setSelected(null); setReorder(false);
  }, []);
  const resetNew = useCallback(() => {
    setTna(null); setHeader(EMPTY_HEADER); setRows([blankRow()]); setBaseline(JSON.stringify(payloadOf(EMPTY_HEADER, [])));
    setShowErrors(false); setSelected(null); setReorder(false); setAverages({}); setLoadError(null);
  }, []);

  // Load the open TNA (StrictMode-safe: only the latest request applies).
  useEffect(() => {
    try { if (openId) sessionStorage.setItem(OPEN_KEY, String(openId)); else sessionStorage.removeItem(OPEN_KEY); } catch { /* storage unavailable */ }
    if (!access?.read) return;
    if (!openId) { if (tna) resetNew(); return; }
    if (tna?.id === openId) return;
    const my = ++loadSeq.current;
    setLoading(true); setLoadError(null);
    productionTnaApi.get(openId)
      .then((t: Tna) => { if (my === loadSeq.current) { applyTna(t); setAverages({}); } })
      .catch((e) => { if (my === loadSeq.current) { setLoadError(e?.message ?? "Couldn't open the TNA"); try { sessionStorage.removeItem(OPEN_KEY); } catch { /* */ } } })
      .finally(() => { if (my === loadSeq.current) setLoading(false); });
  }, [openId, access?.read]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const goTo = (id: number | null) => setOpenId(id);
  const guarded = (fn: () => void) => { if (dirty) setPending(() => fn); else fn(); };

  // ── grid edits ──
  const patchRow = (i: number, patch: Partial<GridRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addRow = () => {
    setRows((rs) => [...rs, blankRow()]);
    setSelected(rows.length);
    setTimeout(() => document.querySelector<HTMLSelectElement>(`[data-tna-grid] tr[data-row="${rows.length + 1}"] select[aria-label$="Process"]`)?.focus(), 30);
  };
  const removeRow = (i: number) => {
    setRows((rs) => {
      const order = rs.map((_, j) => j + 1).filter((n) => n !== i + 1);
      const { rows: out, cleared } = remapPreviousOrderNos(rs.filter((_, j) => j !== i), order);
      if (cleared.length) toast.info(`Row${cleared.length > 1 ? "s" : ""} ${cleared.join(", ")} followed the deleted row — Previous Order No. cleared.`);
      return out;
    });
    setSelected(null);
  };
  const moveRow = (i: number, dir: -1 | 1) => {
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const order = rs.map((_, k) => k + 1);
      [order[i], order[j]] = [order[j], order[i]];
      const moved = [...rs];
      [moved[i], moved[j]] = [moved[j], moved[i]];
      return remapPreviousOrderNos(moved, order).rows;
    });
    setSelected(i + dir);
  };
  const copyFrom = (src: Tna, mode: "replace" | "append") => {
    const base = mode === "append" ? rows.filter((r) => r.processId || r.activityExplanation) : [];
    const offset = base.length;
    const copied: GridRow[] = src.lines.map((l) => offsetPredecessors({ ...l, id: null, key: newKey() }, offset));
    setRows([...base, ...copied]);
    setCopySource(null);
    toast.success(`${copied.length} process row${copied.length === 1 ? "" : "s"} copied from TNA ${src.tnaNo}`);
  };

  // ── toolbar ──
  const save = async () => {
    if (readOnly || saving) return;
    setShowErrors(true);
    const firstErr = headerErrors[0] ?? (rowErrors.size ? `Row ${[...rowErrors.keys()][0] + 1}: ${[...rowErrors.values()][0]}` : null);
    if (firstErr) { toast.error(firstErr); return; }
    setSaving(true);
    try {
      const t: Tna = tna ? await productionTnaApi.update(tna.id, { ...payload, version: tna.version }) : await productionTnaApi.create(payload);
      applyTna(t);
      if (!tna) goTo(t.id);
      setTrackingKey((k) => k + 1);
      toast.success(tna ? `TNA ${t.tnaNo} saved` : `TNA ${t.tnaNo} created`);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the TNA");
    } finally {
      setSaving(false);
    }
  };
  const doDelete = async () => {
    if (!tna) return;
    setSaving(true);
    try {
      await productionTnaApi.remove(tna.id);
      toast.success(`TNA ${tna.tnaNo} deleted`);
      setConfirmDelete(false);
      resetNew(); goTo(null);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't delete the TNA");
      setConfirmDelete(false);
    } finally {
      setSaving(false);
    }
  };
  const reload = () => {
    if (!tna) return;
    guarded(() => {
      setLoading(true);
      productionTnaApi.get(tna.id).then((t: Tna) => { applyTna(t); setTrackingKey((k) => k + 1); }).catch((e) => toast.error(e?.message ?? "Couldn't reload")).finally(() => setLoading(false));
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onAverages = useCallback((a: Record<string, number | null>) => setAverages(a), []);

  if (accessError) return <div className="p-6 text-sm text-destructive" role="alert">{accessError}</div>;
  if (access && !access.read) {
    return (
      <div className="m-6 flex flex-col items-center justify-center gap-2 rounded-xl border bg-card p-10 text-center" role="alert" data-tna-no-access>
        <Lock className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium">You don&apos;t have access to Production TNA</p>
        <p className="max-w-md text-xs text-muted-foreground">Ask an administrator to grant the “production-tna: read” permission to your role.</p>
      </div>
    );
  }

  const showRowErrors = showErrors ? rowErrors : new Map<number, string>();
  const canEditTna = !readOnly;
  return (
    <div className="space-y-4 p-4 md:p-6" ref={printRef} data-production-tna>
      {/* Title + toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600/15 to-blue-600/5 ring-1 ring-blue-600/15">
            <Timer className="h-5 w-5 text-blue-700 dark:text-blue-300" />
          </div>
          <div>
            <h1 className="text-xl font-semibold leading-tight">Production TNA (Time &amp; Action)</h1>
            <p className="text-xs text-muted-foreground">
              {tna ? <>TNA <b>{tna.tnaNo}</b>{tna.assignedOrders ? ` · used by ${tna.assignedOrders} Production Order${tna.assignedOrders === 1 ? "" : "s"}` : " · not assigned to an order yet"}</> : "New TNA"}
              {dirty && <span className="ml-2 font-medium text-amber-600">● Unsaved changes</span>}
            </p>
          </div>
        </div>
        <div className="pt-no-print flex flex-wrap items-center gap-2">
          <Button onClick={() => guarded(() => { resetNew(); goTo(null); setTab("details"); })} disabled={!access?.create}><FilePlus2 className="mr-1.5 h-4 w-4" />New TNA</Button>
          <Button variant="outline" onClick={() => guarded(() => setOpenDialog("open"))} disabled={!access?.read}><FolderOpen className="mr-1.5 h-4 w-4" />Open TNA</Button>
          <Button variant="outline" onClick={() => void save()} disabled={readOnly || saving || (!dirty && !!tna)}>
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}Save
          </Button>
          <Button variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/5 hover:text-destructive" onClick={() => setConfirmDelete(true)} disabled={!tna || !access?.delete || saving}>
            <Trash2 className="mr-1.5 h-4 w-4" />Delete
          </Button>
          <Button variant="outline" onClick={print}><Printer className="mr-1.5 h-4 w-4" />Print</Button>
          {tna && access?.update && (
            <Button variant="outline" onClick={() => setAssign({ workOrder: null })} disabled={dirty || !tna.inUse}
              title={dirty ? "Save the TNA first" : !tna.inUse ? "This TNA is not In Use" : "Use this TNA for a Production Order"}>
              <ClipboardList className="mr-1.5 h-4 w-4" />Assign to Order
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => guarded(() => setOpenDialog("open"))}><FolderOpen className="mr-2 h-4 w-4" />Search / Open TNA…</DropdownMenuItem>
              <DropdownMenuItem disabled={!tna} onClick={reload}><RefreshCw className="mr-2 h-4 w-4" />Reload</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!tna || !access?.update || dirty || !tna.inUse} onClick={() => setAssign({ workOrder: null })}><ClipboardList className="mr-2 h-4 w-4" />Assign to Production Order…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {loadError && (
        <div className="flex items-center justify-between rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          {loadError}
          <Button size="sm" variant="outline" onClick={() => { resetNew(); goTo(null); }}>Start a new TNA</Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="pt-no-print">
          <TabsTrigger value="details" className="px-5">TNA Details</TabsTrigger>
          <TabsTrigger value="tracking" className="px-5">TNA vs Actual Tracking</TabsTrigger>
          <TabsTrigger value="sheet" className="px-5">TNA Sheet</TabsTrigger>
          <TabsTrigger value="gantt" className="px-5">Gantt Chart</TabsTrigger>
        </TabsList>

        <TabsContent value="details" className="mt-3 space-y-4">
          {(loading || !access) ? (
            <div className="space-y-3"><Skeleton className="h-32 w-full" /><Skeleton className="h-72 w-full" /></div>
          ) : (
            <>
              <Section title="General Information">
                <div className="grid gap-x-6 gap-y-2.5 md:grid-cols-2 xl:grid-cols-3">
                  <Field label="TNA No." required>
                    <Input className="h-9 bg-muted/60 font-medium tabular-nums" value={tna?.tnaNo ?? ""} placeholder="Generated on save" readOnly aria-label="TNA No." />
                  </Field>
                  <Field label="Explanation" required className="xl:col-span-2">
                    <div className="flex items-center gap-4">
                      <Input className={cn("h-9", showErrors && !header.explanation.trim() && "border-destructive")} value={header.explanation} maxLength={200} disabled={readOnly}
                        aria-label="Explanation" aria-invalid={(showErrors && !header.explanation.trim()) || undefined}
                        onChange={(e) => setHeader((h) => ({ ...h, explanation: e.target.value }))} placeholder="e.g. TNA Without Yarn Dyeing" />
                      <label className="flex shrink-0 items-center gap-2 text-sm font-medium">
                        <Checkbox checked={header.inUse} disabled={readOnly} onCheckedChange={(v) => setHeader((h) => ({ ...h, inUse: v === true }))} aria-label="In Use" />In Use
                      </label>
                    </div>
                  </Field>
                  <Field label="Customer">
                    <TnaLookup kind="customer" value={header.customerAccountId} display={header.customerLabel} placeholder="Select Customer" disabled={readOnly} ariaLabel="Customer"
                      onChange={(o) => setHeader((h) => ({ ...h, customerAccountId: o ? Number(o.id) : null, customerLabel: o ? optionLabel(o) : "" }))} />
                  </Field>
                  <Field label="Style">
                    <TnaLookup kind="style" value={header.styleCardId} display={header.styleLabel} placeholder="Select Style" disabled={readOnly} ariaLabel="Style"
                      onChange={(o) => setHeader((h) => {
                        if (!o) return { ...h, styleCardId: null, styleLabel: "" };
                        // The Style Card's own group / brand / department / customer fill the fields still empty.
                        return {
                          ...h, styleCardId: String(o.id), styleLabel: optionLabel(o),
                          styleGroup: h.styleGroup || String(o.groupName ?? o.groupCode ?? ""), brand: h.brand || String(o.brand ?? ""),
                          ...(h.styleDepartmentId || !o.departmentId ? {} : { styleDepartmentId: String(o.departmentId), styleDepartmentLabel: optionLabel({ code: o.departmentCode, name: o.departmentName }) }),
                          ...(h.customerAccountId || !o.customerAccountId ? {} : { customerAccountId: Number(o.customerAccountId), customerLabel: optionLabel({ code: o.customerCode, name: o.customerName }) }),
                        };
                      })} />
                  </Field>
                  <Field label="Style Group">
                    <Input className="h-9" value={header.styleGroup} maxLength={100} disabled={readOnly} placeholder="Style Group" aria-label="Style Group" onChange={(e) => setHeader((h) => ({ ...h, styleGroup: e.target.value }))} />
                  </Field>
                  <Field label="Brand">
                    <Input className="h-9" value={header.brand} maxLength={100} disabled={readOnly} placeholder="Brand" aria-label="Brand" onChange={(e) => setHeader((h) => ({ ...h, brand: e.target.value }))} />
                  </Field>
                  <Field label="Style Department">
                    <TnaLookup kind="department" value={header.styleDepartmentId} display={header.styleDepartmentLabel} placeholder="Select Department" disabled={readOnly} ariaLabel="Style Department"
                      onChange={(o) => setHeader((h) => ({ ...h, styleDepartmentId: o ? String(o.id) : null, styleDepartmentLabel: o ? optionLabel(o) : "" }))} />
                  </Field>
                </div>
              </Section>

              <Section
                title="Process Details"
                actions={(
                  <div className="pt-no-print flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Process view">
                      {(["grid", "flow"] as const).map((v) => (
                        <button key={v} type="button" aria-pressed={processView === v} onClick={() => setProcessView(v)}
                          className={cn("rounded px-2.5 py-1 text-xs font-medium", processView === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                          {v === "grid" ? "Grid" : "Process Flow"}
                        </button>
                      ))}
                    </div>
                    {canEditTna && <>
                    <Button size="sm" variant="outline" onClick={addRow} disabled={reorder || processView !== "grid"}><Plus className="mr-1 h-3.5 w-3.5" />Add Row</Button>
                    <Button size="sm" variant="outline" onClick={() => setOpenDialog("copy")} disabled={reorder}><Copy className="mr-1 h-3.5 w-3.5" />Copy From Template</Button>
                    <Button size="sm" variant={reorder ? "default" : "outline"} onClick={() => setReorder((v) => !v)} disabled={rows.length < 2} aria-pressed={reorder}>
                      <ArrowUpDown className="mr-1 h-3.5 w-3.5" />{reorder ? "Done" : "Reorder"}
                    </Button>
                    </>}
                  </div>
                )}
              >
                {showErrors && (headerErrors.length > 0 || rowErrors.size > 0) && (
                  <ul className="mb-2 space-y-0.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                    {headerErrors.map((m) => <li key={m}>{m}</li>)}
                    {[...rowErrors].slice(0, 6).map(([i, m]) => <li key={i}>Row {i + 1}: {m}</li>)}
                    {rowErrors.size > 6 && <li>…and {rowErrors.size - 6} more</li>}
                  </ul>
                )}
                {reorder && <p className="mb-2 text-xs text-muted-foreground">Move rows with the arrows. Item numbers follow the new order and every Previous Order No. keeps pointing at the same process.</p>}
                {processView === "flow" ? (
                  <ProcessFlow rows={rows} selected={selected} onSelect={(i) => { setSelected(i); setProcessView("grid"); }} />
                ) : (
                  <ProcessGrid
                    rows={rows} onChange={patchRow} processes={processes} sampleTypes={sampleTypes} lineAverages={averages}
                    readOnly={readOnly} rowErrors={showRowErrors} reorder={reorder} selected={selected} onSelect={setSelected} onMove={moveRow} onRemove={removeRow}
                  />
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">
                  Previous Order No. = the rows a process follows, e.g. 5, 6 (blank: starts on the TNA start date; type / lag / AND-OR in Dependency) · durations are company working days · Actual Duration = average over completed Production Orders using this TNA.
                </p>
              </Section>

              {/* How the TNA connects to production. */}
              <section className="pt-no-print rounded-xl border bg-card p-4 shadow-xs">
                <h2 className="mb-3 text-[15px] font-semibold text-primary">Integration with Actual Production Tracking</h2>
                <div className="grid items-center gap-2 md:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr]">
                  {[
                    { icon: ClipboardList, title: "Production TNA", sub: "Planned process & duration", cls: "from-indigo-50 to-indigo-100/40 ring-indigo-200 text-indigo-800 dark:from-indigo-950/40 dark:to-indigo-950/10 dark:ring-indigo-800 dark:text-indigo-200", onClick: () => setTab("details") },
                    { icon: Factory, title: "Production Order", sub: tna ? `Assign TNA to order / style${tna.assignedOrders ? ` · ${tna.assignedOrders} assigned` : ""}` : "Assign TNA to order / style", cls: "from-sky-50 to-sky-100/40 ring-sky-200 text-sky-800 dark:from-sky-950/40 dark:to-sky-950/10 dark:ring-sky-800 dark:text-sky-200", onClick: tna && access?.update && !dirty && tna.inUse ? () => setAssign({ workOrder: null }) : undefined },
                    { icon: BarChart3, title: "Actual Production Tracking", sub: "Process-wise actuals", cls: "from-emerald-50 to-emerald-100/40 ring-emerald-200 text-emerald-800 dark:from-emerald-950/40 dark:to-emerald-950/10 dark:ring-emerald-800 dark:text-emerald-200", href: "/production-tracking/orders" },
                    { icon: Scale, title: "TNA vs Actual", sub: "Planned vs actual, delay & status", cls: "from-violet-50 to-violet-100/40 ring-violet-200 text-violet-800 dark:from-violet-950/40 dark:to-violet-950/10 dark:ring-violet-800 dark:text-violet-200", onClick: () => setTab("tracking") },
                  ].flatMap((c, i, all) => {
                    const Icon = c.icon;
                    const card = (
                      <button key={c.title} type="button" disabled={!c.onClick && !c.href}
                        onClick={c.onClick ?? (() => c.href && navigateOrOpenTab(router, c.href))}
                        className={cn("flex items-center gap-3 rounded-xl bg-gradient-to-br px-4 py-3 text-left ring-1 transition-shadow enabled:hover:shadow-md disabled:cursor-default", c.cls)}>
                        <Icon className="h-7 w-7 shrink-0 opacity-80" />
                        <span><span className="block text-sm font-semibold">{c.title}</span><span className="block text-xs opacity-80">({c.sub})</span></span>
                      </button>
                    );
                    return i < all.length - 1 ? [card, <ArrowRight key={`a${i}`} className="mx-auto hidden h-5 w-5 text-muted-foreground md:block" />] : [card];
                  })}
                </div>
              </section>
            </>
          )}
        </TabsContent>

        <TabsContent value="tracking" className="mt-3" forceMount hidden={tab !== "tracking"}>
          {access?.read && (
            <TnaVsActual
              tna={tna ? { id: tna.id, tnaNo: tna.tnaNo } : null}
              canUpdate={!!access.update}
              reloadKey={trackingKey}
              onAverages={onAverages}
              onAssign={tna && access.update && !dirty && tna.inUse ? () => setAssign({ workOrder: null }) : null}
              onReassign={(o: TnaTrackingOrder) => {
                if (!tna || o.tnaId !== tna.id) { toast.info(`Open TNA ${o.tnaNo} (or another TNA) to re-assign ${o.workOrderNo} from it.`); return; }
                if (dirty) { toast.info("Save the TNA first."); return; }
                setAssign({ workOrder: { id: o.workOrderId, no: o.workOrderNo } });
              }}
            />
          )}
        </TabsContent>

        <TabsContent value="sheet" className="mt-3">
          {access?.read && tab === "sheet" && <TnaSheet tna={tna ? { id: tna.id, tnaNo: tna.tnaNo } : null} canUpdate={!!access.update} reloadKey={trackingKey} />}
        </TabsContent>

        <TabsContent value="gantt" className="mt-3">
          {access?.read && tab === "gantt" && <TnaGantt tna={tna ? { id: tna.id, tnaNo: tna.tnaNo } : null} reloadKey={trackingKey} />}
        </TabsContent>
      </Tabs>

      <OpenTnaDialog open={openDialog === "open"} onOpenChange={(o) => !o && setOpenDialog(null)} title="Search TNA" description="Open a saved Production TNA."
        onPick={(r) => { setOpenDialog(null); setTab("details"); goTo(r.id); }} />
      <OpenTnaDialog open={openDialog === "copy"} onOpenChange={(o) => !o && setOpenDialog(null)} title="Copy From Template" description="Copy the process rows of another TNA into this one."
        excludeId={tna?.id}
        onPick={(r) => {
          setOpenDialog(null);
          productionTnaApi.get(r.id).then((src: Tna) => {
            // On a new TNA, ask first: using a saved TNA as it is means opening it (Copy makes a new TNA No. on Save).
            if (!tna || rows.some((x) => x.processId || x.activityExplanation)) setCopySource(src); else copyFrom(src, "replace");
          }).catch((e) => toast.error(e?.message ?? "Couldn't read that TNA"));
        }} />

      <AlertDialog open={!!copySource} onOpenChange={(o) => !o && setCopySource(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tna ? <>Copy {copySource?.lines.length} rows from TNA {copySource?.tnaNo}</> : <>Use TNA {copySource?.tnaNo}{copySource?.explanation ? ` — ${copySource.explanation}` : ""}</>}</AlertDialogTitle>
            <AlertDialogDescription>
              {tna
                ? "This TNA already has process rows. Replace them, or add the copied rows after them?"
                : <>To use this TNA as it is (edit it, or assign it to a Production Order), <b>open</b> it. <b>Copy</b> only puts its {copySource?.lines.length} process rows into the new TNA on screen; saving that creates a new TNA No.</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {tna || rows.some((x) => x.processId || x.activityExplanation) ? (
              <>
                <Button variant="outline" onClick={() => copySource && copyFrom(copySource, "append")}>{tna ? "Add after" : "Copy rows (add after)"}</Button>
                <Button variant="outline" onClick={() => copySource && copyFrom(copySource, "replace")}>{tna ? "Replace" : "Copy rows (replace)"}</Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => copySource && copyFrom(copySource, "replace")}>Copy rows into a new TNA</Button>
            )}
            {!tna && copySource && (
              <AlertDialogAction onClick={() => { const id = copySource.id; setCopySource(null); guarded(() => { setTab("details"); goTo(id); }); }} data-open-template>
                <FolderOpen className="mr-1.5 h-4 w-4" />Open TNA {copySource.tnaNo}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={(o) => !o && !saving && setConfirmDelete(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete TNA {tna?.tnaNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              {tna?.assignmentHistory
                ? `This TNA is (or was) used by Production Orders, so it can't be deleted — their history refers to it. Untick In Use instead.`
                : "The TNA and its process rows are deleted. This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            {!tna?.assignmentHistory && (
              <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" disabled={saving} onClick={(e) => { e.preventDefault(); void doDelete(); }}>
                {saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Delete
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>Your changes to this TNA have not been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const fn = pending; setPending(null); if (tna) applyTna(tna); fn?.(); }}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {tna && assign && (
        <AssignDialog open onOpenChange={(o) => !o && setAssign(null)} tna={{ id: tna.id, tnaNo: tna.tnaNo, explanation: tna.explanation }} initialWorkOrder={assign.workOrder}
          onAssigned={() => { setTab("tracking"); setTrackingKey((k) => k + 1); productionTnaApi.get(tna.id).then((t: Tna) => { if (!dirty) applyTna(t); }).catch(() => undefined); }} />
      )}
    </div>
  );
}
