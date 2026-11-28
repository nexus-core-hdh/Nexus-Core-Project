"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, List, Lock, RefreshCw, Save, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListButton } from "@/components/shared/list-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { CARD_INPUT as INPUT, Check, FieldRow, ForexBreakdownTab } from "@/components/finance-erp/bank-card-parts";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { MONTHS, amount } from "@/lib/finance-erp/general-ledger/bank-card";
import {
  ACCOUNT_CARD_PATH, ACCOUNT_TYPE_LABELS, CD_TYPE_LABELS, CHART_OF_ACCOUNTS_PATH, EMPTY_ACCOUNT_FORM,
  accountFormOf, accountPayload, typeOptions, validateAccount, type AccountForm,
} from "@/lib/finance-erp/general-ledger/account-card";
import { cn } from "@/lib/utils";

// Account Card — one GL_Account of the Chart of Accounts (legacyErpApi.glAccounts / gl-account.service.ts),
// opened by the Chart of Accounts' Add (new) and Edit / double-click (?id=). Legacy layout: Code + name
// header; General (Name, In Use, Access Code, Special Code, Explanation, Account Type, Account Type
// (C/D), Forex) saved through the existing create / update calls; Monthly and Forex Balance Breakdowns are
// read-only views of POSTED vouchers (gl-balance.service.ts — the one GL balance calculation). Viewing a
// tab never saves anything.

const SELECT = "h-[22px] rounded-[2px] border border-input bg-background px-1 text-[12px] disabled:bg-muted/40";
const UNMAPPED = "Not mapped: the legacy meaning of this column is not verified";
const THIS_YEAR = new Date().getFullYear();

type Forex = { id: number; code: string };

// Legacy Monthly grid: exact labels and order. `value` null = column not mapped (left blank).
const MONTHLY_COLUMNS: Array<{ key: string; label: string; width: number; align: "left" | "right"; mapped: boolean }> = [
  { key: "month", label: "Months", width: 110, align: "left", mapped: true },
  { key: "forex", label: "Forex", width: 60, align: "left", mapped: true },
  { key: "debit", label: "Debit", width: 120, align: "right", mapped: true },
  { key: "credit", label: "Credit", width: 120, align: "right", mapped: true },
  { key: "balance", label: "Balance", width: 120, align: "right", mapped: true },
  { key: "bt", label: "BT", width: 40, align: "left", mapped: false },
  { key: "balance2", label: "Balance", width: 120, align: "right", mapped: false },
  { key: "bt2", label: "BT", width: 40, align: "left", mapped: false },
  { key: "quantity", label: "Quantity", width: 120, align: "right", mapped: false },
  { key: "quantity2", label: "Quantity", width: 120, align: "right", mapped: false },
];

const ZERO_MONTHS = MONTHS.map((_, i) => ({ month: i + 1, debit: 0, credit: 0, balance: 0 }));

/**
 * Monthly: posted Debit / Credit / Balance (debit − credit) of the account per calendar month of the
 * chosen year; Forex keeps only lines tagged with that currency. A new (unsaved) account has no
 * transactions, so it shows twelve zero months without calling the server.
 */
function MonthlyTab({ id, forexes }: { id: number | null; forexes: Forex[] }) {
  const [year, setYear] = useState(THIS_YEAR);
  const [forexId, setForexId] = useState<number | null>(null);
  const [data, setData] = useState<any | null>(null);
  const [knownYears, setKnownYears] = useState<number[]>([]);
  const [loading, setLoading] = useState(!!id);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setData(null); // never show the previous year's / forex's values while the new ones load
    if (!id) { setLoading(false); return; }
    let live = true;
    setLoading(true);
    Promise.resolve().then(() => legacyErpApi.glAccounts.monthly(id, { year, forexId }))
      .then((r: any) => {
        if (!live) return;
        setData(r);
        if (Array.isArray(r?.years)) setKnownYears((ys) => [...new Set([...ys, ...r.years.map(Number)])]);
      })
      .catch((e: any) => live && setError(e?.message || "Could not load the monthly totals"))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [id, year, forexId]);

  const years = useMemo(() => [...new Set([...knownYears, THIS_YEAR, year])].sort((a, b) => b - a), [knownYears, year]);
  const rows: any[] = id ? (data?.rows ?? []) : ZERO_MONTHS;
  const totals = id ? data?.totals : { debit: 0, credit: 0, balance: 0 };
  const forexCode = forexId == null ? "" : (data?.forexCode ?? forexes.find((f) => f.id === forexId)?.code ?? "");
  const byMonth = new Map(rows.map((r) => [Number(r.month), r]));
  const cell = (r: any | undefined, key: string) => {
    if (!r) return "";
    if (key === "forex") return forexCode;
    if (key === "debit" || key === "credit" || key === "balance") return amount(r[key]);
    return "";
  };
  const cellClass = (c: (typeof MONTHLY_COLUMNS)[number]) => cn("border-r border-border/60 px-1.5 py-[3px] last:border-r-0", c.align === "right" && "text-right tabular-nums");

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="coa-monthly-panel">
      <div className="min-h-[260px] flex-1 overflow-auto">
        <table className="w-full min-w-[960px] table-fixed border-collapse text-[12px]" data-testid="coa-monthly">
          <colgroup>{MONTHLY_COLUMNS.map((c) => <col key={c.key} style={{ width: c.width }} />)}<col /></colgroup>
          <thead className="sticky top-0 z-10 bg-background">
            <tr className="border-b">
              {MONTHLY_COLUMNS.map((c) => (
                <th key={c.key} title={c.mapped ? undefined : UNMAPPED}
                  className={cn("border-r border-border/60 px-1.5 py-1 font-normal", c.align === "right" ? "text-right" : "text-left")}>{c.label}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {error ? (
              <tr><td colSpan={MONTHLY_COLUMNS.length + 1} className="px-3 py-3 text-destructive" role="alert" data-testid="coa-monthly-error">Could not load the monthly totals: {error}</td></tr>
            ) : (
              MONTHS.map((name, i) => {
                const r = byMonth.get(i + 1);
                return (
                  <tr key={name} data-testid="coa-monthly-row" className={i % 2 === 0 ? "bg-sky-50 dark:bg-sky-950/30" : "bg-cyan-50/50 dark:bg-cyan-950/10"}>
                    {MONTHLY_COLUMNS.map((c) => (
                      <td key={c.key} className={cellClass(c)}>{c.key === "month" ? name : loading ? "" : cell(r, c.key)}</td>
                    ))}
                    <td />
                  </tr>
                );
              })
            )}
          </tbody>
          {!error && (
            <tfoot>
              <tr className="font-semibold" data-testid="coa-monthly-total">
                {MONTHLY_COLUMNS.map((c) => (
                  <td key={c.key} className={cn("px-1.5 py-[3px]", c.align === "right" && "text-right tabular-nums")}>
                    {!loading && totals && (c.key === "debit" || c.key === "credit" || c.key === "balance") ? amount(totals[c.key]) : ""}
                  </td>
                ))}
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-t px-2 py-1.5" data-testid="coa-monthly-filters">
        <div className="w-[230px] space-y-1">
          <FieldRow label="Year" htmlFor="coa-monthly-year">
            <select id="coa-monthly-year" aria-label="Monthly year" className={cn(SELECT, "w-[100px]")} value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </FieldRow>
          <FieldRow label="Forex" htmlFor="coa-monthly-forex">
            <select id="coa-monthly-forex" aria-label="Monthly forex" className={cn(SELECT, "w-[100px]")} value={forexId ?? ""} onChange={(e) => setForexId(e.target.value ? Number(e.target.value) : null)}>
              <option value="" />
              {forexes.map((f) => <option key={f.id} value={f.id}>{f.code}</option>)}
            </select>
          </FieldRow>
        </div>
        <span className="max-w-[560px] text-[11px] text-muted-foreground" data-testid="coa-monthly-note">
          {id ? "Posted vouchers only (drafts excluded), calendar months by voucher date, base-currency amounts; Balance = Debit − Credit."
            : "New account — no transactions yet."}
          {" "}BT, the second Balance and the Quantity columns are not mapped (legacy meaning not verified).
        </span>
      </div>
    </div>
  );
}

export default function AccountCardPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = Number(params.get("id")) || null;
  const client = legacyErpApi.glAccounts;
  const [header, setHeader] = useState<any | null>(null);
  const [id, setId] = useState<number | null>(initialId);
  useWorkspaceRecordId(id);
  const [form, setForm] = useState<AccountForm>(EMPTY_ACCOUNT_FORM);
  const saved = useRef<AccountForm>(EMPTY_ACCOUNT_FORM);
  const [loading, setLoading] = useState(!!initialId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState("General");
  const [forexes, setForexes] = useState<Forex[]>([]);
  const set = <K extends keyof AccountForm>(k: K, v: AccountForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  useWorkspaceTabTitle(header ? `Account Card - ${header.accountCode}` : "New Account Card");

  useEffect(() => {
    Promise.resolve().then(() => legacyErpApi.lookupTable("forex"))
      .then((r: any) => setForexes((Array.isArray(r) ? r : []).map((f: any) => ({ id: Number(f.id), code: String(f.code ?? f.name ?? f.id) }))))
      .catch(() => {});
  }, []);

  const apply = (a: any) => { setHeader(a); const f = accountFormOf(a); setForm(f); saved.current = f; setId(Number(a.id)); };
  const load = async (accountId: number) => {
    setLoading(true); setLoadError(null);
    try { apply(await client.get(accountId)); } catch (e: any) { setLoadError(e?.message || "Could not load the account"); } finally { setLoading(false); }
  };
  useEffect(() => { if (initialId) void load(initialId); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    const error = validateAccount(form);
    if (error) { toast.error(error); return; }
    setSaving(true);
    try {
      if (id) { apply(await client.update(id, accountPayload(form))); toast.success("Account updated"); }
      else { const a: any = await client.create(accountPayload(form)); apply(a); toast.success(`Account ${a.accountCode} created`); }
    } catch (e: any) {
      toast.error(e?.message || "Failed to save account");
    } finally { setSaving(false); }
  };

  // The Code field's search button: open the account with the typed code (or the list when empty).
  const find = async () => {
    const code = form.accountCode.trim();
    if (!code) { navigateOrOpenTab(router, CHART_OF_ACCOUNTS_PATH); return; }
    if (id && code.toLowerCase() === String(header?.accountCode ?? "").toLowerCase()) return;
    try {
      const rows: any = await client.list(code);
      const hit = (Array.isArray(rows) ? rows : []).find((a: any) => String(a.accountCode ?? "").toLowerCase() === code.toLowerCase());
      if (hit) navigateOrOpenTab(router, `${ACCOUNT_CARD_PATH}?id=${hit.id}`);
      else toast.info(`No account with code ${code}`);
    } catch (e: any) { toast.error(e?.message || "Could not search the accounts"); }
  };

  const dirty = JSON.stringify(form) !== JSON.stringify(saved.current);
  useWorkspaceDirty(dirty, async () => { await save(); });

  if (loadError) {
    return (
      <div className="p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><Lock /></EmptyMedia>
            <EmptyTitle>Account not available</EmptyTitle>
            <EmptyDescription>{loadError}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, CHART_OF_ACCOUNTS_PATH)}><List className="mr-1 h-3.5 w-3.5" />Chart of Accounts</Button>
        </Empty>
      </div>
    );
  }

  const btn = "h-7 px-2 text-xs";
  const forexOptions = form.forexId != null && !forexes.some((f) => f.id === form.forexId)
    ? [...forexes, { id: form.forexId, code: header?.forexId === form.forexId && header?.forexCode ? header.forexCode : String(form.forexId) }]
    : forexes;

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]" data-testid="account-card">
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-[12px] text-muted-foreground">Chart of Accounts › {id ? "Account Card" : "New Account"}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <ListButton href={CHART_OF_ACCOUNTS_PATH} className={btn} />
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${ACCOUNT_CARD_PATH}?mode=create`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
          <Button size="sm" className={btn} onClick={save} disabled={saving || loading} data-testid="coa-card-save"><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>
          {id && <Button variant="ghost" size="sm" className={btn} onClick={() => load(id)} aria-label="Refresh" disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <label htmlFor="coa-code" className="w-[90px] text-right text-[14px] font-semibold">Code</label>
          <div className="relative w-[250px]">
            <input id="coa-code" maxLength={25} value={form.accountCode} disabled={loading} onChange={(e) => set("accountCode", e.target.value)}
              className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} />
            <button type="button" onClick={find} aria-label="Find an account by code" title="Open the account with this code"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"><Search className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        <span className="text-[14px] font-semibold" data-testid="coa-card-title">{form.accountName}</span>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="relative z-10 -mb-px h-auto w-fit items-end gap-0.5 rounded-none bg-transparent p-0">
          {["General", "Monthly", "Forex Balance Breakdowns"].map((t) => (
            <TabsTrigger key={t} value={t}
              className="h-7 flex-none rounded-none rounded-t-sm border border-b-0 border-border bg-muted/40 px-3 py-0 text-[12px] font-normal text-foreground/70 hover:text-foreground data-[state=active]:h-8 data-[state=active]:border-border data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-none">
              {t}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="General" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={loading || saving} className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[minmax(0,420px)_auto]">
            <div className="space-y-1">
              <FieldRow label="Name" htmlFor="coa-name"><input id="coa-name" maxLength={250} value={form.accountName} onChange={(e) => set("accountName", e.target.value)} className={cn(INPUT, "max-w-[250px]")} /></FieldRow>
              <FieldRow label="Access Code" htmlFor="coa-access"><input id="coa-access" maxLength={15} value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
              <FieldRow label="Special Code" htmlFor="coa-special"><input id="coa-special" maxLength={15} value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
              <FieldRow label="Explanation" htmlFor="coa-explanation"><input id="coa-explanation" maxLength={100} value={form.explanation} onChange={(e) => set("explanation", e.target.value)} className={cn(INPUT, "max-w-[250px]")} /></FieldRow>
              <FieldRow label="Account Type" htmlFor="coa-account-type">
                <select id="coa-account-type" aria-label="Account Type" value={form.accountType} onChange={(e) => set("accountType", e.target.value)} className={cn(SELECT, "w-[180px]")}>
                  {typeOptions(ACCOUNT_TYPE_LABELS, form.accountType).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </FieldRow>
              <FieldRow label="Account Type" htmlFor="coa-cd-type">
                <select id="coa-cd-type" aria-label="Account Type (Debit / Credit)" value={form.cdType} onChange={(e) => set("cdType", e.target.value)} className={cn(SELECT, "w-[180px]")}>
                  {typeOptions(CD_TYPE_LABELS, form.cdType).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </FieldRow>
              <FieldRow label="Forex" htmlFor="coa-forex">
                <select id="coa-forex" aria-label="Forex" value={form.forexId ?? ""} onChange={(e) => set("forexId", e.target.value ? Number(e.target.value) : null)} className={cn(SELECT, "w-[100px]")}>
                  <option value="" />
                  {forexOptions.map((f) => <option key={f.id} value={f.id}>{f.code}</option>)}
                </select>
              </FieldRow>
            </div>
            <div className="pt-0.5"><Check label="In Use" checked={form.inUse} onChange={(v) => set("inUse", v)} testId="coa-in-use" /></div>
          </fieldset>
        </TabsContent>

        <TabsContent value="Monthly" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm border bg-background">
          <MonthlyTab key={id ?? "new"} id={id} forexes={forexes} />
        </TabsContent>
        <TabsContent value="Forex Balance Breakdowns" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <ForexBreakdownTab key={id} storageKey="glAccountForexBreakdown" testId="coa-forex" load={(yearBased) => client.forexBreakdown(id, { yearBased })}
            note="Posted vouchers only, by the currency each line is tagged with (base-currency amounts, no conversion)." />
            : <p className="p-4 text-[12px] text-muted-foreground" data-testid="coa-forex-new">New account — no transactions yet.</p>}
        </TabsContent>
      </Tabs>
    </div>
  );
}
