import type { SheetOverallTone, SheetTone } from './tna-sheet-xlsx';

// Sample Production → TNA Sheet / Gantt Chart (user decision 2026-12-14): how a sample process's own state
// (sample-production.calc.ts: planned / in-progress / completed / blocked, delayed) reads on the TNA layout. Same
// rules as the screen (frontend lib/sample-production/tna.ts).

export interface SampleTnaProcess { state: 'planned' | 'in-progress' | 'completed' | 'blocked'; delayed: boolean; delayDays: number; completion: number; closeReason?: string | null }

export function sampleProcessTone(p: SampleTnaProcess): SheetTone {
  if (p.state === 'completed') return 'completed';
  if (p.state === 'blocked') return 'on-hold';
  if (p.delayed) return 'delayed';
  return p.state === 'in-progress' ? 'in-progress' : 'not-started';
}

/** "Completed (+2 d)", "Delayed 40% (+6 d)", "Blocked — QC failed", "Not Started". */
export function sampleProcessText(p: SampleTnaProcess): string {
  const pct = `${Math.round(p.completion)}%`;
  const base = p.state === 'completed' ? (p.closeReason ? 'Completed (short)' : 'Completed')
    : p.state === 'blocked' ? 'Blocked — QC failed'
      : p.delayed ? `Delayed ${pct}`
        : p.state === 'in-progress' ? `In Progress ${pct}` : 'Not Started';
  return p.delayDays > 0 ? `${base} (+${p.delayDays} d)` : base;
}

export const SAMPLE_OVERALL_LABEL: Record<SheetOverallTone, string> = {
  ready: '✓ Completed', overdue: '⚠ Overdue', 'on-hold': '⛔ Blocked', 'in-progress': '● In Production', 'not-started': '○ Not Started',
};
export function sampleOverall(processes: SampleTnaProcess[]): SheetOverallTone {
  if (processes.length && processes.every((p) => p.state === 'completed')) return 'ready';
  if (processes.some((p) => p.delayed)) return 'overdue';
  if (processes.some((p) => p.state === 'blocked')) return 'on-hold';
  if (processes.some((p) => p.state !== 'planned')) return 'in-progress';
  return 'not-started';
}

/** Column keys of one sample's processes: by process (ProcessCard) or, without one, by name; a process that occurs
 *  twice in the same route (e.g. for two Sample Types) gets "#2", "#3" … so no cell overwrites another. */
export function processKeys(processes: { processId: string | null; name: string }[]): string[] {
  const seen = new Map<string, number>();
  return processes.map((p) => {
    const base = p.processId ?? `name:${p.name}`;
    const k = (seen.get(base) ?? 0) + 1;
    seen.set(base, k);
    return k > 1 ? `${base}#${k}` : base;
  });
}

/** The sheet's process columns across samples, in route order (lowest Item No. first; first appearance breaks ties). */
export function sampleSheetColumns<P extends { itemNo: number; processId: string | null; processCode: string | null; name: string }>(samples: { processes: P[] }[]) {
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
