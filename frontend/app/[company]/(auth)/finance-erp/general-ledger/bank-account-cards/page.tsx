"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, List, Lock, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { ManagedGrid, type ManagedColumn } from "@/components/finance-erp/managed-grid";
import { CARD_INPUT as INPUT, Check, FieldRow, ForexBreakdownTab } from "@/components/finance-erp/bank-card-parts";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { BANK_ACCOUNT_CARD_PATH, BANK_ACCOUNT_CARDS_LIST_PATH, BANK_CARD_PATH, amount, codeName, monthName, typeNoLabel } from "@/lib/finance-erp/general-ledger/bank-card";
import { cn } from "@/lib/utils";

// Bank Account Card — one FI_BankAccount of a bank (legacyErpApi.bankAccountCards / bank-card.service.ts).
// Legacy layout: Code + name header; General (Name, Access / Special Code, Forex, Credit Card, Interest /
// Stoppage / Fund Rate, Account No, IBAN, In Use), Credit Info (credit / cheque credit / bond credit /
// guarantee letter limits and rates), and the read-only Integration (FI_BankAccountIA), Monthly, Status
// and Forex Balance Breakdowns (FI_BankAccountTotal) tabs. The legacy account-type labels for
// TypeNo / TotalType are not mapped, so those show "Type N". A new card is created from its bank's
// Bank Accounts list (?bankId=).

type Form = Record<string, any>;
const NUMBER_FIELDS: Array<[string, string]> = [
  ["interestRate", "Interest Rate"], ["withholdingRate", "Stoppage Rate"], ["fundRate", "Fund Rate"],
  ["creditLimit", "Credit Limit"], ["creditInterestRate", "Credit Interest Rate"],
  ["chequeCreditLimit", "Cheque Credit Limit"], ["chequeCreditMargin", "Cheque Credit Margin"], ["chequeCreditInterestRate", "Cheque Credit Interest Rate"],
  ["boundCreditLimit", "Bond Credit Limit"], ["boundCreditMargin", "Bond Credit Margin"], ["boundCreditInterestRate", "Bond Credit Interest Rate"],
  ["guaranteeLetterLimit", "Guarantee Letter Limit"],
];
const EMPTY: Form = {
  accountCode: "", accountName: "", accessCode: "", specialCode: "", forexId: null, forexLabel: "", forCreditCard: false, isCreditAccount: false,
  accountNo: "", ibanNo: "", inUse: true, ...Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, ""])),
};
const s = (v: unknown) => (v == null ? "" : String(v));
const formOf = (h: any): Form => ({
  accountCode: s(h.accountCode), accountName: s(h.accountName), accessCode: s(h.accessCode), specialCode: s(h.specialCode),
  forexId: h.forexId ?? null, forexLabel: s(h.forexCode), forCreditCard: !!h.forCreditCard, isCreditAccount: !!h.isCreditAccount,
  accountNo: s(h.accountNo), ibanNo: s(h.ibanNo), inUse: !!h.inUse, ...Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, s(h[k])])),
});

const INTEGRATION_COLUMNS: ManagedColumn<any>[] = [
  { key: "type", label: "Account Type", width: 150, value: (r) => typeNoLabel(r.typeNo) },
  { key: "glAccountCode", label: "Account Code", width: 130, value: (r) => r.glAccountCode },
  { key: "glAccountName", label: "Account Name", width: 200, value: (r) => r.glAccountName },
  { key: "costCenterCode", label: "Cost Center Code", width: 110, value: (r) => r.costCenterCode },
  { key: "costCenterName", label: "Cost Center Name", width: 150, value: (r) => r.costCenterName },
  { key: "inUse", label: "In Use", width: 70, align: "center", value: (r) => (r.inUse ? "Yes" : "No") },
];
const STATUS_COLUMNS: ManagedColumn<any>[] = [
  { key: "type", label: "Type", width: 150, value: (r) => typeNoLabel(r.totalType) },
  { key: "forex", label: "Forex", width: 70, value: (r) => r.forexCode },
  { key: "debit", label: "Debit", width: 130, align: "right", value: (r) => amount(r.debit) },
  { key: "credit", label: "Credit", width: 130, align: "right", value: (r) => amount(r.credit) },
];
const MONTHLY_COLUMNS: ManagedColumn<any>[] = [
  { key: "year", label: "Year", width: 70, value: (r) => r.year ?? "" },
  { key: "month", label: "Month", width: 110, value: (r) => monthName(r.month) },
  { key: "debit", label: "Debit", width: 130, align: "right", value: (r) => amount(r.debit) },
  { key: "credit", label: "Credit", width: 130, align: "right", value: (r) => amount(r.credit) },
  { key: "balance", label: "Balance", width: 130, align: "right", value: (r) => amount(r.balance) },
];
const sum = (rows: any[], k: string) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);

function useRows(fetch: () => Promise<any>, deps: unknown[]) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.resolve().then(fetch).then((r: any) => live && setRows(Array.isArray(r) ? r : [])).catch(() => live && setRows([])).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { rows, loading };
}

const SELECT = "h-[22px] rounded-[2px] border border-input bg-background px-1 text-[12px]";

function IntegrationTab({ id }: { id: number }) {
  const { rows, loading } = useRows(() => legacyErpApi.bankAccountCards.integration(id), [id]);
  return (
    <div className="flex min-h-[300px] flex-1 flex-col rounded-sm border">
      <ManagedGrid storageKey="bankAccountIntegration" columns={INTEGRATION_COLUMNS} rows={rows} rowKey={(r) => r.id} required="type" loading={loading} testId="bac-integration"
        empty={<p className="p-4 text-[12px] text-muted-foreground">No integration accounts recorded for this bank account.</p>} />
      <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
        Read only: the legacy account-type list (CHS-Current Account, THS-Collection Bonds, …) is not yet mapped to the stored type numbers, so rows are shown as recorded and can't be added here.
      </p>
    </div>
  );
}

function StatusTab({ id, years }: { id: number; years: number[] }) {
  const [year, setYear] = useState<number | null>(null);
  const [forexId, setForexId] = useState<number | null>(null);
  const [forexes, setForexes] = useState<any[]>([]);
  useEffect(() => { Promise.resolve().then(() => legacyErpApi.lookupTable("forex")).then((r: any) => setForexes(Array.isArray(r) ? r : [])).catch(() => {}); }, []);
  const { rows, loading } = useRows(() => legacyErpApi.bankAccountCards.status(id, { year, forexId }), [id, year, forexId]);
  return (
    <div className="flex min-h-[300px] flex-1 flex-col rounded-sm border">
      <ManagedGrid storageKey="bankAccountStatus" columns={STATUS_COLUMNS} rows={rows} rowKey={(r) => `${r.totalType}-${r.forexId ?? ""}`} required="type" loading={loading} testId="bac-status"
        footer={{ debit: amount(sum(rows, "debit")), credit: amount(sum(rows, "credit")) }}
        empty={<p className="p-4 text-[12px] text-muted-foreground">No totals recorded for this bank account.</p>} />
      <div className="flex flex-wrap items-center gap-4 border-t px-2 py-1.5">
        <label className="flex items-center gap-2">Year
          <select aria-label="Status year" className={SELECT} value={year ?? ""} onChange={(e) => setYear(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">Forex
          <select aria-label="Status forex" className={SELECT} value={forexId ?? ""} onChange={(e) => setForexId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All</option>{forexes.map((f: any) => <option key={f.id} value={f.id}>{f.code ?? f.name}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

function MonthlyTab({ id, years, types }: { id: number; years: number[]; types: number[] }) {
  const [year, setYear] = useState<number | null>(null);
  const [type, setType] = useState<number | null>(null);
  const { rows, loading } = useRows(() => legacyErpApi.bankAccountCards.monthly(id, { year, type }), [id, year, type]);
  return (
    <div className="flex min-h-[300px] flex-1 flex-col rounded-sm border">
      <ManagedGrid storageKey="bankAccountMonthly" columns={MONTHLY_COLUMNS} rows={rows} rowKey={(r) => `${r.year}-${r.month}`} loading={loading} testId="bac-monthly"
        footer={{ month: "Total", debit: amount(sum(rows, "debit")), credit: amount(sum(rows, "credit")), balance: amount(sum(rows, "balance")) }}
        empty={<p className="p-4 text-[12px] text-muted-foreground">No monthly totals recorded for this bank account.</p>} />
      <div className="flex flex-wrap items-center gap-4 border-t px-2 py-1.5">
        <label className="flex items-center gap-2">Year
          <select aria-label="Monthly year" className={SELECT} value={year ?? ""} onChange={(e) => setYear(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">Type
          <select aria-label="Monthly type" className={SELECT} value={type ?? ""} onChange={(e) => setType(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All types</option>{types.map((t) => <option key={t} value={t}>{typeNoLabel(t)}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}

export default function BankAccountCardPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id");
  const initialBankId = Number(params.get("bankId")) || null;
  const client = legacyErpApi.bankAccountCards;
  const [header, setHeader] = useState<any | null>(null);
  const [bank, setBank] = useState<any | null>(null);
  const [id, setId] = useState<number | null>(initialId ? Number(initialId) : null);
  useWorkspaceRecordId(id);
  const [form, setForm] = useState<Form>(EMPTY);
  const saved = useRef<Form>(EMPTY);
  const [loading, setLoading] = useState(!!initialId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tab, setTab] = useState("General");
  const [findCode, setFindCode] = useState("");
  const [meta, setMeta] = useState<{ years: number[]; types: number[] }>({ years: [], types: [] });
  const readOnly = !!header?.readOnly || !!bank?.readOnly;
  const set = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));
  useWorkspaceTabTitle(header ? `Bank Account Card - ${header.accountCode}` : "New Bank Account Card");

  const bankId = header?.bankId ?? initialBankId;
  useEffect(() => {
    if (!bankId) return;
    Promise.resolve().then(() => legacyErpApi.bankCards.get(bankId)).then(setBank).catch(() => setBank(null));
  }, [bankId]);
  useEffect(() => {
    if (!id) return;
    Promise.resolve().then(() => client.totalsMeta(id)).then((m: any) => setMeta({ years: m?.years ?? [], types: m?.types ?? [] })).catch(() => {});
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (h: any) => { setHeader(h); const f = formOf(h); setForm(f); saved.current = f; setId(h.id); setFindCode(h.accountCode ?? ""); };
  const load = async (accountId: number) => {
    setLoading(true); setLoadError(null);
    try { apply(await client.get(accountId)); } catch (e: any) { setLoadError(e?.message || "Could not load the bank account card"); } finally { setLoading(false); }
  };
  useEffect(() => { if (initialId) void load(Number(initialId)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (readOnly) return;
    if (!form.accountCode.trim()) { toast.error("Code is required"); return; }
    if (!form.accountName.trim()) { toast.error("Name is required"); return; }
    for (const [k, label] of NUMBER_FIELDS) {
      if (String(form[k]).trim() !== "" && !(Number(form[k]) >= 0)) { toast.error(`${label} must be a number of 0 or more`); return; }
    }
    const dto: Record<string, any> = {
      accountCode: form.accountCode, accountName: form.accountName, accessCode: form.accessCode, specialCode: form.specialCode, forexId: form.forexId,
      forCreditCard: form.forCreditCard, isCreditAccount: form.isCreditAccount, accountNo: form.accountNo, ibanNo: form.ibanNo, inUse: form.inUse,
      ...Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, String(form[k]).trim() === "" ? null : Number(form[k])])),
    };
    setSaving(true);
    try {
      if (id) { apply(await client.update(id, dto)); toast.success("Saved"); }
      else {
        if (!bankId) { toast.error("Open the new card from its bank's Bank Accounts list"); return; }
        const h = await client.create({ ...dto, bankId }); apply(h); toast.success(`Bank account ${h.accountCode} created`);
      }
    } catch (e: any) {
      toast.error(e?.message || "Could not save the bank account card");
    } finally { setSaving(false); }
  };
  const remove = async () => {
    setConfirmDelete(false);
    if (!id) return;
    try { await client.delete(id); toast.success(`Bank account ${header?.accountCode} deleted`); navigateOrOpenTab(router, `${BANK_ACCOUNT_CARDS_LIST_PATH}?bankId=${bankId}`); }
    catch (e: any) { toast.error(e?.message || "Could not delete the bank account card"); }
  };
  const find = async () => {
    const code = findCode.trim();
    if (!code) { navigateOrOpenTab(router, BANK_ACCOUNT_CARDS_LIST_PATH); return; }
    try { const r: any = await client.getByCode(code); navigateOrOpenTab(router, `${BANK_ACCOUNT_CARD_PATH}?id=${r.id}`); }
    catch { toast.error(`No bank account card with code ${code}`); }
  };

  const dirty = !readOnly && JSON.stringify(form) !== JSON.stringify(saved.current);
  useWorkspaceDirty(dirty, async () => { await save(); });

  if (loadError || (!initialId && !initialBankId)) {
    return (
      <div className="p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><Lock /></EmptyMedia>
            <EmptyTitle>Bank account card not available</EmptyTitle>
            <EmptyDescription>{loadError ?? "Open a bank account card, or use a Bank Card's Bank Accounts list to add one."}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, BANK_ACCOUNT_CARDS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />Bank Account Cards</Button>
        </Empty>
      </div>
    );
  }

  const btn = "h-7 px-2 text-xs";
  const numberInput = (k: string, label: string) => (
    <FieldRow label={label} htmlFor={`bac-${k}`} key={k}>
      <input id={`bac-${k}`} inputMode="decimal" value={form[k]} onChange={(e) => set(k, e.target.value)} className={cn(INPUT, "max-w-[110px] text-right")} />
    </FieldRow>
  );

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-1">
        {bank && (
          <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => navigateOrOpenTab(router, `${BANK_CARD_PATH}?id=${bank.id}`)} data-testid="bac-bank">
            Bank {bank.bankCode} — {bank.bankName}
          </button>
        )}
        {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Shared legacy bank — read only</Badge>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, bankId ? `${BANK_ACCOUNT_CARDS_LIST_PATH}?bankId=${bankId}` : BANK_ACCOUNT_CARDS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />List</Button>
          {bankId && <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${BANK_ACCOUNT_CARD_PATH}?mode=create&bankId=${bankId}`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>}
          {!readOnly && <Button size="sm" className={btn} onClick={save} disabled={saving || loading} data-testid="bac-save"><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>}
          {id && !readOnly && <Button variant="outline" size="sm" className={cn(btn, "text-destructive hover:text-destructive")} onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>}
          {id && <Button variant="ghost" size="sm" className={btn} onClick={() => load(id)} aria-label="Refresh" disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-sm border bg-background px-3 py-2">
        <div className="flex items-center gap-2">
          <label htmlFor="bac-code" className="text-[14px] font-semibold">Code</label>
          <div className="relative w-[230px]">
            {id ? (
              <input id="bac-code" value={findCode} onChange={(e) => setFindCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && find()} className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} title="Type another code and press Enter to open it" />
            ) : (
              <input id="bac-code" maxLength={25} value={form.accountCode} onChange={(e) => set("accountCode", e.target.value)} className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} />
            )}
            <button type="button" onClick={find} aria-label="Find a bank account card" className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"><Search className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        <span className="text-[14px] font-semibold" data-testid="bac-title">{form.accountName}</span>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="h-7 w-fit rounded-none bg-transparent p-0">
          {["General", "Credit Info", "Integration", "Monthly", "Status", "Forex Balance Breakdowns"].map((t) => (
            <TabsTrigger key={t} value={t} className="h-7 rounded-none rounded-t-sm border border-b-0 px-3 text-[12px] data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-none">{t}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="General" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={readOnly || loading} className="grid grid-cols-1 gap-x-8 gap-y-1 lg:grid-cols-[minmax(0,420px)_auto]">
            <div className="space-y-1">
              <FieldRow label="Name" htmlFor="bac-name"><input id="bac-name" maxLength={250} value={form.accountName} onChange={(e) => set("accountName", e.target.value)} className={cn(INPUT, "max-w-[260px]")} /></FieldRow>
              <FieldRow label="Access Code" htmlFor="bac-access"><input id="bac-access" maxLength={15} value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[130px]")} /></FieldRow>
              <FieldRow label="Special Code" htmlFor="bac-special"><input id="bac-special" maxLength={15} value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[130px]")} /></FieldRow>
              <FieldRow label="Forex">
                <div className="max-w-[130px] [&_input]:h-[22px] [&_input]:text-[12px]">
                  {readOnly ? <input value={form.forexLabel} disabled className={INPUT} aria-label="Forex" /> : (
                    <MasterAutocompleteField label="Forex" compact masterKey="forex" displayValue={form.forexLabel}
                      onSelect={(o) => setForm((p) => ({ ...p, forexId: Number(o.id), forexLabel: o.code ?? o.name ?? "" }))}
                      onClear={() => setForm((p) => ({ ...p, forexId: null, forexLabel: "" }))} />
                  )}
                </div>
              </FieldRow>
              <FieldRow label="Credit Card"><Check label="" checked={form.forCreditCard} onChange={(v) => set("forCreditCard", v)} testId="bac-credit-card" /></FieldRow>
              {numberInput("interestRate", "Interest Rate")}
              {numberInput("withholdingRate", "Stoppage Rate")}
              {numberInput("fundRate", "Fund Rate")}
              <FieldRow label="Account No" htmlFor="bac-account-no"><input id="bac-account-no" maxLength={50} value={form.accountNo} onChange={(e) => set("accountNo", e.target.value)} className={cn(INPUT, "max-w-[260px]")} /></FieldRow>
              <FieldRow label="IBAN" htmlFor="bac-iban"><input id="bac-iban" maxLength={50} value={form.ibanNo} onChange={(e) => set("ibanNo", e.target.value)} className={cn(INPUT, "max-w-[260px]")} /></FieldRow>
            </div>
            <div><Check label="In Use" checked={form.inUse} onChange={(v) => set("inUse", v)} testId="bac-in-use" /></div>
          </fieldset>
        </TabsContent>

        <TabsContent value="Credit Info" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={readOnly || loading} className="max-w-[420px] space-y-1">
            <FieldRow label="Credit Account"><Check label="" checked={form.isCreditAccount} onChange={(v) => set("isCreditAccount", v)} testId="bac-credit-account" /></FieldRow>
            {NUMBER_FIELDS.slice(3).map(([k, label]) => numberInput(k, label))}
          </fieldset>
        </TabsContent>

        <TabsContent value="Integration" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <IntegrationTab id={id} /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
        </TabsContent>
        <TabsContent value="Monthly" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <MonthlyTab id={id} years={meta.years} types={meta.types} /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
        </TabsContent>
        <TabsContent value="Status" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <StatusTab id={id} years={meta.years} /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
        </TabsContent>
        <TabsContent value="Forex Balance Breakdowns" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <ForexBreakdownTab storageKey="bankAccountForexBreakdown" testId="bac-forex" load={(yearBased) => client.forexBreakdown(id, { yearBased })}
            note="Every account type combined (the legacy type labels are not mapped yet)." /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete bank account card {header?.accountCode}?</AlertDialogTitle>
            <AlertDialogDescription>The account is removed from the list (soft delete). This is refused while receipts, cheques or other records still refer to it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={remove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
