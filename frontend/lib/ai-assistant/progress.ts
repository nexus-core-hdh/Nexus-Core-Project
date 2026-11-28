// Status line for a running AI request, built ONLY from what the server reported (queue position,
// the model server's own prompt-processing token counts, split-summary steps, tokens written). No
// percentages, time estimates or "understood" claims are invented here: when the prompt has been
// processed, the line says exactly that and that the reply has not started yet.
import type { AiPartStep, AiProgress, AiQueued } from "./client";

const n = (v: number) => v.toLocaleString("en-US");

export interface AiStatus {
  queued?: AiQueued | null;
  progress?: AiProgress | null;
  part?: AiPartStep | null;
}

/** The status sentence for the current state, or "" when there is nothing real to report. */
export function statusText(s: AiStatus, kind: "reply" | "extraction" = "reply"): string {
  const step = s.part;
  const prefix = step && step.stage === "notes" ? `Long document — part ${step.part} of ${step.parts}: ` : "";
  if (s.queued) {
    return `${prefix}Waiting for the AI model — position ${n(s.queued.position)} in the queue.`;
  }
  const p = s.progress;
  if (p?.stage === "generating") return `Writing the ${kind === "extraction" ? "extraction result" : "reply"}: ${n(p.tokens)} tokens so far.`;
  if (p?.stage === "prompt") {
    const reused = p.cached > 0 ? ` (${n(p.cached)} reused from the model's cache)` : "";
    if (p.processed >= p.total) {
      const next = step?.stage === "notes" ? "writing notes for this part" : kind === "extraction" ? "the result is not written yet" : "the reply has not started yet";
      return `${prefix}Prompt processed: ${n(p.total)} tokens${reused} — ${next}.`;
    }
    return `${prefix}Processing the prompt: ${n(p.processed)} of ${n(p.total)} tokens${reused}.`;
  }
  if (step?.stage === "combining") return `Long document — combining the notes of ${step.parts} parts.`;
  if (step?.stage === "notes") return `${prefix}starting.`;
  return "";
}
