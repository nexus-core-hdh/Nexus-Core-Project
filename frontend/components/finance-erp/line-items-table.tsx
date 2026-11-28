"use client";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { CopyLineButton } from "@/components/shared/copy-line-button";

export interface LineColumn<T> {
  key: string;
  label: string;
  align?: "left" | "right" | "center";
  width?: string;
  render: (row: T, rowIndex: number) => React.ReactNode;
}

/** Bounded-scroll frame for a shared <Table> — the Purchase Order lines grid's pattern
 *  (purchase-order-line-grid.tsx, `.po-grid`): exactly ONE scrolling element, the shared Table's
 *  own wrapper (`[data-slot="table-container"]`), given a max height and `overflow: auto`, so the
 *  rows scroll inside it in both directions and TableHeader's own `sticky top-0` pins the column
 *  headers to it, aligned with the body. The height is the PO grid's 520px, capped to the visible
 *  content pane (`--content-full-height`, app/[company]/(auth)/layout.tsx) so on a short window the
 *  whole grid box (and its header) still fits on screen — the cause of the Invoice Lines bug.
 *  Spread onto the element that directly wraps the <Table>: `<div {...boundedTableFrame}>`. */
export const boundedTableFrame = {
  className: "[&_[data-slot=table-container]]:max-h-(--line-grid-max-h) [&_[data-slot=table-container]]:overflow-auto",
  style: { "--line-grid-max-h": "min(520px, max(240px, calc(var(--content-full-height, 566px) - 16px)))" } as React.CSSProperties,
};

/** Generic editable line-items grid used by every Finance document form (Demand, Receipt,
 *  Issuance, Purchase/Sales Order, Invoices, Credit/Debit Notes, Journal Entries). Callers own
 *  their row shape/state and supply per-cell render functions (typically an EditableGridInput or
 *  a Select) — this component only handles the table chrome, add/remove-row affordances, and an
 *  optional totals footer row.
 *
 *  `boundedScroll` (opt-in; the receipt/invoice screens pass it): rows scroll inside the grid
 *  under pinned headers — see boundedTableFrame. Omitted, it renders exactly as before. */
export function LineItemsTable<T>({
  columns, rows, onAddRow, onRemoveRow, onCopyRow, addLabel = "Add Line", footer, minRows = 1, boundedScroll = false,
}: {
  columns: LineColumn<T>[];
  rows: T[];
  onAddRow?: () => void;
  onRemoveRow?: (rowIndex: number) => void;
  /** Copy Line (components/shared/copy-line-button.tsx): the caller inserts its own copy of row
   *  `rowIndex` right below it (fresh line id). Shown beside Delete, only where Delete is shown. */
  onCopyRow?: (rowIndex: number) => void;
  addLabel?: string;
  footer?: React.ReactNode;
  minRows?: number;
  boundedScroll?: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-lg border">
      {/* Bounded: no extra overflow-x-auto wrapper — the Table's own wrapper is the one scroller. */}
      <div {...(boundedScroll ? boundedTableFrame : { className: "overflow-x-auto" })}>
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white [&>th]:border-r [&>th:last-child]:border-r-0">
              <TableHead className="w-10 text-center text-[11px]">#</TableHead>
              {columns.map((c) => (
                <TableHead key={c.key} style={c.width ? { width: c.width } : undefined} className={cn("text-[11px]", c.align === "right" && "text-right", c.align === "center" && "text-center")}>
                  {c.label}
                </TableHead>
              ))}
              {onRemoveRow && <TableHead className={cn(onCopyRow ? "w-16" : "w-10", "text-center text-[11px]")}>—</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length + (onRemoveRow ? 2 : 1)} className="py-8 text-center text-sm text-muted-foreground">
                  No line items yet. Click &ldquo;{addLabel}&rdquo; to add one.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, i) => (
                <TableRow key={i} className="[&>td]:border-r [&>td:last-child]:border-r-0">
                  <TableCell className="text-center text-xs text-muted-foreground">{i + 1}</TableCell>
                  {columns.map((c) => (
                    <TableCell key={c.key} className={cn("p-1.5", c.align === "right" && "text-right", c.align === "center" && "text-center")}>
                      {c.render(row, i)}
                    </TableCell>
                  ))}
                  {onRemoveRow && (
                    <TableCell className="text-center">
                      <div className="flex items-center justify-center">
                        {onCopyRow && <CopyLineButton onCopy={() => onCopyRow(i)} />}
                        <Button type="button" variant="ghost" size="icon" title="Delete" aria-label="Delete line" className="h-7 w-7 text-muted-foreground hover:text-destructive" disabled={rows.length <= minRows} onClick={() => onRemoveRow(i)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-between border-t bg-muted/10 px-3 py-2">
        {onAddRow ? (
          <Button type="button" variant="outline" size="sm" onClick={onAddRow}>
            <Plus className="h-3.5 w-3.5 mr-1.5" />{addLabel}
          </Button>
        ) : <span />}
        {footer}
      </div>
    </div>
  );
}
