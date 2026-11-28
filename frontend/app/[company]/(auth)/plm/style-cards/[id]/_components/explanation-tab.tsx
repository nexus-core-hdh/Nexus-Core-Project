"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Save } from "lucide-react";
import { plmApi } from "@/lib/nexuscore-api";
import { useRecordDraft } from "@/hooks/use-record-draft";
import { DraftNotice } from "@/components/forms/draft-notice";
import { draftKey } from "@/lib/drafts/record-drafts";
import { styleCardDraftScope } from "./draft-scope";

// The existing single StyleCard.explanations free-text field, moved out of General into its
// own tab to match the reference screenshot's tab list — same field/data, same save path
// (plmApi.styleCards.update), no schema change. Reused wholesale for Sample Card's own
// independent `explanations` column (SampleCard.explanations) via the optional `sampleCardId`
// prop — whichever id is provided decides the save target; the two never mix.
export function ExplanationTab({ styleCardId, sampleCardId, card, onReloadCard }: { styleCardId?: string; sampleCardId?: string; card: any; onReloadCard: () => void }) {
  const [text, setText] = useState(card.explanations || "");
  const [saving, setSaving] = useState(false);

  // Unsaved text is kept per Style Card while the user is on another tab (lib/drafts/record-drafts.ts);
  // a card reload never overwrites it. Sample Card mode keeps its previous behaviour (no draft).
  const scope = useMemo(() => styleCardDraftScope(styleCardId, "explanation", !sampleCardId), [styleCardId, sampleCardId]);
  const server = useMemo(() => ({ key: scope ? draftKey(scope) : "", value: (card.explanations || "") as string }), [scope, card]);
  const draft = useRecordDraft(scope, server, text, setText);

  const save = async () => {
    const savedValue = text;
    setSaving(true);
    try {
      if (sampleCardId) await plmApi.sampleCards.update(sampleCardId, { explanations: text });
      else await plmApi.styleCards.update(styleCardId!, { explanations: text });
      toast.success("Saved");
      draft.markSaved(savedValue);
      onReloadCard();
    } catch (e: any) {
      toast.error(e.message || "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <Textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder="Notes about this style..." />
      <div className="flex flex-wrap items-center justify-end gap-3">
        {scope && <DraftNotice draft={draft} />}
        <Button size="sm" onClick={save} disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving..." : "Save"}</Button>
      </div>
    </div>
  );
}
