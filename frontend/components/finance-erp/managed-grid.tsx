"use client";

import { ArrowDown, ArrowUp, ListOrdered, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { cn } from "@/lib/utils";
import { useEffect, useMemo, useRef } from "react";

// Read-only Finance grid with the shared Column Manager (useGridColumns + ManageColumnsModal: search,
// required column locked first, drag + Up / Down reorder, session / permanent save of order, visibility
// and widths, Reset Default) and Excel-style header resizing. Used by the Bank Card / Bank Account
// Card lists and tabs. A resize drag never sorts, opens or selects a row.

export interface ManagedColumn<R> {
  key: string;
  label: string;
  width: number;
  align?: "right" | "center";
  /** Server / client sort key; the header becomes a sort button when set and `sort` is given. */
  sortBy?: string;
  defaultHidden?: boolean;
  value: (row: R) => React.ReactNode;
}

interface Props<R> {
  storageKey: string;
  columns: ManagedColumn<R>[];
  rows: R[];
  rowKey: (row: R) => string | number;
  /** Identifying column: always first and visible. */
  required?: string;
  loading?: boolean;
  empty?: React.ReactNode;
  selectedKey?: string | number | null;
  onSelect?: (row: R) => void;
  onOpen?: (row: R) => void;
  sort?: { by: string; dir: "asc" | "desc"; onSort: (by: string) => void };
  /** Optional totals row (cells keyed by column key). */
  footer?: Partial<Record<string, React.ReactNode>>;
  testId?: string;
  toolbar?: React.ReactNode;
  className?: string;
}

export function ManagedGrid<R>({ storageKey, columns, rows, rowKey, required, loading, empty, selectedKey, onSelect, onOpen, sort, footer, testId, toolbar, className }: Props<R>) {
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  // Column definitions depend on keys / labels / widths only — not on the cell renderers, which may change
  // every render (editable cells) — so the Column Manager's state is never reset by a re-render.
  const sig = columns.map((c) => `${c.key}|${c.label}|${c.width}|${c.defaultHidden ? 1 : 0}`).join(",");
  const defs = useMemo(() => columns.map((c) => ({ key: c.key, label: c.label, defaultWidth: c.width, minWidth: 40 })), [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  const grid = useGridColumns<string>({
    storageKey,
    columns: defs,
    fixedColumns: required ? [required] : [],
    defaultHidden: useMemo(() => columns.filter((c) => c.defaultHidden).map((c) => c.key), [sig]), // eslint-disable-line react-hooks/exhaustive-deps
    hideNewDefaultHiddenColumns: true,
  });
  const display = grid.displayColumnDefs;
  // A resized column keeps its width for this session right away (Save Permanently stores it too).
  const widthsKey = JSON.stringify(grid.colWidths);
  const firstWidths = useRef(widthsKey);
  useEffect(() => { if (widthsKey !== firstWidths.current) grid.persistWidthsSession(); }, [widthsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const IND_W = 16;
  const requiredLabel = required ? byKey.get(required)?.label : null;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)} data-testid={testId}>
      <div className="flex shrink-0 items-center justify-end gap-1 border-b px-1 py-0.5">
        {toolbar}
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={grid.manageColumns.openModal} data-testid={testId ? `${testId}-columns` : undefined}>
          <ListOrdered className="mr-1 h-3.5 w-3.5" />Column Manager
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="table-fixed border-collapse text-[12.5px]" style={{ width: grid.totalWidth(IND_W), minWidth: "100%" }}>
          <colgroup>
            <col style={{ width: IND_W }} />
            {display.map((c) => <col key={c.key} style={{ width: grid.getWidth(c.key) }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              <th className="border-b border-r" aria-hidden="true" />
              {display.map((d) => {
                const c = byKey.get(d.key)!;
                const drag = grid.getHeaderDragProps(d.key);
                const sortable = !!(sort && c.sortBy);
                return (
                  <th key={d.key} data-col={d.key} onDragOver={drag.onDragOver} onDrop={drag.onDrop}
                    aria-sort={sortable && sort!.by === c.sortBy ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("relative border-b border-r px-1.5 py-1 font-normal", c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "text-left", grid.dragOverColumn === d.key && "bg-primary/15")}>
                    <span draggable={!!drag.draggable} onDragStart={drag.onDragStart} onDragEnd={drag.onDragEnd} className={cn("block truncate", drag.draggable && "cursor-grab")} title={c.label}>
                      {sortable ? (
                        <button type="button" onClick={() => sort!.onSort(c.sortBy!)} className="inline-flex items-center gap-1 hover:text-primary">
                          {c.label}
                          {sort!.by === c.sortBy && (sort!.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                        </button>
                      ) : c.label}
                    </span>
                    <div className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize select-none hover:bg-primary/30" data-resize={d.key} title="Drag to resize · double-click to reset width"
                      onMouseDown={(e) => { e.stopPropagation(); grid.startResize(d.key)(e); }} onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => { e.stopPropagation(); grid.resetWidth(d.key); }} aria-hidden="true" />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 5 }).map((_, i) => <tr key={i}><td colSpan={display.length + 1} className="border-b px-2 py-1"><Skeleton className="h-4 w-full" /></td></tr>)
            ) : rows.length === 0 ? (
              <tr><td colSpan={display.length + 1}>{empty}</td></tr>
            ) : rows.map((r) => {
              const k = rowKey(r);
              const sel = selectedKey != null && k === selectedKey;
              return (
                <tr key={k} data-id={k} tabIndex={onOpen ? 0 : undefined} aria-selected={sel}
                  onClick={() => onSelect?.(r)} onDoubleClick={() => onOpen?.(r)}
                  onKeyDown={(e) => { if (e.key === "Enter" && onOpen) { e.preventDefault(); onOpen(r); } }}
                  className={cn("outline-none hover:bg-muted/50", (onSelect || onOpen) && "cursor-pointer", sel && "bg-selected hover:bg-selected-hover dark:bg-selected")}>
                  <td className="border-b border-r text-center text-primary">{sel && <Play className="mx-auto h-2.5 w-2.5 fill-current" />}</td>
                  {display.map((d) => {
                    const c = byKey.get(d.key)!;
                    return <td key={d.key} data-col={d.key} className={cn("max-w-0 truncate border-b border-r px-1.5 py-[3px]", c.align === "right" && "text-right tabular-nums", c.align === "center" && "text-center")}>{c.value(r)}</td>;
                  })}
                </tr>
              );
            })}
            {footer && !loading && rows.length > 0 && (
              <tr className="font-semibold" data-testid={testId ? `${testId}-total` : undefined}>
                <td className="border-r" />
                {display.map((d) => {
                  const c = byKey.get(d.key)!;
                  return <td key={d.key} data-col={d.key} className={cn("border-r px-1.5 py-[3px]", c.align === "right" && "text-right tabular-nums")}>{footer[d.key] ?? ""}</td>;
                })}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <ManageColumnsModal
        state={grid.manageColumns}
        fixedColumns={required ? [required] : []}
        columns={defs}
        showMoveButtons
        title="Column Manager"
        description={requiredLabel ? `Show, hide and reorder columns. ${requiredLabel} is required and always stays first.` : "Show, hide and reorder columns."}
      />
    </div>
  );
}
