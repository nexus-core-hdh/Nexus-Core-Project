"use client";

// Production TNA → Process Details grid. Item No = row position; Previous Order No names the row a process follows
// (blank = starts on the TNA Start Date). Moving / deleting rows renumbers the Previous Order Nos that point at the
// moved rows, so every row keeps following the same process. Process = the ERP's process master (MA_Process),
// Sample Type = Style Sample Types, Resource = Resource Cards (MA_Resource). "Actual Duration" is read-only: the
// average actual duration of that process over the Production Orders using this TNA where it is completed.
// Line-wise planning (2026-12-19): Previous Order No. may name several rows ("5, 6"); Dependency = type / lag per
// predecessor + AND / OR + parallel group; Duration Rule (fixed days, qty ÷ process daily capacity, qty ÷ line
// capacity); Planning = quantity basis, unit, department, supervisor, team; Mandatory = may not be skipped on a line.
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { DURATION_RULES, DURATION_RULE_LABEL, syncDependencies, type DurationRule, type RefOption, type TnaLine } from "@/lib/production-tna/types";
import { TnaLookup, optionLabel } from "./tna-lookup";
import { DependencyCell, PlanningCell } from "./process-planning";

export type GridRow = TnaLine & { key: string };

const cellInput = "h-7 w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-xs outline-none transition-colors hover:border-border focus:border-primary focus:bg-background focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed";
const th = "sticky top-0 z-10 border-b bg-muted/70 px-2 py-2 text-[11px] font-semibold leading-tight text-foreground/80 backdrop-blur";

export function ProcessGrid({
  rows, onChange, processes, sampleTypes, lineAverages, readOnly, rowErrors, reorder, selected, onSelect, onMove, onRemove,
}: {
  rows: GridRow[];
  onChange: (index: number, patch: Partial<GridRow>) => void;
  processes: RefOption[];
  sampleTypes: RefOption[];
  lineAverages: Record<string, number | null>;
  readOnly: boolean;
  rowErrors: Map<number, string>;
  reorder: boolean;
  selected: number | null;
  onSelect: (index: number) => void;
  onMove: (index: number, dir: -1 | 1) => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div className="pt-scroll max-h-[min(60vh,560px)] overflow-auto rounded-lg border" data-pt-grid data-tna-grid>
      <table className="w-full min-w-[1840px] border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th className={cn(th, "w-10 text-center")}>#</th>
            <th className={cn(th, "w-20 text-center")}>Previous<br />Order No.</th>
            <th className={cn(th, "w-36 text-left")} title="Type and lag per predecessor, AND / OR, parallel group">Dependency</th>
            <th className={cn(th, "w-28 text-left")}>Sample<br />Type</th>
            <th className={cn(th, "w-32 text-left")}>Sample Type<br />Explanation</th>
            <th className={cn(th, "w-52 text-left")}>Process <span className="text-destructive">*</span></th>
            <th className={cn(th, "w-48 text-left")}>Activity Explanation</th>
            <th className={cn(th, "w-20 text-center")}>Duration<br />(Days)</th>
            <th className={cn(th, "w-20 text-center")} title="Average actual duration over the Production Orders using this TNA where the process is completed">Actual<br />Duration</th>
            <th className={cn(th, "w-36 text-left")}>Duration<br />Rule</th>
            <th className={cn(th, "w-24 text-right")} title="Pieces (or the unit) per working day — used by the Qty ÷ process capacity rule">Daily<br />Capacity</th>
            <th className={cn(th, "w-40 text-left")}>Planning</th>
            <th className={cn(th, "w-20 text-center")} title="A mandatory process cannot be skipped on a production line">Mandatory</th>
            <th className={cn(th, "w-28 text-left")}>Resource</th>
            <th className={cn(th, "w-40 text-left")}>Resource Explanation</th>
            <th className={cn(th, "w-24 text-right")}>Capacity</th>
            <th className={cn(th, "w-40 text-left")}>Explanation</th>
            <th className={cn(th, "w-24 text-left")}>Special<br />Code</th>
            <th className={cn(th, "w-14 text-center")}>In Use</th>
            {!readOnly && <th className={cn(th, "pt-no-print w-16 text-center")}>{reorder ? "Move" : ""}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const err = rowErrors.get(i);
            const avg = r.id != null ? lineAverages[String(r.id)] : null;
            const process = processes.find((p) => Number(p.id) === r.processId);
            return (
              <tr
                key={r.key}
                data-row={i + 1}
                onClick={() => onSelect(i)}
                className={cn(
                  "group [&>td]:border-b [&>td]:px-1 [&>td]:py-0.5",
                  selected === i ? "bg-primary/5" : i % 2 ? "bg-muted/20" : "bg-background",
                  !r.inUse && "text-muted-foreground [&>td]:bg-muted/30",
                  err && "[&>td]:bg-destructive/5",
                )}
                title={err ?? undefined}
              >
                <td className="text-center font-medium tabular-nums">
                  <span className="inline-flex items-center gap-0.5">{reorder && !readOnly && <GripVertical className="h-3 w-3 text-muted-foreground" />}{i + 1}</span>
                </td>
                <td>
                  <input className={cn(cellInput, "text-center tabular-nums")} value={r.previousOrderNo ?? ""} disabled={readOnly} inputMode="numeric"
                    aria-label={`Row ${i + 1} Previous Order No.`} onChange={(e) => {
                      const text = e.target.value.replace(/[^\d,\s]/g, "").slice(0, 100) || null;
                      onChange(i, { previousOrderNo: text, dependencies: syncDependencies(text, r.dependencies) });
                    }} />
                </td>
                <td><DependencyCell row={r} rowNo={i + 1} rowCount={rows.length} readOnly={readOnly} onChange={(patch) => onChange(i, patch)} /></td>
                <td>
                  <select className={cn(cellInput, "pr-0")} value={r.sampleTypeId ?? ""} disabled={readOnly} aria-label={`Row ${i + 1} Sample Type`}
                    onChange={(e) => {
                      const st = sampleTypes.find((s) => String(s.id) === e.target.value);
                      onChange(i, { sampleTypeId: st ? String(st.id) : null, sampleTypeCode: (st?.code as string) ?? null, sampleTypeName: (st?.name as string) ?? null });
                    }}>
                    <option value="">—</option>
                    {sampleTypes.map((s) => <option key={String(s.id)} value={String(s.id)}>{String(s.code ?? s.name)}</option>)}
                    {r.sampleTypeId && !sampleTypes.some((s) => String(s.id) === r.sampleTypeId) && <option value={r.sampleTypeId}>{r.sampleTypeCode ?? r.sampleTypeName ?? "(inactive)"}</option>}
                  </select>
                </td>
                <td className="truncate px-1.5 text-muted-foreground" title={r.sampleTypeName ?? undefined}>{r.sampleTypeName ?? ""}</td>
                <td>
                  <select
                    className={cn(cellInput, "pr-0", !r.processId && "text-muted-foreground", err?.includes("Process") && "border-destructive")}
                    value={r.processId ?? ""} disabled={readOnly} aria-label={`Row ${i + 1} Process`} aria-invalid={!r.processId || undefined}
                    onChange={(e) => {
                      const p = processes.find((x) => String(x.id) === e.target.value);
                      const name = (p?.name as string) ?? null;
                      // Activity Explanation follows the process until the user writes their own.
                      const keepActivity = r.activityExplanation && r.activityExplanation !== r.processName;
                      onChange(i, { processId: p ? Number(p.id) : null, processCode: (p?.code as string) ?? null, processName: name, ...(keepActivity ? {} : { activityExplanation: name }) });
                    }}>
                    <option value="">Select process…</option>
                    {processes.map((p) => <option key={String(p.id)} value={String(p.id)}>{optionLabel(p)}</option>)}
                    {r.processId && !process && <option value={r.processId}>{optionLabel({ code: r.processCode, name: r.processName }) || `Process ${r.processId}`}</option>}
                  </select>
                </td>
                <td>
                  <input className={cellInput} value={r.activityExplanation ?? ""} maxLength={200} disabled={readOnly} aria-label={`Row ${i + 1} Activity Explanation`}
                    onChange={(e) => onChange(i, { activityExplanation: e.target.value || null })} />
                </td>
                <td>
                  <input className={cn(cellInput, "text-center tabular-nums")} value={r.durationDays ?? ""} disabled={readOnly} inputMode="numeric" aria-label={`Row ${i + 1} Duration (Days)`}
                    onChange={(e) => { const v = e.target.value.replace(/[^\d]/g, "").slice(0, 4); onChange(i, { durationDays: v === "" ? null : Number(v) }); }} />
                </td>
                <td className="text-center tabular-nums text-muted-foreground" data-actual-duration>{avg == null ? "—" : avg}</td>
                <td>
                  <select className={cn(cellInput, "pr-0")} value={r.durationRule ?? "fixed"} disabled={readOnly} aria-label={`Row ${i + 1} Duration Rule`}
                    onChange={(e) => onChange(i, { durationRule: e.target.value as DurationRule })}>
                    {DURATION_RULES.map((d) => <option key={d} value={d}>{DURATION_RULE_LABEL[d]}</option>)}
                  </select>
                </td>
                <td>
                  <input className={cn(cellInput, "text-right tabular-nums", r.durationRule === "quantity" && !(Number(r.dailyCapacity) > 0) && "border-amber-400")}
                    value={r.dailyCapacity ?? ""} disabled={readOnly} inputMode="decimal" aria-label={`Row ${i + 1} Daily Capacity`}
                    placeholder={r.durationRule === "line" ? "line" : ""}
                    onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ""); onChange(i, { dailyCapacity: v === "" ? null : (v as unknown as number) }); }} />
                </td>
                <td><PlanningCell row={r} rowNo={i + 1} readOnly={readOnly} onChange={(patch) => onChange(i, patch)} /></td>
                <td className="text-center">
                  <Checkbox checked={r.mandatory !== false} disabled={readOnly} aria-label={`Row ${i + 1} Mandatory`} onCheckedChange={(v) => onChange(i, { mandatory: v === true })} />
                </td>
                <td>
                  <TnaLookup kind="resource" compact value={r.resourceId} display={r.resourceCode ?? ""} disabled={readOnly} ariaLabel={`Row ${i + 1} Resource`}
                    onChange={(o) => onChange(i, { resourceId: o ? Number(o.id) : null, resourceCode: (o?.code as string) ?? null, resourceName: (o?.name as string) ?? null })} />
                </td>
                <td className="truncate px-1.5" title={r.resourceName ?? undefined}>{r.resourceName ?? ""}</td>
                <td>
                  <input className={cn(cellInput, "text-right tabular-nums")} value={r.capacity ?? ""} disabled={readOnly} inputMode="decimal" aria-label={`Row ${i + 1} Capacity`}
                    onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ""); onChange(i, { capacity: v === "" ? null : (v as unknown as number) }); }} />
                </td>
                <td>
                  <input className={cellInput} value={r.explanation ?? ""} maxLength={500} disabled={readOnly} aria-label={`Row ${i + 1} Explanation`}
                    onChange={(e) => onChange(i, { explanation: e.target.value || null })} />
                </td>
                <td>
                  <input className={cellInput} value={r.specialCode ?? ""} maxLength={50} disabled={readOnly} aria-label={`Row ${i + 1} Special Code`}
                    onChange={(e) => onChange(i, { specialCode: e.target.value || null })} />
                </td>
                <td className="text-center">
                  <Checkbox checked={r.inUse} disabled={readOnly} aria-label={`Row ${i + 1} In Use`} onCheckedChange={(v) => onChange(i, { inUse: v === true })} />
                </td>
                {!readOnly && (
                  <td className="pt-no-print text-center">
                    {reorder ? (
                      <span className="inline-flex">
                        <button type="button" className="rounded p-1 hover:bg-muted disabled:opacity-30" disabled={i === 0} aria-label={`Move row ${i + 1} up`} onClick={(e) => { e.stopPropagation(); onMove(i, -1); }}><ArrowUp className="h-3.5 w-3.5" /></button>
                        <button type="button" className="rounded p-1 hover:bg-muted disabled:opacity-30" disabled={i === rows.length - 1} aria-label={`Move row ${i + 1} down`} onClick={(e) => { e.stopPropagation(); onMove(i, 1); }}><ArrowDown className="h-3.5 w-3.5" /></button>
                      </span>
                    ) : (
                      <button type="button" className="rounded p-1 text-muted-foreground opacity-60 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100" aria-label={`Delete row ${i + 1}`}
                        onClick={(e) => { e.stopPropagation(); onRemove(i); }}><Trash2 className="h-3.5 w-3.5" /></button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
          {!rows.length && (
            <tr><td colSpan={20} className="px-3 py-10 text-center text-xs text-muted-foreground">No process rows yet — use <b>Add Row</b> or <b>Copy From Template</b>.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
