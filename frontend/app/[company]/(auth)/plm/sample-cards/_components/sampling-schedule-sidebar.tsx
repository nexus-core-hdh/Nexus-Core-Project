"use client";

// Sample Card → General → the saved sampling flows' schedule (right-hand panel). With Colorway flows (each
// Colorway of the card has its own independent flow): first the Colorway list — every saved Colorway with its
// flow's stage, Start, Delivery and progress (or "Not started" and a Start button), plus an older flow without a
// Colorway if the card has one. Choosing a row shows THAT flow: its Sample Type(s), start date and stage, every
// Request Task in dependency order with its planned date and status, and the flow actions underneath (they act
// on the chosen flow only). Always the SAVED flows (GET plm/sample-cards/:id/flow) — reloaded after every
// action; opening the card never writes anything.
import { Fragment, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { plmApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Workflow, CheckCircle2, Ban } from "lucide-react";
import { localToday, shortDate } from "./sampling-flow-wizard";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";

const TRACKED = "This flow is tracked in Sample Production Tracking (entries, handovers, Complete), so Next / Previous Step are off for it.";

const STATUS_LABEL: Record<string, string> = { planned: "Planned", started: "Started", completed: "Completed", cancelled: "Cancelled" };
/** Finished with: completed, or cancelled (kept in the list; counts as done for the steps after it). */
const isDone = (t: any) => t?.status === "completed" || t?.status === "cancelled";
const taskName = (t: any) => t?.process?.name || t?.explanation || `Item ${t?.itemNo}`;

export interface SamplingScheduleSidebarProps {
  sampleCardId: string;
  /** Bumped by the page after a flow was saved (start / revise) to reload. */
  refreshKey: number;
  /** Start Sampling Flow — for a Colorway when started from its row (the wizard preselects it). */
  onStart: (colorwayId?: string | null) => void;
  onRevise: (flow: any) => void;
  onCreateStyleCard: () => void;
  readOnly?: boolean;
  /** Told the panel's state after every load, so the page header can offer Start Sampling Flow under the same rule
   *  as the panel's own buttons (`info.canStart`), and the wizard gets the card's Colorways. */
  onStateChange?: (state: SamplingScheduleState, info: SamplingScheduleInfo) => void;
}

export type SamplingScheduleState = "loading" | "error" | "unavailable" | "empty" | "flow";
export interface ScheduleColorway { id: string; name: string; pantoneCode: string | null; flowId: string | null }
export interface SamplingScheduleInfo {
  /** A new flow can be started: a saved Colorway without an active flow, or (Colorway flows) no Colorway yet — the
   *  wizard then explains that one must be added; without Colorway flows: the card has no active flow. */
  canStart: boolean;
  /** The database has Colorway flows (staged migration 20261207000000_sample_flow_colorway). */
  colorwayFlows: boolean;
  colorways: ScheduleColorway[];
}
const STAGE_LABEL: Record<string, string> = { planned: "Planned", started: "Started", completed: "Completed" };

export function SamplingScheduleSidebar({ sampleCardId, refreshKey, onStart, onRevise, onCreateStyleCard, readOnly, onStateChange }: SamplingScheduleSidebarProps) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: any; error?: string }>({ status: "loading", data: null });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  // Next Step with a step running: what happens to it (complete / keep it running / cancel).
  const [nextOpen, setNextOpen] = useState(false);
  // The process popup (a click on a task): Complete / Cancel / Delete it or change its date.
  const [popupTaskId, setPopupTaskId] = useState<string | null>(null);
  const [popupStart, setPopupStart] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const router = useRouter();
  // The flow shown below the Colorway list (default: the first one).
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null);

  const load = async () => {
    setState((s) => ({ ...s, status: "loading", error: undefined }));
    try {
      const r: any = await plmApi.sampleFlows.forCard(sampleCardId);
      setState({ status: "ready", data: r });
    } catch (e: any) {
      setState({ status: "error", data: null, error: e?.message || "Request failed" });
    }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [sampleCardId, refreshKey]);

  const flows: any[] = state.data?.flows ?? (state.data?.flow ? [state.data.flow] : []);
  const colorwayFlows = state.data?.colorwayFlows === true;
  const colorways: ScheduleColorway[] = colorwayFlows ? state.data?.colorways ?? [] : [];
  const flow = flows.find((f) => f.id === selectedFlowId) ?? flows[0] ?? null;
  const notStarted = colorways.filter((c) => !c.flowId);
  const canStart = state.status === "ready" && state.data?.available !== false && (colorwayFlows ? !colorways.length || notStarted.length > 0 : !flows.length);
  const tasks: any[] = flow?.tasks ?? [];
  const current = tasks.find((t) => t.id === flow?.currentTaskId) ?? null;
  const target = tasks.find((t) => t.id === selectedTaskId) ?? current ?? tasks.find((t) => t.status === "planned") ?? null;
  const popupTask = tasks.find((t) => t.id === popupTaskId) ?? null;
  const openTask = (t: any) => { setSelectedTaskId(t.id); setPopupTaskId(t.id); setPopupStart(t.plannedStart ?? ""); setConfirmDelete(false); };
  // Changes on a flow are off when it is read-only or tracked in Sample Production.
  const locked = !!readOnly || !!flow?.hasProduction;
  const step = (mode?: "complete" | "continue" | "cancel") => {
    setNextOpen(false);
    if (flow) void act("Next Step", () => plmApi.sampleFlows.nextStep(flow.id, localToday(), mode));
  };
  const taskAct = (name: string, run: () => Promise<any>, ok: string | ((r: any) => string)) => {
    setPopupTaskId(null);
    void act(name, run, (r) => toast.success(typeof ok === "function" ? ok(r) : ok));
  };

  /** One action at a time; the panel shows the server's answer (the flow as saved). */
  const act = async (name: string, run: () => Promise<any>, done?: (r: any) => void) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(name);
    try {
      const r = await run();
      done?.(r);
      await load();
    } catch (e: any) {
      toast.error(e?.message || `${name} failed`);
      await load();
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const panelState: SamplingScheduleState = state.status === "ready" ? (state.data?.available === false ? "unavailable" : flow ? "flow" : "empty") : state.status;
  const infoKey = JSON.stringify([canStart, colorwayFlows, colorways]);
  useEffect(() => { onStateChange?.(panelState, { canStart, colorwayFlows, colorways }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [panelState, infoKey]);

  const colorwayLabel = (f: any) => f?.colorway?.name ?? "No Colorway";

  // The Colorway list: one row per active flow (in the card's Colorway order, an older flow without a Colorway
  // last) and one per saved Colorway that has none yet.
  const colorwayList = colorwayFlows && (flows.length > 0 || colorways.length > 0) ? (
    <div className="overflow-hidden rounded-lg border" data-colorway-flows>
      <p className="border-b bg-muted px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Colorway flows</p>
      <ul className="divide-y">
        {flows.map((f) => {
          const on = flow?.id === f.id;
          const removed = f.colorway && !colorways.some((c) => c.id === f.colorway.id);
          return (
            <li key={f.id}>
              <button type="button" onClick={() => { setSelectedFlowId(f.id); setSelectedTaskId(null); }} aria-pressed={on}
                data-colorway-flow={f.colorway?.id ?? "none"} data-flow-id={f.id}
                className={cn("w-full px-3 py-1.5 text-left transition-colors", on ? "bg-primary/10" : "hover:bg-accent/50")}>
                <span className="flex items-center justify-between gap-2 text-[12px] font-medium leading-tight">
                  <span className="truncate" data-colorway-name>{colorwayLabel(f)}{removed ? " (removed from card)" : ""}</span>
                  <span className="shrink-0 text-[11px] font-normal text-muted-foreground" data-colorway-stage>{STAGE_LABEL[f.stage] ?? f.stage}</span>
                </span>
                <span className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="tabular-nums" data-colorway-dates>{shortDate(f.startDate)} → {shortDate(f.deliveryDate)}</span>
                  <span className="tabular-nums" data-colorway-progress title="Completed tasks">{f.progress ? `${f.progress.completed}/${f.progress.total}` : ""}</span>
                </span>
              </button>
            </li>
          );
        })}
        {notStarted.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-1.5" data-colorway-flow={c.id} data-not-started>
            <span className="min-w-0">
              <span className="block truncate text-[12px] font-medium leading-tight" data-colorway-name>{c.name}</span>
              <span className="block text-[11px] text-muted-foreground">Not started</span>
            </span>
            {!readOnly && <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => onStart(c.id)} data-start-colorway={c.id}>Start</Button>}
          </li>
        ))}
      </ul>
    </div>
  ) : null;

  return (
    <aside className="flex flex-col gap-2 xl:w-72 xl:shrink-0" data-sampling-sidebar data-sidebar-state={panelState}>
      {state.status === "loading" && !state.data ? (
        <div className="flex items-center gap-2 rounded-lg border p-3 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading the sampling schedule…</div>
      ) : state.status === "error" ? (
        <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3" role="alert">
          <p className="flex items-start gap-1.5 text-xs text-destructive"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />Couldn&apos;t load the sampling schedule: {state.error}</p>
          <Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>
        </div>
      ) : state.data?.available === false ? (
        <div className="rounded-lg border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200" role="note">
          {state.data.message}
        </div>
      ) : !flow ? (
        <>
          {colorwayList}
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 text-center" data-sidebar-empty>
            <Workflow className="h-5 w-5 text-muted-foreground" />
            <p className="text-sm font-medium">No sampling flow yet</p>
            <p className="text-xs text-muted-foreground">
              {colorwayFlows && !colorways.length
                ? "Each Colorway gets its own sampling flow. Add a Colorway to this Sample Card and save it, then start its sampling flow."
                : colorwayFlows
                  ? "Each Colorway gets its own sampling flow. Start one from a PLM Template of this department to plan its tasks."
                  : "Start a sampling flow from one of this department's PLM Templates to plan its tasks."}
            </p>
            {!readOnly && <Button size="sm" onClick={() => onStart()}>Start Sampling Flow</Button>}
          </div>
        </>
      ) : (
        <>
          {colorwayList}
          <div className="rounded-lg border bg-cyan-100/70 px-3 py-2 dark:bg-cyan-950/40" data-flow-header data-flow-colorway={flow.colorway?.id ?? "none"}>
            {colorwayFlows && <p className="text-[11px] font-semibold uppercase tracking-wide text-cyan-900 dark:text-cyan-200" data-flow-header-colorway>Colorway: {colorwayLabel(flow)}</p>}
            <p className="mt-0.5 text-[11px] text-muted-foreground" data-flow-header-meta>
              Version {flow.version} · Delivery {shortDate(flow.deliveryDate)} · Qty {flow.sampleQuantity}
            </p>
          </div>
          <ol className="max-h-[420px] space-y-1 overflow-y-auto pr-1" data-flow-tasks>
            {tasks.map((t, i) => (
              <Fragment key={t.id}>
              {/* Sample Type first, then its processes: a heading (its own colour) opens each run of one type's tasks. */}
              {(i === 0 || (tasks[i - 1].sampleType?.id ?? null) !== (t.sampleType?.id ?? null)) && (
                <li className="rounded-md bg-violet-100 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-violet-900 dark:bg-violet-950/50 dark:text-violet-200"
                  data-flow-type={t.sampleType?.id ?? "all"}>
                  {t.sampleType ? `${t.sampleType.code} - ${t.sampleType.name}` : "All Sample Types"}
                </li>
              )}
              <li>
                <button type="button" onClick={() => openTask(t)} data-flow-task={t.itemNo} data-status={t.status}
                  className={cn(
                    "w-full rounded-md border px-3 py-1.5 text-left transition-colors",
                    t.status === "started" ? "border-primary/40 bg-primary/10" : t.status === "completed" ? "bg-muted/60 text-muted-foreground"
                      : t.status === "cancelled" ? "bg-muted/40 text-muted-foreground line-through" : "bg-rose-50 dark:bg-rose-950/30",
                    target?.id === t.id && "ring-2 ring-primary/50",
                  )}>
                  <span className="flex items-center gap-1 text-[13px] leading-tight">
                    {t.status === "completed" && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                    {t.status === "cancelled" && <Ban className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{t.process?.name || t.explanation || `Item ${t.itemNo}`}</span>
                  </span>
                  <span className="block text-[11px] text-muted-foreground">{shortDate(t.plannedStart)} ({STATUS_LABEL[t.status] || t.status}){t.plmTask ? ` · ${t.plmTask.taskNumber}` : ""}</span>
                </button>
              </li>
              </Fragment>
            ))}
          </ol>
        </>
      )}

      {!readOnly && flow && (
        <div className="grid gap-1" data-flow-actions>
          {/* A flow with production records (Sample Production Tracking) moves by its entries, handovers and Complete:
              Next / Previous Step and Revise are off for it (the server refuses them too). */}
          <Button size="sm" variant="outline" disabled={!!busy || !tasks.some((t) => t.status !== "planned") || !!flow.hasProduction} title={flow.hasProduction ? TRACKED : undefined}
            onClick={() => void act("Previous Step", () => plmApi.sampleFlows.previousStep(flow.id))}>Previous Step</Button>
          <Button size="sm" variant="outline" disabled={!!busy || flow.stage === "completed" || !!flow.hasProduction} title={flow.hasProduction ? TRACKED : undefined}
            onClick={() => (current ? setNextOpen(true) : step())}>Next Step</Button>
          <Button size="sm" variant="outline" disabled={!!busy || !!flow.hasProduction} title={flow.hasProduction ? "This flow has production records; a revision that keeps them comes with Sample Revisions." : undefined}
            onClick={() => onRevise(flow)}>Revise</Button>
          <Button size="sm" variant="outline" data-track-production onClick={() => navigateOrOpenTab(router, `/plm/sample-tracking?flow=${flow.id}`)}>Track Production</Button>
          <Button size="sm" variant="outline" disabled={!!busy || !target} title={target ? `Raise a PLM Task for ${target.process?.name || `Item ${target.itemNo}`}` : ""}
            onClick={() => target && void act("Request Task", () => plmApi.sampleFlows.requestTask(flow.id, target.id),
              (r: any) => toast.success(r?.created ? `Task ${r.plmTask?.taskNumber} requested` : `Already requested as ${r?.plmTask?.taskNumber}`))}>
            Request Task
          </Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => setConfirmCancel(true)}>Cancel Sampling Flow</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={onCreateStyleCard}>Create Style Card</Button>
          {busy && <p className="text-[11px] text-muted-foreground">{busy}…</p>}
        </div>
      )}

      {/* A database without Colorway flows (staged migration not applied): the card keeps one flow — say why. */}
      {state.status === "ready" && state.data?.available !== false && state.data?.colorwayMessage && (
        <p className="text-[11px] leading-snug text-muted-foreground" data-colorway-unavailable>{state.data.colorwayMessage}</p>
      )}

      {/* Next Step with a step running (user decision 2026-12-10): what happens to it. Sample Types run one after
          another, so the next step may be the first process of the next Sample Type. */}
      <Dialog open={nextOpen} onOpenChange={setNextOpen}>
        <DialogContent className="sm:max-w-md" data-next-step-dialog>
          <DialogHeader>
            <DialogTitle>Next Step</DialogTitle>
            <DialogDescription>
              The current step is <b>{taskName(current)}</b>{current?.sampleType ? ` (${current.sampleType.name})` : ""}. What happens to it?
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" data-next-mode="complete" onClick={() => step("complete")}>
              <span><b className="block">Complete this step and continue</b><span className="text-xs text-muted-foreground">It is completed today; the next step starts.</span></span>
            </Button>
            <Button variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" data-next-mode="continue" onClick={() => step("continue")}>
              <span><b className="block">Continue to the next step without completing</b><span className="text-xs text-muted-foreground">It stays Started (complete it later from its popup); the next step starts too.</span></span>
            </Button>
            <Button variant="outline" className="h-auto justify-start whitespace-normal py-2 text-left" data-next-mode="cancel" disabled={!!current?.mandatory}
              title={current?.mandatory ? "A mandatory step can't be cancelled." : undefined} onClick={() => step("cancel")}>
              <span><b className="block">Cancel this step and continue</b><span className="text-xs text-muted-foreground">{current?.mandatory ? "Not possible: this step is mandatory." : "It stays in the list, marked Cancelled; the next step starts."}</span></span>
            </Button>
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setNextOpen(false)}>Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {/* The process popup (user decisions 2026-12-10): Complete / Cancel / Delete the task or change its plan date. */}
      <Dialog open={!!popupTask} onOpenChange={(o) => { if (!o) setPopupTaskId(null); }}>
        <DialogContent className="sm:max-w-md" data-task-popup={popupTask?.itemNo}>
          {popupTask && flow ? (
            <>
              <DialogHeader>
                <DialogTitle>{taskName(popupTask)}</DialogTitle>
                <DialogDescription>
                  {popupTask.sampleType ? `${popupTask.sampleType.code} - ${popupTask.sampleType.name}` : "All Sample Types"} · Item {popupTask.itemNo} · {STATUS_LABEL[popupTask.status] || popupTask.status}{popupTask.mandatory ? " · Mandatory" : ""}
                </DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <span className="text-muted-foreground">Planned</span>
                <span className="tabular-nums" data-popup-planned>{shortDate(popupTask.plannedStart)} → {shortDate(popupTask.plannedEnd)}</span>
                <span className="text-muted-foreground">Actual</span>
                <span className="tabular-nums">{popupTask.actualStart ? `${shortDate(popupTask.actualStart)} → ${popupTask.actualEnd ? shortDate(popupTask.actualEnd) : "…"}` : "—"}</span>
              </div>
              {flow.hasProduction ? <p className="text-xs text-muted-foreground">This flow is tracked in Sample Production Tracking; its processes are completed there.</p> : null}
              <div className="space-y-1">
                <label className="text-xs font-medium" htmlFor="popup-start">Plan date (start)</label>
                <div className="flex gap-2">
                  <Input id="popup-start" type="date" className="h-8" value={popupStart} disabled={locked || isDone(popupTask)} onChange={(e) => setPopupStart(e.target.value)} data-popup-start />
                  <Button size="sm" variant="outline" data-popup-action="date" disabled={!!busy || locked || isDone(popupTask) || !popupStart || popupStart === popupTask.plannedStart}
                    onClick={() => taskAct("Change Date", () => plmApi.sampleFlows.setTaskStart(flow.id, popupTask.id, popupStart), "Date changed; the tasks after it were re-dated")}>Change Date</Button>
                </div>
                <p className="text-[11px] text-muted-foreground">The tasks after it move with it (working days); the Delivery Date is recalculated.</p>
              </div>
              {confirmDelete ? (
                <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm" data-popup-delete-confirm>
                  <p>Delete <b>{taskName(popupTask)}</b> from this flow? The tasks after it follow the nearest earlier task, and the dates are recalculated.</p>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>No</Button>
                    <Button size="sm" variant="destructive" data-popup-action="delete-yes"
                      onClick={() => taskAct("Delete Task", () => plmApi.sampleFlows.deleteTask(flow.id, popupTask.id), "Task deleted")}>Yes, delete</Button>
                  </div>
                </div>
              ) : null}
              <DialogFooter className="flex-wrap gap-2 sm:justify-between">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" data-popup-action="complete" disabled={!!busy || locked || isDone(popupTask)}
                    onClick={() => taskAct("Complete Task", () => plmApi.sampleFlows.completeTask(flow.id, popupTask.id, localToday()), "Task completed")}>Complete</Button>
                  <Button size="sm" variant="outline" data-popup-action="cancel" disabled={!!busy || locked || isDone(popupTask) || !!popupTask.mandatory}
                    title={popupTask.mandatory ? "A mandatory task can't be cancelled." : undefined}
                    onClick={() => taskAct("Cancel Task", () => plmApi.sampleFlows.cancelTask(flow.id, popupTask.id, localToday()), "Task cancelled")}>Cancel Task</Button>
                  <Button size="sm" variant="outline" className="text-destructive" data-popup-action="delete"
                    disabled={!!busy || locked || popupTask.status !== "planned" || !!popupTask.mandatory || !!popupTask.plmTask}
                    title={popupTask.mandatory ? "A mandatory task can't be deleted." : popupTask.status !== "planned" ? "Only a task that hasn't started can be deleted; cancel it instead." : popupTask.plmTask ? "A Request Task was raised for it; cancel it instead." : undefined}
                    onClick={() => setConfirmDelete(true)}>Delete</Button>
                </div>
                {!readOnly ? (
                  <Button size="sm" variant="ghost" data-popup-action="request" disabled={!!busy}
                    onClick={() => taskAct("Request Task", () => plmApi.sampleFlows.requestTask(flow.id, popupTask.id),
                      (r: any) => (r?.created ? `Task ${r.plmTask?.taskNumber} requested` : `Already requested as ${r?.plmTask?.taskNumber}`))}>Request Task</Button>
                ) : null}
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel Sampling Flow</AlertDialogTitle>
            <AlertDialogDescription>
              Cancel this sampling flow{flow?.colorway?.name ? ` of Colorway ${flow.colorway.name}` : ""} (version {flow?.version})? It is kept as history, and a new flow can be started afterwards.{colorwayFlows ? " The other Colorways' flows are not affected." : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90"
              onClick={() => { setConfirmCancel(false); if (flow) void act("Cancel Sampling Flow", () => plmApi.sampleFlows.cancel(flow.id), () => toast.success("Sampling flow cancelled")); }}>
              Yes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
