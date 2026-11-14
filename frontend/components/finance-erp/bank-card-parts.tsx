"use client";

import { useEffect, useState } from "react";
import { ManagedGrid, type ManagedColumn } from "@/components/finance-erp/managed-grid";
import { amount, monthName } from "@/lib/finance-erp/general-ledger/bank-card";

// Shared pieces of the Bank Card / Bank Account Card screens: legacy-style field rows, checkboxes and
// the Forex Balance Breakdowns tab (FI_BankAccountTotal, read-only).

export const CARD_INPUT = "h-[22px] w-full rounded-[2px] border border-input bg-background px-1.5 text-[12px] outline-none focus:border-primary disabled:bg-muted/40 disabled:text-foreground";

export function FieldRow({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[110px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="truncate text-right text-[12px] text-foreground/80">{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Check({ label, checked, onChange, testId }: { label: string; checked: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label className="flex items-center gap-2 text-[12px]">
      <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {label}
    </label>
  );
}

const BREAKDOWN_COLUMNS: ManagedColumn<any>[] = [
  { key: "year", label: "Year", width: 70, value: (r) => r.year ?? "" },
  { key: "month", label: "Month", width: 110, value: (r) => monthName(r.month) },
  { key: "forex", label: "Forex", width: 70, value: (r) => r.forexCode },
  { key: "credit", label: "Credit", width: 120, align: "right", value: (r) => amount(r.credit) },
  { key: "debit", label: "Debit", width: 120, align: "right", value: (r) => amount(r.debit) },
  { key: "balance", label: "Balance", width: 120, align: "right", value: (r) => amount(r.balance) },
];

/** Forex Balance Breakdowns: month (and year when "Year Based Breakdowns") × forex totals with a Total row. */
export function ForexBreakdownTab({ load, storageKey, testId, note }: { load: (yearBased: boolean) => Promise<any>; storageKey: string; testId: string; note?: React.ReactNode }) {
  const [yearBased, setYearBased] = useState(false);
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.resolve().then(() => load(yearBased))
      .then((r: any) => live && setRows(Array.isArray(r) ? r : [])).catch(() => live && setRows([])).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [yearBased]); // eslint-disable-line react-hooks/exhaustive-deps
  const sum = (k: string) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  return (
    <div className="flex min-h-[300px] flex-1 flex-col rounded-sm border">
      <ManagedGrid storageKey={storageKey} columns={BREAKDOWN_COLUMNS} rows={rows} rowKey={(r) => `${r.year ?? ""}-${r.month}-${r.forexId ?? ""}`} loading={loading} testId={testId}
        footer={{ month: "Total", credit: amount(sum("credit")), debit: amount(sum("debit")), balance: amount(sum("balance")) }}
        empty={<p className="p-4 text-[12px] text-muted-foreground">No balance totals recorded yet.</p>} />
      <div className="flex flex-wrap items-center gap-4 border-t px-2 py-1.5">
        <Check label="Year Based Breakdowns" checked={yearBased} onChange={setYearBased} testId={`${testId}-year-based`} />
        {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
      </div>
    </div>
  );
}
