"use client";

import { ApprovalLevelsNote } from "@/components/access/approval-levels";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { Button } from "@/components/ui/button";
import { ListButton } from "@/components/shared/list-button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { ScrollableTabsList } from "@/components/shared/scrollable-tabs-list";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { RowContextMenu, RowActionsMenu } from "@/components/legacy-erp/row-actions";
import { gatePassAction, gatePassKind } from "@/components/legacy-erp/inward-gate-pass";
import { createInvoiceAction } from "@/components/legacy-erp/create-invoice-action";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";
import { legacyErpApi, approvalConfigApi } from "@/lib/nexuscore-api";
import { currentAccountLabel } from "@/lib/legacy-erp/saved-line-refs";
import { useDraftForm } from "@/hooks/legacy-erp/use-draft-form";
import { toast } from "sonner";
import { Search, Save, FilePlus2, Truck, Lock, BadgeCheck, XCircle, ShieldAlert, CheckCircle2, RotateCcw } from "lucide-react";
import { ModuleHeader } from "@/components/legacy-erp/module-header";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";
import { useWorkspaceRecordId } from "@/hooks/use-workspace-record-id";
import { useWorkspaceDirty } from "@/hooks/use-workspace-dirty";
import { FormSection } from "@/components/forms/form-section";
import { FormTextField as FieldText, FieldLabel } from "@/components/forms/form-field";
import { MasterAutocompleteField } from "@/components/legacy-erp/master-autocomplete-field";
import { AttachmentsTab } from "@/components/legacy-erp/attachments-tab";
import { receiptTypeTakesVatDefaults } from "@/lib/legacy-erp/vat";
import { InventoryReceiptLineGrid, type InventoryReceiptLineGridHandle, type ImportedPendingLine, type ImportedRelatedLine } from "./_components/inventory-receipt-line-grid";
import { consumePlanningPrefillLines } from "@/lib/legacy-erp/planning-prefill";
import { PendingOrdersDialog } from "./_components/pending-orders-dialog";
import { RelatedReceiptImportDialog } from "./_components/related-receipt-import-dialog";
import { CustomizedFieldsTab } from "./_components/customized-fields-tab";
import { getReceiptTypeConfig, SUBCONTRACT_RECEIPT_TYPES } from "@/lib/legacy-erp/receipt-types";
import { useUniversalActions, type RelatedReceiptRef } from "@/hooks/legacy-erp/use-universal-actions";
import { useUniversalActionShortcuts } from "@/hooks/legacy-erp/use-universal-action-shortcuts";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import { useWorkspaceTabTitle } from "@/hooks/use-workspace-tab-title";

// Inventory Receipt — a full ERP transaction screen mirroring the established Purchase Order
// screen architecture (Workspace tab, Save-required gating, toolbar search/new/save), but
// built on the genuinely separate IM_Receipt / IM_ReceiptItem tables (see
// inventory-receipt.service.ts's own header comment for why these are not the same entity as
// Purchase Order's IM_OrderReceipt / IM_OrderReceiptItem). Reuses Current Account (FI_Account
// via legacyErpApi.accounts) and Warehouse (generic "warehouse" master lookup) exactly as
// Purchase Order already does — no new lookup UI for either.
const TABS = ["General", "Detail", "Attachments", "Certificates", "Customized Fields"];
const CURRENT_ACCOUNTS_LIST_PATH = "/legacy-erp/current-accounts-list";
// General Settings -> Approval Configuration screenKey for this screen — must match
// inventory-receipt.service.ts's own screenKeyFor(receiptType) exactly (both derive from this
// screen's real MenuItem.href, the existing screen/module registry). Now generalized: Approve/
// Disapprove used to be wired for the genuine Purchase Receipt (receiptType===2) only; the
// generic receipt-type.controller.ts routes added for the Universal Action Menu expose the same
// InventoryReceiptService methods for every other type (Purchase Return=122, Received
// Connection Receipt=11, etc.), so this must resolve the same per-type screenKey the backend
// does instead of the type-2-only constant it used to be.
//
// HARDENING FIX: this used to special-case receiptType===2 to the bare, query-less URL. Every
// real "Inventory Receipts" MenuItem row (including "2 - Purchase Receipt" itself) was seeded
// with the `?receiptType=N` query string — the bare form matched no real MenuItem/
// ApprovalConfiguration row, so Approval-Required detection for Purchase Receipt specifically
// was silently broken. Removed to match inventory-receipt.service.ts's own fix exactly.
const screenKeyFor = (receiptType: number) => `/legacy-erp/inventory-receipts-list?receiptType=${receiptType}`;

const emptyForm: Record<string, any> = {
  receiptNo: "", receiptDate: new Date().toISOString().slice(0, 10), shipmentDate: "",
  documentNo: "", plateNumber: "", driverName: "",
  currentAccountId: "", currentAccountLabel: "", inWarehouseId: "", warehouseLabel: "",
  subcontractTypeId: "", subcontractTypeLabel: "", subcontractReceiptId: "", subcontractReceiptLabel: "",
  scriptId: "", scriptLabel: "",
};

const sanitizeRecord = (raw: Record<string, any>): Record<string, any> => {
  const merged: Record<string, any> = { ...emptyForm, ...raw };
  for (const key of Object.keys(emptyForm)) {
    if (merged[key] === null || merged[key] === undefined) merged[key] = emptyForm[key];
  }
  return merged;
};

function IdentitySection({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <div className="mb-3 flex items-center gap-2">
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-primary/60" />
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-foreground/70">General Info</h3>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">{children}</div>
    </div>
  );
}

export default function InventoryReceiptPage() {
  const router = useRouter();
  const searchParams = useWorkspaceSearchParams();
  const initialMode = (searchParams.get("mode") as "view" | "edit" | "create" | null) || "create";
  const initialId = searchParams.get("id");
  // Planning screens' own right-click receipt menu (Issue Purchase Receipt / a Subcontractor
  // Transactions category / Manufacturing / Wholesale / Warehouse Transfer — every action that
  // opens THIS shared screen) — real, already-resolved item/quantity/unit/color context, handed
  // off via lib/legacy-erp/planning-prefill.ts (see that file's own comment). Plain derived value
  // (not a useState lazy initializer) — see purchase-orders/page.tsx's own identical comment on
  // why: this screen's own searchParams can take a couple of early renders to settle on its final
  // value, and a one-time initializer would permanently lock onto an early, incomplete read.
  const incomingPrefillLines = consumePlanningPrefillLines(searchParams.get("prefillHandoff"));
  // Receipt Screen Replication — additive: absent/invalid/"2" all resolve to Purchase Receipt's
  // existing behavior exactly as before. Only an explicit ?receiptType=<other> switches the client
  // to the generic route (receipt-type.controller.ts) and the title/breadcrumb text.
  const receiptType = Number(searchParams.get("receiptType")) || 2;
  const cfg = getReceiptTypeConfig(receiptType);
  const client = receiptType === 2 ? legacyErpApi.inventoryReceipts : legacyErpApi.receipts(receiptType);
  // Referentially stable across renders (recreated only when receiptType actually changes) —
  // PendingOrdersDialog passed a fresh inline function here on every render into its own
  // `useEffect([open, currentAccountId, fetchPending])`, which saw a "changed" dependency every
  // time, re-ran, called setState, re-rendered this page, and created another new function —
  // "Maximum update depth exceeded" while the dialog was open.
  const pendingOrdersFetcher = useMemo(
    () => (receiptType === 11 ? (id: number) => legacyErpApi.orders(3).listPending(id, 11) : undefined),
    [receiptType]
  );
  // Subcontract Receipts List's own "Subcontract" grid column reads SubcontractTypeId's joined
  // name — this field is the only way a NEW record on these 4 types ever gets that column
  // populated (an existing record with a value already round-trips it via hydrate()/save() below
  // regardless of this flag; only the create-time INPUT was ever missing).
  const isSubcontractReceiptType = SUBCONTRACT_RECEIPT_TYPES.includes(receiptType as any);
  // Optional incoming prefill for the SAME existing "Subcontract Type" field just above (the
  // Planning screens' own right-click receipt menu, cascading by real Subcontract Type — see
  // receipt-menu.ts's own top comment). `subcontractTypeId` is the real MD_SubcontractType.RecId
  // — the SAME id this field's own MasterAutocompleteField (masterKey="subcontract-type") already
  // stores here when a user picks a row manually, sourced from the exact same lookup endpoint —
  // so it's safe to prefill both id and label directly; there is no separate/guessed value here,
  // just the one real record the user already selected in the menu. `subcontractTypeLabel` alone
  // (no id) is still accepted as a defensive fallback for a caller that only has the display name,
  // but every current caller (receipt-menu.ts) always sends both. Ignored entirely for any other
  // receipt type.
  const incomingSubcontractTypeId = isSubcontractReceiptType ? searchParams.get("subcontractTypeId") : null;
  const incomingSubcontractTypeLabel = isSubcontractReceiptType ? searchParams.get("subcontractTypeLabel") : null;

  const [codeInput, setCodeInput] = useState("");
  const [receiptId, setReceiptId] = useState<number | null>(null);
  useWorkspaceRecordId(receiptId);
  const [form, setForm] = useState<Record<string, any>>(() =>
    incomingSubcontractTypeLabel
      ? { ...emptyForm, subcontractTypeId: incomingSubcontractTypeId ?? "", subcontractTypeLabel: incomingSubcontractTypeLabel }
      : emptyForm
  );
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<"view" | "edit" | "create">(initialMode);
  // Approve / Unapprove, as on the Packing List: an approved receipt is locked (header, lines,
  // delete — the backend enforces the same) until it is unapproved. Saving never approves.
  const isApproved = !!receiptId && !!Number(form.isApproved);
  const readOnly = mode === "view" || isApproved;
  const [activeTab, setActiveTab] = useState("General");

  const lastSavedRef = useRef<Record<string, any>>(emptyForm);
  // Namespaced by receiptType — this same screen serves Purchase Receipt, Purchase Return, and
  // every other "Receipt Screen Replication" type, so each type's New-record draft stays isolated.
  // Also gated off whenever `incomingSubcontractTypeLabel` is present: arriving here via the
  // Planning screens' own process-scoped receipt menu (Subcontractor Transactions -> a process ->
  // a category) is a deliberate "start a fresh record for THIS process" action — restoring an
  // old, unrelated draft over that explicit prefill (this hook's restore effect resolves
  // asynchronously, so it would otherwise silently clobber the prefilled `form` state set above
  // moments after mount) would defeat the whole point of passing the process through.
  const { clearDraft } = useDraftForm({ storageKey: `inventoryReceiptDraft_${receiptType}`, enabled: receiptId == null && !incomingSubcontractTypeLabel, form, setForm });
  const lineGridRef = useRef<InventoryReceiptLineGridHandle>(null);
  // Company default VAT (VAT Accounts dialog) for new manually entered lines — only on the receipt
  // types that carry purchase / sale VAT (VAT_DEFAULT_RECEIPT_TYPES); internal stock movements keep
  // starting with no VAT. A failure to load just means no default (today's behaviour).
  const [vatDefaults, setVatDefaults] = useState<{ rate: string | null; mode: 0 | 1 | null } | null>(null);
  useEffect(() => {
    if (!receiptTypeTakesVatDefaults(receiptType)) { setVatDefaults(null); return; }
    let live = true;
    Promise.resolve().then(() => legacyErpApi.glVatAccounts.get())
      .then((v: any) => live && setVatDefaults(v?.defaultsAvailable ? { rate: v.defaultVatRate ?? null, mode: v.defaultVatMode ?? null } : null))
      .catch(() => live && setVatDefaults(null));
    return () => { live = false; };
  }, [receiptType]);
  // Grid-level User Defined Fields of the line grid (logical grid "InventoryReceiptLine") — stored
  // by this screen's Save. (The header's own Customized Fields tab keeps its own Save.)
  const [gridUdfDirty, setGridUdfDirty] = useState(false);
  // Pending Orders (Current Account -> right-click) — Purchase Order (type 1) sources Purchase
  // Receipt (type 2); Subcontract Order (type 3 — see order-types.config.ts) sources Outside
  // Process Receive Receipt (type 11), the same pairing assertRelatedImportSource's own comment
  // documents for the Related Receipt workflow. Neither applies to the other 15 Receipt Screen
  // Replication types this same page also serves.
  const [pendingOrdersOpen, setPendingOrdersOpen] = useState(false);
  const [alreadyImportedIds, setAlreadyImportedIds] = useState<Set<number>>(new Set());
  const openPendingOrders = () => {
    setAlreadyImportedIds(new Set(lineGridRef.current?.getImportedOrderReceiptItemIds() ?? []));
    setPendingOrdersOpen(true);
  };
  const importPendingLines = (lines: ImportedPendingLine[]) => lineGridRef.current?.importLines(lines);

  // Import Related Receipt (Current-Account-aware) — Purchase Return (ReceiptType=122) only.
  // Sources are Receipt Type 2 (Purchase Receipt) and Receipt Type 11 (Outside Process Receive
  // Receipt); Purchase Return is the only TARGET screen for this workflow — see
  // inventory-receipt.service.ts's assertRelatedImportSource for the matching backend guard.
  // Deliberately always-enabled (see use-universal-actions.ts's own comment): opening with no
  // Current Account selected shows the required message instead of opening the dialog, rather
  // than being unclickable.
  const [relatedImportOpen, setRelatedImportOpen] = useState(false);
  const [alreadyImportedRelatedIds, setAlreadyImportedRelatedIds] = useState<Set<number>>(new Set());
  const openRelatedImport = () => {
    if (!form.currentAccountId) {
      toast.error("Select a Current Account first to view related receipts.");
      return;
    }
    setAlreadyImportedRelatedIds(new Set(lineGridRef.current?.getImportedPurchaseReceiptItemIds() ?? []));
    setRelatedImportOpen(true);
  };
  const importRelatedLines = (lines: ImportedRelatedLine[]) => lineGridRef.current?.importRelatedLines(lines);

  // Current Account change handling (spec: "Clear/invalidate previously selected related
  // receipt lines that belong to the old Current Account... Do not allow stale or cross-account
  // source selections to remain silently active"). Fires only from the field's own onSelect/
  // onClear (genuine user interaction), never from programmatic form hydration on load. Closes
  // the dialog (its own next open re-fetches for whichever account is now selected — see its
  // `[open, currentAccountId]` effect) and invalidates any already-imported related lines via
  // the grid handle (see clearRelatedImportedLines's own doc comment for the drop-vs-detach
  // distinction). Scoped to receiptType===122 like the rest of this feature.
  const onCurrentAccountChanged = () => {
    if (receiptType !== 122) return;
    setRelatedImportOpen(false);
    lineGridRef.current?.clearRelatedImportedLines().then(({ removedDrafts, detachedLines }) => {
      if (removedDrafts || detachedLines) {
        toast.message("Current Account changed", {
          description: "Related-receipt-imported lines from the previous Current Account were cleared.",
        });
      }
    });
  };

  // General Settings -> Approval Configuration — now generalized to every Receipt Screen
  // Replication type this page serves (see screenKeyFor() above and receipt-type.controller.ts's
  // new approval routes), not just the genuine Purchase Receipt.
  const [approvalRequired, setApprovalRequired] = useState(false);
  // selfDecisionBlocked: the logged-in user submitted this pending receipt and self-approval is not
  // allowed — another user must approve / reject it (the backend refuses it either way).
  const [approvalStatus, setApprovalStatus] = useState<{ status: string; remarks?: string | null; selfDecisionBlocked?: boolean } | null>(null);
  const selfDecisionBlocked = approvalStatus?.status === "pending_approval" && !!approvalStatus.selfDecisionBlocked;
  const [approving, setApproving] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectRemarks, setRejectRemarks] = useState("");

  useEffect(() => {
    const key = screenKeyFor(receiptType);
    approvalConfigApi.list()
      .then((r: any) => {
        const found = Array.isArray(r) ? r.find((c: any) => c.screenKey === key) : null;
        setApprovalRequired(!!found?.approvalRequired);
      })
      .catch(() => {});
  }, [receiptType]);

  const refreshApprovalStatus = async (id: number) => {
    try {
      const s: any = await client.getApprovalStatus(id);
      setApprovalStatus(s ?? null);
    } catch {
      setApprovalStatus(null);
    }
  };

  useEffect(() => {
    if (receiptId) refreshApprovalStatus(receiptId); else setApprovalStatus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptId]);

  /** Approve / Unapprove change only the status fields — taken from the server's answer into both
   *  the form and the last-saved snapshot, so they never count as unsaved edits. */
  const applyApproval = (r: any) => {
    const patch = { isApproved: r.isApproved, approvedAt: r.approvedAt ?? null };
    setForm((p) => ({ ...p, ...patch }));
    lastSavedRef.current = { ...lastSavedRef.current, ...patch };
  };

  const runApproveReceipt = async () => {
    if (!receiptId) return;
    if (isDirty) { toast.error("Save your changes before approving."); return; }
    setApproving(true);
    try {
      const h: any = await client.approve(receiptId);
      applyApproval(h);
      // Approval Matrix: only this level may have been cleared — the next level's approvers decide next.
      toast.success(Number(h?.isApproved) ? `${cfg.label} approved` : "Your level is approved — sent to the next level");
      await refreshApprovalStatus(receiptId);
    } catch (e: any) {
      toast.error(e.message || "Approval failed");
    } finally {
      setApproving(false);
    }
  };

  const runUnapproveReceipt = async () => {
    if (!receiptId) return;
    setApproving(true);
    try {
      applyApproval(await client.unapprove(receiptId));
      if (mode === "view") setMode("edit");
      toast.success(`${cfg.label} reopened`);
      await refreshApprovalStatus(receiptId);
    } catch (e: any) {
      toast.error(e.message || "Unapprove failed");
    } finally {
      setApproving(false);
    }
  };

  const runRejectReceipt = async () => {
    if (!receiptId) return;
    if (!rejectRemarks.trim()) return toast.error("A rejection reason is required.");
    setApproving(true);
    try {
      await client.reject(receiptId, rejectRemarks.trim());
      toast.success("Rejected");
      setRejectOpen(false);
      setRejectRemarks("");
      await refreshApprovalStatus(receiptId);
    } catch (e: any) {
      toast.error(e.message || "Rejection failed");
    } finally {
      setApproving(false);
    }
  };

  useEffect(() => {
    if (!receiptId) {
      client.previewNextReceiptNo()
        .then((r: any) => {
          set("receiptNo", r.receiptNo);
          lastSavedRef.current = { ...lastSavedRef.current, receiptNo: r.receiptNo };
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptId]);

  const hydrate = async (r: any) => {
    const account = r.currentAccountId ? await legacyErpApi.accounts.get(r.currentAccountId).catch(() => null) : null;
    const warehouse = r.inWarehouseId ? await legacyErpApi.warehouses.get(r.inWarehouseId).catch(() => null) : null;
    return sanitizeRecord({
      ...r,
      receiptDate: r.receiptDate ? String(r.receiptDate).slice(0, 10) : emptyForm.receiptDate,
      shipmentDate: r.shipmentDate ? String(r.shipmentDate).slice(0, 10) : "",
      currentAccountLabel: currentAccountLabel(account),
      warehouseLabel: warehouse ? (warehouse as any).warehouseName : "",
      // get() already resolves these via a LEFT JOIN server-side (see inventory-receipt.service.ts)
      // — no second round-trip needed, unlike Current Account/Warehouse above. Deliberately not
      // filtered by Active there, so an already-saved record referencing a since-deactivated
      // value still shows its real Name here instead of going blank.
      subcontractTypeLabel: r.subcontractTypeName ?? "",
      subcontractReceiptLabel: r.subcontractReceiptName ?? "",
      scriptLabel: r.scriptReceiptNo ?? "",
    });
  };

  useEffect(() => {
    if (!initialId) return;
    (async () => {
      try {
        const r: any = await client.get(Number(initialId));
        const f = await hydrate(r);
        setForm(f);
        lastSavedRef.current = f;
        setReceiptId(r.id);
        setCodeInput(r.receiptNo);
      } catch (e: any) {
        toast.error(e.message || `Could not load ${cfg.label.toLowerCase()}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (k: string, v: any) => setForm((p) => ({ ...p, [k]: v }));

  const search = async () => {
    if (!codeInput.trim()) return;
    setSearching(true);
    try {
      const r: any = await client.getByReceiptNo(codeInput.trim());
      const f = await hydrate(r);
      setForm(f);
      lastSavedRef.current = f;
      setReceiptId(r.id);
      setMode("edit");
      toast.success("Loaded");
    } catch {
      toast.error(`No ${cfg.label.toLowerCase()} found with that Receipt No`);
    } finally {
      setSearching(false);
    }
  };

  const newRecord = () => {
    setReceiptId(null);
    setCodeInput("");
    setForm(emptyForm);
    lastSavedRef.current = emptyForm;
    setMode("create");
  };

  const save = async () => {
    if (!form.currentAccountId) return toast.error("Current Account is required");
    if (!form.inWarehouseId) return toast.error("Warehouse is required");
    if (receiptId && lineGridRef.current && !lineGridRef.current.validateUdf()) { setActiveTab("General"); return; }
    setSaving(true);
    try {
      const dto: Record<string, any> = {
        receiptDate: form.receiptDate, shipmentDate: form.shipmentDate || undefined,
        documentNo: form.documentNo || undefined, plateNumber: form.plateNumber || undefined,
        driverName: form.driverName || undefined,
        currentAccountId: Number(form.currentAccountId), inWarehouseId: Number(form.inWarehouseId),
      };
      // Subcontract Type is a real form field again (see IdentitySection below); Subcontract
      // Receipt/Script still have none — an existing record that already has a value keeps it
      // (hydrate() loads it into form state, so an edit-and-save round-trips it unchanged), a
      // brand-new record on these 4 types just never sets those two.
      if (isSubcontractReceiptType) {
        dto.subcontractTypeId = form.subcontractTypeId ? Number(form.subcontractTypeId) : null;
        dto.subcontractReceiptId = form.subcontractReceiptId ? Number(form.subcontractReceiptId) : null;
        dto.scriptId = form.scriptId ? Number(form.scriptId) : null;
      }
      if (!receiptId) dto.receiptNo = form.receiptNo?.trim() || undefined;
      let savedId = receiptId;
      if (receiptId) {
        const r: any = await client.update(receiptId, dto);
        const f = sanitizeRecord({
          ...r, receiptDate: String(r.receiptDate).slice(0, 10),
          shipmentDate: r.shipmentDate ? String(r.shipmentDate).slice(0, 10) : "",
          currentAccountLabel: form.currentAccountLabel, warehouseLabel: form.warehouseLabel,
          subcontractTypeLabel: form.subcontractTypeLabel, subcontractReceiptLabel: form.subcontractReceiptLabel,
          scriptLabel: form.scriptLabel,
        });
        setForm(f);
        lastSavedRef.current = f;
        // Lines of an existing receipt already have their ids; their grid UDF values go with this Save.
        // Lines not written yet (e.g. a Copy Line not edited since) go through the per-line save.
        await lineGridRef.current?.savePending();
        await lineGridRef.current?.saveUdf(receiptId);
        toast.success("Updated");
      } else {
        const r: any = await client.create(dto);
        const f = sanitizeRecord({
          ...r, receiptDate: String(r.receiptDate).slice(0, 10),
          shipmentDate: r.shipmentDate ? String(r.shipmentDate).slice(0, 10) : "",
          currentAccountLabel: form.currentAccountLabel, warehouseLabel: form.warehouseLabel,
          subcontractTypeLabel: form.subcontractTypeLabel, subcontractReceiptLabel: form.subcontractReceiptLabel,
          scriptLabel: form.scriptLabel,
        });
        setForm(f);
        lastSavedRef.current = f;
        setReceiptId(r.id);
        setCodeInput(r.receiptNo);
        await lineGridRef.current?.commitDrafts(r.id);
        savedId = r.id;
        clearDraft();
        toast.success("Created");
      }
      // General Settings -> Approval Configuration — Create/Modify -> Submit -> Pending
      // Approval. A no-op call chain (nothing below runs) whenever approval isn't required for
      // this screen, so Save's own behavior is otherwise completely unchanged.
      if (approvalRequired && savedId) {
        await client.submitForApproval(savedId);
        await refreshApprovalStatus(savedId);
        toast.message("Approval Required", {
          description: "This transaction cannot be completed until it has been approved by an authorized user.",
        });
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  const isDirty = !readOnly && (JSON.stringify(form) !== JSON.stringify(lastSavedRef.current) || gridUdfDirty);
  useWorkspaceDirty(isDirty, async () => { await save(); });

  // Universal Action Menu -> Return/Purchase Receipt submenu — the same PO->Receipt family this
  // screen's own `client.getRelatedReceipts` now exposes for every receipt type (see
  // ReceiptTraceabilityService); [] whenever this record was never linked to a Purchase Order.
  const [relatedReceipts, setRelatedReceipts] = useState<RelatedReceiptRef[]>([]);
  useEffect(() => {
    if (!receiptId) { setRelatedReceipts([]); return; }
    client.getRelatedReceipts(receiptId)
      .then((r: any) => setRelatedReceipts(Array.isArray(r) ? r : []))
      .catch(() => setRelatedReceipts([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiptId, receiptType]);
  const openRelatedReceipt = (r: RelatedReceiptRef) => {
    navigateOrOpenTab(router, `/legacy-erp/inventory-receipts?receiptType=${r.receiptType}&id=${r.id}&mode=view`);
  };

  // Universal Action Menu -> Delete — reuses this screen's own `client` (already resolved to
  // either legacyErpApi.inventoryReceipts or the generic receipts(receiptType) client), which
  // already wraps DeleteDependencyService via InventoryReceiptService.remove() for every type.
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const deleteReceipt = async () => {
    if (!receiptId) return;
    try {
      await client.delete(receiptId);
      toast.success(`${cfg.label} deleted`);
      setDeleteConfirmOpen(false);
      navigateOrOpenTab(router, "/legacy-erp/inventory-receipts-list");
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const universalActions = useUniversalActions({
    recordExists: !!receiptId,
    isDirty, saving,
    onSave: save,
    approvalRequired, approvalStatus, approving,
    onApprove: runApproveReceipt,
    onReject: () => { setRejectRemarks(""); setRejectOpen(true); },
    pendingOrders: (receiptType === 2 || receiptType === 11) ? { onOpen: openPendingOrders, disabled: !form.currentAccountId } : undefined,
    relatedReceiptImport: receiptType === 122 ? { onOpen: openRelatedImport } : undefined,
    relatedReceipts,
    onOpenRelatedReceipt: openRelatedReceipt,
    // Overrides useUniversalActions' own "Return / Purchase Receipt" default (only accurate when
    // this screen genuinely IS Purchase Receipt) with this screen's own real type label — e.g.
    // "Return / Outside Process Receive Receipt" when receiptType===11, so a Subcontract Order's
    // receiving screen never shows Purchase Receipt wording it has no business role in.
    relatedReceiptsLabel: `Return / ${cfg.label}`,
    // An approved receipt can't be deleted (backend-enforced) — unapprove it first.
    onDelete: receiptId && !isApproved ? () => setDeleteConfirmOpen(true) : undefined,
  });
  useUniversalActionShortcuts(universalActions);
  // Right-click / ⋮ menus: the universal actions' own (placeholder) Print becomes Print → Inward Gate
  // Pass (inward receipt types) or Print → Outward Gate Pass (outward types) — Manage Reports' report
  // for this saved receipt — in its usual place; other receipt types keep the placeholder unchanged.
  const printActions = gatePassKind(receiptType)
    ? universalActions.map((a) => (a.key === "print" ? { ...gatePassAction(router, { id: receiptId, receiptNo: form.receiptNo, receiptType }), separatorBefore: a.separatorBefore } : a))
    : universalActions;
  // Create Invoice — added just before Delete; every existing action is kept as is.
  const deleteAt = printActions.findIndex((a) => a.key === "delete");
  const invoiceAction = createInvoiceAction(router, { id: receiptId, receiptType, isDirty });
  const menuActions = deleteAt < 0 ? [...printActions, invoiceAction] : [...printActions.slice(0, deleteAt), invoiceAction, ...printActions.slice(deleteAt)];

  const saveRequired = (label: string) => (
    <Empty className="py-10">
      <EmptyHeader>
        <EmptyMedia variant="icon"><Lock /></EmptyMedia>
        <EmptyTitle>Save required</EmptyTitle>
        <EmptyDescription>Save the {cfg.label.toLowerCase()} first to manage {label.toLowerCase()}.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );

  // Legacy tab-title convention (matches the reference screenshot's own
  // "Inventory Receipt [2-Purchase Receipt] [Unapproved] - 00000519"): [ReceiptType label] now
  // reflects whichever of the 18 receipt types this ?receiptType= resolves to (see
  // receipt-types.ts / inventory-receipt.service.ts's RECEIPT_TYPE comment for the base case),
  // [Status] reads the existing, already-reused IsApproved column — no new column, no new
  // endpoint.
  const statusLabel = form.isApproved ? "Approved" : "Unapproved";
  // Inserts the business Receipt Type (e.g. "Dyeing") right before the Receipt No when present —
  // a no-op for every type other than the 4 Subcontract Receipt ones, since subcontractTypeLabel
  // is only ever populated there (see the field's own conditional rendering above). Script is
  // deliberately NOT inserted here (spec: don't force it into the title unless the existing
  // naming architecture safely supports it) — it's persisted/traceable via the form field and
  // grid/worklist columns instead.
  const receiptTypeSuffix = form.subcontractTypeLabel ? ` - ${form.subcontractTypeLabel}` : "";
  // The full legacy label goes on the Workspace tab only — built from live form state, so it
  // re-applies when another receipt is loaded or its approval status changes. A no-op outside
  // the workspace tab stack, see use-workspace-tab-title.ts.
  const tabTitle = receiptId
    ? `${cfg.label} [${receiptType}-${cfg.label}] [${statusLabel}]${receiptTypeSuffix} - ${form.receiptNo ?? ""}`
    : `New ${cfg.label}`;
  useWorkspaceTabTitle(tabTitle);
  // The page heading is just the receipt type — status is the badge beside it, and the
  // Receipt No / Subcontract Type have their own fields.
  const titleText = receiptId ? cfg.label : `New ${cfg.label}`;

  return (
    <RowContextMenu actions={menuActions}>
    <div className="mx-auto max-w-[1700px] space-y-4 p-4 lg:p-6">
      <ModuleHeader
        icon={Truck}
        size="sm"
        title={titleText}
        badges={
          <>
            {/* Do not show approval controls when Approval Required = No — the plain existing
                Approved/Unapproved badge stays exactly as before in that case. */}
            {receiptId && (!approvalRequired || isApproved) && (
              <Badge variant={isApproved ? "default" : "secondary"} className="h-5 text-[11px] font-normal">
                {isApproved ? `Approved${form.approvedAt ? ` · ${String(form.approvedAt).slice(0, 10)}` : ""}` : statusLabel}
              </Badge>
            )}
            {receiptId && approvalRequired && !isApproved && (
              <Badge
                variant={approvalStatus?.status === "approved" ? "default" : approvalStatus?.status === "rejected" ? "destructive" : "secondary"}
                className="h-5 text-[11px] font-normal"
              >
                {approvalStatus?.status === "pending_approval" ? "Pending Approval"
                  : approvalStatus?.status === "approved" ? "Approved"
                  : approvalStatus?.status === "rejected" ? "Rejected"
                  : approvalStatus?.status === "completed" ? "Completed"
                  : "Draft"}
              </Badge>
            )}
            <ApprovalLevelsNote status={approvalStatus as any} />
            {mode === "view" && !isApproved && (
              <Badge variant="secondary" className="h-5 gap-1 text-[11px] font-normal">
                <Lock className="h-2.5 w-2.5" />View Only
              </Badge>
            )}
          </>
        }
        actions={
          <>
            <InputGroup className="h-9 w-56 shrink-0">
              <InputGroupAddon>
                <Search className="h-3.5 w-3.5 text-muted-foreground" />
              </InputGroupAddon>
              <InputGroupInput
                placeholder="Find by Receipt No..."
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && search()}
                className="text-sm"
              />
              <InputGroupAddon align="inline-end">
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6" onClick={search} disabled={searching} title="Search">
                  <Search className="h-3.5 w-3.5" />
                </Button>
              </InputGroupAddon>
            </InputGroup>
            <div className="hidden h-6 w-px bg-border sm:block" />
            <ListButton href={`/legacy-erp/inventory-receipts-list?receiptType=${receiptType}`} />
            <Button variant="outline" size="sm" onClick={newRecord}><FilePlus2 className="h-3.5 w-3.5 mr-2" />New</Button>
            {/* Approve / Unapprove — as on the Packing List (next to New, before Save). With an
                Approval Configuration for this screen, Approve stays the pending-approval
                Approve / Reject pair below. */}
            {receiptId && !approvalRequired && !isApproved && (
              <Button variant="outline" size="sm" onClick={runApproveReceipt} disabled={approving}><CheckCircle2 className="h-3.5 w-3.5 mr-2" />Approve</Button>
            )}
            {receiptId && isApproved && (
              <Button variant="outline" size="sm" onClick={runUnapproveReceipt} disabled={approving}><RotateCcw className="h-3.5 w-3.5 mr-2" />Unapprove</Button>
            )}
            {!readOnly && <Button size="sm" onClick={save} disabled={saving}><Save className="h-3.5 w-3.5 mr-2" />{saving ? "Saving..." : "Save"}</Button>}
            {/* Reuses the same authorized-approver pattern as receipt-master-data/page.tsx's row
                action — backend (approval:approve/reject permission + pending-state + self-
                approval check) is authoritative; an unauthorized click just surfaces a toast. */}
            {approvalRequired && approvalStatus?.status === "pending_approval" && !selfDecisionBlocked && (
              <>
                <div className="hidden h-6 w-px bg-border sm:block" />
                <Button size="sm" onClick={runApproveReceipt} disabled={approving}>
                  <BadgeCheck className="h-3.5 w-3.5 mr-2" />Approve
                </Button>
                <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => { setRejectRemarks(""); setRejectOpen(true); }} disabled={approving}>
                  <XCircle className="h-3.5 w-3.5 mr-2" />Reject
                </Button>
              </>
            )}
            <div className="hidden h-6 w-px bg-border sm:block" />
            <RowActionsMenu actions={menuActions} />
          </>
        }
      />

      {isApproved && (
        <p className="rounded-md border bg-muted/40 px-3 py-1.5 text-[11.5px] text-muted-foreground">
          This {cfg.label} is approved, so it is locked. Click <span className="font-medium text-foreground">Unapprove</span> (top right) to add, change or remove lines.
        </p>
      )}

      {approvalRequired && approvalStatus?.status === "pending_approval" && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Approval Required</p>
            <p className="text-amber-700/90 dark:text-amber-400/90">This transaction cannot be completed until it has been approved by an authorized user.</p>
            {selfDecisionBlocked && (
              <p className="mt-1 text-amber-700/90 dark:text-amber-400/90" data-self-submitted>
                You submitted this {cfg.label}, so you cannot approve or reject it. Another user with approval permission must approve or reject it.
              </p>
            )}
          </div>
        </div>
      )}

      {approvalRequired && approvalStatus?.status === "rejected" && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Rejected</p>
            {approvalStatus.remarks && <p className="text-destructive/90">{approvalStatus.remarks}</p>}
            <p className="mt-1 text-destructive/80">Make corrections and Save again to resubmit for approval.</p>
          </div>
        </div>
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full gap-0">
        <div className="rounded-xl border bg-card shadow-sm">
          <ScrollableTabsList tabs={TABS} activeTab={activeTab} />

          <div className="p-4">
            <TabsContent value="General" className="space-y-3">
              <fieldset disabled={readOnly} className="contents">
                <IdentitySection>
                  <fieldset disabled={!!receiptId} className="contents">
                    {/* Inline search/lookup affordance directly on the field, matching the
                        legacy screen — reuses the exact same getByReceiptNo() call the
                        toolbar's own search box already calls, just triggered from here too.
                        Disabled once the receipt exists (via the surrounding fieldset), same
                        as the field itself — an existing record's number is immutable. */}
                    <div className="space-y-2">
                      <FieldLabel>Receipt No</FieldLabel>
                      <InputGroup className="h-9">
                        <InputGroupInput
                          value={form.receiptNo ?? ""}
                          onChange={(e) => set("receiptNo", e.target.value)}
                          className="text-sm"
                        />
                        <InputGroupAddon align="inline-end">
                          <Button
                            type="button" variant="ghost" size="icon" className="h-6 w-6"
                            title="Find existing receipt"
                            onClick={() => { setCodeInput(form.receiptNo ?? ""); search(); }}
                            disabled={searching}
                          >
                            <Search className="h-3.5 w-3.5 text-muted-foreground" />
                          </Button>
                        </InputGroupAddon>
                      </InputGroup>
                    </div>
                  </fieldset>
                  <FieldText label="Receipt Date" type="date" value={form.receiptDate} onChange={(v) => set("receiptDate", v)} />
                  <FieldText label="Shipment Date" type="date" value={form.shipmentDate} onChange={(v) => set("shipmentDate", v)} />
                  <FieldText label="Document" value={form.documentNo} onChange={(v) => set("documentNo", v)} />
                  <FieldText label="Vehicle No" value={form.plateNumber} onChange={(v) => set("plateNumber", v)} />
                  <FieldText label="Driver Name" value={form.driverName} onChange={(v) => set("driverName", v)} />
                  {/* Only the 4 Subcontract Receipt types have a meaningful Subcontract Type —
                      reuses the exact same "subcontract-type" master/picker the Subcontract
                      Receipts List's own "Subcontractation" filter already uses. */}
                  {isSubcontractReceiptType && (
                    <MasterAutocompleteField
                      label="Subcontract Type"
                      masterKey="subcontract-type"
                      displayValue={form.subcontractTypeLabel ?? ""}
                      onSelect={(o) => setForm((p) => ({ ...p, subcontractTypeId: String(o.id), subcontractTypeLabel: o.name }))}
                      onClear={() => setForm((p) => ({ ...p, subcontractTypeId: "", subcontractTypeLabel: "" }))}
                    />
                  )}
                </IdentitySection>

                <FormSection title="Current Account & Warehouse">
                  {/* Pending Orders now lives in the Universal Action Menu (right-click anywhere
                      on this screen, the header's Quick Actions menu, or Ctrl+Alt+P) instead of
                      a field-scoped context menu here — one menu, not two competing surfaces. */}
                  <MasterAutocompleteField
                    label="Current Account"
                    masterKey="currentAccount"
                    displayValue={form.currentAccountLabel ?? ""}
                    fetchOptions={(term) => legacyErpApi.accounts.list(term) as Promise<any[]>}
                    lookupPath={CURRENT_ACCOUNTS_LIST_PATH}
                    onSelect={(o) => { setForm((p) => ({ ...p, currentAccountId: String(o.id), currentAccountLabel: `${o.code} — ${o.name}` })); onCurrentAccountChanged(); }}
                    onClear={() => { setForm((p) => ({ ...p, currentAccountId: "", currentAccountLabel: "" })); onCurrentAccountChanged(); }}
                  />
                  <MasterAutocompleteField
                    label="Warehouse"
                    masterKey="warehouse"
                    displayValue={form.warehouseLabel ?? ""}
                    onSelect={(o) => setForm((p) => ({ ...p, inWarehouseId: String(o.id), warehouseLabel: o.name }))}
                    onClear={() => setForm((p) => ({ ...p, inWarehouseId: "", warehouseLabel: "" }))}
                  />
                </FormSection>
              </fieldset>

            </TabsContent>

            {!receiptId ? (
              ["Detail", "Attachments", "Certificates", "Customized Fields"].map((t) => (
                <TabsContent key={t} value={t} className="rounded-lg border border-dashed bg-muted/20">
                  {saveRequired(t)}
                </TabsContent>
              ))
            ) : (
              <>
                {/* Its content is the shared line grid rendered just below. */}
                <TabsContent value="Detail" />

                <TabsContent value="Attachments">
                  <AttachmentsTab itemId={receiptId} readOnly={readOnly} api={client} />
                </TabsContent>

                <TabsContent value="Certificates" className="rounded-lg border border-dashed bg-muted/20">
                  <Empty className="py-10">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><BadgeCheck /></EmptyMedia>
                      <EmptyTitle>Certificates not yet available</EmptyTitle>
                      <EmptyDescription>No direct receipt-to-certificate relationship exists yet in the migrated schema (certificate linkage is inverted, via the attachment record) — this tab is a placeholder until that module is built.</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                </TabsContent>

                <TabsContent value="Customized Fields">
                  <CustomizedFieldsTab itemId={String(receiptId)} readOnly={readOnly} />
                </TabsContent>
              </>
            )}

            {/* Detail Lines — ONE grid instance shared by General (below the header, as on
                Purchase Order) and Detail (once the receipt exists). Two tab panels each holding
                their own copy would desync two independent line lists; one instance that stays
                mounted while moving between those two tabs keeps a single source of truth. Before
                the first Save the lines are drafts, so Detail keeps its Save-required notice.
                Hidden (not unmounted) on the other tabs, so unsaved grid UDF edits survive. */}
            <div className={activeTab === "General" ? "mt-3 space-y-2" : activeTab === "Detail" && receiptId ? "space-y-2" : "hidden"}>
              {activeTab === "General" && (
                <div className="flex items-center gap-2">
                  <span className="h-3.5 w-1 shrink-0 rounded-full bg-primary/60" />
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-foreground/70">Detail Lines</h3>
                </div>
              )}
              <InventoryReceiptLineGrid ref={lineGridRef} inventoryReceiptId={receiptId} readOnly={readOnly} api={client} initialLines={incomingPrefillLines ?? undefined} onUdfDirtyChange={setGridUdfDirty} vatDefaults={vatDefaults} />
            </div>
          </div>
        </div>
      </Tabs>

      {(receiptType === 2 || receiptType === 11) && (
        <PendingOrdersDialog
          open={pendingOrdersOpen}
          onOpenChange={setPendingOrdersOpen}
          currentAccountId={form.currentAccountId ? Number(form.currentAccountId) : null}
          alreadyImportedIds={alreadyImportedIds}
          onConfirm={importPendingLines}
          fetchPending={pendingOrdersFetcher}
          sourceLabel={receiptType === 11 ? "Subcontract Order" : undefined}
        />
      )}

      {receiptType === 122 && (
        <RelatedReceiptImportDialog
          open={relatedImportOpen}
          onOpenChange={setRelatedImportOpen}
          currentAccountId={form.currentAccountId ? Number(form.currentAccountId) : null}
          alreadyImportedIds={alreadyImportedRelatedIds}
          onConfirm={importRelatedLines}
          fetchEligible={(id) => legacyErpApi.receipts(122).listRelatedImportable(id)}
        />
      )}

      <AlertDialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject {cfg.label}</AlertDialogTitle>
            <AlertDialogDescription>A rejection reason is required and will be shown to the original submitter.</AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea
            value={rejectRemarks}
            onChange={(e) => setRejectRemarks(e.target.value)}
            placeholder="Reason for rejection..."
            className="min-h-24"
            autoFocus
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={runRejectReceipt} disabled={approving || !rejectRemarks.trim()}>
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {cfg.label}</AlertDialogTitle>
            <AlertDialogDescription>Are you sure you want to delete this record?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={deleteReceipt}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    </RowContextMenu>
  );
}
