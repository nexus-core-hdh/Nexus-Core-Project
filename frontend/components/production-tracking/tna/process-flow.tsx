"use client";

// Production TNA → Process Details → Flow view: the template's dependency network drawn from the rows being edited
// (Previous Order No. + the dependency editor). A column per depth (a process sits one column right of its latest
// predecessor), an arrow per dependency labelled with its type and lag, AND / OR on processes with several
// predecessors, parallel groups as a badge, optional processes dashed, rows not In Use faded. Clicking a box selects
// its row in the grid. It is a picture of the template — dates come from the scheduling engine on an order.
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { parsePredecessors, syncDependencies, type TnaLine } from "@/lib/production-tna/types";

const W = 188, H = 58, GX = 72, GY = 18, PAD = 16;

export function ProcessFlow({ rows, selected, onSelect }: { rows: TnaLine[]; selected: number | null; onSelect: (index: number) => void }) {
  const layout = useMemo(() => {
    const n = rows.length;
    const preds = rows.map((r) => (parsePredecessors(r.previousOrderNo) ?? []).filter((p) => p >= 1 && p <= n && p !== 0));
    const level = new Array<number>(n).fill(-1);
    const visiting = new Set<number>();
    let cyclic = false;
    const depth = (i: number): number => {
      if (level[i] >= 0) return level[i];
      if (visiting.has(i)) { cyclic = true; return 0; }
      visiting.add(i);
      const d = preds[i].length ? 1 + Math.max(...preds[i].map((p) => depth(p - 1))) : 0;
      visiting.delete(i);
      level[i] = d;
      return d;
    };
    for (let i = 0; i < n; i++) depth(i);
    const cols = new Map<number, number[]>();
    level.forEach((l, i) => cols.set(l, [...(cols.get(l) ?? []), i]));
    const pos = new Map<number, { x: number; y: number }>();
    let maxRows = 0;
    for (const [l, idx] of cols) {
      idx.forEach((i, k) => pos.set(i, { x: PAD + l * (W + GX), y: PAD + k * (H + GY) }));
      maxRows = Math.max(maxRows, idx.length);
    }
    const width = PAD * 2 + (Math.max(0, ...level) + 1) * (W + GX) - GX;
    const height = PAD * 2 + maxRows * (H + GY);
    const edges = rows.flatMap((r, i) => syncDependencies(r.previousOrderNo, r.dependencies)
      .filter((d) => d.itemNo >= 1 && d.itemNo <= n && d.itemNo !== i + 1)
      .map((d) => ({ from: d.itemNo - 1, to: i, label: `${d.type}${d.lagDays ? (d.lagDays > 0 ? `+${d.lagDays}` : d.lagDays) : ""}` })));
    return { pos, width: Math.max(width, 320), height: Math.max(height, 100), edges, cyclic };
  }, [rows]);

  if (!rows.length) return <p className="rounded-lg border px-3 py-10 text-center text-xs text-muted-foreground">No process rows yet.</p>;
  return (
    <div className="space-y-2" data-process-flow>
      {layout.cyclic && <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">The rows form a circular dependency — it cannot be scheduled until one link is removed.</p>}
      <div className="pt-scroll max-h-[min(60vh,560px)] overflow-auto rounded-lg border bg-muted/20">
        <div className="relative" style={{ width: layout.width, height: layout.height }}>
          <svg className="pointer-events-none absolute inset-0" width={layout.width} height={layout.height} aria-hidden>
            <defs>
              <marker id="tna-flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" className="fill-slate-400" />
              </marker>
            </defs>
            {layout.edges.map((e, k) => {
              const a = layout.pos.get(e.from), b = layout.pos.get(e.to);
              if (!a || !b) return null;
              const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2;
              const back = x2 <= x1;
              // An arrow that passes over other columns runs in the free lane under its row, never behind a box.
              if (!back && x2 - x1 > GX + 1) {
                const lane = Math.min(a.y, b.y) + H + GY / 2;
                return (
                  <g key={k}>
                    <path d={`M${x1},${y1} H${x1 + 14} V${lane} H${x2 - 22} V${y2} H${x2}`} fill="none" strokeWidth={1.5} strokeLinejoin="round" className="stroke-slate-400" markerEnd="url(#tna-flow-arrow)" />
                    <text x={(x1 + x2) / 2} y={lane - 2} textAnchor="middle" className="fill-slate-500 text-[10px] font-medium">{e.label}</text>
                  </g>
                );
              }
              const c = back ? 60 : Math.max(30, (x2 - x1) / 2);
              const d = back
                ? `M${x1},${y1} C${x1 + c},${y1 - 40} ${x2 - c},${y2 - 40} ${x2},${y2}`
                : `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`;
              return (
                <g key={k}>
                  <path d={d} fill="none" strokeWidth={1.5} className={back ? "stroke-destructive" : "stroke-slate-400"} markerEnd="url(#tna-flow-arrow)" />
                  <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 4} textAnchor="middle" className="fill-slate-500 text-[10px] font-medium">{e.label}</text>
                </g>
              );
            })}
          </svg>
          {rows.map((r, i) => {
            const p = layout.pos.get(i)!;
            const deps = syncDependencies(r.previousOrderNo, r.dependencies);
            return (
              <button key={(r as { key?: string }).key ?? i} type="button" onClick={() => onSelect(i)} data-flow-node={i + 1}
                className={cn(
                  "absolute flex flex-col justify-center rounded-lg border bg-card px-2.5 text-left shadow-xs transition-shadow hover:shadow-md",
                  r.mandatory === false && "border-dashed",
                  !r.inUse && "opacity-45",
                  selected === i && "ring-2 ring-primary",
                )}
                style={{ left: p.x, top: p.y, width: W, height: H }}
                title={r.activityExplanation ?? r.processName ?? undefined}>
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <span className="font-semibold tabular-nums text-foreground">#{i + 1}</span>
                  <span className="truncate">{r.durationRule === "fixed" || !r.durationRule ? `${r.durationDays ?? 0} d` : r.durationRule === "line" ? "qty ÷ line" : "qty ÷ capacity"}</span>
                  {deps.length > 1 && <span className="ml-auto rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">{r.dependencyCondition ?? "AND"}</span>}
                  {r.parallelGroup && <span className={cn("rounded bg-violet-100 px-1 text-[10px] font-semibold text-violet-700 dark:bg-violet-950 dark:text-violet-300", deps.length <= 1 && "ml-auto")}>∥{r.parallelGroup}</span>}
                </span>
                <span className="truncate text-xs font-medium">{r.processName ?? r.activityExplanation ?? "Select a process"}</span>
                {r.mandatory === false && <span className="text-[10px] text-muted-foreground">optional</span>}
              </button>
            );
          })}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">Arrows: dependency type and lag (FS+2 = starts 2 working days after the predecessor ends). Dashed = optional process (can be skipped on a line). Click a box to select its row.</p>
    </div>
  );
}
