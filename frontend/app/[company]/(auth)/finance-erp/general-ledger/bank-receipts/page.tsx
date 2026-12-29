"use client";

import { ApprovalLevelsNote } from "@/components/access/approval-levels";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BookCheck, CheckCircle2, FilePlus2, List, Lock, Pencil, RefreshCw, RotateCcw, Save, Search, Trash2, Undo2 } from "lucide-react";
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
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { BANK_RECEIPT_PATH, BANK_RECEIPTS_LIST_PATH, codeName, showDate, typeLabel, type BankReceiptType } from "@/lib/finance-erp/general-ledger/bank-receipt";
import { cn } from "@/lib/utils";
import { BankReceiptLineGrid, type BankReceiptLineGridHandle } from "./_components/bank-receipt-line-grid";

// Bank Receipt — one FI_BankReceipt with its FI_BankReceiptItem lines and FI_BankReceiptAttachment
// files (legacyErpApi.bankReceipts / bank-receipt.service.ts). Layout follows the legacy Bank Receipt
// screen: General + Attachments tabs; Receipt No / Receipt Date; Special Code, Access Code, Document,
// C, Forex Type + Rate, Cost Center, Explanation; the read-only Workplace / Resource / Cash panel; the
// detail grid (Column Definitions per receipt type); the selected line's bank account name beside the
// Debit / Credit totals.
// The receipt type comes from the list's New selector (?receiptType=) and never changes once saved.
// Read-only in view mode, or when the receipt is approved / locked / closed / cancelled / already
// linked to a GL receipt (the server enforces the same).
// Workflow (separate, explicit steps — bank-receipt.service.ts / bank-receipt-posting.service.ts):
// Approve → Post (General Ledger voucher; 4-Bank Payment only, after a server-side preview of the exact
// voucher with its errors / warnings) → Reverse (mirrored voucher; back to approved) → Unapprove.

interface Header {
  id: number;
  receiptType: number;
  receiptTypeLabel: string | null;
  amountSide: "credit" | "both";
  receiptNo: string;
  receiptDate: string | null;
  documentNo: string | null;
  controlCode: number | null;
  specialCode: string | null;
  accessCode: string | null;
  explanation: string | null;
  costCenterId: number | null; costCenterCode: string | null; costCenterName: string | null;
  forexId: number | null; forexCode: string | null; forexRate: number | null;
  cashCode: string | null; cashName: string | null;
  workplaceName: string | null;
  sourceModule: number | null; sourceId: string | null;
  glReceiptNo: string | null;
  glReceiptDate: string | null;
  debit: number; credit: number;
  readOnlyReason: string | null;
  isApproved?: boolean;
  approvalRequired?: boolean;
  isLocked?: boolean;
  glReceiptId?: number | null;
}

/** GET /bank-receipts/:id/posting-preview — the voucher posting would write (bank-receipt-posting.service.ts). */
interface PostingPreview {
  receiptNo: string;
  postable: boolean;
  status: "posted" | "approved" | "unapproved" | "closed";
  errors: string[];
  warnings: string[];
  lines: Array<{ receiptLine: number; side: "opposite" | "bank"; accountCode: string; accountName: string; debit: string; credit: string }>;
  totalDebit: string;
  totalCredit: string;
}

/** Only these receipt types can be posted (BANK_RECEIPT_POSTING on the server). */
const POSTABLE_TYPES = new Set([4]);

type Form = {
  receiptNo: string; receiptDate: string; documentNo: string; controlCode: string; specialCode: string; accessCode: string;
  explanation: string; costCenterId: number | null; costCenterLabel: string; forexId: number | null; forexLabel: string; forexRate: string;
};

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const EMPTY: Form = {
  receiptNo: "", receiptDate: today(), documentNo: "", controlCode: "", specialCode: "", accessCode: "",
  explanation: "", costCenterId: null, costCenterLabel: "", forexId: null, forexLabel: "", forexRate: "",
};
const formOf = (h: Header): Form => ({
  receiptNo: h.receiptNo ?? "", receiptDate: h.receiptDate ?? "", documentNo: h.documentNo ?? "",
  controlCode: h.controlCode == null ? "" : String(h.controlCode), specialCode: h.specialCode ?? "", accessCode: h.accessCode ?? "",
  explanation: h.explanation ?? "", costCenterId: h.costCenterId ?? null, costCenterLabel: codeName(h.costCenterCode, h.costCenterName),
  forexId: h.forexId ?? null, forexLabel: h.forexCode ?? "", forexRate: h.forexRate == null ? "" : String(h.forexRate),
});
const headerDto = (f: Form) => ({
  receiptDate: f.receiptDate, documentNo: f.documentNo, controlCode: f.controlCode.trim() === "" ? null : Number(f.controlCode),
  specialCode: f.specialCode, accessCode: f.accessCode, explanation: f.explanation, costCenterId: f.costCenterId,
  forexId: f.forexId, forexRate: f.forexRate.trim() === "" ? null : Number(f.forexRate),
});

function FieldRow({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="truncate text-right text-[12px] text-foreground/80">{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_minmax(0,1fr)] items-center gap-2 border-b border-border/60 py-[3px] last:border-b-0">
      <span className="truncate text-right text-[12px] text-foreground/80">{label}</span>
      <span className="truncate text-[12px] text-muted-foreground" data-info={label}>{value || " "}</span>
    </div>
  );
}

const INPUT = "h-[22px] w-full rounded-[2px] border border-input bg-background px-1.5 text-[12px] outline-none focus:border-primary disabled:bg-muted/40 disabled:text-foreground";

export default function BankReceiptPage() {
  const router = useRouter();
  const params = useWorkspaceSearchParams();
  const initialId = params.get("id");
  const initialType = Number(params.get("receiptType")) || null;
  const initialMode = (params.get("mode") as "view" | "edit" | "create" | null) ?? (initialId ? "edit" : "create");
  const client = legacyErpApi.bankReceipts;
  const { format, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

  const [types, setTypes] = useState<BankReceiptType[]>([]);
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
  const [busy, setBusy] = useState<null | "approve" | "unapprove" | "post" | "reverse">(null);
  const [preview, setPreview] = useState<PostingPreview | null>(null);
  const [confirmReverse, setConfirmReverse] = useState(false);
  const [tab, setTab] = useState("General");
  const grid = useRef<BankReceiptLineGridHandle>(null);
  const [totals, setTotals] = useState({ debit: 0, credit: 0, forexDebit: 0, forexCredit: 0 });
  const [bankAccount, setBankAccount] = useState<{ id: number; name: string } | null>(null);
  const [findNo, setFindNo] = useState("");

  useEffect(() => {
    Promise.resolve().then(() => client.types()).then((t: any) => setTypes(Array.isArray(t) ? t : [])).catch(() => setTypes([]));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const receiptType = header?.receiptType ?? initialType;
  const typeCfg = types.find((t) => t.receiptType === receiptType) ?? null;
  const amountSide = header?.amountSide ?? typeCfg?.amountSide ?? "both";
  const typeText = header ? typeLabel(header) : typeCfg ? typeLabel(typeCfg) : receiptType ? String(receiptType) : "";
  const readOnly = mode === "view" || !!header?.readOnlyReason;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((p) => ({ ...p, [k]: v }));

  // Same shape as the legacy tab: "Bank Receipt [4-Bank Payment] - 00000001".
  useWorkspaceTabTitle(header ? `Bank Receipt [${typeText}] - ${header.receiptNo}` : receiptType ? `New Bank Receipt [${typeText}]` : undefined);

  const apply = (h: Header) => {
    setHeader(h);
    const f = formOf(h);
    setForm(f);
    saved.current = f;
    setReceiptId(h.id);
    setFindNo(h.receiptNo ?? "");
  };

  const [approval, setApproval] = useState<any | null>(null);
  /** With approval on (Approval Matrix): the request's status and level progress. */
  const loadApproval = async (id: number, h: Header | null) => {
    if (!h?.approvalRequired) { setApproval(null); return; }
    setApproval(await client.approvalStatus(id).catch(() => null));
  };
  /** After a Save with approval on, the receipt goes (back) to Pending Approval, as Inventory Receipts do. */
  const submitIfRequired = async (id: number) => {
    const h: Header = await client.get(id);
    if (h.approvalRequired && !h.isApproved) await client.submitForApproval(id).catch((e: any) => toast.error(e?.message || "Could not send the receipt for approval"));
    await loadApproval(id, h);
  };
  const load = async (id: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const h: Header = await client.get(id);
      apply(h);
      await loadApproval(id, h);
    } catch (e: any) {
      setLoadError(e?.message || "Could not load the bank receipt");
    } finally {
      setLoading(false);
    }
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
        if (left) toast.warning(`Saved; ${left} line(s) need a bank account and are not saved yet`);
        else toast.success("Saved");
        await submitIfRequired(receiptId);
      } else {
        const created: Header = await client.create({ ...headerDto(form), receiptType, receiptNo: form.receiptNo.trim() || undefined });
        apply(created);
        setMode("edit");
        const failed = (await grid.current?.commitDrafts(created.id)) ?? 0;
        apply(await client.get(created.id));
        if (failed) toast.warning(`Bank receipt ${created.receiptNo} created; ${failed} line(s) need a bank account and were not saved`);
        else toast.success(`Bank receipt ${created.receiptNo} created`);
        await submitIfRequired(created.id);
      }
    } catch (e: any) {
      toast.error(e?.message || "Could not save the bank receipt");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setConfirmDelete(false);
    if (!receiptId) return;
    try {
      await client.delete(receiptId);
      toast.success(`Bank receipt ${header?.receiptNo} deleted`);
      navigateOrOpenTab(router, BANK_RECEIPTS_LIST_PATH);
    } catch (e: any) {
      toast.error(e?.message || "Could not delete the bank receipt");
    }
  };

  // ── Approval and posting ────────────────────────────────────────────────────────────────
  const posted = !!header?.glReceiptId;
  const status = !header ? null : posted ? "Posted" : header.isApproved ? "Approved" : "Unapproved";
  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<any>, done: (r: any) => string) => {
    if (!receiptId) return;
    setBusy(kind);
    try {
      const r = await fn();
      toast.success(done(r));
      for (const w of (r?.warnings as string[] | undefined) ?? []) toast.warning(w);
      await load(receiptId);
    } catch (e: any) {
      toast.error(e?.message || `Could not ${kind} the bank receipt`);
    } finally {
      setBusy(null);
    }
  };
  const approve = () => run("approve", () => client.approve(receiptId!),
    (r) => (r?.isApproved ? `Bank receipt ${header?.receiptNo} approved` : "Your level is approved — sent to the next level"));
  const unapprove = () => run("unapprove", () => client.unapprove(receiptId!), () => `Bank receipt ${header?.receiptNo} unapproved`);
  const openPostDialog = async () => {
    if (!receiptId) return;
    setBusy("post");
    try {
      setPreview(await client.postingPreview(receiptId));
    } catch (e: any) {
      toast.error(e?.message || "Could not prepare the posting");
    } finally {
      setBusy(null);
    }
  };
  const post = () => {
    setPreview(null);
    return run("post", () => client.post(receiptId!), (r) => `Posted to the General Ledger as voucher ${r?.glReceiptNo ?? ""}`.trim());
  };
  const reverse = () => {
    setConfirmReverse(false);
    return run("reverse", () => client.reverse(receiptId!), (r) => `Posting reversed by voucher ${r?.reversal?.receiptNo ?? ""}`.trim());
  };

  // Receipt No search (this receipt type): opens the match in its own tab.
  const find = async () => {
    const no = (receiptId ? findNo : form.receiptNo).trim();
    if (!no || !receiptType) { navigateOrOpenTab(router, BANK_RECEIPTS_LIST_PATH); return; }
    try {
      const r: any = await client.getByReceiptNo(receiptType, no);
      navigateOrOpenTab(router, `${BANK_RECEIPT_PATH}?id=${r.id}&mode=${r.readOnlyReason ? "view" : "edit"}`);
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
            <EmptyTitle>Bank receipt not available</EmptyTitle>
            <EmptyDescription>{loadError ?? "Open a bank receipt, or pick a receipt type on the Bank Receipts list and press New."}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={() => navigateOrOpenTab(router, BANK_RECEIPTS_LIST_PATH)}><List className="mr-1 h-3.5 w-3.5" />Bank Receipts</Button>
        </Empty>
      </div>
    );
  }
  if (types.length && !header && receiptType && !typeCfg && !loading) {
    return <div className="p-6 text-sm text-destructive">Unknown bank receipt type {receiptType}.</div>;
  }

  const btn = "h-7 px-2 text-xs";
  const resourceNo = header?.sourceId ?? null;

  return (
    <div className="flex h-full min-h-[calc(100vh-8rem)] flex-col gap-2 bg-muted/30 p-2 text-[12px]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-2 text-sm font-semibold" data-testid="br-title">{header ? `Bank Receipt [${typeText}] - ${header.receiptNo}` : `New Bank Receipt [${typeText}]`}</span>
        {header?.readOnlyReason && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{header.readOnlyReason[0].toUpperCase() + header.readOnlyReason.slice(1)}{header.glReceiptNo ? ` · GL ${header.glReceiptNo}` : ""}</Badge>}
        {readOnly && <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal"><Lock className="h-2.5 w-2.5" />Read only</Badge>}
        {status && (
          <Badge variant="outline" data-testid="br-status"
            className={cn("h-5 text-[11px] font-normal", status === "Posted" ? "border-emerald-600/50 text-emerald-700 dark:text-emerald-400" : status === "Approved" ? "border-primary/50 text-primary" : "text-muted-foreground")}>
            {status}
          </Badge>
        )}
        {header?.approvalRequired && !header.isApproved && (
          <Badge variant="secondary" className="h-5 text-[11px] font-normal" data-testid="br-approval">
            {approval?.status === "pending_approval" ? "Pending Approval" : approval?.status === "rejected" ? "Rejected" : "Not sent for approval"}
          </Badge>
        )}
        <ApprovalLevelsNote status={approval} />
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <ListButton href={BANK_RECEIPTS_LIST_PATH} className={btn} />
          {receiptType && <Button variant="outline" size="sm" className={btn} onClick={() => navigateOrOpenTab(router, `${BANK_RECEIPT_PATH}?mode=create&receiptType=${receiptType}`)}><FilePlus2 className="mr-1 h-3.5 w-3.5" />New</Button>}
          {/* Approval / posting: saved receipts only, never while there are unsaved edits. */}
          {header && !header.isApproved && !header.readOnlyReason && mode !== "view" && (!header.approvalRequired || approval?.status === "pending_approval") && (
            <Button variant="outline" size="sm" className={btn} onClick={approve} disabled={!!busy || loading || dirty} data-testid="br-approve"
              title={dirty ? "Save your changes first" : "Approve this receipt (it becomes read-only)"}><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Approve</Button>
          )}
          {header?.isApproved && !posted && (
            <Button variant="outline" size="sm" className={btn} onClick={unapprove} disabled={!!busy || loading} data-testid="br-unapprove"><Undo2 className="mr-1 h-3.5 w-3.5" />Unapprove</Button>
          )}
          {header?.isApproved && !posted && POSTABLE_TYPES.has(header.receiptType) && (
            <Button size="sm" className={btn} onClick={openPostDialog} disabled={!!busy || loading} data-testid="br-post"><BookCheck className="mr-1 h-3.5 w-3.5" />Post</Button>
          )}
          {posted && (
            <Button variant="outline" size="sm" className={btn} onClick={() => setConfirmReverse(true)} disabled={!!busy || loading} data-testid="br-reverse"><RotateCcw className="mr-1 h-3.5 w-3.5" />Reverse</Button>
          )}
          {mode === "view" && header && !header.readOnlyReason && (
            <Button variant="outline" size="sm" className={btn} onClick={() => setMode("edit")}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
          )}
          {!readOnly && <Button size="sm" className={btn} onClick={save} disabled={saving || loading} data-testid="br-save"><Save className="mr-1 h-3.5 w-3.5" />{saving ? "Saving..." : "Save"}</Button>}
          {receiptId && !readOnly && (
            <Button variant="outline" size="sm" className={cn(btn, "text-destructive hover:text-destructive")} onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-3.5 w-3.5" />Delete</Button>
          )}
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
            <fieldset className="grid shrink-0 grid-cols-1 gap-3 px-2 lg:grid-cols-[minmax(0,420px)_1fr_minmax(0,260px)]" disabled={readOnly || loading}>
              <div className="space-y-1">
                <FieldRow label="Receipt No" htmlFor="br-receipt-no">
                  <div className="relative max-w-[200px]">
                    {receiptId ? (
                      <input id="br-receipt-no" value={findNo} onChange={(e) => setFindNo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && find()}
                        className={cn(INPUT, "pr-6 font-semibold")} title="Type another Receipt No and press Enter to open it" />
                    ) : (
                      <input id="br-receipt-no" value={form.receiptNo} onChange={(e) => set("receiptNo", e.target.value)} className={cn(INPUT, "pr-6 font-semibold")} />
                    )}
                    <button type="button" onClick={find} title="Find a bank receipt" aria-label="Find a bank receipt"
                      className="absolute right-1 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground">
                      <Search className="h-3 w-3" />
                    </button>
                  </div>
                </FieldRow>
                <FieldRow label="Receipt Date" htmlFor="br-receipt-date"><input id="br-receipt-date" type="date" value={form.receiptDate} onChange={(e) => set("receiptDate", e.target.value)} className={cn(INPUT, "max-w-[140px]")} /></FieldRow>
                <FieldRow label="Special Code" htmlFor="br-special"><input id="br-special" maxLength={15} value={form.specialCode} onChange={(e) => set("specialCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                <FieldRow label="Access Code" htmlFor="br-access"><input id="br-access" maxLength={15} value={form.accessCode} onChange={(e) => set("accessCode", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                <FieldRow label="Document" htmlFor="br-document"><input id="br-document" maxLength={50} value={form.documentNo} onChange={(e) => set("documentNo", e.target.value)} className={cn(INPUT, "max-w-[120px]")} /></FieldRow>
                <FieldRow label="C" htmlFor="br-c"><input id="br-c" inputMode="numeric" value={form.controlCode} onChange={(e) => set("controlCode", e.target.value)} className={cn(INPUT, "max-w-[40px]")} title="Control Code" /></FieldRow>
                <FieldRow label="Forex Type - Rate">
                  <div className="flex max-w-[260px] items-center gap-1 [&_input]:h-[22px] [&_input]:text-[12px]">
                    <div className="w-[130px]">
                      {readOnly ? <input value={form.forexLabel} disabled className={INPUT} aria-label="Forex Type" /> : (
                        <MasterAutocompleteField label="Forex Type" compact masterKey="forex" displayValue={form.forexLabel}
                          onSelect={(o) => setForm((p) => ({ ...p, forexId: Number(o.id), forexLabel: o.code ?? o.name ?? "" }))}
                          onClear={() => setForm((p) => ({ ...p, forexId: null, forexLabel: "" }))} />
                      )}
                    </div>
                    <input aria-label="Forex Rate" inputMode="decimal" value={form.forexRate} onChange={(e) => set("forexRate", e.target.value)} className={cn(INPUT, "w-[90px] text-right")} />
                  </div>
                </FieldRow>
                <FieldRow label="Cost Center">
                  <div className="max-w-[200px] [&_input]:h-[22px] [&_input]:text-[12px]">
                    {readOnly ? <input value={form.costCenterLabel} disabled className={INPUT} aria-label="Cost Center" /> : (
                      <MasterAutocompleteField label="Cost Center" compact masterKey="cost-center" displayValue={form.costCenterLabel}
                        onSelect={(o) => setForm((p) => ({ ...p, costCenterId: Number(o.id), costCenterLabel: codeName(o.code, o.name) }))}
                        onClear={() => setForm((p) => ({ ...p, costCenterId: null, costCenterLabel: "" }))} />
                    )}
                  </div>
                </FieldRow>
                <FieldRow label="Explanation" htmlFor="br-explanation"><input id="br-explanation" maxLength={100} value={form.explanation} onChange={(e) => set("explanation", e.target.value)} className={cn(INPUT, "max-w-[280px]")} /></FieldRow>
              </div>
              <div className="hidden lg:block" />
              <div className="self-start rounded-sm border bg-muted/20 px-2 py-1" data-testid="br-info-panel">
                <InfoRow label="Workplace" value={header?.workplaceName} />
                <InfoRow label="Resource" value={header?.sourceModule != null ? `Module ${header.sourceModule}` : null} />
                <InfoRow label="Resource No" value={resourceNo} />
                <InfoRow label="Cash" value={header ? codeName(header.cashCode, header.cashName) : null} />
              </div>
            </fieldset>

            <div className="flex min-h-[280px] min-w-0 flex-1 flex-col">
              <div className="w-fit rounded-t-sm border border-b-0 bg-background px-3 py-0.5 text-[12px] text-primary">General</div>
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-sm rounded-tl-none border">
                {loading || !receiptType ? <div className="h-48" /> : (
                  <BankReceiptLineGrid
                    key={`${receiptType}-${amountSide}`}
                    ref={grid}
                    receiptId={receiptId}
                    receiptType={receiptType}
                    amountSide={amountSide}
                    readOnly={readOnly}
                    onTotalsChange={setTotals}
                    onSelectBankAccount={setBankAccount}
                  />
                )}
              </div>
            </div>
          </div>

          {/* Footer (legacy layout): selected line's bank account and the linked General Ledger receipt on
              the left; Debit / Credit totals, then the forex Debit / Credit totals, on the right. */}
          <div className="flex shrink-0 flex-wrap items-start justify-between gap-x-8 gap-y-3 border-t px-2 pb-1 pt-2" data-testid="br-footer">
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5">
              <span className="text-right text-foreground/80">Account Name</span>
              <span className="min-w-0 break-words" data-testid="br-account-name">{bankAccount?.name ?? ""}</span>
              <span className="text-right text-foreground/80">General Ledger</span>
              <span className="whitespace-nowrap" data-testid="br-general-ledger">
                {header?.glReceiptNo ? <>{showDate(header.glReceiptDate)}<span className="ml-6">{header.glReceiptNo}</span></> : ""}
              </span>
            </div>
            <div className="ml-auto grid grid-cols-[minmax(110px,auto)_minmax(110px,auto)] gap-x-6 gap-y-0.5 text-right">
              <span className="font-semibold">Debit</span>
              <span className="font-semibold">Credit</span>
              <span className="whitespace-nowrap tabular-nums" data-testid="br-total-debit">{format(totals.debit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums" data-testid="br-total-credit">{format(totals.credit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums text-muted-foreground" title="Forex Debit total" data-testid="br-total-forex-debit">{format(totals.forexDebit, "amount")}</span>
              <span className="whitespace-nowrap tabular-nums text-muted-foreground" title="Forex Credit total" data-testid="br-total-forex-credit">{format(totals.forexCredit, "amount")}</span>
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
                <EmptyDescription>Save the bank receipt first to add attachments.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete bank receipt {header?.receiptNo}?</AlertDialogTitle>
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

      {/* Post: the server's preview of the exact voucher, with every error / warning, before anything is written. */}
      <AlertDialog open={!!preview} onOpenChange={(o) => { if (!o) setPreview(null); }}>
        <AlertDialogContent className="sm:max-w-2xl" data-testid="br-post-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Post bank receipt {preview?.receiptNo} to the General Ledger?</AlertDialogTitle>
            <AlertDialogDescription>
              A journal voucher is created and the receipt is locked. Reverse it later to undo the posting.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {!!preview?.errors.length && (
            <ul className="space-y-1 rounded-sm border border-destructive/40 bg-destructive/5 p-2 text-[12px] text-destructive" data-testid="br-post-errors">
              {preview.errors.map((e) => <li key={e}>{e}</li>)}
            </ul>
          )}
          {!!preview?.warnings.length && (
            <ul className="space-y-1 rounded-sm border border-amber-500/50 bg-amber-500/10 p-2 text-[12px] text-amber-800 dark:text-amber-300" data-testid="br-post-warnings">
              {preview.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          {!!preview?.lines.length && (
            <div className="max-h-[40vh] overflow-auto rounded-sm border">
              <table className="w-full border-collapse text-[12px]" data-testid="br-post-lines">
                <thead className="sticky top-0 bg-muted">
                  <tr className="[&>th]:border-b [&>th]:px-2 [&>th]:py-1 [&>th]:text-left [&>th]:font-medium">
                    <th>Line</th><th>Account</th><th className="text-right!">Debit</th><th className="text-right!">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.lines.map((l, i) => (
                    <tr key={i} className="[&>td]:border-b [&>td]:px-2 [&>td]:py-1">
                      <td className="text-muted-foreground">{l.receiptLine} · {l.side === "bank" ? "Bank" : "Opposite"}</td>
                      <td>{l.accountCode} — {l.accountName}</td>
                      <td className="text-right tabular-nums">{Number(l.debit) ? format(Number(l.debit), "amount") : ""}</td>
                      <td className="text-right tabular-nums">{Number(l.credit) ? format(Number(l.credit), "amount") : ""}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="font-semibold [&>td]:px-2 [&>td]:py-1">
                    <td colSpan={2} className="text-right">Total</td>
                    <td className="text-right tabular-nums">{format(Number(preview.totalDebit), "amount")}</td>
                    <td className="text-right tabular-nums">{format(Number(preview.totalCredit), "amount")}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={post} disabled={!preview?.postable} data-testid="br-post-confirm">Post</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmReverse} onOpenChange={setConfirmReverse}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reverse the posting of bank receipt {header?.receiptNo}?</AlertDialogTitle>
            <AlertDialogDescription>
              A mirrored journal voucher cancels voucher {header?.glReceiptNo}. The receipt stays approved and can be posted again, or unapproved to edit it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction onClick={reverse} data-testid="br-reverse-confirm">Reverse</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
