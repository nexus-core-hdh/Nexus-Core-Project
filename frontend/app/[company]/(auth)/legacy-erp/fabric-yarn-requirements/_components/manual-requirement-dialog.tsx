"use client";

// "Add Requirement" (user decisions 2026-12-29): any item added to this Work Order's requirement by hand, on every tab.
// Sizes take a direct quantity each (no Will-Be-Cut maths) and the row's requirement is their sum; without sizes the
// quantity is typed. The row stays separate from the BOM rows (an item in both adds up in the Total) and Calculate /
// Save never remove it. The quantity is in the item's Requirement Calculation unit, else its Base Unit.
import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CardLookupDialog, type CardLookupRow } from "@/components/legacy-erp/card-lookup-dialog";
import { legacyErpApi, plmApi } from "@/lib/nexuscore-api";

type Tab = "fabric" | "trim" | "ornament" | "yarn";
export interface ManualRequirementEdit {
  id: number; inventoryId: number | null; inventoryCode?: string | null; inventoryName?: string | null;
  colorCardId?: string | null; colorCode?: string | null; colorName?: string | null; quantity: number;
  manualSizes?: { size: string; quantity: number }[] | null;
}

const ITEM_LOOKUP: Record<Tab, { title: string; list: (search?: string) => Promise<any> }> = {
  fabric: { title: "Select Fabric Card", list: (s) => legacyErpApi.fabricCards.list(s) },
  yarn: { title: "Select Yarn Card", list: (s) => legacyErpApi.yarnCards.list(s) },
  // Ornament BOM lines have no card of their own; a manual Ornament row picks a Trim Card.
  trim: { title: "Select Trim Card", list: (s) => legacyErpApi.trimInventoryCards.list(s) },
  ornament: { title: "Select Trim Card", list: (s) => legacyErpApi.trimInventoryCards.list(s) },
};
const r4 = (n: number) => Math.round(n * 10000) / 10000;

export function ManualRequirementDialog({ open, onOpenChange, type, workOrderId, sizes, editing, onSaved }: {
  open: boolean; onOpenChange: (open: boolean) => void; type: Tab; workOrderId: number | null;
  /** The Work Order's sizes (Manufacturing Quantities). */
  sizes: { size: string; quantity: number }[];
  editing: ManualRequirementEdit | null;
  onSaved: () => void;
}) {
  const [item, setItem] = useState<{ id: number; code: string; name: string } | null>(null);
  const [color, setColor] = useState<{ id: string; label: string } | null>(null);
  const [quantity, setQuantity] = useState("");
  const [sizeQty, setSizeQty] = useState<Record<string, string>>({});
  const [lookup, setLookup] = useState<"item" | "color" | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setItem(editing?.inventoryId != null ? { id: editing.inventoryId, code: editing.inventoryCode ?? "", name: editing.inventoryName ?? "" } : null);
    setColor(editing?.colorCardId ? { id: editing.colorCardId, label: [editing.colorCode, editing.colorName].filter(Boolean).join(" — ") || "Color" } : null);
    const sized = editing?.manualSizes ?? null;
    setSizeQty(Object.fromEntries((sized ?? []).map((s) => [s.size, String(s.quantity)])));
    setQuantity(editing && !sized ? String(editing.quantity) : "");
  }, [open, editing]);

  const sizeTotal = useMemo(() => r4(Object.values(sizeQty).reduce((n, v) => n + (Number(v) > 0 ? Number(v) : 0), 0)), [sizeQty]);
  const bySize = sizeTotal > 0;

  const save = async () => {
    if (!workOrderId) return;
    if (!item) return toast.error("Choose the item");
    const chosen = Object.entries(sizeQty).map(([size, v]) => ({ size, quantity: Number(v) })).filter((s) => Number.isFinite(s.quantity) && s.quantity > 0);
    if (Object.values(sizeQty).some((v) => v.trim() !== "" && !(Number(v) >= 0))) return toast.error("Size quantities must be numbers of 0 or more");
    const qty = Number(quantity);
    if (!chosen.length && !(qty > 0)) return toast.error("Enter the requirement quantity, or a quantity for at least one size");
    const body = { inventoryId: item.id, colorCardId: color?.id ?? null, sizes: chosen.length ? chosen : null, quantity: chosen.length ? null : qty };
    setSaving(true);
    try {
      if (editing) await legacyErpApi.workOrders.requirements.updateManual(workOrderId, type, editing.id, body);
      else await legacyErpApi.workOrders.requirements.addManual(workOrderId, type, body);
      toast.success(editing ? "Requirement updated" : "Requirement added");
      onOpenChange(false);
      onSaved();
    } catch (e: any) {
      toast.error(e.message || "Failed to save the requirement");
    } finally {
      setSaving(false);
    }
  };

  const look = ITEM_LOOKUP[type];
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg" data-manual-requirement-dialog>
          <DialogHeader>
            <DialogTitle>{editing ? "Edit requirement" : "Add requirement"}</DialogTitle>
            <DialogDescription>Added by hand, separate from the BOM rows. Calculate never removes it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Item *</Label>
              <button type="button" data-manual-item onClick={() => setLookup("item")}
                className="mt-1 flex h-9 w-full items-center gap-2 rounded-md border px-3 text-left text-sm hover:bg-accent">
                <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                {item ? <span className="truncate">{item.code}{item.name ? ` — ${item.name}` : ""}</span> : <span className="text-muted-foreground">Choose item</span>}
              </button>
            </div>
            <div>
              <Label>Material Color</Label>
              <div className="mt-1 flex gap-2">
                <button type="button" data-manual-color onClick={() => setLookup("color")}
                  className="flex h-9 flex-1 items-center gap-2 rounded-md border px-3 text-left text-sm hover:bg-accent">
                  <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  {color ? <span className="truncate">{color.label}</span> : <span className="text-muted-foreground">None</span>}
                </button>
                {color && <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setColor(null)}>Clear</Button>}
              </div>
            </div>
            {sizes.length > 0 && (
              <div>
                <Label>Sizes</Label>
                <p className="text-xs text-muted-foreground">Requirement of each size. Leave all empty to enter one quantity instead.</p>
                <div className="mt-1 max-h-56 overflow-y-auto rounded-md border" data-manual-sizes>
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-xs text-muted-foreground">
                      <tr><th className="px-2 py-1 text-left font-medium">Size</th><th className="px-2 py-1 text-right font-medium">Order qty</th><th className="px-2 py-1 text-right font-medium">Requirement</th></tr>
                    </thead>
                    <tbody>
                      {sizes.map((s) => (
                        <tr key={s.size} className="border-t">
                          <td className="px-2 py-1">{s.size}</td>
                          <td className="px-2 py-1 text-right tabular-nums text-muted-foreground">{s.quantity.toLocaleString()}</td>
                          <td className="px-2 py-1 text-right">
                            <Input type="number" min={0} step="any" aria-label={`Requirement of size ${s.size}`} className="ml-auto h-7 w-28 text-right"
                              value={sizeQty[s.size] ?? ""} onChange={(e) => setSizeQty((p) => ({ ...p, [s.size]: e.target.value }))} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <div>
              <Label>Requirement {bySize ? "(sum of sizes)" : "*"}</Label>
              <Input type="number" min={0} step="any" aria-label="Requirement quantity" className="mt-1"
                value={bySize ? String(sizeTotal) : quantity} disabled={bySize} onChange={(e) => setQuantity(e.target.value)} />
              <p className="mt-1 text-xs text-muted-foreground">In the item&apos;s Requirement Calculation unit (else its Base Unit).</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving} data-manual-save>{saving ? "Saving..." : editing ? "Save" : "Add"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CardLookupDialog<CardLookupRow>
        open={lookup === "item"}
        onOpenChange={(o) => { if (!o) setLookup(null); }}
        title={look.title}
        size="large"
        fetchOptions={async (search) => {
          const res: any = await look.list(search);
          const rows: any[] = Array.isArray(res) ? res : res?.data ?? res?.rows ?? [];
          return rows.map((c): CardLookupRow => ({ id: c.id, inventoryCode: c.inventoryCode ?? c.code ?? "", inventoryName: c.inventoryName ?? c.name ?? "", inUse: c.inUse }));
        }}
        onSelect={(row) => { setItem({ id: Number(row.id), code: row.inventoryCode, name: row.inventoryName }); setLookup(null); }}
      />
      <CardLookupDialog<CardLookupRow>
        open={lookup === "color"}
        onOpenChange={(o) => { if (!o) setLookup(null); }}
        title="Select Material Color"
        fetchOptions={async (search) => {
          const all: any = await plmApi.colors.list().catch(() => []);
          const list = Array.isArray(all) ? all : [];
          const term = (search || "").trim().toLowerCase();
          const filtered = term ? list.filter((c: any) => (c.code || "").toLowerCase().includes(term) || (c.name || "").toLowerCase().includes(term)) : list;
          return filtered.map((c: any): CardLookupRow => ({ id: c.id, inventoryCode: c.code, inventoryName: c.name, inUse: c.inUse !== false }));
        }}
        onSelect={(row) => { setColor({ id: String(row.id), label: [row.inventoryCode, row.inventoryName].filter(Boolean).join(" — ") }); setLookup(null); }}
      />
    </>
  );
}
