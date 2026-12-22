"use client";

// BOM "Select Size" (user-confirmed 2026-12-23 for Trim, then Fabric and Ornament). A line can name the sizes it applies to,
// each with its own quantity. Requirements then charge only those sizes: Σ size quantity (with the
// line's Waste %) × that size's Will-Be-Cut on the Work Order. No size ticked = every size at the
// line's own Quantity, as before. Server side: nexuscore-backend/src/modules/legacy-erp/
// bom-size-quantities.util.ts (validation) and fabric-yarn-requirements.service.ts trimSizeScope.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type SizeQuantity = { size: string; quantity: number };

/** BOM line types that take "Select Size" (server: bom-size-quantities.util.ts SIZE_LINE_TYPES). */
export const SIZE_LINE_TYPES = ["fabric", "trim", "ornament"];
export const takesSizes = (lineType: string) => SIZE_LINE_TYPES.includes(lineType);

/** A stored/loaded value (array, JSON text, null) → a clean list; [] = no sizes selected. */
export function toSizeQuantities(value: unknown): SizeQuantity[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try { list = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((s: any) => ({ size: String(s?.size ?? "").trim(), quantity: Number(s?.quantity) || 0 }))
    .filter((s) => s.size);
}

/** Grid cell text: "All sizes" when none is selected, else the selected sizes in order. */
export function sizeQuantitiesLabel(list: SizeQuantity[]): string {
  return list.length ? list.map((s) => s.size).join(", ") : "All sizes";
}

type Row = { size: string; quantity: string; selected: boolean; onCard: boolean };

const fmt3 = (n: number) => (Number.isFinite(n) ? n.toFixed(3) : "0.000");

export function SelectSizeDialog({ open, materialLabel, sizes, value, defaultQuantity, sourceLabel, onClose, onSave }: {
  open: boolean;
  materialLabel: string;
  /** The sizes of the Style Card / Sample Card / Work Order, in their own order. */
  sizes: string[];
  value: SizeQuantity[];
  /** The line's own Quantity — what a newly ticked size starts with. */
  defaultQuantity: number;
  /** "Style Card", "Sample Card" or "Work Order" — for the empty-list hint. */
  sourceLabel: string;
  onClose: () => void;
  onSave: (list: SizeQuantity[]) => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => {
    const byKey = new Map(value.map((s) => [s.size.toLowerCase(), s]));
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const raw of sizes) {
      const size = String(raw ?? "").trim();
      const key = size.toLowerCase();
      if (!size || seen.has(key)) continue;
      seen.add(key);
      const chosen = byKey.get(key);
      out.push({ size, quantity: fmt3(chosen ? chosen.quantity : 0), selected: !!chosen, onCard: true });
    }
    // A size saved earlier that the card no longer lists stays visible, so it can be removed knowingly.
    for (const s of value) {
      if (seen.has(s.size.toLowerCase())) continue;
      seen.add(s.size.toLowerCase());
      out.push({ size: s.size, quantity: fmt3(s.quantity), selected: true, onCard: false });
    }
    return out;
  });
  const [error, setError] = useState<string | null>(null);

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const toggle = (i: number, selected: boolean) => {
    const r = rows[i];
    // Ticking a size with no quantity yet starts it at the line's own Quantity (editable).
    const qty = Number(r.quantity);
    setRow(i, selected && !(qty > 0) ? { selected, quantity: fmt3(defaultQuantity) } : { selected });
    setError(null);
  };
  const clear = () => { setRows((rs) => rs.map((r) => ({ ...r, selected: false, quantity: fmt3(0) }))); setError(null); };
  const save = () => {
    const out: SizeQuantity[] = [];
    for (const r of rows) {
      if (!r.selected) continue;
      const q = r.quantity.trim() === "" ? 0 : Number(r.quantity);
      if (!Number.isFinite(q) || q < 0) { setError(`Size ${r.size}: enter a quantity of 0 or more.`); return; }
      out.push({ size: r.size, quantity: Math.round(q * 10000) / 10000 });
    }
    onSave(out);
  };
  const selectedCount = rows.filter((r) => r.selected).length;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-select-size-dialog>
        <DialogHeader>
          <DialogTitle>Select Size — {materialLabel}</DialogTitle>
        </DialogHeader>
        {rows.length === 0 ? (
          <p className="rounded-md border p-3 text-xs text-muted-foreground">
            {sourceLabel === "Work Order"
              ? "This Work Order has no sizes yet. Enter its Manufacturing Quantities (C/S Details) first."
              : `This ${sourceLabel} has no sizes yet. Choose them with "Select Sizes" on its General tab first.`}
          </p>
        ) : (
          <div className="max-h-80 overflow-y-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium">Size</th>
                  <th className="px-3 py-1.5 text-right font-medium">Quantity</th>
                  <th className="w-20 px-3 py-1.5 text-center font-medium">Selection</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.size} data-size={r.size} className="border-t odd:bg-background even:bg-muted/40">
                    <td className="px-3 py-1">
                      {r.size}
                      {!r.onCard && <span className="ml-1.5 text-[10px] text-amber-600" title={`Not one of this ${sourceLabel}'s sizes any more`}>(not on {sourceLabel})</span>}
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        type="number" min={0} step="any" inputMode="decimal" aria-label={`Quantity for size ${r.size}`}
                        className="h-7 text-right text-xs" value={r.quantity} disabled={!r.selected}
                        onChange={(e) => { setRow(i, { quantity: e.target.value }); setError(null); }}
                      />
                    </td>
                    <td className="px-3 py-1 text-center">
                      <Checkbox aria-label={`Select size ${r.size}`} checked={r.selected} onCheckedChange={(v) => toggle(i, v === true)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">
          {selectedCount
            ? `${selectedCount} size${selectedCount === 1 ? "" : "s"} selected — the requirement counts only these sizes, each at its own quantity.`
            : "No size selected — the line applies to every size at its own Quantity."}
        </p>
        {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={rows.length === 0}>Save</Button>
            <Button size="sm" variant="outline" onClick={clear} disabled={!selectedCount}>Clear</Button>
          </div>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
