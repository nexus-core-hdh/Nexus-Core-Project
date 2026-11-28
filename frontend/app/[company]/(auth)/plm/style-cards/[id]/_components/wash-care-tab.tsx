"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Save } from "lucide-react";
import { plmApi } from "@/lib/nexuscore-api";
import { useRecordDraft } from "@/hooks/use-record-draft";
import { DraftNotice } from "@/components/forms/draft-notice";
import { draftKey } from "@/lib/drafts/record-drafts";
import { styleCardDraftScope } from "./draft-scope";

const WASH_CARE_OPTIONS: Record<string, string[]> = {
  washing: ["Machine Wash Cold", "Machine Wash Warm", "Machine Wash Hot", "Hand Wash Only", "Do Not Wash"],
  bleaching: ["Do Not Bleach", "Non-Chlorine Bleach Only", "Chlorine Bleach OK"],
  tumbleDrying: ["Tumble Dry Low", "Tumble Dry Medium", "Tumble Dry High", "Do Not Tumble Dry"],
  naturalDrying: ["Line Dry", "Flat Dry", "Dry in Shade", "Drip Dry"],
  ironing: ["Iron Low", "Iron Medium", "Iron High", "Do Not Iron"],
  chemicalCleaning: ["Dry Clean Any Solvent", "Dry Clean Petroleum Only", "Do Not Dry Clean"],
  wetCleaning: ["Professional Wet Clean", "Do Not Wet Clean"],
};

const FIELDS: { key: keyof typeof WASH_CARE_OPTIONS; label: string }[] = [
  { key: "washing", label: "Washing" },
  { key: "bleaching", label: "Bleaching" },
  { key: "tumbleDrying", label: "Tumble Drying" },
  { key: "naturalDrying", label: "Natural Drying" },
  { key: "ironing", label: "Ironing" },
  { key: "chemicalCleaning", label: "Chemical Cleaning" },
  { key: "wetCleaning", label: "Wet Cleaning" },
];

// Reused wholesale for Sample Card via the optional `sampleCardId` prop, backed by its own
// independent SampleWashCare table (plmApi.sampleWashCare, exact mirror of styleWashCare).
export function WashCareTab({ styleCardId, sampleCardId }: { styleCardId?: string; sampleCardId?: string; card: any; onReloadCard: () => void }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  // Unsaved selections are kept per Style Card while the user is elsewhere (lib/drafts/record-drafts.ts).
  const scope = useMemo(() => styleCardDraftScope(styleCardId, "wash-care", !sampleCardId), [styleCardId, sampleCardId]);
  const [server, setServer] = useState<{ key: string; value: Record<string, string> } | null>(null);
  const draft = useRecordDraft(scope, server, form, setForm);

  useEffect(() => {
    let stale = false;
    const key = scope ? draftKey(scope) : "";
    (async () => {
      setLoading(true);
      try {
        const r = sampleCardId ? await plmApi.sampleWashCare.get(sampleCardId) : await plmApi.styleWashCare.get(styleCardId!);
        const next: Record<string, string> = {};
        FIELDS.forEach((f) => { next[f.key] = r?.[f.key] || ""; });
        if (!stale) setServer({ key, value: next });
      } catch {
        const next: Record<string, string> = {};
        FIELDS.forEach((f) => { next[f.key] = ""; });
        if (!stale) setServer({ key, value: next });
      } finally {
        if (!stale) setLoading(false);
      }
    })();
    return () => { stale = true; }; // a late response for a previous card is never applied
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleCardId, sampleCardId]);

  const save = async () => {
    const savedValue = form;
    setSaving(true);
    try {
      if (sampleCardId) await plmApi.sampleWashCare.upsert(sampleCardId, form);
      else await plmApi.styleWashCare.upsert(styleCardId!, form);
      toast.success("Wash & Care saved");
      draft.markSaved(savedValue);
    } catch (e: any) {
      toast.error(e.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  if (loading || !draft.ready) return <p className="text-sm text-muted-foreground py-8 text-center">Loading...</p>;

  return (
    <div className="rounded-md border p-4 max-w-xl space-y-3">
      {FIELDS.map((f) => (
        <div key={f.key} className="grid grid-cols-3 items-center gap-3">
          <Label className="text-sm text-muted-foreground">{f.label}</Label>
          <div className="col-span-2">
            <Select value={form[f.key] || ""} onValueChange={(v) => setForm((s) => ({ ...s, [f.key]: v }))}>
              <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Select instruction" /></SelectTrigger>
              <SelectContent>{WASH_CARE_OPTIONS[f.key].map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
        {scope && <DraftNotice draft={draft} />}
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving..." : "Save"}</Button>
      </div>
    </div>
  );
}
