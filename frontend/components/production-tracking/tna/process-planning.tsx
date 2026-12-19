"use client";

// Production TNA → Process Details: the two per-row editors of the line-wise planning fields (2026-12-19).
//   DependencyCell   type (FS / SS / FF / SF) and lag per predecessor named in Previous Order No., the AND / OR
//                    condition when there are several, and the parallel group. Stored as rows by the backend
//                    (ProductionTnaDependency), never as a free string.
//   PlanningCell     quantity basis, unit, department, supervisor and team of the process.
// Every value is checked again by the server (production-tna.calc.ts cleanTnaLines + validateGraph).
import { useState } from "react";
import { GitBranch, SlidersHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  DEP_TYPES, DEP_TYPE_LABEL, describeDependencies, syncDependencies, type DepCondition, type DepType, type TnaLine,
} from "@/lib/production-tna/types";
import { TnaLookup, optionLabel } from "./tna-lookup";

const field = "h-8 w-full rounded-md border bg-background px-2 text-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-60";
const trigger = "flex h-7 w-full min-w-0 items-center gap-1 rounded-md border border-transparent px-1.5 text-left text-xs hover:border-border focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/15";

/** Lag / lead days. Keeps the text while typing, so a lead can start with "-"; an unfinished "-" counts as 0. */
function LagInput({ value, disabled, label, onChange }: { value: number; disabled: boolean; label: string; onChange: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input className={cn(field, "text-right tabular-nums")} value={text ?? String(value)} disabled={disabled} inputMode="text" aria-label={label}
      onBlur={() => setText(null)}
      onChange={(e) => {
        const v = e.target.value.replace(/[^\d-]/g, "").replace(/(?!^)-/g, "").slice(0, 5);
        setText(v);
        onChange(v === "" || v === "-" ? 0 : Number(v));
      }} />
  );
}

export function DependencyCell({ row, rowNo, rowCount, readOnly, onChange }: {
  row: TnaLine;
  rowNo: number;
  rowCount: number;
  readOnly: boolean;
  onChange: (patch: Partial<TnaLine>) => void;
}) {
  const deps = syncDependencies(row.previousOrderNo, row.dependencies);
  const condition = row.dependencyCondition ?? "AND";
  const label = describeDependencies(deps, condition);
  const patchDep = (itemNo: number, p: { type?: DepType; lagDays?: number }) =>
    onChange({ dependencies: deps.map((d) => (d.itemNo === itemNo ? { ...d, ...p } : d)) });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={cn(trigger, !deps.length && "text-muted-foreground")} aria-label={`Row ${rowNo} Dependency`} title={label} data-dep-cell>
          <GitBranch className="h-3 w-3 shrink-0 opacity-60" />
          <span className="truncate">{label}</span>
          {row.parallelGroup && <span className="ml-auto shrink-0 rounded bg-violet-100 px-1 text-[10px] font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">∥{row.parallelGroup}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[22rem] p-3" align="start">
        <p className="mb-2 text-xs font-semibold">Row {rowNo} — dependencies</p>
        {!deps.length ? (
          <p className="rounded-md bg-muted/50 px-2 py-2 text-xs text-muted-foreground">
            No predecessor: this process starts on the schedule&apos;s start date. Type the rows it follows in <b>Previous Order No.</b> (e.g. <code>5, 6</code>).
          </p>
        ) : (
          <table className="w-full text-xs" data-dep-editor>
            <thead><tr className="text-left text-[11px] text-muted-foreground"><th className="pb-1 font-medium">Follows row</th><th className="pb-1 font-medium">Type</th><th className="pb-1 font-medium">Lag / lead (days)</th></tr></thead>
            <tbody>
              {deps.map((d) => {
                const bad = d.itemNo < 1 || d.itemNo > rowCount || d.itemNo === rowNo;
                return (
                  <tr key={d.itemNo}>
                    <td className={cn("py-0.5 pr-2 font-medium tabular-nums", bad && "text-destructive")}>{d.itemNo}{bad && " (not a row)"}</td>
                    <td className="py-0.5 pr-2">
                      <select className={field} value={d.type} disabled={readOnly} aria-label={`Row ${rowNo} follows ${d.itemNo}: type`} onChange={(e) => patchDep(d.itemNo, { type: e.target.value as DepType })}>
                        {DEP_TYPES.map((t) => <option key={t} value={t}>{t} — {DEP_TYPE_LABEL[t]}</option>)}
                      </select>
                    </td>
                    <td className="py-0.5">
                      <LagInput value={d.lagDays} disabled={readOnly} label={`Row ${rowNo} follows ${d.itemNo}: lag`} onChange={(v) => patchDep(d.itemNo, { lagDays: v })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {deps.length > 1 && (
          <label className="mt-3 block text-xs">
            <span className="mb-1 block font-medium">Condition</span>
            <select className={field} value={condition} disabled={readOnly} aria-label={`Row ${rowNo} Dependency Condition`} onChange={(e) => onChange({ dependencyCondition: e.target.value as DepCondition })}>
              <option value="AND">AND — waits for every predecessor</option>
              <option value="OR">OR — the first predecessor that allows it</option>
            </select>
          </label>
        )}
        <label className="mt-3 block text-xs">
          <span className="mb-1 block font-medium">Parallel group</span>
          <input className={field} value={row.parallelGroup ?? ""} maxLength={20} disabled={readOnly} placeholder="e.g. A — processes that run side by side" aria-label={`Row ${rowNo} Parallel Group`}
            onChange={(e) => onChange({ parallelGroup: e.target.value || null })} />
        </label>
        <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
          FS starts the working day after the predecessor ends · SS starts with it · FF / SF fix this process&apos;s end. A positive lag waits, a negative one overlaps. Processes in the same parallel group may not follow each other.
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function PlanningCell({ row, rowNo, readOnly, onChange }: {
  row: TnaLine;
  rowNo: number;
  readOnly: boolean;
  onChange: (patch: Partial<TnaLine>) => void;
}) {
  const bits = [
    row.quantityBasis === "manual" ? `Manual qty${row.unitCode ? ` (${row.unitCode})` : ""}` : null,
    row.departmentName ?? row.departmentCode ?? null,
    row.supervisorName ?? null,
    row.teamName ?? row.teamCode ?? null,
  ].filter(Boolean) as string[];
  const label = bits.length ? bits.join(" · ") : "Line qty";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={cn(trigger, !bits.length && "text-muted-foreground")} aria-label={`Row ${rowNo} Planning`} title={label} data-planning-cell>
          <SlidersHorizontal className="h-3 w-3 shrink-0 opacity-60" />
          <span className="truncate">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[22rem] space-y-3 p-3" align="start">
        <p className="text-xs font-semibold">Row {rowNo} — planning</p>
        <label className="block text-xs">
          <span className="mb-1 block font-medium">Planned quantity</span>
          <select className={field} value={row.quantityBasis ?? "allocation"} disabled={readOnly} aria-label={`Row ${rowNo} Quantity Basis`}
            onChange={(e) => onChange({ quantityBasis: e.target.value as TnaLine["quantityBasis"] })}>
            <option value="allocation">The line&apos;s allocated quantity</option>
            <option value="manual">Entered per line (e.g. fabric kg, trims)</option>
          </select>
        </label>
        <div className="text-xs">
          <span className="mb-1 block font-medium">Unit</span>
          <TnaLookup source="line-tna" kind="unit" compact value={row.unitId ?? null} display={optionLabel({ code: row.unitCode, name: row.unitName })} disabled={readOnly}
            ariaLabel={`Row ${rowNo} Unit`} placeholder="The order's unit"
            onChange={(o) => onChange({ unitId: o ? Number(o.id) : null, unitCode: (o?.code as string) ?? null, unitName: (o?.name as string) ?? null })} />
        </div>
        <div className="text-xs">
          <span className="mb-1 block font-medium">Department</span>
          <TnaLookup source="line-tna" kind="department" compact value={row.departmentCardId ?? null} display={optionLabel({ code: row.departmentCode, name: row.departmentName })} disabled={readOnly}
            ariaLabel={`Row ${rowNo} Department`}
            onChange={(o) => onChange({ departmentCardId: o ? String(o.id) : null, departmentCode: (o?.code as string) ?? null, departmentName: (o?.name as string) ?? null })} />
        </div>
        <div className="text-xs">
          <span className="mb-1 block font-medium">Supervisor</span>
          <TnaLookup source="line-tna" kind="employee" compact value={row.supervisorEmployeeId ?? null} display={optionLabel({ code: row.supervisorCode, name: row.supervisorName })} disabled={readOnly}
            ariaLabel={`Row ${rowNo} Supervisor`} placeholder="The line's supervisor"
            onChange={(o) => onChange({ supervisorEmployeeId: o ? String(o.id) : null, supervisorCode: (o?.code as string) ?? null, supervisorName: (o?.name as string) ?? null })} />
        </div>
        <div className="text-xs">
          <span className="mb-1 block font-medium">Team</span>
          <TnaLookup source="line-tna" kind="team" compact value={row.teamId ?? null} display={optionLabel({ code: row.teamCode, name: row.teamName })} disabled={readOnly}
            ariaLabel={`Row ${rowNo} Team`} placeholder="The line's team"
            onChange={(o) => onChange({ teamId: o ? Number(o.id) : null, teamCode: (o?.code as string) ?? null, teamName: (o?.name as string) ?? null })} />
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">Left blank, the supervisor and team come from the line allocation.</p>
      </PopoverContent>
    </Popover>
  );
}
