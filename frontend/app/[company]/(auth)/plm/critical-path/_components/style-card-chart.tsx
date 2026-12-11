"use client";

// PLM → Critical Path Chart → Style Card Chart (2026-12-02): Style Cards (one row per active Sampling Flow) ×
// processes, filled from GET plm/critical-path-chart — the SAVED Sampling Flow schedule, read-only. Filters,
// sorting and density only change what is shown; the one write is Start = the Sampling Flow's existing
// "Request Task" for the selected task (confirmed first). Close closes this workspace tab.
//
// Layout: identification columns frozen on the left (sticky), process headers horizontal and wrapping,
// sticky header row, rows windowed (only the rows in view are rendered) so large schedules scroll smoothly.
// Every column (identification and process) is resizable like Excel: drag a header's right edge, double-click
// it to reset. Widths use the shared useGridColumns hook (session right away, the user's settings debounced).
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StoredImage } from "@/components/legacy-erp/stored-image";
import { useWorkspaceTabContext } from "@/components/layout/workspace/workspace-tab-context";
import { useWorkspaceStore } from "@/lib/store/workspace-store";
import { plmApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { type GridColumnDef, useGridColumns } from "@/hooks/use-grid-columns";
import {
  type ChartData, type ChartProcess, type ChartRow, type ChartSort, type ChartTask, type StatusFilter,
  STATUS_FILTERS, STATUS_LABEL, SORTS, filterRows, localToday, parseChartDate, rowStyleCode, rowStyleName,
  sortRows, taskTiming, visibleProcesses,
} from "@/lib/plm/critical-path-chart";
import { toast } from "sonner";
import {
  AlertTriangle, CheckCircle2, Circle, CircleDot, FileSpreadsheet, FileText, Flame, ImageOff, Loader2, Play, RefreshCw, Rows3, Search, Ticket, XCircle,
} from "lucide-react";

export const CRITICAL_PATH_PATH = "/plm/critical-path";

type Density = "comfortable" | "compact";
const LAYOUT: Record<Density, { rowH: number; procW: number; picH: number }> = {
  comfortable: { rowH: 104, procW: 156, picH: 80 },
  compact: { rowH: 64, procW: 120, picH: 48 },
};
const OVERSCAN = 6;
const COL_OVERSCAN = 2;

/** Column widths (useGridColumns): the identification columns by key, the processes as `dyn:proc:<key>` —
 *  "dyn:" keys are declared only once the chart has loaded, and the hook keeps their saved widths meanwhile. */
const CHART_GRID_KEY = "plmCriticalPathChart";
const procKey = (key: string) => `dyn:proc:${key}`;
const MIN_ID_WIDTH = 72;
const MIN_PROC_WIDTH = 80;

/** One process column in view, with its width. */
interface ProcCol { p: ChartProcess; w: number }

/** The resize handle on a header's right edge. */
function ResizeHandle({ colKey, label, onResizeStart, onReset }: {
  colKey: string; label: string; onResizeStart: (key: string) => (e: React.MouseEvent) => void; onReset: (key: string) => void;
}) {
  return (
    <div aria-hidden data-resize={colKey} title={`Drag to resize ${label} · double-click to reset width`}
      className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize select-none hover:bg-primary/30"
      onMouseDown={onResizeStart(colKey)} onDoubleClick={() => onReset(colKey)} onClick={(e) => e.stopPropagation()} />
  );
}

interface IdColumn { key: string; label: string; width: number; render: (r: ChartRow, picH: number) => React.ReactNode }
const ID_COLUMNS: IdColumn[] = [
  { key: "code", label: "Style Code", width: 136, render: (r) => (
    <div className="min-w-0">
      <div className="truncate font-medium" title={rowStyleCode(r)}>{rowStyleCode(r)}</div>
      {r.colorway && <div className="truncate text-[11px] font-medium text-cyan-800 dark:text-cyan-300" data-row-colorway title={`Colorway ${r.colorway.name}`}>Colorway: {r.colorway.name}</div>}
      {r.sampleTypes.length > 0 && <div className="truncate text-[11px] text-muted-foreground" title={r.sampleTypes.join(", ")}>{r.sampleTypes.join(", ")}</div>}
      {r.styleCard && <div className="truncate text-[11px] text-muted-foreground" title={`Sample Card ${r.sampleCard.sampleNumber}`}>{r.sampleCard.sampleNumber}</div>}
    </div>
  ) },
  { key: "name", label: "Style Name", width: 152, render: (r) => <div className="line-clamp-3 break-words" title={rowStyleName(r)}>{rowStyleName(r)}</div> },
  { key: "department", label: "Style Department", width: 124, render: (r) => <div className="line-clamp-2" title={r.department ? `${r.department.code} — ${r.department.name}` : undefined}>{r.department?.name ?? <span className="text-muted-foreground">—</span>}</div> },
  { key: "picture", label: "Style Picture", width: 96, render: (r, picH) => (
    <div className="flex items-center justify-center overflow-hidden rounded border bg-background" style={{ height: picH, width: 80 }}>
      <StoredImage url={r.picture?.url} alt={r.picture?.name || rowStyleName(r)} className="h-full w-full object-contain" placeholder={<ImageOff className="h-4 w-4 text-muted-foreground" aria-label="No picture" />} />
    </div>
  ) },
  { key: "customerStyle", label: "Customer Style", width: 116, render: (r) => <div className="line-clamp-3 break-words" title={r.customerStyle ?? undefined}>{r.customerStyle ?? <span className="text-muted-foreground">—</span>}</div> },
  { key: "explanation", label: "Explanation", width: 176, render: (r) => <div className="line-clamp-3 break-words text-muted-foreground" title={r.explanation ?? undefined}>{r.explanation ?? "—"}</div> },
];

// ── one schedule date ──
function DateLine({ label, value, field }: { label: string; value: unknown; field: string }) {
  const d = parseChartDate(value);
  if (d.kind === "missing") return null;
  if (d.kind === "invalid") {
    return (
      <div className="flex items-center gap-1 text-destructive" data-invalid-date={field} title={`${field}: "${d.raw}" is not a valid date`}>
        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden /> <span>{label} invalid date</span>
      </div>
    );
  }
  return <div className="whitespace-nowrap" data-date={field}><span className="text-muted-foreground">{label}</span> {d.text}</div>;
}

const STATUS_STYLE: Record<string, string> = {
  planned: "border-slate-300 bg-slate-50 text-slate-800 dark:border-slate-600 dark:bg-slate-900/60 dark:text-slate-200",
  started: "border-sky-400 bg-sky-50 text-sky-950 dark:border-sky-600 dark:bg-sky-950/50 dark:text-sky-100",
  completed: "border-emerald-400 bg-emerald-50 text-emerald-950 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-100",
};
const STATUS_ICON: Record<string, typeof Circle> = { planned: Circle, started: CircleDot, completed: CheckCircle2 };
const TIMING_STYLE: Record<string, string> = {
  overdue: "text-rose-700 dark:text-rose-300 font-semibold",
  late: "text-amber-700 dark:text-amber-300 font-semibold",
  early: "text-emerald-700 dark:text-emerald-300",
  "on-time": "text-emerald-700 dark:text-emerald-300",
};

function taskTooltip(row: ChartRow, process: ChartProcess, t: ChartTask, today: string) {
  const show = (v: unknown) => { const d = parseChartDate(v); return d.kind === "ok" ? d.text : d.kind === "missing" ? "—" : `invalid ("${d.raw}")`; };
  const timing = taskTiming(t, today);
  return [
    `${process.name} — Item ${t.itemNo}${t.previousItemNo != null ? ` (after Item ${t.previousItemNo})` : ""}`,
    `${rowStyleCode(row)} · ${row.sampleCard.sampleNumber}${row.colorway ? ` · Colorway ${row.colorway.name}` : ""}`,
    `Status: ${STATUS_LABEL[t.status] ?? t.status}${t.mandatory ? " · mandatory" : ""}`,
    `Planned: ${show(t.plannedStart)} → ${show(t.plannedEnd)} (${t.duration} d)`,
    `Actual: ${show(t.actualStart)} → ${show(t.actualEnd)}`,
    timing ? timing.detail : null,
    t.critical ? "On the critical path (the chain that sets the Delivery Date)" : null,
    t.plmTask ? `PLM Task ${t.plmTask.taskNumber} (${t.plmTask.status})` : "No PLM Task requested yet",
    t.explanation ? `Explanation: ${t.explanation}` : null,
  ].filter(Boolean).join("\n");
}

const TaskChip = memo(function TaskChip({ row, process, task, today, density, selected, onSelect }: {
  row: ChartRow; process: ChartProcess; task: ChartTask; today: string; density: Density; selected: boolean;
  onSelect: (flowId: string, taskId: string) => void;
}) {
  const timing = taskTiming(task, today);
  const Icon = STATUS_ICON[task.status] ?? Circle;
  const start = parseChartDate(task.plannedStart);
  const end = parseChartDate(task.plannedEnd);
  const sameDay = start.kind === "ok" && end.kind === "ok" && start.iso === end.iso;
  return (
    <button
      type="button"
      onClick={() => onSelect(row.flowId, task.id)}
      aria-pressed={selected}
      title={taskTooltip(row, process, task, today)}
      data-task={task.id} data-status={task.status} data-timing={timing?.kind ?? ""} data-critical={task.critical ? "1" : "0"}
      className={cn(
        "relative w-full rounded border px-1.5 py-1 text-left text-[11px] leading-[1.35] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring",
        STATUS_STYLE[task.status] ?? STATUS_STYLE.planned,
        timing?.kind === "overdue" && "border-rose-500 dark:border-rose-500",
        task.critical && "border-l-4 border-l-amber-500",
        selected && "ring-2 ring-primary",
      )}
    >
      <div className="flex items-center gap-1 font-medium">
        <Icon className="h-3 w-3 shrink-0" aria-hidden />
        <span className="truncate">{STATUS_LABEL[task.status] ?? task.status}</span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {task.critical && <Flame className="h-3 w-3 text-amber-600" aria-label="Critical path" />}
          {task.plmTask && <Ticket className="h-3 w-3 text-muted-foreground" aria-label={`PLM Task ${task.plmTask.taskNumber}`} />}
        </span>
      </div>
      <DateLine label={density === "compact" ? "" : "Plan"} value={task.plannedStart} field="Planned Start" />
      {density === "comfortable" && !sameDay && <DateLine label="Due" value={task.plannedEnd} field="Planned End" />}
      {density === "comfortable" && <DateLine label={task.actualEnd ? "Done" : "Act"} value={task.actualEnd ?? task.actualStart} field={task.actualEnd ? "Actual End" : "Actual Start"} />}
      {timing && <div className={cn("whitespace-nowrap", TIMING_STYLE[timing.kind])} data-variance>{timing.label}</div>}
    </button>
  );
});

/** Columns are windowed too: only the process cells in view (± a few) are rendered, with a spacer cell either side. */
const ChartRowView = memo(function ChartRowView({ row, idCols, frozen, offsets, cols, padL, padR, layout, density, today, selectedTaskId, onSelect }: {
  row: ChartRow; idCols: IdColumn[]; frozen: number; offsets: number[]; cols: ProcCol[]; padL: number; padR: number;
  layout: { rowH: number; procW: number; picH: number }; density: Density; today: string; selectedTaskId: string | null;
  onSelect: (flowId: string, taskId: string) => void;
}) {
  return (
    <tr data-row={row.flowId} style={{ height: layout.rowH }} className="bg-background">
      {idCols.map((c, i) => (
        <td key={c.key} data-col={c.key}
          className={cn("border-b border-r px-2 py-1 align-middle text-xs", i < frozen && "sticky z-10 bg-background", i === frozen - 1 && "shadow-[2px_0_0_0_var(--border)]")}
          style={{ width: c.width, minWidth: c.width, maxWidth: c.width, left: i < frozen ? offsets[i] : undefined, height: layout.rowH }}>
          <div className="overflow-hidden" style={{ maxHeight: layout.rowH - 8 }}>{c.render(row, layout.picH)}</div>
        </td>
      ))}
      {padL > 0 && <td aria-hidden className="border-b p-0" style={{ width: padL }} />}
      {cols.map(({ p, w }) => {
        const tasks = row.cells[p.key];
        return (
          <td key={p.key} data-cell={p.key} className="border-b border-r p-1 align-top" style={{ width: w, minWidth: w, maxWidth: w }}>
            {tasks?.length ? (
              <div className="flex flex-col gap-1 overflow-y-auto" style={{ maxHeight: layout.rowH - 8 }}>
                {tasks.map((t) => <TaskChip key={t.id} row={row} process={p} task={t} today={today} density={density} selected={selectedTaskId === t.id} onSelect={onSelect} />)}
              </div>
            ) : null}
          </td>
        );
      })}
      {padR > 0 && <td aria-hidden className="border-b p-0" style={{ width: padR }} />}
    </tr>
  );
});

function Legend() {
  const item = (swatch: React.ReactNode, label: string, hint: string) => (
    <span className="flex items-center gap-1.5" title={hint}>{swatch}<span>{label}</span></span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground" data-chart-legend>
      {item(<span className={cn("inline-flex h-3.5 w-5 items-center justify-center rounded border", STATUS_STYLE.planned)}><Circle className="h-2.5 w-2.5" /></span>, "Planned", "Not started yet")}
      {item(<span className={cn("inline-flex h-3.5 w-5 items-center justify-center rounded border", STATUS_STYLE.started)}><CircleDot className="h-2.5 w-2.5" /></span>, "Started", "Started (Next Step), not finished")}
      {item(<span className={cn("inline-flex h-3.5 w-5 items-center justify-center rounded border", STATUS_STYLE.completed)}><CheckCircle2 className="h-2.5 w-2.5" /></span>, "Completed", "Finished")}
      {item(<span className="inline-block h-3.5 w-5 rounded border border-rose-500 bg-background" />, "Overdue (+d)", "Not finished and today is after the planned end: days past it")}
      {item(<span className="font-semibold text-amber-700 dark:text-amber-300">+d</span>, "Finished late", "Actual end − planned end, when positive")}
      {item(<span className="text-emerald-700 dark:text-emerald-300">−d</span>, "Finished early", "Actual end − planned end, when negative")}
      {item(<span className="inline-flex h-3.5 w-5 items-center justify-center rounded border border-l-4 border-l-amber-500"><Flame className="h-2.5 w-2.5 text-amber-600" /></span>, "Critical path", "On the Previous Order No chain that ends at the latest planned end (sets the Delivery Date)")}
      {item(<Ticket className="h-3.5 w-3.5" />, "PLM Task requested", "A PLM Task was raised for this task (Request Task / Start)")}
    </div>
  );
}

/** The scrolling schedule. Scrolling re-renders only this component; rows AND process columns are windowed
 *  (fixed row height; each process column's own width), so a large chart mounts only what is in view. */
const ChartGrid = memo(function ChartGrid({ rows, columns, procWidths, idCols, offsets, density, today, selected, onSelect, resetToken, onResizeStart, onResetWidth }: {
  rows: ChartRow[]; columns: ChartProcess[]; procWidths: number[]; idCols: IdColumn[]; offsets: number[]; density: Density; today: string;
  selected: { flowId: string; taskId: string } | null; onSelect: (flowId: string, taskId: string) => void; resetToken: number;
  onResizeStart: (key: string) => (e: React.MouseEvent) => void; onResetWidth: (key: string) => void;
}) {
  const layout = LAYOUT[density];
  const scrollRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLTableSectionElement>(null);
  const [view, setView] = useState({ top: 0, left: 0, height: 600, width: 1200, head: 72 });
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setView((v) => {
      const next = { top: el.scrollTop, left: el.scrollLeft, height: el.clientHeight, width: el.clientWidth, head: headRef.current?.offsetHeight ?? v.head };
      return next.top === v.top && next.left === v.left && next.height === v.height && next.width === v.width && next.head === v.head ? v : next;
    });
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  useEffect(() => { if (resetToken) scrollRef.current?.scrollTo({ left: 0, top: 0 }); }, [resetToken]);
  const frozenAll = idCols.reduce((s, c) => s + c.width, 0);
  // Narrow screens: freeze only Style Code + Style Name, so the schedule keeps room to scroll.
  const frozen = view.width >= frozenAll + layout.procW * 2 ? idCols.length : Math.min(2, idCols.length);
  const frozenW = idCols.slice(0, frozen).reduce((s, c) => s + c.width, 0);
  // Rows in view (± OVERSCAN).
  const first = Math.max(0, Math.floor(Math.max(0, view.top - view.head) / layout.rowH) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil(Math.max(0, view.top + view.height - view.head) / layout.rowH) + OVERSCAN);
  const windowRows = rows.slice(first, last);
  // Process columns in view (± COL_OVERSCAN): column i spans [frozenAll + starts[i], frozenAll + starts[i+1]) in
  // content coordinates; the visible strip is [scrollLeft + frozen width, scrollLeft + client width).
  const starts = useMemo(() => procWidths.reduce<number[]>((acc, w) => { acc.push(acc[acc.length - 1] + w); return acc; }, [0]), [procWidths]);
  const procTotal = starts[starts.length - 1];
  const fromX = view.left + frozenW - frozenAll;
  const toX = view.left + view.width - frozenAll;
  let inFirst = 0;
  while (inFirst < columns.length && starts[inFirst + 1] <= fromX) inFirst++;
  let inEnd = inFirst;
  while (inEnd < columns.length && starts[inEnd] < toX) inEnd++;
  const colFirst = Math.max(0, inFirst - COL_OVERSCAN);
  const colLast = Math.min(columns.length, Math.max(colFirst, inEnd + COL_OVERSCAN));
  const cols: ProcCol[] = columns.slice(colFirst, colLast).map((p, i) => ({ p, w: procWidths[colFirst + i] }));
  const padL = starts[colFirst];
  const padR = procTotal - starts[colLast];
  const span = idCols.length + cols.length + (padL > 0 ? 1 : 0) + (padR > 0 ? 1 : 0);
  return (
    <div ref={scrollRef} onScroll={measure} className="h-full overflow-auto" data-chart-scroll tabIndex={0} aria-label="Style Card schedule">
      <table className="border-separate border-spacing-0 text-xs" style={{ width: frozenAll + procTotal, tableLayout: "fixed" }}>
        <thead ref={headRef} className="sticky top-0 z-30">
          <tr>
            {idCols.map((c, i) => (
              <th key={c.key} scope="col" data-col={c.key} data-frozen={i < frozen ? "1" : "0"}
                className={cn("border-b border-r bg-muted px-2 py-2 text-left align-bottom text-[11px] font-semibold", i < frozen ? "sticky z-40" : "relative", i === frozen - 1 && "shadow-[2px_0_0_0_var(--border)]")}
                style={{ width: c.width, minWidth: c.width, maxWidth: c.width, left: i < frozen ? offsets[i] : undefined }}>
                <span className="block truncate" title={c.label}>{c.label}</span>
                <ResizeHandle colKey={c.key} label={c.label} onResizeStart={onResizeStart} onReset={onResetWidth} />
              </th>
            ))}
            {padL > 0 && <th aria-hidden className="border-b bg-muted p-0" style={{ width: padL }} />}
            {cols.map(({ p, w }) => (
              <th key={p.key} scope="col" data-process={p.key} title={p.code ? `${p.code} — ${p.name}` : p.name}
                className="relative border-b border-r bg-muted px-2 py-2 text-left align-bottom text-[11px] font-semibold"
                style={{ width: w, minWidth: w, maxWidth: w }}>
                <span className="line-clamp-3 break-words leading-tight">{p.name}</span>
                <ResizeHandle colKey={procKey(p.key)} label={p.name} onResizeStart={onResizeStart} onReset={onResetWidth} />
              </th>
            ))}
            {padR > 0 && <th aria-hidden className="border-b bg-muted p-0" style={{ width: padR }} />}
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr aria-hidden style={{ height: first * layout.rowH }}><td colSpan={span} /></tr>}
          {windowRows.map((r) => (
            <ChartRowView key={r.flowId} row={r} idCols={idCols} frozen={frozen} offsets={offsets} cols={cols} padL={padL} padR={padR} layout={layout} density={density}
              today={today} selectedTaskId={selected?.flowId === r.flowId ? selected.taskId : null} onSelect={onSelect} />
          ))}
          {last < rows.length && <tr aria-hidden style={{ height: (rows.length - last) * layout.rowH }}><td colSpan={span} /></tr>}
        </tbody>
      </table>
    </div>
  );
});

export function StyleCardChart() {
  const tabCtx = useWorkspaceTabContext();
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: ChartData | null; error?: string }>({ status: "loading", data: null });
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [department, setDepartment] = useState("all");
  const [process, setProcess] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<ChartSort>("start");
  const [density, setDensity] = useState<Density>("comfortable");
  const [selected, setSelected] = useState<{ flowId: string; taskId: string } | null>(null);
  const [confirmStart, setConfirmStart] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [today, setToday] = useState(localToday);
  const loadSeq = useRef(0);
  const [resetToken, setResetToken] = useState(0);
  const [exporting, setExporting] = useState<"xlsx" | "pdf" | null>(null);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setState((s) => ({ ...s, status: "loading", error: undefined }));
    setToday(localToday());
    try {
      const r = (await plmApi.criticalPath.chart()) as ChartData;
      if (seq !== loadSeq.current) return;
      setState({ status: "ready", data: { available: r?.available !== false, message: r?.message ?? null, processes: r?.processes ?? [], rows: r?.rows ?? [], truncated: !!r?.truncated } });
    } catch (e: any) {
      if (seq !== loadSeq.current) return;
      setState((s) => ({ status: "error", data: s.data, error: e?.message || "Request failed" }));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const data = state.data;
  const allRows = data?.rows ?? [];
  const processes = data?.processes ?? [];
  const columns = useMemo(() => visibleProcesses(processes, process), [processes, process]);
  const rows = useMemo(
    () => sortRows(filterRows(allRows, { search: deferredSearch, department, process, status }, columns, today), sort),
    [allRows, deferredSearch, department, process, status, columns, today, sort],
  );
  const departments = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of allRows) if (r.department) m.set(r.department.code, r.department.name);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [allRows]);
  // A chosen filter value that no longer exists (after a refresh) falls back to "all".
  useEffect(() => { if (process !== "all" && data && !processes.some((p) => p.key === process)) setProcess("all"); }, [processes, process, data]);
  useEffect(() => { if (department !== "all" && data && !departments.some(([c]) => c === department)) setDepartment("all"); }, [departments, department, data]);

  // Identification columns: Customer Style / Explanation only when some row has one.
  const shownIdCols = useMemo(() => ID_COLUMNS.filter((c) => (c.key === "customerStyle" ? allRows.some((r) => r.customerStyle) : c.key === "explanation" ? allRows.some((r) => r.explanation) : true)), [allRows]);

  // Column widths (drag a header's right edge; double-click resets). A process column's default follows the
  // density (Comfortable / Compact) until the user resizes it.
  const procDefault = LAYOUT[density].procW;
  const gridDefs = useMemo<GridColumnDef<string>[]>(() => [
    ...ID_COLUMNS.map((c) => ({ key: c.key, label: c.label, defaultWidth: c.width, minWidth: c.key === "picture" ? 88 : MIN_ID_WIDTH })),
    ...processes.map((p) => ({ key: procKey(p.key), label: p.name, defaultWidth: procDefault, minWidth: MIN_PROC_WIDTH })),
  ], [processes, procDefault]);
  const grid = useGridColumns<string>({ storageKey: CHART_GRID_KEY, columns: gridDefs });
  const getWidth = grid.getWidth;
  const idCols = useMemo(() => shownIdCols.map((c) => ({ ...c, width: getWidth(c.key) })), [shownIdCols, getWidth]);
  const procWidths = useMemo(() => columns.map((p) => getWidth(procKey(p.key))), [columns, getWidth]);
  const offsets = useMemo(() => idCols.reduce<number[]>((acc, c, i) => [...acc, i === 0 ? 0 : acc[i - 1] + idCols[i - 1].width], []), [idCols]);
  // A changed width is kept for this session at once and saved to the user's settings shortly after (not on
  // every pixel of a drag). The widths restored on open are not written back.
  const widthsKey = JSON.stringify(grid.colWidths);
  const restoredWidths = useRef<string | null>(null);
  const saveWidthsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (grid.isLoadingPreferences) return;
    if (restoredWidths.current === null) { restoredWidths.current = widthsKey; return; }
    if (widthsKey === restoredWidths.current) return;
    grid.persistWidthsSession();
    if (saveWidthsTimer.current) clearTimeout(saveWidthsTimer.current);
    saveWidthsTimer.current = setTimeout(() => { grid.persistWidthsPermanently().catch(() => {}); }, 800);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widthsKey, grid.isLoadingPreferences]);
  useEffect(() => () => { if (saveWidthsTimer.current) clearTimeout(saveWidthsTimer.current); }, []);

  const onSelect = useCallback((flowId: string, taskId: string) => setSelected((s) => (s?.taskId === taskId ? null : { flowId, taskId })), []);
  const selectedInfo = useMemo(() => {
    if (!selected) return null;
    const row = allRows.find((r) => r.flowId === selected.flowId);
    if (!row) return null;
    for (const p of processes) {
      const t = row.cells[p.key]?.find((x) => x.id === selected.taskId);
      if (t) return { row, process: p, task: t };
    }
    return null;
  }, [selected, allRows, processes]);
  useEffect(() => { if (selected && data && !selectedInfo) setSelected(null); }, [selected, selectedInfo, data]);

  const start = async () => {
    if (!selectedInfo || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      const r: any = await plmApi.sampleFlows.requestTask(selectedInfo.row.flowId, selectedInfo.task.id);
      if (r?.created) toast.success(`PLM Task ${r.plmTask?.taskNumber ?? ""} requested`.trim());
      else toast.info(`Already requested: PLM Task ${r?.plmTask?.taskNumber ?? ""}`.trim());
      setConfirmStart(false);
      await load();
    } catch (e: any) {
      toast.error(e?.message || "Request Task failed");
      setConfirmStart(false);
      await load();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  const closeSelf = () => closeTab(tabCtx?.tabKey ?? CRITICAL_PATH_PATH);
  const resetView = () => { setSearch(""); setDepartment("all"); setProcess("all"); setStatus("all"); setSort("start"); setDensity("comfortable"); setResetToken((n) => n + 1); };
  const filtered = search.trim() !== "" || department !== "all" || process !== "all" || status !== "all";
  // Export = what the screen shows: the filtered rows in its sort order, and its process columns.
  const exportChart = async (format: "xlsx" | "pdf") => {
    if (exporting) return;
    setExporting(format);
    try {
      const filters = [
        search.trim() && `Search "${search.trim()}"`,
        department !== "all" && `Department ${departments.find(([c]) => c === department)?.[1] ?? department}`,
        process !== "all" && `Process ${processes.find((p) => p.key === process)?.name ?? process}`,
        status !== "all" && `Status ${STATUS_FILTERS.find((x) => x.value === status)?.label ?? status}`,
        `Sorted by ${SORTS.find((x) => x.value === sort)?.label ?? sort}`,
      ].filter((x): x is string => !!x);
      await plmApi.criticalPath.exportChart({ format, flowIds: rows.map((r) => r.flowId), processKeys: columns.map((c) => c.key), today, filters });
    } catch (e: any) {
      toast.error(e?.message || "Export failed");
    } finally {
      setExporting(null);
    }
  };

  const chartState = state.status === "error" && !data ? "error" : !data ? "loading" : !data.available ? "unavailable" : allRows.length === 0 ? "empty" : rows.length === 0 ? "no-match" : "ready";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3" data-style-card-chart data-chart-state={chartState} data-loading={state.status === "loading" ? "1" : "0"}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Chart controls">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search Style Code or Name..." aria-label="Search Style Code or Name" className="h-8 w-60 pl-7 text-xs" data-chart-search />
        </div>
        <Select value={department} onValueChange={setDepartment}>
          <SelectTrigger className="h-8 w-44 text-xs" aria-label="Department" data-chart-filter="department"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All departments</SelectItem>
            {departments.map(([code, name]) => <SelectItem key={code} value={code}>{name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={process} onValueChange={setProcess}>
          <SelectTrigger className="h-8 w-48 text-xs" aria-label="Process" data-chart-filter="process"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All processes</SelectItem>
            {processes.map((p) => <SelectItem key={p.key} value={p.key}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
          <SelectTrigger className="h-8 w-40 text-xs" aria-label="Status" data-chart-filter="status"><SelectValue /></SelectTrigger>
          <SelectContent>{STATUS_FILTERS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => setSort(v as ChartSort)}>
          <SelectTrigger className="h-8 w-40 text-xs" aria-label="Sort by" data-chart-filter="sort"><span className="text-muted-foreground">Sort:</span><SelectValue /></SelectTrigger>
          <SelectContent>{SORTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button size="sm" variant="outline" className="h-8 text-xs" aria-pressed={density === "compact"} onClick={() => setDensity((d) => (d === "compact" ? "comfortable" : "compact"))} title="Compact: narrower columns and rows, planned start and variance only">
          <Rows3 className="mr-1 h-3.5 w-3.5" />{density === "compact" ? "Comfortable" : "Compact"}
        </Button>
        <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={resetView} disabled={!filtered && sort === "start" && density === "comfortable"}>Reset view</Button>
        <Button size="sm" variant="outline" className="ml-auto h-8 border-emerald-300 text-xs text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300" onClick={() => void exportChart("xlsx")} disabled={chartState !== "ready" || !!exporting} data-chart-export="xlsx" title="Excel of the styles and processes shown: chart, by process, styles and every task">
          {exporting === "xlsx" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1 h-3.5 w-3.5" />}Export Excel
        </Button>
        <Button size="sm" variant="outline" className="h-8 border-red-300 text-xs text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300" onClick={() => void exportChart("pdf")} disabled={chartState !== "ready" || !!exporting} data-chart-export="pdf" title="PDF of the styles and processes shown">
          {exporting === "pdf" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileText className="mr-1 h-3.5 w-3.5" />}Export PDF
        </Button>
        <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => void load()} disabled={state.status === "loading"} data-chart-refresh>
          {state.status === "loading" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}Refresh
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Legend />
        {data?.available && <span className="text-[11px] text-muted-foreground" data-chart-count>{rows.length === allRows.length ? `${allRows.length} style${allRows.length === 1 ? "" : "s"}` : `${rows.length} of ${allRows.length} styles`} · {columns.length} process{columns.length === 1 ? "" : "es"}</span>}
      </div>
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200" role="note">Showing the first 1,000 active sampling flows (by start date).</div>}
      {state.status === "error" && data && <div className="rounded border border-destructive/30 bg-destructive/5 px-3 py-1.5 text-xs text-destructive" role="alert">Refresh failed: {state.error}. Showing the last loaded schedule.</div>}

      {/* Body */}
      <div className="min-h-[320px] flex-1 overflow-hidden rounded-lg border">
        {chartState === "loading" ? (
          <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading schedule">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
        ) : chartState === "error" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center" role="alert">
            <AlertTriangle className="h-6 w-6 text-destructive" />
            <p className="text-sm font-medium">Couldn&apos;t load the schedule</p>
            <p className="max-w-md text-xs text-muted-foreground">{state.error}</p>
            <Button size="sm" variant="outline" onClick={() => void load()}><RefreshCw className="mr-1 h-3.5 w-3.5" />Retry</Button>
          </div>
        ) : chartState === "unavailable" ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground" role="note">{data?.message}</div>
        ) : chartState === "empty" ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center">
            <p className="text-sm font-medium">No scheduled Style Cards yet</p>
            <p className="max-w-md text-xs text-muted-foreground">The chart shows every active Sampling Flow. Start one on a Sample Card (Start Sampling Flow) and it appears here.</p>
          </div>
        ) : chartState === "no-match" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-sm text-muted-foreground">No styles match these filters.</p>
            <Button size="sm" variant="outline" onClick={resetView}>Clear filters</Button>
          </div>
        ) : (
          <ChartGrid rows={rows} columns={columns} procWidths={procWidths} idCols={idCols} offsets={offsets} density={density} today={today} selected={selected} onSelect={onSelect} resetToken={resetToken}
            onResizeStart={grid.startResize} onResetWidth={grid.resetWidth} />
        )}
      </div>

      {/* Footer: Start / Close */}
      <div className="flex items-center gap-3 border-t pt-3">
        <Button size="sm" onClick={() => setConfirmStart(true)} disabled={!selectedInfo || !!selectedInfo.task.plmTask || starting} data-chart-start>
          {starting ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1 h-3.5 w-3.5" />}Start
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-chart-selection>
          {selectedInfo
            ? `${rowStyleCode(selectedInfo.row)} · ${selectedInfo.process.name} (Item ${selectedInfo.task.itemNo})${selectedInfo.task.plmTask ? ` — PLM Task ${selectedInfo.task.plmTask.taskNumber} already requested` : ""}`
            : "Select a task, then Start to request its PLM Task."}
        </span>
        <Button size="sm" variant="outline" onClick={closeSelf} data-chart-close><XCircle className="mr-1 h-3.5 w-3.5" />Close</Button>
      </div>

      <AlertDialog open={confirmStart} onOpenChange={(o) => { if (!starting) setConfirmStart(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start this task?</AlertDialogTitle>
            <AlertDialogDescription>
              {selectedInfo ? `Requests a PLM Task for ${selectedInfo.process.name} (Item ${selectedInfo.task.itemNo}) on ${rowStyleCode(selectedInfo.row)} / ${selectedInfo.row.sampleCard.sampleNumber}${selectedInfo.row.colorway ? ` (Colorway ${selectedInfo.row.colorway.name})` : ""} — the Sampling Flow's Request Task. The schedule's dates don't change.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={starting}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={starting} onClick={(e) => { e.preventDefault(); void start(); }}>Start</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
