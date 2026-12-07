"use client";

// Sample Card → General → the saved sampling flow's schedule (right-hand panel): the selected Sample Type(s)
// with the flow's start date and stage, then every Request Task in dependency order with its planned date and
// status, and the flow actions underneath. Always the SAVED flow (GET plm/sample-cards/:id/flow) — reloaded
// after every action; opening the card never writes anything.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { plmApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Workflow, CheckCircle2 } from "lucide-react";
import { localToday, shortDate } from "./sampling-flow-wizard";

const STATUS_LABEL: Record<string, string> = { planned: "Planned", started: "Started", completed: "Completed" };

export interface SamplingScheduleSidebarProps {
  sampleCardId: string;
  /** Bumped by the page after a flow was saved (start / revise) to reload. */
  refreshKey: number;
  onStart: () => void;
  onRevise: (flow: any) => void;
  onCreateStyleCard: () => void;
  readOnly?: boolean;
  /** Told the panel's state after every load, so the page header can offer Start Sampling Flow under the same rule
   *  as the panel's own button: shown only when the card has no active flow ("empty"). */
  onStateChange?: (state: SamplingScheduleState) => void;
}

export type SamplingScheduleState = "loading" | "error" | "unavailable" | "empty" | "flow";

export function SamplingScheduleSidebar({ sampleCardId, refreshKey, onStart, onRevise, onCreateStyleCard, readOnly, onStateChange }: SamplingScheduleSidebarProps) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: any; error?: string }>({ status: "loading", data: null });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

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

  const flow = state.data?.flow ?? null;
  const tasks: any[] = flow?.tasks ?? [];
  const current = tasks.find((t) => t.id === flow?.currentTaskId) ?? null;
  const target = tasks.find((t) => t.id === selectedTaskId) ?? current ?? tasks.find((t) => t.status === "planned") ?? null;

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
  useEffect(() => { onStateChange?.(panelState); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [panelState]);

  const types = (flow?.sampleTypes || []).map((t: any) => t.name).join(", ");
  const stageLabel = flow ? (flow.stage === "completed" ? "Completed" : flow.stage === "started" ? "Started" : "Planned") : "";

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
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 text-center" data-sidebar-empty>
          <Workflow className="h-5 w-5 text-muted-foreground" />
          <p className="text-sm font-medium">No sampling flow yet</p>
          <p className="text-xs text-muted-foreground">Start a sampling flow from one of this department&apos;s PLM Templates to plan its tasks.</p>
          {!readOnly && <Button size="sm" onClick={onStart}>Start Sampling Flow</Button>}
        </div>
      ) : (
        <>
          <div className="rounded-lg border bg-cyan-100/70 px-3 py-2 dark:bg-cyan-950/40" data-flow-header>
            <p className="text-sm font-semibold leading-tight">{types || "Sampling flow"}</p>
            <p className="text-xs font-medium">{shortDate(flow.startDate)} ({stageLabel})</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {flow.template?.code || ""} {flow.template?.name || ""} · Version {flow.version} · Delivery {shortDate(flow.deliveryDate)} · Qty {flow.sampleQuantity}
            </p>
          </div>
          <ol className="max-h-[420px] space-y-1 overflow-y-auto pr-1" data-flow-tasks>
            {tasks.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => setSelectedTaskId(t.id)} data-flow-task={t.itemNo} data-status={t.status}
                  className={cn(
                    "w-full rounded-md border px-3 py-1.5 text-left transition-colors",
                    t.status === "started" ? "border-primary/40 bg-primary/10" : t.status === "completed" ? "bg-muted/60 text-muted-foreground" : "bg-rose-50 dark:bg-rose-950/30",
                    target?.id === t.id && "ring-2 ring-primary/50",
                  )}>
                  <span className="flex items-center gap-1 text-[13px] leading-tight">
                    {t.status === "completed" && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{t.process?.name || t.explanation || `Item ${t.itemNo}`}</span>
                  </span>
                  <span className="block text-[11px] text-muted-foreground">{shortDate(t.plannedStart)} ({STATUS_LABEL[t.status] || t.status}){t.plmTask ? ` · ${t.plmTask.taskNumber}` : ""}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}

      {!readOnly && flow && (
        <div className="grid gap-1" data-flow-actions>
          <Button size="sm" variant="outline" disabled={!!busy || !tasks.some((t) => t.status !== "planned")}
            onClick={() => void act("Previous Step", () => plmApi.sampleFlows.previousStep(flow.id))}>Previous Step</Button>
          <Button size="sm" variant="outline" disabled={!!busy || flow.stage === "completed"}
            onClick={() => void act("Next Step", () => plmApi.sampleFlows.nextStep(flow.id, localToday()))}>Next Step</Button>
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => onRevise(flow)}>Revise</Button>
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

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel Sampling Flow</AlertDialogTitle>
            <AlertDialogDescription>Cancel this sampling flow (version {flow?.version})? It is kept as history, and a new flow can be started afterwards.</AlertDialogDescription>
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
