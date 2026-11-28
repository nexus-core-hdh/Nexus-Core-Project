"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, List, Lock, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListButton } from "@/components/shared/list-button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { AutocompleteTextCell, type AutocompleteOption } from "@/components/legacy-erp/autocomplete-text-cell";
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
// guarantee letter limits and rates), Integration (FI_BankAccountIA — GL account / cost center / In Use per
// account type, edited in place), and the read-only Monthly, Status and Forex Balance Breakdowns
// (FI_BankAccountTotal). Account-type names come from bank-account-types.config.ts (empty until the
// legacy type numbers are confirmed; until then stored types show as "Type N"). A new card is created from its bank's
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

/** Legacy type name, or the stored number clearly marked as unverified. */
const typeText = (n: number | null | undefined, label?: string | null) => label || `${typeNoLabel(n)} (unverified)`;
const sum = (rows: any[], k: string) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
const SELECT = "h-[22px] rounded-[2px] border border-input bg-background px-1 text-[12px]";
const LOOKUP_CELL = "h-[22px] [&_input]:h-[22px]! [&_input]:px-1.5! [&_input]:text-[12px]! [&_input]:font-normal!";

function useRows(fetch: () => Promise<any>, deps: unknown[], enabled = true) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    if (!enabled) { setRows([]); setLoading(false); return; }
    let live = true;
    setLoading(true);
    setRows([]); // never show the previous account's / filter's rows while the new ones load
    Promise.resolve().then(fetch)
      .then((r: any) => live && setRows(Array.isArray(r) ? r : []))
      .catch((e: any) => { if (live) { setRows([]); setError(e?.message || "Could not load the totals"); } })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { rows, loading, error };
}

/**
 * Integration (FI_BankAccountIA): one row per account type with its GL Account Code / Name, Cost Center
 * Code / Name and In Use — edited in place, each change saved at once (inserted on the first save of a
 * type). Rows come from the server: the confirmed types (bank-account-types.config.ts) plus any stored.
 */
function IntegrationTab({ id, readOnly }: { id: number; readOnly: boolean }) {
  const api = legacyErpApi.bankAccountCards;
  const [data, setData] = useState<{ typesConfirmed: boolean; unconfirmedLabels: string[]; rows: any[] }>({ typesConfirmed: true, unconfirmedLabels: [], rows: [] });
  const shape = (r: any) => ({ typesConfirmed: !!r?.typesConfirmed, unconfirmedLabels: Array.isArray(r?.unconfirmedLabels) ? r.unconfirmedLabels : [], rows: Array.isArray(r?.rows) ? r.rows : [] });
  const [loading, setLoading] = useState(true);
  const [glOptions, setGlOptions] = useState<AutocompleteOption[]>([]);
  const [ccOptions, setCcOptions] = useState<AutocompleteOption[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  // A pick already saved — the blur that follows it must not save again from the stale row.
  const picked = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.resolve().then(() => api.integration(id))
      .then((r: any) => live && setData(shape(r)))
      .catch((e: any) => { if (live) { setData({ typesConfirmed: true, unconfirmedLabels: [], rows: [] }); toast.error(e?.message || "Could not load the integration accounts"); } })
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (readOnly) return;
    Promise.resolve().then(() => legacyErpApi.glAccounts.list())
      .then((r: any) => setGlOptions((Array.isArray(r) ? r : []).filter((a: any) => a.inUse).map((a: any) => ({ id: String(a.id), code: a.accountCode, name: a.accountName })))).catch(() => {});
    Promise.resolve().then(() => legacyErpApi.lookupTable("cost-center"))
      .then((r: any) => setCcOptions((Array.isArray(r) ? r : []).map((o: any) => ({ id: String(o.id), code: o.code ?? o.name, name: o.name })))).catch(() => {});
  }, [readOnly]);

  const save = async (typeNo: number, patch: { glAccountId?: number | null; costCenterId?: number | null; inUse?: boolean }) => {
    try {
      const r: any = await api.updateIntegration(id, typeNo, patch);
      setData(shape(r));
      setDrafts((d) => { const n = { ...d }; delete n[`gl${typeNo}`]; delete n[`cc${typeNo}`]; return n; });
    } catch (e: any) {
      toast.error(e?.message || "The integration account could not be saved");
      setDrafts((d) => { const n = { ...d }; delete n[`gl${typeNo}`]; delete n[`cc${typeNo}`]; return n; });
    }
  };
  const lookupCell = (r: any, kind: "gl" | "cc") => {
    const code = kind === "gl" ? r.glAccountCode : r.costCenterCode;
    const current = kind === "gl" ? r.glAccountId : r.costCenterId;
    const field = kind === "gl" ? "glAccountId" : "costCenterId";
    // Locked: read-only card, or a legacy type whose stored number is not verified (nothing can be saved).
    if (readOnly || !r.editable) return code ?? "";
    const key = `${kind}${r.typeNo}`;
    const options = kind === "gl" ? glOptions : ccOptions;
    return (
      <div className={LOOKUP_CELL} onClick={(e) => e.stopPropagation()}>
        <AutocompleteTextCell
          value={drafts[key] ?? code ?? ""}
          options={options}
          showDropdownIcon startOpen={false} openOnFocus popoverClassName="min-w-[320px]" placeholder=""
          onChange={(v) => setDrafts((d) => ({ ...d, [key]: v }))}
          onCancel={() => setDrafts((d) => { const n = { ...d }; delete n[key]; return n; })}
          onSelectOption={(o) => { picked.current = key; void save(r.typeNo, { [field]: Number(o.id) }); }}
          onCommit={(v) => {
            if (picked.current === key) { picked.current = null; return; }
            const t = v.trim().toLowerCase();
            if (!t) { if (current != null) void save(r.typeNo, { [field]: null }); else setDrafts((d) => { const n = { ...d }; delete n[key]; return n; }); return; }
            if (t === String(code ?? "").toLowerCase()) { setDrafts((d) => { const n = { ...d }; delete n[key]; return n; }); return; }
            const match = options.find((o) => String(o.code ?? "").toLowerCase() === t);
            if (match) { void save(r.typeNo, { [field]: Number(match.id) }); return; }
            setDrafts((d) => { const n = { ...d }; delete n[key]; return n; });
            toast.error(`No ${kind === "gl" ? "account" : "cost center"} with code "${v}"`);
          }}
        />
      </div>
    );
  };
  const columns: ManagedColumn<any>[] = [
    { key: "type", label: "Account Type", width: 190, value: (r) => typeText(r.typeNo, r.typeLabel) },
    { key: "glAccountCode", label: "Account Code", width: 140, value: (r) => lookupCell(r, "gl") },
    { key: "glAccountName", label: "Account Name", width: 220, value: (r) => r.glAccountName ?? "" },
    { key: "costCenterCode", label: "Cost Center Code", width: 130, value: (r) => lookupCell(r, "cc") },
    { key: "costCenterName", label: "Cost Center Name", width: 170, value: (r) => r.costCenterName ?? "" },
    {
      key: "inUse", label: "In Use", width: 70, align: "center",
      value: (r) => <input type="checkbox" className="h-3.5 w-3.5 accent-primary" aria-label={`In Use — ${typeText(r.typeNo, r.typeLabel)}`} checked={!!r.inUse} disabled={readOnly || !r.editable}
        title={r.editable ? undefined : "Locked until this type's stored number is verified"}
        onClick={(e) => e.stopPropagation()} onChange={(e) => save(r.typeNo, { inUse: e.target.checked })} />,
    },
  ];
  return (
    <div className="flex min-h-[300px] flex-1 flex-col rounded-sm border">
      <ManagedGrid storageKey="bankAccountIntegration" columns={columns} rows={data.rows} rowKey={(r) => r.key} required="type" loading={loading} testId="bac-integration"
        selectedKey={selected} onSelect={(r) => setSelected(r.key)}
        empty={<p className="p-4 text-[12px] text-muted-foreground">{data.typesConfirmed ? "No account types." : "No integration accounts are stored for this bank account."}</p>} />
      {!data.typesConfirmed && (
        <p className="border-t px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-400" data-testid="bac-integration-unconfirmed">
          Locked until their stored type numbers are verified from the legacy data: {data.unconfirmedLabels.join(", ")}.
        </p>
      )}
    </div>
  );
}

const STATUS_COLUMNS: ManagedColumn<any>[] = [
  { key: "type", label: "Type", width: 190, value: (r) => typeText(r.totalType, r.typeLabel) },
  { key: "forex", label: "Forex", width: 70, value: (r) => r.forexCode ?? "" },
  { key: "debit", label: "Debit", width: 130, align: "right", value: (r) => amount(r.debit) },
  { key: "credit", label: "Credit", width: 130, align: "right", value: (r) => amount(r.credit) },
];

/** Status (FI_BankAccountTotal): Debit / Credit per type and forex; Year and Forex filters; totals. */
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
        empty={<p className="p-4 text-[12px] text-muted-foreground">No totals recorded for this bank account{year || forexId ? " with these filters" : ""}.</p>} />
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

const MONTHLY_COLUMNS: ManagedColumn<any>[] = [
  { key: "month", label: "Month", width: 120, value: (r) => monthName(r.month) },
  { key: "forex", label: "Forex", width: 70, value: (r) => r.forexCode ?? "" },
  { key: "debit", label: "Debit", width: 130, align: "right", value: (r) => amount(r.debit) },
  { key: "credit", label: "Credit", width: 130, align: "right", value: (r) => amount(r.credit) },
  { key: "balance", label: "Balance", width: 130, align: "right", value: (r) => amount(r.balance) },
];

type MonthlyMeta = {
  years: number[]; types: number[]; typeLabels: Record<string, string | null>;
  accounts: Array<{ typeNo: number; glAccountCode: string; glAccountName: string; sharedWith: string[] }>;
};

/**
 * Monthly: the POSTED General Ledger movements of the GL account(s) this bank account's Integration tab
 * maps it to (bank-card.service.ts monthly — the Account Card's own calculation), per month of the chosen
 * year; Type = the Integration Account Type. Its own filter metadata (monthlyMeta), not the legacy totals.
 */
function MonthlyTab({ id }: { id: number }) {
  const [meta, setMeta] = useState<MonthlyMeta>({ years: [], types: [], typeLabels: {}, accounts: [] });
  const [metaLoaded, setMetaLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    setMetaLoaded(false);
    Promise.resolve().then(() => legacyErpApi.bankAccountCards.monthlyMeta(id))
      .then((m: any) => live && setMeta({ years: m?.years ?? [], types: m?.types ?? [], typeLabels: m?.typeLabels ?? {}, accounts: m?.accounts ?? [] }))
      .catch(() => {})
      .finally(() => live && setMetaLoaded(true));
    return () => { live = false; };
  }, [id]);
  const { years, types, typeLabels } = meta;
  const latest = years.length ? years[years.length - 1] : null;
  const [year, setYear] = useState<number | null>(latest);
  // Default to the latest year with data; keep the chosen year while it still exists (e.g. after a reload).
  useEffect(() => { setYear((y) => (y != null && years.includes(y) ? y : latest)); }, [latest, years.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const [type, setType] = useState<number | null>(null);
  useEffect(() => { if (type != null && !types.includes(type)) setType(null); }, [types.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const { rows, loading, error } = useRows(() => legacyErpApi.bankAccountCards.monthly(id, { year: year!, type }), [id, year, type], metaLoaded && year != null);
  return (
    <div className="flex min-h-[220px] flex-1 flex-col" data-testid="bac-monthly-panel">
      <ManagedGrid storageKey="bankAccountMonthly" columns={MONTHLY_COLUMNS} rows={rows} rowKey={(r) => `${r.month}-${r.forexId ?? ""}`} required="month"
        loading={!metaLoaded || loading} testId="bac-monthly"
        footer={{ month: "Total", debit: amount(sum(rows, "debit")), credit: amount(sum(rows, "credit")), balance: amount(sum(rows, "balance")) }}
        empty={error
          ? <p className="px-4 py-3 text-[12px] text-destructive" role="alert" data-testid="bac-monthly-error">Could not load the monthly totals: {error}</p>
          : <p className="px-4 py-3 text-[12px] text-muted-foreground" data-testid="bac-monthly-empty">No monthly totals recorded for this bank account.</p>} />
      <div className="flex shrink-0 flex-wrap items-center gap-4 border-t px-2 py-1.5" data-testid="bac-monthly-filters">
        <label className="flex items-center gap-2">Year
          <select aria-label="Monthly year" className={SELECT} value={year ?? ""} disabled={!years.length} onChange={(e) => setYear(e.target.value ? Number(e.target.value) : null)}>
            {!years.length && <option value="">—</option>}
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">Type
          <select aria-label="Monthly type" className={SELECT} value={type ?? ""} onChange={(e) => setType(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All types</option>{types.map((t) => <option key={t} value={t}>{typeText(t, typeLabels[String(t)])}</option>)}
          </select>
        </label>
        {metaLoaded && (
          <span className="ml-auto text-[11px] text-muted-foreground" data-testid="bac-monthly-source">
            {meta.accounts.length
              ? <>Posted vouchers of {meta.accounts.filter((a) => type == null || a.typeNo === type).map((a) => `${a.glAccountCode} ${a.glAccountName}`).filter((v, i, all) => all.indexOf(v) === i).join(", ")} (Integration)</>
              : "No In Use Integration GL account is mapped to this bank account."}
            {meta.accounts.some((a) => a.sharedWith.length) && (
              <span className="ml-2 text-amber-700 dark:text-amber-400" data-testid="bac-monthly-shared">
                Also mapped to bank account {[...new Set(meta.accounts.flatMap((a) => a.sharedWith))].join(", ")} — totals include its postings.
              </span>
            )}
          </span>
        )}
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
  const [meta, setMeta] = useState<{ years: number[]; types: number[]; typeLabels: Record<string, string | null> }>({ years: [], types: [], typeLabels: {} });
  const [metaLoaded, setMetaLoaded] = useState(false);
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
    let live = true;
    setMeta({ years: [], types: [], typeLabels: {} });
    setMetaLoaded(false);
    Promise.resolve().then(() => client.totalsMeta(id))
      .then((m: any) => live && setMeta({ years: m?.years ?? [], types: m?.types ?? [], typeLabels: m?.typeLabels ?? {} }))
      .catch(() => {})
      .finally(() => live && setMetaLoaded(true));
    return () => { live = false; };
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
          <ListButton href={bankId ? `${BANK_ACCOUNT_CARDS_LIST_PATH}?bankId=${bankId}` : BANK_ACCOUNT_CARDS_LIST_PATH} className={btn} />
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
        <TabsList className="relative z-10 -mb-px h-auto w-fit items-end gap-0.5 rounded-none bg-transparent p-0">
          {["General", "Credit Info", "Integration", "Monthly", "Status", "Forex Balance Breakdowns"].map((t) => (
            <TabsTrigger key={t} value={t}
              className="h-7 flex-none rounded-none rounded-t-sm border border-b-0 border-border bg-muted/40 px-3 py-0 text-[12px] font-normal text-foreground/70 hover:text-foreground data-[state=active]:h-8 data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none">
              {t}
            </TabsTrigger>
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
          {id ? <IntegrationTab id={id} readOnly={readOnly} /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
        </TabsContent>
        <TabsContent value="Monthly" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm rounded-tl-none border bg-background">
          {id ? <MonthlyTab key={id} id={id} /> : <p className="p-4 text-[12px] text-muted-foreground">Save the bank account card first.</p>}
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
