"use client";

// The Color Card Add / Edit form — General Definitions › Color Cards (page.tsx) and the BOM's
// "Choose Material Colors" dialog (bom-tab.tsx "Add Color") open this same form, so a colour added
// from the BOM is a normal Color Card with every field the master screen has.
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { plmApi } from "@/lib/nexuscore-api";
import { getCurrentUser } from "@/lib/auth";
import { toast } from "sonner";

export const emptyColorCardForm = { code: "", name: "", explanation: "", accessCode: "", color: "#000000", doNotUseForVariantMatrix: false, inUse: true };

export function ColorCardFormDialog({ open, editing, initial, onClose, onSaved }: {
  open: boolean;
  /** Id of the card being edited; null = Add. */
  editing: string | null;
  /** Starting values (an edited card, or e.g. { code } typed in a search box). */
  initial?: Partial<typeof emptyColorCardForm>;
  onClose: () => void;
  /** The saved card, as the server returned it. */
  onSaved: (card: any) => void;
}) {
  const [form, setForm] = useState<any>(emptyColorCardForm);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setForm({ ...emptyColorCardForm, ...(initial ?? {}) });
    // Reset only when the form opens — not on every render of the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }));

  const save = async () => {
    if (!form.code || !form.name) return toast.error("Code and name required");
    setSaving(true);
    try {
      const user = getCurrentUser();
      const payload = { ...form, branchId: user?.branchId };
      let saved: any;
      if (editing) { saved = await plmApi.colors.update(editing, payload); toast.success("Updated"); }
      else { saved = await plmApi.colors.create(payload); toast.success("Created"); }
      onSaved(saved);
    } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="max-w-sm" data-color-card-form>
        <DialogHeader><DialogTitle>{editing ? 'Edit' : 'Add'} Color</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Code *</Label><Input value={form.code} aria-label="Color code" onChange={(e) => set('code', e.target.value.toUpperCase())} /></div>
          <div><Label>Name *</Label><Input value={form.name} aria-label="Color name" onChange={(e) => set('name', e.target.value)} /></div>
          <div><Label>Explanation</Label><Input value={form.explanation ?? ""} onChange={(e) => set('explanation', e.target.value)} /></div>
          <div><Label>Access Code</Label><Input value={form.accessCode ?? ""} onChange={(e) => set('accessCode', e.target.value)} /></div>
          <div><Label>Color</Label>
            <div className="flex items-center gap-2">
              <input type="color" value={form.color} onChange={(e) => set('color', e.target.value)} className="h-9 w-14 rounded cursor-pointer border" />
              <Input value={form.color} onChange={(e) => set('color', e.target.value)} />
            </div>
          </div>
          <div className="flex items-center gap-2"><Switch checked={form.doNotUseForVariantMatrix} onCheckedChange={(v) => set('doNotUseForVariantMatrix', v)} /><Label>Do NOT Use for Variant Matrix</Label></div>
          <div className="flex items-center gap-2"><Switch checked={form.inUse} onCheckedChange={(v) => set('inUse', v)} /><Label>In Use</Label></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button><Button onClick={save} disabled={saving}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
