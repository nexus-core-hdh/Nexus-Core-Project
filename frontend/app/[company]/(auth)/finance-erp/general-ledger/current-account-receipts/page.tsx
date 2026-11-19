"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FilePlus2, List, Lock, Pencil, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AttachmentsTab } from "@/components/legacy-erp/attachments-tab";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { useRouter } from "@/lib/app-navigation";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { CA_RECEIPT_PATH, CA_RECEIPTS_LIST_PATH, codeName, showDate, typeLabel, type AmountSide, type CaReceiptType } from "@/lib/finance-erp/general-ledger/current-account-receipt";
import { cn } from "@/lib/utils";
import { CaReceiptLineGrid, type CaReceiptLineGridHandle, type CaTotals } from "./_components/ca-receipt-line-grid";

// Current Account Receipt — one FI_Receipt with its FI_ReceiptItem lines and FI_ReceiptAttachment files
// (legacyErpApi.currentAccountReceipts / current-account-receipt.service.ts). Layout follows the legacy
// screen: General + Attachments; Receipt No / Receipt Date; Document, Access Code, C, Special Code,
// Forex Type + Rate, Cost Center, Explanation, Cash; Workplace; the detail grid (Column Definitions
// per receipt type); footer with the selected line's current account, its balance (posted subledger
// only) and the linked General Ledger receipt beside the Debit / Credit totals.
// Read-only in view mode or when posted / approved / locked / closed / cancelled. Nothing here posts.

interface Header {
  id: number; receiptType: number; receiptTypeLabel: string | null; amountSide: AmountSide;
  receiptNo: string; receiptDate: string | null; documentNo: string | null; controlCode: number | null;
  specialCode: string | null; accessCode: string | null; explanation: string | null;
  costCenterId: number | null; costCenterCode: string | null; costCenterName: string | null;
  forexId: number | null; forexCode: string | null; forexRate: number | null;
  cashId: number | null; cashCode: string | null; cashName: string | null;
  workplaceName: string | null; glReceiptNo: string | null; glReceiptDate: string | null;
  readOnlyReason: string | null;
}

type Form = {
  receiptNo: string; receiptDate: string; documentNo: string; controlCode: string; specialCode: string; accessCode: string; explanation: string;
  costCenterId: number | null; costCenterLabel: string; forexId: number | null; forexLabel: string; forexRate: string; cashId: number | null; cashLabel: string;
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const EMPTY: Form = {
  receiptNo: "", receiptDate: today(), documentNo: "", controlCode: "", specialCode: "", accessCode: "", explanation: "",
  costCenterId: null, costCenterLabel: "", forexId: null, forexLabel: "", forexRate: "", cashId: null, cashLabel: "",
};
const formOf = (h: Header): Form => ({
  receiptNo: h.receiptNo ?? "", receiptDate: h.receiptDate ?? "", documentNo: h.documentNo ?? "",
  controlCode: h.controlCode == null ? "" : String(h.controlCode), specialCode: h.specialCode ?? "", accessCode: h.accessCode ?? "",
  explanation: h.explanation ?? "", costCenterId: h.costCenterId ?? null, costCenterLabel: codeName(h.costCenterCode, h.costCenterName),
  forexId: h.forexId ?? null, forexLabel: h.forexCode ?? "", forexRate: h.forexRate == null ? "" : String(h.forexRate),
  cashId: h.cashId ?? null, cashLabel: codeName(h.cashCode, h.cashName),
});
const headerDto = (f: Form) => ({
  receiptDate: f.receiptDate, documentNo: f.documentNo, controlCode: f.controlCode.trim() === "" ? null : Number(f.controlCode),
  specialCode: f.specialCode, accessCode: f.accessCode, explanation: f.explanation, costCenterId: f.costCenterId,
  forexId: f.forexId, forexRate: f.forexRate.trim() === "" ? null : Number(f.forexRate), cashId: f.cashId,
});

function FieldRow({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="truncate text-right text-[12px] text-foreground/80">{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const INPUT = "h-[22px] w-full rounded-[2px] border border-input bg-background px-1.5 text-[12px] outline-none focus:border-primary disabled:bg-muted/40 disabled:text-foreground";

export default function CurrentAccountReceiptPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id");
  const initialType = Number(params.get("receiptType")) || null;
  const initialMode = (params.get("mode") as "view" | "edit" | "create" | null) ?? (initialId ? "edit" : "create");
  const client = legacyErpApi.currentAccountReceipts;
  const { format, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

  const [types, setTypes] = useState<CaReceiptType[]>([]);
  const [header, setHeader] = useState<Header | null>(null);
  const [receiptId, setReceiptId] = useState<number | null>(initialId ? Number(initialId) : null);
  useWorkspaceRecordId(receiptId);
  const [form, setForm] = useState<Form>(EMPTY);
  const saved = useRef<Form>(EMPTY);
  const [mode, setMode] = useState(initialMode);
  const [loading, setLoading] = useState(!!initialId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tab, setTab] = useState("General");
  const grid = useRef<CaReceiptLineGridHandle>(null);
  const [totals, setTotals] = useState<CaTotals>({ debit: 0, credit: 0, forexDebit: 0, forexCredit: 0 });
  const [account, setAccount] = useState<{ id: number; name: string } | null>(null);
  const [balance, setBalance] = useState<{ available: boolean; balance?: string } | null>(null);
  const [findNo, setFindNo] = useState("");

  useEffect(() => {
    Promise.resolve().then(() => client.types()).then((t: any) => setTypes(Array.isArray(t) ? t : [])).catch(() => setTypes([]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Selected line's current account → its posted subledger balance (unavailable until installed).
  useEffect(() => {
    if (!account) { setBalance(null); return; }
    let live = true;
    Promise.resolve().then(() => client.accountBalance(account.id))
      .then((b: any) => live && setBalance(b ?? null)).catch(() => live && setBalance(null));
    return () => { live = false; };
  }, [account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const receiptType = header?.receiptType ?? initialType;
  const typeCfg = types.find((t) => t.receiptType === receiptType) ?? null;
  const amountSide: AmountSide = header?.amountSide ?? typeCfg?.amountSide ?? "both";
  const typeText = header ? typeLabel(header) : typeCfg ? typeLabel(typeCfg) : receiptType ? String(receiptType) : "";
  const readOnly = mode === "view" || !!header?.readOnlyReason;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((p) => ({ ...p, [k]: v }));

  // Legacy tab shape: "Current Account Receipt [1-Cash Payment] - 00000005".
  useWorkspaceTabTitle(header ? `Current Account Receipt [${typeText}] - ${header.receiptNo}` : receiptType ? `New Current Account Receipt [${typeText}]` : undefined);

  const apply = (h: Header) => {
    setHeader(h);
    const f = formOf(h);
    setForm(f);
    saved.current = f;
    setReceiptId(h.id);
    setFindNo(h.receiptNo ?? "");
  };
  const load = async (id: number) => {
    setLoading(true);
    setLoadError(null);
    try { apply(await client.get(id)); } catch (e: any) { setLoadError(e?.message || "Could not load the receipt"); } finally { setLoading(false); }
  };
  useEffect(() => {
    if (initialId) void load(Number(initialId));
    else if (initialType) {
      client.previewNextReceiptNo(initialType).then((r: any) => {
        setForm((p) => (p.receiptNo ? p : { ...p, receiptNo: r.receiptNo }));
        saved.current = { ...saved.current, receiptNo: r.receiptNo };
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    if (readOnly || !receiptType) return;
    if (!form.receiptDate) { toast.error("Receipt Date is required"); return; }
    if (form.controlCode.trim() && !Number.isInteger(Number(form.controlCode))) { toast.error("C must be a whole number"); return; }
    if (form.forexRate.trim() && !(Number(form.forexRate) >= 0)) { toast.error("Forex Rate must be a number of 0 or more"); return; }
    setSaving(true);
    try {
      if (receiptId) {
        apply(await client.update(receiptId, headerDto(form)));
        // Lines not written yet (e.g. a Copy Line not edited since) go through the per-line save.
        const left = (await grid.current?.savePending()) ?? 0;
        if (left) toast.warning(`Saved; ${left} line(s) need a current account and are not saved yet`);
        else toast.success("Saved");
      } else {
        const created: Header = await client.create({ ...headerDto(form), receiptType, receiptNo: form.receiptNo.trim() || undefined });
        apply(created);
        setMode("edit");
        const failed = (await grid.current?.commitDrafts(created.id)) ?? 0;
        apply(await client.get(created.id));
        if (failed) toast.warning(`Receipt ${created.receiptNo} created; ${failed} line(s) need a current account and were not saved`);
        else toast.success(`Receipt ${created.receiptNo} created`);
      }
    } catch (e: any) {
      toast.error(e?.message || "Could not save the receipt");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setConfirmDelete(false);
    if (!receiptId) return;
    try {
      await client.delete(receiptId);
      toast.success(`Receipt ${header?.receiptNo} deleted`);
      navigateOrOpenTab(router, CA_RECEIPTS_LIST_PATH);
    } catch (e: any) {
      toast.error(e?.message || "Could not delete the receipt");
    }
  };

  const find = async () => {
    const no = (receiptId ? findNo : form.receiptNo).trim();
    if (!no || !receiptType) { navigateOrOpenTab(router, CA_RECEIPTS_LIST_PATH); return; }
    try {
      const r: any = await client.getByReceiptNo(receiptType, no);
      navigateOrOpenTab(router, `${CA_RECEIPT_PATH}?id=${r.id}&mode=${r.readOnlyReason ? "view" : "edit"}`);
    } catch {
      toast.error(`No ${typeText} with Receipt No ${no}`);
    }
  };

  const dirty = !readOnly && (JSON.stringify(form) !== JSON.stringify(saved.current) || (!receiptId && !!grid.current?.hasUnsaved()));
  useWorkspaceDirty(dirty, async () => { await save(); });

  if (loadError || (!initialId && !receiptType)) {
    return (
      <div className="p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><Lock /></EmptyMedia>
            <EmptyTitle>Receipt not available</EmptyTitle>
            <EmptyDescription>{loadError ?? "Open a receipt, or pick a receipt type on the Current Account Receipts list and press New."}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, CA_RECEIPTS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />Current Account Receipts</Button>
        </Empty>
      </div>
    );
  }
  if (types.length && !header && receiptType && !typeCfg && !loading) {
    return <div className="p-6 text-sm text-destructive">Unknown current account receipt type {receiptType}.</div>;
  }

  const btn = "h-7 px-2 text-xs";
  const lookup = (label: string, key: "forex" | "cost-center" | "cash", value: string, onSelect: (o: any) => void, onClear: () => void, width: string) => (
    <div className={cn(width, "[&_input]:h-[22px] [&_input]:text-[12px]")}>
      {readOnly ? <input value={value} disabled className={INPUT} aria-label={label} /> : (
        <MasterAutocompleteField label={label} compact masterKey={key} displayValue={value} onSelect={onSelect} onClear={onClear} />
      )}
    </div>
  );
  const balanceText = !account || !balance ? "" : balance.available
    ? (() => { const b = Number(balance.balance ?? 0); return <>{format(Math.abs(b), "amount")}<span className="ml-6">{b > 0 ? "DB" : b < 0 ? "CR" : ""}</span></>; })()
    : <span className="text-muted-foreground" title="Balances come from posted supplier/customer ledger entries; that ledger is not installed yet.">Unavailable</span>;

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-2 text-sm font-semibold" data-testid="car-title">{header ? `Current Account Receipt [${typeText}] - ${header.receiptNo}` : `New Current Account Receipt [${typeText}]`}</span>
        {header?.readOnlyReason && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{header.readOnlyReason[0].toUpperCase() + header.readOnlyReason.slice(1)}</Badge>}
        {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Read only</Badge>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, CA_RECEIPTS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />List</Button>
          {receiptType && <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${CA_RECEIPT_PATH}?mode=create&receiptType=${receiptType}`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>}
          {mode === "view" && header && !header.readOnlyReason && <Button variant="outline" size="sm" className={btn} onClick={() => setMode("edit")}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>}
          {!readOnly && <Button size="sm" className={btn} onClick={save} disabled={saving || loading} data-testid="car-save"><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>}
          {receiptId && !readOnly && <Button variant="outline" size="sm" className={cn(btn, "text-destructive hover:text-destructive")} onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>}
          {receiptId && <Button variant="ghost" size="sm" className={btn} onClick={() => load(receiptId)} title="Refresh" aria-label="Refresh" disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="h-7 w-fit rounded-none bg-transparent p-0">
          {["General", "Attachments"].map((t) => (
            <TabsTrigger key={t} value={t} className="h-7 rounded-none rounded-t-sm border border-b-0 px-3 text-[12px] data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-none">{t}</TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="General" forceMount className="flex min-h-0 flex-1 flex-col gap-2 rounded-sm border bg-background p-2 data-[state=inactive]:hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
            <fieldset className="shrink-0 space-y-1 px-2" disabled={readOnly || loading}>
              {/* Receipt No (large, as on the legacy screen) */}
              <div className="flex items-center gap-2 pb-1">
                <label htmlFor="car-receipt-no" className="w-[96px] text-right text-[14px] font-semibold">Receipt No</label>
                <div className="relative w-[250px]">
                  {receiptId ? (
                    <input id="car-receipt-no" value={findNo} onChange={(e) => setFindNo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && find()}
                      className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} title="Type another Receipt No and press Enter to open it" />
                  ) : (
                    <input id="car-receipt-no" value={form.receiptNo} onChange={(e) => set("receiptNo", e.target.value)} className={cn(INPUT, "h-7 pr-7 text-[14px] font-semibold")} />
                  )}
                  <button type="button" onClick={find} title="Find a receipt" aria-label="Find a receipt"
                    className="absolute right-1.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground">
                    <Search className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-x-6 gap-y-1 lg:grid-cols-[minmax(0,320px)_minmax(0,260px)_1fr]">
                <div className="space-y-1">
                  <FieldRow label="Receipt Date" htmlFor="car-receipt-date"><input id="car-receipt-date" type="date" value={form.receiptDate} onChange={(e) => set("receiptDate", e.target.value)} className={cn(INPUT, "max-w-[140px]")} /></FieldRow>
                  <FieldRow label="Document" htmlFor="car-document"><input id="car-document" maxLength={50} value={form.documentNo} onChange={(e) => set("documentNo", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                  <FieldRow label="C" htmlFor="car-c"><input id="car-c" inputMode="numeric" value={form.controlCode} onChange={(e) => set("controlCode", e.target.value)} className={cn(INPUT, "max-w-[40px]")} title="Control Code" /></FieldRow>
                  <FieldRow label="Forex Type - Rate">
                    <div className="flex items-center gap-1">
                      {lookup("Forex Type", "forex", form.forexLabel, (o) => setForm((p) => ({ ...p, forexId: Number(o.id), forexLabel: o.code ?? o.name ?? "" })), () => setForm((p) => ({ ...p, forexId: null, forexLabel: "" })), "w-[110px]")}
                      <input aria-label="Forex Rate" inputMode="decimal" value={form.forexRate} onChange={(e) => set("forexRate", e.target.value)} className={cn(INPUT, "w-[96px] text-right")} />
                    </div>
                  </FieldRow>
                  <FieldRow label="Cost Center">
                    {lookup("Cost Center", "cost-center", form.costCenterLabel, (o) => setForm((p) => ({ ...p, costCenterId: Number(o.id), costCenterLabel: codeName(o.code, o.name) })), () => setForm((p) => ({ ...p, costCenterId: null, costCenterLabel: "" })), "max-w-[200px]")}
                  </FieldRow>
                  <FieldRow label="Explanation" htmlFor="car-explanation"><input id="car-explanation" maxLength={100} value={form.explanation} onChange={(e) => set("explanation", e.target.value)} className={cn(INPUT, "max-w-[280px]")} /></FieldRow>
                  <FieldRow label="Cash">
                    {lookup("Cash", "cash", form.cashLabel, (o) => setForm((p) => ({ ...p, cashId: Number(o.id), cashLabel: codeName(o.code, o.name) })), () => setForm((p) => ({ ...p, cashId: null, cashLabel: "" })), "max-w-[200px]")}
                  </FieldRow>
                </div>
                <div className="space-y-1 pt-[26px]">
                  <FieldRow label="Access Code" htmlFor="car-access"><input id="car-access" maxLength={15} value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                  <FieldRow label="Special Code" htmlFor="car-special"><input id="car-special" maxLength={15} value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                </div>
                <div className="text-[12px]" data-testid="car-workplace">
                  <span className="text-foreground/80">Workplace</span>
                  <span className="ml-3 text-muted-foreground">{header?.workplaceName ?? ""}</span>
                </div>
              </div>
            </fieldset>

            <div className="flex min-h-[280px] min-w-0 flex-1 flex-col">
              <div className="w-fit rounded-t-sm border border-b-0 bg-background px-3 py-0.5 text-[12px] text-primary">General</div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm rounded-tl-none border">
                {loading || !receiptType ? <div className="h-48" /> : (
                  <CaReceiptLineGrid key={`${receiptType}-${amountSide}`} ref={grid} receiptId={receiptId} receiptType={receiptType} amountSide={amountSide}
                    readOnly={readOnly} onTotalsChange={setTotals} onSelectAccount={setAccount} />
                )}
              </div>
            </div>
          </div>

          {/* Footer (legacy layout): current account, balance, General Ledger link; Debit / Credit totals + forex totals. */}
          <div className="flex shrink-0 flex-wrap items-start justify-between gap-x-8 gap-y-3 border-t px-2 pb-1 pt-2" data-testid="car-footer">
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5">
              <span className="text-right text-foreground/80">Current Account</span>
              <span className="min-w-0 break-words" data-testid="car-account-name">{account?.name ?? ""}</span>
              <span className="text-right text-foreground/80">Balance</span>
              <span className="whitespace-nowrap tabular-nums" data-testid="car-balance">{balanceText}</span>
              <span className="text-right text-foreground/80">General Ledger</span>
              <span className="whitespace-nowrap" data-testid="car-general-ledger">
                {header?.glReceiptNo ? <>{showDate(header.glReceiptDate)}<span className="ml-6">{header.glReceiptNo}</span></> : ""}
              </span>
            </div>
            <div className="ml-auto grid grid-cols-[minmax(110px,auto)_minmax(110px,auto)] gap-x-6 gap-y-0.5 text-right">
              <span className="font-semibold">Debit</span>
              <span className="font-semibold">Credit</span>
              <span className="whitespace-nowrap tabular-nums" data-testid="car-total-debit">{format(totals.debit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums" data-testid="car-total-credit">{format(totals.credit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums text-muted-foreground" title="Forex Debit total">{format(totals.forexDebit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums text-muted-foreground" title="Forex Credit total">{format(totals.forexCredit, "amount")}</span>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="Attachments" className="min-h-0 flex-1 rounded-sm border bg-background p-3">
          {receiptId ? <AttachmentsTab itemId={receiptId} readOnly={readOnly} api={client} /> : (
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Lock /></EmptyMedia>
                <EmptyTitle>Save required</EmptyTitle>
                <EmptyDescription>Save the receipt first to add attachments.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete receipt {header?.receiptNo}?</AlertDialogTitle>
            <AlertDialogDescription>The receipt and its lines are removed from the list (soft delete). This is refused while another document still refers to it.</AlertDialogDescription>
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
