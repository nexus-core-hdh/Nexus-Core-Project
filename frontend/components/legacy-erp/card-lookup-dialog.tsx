"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { Search, SearchX, MousePointerClick } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CardLookupRow {
  id: number | string;
  inventoryCode: string;
  inventoryName: string;
  inUse?: boolean | number | null;
}

interface CardLookupDialogProps<T extends CardLookupRow> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** e.g. "Select Fabric Card" / "Select Trim Card". */
  title: string;
  /** legacyErpApi.fabricCards.list / legacyErpApi.trimInventoryCards.list — the same list
   *  endpoint each card type's own List screen already searches through (server-side,
   *  code-or-name), reused as-is here. */
  fetchOptions: (search?: string) => Promise<T[]>;
  onSelect: (row: T) => void;
  /** Optional extra classes for the dialog panel (e.g. a per-screen width/height). Omitted: the
   *  default dialog size, unchanged for every existing caller. */
  contentClassName?: string;
  /** "large": a near-full-screen picker (≈90vw up to 1400px × ≈85vh, always inside the viewport) whose
   *  rows show the complete Name wrapped (no clipping), select on a single click, and can be browsed
   *  with ↑/↓ + Enter from the search box. Omitted: the default dialog, unchanged for every other caller. */
  size?: "default" | "large";
  /** Column headings (large size). Default "Code" / "Name". */
  codeLabel?: string;
  nameLabel?: string;
}

// Generic "search a Card master and pick one" grid dialog — a proper multi-column, multi-row
// table (not a single-line autocomplete popup), for fields that need to bind an existing
// Fabric/Trim/other IM_Item-backed Card rather than free text. Deliberately NOT a management
// screen: no create/edit/delete, no worklist customization — those already live on each card
// type's own List screen (fabric-cards-list, trim-inventory-cards-list); this only ever reads
// via the same `.list(search)` call that screen's own search box already calls, and returns a
// selection. One generic component for every card type — Fabric and Trim both mount this with
// their own fetchOptions, never a second copy of the dialog.
export function CardLookupDialog<T extends CardLookupRow>({ open, onOpenChange, title, fetchOptions, onSelect, contentClassName, size = "default", codeLabel = "Code", nameLabel = "Name" }: CardLookupDialogProps<T>) {
  const large = size === "large";
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  // Large size: the row picked by ↑/↓ (-1 = none, so Enter in the search box still searches).
  const [highlighted, setHighlighted] = useState(-1);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  useEffect(() => {
    bodyRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  // Only the latest request may fill the grid (a slow earlier search never overwrites a newer one).
  const requestRef = useRef(0);
  const load = (term?: string) => {
    const request = ++requestRef.current;
    setLoading(true);
    setHighlighted(-1);
    fetchOptions(term)
      .then((r) => { if (request === requestRef.current) setRows(Array.isArray(r) ? r : []); })
      .catch(() => { if (request === requestRef.current) setRows([]); })
      .finally(() => { if (request === requestRef.current) { setLoading(false); setSearched(!!term); } });
  };

  // Reset and reload the full list fresh every time the dialog opens — a stale search/result
  // set from the previous time it was opened (possibly for a different row) should never
  // silently carry over.
  useEffect(() => {
    if (!open) return;
    setSearch("");
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const choose = (row: T) => { onSelect(row); onOpenChange(false); };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn("flex max-h-[85vh] max-w-3xl flex-col gap-0 p-0", contentClassName)}
        data-lookup-size={size}
        // Large: Escape closes the picker (nothing typed here can be lost — the BOM row is untouched until a pick).
        // The app's dialogs ignore Escape unless they opt in; the default size keeps that.
        dismissOnEscape={large}
        // Large: inline sizes (they also win over the dialog's own `sm:max-w-lg`), centred by the dialog itself,
        // never larger than the viewport; the grid below takes the remaining height and scrolls inside.
        style={large ? { width: "min(90vw, 1400px)", maxWidth: "calc(100vw - 2rem)", height: "min(85vh, calc(100dvh - 2rem))", maxHeight: "calc(100dvh - 2rem)" } : undefined}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {large ? "Search by Code or Name (press Enter), then click a record — or use ↑/↓ and Enter." : "Search by Code or Name, then select a record."}
          </DialogDescription>
        </DialogHeader>

        <div className="shrink-0 border-b border-border px-5 py-3">
          <InputGroup className="h-9">
            <InputGroupAddon>
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
            </InputGroupAddon>
            <InputGroupInput
              autoFocus
              placeholder="Search by code or name..."
              value={search}
              // Typing starts a new search: Enter searches again until ↑/↓ picks a row.
              onChange={(e) => { setSearch(e.target.value); setHighlighted(-1); }}
              onKeyDown={(e) => {
                if (large && (e.key === "ArrowDown" || e.key === "ArrowUp") && rows.length) {
                  e.preventDefault();
                  setHighlighted((h) => (e.key === "ArrowDown" ? Math.min(h + 1, rows.length - 1) : Math.max(h - 1, 0)));
                  return;
                }
                if (e.key !== "Enter") return;
                if (large && highlighted >= 0 && rows[highlighted]) choose(rows[highlighted]);
                else load(search.trim() || undefined);
              }}
              aria-label="Search by code or name"
              className="text-sm"
            />
          </InputGroup>
        </div>

        {/* Large: the Table's own overflow-x wrapper is made non-scrolling (the fixed layout never overflows
            sideways), so the sticky header sticks to THIS scroller while the rows scroll under it. */}
        <div className={cn("min-h-0 flex-1 overflow-y-auto", large && "[&>[data-slot=table-container]]:overflow-visible")} data-lookup-scroll>
          <Table className={cn(large && "table-fixed")}>
            {large && (
              // Fixed tracks: Code ≈150px, Name takes the rest, Status / Select as before — no horizontal scroll.
              <colgroup>
                <col style={{ width: "150px" }} />
                <col />
                <col style={{ width: "6rem" }} />
                <col style={{ width: "6rem" }} />
              </colgroup>
            )}
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow className="bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white [&>th]:border-r [&>th:last-child]:border-r-0">
                <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-white">{large ? codeLabel : "Code"}</TableHead>
                <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-white">{large ? nameLabel : "Name"}</TableHead>
                <TableHead className="w-24 text-[11px] font-semibold uppercase tracking-wide text-white">Status</TableHead>
                <TableHead className="w-20" />
              </TableRow>
            </TableHeader>
            <TableBody ref={bodyRef}>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>{Array.from({ length: 4 }).map((_, j) => <TableCell key={j} className="py-3"><Skeleton className="h-4 w-full" /></TableCell>)}</TableRow>
                ))
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="py-10">
                    <Empty>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">{searched ? <SearchX /> : <Search />}</EmptyMedia>
                        <EmptyTitle>{searched ? "No matching records" : "No records yet"}</EmptyTitle>
                        <EmptyDescription>{searched ? "Try a different search term." : "No cards have been created yet."}</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((row, i) => (
                  <TableRow
                    key={row.id}
                    className={cn(
                      "group cursor-pointer [&>td]:border-r [&>td:last-child]:border-r-0",
                      // Large: rows grow with their wrapped text; a clear highlight for ↑/↓ and hover.
                      large && "[&>td]:align-top [&>td]:whitespace-normal",
                      large && i === highlighted && "bg-accent shadow-[inset_3px_0_0_var(--color-primary)]",
                    )}
                    aria-selected={large ? i === highlighted : undefined}
                    data-lookup-row={large ? "" : undefined}
                    onClick={large ? () => choose(row) : undefined}
                    onDoubleClick={large ? undefined : () => choose(row)}
                  >
                    <TableCell className="py-2.5"><span className="rounded-md bg-muted/60 px-2 py-1 font-mono text-xs">{row.inventoryCode}</span></TableCell>
                    <TableCell className={cn("py-2.5 font-medium", large && "break-words leading-snug")}>{row.inventoryName}</TableCell>
                    <TableCell className="py-2.5">
                      <Badge
                        variant={row.inUse ? "default" : "secondary"}
                        className={cn("text-[11px] font-normal", row.inUse && "bg-emerald-600 hover:bg-emerald-600/90 dark:bg-emerald-500")}
                      >
                        {row.inUse ? "Active" : "Inactive"}
                      </Badge>
                    </TableCell>
                    <TableCell className="py-2 text-right">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); choose(row); }}
                        className={cn(
                          "inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground opacity-0 transition-opacity hover:bg-primary/90 group-hover:opacity-100",
                          large && i === highlighted && "opacity-100",
                        )}
                      >
                        <MousePointerClick className="h-3.5 w-3.5" />Select
                      </button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
