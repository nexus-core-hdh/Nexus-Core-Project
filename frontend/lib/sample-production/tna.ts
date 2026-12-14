// Sample Production → TNA Sheet / Gantt Chart (user decision 2026-12-14): how a sample process's own state
// (planned / in-progress / completed / blocked, delayed — from the server) reads on the TNA layout. The same rules as
// the Excel (backend plm/sample-tna.calc.ts); the tones reuse Production TNA's palette.
import type { TnaStatus } from "@/lib/production-tna/types";
import type { TnaProcess } from "./api";

export type SampleOverall = "ready" | "overdue" | "on-hold" | "in-progress" | "not-started";

export function sampleProcessTone(p: Pick<TnaProcess, "state" | "delayed">): TnaStatus {
  if (p.state === "completed") return "completed";
  if (p.state === "blocked") return "on-hold";
  if (p.delayed) return "delayed";
  return p.state === "in-progress" ? "in-progress" : "not-started";
}

/** "Completed (+2 d)", "Delayed 40% (+6 d)", "Blocked — QC failed", "Not Started". */
export function sampleProcessText(p: Pick<TnaProcess, "state" | "delayed" | "delayDays" | "completion" | "closeReason">): string {
  const pct = `${Math.round(p.completion)}%`;
  const base = p.state === "completed" ? (p.closeReason ? "Completed (short)" : "Completed")
    : p.state === "blocked" ? "Blocked — QC failed"
      : p.delayed ? `Delayed ${pct}`
        : p.state === "in-progress" ? `In Progress ${pct}` : "Not Started";
  return p.delayDays > 0 ? `${base} (+${p.delayDays} d)` : base;
}

export const SAMPLE_OVERALL_LABEL: Record<SampleOverall, string> = {
  ready: "✓ Completed", overdue: "⚠ Overdue", "on-hold": "⛔ Blocked", "in-progress": "● In Production", "not-started": "○ Not Started",
};
export const SAMPLE_OVERALL_TONE: Record<SampleOverall, TnaStatus> = {
  ready: "completed", overdue: "delayed", "on-hold": "on-hold", "in-progress": "in-progress", "not-started": "not-started",
};
export function sampleOverall(processes: Pick<TnaProcess, "state" | "delayed">[]): SampleOverall {
  if (processes.length && processes.every((p) => p.state === "completed")) return "ready";
  if (processes.some((p) => p.delayed)) return "overdue";
  if (processes.some((p) => p.state === "blocked")) return "on-hold";
  if (processes.some((p) => p.state !== "planned")) return "in-progress";
  return "not-started";
}

/** Column keys of one sample's processes: by process or, without one, by name; a repeat in the same route gets "#2" … */
export function processKeys(processes: Pick<TnaProcess, "processId" | "name">[]): string[] {
  const seen = new Map<string, number>();
  return processes.map((p) => {
    const base = p.processId ?? `name:${p.name}`;
    const k = (seen.get(base) ?? 0) + 1;
    seen.set(base, k);
    return k > 1 ? `${base}#${k}` : base;
  });
}

/** The sheet's process columns across samples, in route order (lowest Item No. first; first appearance breaks ties). */
export function sampleSheetColumns(samples: { processes: Pick<TnaProcess, "itemNo" | "processId" | "processCode" | "name">[] }[]) {
  const seen = new Map<string, { key: string; title: string; rank: number; first: number }>();
  let n = 0;
  for (const s of samples) {
    const keys = processKeys(s.processes);
    s.processes.forEach((p, i) => {
      const key = keys[i];
      const cur = seen.get(key);
      const occurrence = key.includes("#") ? ` (${key.split("#")[1]})` : "";
      if (!cur) seen.set(key, { key, title: `${p.processCode ? `${p.processCode} — ` : ""}${p.name}${occurrence}`, rank: p.itemNo, first: n++ });
      else cur.rank = Math.min(cur.rank, p.itemNo);
    });
  }
  return [...seen.values()].sort((a, b) => a.rank - b.rank || a.first - b.first).map(({ key, title }) => ({ key, title }));
}
