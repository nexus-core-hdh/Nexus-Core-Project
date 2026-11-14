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
import { CARD_INPUT as INPUT, Check, FieldRow, ForexBreakdownTab } from "@/components/finance-erp/bank-card-parts";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { BANK_ACCOUNT_CARDS_LIST_PATH, BANK_CARD_PATH, BANK_CARDS_LIST_PATH, codeName } from "@/lib/finance-erp/general-ledger/bank-card";
import { cn } from "@/lib/utils";

// Bank Card — one FI_Bank (legacyErpApi.bankCards / bank-card.service.ts). Legacy layout: Code + name
// header; General (Name, Main Bank Code, Access / Special Code, Branch Code / Name, SWIFT Code, Contact
// Person, Export flags, In Use, Bank Accounts), Address, Transfers, Forex Balance Breakdowns (the bank's
// accounts' FI_BankAccountTotal rows, read-only). Transfer password and file type are not handled (a
// stored credential / an unverified code list). Shared legacy (NULL-company) banks are read-only.

type Form = Record<string, any>;
const EMPTY: Form = {
  bankCode: "", bankName: "", metaBankId: null, metaBankLabel: "", accessCode: "", specialCode: "", branchCode: "", branchName: "",
  swiftCode: "", contactPerson: "", isIssuing: false, isBeneficiary: false, isAdvising: false, isCorresponding: false, inUse: true,
  line1: "", line2: "", postalCode: "", phone: "", fax: "", email: "",
  countryId: null, countryLabel: "", stateId: null, stateLabel: "", cityId: null, cityLabel: "",
  districtId: null, districtLabel: "", townId: null, townLabel: "", streetId: null, streetLabel: "",
  isBankTransfer: false, bankTransferFolder: "", bankTransferAddress: "", bankTransferUserName: "",
};
const s = (v: unknown) => (v == null ? "" : String(v));
const formOf = (h: any): Form => ({
  bankCode: s(h.bankCode), bankName: s(h.bankName), metaBankId: h.metaBankId ?? null, metaBankLabel: codeName(h.metaBankCode, h.metaBankName),
  accessCode: s(h.accessCode), specialCode: s(h.specialCode), branchCode: s(h.branchCode), branchName: s(h.branchName), swiftCode: s(h.swiftCode),
  contactPerson: s(h.contactPerson), isIssuing: !!h.isIssuing, isBeneficiary: !!h.isBeneficiary, isAdvising: !!h.isAdvising, isCorresponding: !!h.isCorresponding,
  inUse: !!h.inUse, line1: s(h.line1), line2: s(h.line2), postalCode: s(h.postalCode), phone: s(h.phone), fax: s(h.fax), email: s(h.email),
  countryId: h.countryId ?? null, countryLabel: codeName(h.countryCode, h.countryName), stateId: h.stateId ?? null, stateLabel: codeName(h.stateCode, h.stateName),
  cityId: h.cityId ?? null, cityLabel: codeName(h.cityCode, h.cityName), districtId: h.districtId ?? null, districtLabel: codeName(h.districtCode, h.districtName),
  townId: h.townId ?? null, townLabel: codeName(h.townCode, h.townName), streetId: h.streetId ?? null, streetLabel: codeName(h.streetCode, h.streetName),
  isBankTransfer: !!h.isBankTransfer, bankTransferFolder: s(h.bankTransferFolder), bankTransferAddress: s(h.bankTransferAddress), bankTransferUserName: s(h.bankTransferUserName),
});
const DTO_KEYS = ["bankName", "metaBankId", "accessCode", "specialCode", "branchCode", "branchName", "swiftCode", "contactPerson", "isIssuing", "isBeneficiary",
  "isAdvising", "isCorresponding", "inUse", "line1", "line2", "postalCode", "phone", "fax", "email", "countryId", "stateId", "cityId", "districtId", "townId",
  "streetId", "isBankTransfer", "bankTransferFolder", "bankTransferAddress", "bankTransferUserName"];

/** Dropdown over a shared reference table without a Master Lookup screen (main bank / district / town / street). */
function RefSelect({ kind, label, value, display, parentId, needsParent, disabled, onChange }: {
  kind: "main-bank" | "district" | "town" | "street"; label: string; value: number | null; display: string; parentId?: number | null;
  needsParent?: string; disabled?: boolean; onChange: (id: number | null, label: string) => void;
}) {
  const [opts, setOpts] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (disabled || (needsParent && !parentId)) { setOpts([]); return; }
    let live = true;
    Promise.resolve().then(() => legacyErpApi.bankCards.refs(kind, undefined, parentId ?? null))
      .then((r: any) => live && setOpts(Array.isArray(r) ? r : [])).catch(() => live && setOpts([])).finally(() => live && setLoaded(true));
    return () => { live = false; };
  }, [kind, parentId, disabled, needsParent]);
  const list = value && !opts.some((o) => o.id === value) ? [{ id: value, code: display, name: "" }, ...opts] : opts;
  const placeholder = needsParent && !parentId ? `— choose ${needsParent} first —` : loaded && !opts.length ? "— none set up —" : "— none —";
  return (
    <select aria-label={label} className={cn(INPUT, "max-w-[220px]")} disabled={disabled} value={value ?? ""}
      onChange={(e) => { const id = e.target.value ? Number(e.target.value) : null; const o = list.find((x) => x.id === id); onChange(id, o ? codeName(o.code, o.name) : ""); }}>
      <option value="">{placeholder}</option>
      {list.map((o) => <option key={o.id} value={o.id}>{codeName(o.code, o.name)}</option>)}
    </select>
  );
}

export default function BankCardPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id");
  const client = legacyErpApi.bankCards;
  const [header, setHeader] = useState<any | null>(null);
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
  const readOnly = !!header?.readOnly;
  const set = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));
  useWorkspaceTabTitle(header ? `Bank Card - ${header.bankCode}` : "New Bank Card");

  const apply = (h: any) => { setHeader(h); const f = formOf(h); setForm(f); saved.current = f; setId(h.id); setFindCode(h.bankCode ?? ""); };
  const load = async (bankId: number) => {
    setLoading(true); setLoadError(null);
    try { apply(await client.get(bankId)); } catch (e: any) { setLoadError(e?.message || "Could not load the bank card"); } finally { setLoading(false); }
  };
  useEffect(() => { if (initialId) void load(Number(initialId)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (readOnly) return;
    if (!form.bankCode.trim()) { toast.error("Code is required"); return; }
    if (!form.bankName.trim()) { toast.error("Name is required"); return; }
    const dto: Record<string, any> = Object.fromEntries(DTO_KEYS.map((k) => [k, form[k]]));
    setSaving(true);
    try {
      if (id) { apply(await client.update(id, { ...dto, bankCode: form.bankCode })); toast.success("Saved"); }
      else { const h = await client.create({ ...dto, bankCode: form.bankCode }); apply(h); toast.success(`Bank card ${h.bankCode} created`); }
    } catch (e: any) {
      toast.error(e?.message || "Could not save the bank card");
    } finally { setSaving(false); }
  };
  const remove = async () => {
    setConfirmDelete(false);
    if (!id) return;
    try { await client.delete(id); toast.success(`Bank card ${header?.bankCode} deleted`); navigateOrOpenTab(router, BANK_CARDS_LIST_PATH); }
    catch (e: any) { toast.error(e?.message || "Could not delete the bank card"); }
  };
  const find = async () => {
    const code = findCode.trim();
    if (!code) { navigateOrOpenTab(router, BANK_CARDS_LIST_PATH); return; }
    try { const r: any = await client.getByCode(code); navigateOrOpenTab(router, `${BANK_CARD_PATH}?id=${r.id}`); }
    catch { toast.error(`No bank card with code ${code}`); }
  };

  const dirty = !readOnly && JSON.stringify(form) !== JSON.stringify(saved.current);
  useWorkspaceDirty(dirty, async () => { await save(); });

  if (loadError) {
    return (
      <div className="p-6">
        <Empty>
          <EmptyHeader><EmptyMedia variant="icon"><Lock /></EmptyMedia><EmptyTitle>Bank card not available</EmptyTitle><EmptyDescription>{loadError}</EmptyDescription></EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, BANK_CARDS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />Bank Cards</Button>
        </Empty>
      </div>
    );
  }

  const btn = "h-7 px-2 text-xs";
  const masterField = (label: string, key: "country" | "state" | "city", idKey: string, labelKey: string, onPick?: () => Partial<Form>) => (
    <div className="max-w-[220px] [&_input]:h-[22px] [&_input]:text-[12px]">
      {readOnly ? <input value={form[labelKey]} disabled className={INPUT} aria-label={label} /> : (
        <MasterAutocompleteField label={label} compact masterKey={key} displayValue={form[labelKey]}
          onSelect={(o) => setForm((p) => ({ ...p, [idKey]: Number(o.id), [labelKey]: codeName(o.code, o.name), ...(onPick?.() ?? {}) }))}
          onClear={() => setForm((p) => ({ ...p, [idKey]: null, [labelKey]: "", ...(onPick?.() ?? {}) }))} />
      )}
    </div>
  );
  const clearBelowCity = () => ({ districtId: null, districtLabel: "", townId: null, townLabel: "", streetId: null, streetLabel: "" });

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-1">
        {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Shared legacy bank — read only</Badge>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, BANK_CARDS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />List</Button>
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${BANK_CARD_PATH}?mode=create`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
          {!readOnly && <Button size="sm" className={btn} onClick={save} disabled={saving || loading} data-testid="bc-save"><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>}
          {id && !readOnly && <Button variant="outline" size="sm" className={cn(btn, "text-destructive hover:text-destructive")} onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>}
          {id && <Button variant="ghost" size="sm" className={btn} onClick={() => load(id)} aria-label="Refresh" disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        </div>
      </div>

      {/* Code + name header */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-sm border bg-background px-3 py-2">
        <div className="flex items-center gap-2">
          <label htmlFor="bc-code" className="text-[14px] font-semibold">Code</label>
          <div className="relative w-[230px]">
            {id ? (
              <input id="bc-code" value={findCode} onChange={(e) => setFindCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && find()} className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} title="Type another code and press Enter to open it" />
            ) : (
              <input id="bc-code" maxLength={25} value={form.bankCode} onChange={(e) => set("bankCode", e.target.value)} className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} />
            )}
            <button type="button" onClick={find} aria-label="Find a bank card" className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"><Search className="h-3.5 w-3.5" /></button>
          </div>
        </div>
        <span className="text-[14px] font-semibold" data-testid="bc-title">{form.bankName}</span>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="h-7 w-fit rounded-none bg-transparent p-0">
          {["General", "Address", "Transfers", "Forex Balance Breakdowns"].map((t) => (
            <TabsTrigger key={t} value={t} className="h-7 rounded-none rounded-t-sm border border-b-0 px-3 text-[12px] data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-none">{t}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="General" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={readOnly || loading} className="grid grid-cols-1 gap-x-8 gap-y-1 lg:grid-cols-[minmax(0,460px)_auto]">
            <div className="space-y-1">
              <FieldRow label="Name" htmlFor="bc-name"><input id="bc-name" maxLength={250} value={form.bankName} onChange={(e) => set("bankName", e.target.value)} className={cn(INPUT, "max-w-[300px]")} /></FieldRow>
              <FieldRow label="Main Bank Code">
                <RefSelect kind="main-bank" label="Main Bank Code" value={form.metaBankId} display={form.metaBankLabel} disabled={readOnly}
                  onChange={(v, l) => setForm((p) => ({ ...p, metaBankId: v, metaBankLabel: l }))} />
              </FieldRow>
              <FieldRow label="Access Code" htmlFor="bc-access"><input id="bc-access" maxLength={15} value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <FieldRow label="Special Code" htmlFor="bc-special"><input id="bc-special" maxLength={15} value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <FieldRow label="Branch Code" htmlFor="bc-branch-code"><input id="bc-branch-code" maxLength={25} value={form.branchCode} onChange={(e) => set("branchCode", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <FieldRow label="Branch Name" htmlFor="bc-branch-name"><input id="bc-branch-name" maxLength={250} value={form.branchName} onChange={(e) => set("branchName", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <FieldRow label="SWIFT Code" htmlFor="bc-swift"><input id="bc-swift" maxLength={25} value={form.swiftCode} onChange={(e) => set("swiftCode", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <FieldRow label="Contact Person" htmlFor="bc-contact"><input id="bc-contact" maxLength={250} value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
                <span />
                <div className="max-w-[260px] space-y-2">
                  <fieldset className="space-y-1.5 rounded-sm border px-3 pb-2 pt-1">
                    <legend className="px-1 text-[12px]">Export</legend>
                    <Check label="Issuing Bank" checked={form.isIssuing} onChange={(v) => set("isIssuing", v)} />
                    <Check label="Beneficiary Bank" checked={form.isBeneficiary} onChange={(v) => set("isBeneficiary", v)} />
                    <Check label="Advising Bank" checked={form.isAdvising} onChange={(v) => set("isAdvising", v)} />
                    <Check label="Corresponding Bank" checked={form.isCorresponding} onChange={(v) => set("isCorresponding", v)} />
                  </fieldset>
                </div>
              </div>
            </div>
            <div><Check label="In Use" checked={form.inUse} onChange={(v) => set("inUse", v)} testId="bc-in-use" /></div>
          </fieldset>
          <div className="mt-2 grid grid-cols-[110px_minmax(0,1fr)] gap-2">
            <span />
            <div>
              <Button variant="outline" size="sm" className="h-7 border-primary text-[12px]" disabled={!id} data-testid="bc-accounts"
                title={id ? `${header?.accountCount ?? 0} bank account(s)` : "Save the bank card first"}
                onClick={() => id && navigateOrOpenTab(router, `${BANK_ACCOUNT_CARDS_LIST_PATH}?bankId=${id}`)}>
                Bank Accounts{id ? ` (${header?.accountCount ?? 0})` : ""}
              </Button>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="Address" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={readOnly || loading} className="max-w-[460px] space-y-1">
            <FieldRow label="Address Line 1" htmlFor="bc-line1"><input id="bc-line1" maxLength={50} value={form.line1} onChange={(e) => set("line1", e.target.value)} className={cn(INPUT, "max-w-[300px]")} /></FieldRow>
            <FieldRow label="Address Line 2" htmlFor="bc-line2"><input id="bc-line2" maxLength={50} value={form.line2} onChange={(e) => set("line2", e.target.value)} className={cn(INPUT, "max-w-[300px]")} /></FieldRow>
            <FieldRow label="Country">{masterField("Country", "country", "countryId", "countryLabel")}</FieldRow>
            <FieldRow label="State">{masterField("State", "state", "stateId", "stateLabel")}</FieldRow>
            <FieldRow label="City">{masterField("City", "city", "cityId", "cityLabel", clearBelowCity)}</FieldRow>
            <FieldRow label="District">
              <RefSelect kind="district" label="District" value={form.districtId} display={form.districtLabel} parentId={form.cityId} needsParent="a city" disabled={readOnly}
                onChange={(v, l) => setForm((p) => ({ ...p, districtId: v, districtLabel: l, townId: null, townLabel: "", streetId: null, streetLabel: "" }))} />
            </FieldRow>
            <FieldRow label="Town">
              <RefSelect kind="town" label="Town" value={form.townId} display={form.townLabel} parentId={form.districtId} needsParent="a district" disabled={readOnly}
                onChange={(v, l) => setForm((p) => ({ ...p, townId: v, townLabel: l, streetId: null, streetLabel: "" }))} />
            </FieldRow>
            <FieldRow label="Street">
              <RefSelect kind="street" label="Street" value={form.streetId} display={form.streetLabel} parentId={form.townId} needsParent="a town" disabled={readOnly}
                onChange={(v, l) => setForm((p) => ({ ...p, streetId: v, streetLabel: l }))} />
            </FieldRow>
            <FieldRow label="Postal Code" htmlFor="bc-postal"><input id="bc-postal" maxLength={50} value={form.postalCode} onChange={(e) => set("postalCode", e.target.value)} className={cn(INPUT, "max-w-[150px]")} /></FieldRow>
            <FieldRow label="Phone" htmlFor="bc-phone"><input id="bc-phone" maxLength={50} value={form.phone} onChange={(e) => set("phone", e.target.value)} className={cn(INPUT, "max-w-[200px]")} /></FieldRow>
            <FieldRow label="Fax" htmlFor="bc-fax"><input id="bc-fax" maxLength={50} value={form.fax} onChange={(e) => set("fax", e.target.value)} className={cn(INPUT, "max-w-[200px]")} /></FieldRow>
            <FieldRow label="E-Mail" htmlFor="bc-email"><input id="bc-email" type="email" maxLength={50} value={form.email} onChange={(e) => set("email", e.target.value)} className={cn(INPUT, "max-w-[260px]")} /></FieldRow>
          </fieldset>
        </TabsContent>

        <TabsContent value="Transfers" className="flex-1 rounded-sm border bg-background p-3">
          <fieldset disabled={readOnly || loading} className="max-w-[560px] space-y-1">
            <FieldRow label=""><Check label="Bank Transfer" checked={form.isBankTransfer} onChange={(v) => set("isBankTransfer", v)} testId="bc-bank-transfer" /></FieldRow>
            <FieldRow label="Folder" htmlFor="bc-tr-folder"><input id="bc-tr-folder" maxLength={1000} value={form.bankTransferFolder} onChange={(e) => set("bankTransferFolder", e.target.value)} className={INPUT} /></FieldRow>
            <FieldRow label="Address" htmlFor="bc-tr-address"><input id="bc-tr-address" maxLength={1000} value={form.bankTransferAddress} onChange={(e) => set("bankTransferAddress", e.target.value)} className={INPUT} /></FieldRow>
            <FieldRow label="User Name" htmlFor="bc-tr-user"><input id="bc-tr-user" maxLength={250} value={form.bankTransferUserName} onChange={(e) => set("bankTransferUserName", e.target.value)} className={cn(INPUT, "max-w-[260px]")} /></FieldRow>
            <p className="pt-2 text-[11px] text-muted-foreground">The transfer password and file type are not edited here.</p>
          </fieldset>
        </TabsContent>

        <TabsContent value="Forex Balance Breakdowns" className="flex min-h-0 flex-1 flex-col rounded-sm border bg-background p-2">
          {id ? <ForexBreakdownTab storageKey="bankCardForexBreakdown" testId="bc-forex" load={(yearBased) => client.forexBreakdown(id, { yearBased })}
              note="Totals of all this bank's accounts and every account type combined (the legacy type labels are not mapped yet)." /> : (
            <p className="p-4 text-[12px] text-muted-foreground">Save the bank card first.</p>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete bank card {header?.bankCode}?</AlertDialogTitle>
            <AlertDialogDescription>The bank is removed from the list (soft delete). This is refused while bank accounts or other records still refer to it.</AlertDialogDescription>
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
