"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, FilePlus2, List, Lock, Pencil, RefreshCw, Save, Search, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListButton } from "@/components/shared/list-button";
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
import { useMasterLookupField } from "@/hooks/use-master-lookup-field";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { GL_RECEIPT_PATH, GL_RECEIPTS_LIST_PATH, codeName, glReceiptSourceHref, glReceiptStatus, type GlReceiptResource } from "@/lib/finance-erp/general-ledger/gl-receipt";
import { cn } from "@/lib/utils";
import { GlReceiptLineGrid, type GlReceiptLineGridHandle, type LineParty } from "./_components/gl-receipt-line-grid";

// GL Receipt — one GL_Receipt (journal voucher) with its GL_ReceiptItem lines and
// GL_ReceiptAttachment files, through legacyErpApi.glReceipts (gl-receipt.service.ts). Layout
// follows the legacy ERP GL Receipt screen: Receipt Date / Receipt No, General Info, the read-only
// register/workplace/resource panel, General + Attachments tabs, the detail grid, and the
// selected account's name + balance beside the Debit / Credit totals.
// Read-only when opened in view mode or when the receipt is approved, locked, closed or cancelled
// (the server enforces the same). The header is saved with Save; a saved receipt's lines are
// saved as they are edited, a new receipt's lines with its first Save.

interface Header {
  id: number;
  /** Legacy IsLocked flag — set on system-generated vouchers (an invoice's JV / its reversal). */
  isLocked?: boolean;
  /** A line was generated from an invoice line (GL_ReceiptItem.SourceId): the grid offers the invoice item columns. */
  hasInvoiceLines?: boolean;
  receiptType: number;
  receiptTypeLabel: string;
  receiptNo: string;
  receiptDate: string | null;
  documentNo: string | null;
  controlCode: number | null;
  specialCode: string | null;
  accessCode: string | null;
  projectId: number | null;
  projectCode: string | null;
  projectName: string | null;
  explanation: string | null;
  regBookNo: number | null;
  workplaceName: string | null;
  debit: number;
  credit: number;
  readOnlyReason: string | null;
  /** draft → posted (gl-receipt.service.ts); only posted vouchers count in balances. */
  postingStatus?: "draft" | "posted" | "cancelled" | "closed" | "approved-not-posted";
  reversedBy?: { id: number; receiptNo: string } | null;
  reverses?: { id: number; receiptNo: string } | null;
  resource: GlReceiptResource | null;
}

type Form = {
  receiptNo: string; receiptDate: string; documentNo: string; controlCode: string; specialCode: string;
  accessCode: string; projectId: number | null; projectLabel: string; explanation: string;
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const EMPTY: Form = {
  receiptNo: "", receiptDate: today(), documentNo: "", controlCode: "", specialCode: "", accessCode: "",
  projectId: null, projectLabel: "", explanation: "",
};
const formOf = (h: Header): Form => ({
  receiptNo: h.receiptNo ?? "", receiptDate: h.receiptDate ?? "", documentNo: h.documentNo ?? "",
  controlCode: h.controlCode == null ? "" : String(h.controlCode), specialCode: h.specialCode ?? "", accessCode: h.accessCode ?? "",
  projectId: h.projectId ?? null, projectLabel: codeName(h.projectCode, h.projectName), explanation: h.explanation ?? "",
});
const headerDto = (f: Form) => ({
  receiptDate: f.receiptDate, documentNo: f.documentNo, controlCode: f.controlCode.trim() === "" ? null : Number(f.controlCode),
  specialCode: f.specialCode, accessCode: f.accessCode, projectId: f.projectId, explanation: f.explanation,
});

function FieldRow({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="truncate text-right text-[12px] text-foreground/80">{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function InfoRow({ label, value, onOpen }: { label: string; value: React.ReactNode; onOpen?: () => void }) {
  return (
    <div className="grid grid-cols-[110px_minmax(0,1fr)] items-center gap-2 border-b border-border/60 py-[3px] last:border-b-0">
      <span className="truncate text-right text-[12px] text-foreground/80">{label}</span>
      <span
        className={cn("truncate text-[12px] text-muted-foreground", onOpen && "cursor-pointer hover:text-foreground hover:underline")}
        data-info={label}
        onDoubleClick={onOpen}
        title={onOpen ? "Double-click to open the source document" : undefined}
      >{value || " "}</span>
    </div>
  );
}

const INPUT = "h-[22px] w-full rounded-[2px] border border-input bg-background px-1.5 text-[12px] outline-none focus:border-primary disabled:bg-muted/40 disabled:text-foreground";

export default function GlReceiptPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id");
  const initialMode = (params.get("mode") as "view" | "edit" | "create" | null) ?? (initialId ? "edit" : "create");
  const client = legacyErpApi.glReceipts;
  const { format, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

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
  const grid = useRef<GlReceiptLineGridHandle>(null);
  const [totals, setTotals] = useState({ debit: 0, credit: 0 });
  const [account, setAccount] = useState<{ id: number; name: string; lineId: number | null; party: LineParty | null } | null>(null);
  const [balance, setBalance] = useState<{ balance: number; side: string; draftDebit: number; draftCredit: number } | null>(null);
  const [posting, setPosting] = useState(false);
  const [confirmReverse, setConfirmReverse] = useState(false);
  const [parties, setParties] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [balanceTick, setBalanceTick] = useState(0);

  const readOnly = mode === "view" || !!header?.readOnlyReason;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((p) => ({ ...p, [k]: v }));

  // Same shape as the legacy tab: "GL Receipt [1-General Ledger Receipt] - 00000001".
  useWorkspaceTabTitle(header ? `GL Receipt [${header.receiptType}-${header.receiptTypeLabel}] - ${header.receiptNo}` : undefined);

  const apply = (h: Header) => {
    setHeader(h);
    const f = formOf(h);
    setForm(f);
    saved.current = f;
    setReceiptId(h.id);
  };

  const load = async (id: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      apply(await client.get(id));
    } catch (e: any) {
      setLoadError(e?.message || "Could not load the GL receipt");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (initialId) void load(Number(initialId));
    else {
      client.previewNextReceiptNo().then((r: any) => {
        setForm((p) => (p.receiptNo ? p : { ...p, receiptNo: r.receiptNo }));
        saved.current = { ...saved.current, receiptNo: r.receiptNo };
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Selected line's account → its running balance (refreshed after any line write).
  useEffect(() => {
    if (!account) { setBalance(null); return; }
    let live = true;
    client.accountBalance(account.id)
      .then((b: any) => live && setBalance({ balance: Number(b.balance) || 0, side: b.side ?? "", draftDebit: Number(b.draftDebit) || 0, draftCredit: Number(b.draftCredit) || 0 }))
      .catch(() => live && setBalance(null));
    return () => { live = false; };
  }, [account?.id, balanceTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (readOnly) return;
    if (!form.receiptDate) { toast.error("Receipt Date is required"); return; }
    if (form.controlCode.trim() && !Number.isInteger(Number(form.controlCode))) { toast.error("C must be a whole number"); return; }
    setSaving(true);
    try {
      if (receiptId) {
        apply(await client.update(receiptId, headerDto(form)));
        // Lines not written yet (e.g. a Copy Line not edited since) go through the per-line save.
        const left = (await grid.current?.savePending()) ?? 0;
        if (left) toast.warning(`Saved; ${left} line(s) need an account and are not saved yet`);
        else toast.success("Saved");
      } else {
        const created: Header = await client.create({ ...headerDto(form), receiptNo: form.receiptNo.trim() || undefined });
        apply(created);
        setMode("edit");
        const failed = (await grid.current?.commitDrafts(created.id)) ?? 0;
        apply(await client.get(created.id));
        if (failed) toast.warning(`GL receipt ${created.receiptNo} created; ${failed} line(s) need an account and were not saved`);
        else toast.success(`GL receipt ${created.receiptNo} created`);
      }
    } catch (e: any) {
      toast.error(e?.message || "Could not save the GL receipt");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setConfirmDelete(false);
    if (!receiptId) return;
    try {
      await client.delete(receiptId);
      toast.success(`GL receipt ${header?.receiptNo} deleted`);
      navigateOrOpenTab(router, GL_RECEIPTS_LIST_PATH);
    } catch (e: any) {
      toast.error(e?.message || "Could not delete the GL receipt");
    }
  };

  // Posting lifecycle (gl-receipt.service.ts post / reverse): the server validates and refuses with
  // every problem listed; nothing is posted from the browser's own totals.
  const isDraft = !header?.postingStatus || header.postingStatus === "draft";
  const isPosted = header?.postingStatus === "posted";
  const generated = !!header?.resource || !!header?.reverses;
  const post = async () => {
    if (!receiptId || dirty) { toast.error("Save the voucher before posting it"); return; }
    setPosting(true);
    try {
      apply(await client.post(receiptId));
      setMode("view");
      setBalanceTick((n) => n + 1);
      toast.success(`GL receipt ${header?.receiptNo} posted`);
    } catch (e: any) {
      toast.error(e?.message || "The voucher could not be posted", { duration: 12000 });
    } finally {
      setPosting(false);
    }
  };
  const reverse = async () => {
    setConfirmReverse(false);
    if (!receiptId) return;
    setPosting(true);
    try {
      const r: any = await client.reverse(receiptId);
      apply(r.voucher);
      setBalanceTick((n) => n + 1);
      toast.success(`Reversed by GL receipt ${r.reversal.receiptNo}`);
    } catch (e: any) {
      toast.error(e?.message || "The voucher could not be reversed", { duration: 12000 });
    } finally {
      setPosting(false);
    }
  };
  // Party of the selected draft line (needed on a Supplier/Customer GL Account; the server checks it).
  useEffect(() => {
    if (readOnly || parties.length) return;
    // Promise.resolve().then: a missing client (e.g. a stubbed API) becomes a rejection, never a crash.
    Promise.resolve().then(() => legacyErpApi.accounts.list(undefined, { page: 1, pageSize: 500 } as any))
      .then((r: any) => setParties((Array.isArray(r) ? r : r?.rows ?? []).map((a: any) => ({ id: Number(a.id), code: a.code, name: a.name }))))
      .catch(() => {});
  }, [readOnly, parties.length]);
  const setLineParty = async (currentAccountId: number | null, role: "supplier" | "customer" | null) => {
    if (!receiptId || !account?.lineId) return;
    try {
      await client.setItemParty(receiptId, account.lineId, { currentAccountId, role });
      await grid.current?.reload();
    } catch (e: any) {
      toast.error(e?.message || "The party could not be set");
    }
  };

  // Receipt No search icon: the GL Receipts list in selection mode; the pick opens in its own tab.
  const { openFullScreen: findReceipt } = useMasterLookupField("gl-receipt", (sel) => {
    if (sel?.id) navigateOrOpenTab(router, `${GL_RECEIPT_PATH}?id=${sel.id}&mode=edit`);
  }, GL_RECEIPTS_LIST_PATH);

  // Resource Type / Resource No: double-click opens the source document (e.g. the invoice whose JV this
  // is) on its own existing screen, in its own tab. Nothing when the resource has no screen here.
  const sourceHref = glReceiptSourceHref(header?.resource);
  const openSource = sourceHref ? () => navigateOrOpenTab(router, sourceHref) : undefined;

  const dirty = !readOnly && (JSON.stringify(form) !== JSON.stringify(saved.current) || (!receiptId && !!grid.current?.hasUnsaved()));
  useWorkspaceDirty(dirty, async () => { await save(); });

  if (loadError) {
    return (
      <div className="p-6">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><Lock /></EmptyMedia>
            <EmptyTitle>GL receipt not available</EmptyTitle>
            <EmptyDescription>{loadError}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, GL_RECEIPTS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />GL Receipts</Button>
        </Empty>
      </div>
    );
  }

  const difference = Math.round((totals.debit - totals.credit) * 1e6) / 1e6;
  const btn = "h-7 px-2 text-xs";

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-2 text-sm font-semibold">{header ? `${header.receiptType}-${header.receiptTypeLabel}` : "New GL Receipt"}</span>
        {header && <Badge variant={header.readOnlyReason ? "secondary" : "outline"} className="h-5 text-[11px] font-normal">{glReceiptStatus(header)}</Badge>}
        {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Read only</Badge>}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <ListButton href={GL_RECEIPTS_LIST_PATH} className={btn} />
          <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${GL_RECEIPT_PATH}?mode=create`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>
          {mode === "view" && header && !header.readOnlyReason && (
            <Button variant="outline" size="sm" className={btn} onClick={() => setMode("edit")}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
          )}
          {!readOnly && <Button size="sm" className={btn} onClick={save} disabled={saving || loading}><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>}
          {receiptId && !readOnly && (
            <Button variant="outline" size="sm" className={cn(btn, "text-destructive hover:text-destructive")} onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>
          )}
          {receiptId && isDraft && (
            <Button size="sm" className={btn} onClick={post} disabled={posting || saving || loading} data-testid="gl-post" title="Validate and post: balanced, active accounts, parties on Supplier/Customer GL Accounts. A posted voucher can only be reversed.">
              <CheckCircle2 className="mr-1 h-3.5 w-3.5" />{posting ? "Posting..." : "Post"}
            </Button>
          )}
          {receiptId && isPosted && !generated && !header?.reversedBy && (
            <Button variant="outline" size="sm" className={btn} onClick={() => setConfirmReverse(true)} disabled={posting} data-testid="gl-reverse">
              <Undo2 className="mr-1 h-3.5 w-3.5" />Reverse
            </Button>
          )}
          {receiptId && <Button variant="ghost" size="sm" className={btn} onClick={() => load(receiptId)} title="Refresh" disabled={loading}><RefreshCw className="h-3.5 w-3.5" /></Button>}
        </div>
      </div>

      {/* Posted voucher: read-only; generated ones are corrected from their source document. */}
      {header?.isLocked && (
        <p className="rounded-sm border bg-muted/40 px-3 py-1 text-[11.5px] text-muted-foreground" data-testid="gl-generated-note">
          {header.resource?.resource
            ? <>Journal voucher of {header.resource.resource} <span className="font-medium text-foreground">{header.resource.resourceNo}</span>. </>
            : <>{header.explanation ? <>{header.explanation}. </> : null}</>}
          {header.reverses ? <>Reverses GL receipt <span className="font-medium text-foreground">{header.reverses.receiptNo}</span>. </> : null}
          {header.reversedBy ? <>Reversed by GL receipt <span className="font-medium text-foreground">{header.reversedBy.receiptNo}</span>. </> : null}
          {generated
            ? "This voucher was generated by the system and is posted; correct it by reversing it from its source document."
            : "This voucher is posted and read-only; correct it with Reverse."}
        </p>
      )}

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="h-7 w-fit rounded-none bg-transparent p-0">
          {["General", "Attachments"].map((t) => (
            <TabsTrigger key={t} value={t} className="h-7 rounded-none rounded-t-sm border border-b-0 px-3 text-[12px] data-[state=active]:bg-background data-[state=active]:text-primary data-[state=active]:shadow-none">{t}</TabsTrigger>
          ))}
        </TabsList>

        {/* Two stacked regions: header + grid (scrolls as a whole when the pane is too short for
            them — its sections never shrink below their own size and the grid keeps a minimum
            height, scrolling its rows inside it) and the footer, pinned below and always visible.
            Nothing is positioned absolutely, so the regions can only stack, never overlap. */}
        <TabsContent value="General" forceMount className="flex min-h-0 flex-1 flex-col gap-2 rounded-sm border bg-background p-2 data-[state=inactive]:hidden">
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto" data-testid="gl-body">
          {/* Receipt Date / Receipt No */}
          <div className="flex flex-wrap items-center gap-x-8 gap-y-2 px-2">
            <div className="flex items-center gap-2">
              <label htmlFor="gl-receipt-date" className="text-[13px] font-semibold">Receipt Date</label>
              <input id="gl-receipt-date" type="date" value={form.receiptDate} disabled={readOnly || loading} onChange={(e) => set("receiptDate", e.target.value)}
                className={cn(INPUT, "h-7 w-[150px] text-[13px] font-semibold")} />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="gl-receipt-no" className="text-[13px] font-semibold">Receipt No</label>
              <div className="relative w-[250px]">
                <input id="gl-receipt-no" value={form.receiptNo} disabled={!!receiptId || readOnly || loading} onChange={(e) => set("receiptNo", e.target.value)}
                  className={cn(INPUT, "h-7 pr-7 text-[13px] font-semibold")} />
                <button type="button" onClick={() => findReceipt()} title="Find a GL receipt" aria-label="Find a GL receipt"
                  className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground">
                  <Search className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* General Info + register / workplace / resource */}
          <fieldset className="grid shrink-0 grid-cols-1 gap-3 rounded-sm border px-3 pb-2 pt-1 lg:grid-cols-[minmax(0,420px)_1fr_minmax(0,260px)]" disabled={readOnly || loading}>
            <legend className="px-1 text-[12px] text-foreground/80">General Info</legend>
            <div className="space-y-1">
              <FieldRow label="Document" htmlFor="gl-document"><input id="gl-document" value={form.documentNo} onChange={(e) => set("documentNo", e.target.value)} className={cn(INPUT, "max-w-[160px]")} /></FieldRow>
              <FieldRow label="C" htmlFor="gl-c"><input id="gl-c" inputMode="numeric" value={form.controlCode} onChange={(e) => set("controlCode", e.target.value)} className={cn(INPUT, "max-w-[40px]")} title="Control Code" /></FieldRow>
              <FieldRow label="Special Code" htmlFor="gl-special"><input id="gl-special" value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[160px]")} /></FieldRow>
              <FieldRow label="Access Code" htmlFor="gl-access"><input id="gl-access" value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[160px]")} /></FieldRow>
              <FieldRow label="Project Code">
                <div className="max-w-[160px] [&_input]:h-[22px] [&_input]:text-[12px]">
                  {readOnly ? (
                    <input value={form.projectLabel} disabled className={INPUT} aria-label="Project Code" />
                  ) : (
                    <MasterAutocompleteField
                      label="Project Code" compact masterKey="project" displayValue={form.projectLabel}
                      onSelect={(o) => setForm((p) => ({ ...p, projectId: Number(o.id), projectLabel: codeName(o.code, o.name) }))}
                      onClear={() => setForm((p) => ({ ...p, projectId: null, projectLabel: "" }))}
                    />
                  )}
                </div>
              </FieldRow>
              <FieldRow label="Explanation" htmlFor="gl-explanation"><input id="gl-explanation" value={form.explanation} onChange={(e) => set("explanation", e.target.value)} className={cn(INPUT, "max-w-[280px]")} /></FieldRow>
            </div>
            <div className="hidden lg:block" />
            <div className="self-start rounded-sm border bg-muted/20 px-2 py-1" data-testid="gl-info-panel">
              <InfoRow label="RegBookNo" value={header?.regBookNo} />
              <InfoRow label="Workplace" value={header?.workplaceName} />
              <InfoRow label="Resource" value={header?.resource?.resource} />
              <InfoRow label="Resource Type" value={header?.resource?.resourceType} onOpen={openSource} />
              <InfoRow label="Resource No" value={header?.resource?.resourceNo} onOpen={openSource} />
            </div>
          </fieldset>

          {/* Detail grid: this box owns the grid's minimum height; everything inside is min-h-0, so
              the rows scroll within it and nothing can extend past its bottom edge. */}
          <div className="flex min-h-[280px] min-w-0 flex-1 flex-col">
            <div className="w-fit rounded-t-sm border border-b-0 bg-background px-3 py-0.5 text-[12px] text-primary">General</div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm rounded-tl-none border">
              {loading ? <div className="h-48" /> : (
                <GlReceiptLineGrid
                  key={header?.hasInvoiceLines ? "jv" : "gl"}
                  ref={grid}
                  receiptId={receiptId}
                  readOnly={readOnly}
                  invoiceColumns={!!header?.hasInvoiceLines}
                  onTotalsChange={setTotals}
                  onSelectAccount={setAccount}
                  onSaved={() => { setBalanceTick((n) => n + 1); }}
                />
              )}
            </div>
          </div>
          </div>

          {/* Footer, in normal flow below the grid (never shrinks): selected account + balance on
              the left, Debit / Credit totals on the right; they wrap onto separate lines when narrow. */}
          <div className="flex shrink-0 flex-wrap items-start justify-between gap-x-8 gap-y-3 border-t px-2 pb-1 pt-2" data-testid="gl-footer">
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1">
              <span className="text-right text-foreground/80" data-testid="gl-account-name-label">Account Name</span>
              <span className="min-w-0 break-words" data-testid="gl-account-name">{account?.name ?? ""}</span>
              <span className="text-right text-foreground/80" data-testid="gl-balance-label" title="Posted vouchers only — drafts are shown separately">Balance (posted)</span>
              <span data-testid="gl-account-balance" className="tabular-nums whitespace-nowrap" title="Posted vouchers only">
                {account && balance ? <>{format(balance.balance, "amount")}<span className="ml-6">{balance.side}</span></> : ""}
              </span>
              {account && balance && (balance.draftDebit || balance.draftCredit) ? (
                <>
                  <span className="text-right text-foreground/80">Unposted</span>
                  <span className="tabular-nums whitespace-nowrap text-[11px] text-amber-700 dark:text-amber-400" data-testid="gl-account-draft">
                    Dr {format(balance.draftDebit, "amount")} · Cr {format(balance.draftCredit, "amount")} (drafts, not in the balance)
                  </span>
                </>
              ) : null}
              {account?.lineId ? (
                <>
                  <span className="text-right text-foreground/80">Party</span>
                  {readOnly || !isDraft ? (
                    <span data-testid="gl-line-party">{account.party ? `${account.party.code ?? ""} — ${account.party.name ?? ""} (${account.party.role})` : ""}</span>
                  ) : (
                    <span className="flex flex-wrap items-center gap-1">
                      <select aria-label="Party of the selected line" data-testid="gl-line-party-select" className="h-[22px] max-w-[220px] rounded-[2px] border border-input bg-background px-1 text-[12px]"
                        value={account.party?.id ?? ""} onChange={(e) => setLineParty(e.target.value ? Number(e.target.value) : null, account.party?.role ?? null)}>
                        <option value="">— none —</option>
                        {parties.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
                      </select>
                      {account.party && (
                        <select aria-label="Role" className="h-[22px] rounded-[2px] border border-input bg-background px-1 text-[12px]" value={account.party.role}
                          onChange={(e) => setLineParty(account.party!.id, e.target.value as "supplier" | "customer")}>
                          <option value="supplier">Supplier</option>
                          <option value="customer">Customer</option>
                        </select>
                      )}
                    </span>
                  )}
                </>
              ) : null}
            </div>
            <div className="ml-auto flex min-w-0 max-w-full flex-col items-end gap-1.5">
              <div className="grid grid-cols-[minmax(110px,auto)_minmax(110px,auto)] gap-x-6 gap-y-0.5 text-right">
                <span className="font-semibold" data-testid="gl-debit-label">Debit</span>
                <span className="font-semibold" data-testid="gl-credit-label">Credit</span>
                <div className="contents tabular-nums" data-testid="gl-totals">
                  <span className="whitespace-nowrap" data-testid="gl-total-debit">{format(totals.debit, "amount")}</span>
                  <span className="whitespace-nowrap" data-testid="gl-total-credit">{format(totals.credit, "amount")}</span>
                </div>
              </div>
              {difference !== 0 && (
                <div className="max-w-full text-right text-[11px] leading-snug text-amber-700 dark:text-amber-400" data-testid="gl-difference">
                  Debit and credit differ by {format(Math.abs(difference), "amount")}
                </div>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="Attachments" className="min-h-0 flex-1 rounded-sm border bg-background p-3">
          {receiptId ? (
            <AttachmentsTab itemId={receiptId} readOnly={readOnly} api={client} />
          ) : (
            <Empty className="py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon"><Lock /></EmptyMedia>
                <EmptyTitle>Save required</EmptyTitle>
                <EmptyDescription>Save the GL receipt first to add attachments.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmReverse} onOpenChange={setConfirmReverse}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reverse GL receipt {header?.receiptNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              A new posted voucher dated today is created with every debit and credit swapped (supplier/customer entries too), so the two net to zero. This voucher stays on record unchanged. A voucher can be reversed only once.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction onClick={reverse}>Reverse</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete GL receipt {header?.receiptNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              The receipt and its lines are removed from the list (soft delete). This is refused while another document still refers to it.
            </AlertDialogDescription>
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
