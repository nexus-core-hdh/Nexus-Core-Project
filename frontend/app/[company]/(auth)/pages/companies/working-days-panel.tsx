"use client";

// Companies → View company → Working Days: the company's saved weekly calendar, editable.
//   • your own company        → PUT /company (needs company:update — the backend checks);
//   • another company (only offered to a platform-owner user who may register companies)
//                             → PUT /companies/:id/working-days (companies:create + platform owner, checked again).
// Shows what the server saved (its answer), so reopening shows exactly the saved selection.
import * as React from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { companiesApi } from "@/lib/api";
import { WorkingDaysField } from "@/components/companies/working-days-field";
import { WORKING_DAYS_REQUIRED } from "@/lib/companies/company-details";
import { workingDaysOrDefault } from "@/lib/plm/working-days";

export function WorkingDaysPanel({ companyId, own, saved, onSaved }: {
  companyId: string;
  /** The signed-in user's own company (else: a platform administrator editing another company). */
  own: boolean;
  saved: number[] | undefined;
  onSaved: (days: number[]) => void;
}) {
  const savedDays = React.useMemo(() => workingDaysOrDefault(saved), [saved]);
  const [days, setDays] = React.useState<number[]>(savedDays);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => { setDays(savedDays); setError(null); }, [savedDays]);
  const changed = days.join(",") !== savedDays.join(",");

  const save = async () => {
    if (saving) return;
    if (!days.length) { setError(WORKING_DAYS_REQUIRED); return; }
    setSaving(true);
    setError(null);
    try {
      const r: any = own ? await companiesApi.updateOwnCompany({ workingDays: days }) : await companiesApi.setWorkingDays(companyId, days);
      const next = workingDaysOrDefault((r?.data ?? r)?.workingDays);
      onSaved(next);
      toast.success("Working Days saved");
    } catch (e: any) {
      setError(e?.message || "Working Days were not saved");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 border-t pt-3" data-working-days-panel>
      <WorkingDaysField value={days} onChange={(d) => { setDays(d); setError(null); }} disabled={saving} error={error} idPrefix={`wd-${companyId}`} />
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={!changed || saving}>{saving ? <><Loader2 className="animate-spin" /> Saving...</> : "Save Working Days"}</Button>
        {changed && !saving && <Button size="sm" variant="ghost" onClick={() => { setDays(savedDays); setError(null); }}>Undo</Button>}
      </div>
    </div>
  );
}
