"use client";

// Company Working Days: seven checkboxes, Sunday … Saturday (checked = a working day, unchecked = a weekly off-day).
// Used by the Companies screen's Create form and the company details dialog. Values are weekdays 0 = Sunday … 6 =
// Saturday (lib/plm/working-days.ts — the same set the schedulers use).
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { WEEKDAY_NAMES } from "@/lib/plm/working-days";

export function WorkingDaysField({ value, onChange, disabled, error, idPrefix = "working-day" }: {
  value: number[];
  onChange: (days: number[]) => void;
  disabled?: boolean;
  error?: string | null;
  idPrefix?: string;
}) {
  const toggle = (day: number, on: boolean) => onChange((on ? [...value, day] : value.filter((d) => d !== day)).filter((d, i, a) => a.indexOf(d) === i).sort((a, b) => a - b));
  return (
    <fieldset className="grid gap-1" data-working-days-field>
      <legend className="mb-1 text-sm font-medium">Working Days</legend>
      <div className={cn("w-60 rounded-md border bg-background px-2 py-1.5", error && "border-destructive")} role="group" aria-label="Working Days">
        {WEEKDAY_NAMES.map((name, day) => (
          <label key={day} htmlFor={`${idPrefix}-${day}`} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm">
            <Checkbox id={`${idPrefix}-${day}`} checked={value.includes(day)} disabled={disabled} aria-label={name} data-weekday={day}
              onCheckedChange={(v) => toggle(day, v === true)} />
            {name}
          </label>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">Checked days are working days. Planned schedules (e.g. Sampling Flows) skip the others.</p>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </fieldset>
  );
}
