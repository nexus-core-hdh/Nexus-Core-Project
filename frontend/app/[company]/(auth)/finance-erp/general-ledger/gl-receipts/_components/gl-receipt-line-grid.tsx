"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Copy, ListOrdered, Play, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditableGridInput } from "@/components/ui/editable-grid-input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AutocompleteTextCell, type AutocompleteOption } from "@/components/legacy-erp/autocomplete-text-cell";
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";
import { insertCopyAfter } from "@/components/shared/copy-line-button";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { useMasterLookupField } from "@/hooks/use-master-lookup-field";
import { legacyErpApi } from "@/lib/nexuscore-api";
import { showDate } from "@/lib/finance-erp/general-ledger/gl-receipt";
import type { DecimalFieldKey } from "@/lib/legacy-erp/decimal-parameters";
import { COST_CENTERS_PATH, COST_CENTER_KEY } from "@/lib/finance-erp/general-ledger/cost-centers";
import { cn } from "@/lib/utils";

// GL Receipt detail grid — GL_ReceiptItem lines (legacyErpApi.glReceipts items API). Every cell
// that names a record stores that record's real id / number:
//  - Account Code: the company's active GL_Account rows ("Code — Name" suggestions, or the search
//    icon → Chart of Accounts in selection mode); the line stores GL_Account.RecId and Account Name
//    is always that account's own name.
//  - Cost Center Code: FI_CostCenter (Master Lookup "cost-center"); Work Order (the line's
//    ManufacturingOrderNo field): the company's work orders (Master Lookup "manufacturing-order",
//    stored as the Work Order number). An invoice JV line shows its source receipt line's Work Order.
// A saved receipt's line is written as soon as it is edited (create when it gets an account,
// update on each change); on a new receipt lines stay drafts until the receipt is saved
// (commitDrafts). The server keeps the receipt's Debit/Credit totals = the sum of its lines.
const CHART_OF_ACCOUNTS_PATH = "/finance-erp/general-ledger/chart-of-accounts";

type ColKey = "accountCode" | "accountName" | "costCenterCode" | "costCenterName" | "explanation"
  | "manufacturingOrderNo" | "termDate" | "documentNo" | "debit" | "credit";
const COLUMNS: { key: ColKey; label: string; width: number; min: number; right?: boolean }[] = [
  { key: "accountCode", label: "Account Code", width: 150, min: 110 },
  { key: "accountName", label: "Account Name", width: 230, min: 120 },
  { key: "costCenterCode", label: "Cost Center Code", width: 120, min: 90 },
  { key: "costCenterName", label: "Cost Center Name", width: 130, min: 80 },
  { key: "explanation", label: "Explanation", width: 320, min: 120 },
  { key: "manufacturingOrderNo", label: "Work Order", width: 130, min: 90 },
  { key: "termDate", label: "Term Date", width: 115, min: 95 },
  { key: "documentNo", label: "Document No", width: 120, min: 80 },
  { key: "debit", label: "Debit", width: 130, min: 90, right: true },
  { key: "credit", label: "Credit", width: 130, min: 90, right: true },
];
// Invoice item columns — offered only on a voucher generated from an invoice (an invoice's JV or
// its reversal; the page passes invoiceColumns). Each value is the JV line's source receipt line
// (GL_ReceiptItem.SourceId -> IM_ReceiptItem, joined server-side by gl-receipt.service.ts), labelled
// as the invoice grid labels it (inventory-receipt-line-grid.tsx). Display only: none of them takes
// part in the line's Debit / Credit. Blank on the supplier / customer line, which has no item.
type SrcKey = "itemCode" | "itemName" | "color" | "variant1" | "unit" | "grossQuantity" | "quantity" | "unitPrice"
  | "vatIE" | "vatPct" | "itemAmount" | "discountPct" | "discountAmount" | "vatAmount" | "vatBase" | "itemNetTotal";
type Kind = { decimals?: DecimalFieldKey | "plain"; text?: (s: Source) => string | null; num?: (s: Source) => number | null };
const SOURCE_COLUMNS: { key: SrcKey; label: string; width: number; min: number; right?: boolean; kind: Kind }[] = [
  { key: "itemCode", label: "Item Code", width: 120, min: 80, kind: { text: (s) => s.itemCode } },
  { key: "itemName", label: "Item Name", width: 200, min: 100, kind: { text: (s) => s.itemName } },
  { key: "color", label: "Color", width: 100, min: 70, kind: { text: (s) => s.colorCode || s.colorName } },
  { key: "variant1", label: "Variant1", width: 100, min: 70, kind: { text: (s) => s.variant1Name } },
  { key: "unit", label: "Unit", width: 70, min: 50, kind: { text: (s) => s.unitCode } },
  { key: "grossQuantity", label: "Gross Quantity", width: 110, min: 80, right: true, kind: { decimals: "quantity", num: (s) => s.grossQuantity } },
  { key: "quantity", label: "Quantity", width: 100, min: 80, right: true, kind: { decimals: "quantity", num: (s) => s.quantity } },
  { key: "unitPrice", label: "Price", width: 100, min: 80, right: true, kind: { decimals: "unit-price", num: (s) => s.unitPrice } },
  { key: "vatIE", label: "VAT (I/E)", width: 90, min: 70, kind: { text: (s) => (s.vatIncluded == null ? null : Number(s.vatIncluded) ? "Inclusive" : "Exclusive") } },
  { key: "vatPct", label: "VAT %", width: 70, min: 55, right: true, kind: { decimals: "plain", num: (s) => s.vatRate } },
  { key: "itemAmount", label: "Item Amount", width: 120, min: 80, right: true, kind: { decimals: "amount", num: (s) => s.itemTotal } },
  { key: "discountPct", label: "Discount %", width: 85, min: 60, right: true, kind: { decimals: "discount-percent", num: (s) => s.discountRate } },
  { key: "discountAmount", label: "Discount Amount", width: 115, min: 80, right: true, kind: { decimals: "amount", num: (s) => s.discountAmount } },
  { key: "vatAmount", label: "VAT Amount", width: 110, min: 80, right: true, kind: { decimals: "amount", num: (s) => s.vatAmount } },
  { key: "vatBase", label: "VAT Base", width: 110, min: 80, right: true, kind: { decimals: "amount", num: (s) => s.vatBaseAmount } },
  { key: "itemNetTotal", label: "Item Net Total", width: 120, min: 80, right: true, kind: { decimals: "amount", num: (s) => s.netItemTotal } },
];
// Shown the first time the JV layout is opened (its own saved layout, "glJournalLineGrid"); every
// other item column starts hidden and is one click away in Manage Columns.
const SOURCE_SHOWN: SrcKey[] = ["itemCode", "itemName", "unit", "quantity", "unitPrice"];
const SOURCE_BY_KEY = new Map(SOURCE_COLUMNS.map((c) => [c.key, c]));
const JV_COLUMNS: { key: ColKey | SrcKey; label: string; width: number; min: number; right?: boolean }[] = [
  ...COLUMNS.slice(0, 2), ...SOURCE_COLUMNS, ...COLUMNS.slice(2),
];
const JV_HIDDEN: SrcKey[] = SOURCE_COLUMNS.map((c) => c.key).filter((k) => !SOURCE_SHOWN.includes(k));

const BY_KEY = new Map<ColKey | SrcKey, { key: ColKey | SrcKey; label: string; width: number; min: number; right?: boolean }>(JV_COLUMNS.map((c) => [c.key, c]));
const FIXED: (ColKey | SrcKey)[] = ["accountCode"];
const MARK_W = 18;

/** The JV line's source receipt line, as gl-receipt.service.ts listItems returns it. */
interface Source {
  itemCode: string | null; itemName: string | null; colorCode: string | null; colorName: string | null;
  variant1Name: string | null; unitCode: string | null;
  grossQuantity: number | null; quantity: number | null; unitPrice: number | null;
  vatIncluded: number | boolean | null; vatRate: number | null; itemTotal: number | null;
  discountRate: number | null; discountAmount: number | null; vatAmount: number | null; vatBaseAmount: number | null; netItemTotal: number | null;
}
const sourceOf = (r: any): Source | null => (r?.sourceItemId == null ? null : {
  itemCode: r.itemCode ?? null, itemName: r.itemName ?? null, colorCode: r.colorCode ?? null, colorName: r.colorName ?? null,
  variant1Name: r.variant1Name ?? null, unitCode: r.unitCode ?? null,
  grossQuantity: r.grossQuantity ?? null, quantity: r.quantity ?? null, unitPrice: r.unitPrice ?? null,
  vatIncluded: r.vatIncluded ?? null, vatRate: r.vatRate ?? null, itemTotal: r.itemTotal ?? null,
  discountRate: r.discountRate ?? null, discountAmount: r.discountAmount ?? null, vatAmount: r.vatAmount ?? null,
  vatBaseAmount: r.vatBaseAmount ?? null, netItemTotal: r.netItemTotal ?? null,
});

interface Line {
  clientId: string;
  id: number | null;
  accountId: number | null;
  accountCode: string;
  accountName: string;
  costCenterId: number | null;
  costCenterCode: string;
  costCenterName: string;
  explanation: string;
  manufacturingOrderNo: string;
  termDate: string;
  documentNo: string;
  debit: string;
  credit: string;
  // What is typed in the three lookup cells — UI only. The bound values above change only when a
  // real record is picked (or an exact code is typed), so unmatched text can always be undone.
  accountText: string;
  costCenterText: string;
  workOrderText: string;
  /** Source invoice line of a generated JV line (read-only); null on any other line. */
  source: Source | null;
  /** Supplier / customer of the line (posted ledger entry, or chosen on a draft line). */
  party: LineParty | null;
}

export interface LineParty { id: number; code: string | null; name: string | null; role: "supplier" | "customer" }

const uid = () => Math.random().toString(36).slice(2, 10);
const blank = (): Line => ({
  clientId: uid(), id: null, accountId: null, accountCode: "", accountName: "", costCenterId: null, costCenterCode: "",
  costCenterName: "", explanation: "", manufacturingOrderNo: "", termDate: "", documentNo: "", debit: "", credit: "",
  accountText: "", costCenterText: "", workOrderText: "", source: null, party: null,
});
const isBlank = (l: Line) => l.id == null && !l.accountId && !l.explanation && !l.debit && !l.credit
  && !l.costCenterId && !l.manufacturingOrderNo && !l.termDate && !l.documentNo;
const amountText = (v: unknown) => (v == null || Number(v) === 0 ? "" : String(v));
const fromApi = (r: any, clientId = uid()): Line => ({
  clientId, id: r.id, accountId: r.accountId ?? null, accountCode: r.accountCode ?? "", accountName: r.accountName ?? "",
  costCenterId: r.costCenterId ?? null, costCenterCode: r.costCenterCode ?? "", costCenterName: r.costCenterName ?? "",
  explanation: r.explanation ?? "", manufacturingOrderNo: r.manufacturingOrderNo ?? "", termDate: r.termDate ?? "",
  documentNo: r.documentNo ?? "", debit: amountText(r.debit), credit: amountText(r.credit),
  accountText: r.accountCode ?? "", costCenterText: r.costCenterCode ?? "", workOrderText: r.manufacturingOrderNo ?? "",
  source: sourceOf(r),
  party: r.partyId ? { id: r.partyId, code: r.partyCode ?? null, name: r.partyName ?? null, role: r.partyRole } : null,
});

/** Type-ahead options from a Master Lookup key, re-queried (debounced) as the user types. */
function useLookupOptions(key: "cost-center" | "manufacturing-order", enabled: boolean) {
  const [term, setTerm] = useState("");
  const [options, setOptions] = useState<AutocompleteOption[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => {
      legacyErpApi.lookupTable(key, term.trim() || undefined)
        .then((r: any) => setOptions((Array.isArray(r) ? r : []).map((o: any) => ({ id: String(o.id), code: o.code ?? o.name, name: o.name }))))
        .catch(() => setOptions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [key, term, enabled]);
  return { options, setTerm };
}

export interface GlReceiptItemsApi {
  listItems: (id: number) => Promise<any>;
  createItem: (id: number, d: Record<string, any>) => Promise<any>;
  updateItem: (id: number, itemId: number, d: Record<string, any>) => Promise<any>;
  removeItem: (id: number, itemId: number) => Promise<any>;
}

export interface GlReceiptLineGridHandle {
  /** Saves the draft lines of a just-created receipt; returns how many could not be saved. */
  commitDrafts: (receiptId: number) => Promise<number>;
  /** Lines with something typed in that are not saved (no account yet, or a new receipt). */
  hasUnsaved: () => boolean;
  /** Saved receipt: writes the not-yet-saved lines that have an account (e.g. a Copy Line not edited
   *  since) through the per-line save; returns how many unsaved lines are left. */
  savePending: () => Promise<number>;
  /** Re-reads the saved lines (e.g. after a line's party changed). */
  reload: () => Promise<void>;
}

interface Props {
  receiptId: number | null;
  readOnly: boolean;
  api?: GlReceiptItemsApi;
  /** Live totals of the grid (every line, saved or not). */
  onTotalsChange?: (t: { debit: number; credit: number }) => void;
  /** The selected line's account, for the bottom Account Name / Balance panel. */
  onSelectAccount?: (a: { id: number; name: string; lineId: number | null; party: LineParty | null } | null) => void;
  /** A line was written to the server (header totals changed). */
  onSaved?: () => void;
  /** The receipt was generated from an invoice (header hasInvoiceLines): offer the invoice item
   *  columns, under the JV's own saved layout so manual GL receipts keep theirs. */
  invoiceColumns?: boolean;
}

export const GlReceiptLineGrid = forwardRef<GlReceiptLineGridHandle, Props>(function GlReceiptLineGrid(
  { receiptId, readOnly, api = legacyErpApi.glReceipts, onTotalsChange, onSelectAccount, onSaved, invoiceColumns = false },
  ref,
) {
  const { round, format, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);

  const [lines, setLines] = useState<Line[]>([blank()]);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const savedRef = useRef(new Map<string, Line>()); // clientId -> last state the server confirmed
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Line | null>(null);

  // Active GL accounts of the company — "Code — Name" options; a pick stores GL_Account.RecId.
  const [accounts, setAccounts] = useState<AutocompleteOption[]>([]);
  useEffect(() => {
    if (readOnly) return;
    legacyErpApi.glAccounts.list()
      .then((r: any) => setAccounts((Array.isArray(r) ? r : []).filter((a: any) => a.inUse).map((a: any) => ({ id: String(a.id), code: a.accountCode ?? "", name: a.accountName ?? "" }))))
      .catch(() => setAccounts([]));
  }, [readOnly]);
  const costCenters = useLookupOptions("cost-center", !readOnly);
  const workOrders = useLookupOptions("manufacturing-order", !readOnly);

  const withTrailingBlank = useCallback((list: Line[]) => (readOnly || (list.length && isBlank(list[list.length - 1])) ? list : [...list, blank()]), [readOnly]);

  const load = useCallback(async (id: number | null) => {
    if (!id) { setLines(withTrailingBlank([])); savedRef.current.clear(); return; }
    setLoading(true);
    try {
      const r: any = await api.listItems(id);
      const list = (Array.isArray(r) ? r : []).map((x: any) => fromApi(x));
      savedRef.current = new Map(list.map((l) => [l.clientId, l]));
      setLines(withTrailingBlank(list));
    } catch (e: any) {
      toast.error(e?.message || "Could not load the receipt lines");
    } finally {
      setLoading(false);
    }
  }, [api, withTrailingBlank]);
  useEffect(() => { load(receiptId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [receiptId, readOnly]);

  const totals = useMemo(() => lines.reduce((t, l) => ({ debit: t.debit + (Number(l.debit) || 0), credit: t.credit + (Number(l.credit) || 0) }), { debit: 0, credit: 0 }), [lines]);
  useEffect(() => { onTotalsChange?.(totals); }, [totals.debit, totals.credit]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedLine = lines.find((l) => l.clientId === selected) ?? null;
  useEffect(() => {
    onSelectAccount?.(selectedLine?.accountId ? { id: selectedLine.accountId, name: selectedLine.accountName, lineId: selectedLine.id, party: selectedLine.party } : null);
  }, [selectedLine?.accountId, selectedLine?.accountName, selectedLine?.id, selectedLine?.party?.id, selectedLine?.party?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  const toDto = (l: Line) => ({
    accountId: l.accountId,
    costCenterId: l.costCenterId,
    explanation: l.explanation.trim() || null,
    manufacturingOrderNo: l.manufacturingOrderNo.trim() || null,
    termDate: l.termDate || null,
    documentNo: l.documentNo.trim() || null,
    debit: l.debit === "" ? 0 : round(l.debit, "amount"),
    credit: l.credit === "" ? 0 : round(l.credit, "amount"),
  });
  const sameDto = (a: Line, b: Line) => JSON.stringify(toDto(a)) === JSON.stringify(toDto(b));

  const replaceLine = (clientId: string, next: Line) => {
    linesRef.current = linesRef.current.map((l) => (l.clientId === clientId ? next : l));
    setLines((prev) => withTrailingBlank(prev.map((l) => (l.clientId === clientId ? next : l))));
  };

  // Writes one line if it changed and the receipt exists. One write per line at a time: a change
  // made while a write is in flight is sent right after it (so a new line is never created twice,
  // and nothing typed meanwhile is overwritten by the server's answer). On a refused write the line
  // goes back to what the server last confirmed (a new line keeps what was typed, to be corrected).
  const inFlight = useRef(new Map<string, boolean>()); // clientId -> another write requested meanwhile
  const persist = async (clientId: string): Promise<void> => {
    if (inFlight.current.has(clientId)) { inFlight.current.set(clientId, true); return; }
    const line = linesRef.current.find((l) => l.clientId === clientId);
    if (!line || !receiptId || readOnly || !line.accountId) return;
    const saved = savedRef.current.get(clientId);
    if (saved && sameDto(saved, line)) return;
    const sent = toDto(line);
    inFlight.current.set(clientId, false);
    let again = false;
    try {
      const r: any = line.id == null ? await api.createItem(receiptId, sent) : await api.updateItem(receiptId, line.id, sent);
      const next = fromApi(r, clientId);
      savedRef.current.set(clientId, next);
      const current = linesRef.current.find((l) => l.clientId === clientId);
      if (current && JSON.stringify(toDto(current)) !== JSON.stringify(sent)) {
        replaceLine(clientId, { ...current, id: next.id }); // keep what was typed meanwhile
        again = true;
      } else {
        replaceLine(clientId, next);
      }
      onSaved?.();
    } catch (e: any) {
      toast.error(e?.message || "Could not save the line");
      if (saved) replaceLine(clientId, saved);
    } finally {
      again = again || inFlight.current.get(clientId) === true;
      inFlight.current.delete(clientId);
    }
    if (again) await persist(clientId);
  };

  const patch = (clientId: string, p: Partial<Line>, save = false) => {
    const current = linesRef.current.find((l) => l.clientId === clientId);
    if (!current) return;
    const next = { ...current, ...p };
    replaceLine(clientId, next);
    if (save) void persist(clientId);
  };

  const pickAccount = (clientId: string, o: AutocompleteOption) =>
    patch(clientId, { accountId: Number(o.id), accountCode: o.code ?? "", accountName: o.name ?? "", accountText: o.code ?? "" }, true);

  // Typed text that is not picked from the list: an exact account code binds it; the line's own
  // code (or nothing) is left as it was; anything else is refused and the cell shows the line's
  // account again (Account Code must always name a real GL account; it cannot be emptied).
  const commitAccountText = (clientId: string, text: string) => {
    const line = linesRef.current.find((l) => l.clientId === clientId);
    if (!line) return;
    const t = text.trim().toLowerCase();
    if (t && t !== line.accountCode.toLowerCase()) {
      const exact = accounts.find((a) => (a.code ?? "").toLowerCase() === t);
      if (exact) return pickAccount(clientId, exact);
      toast.error("Choose an account from the list");
    }
    patch(clientId, { accountText: line.accountCode });
  };

  const accountLookupTarget = useRef<string | null>(null);
  const { openFullScreen: openChartOfAccounts } = useMasterLookupField("gl-account", (sel) => {
    const clientId = accountLookupTarget.current;
    accountLookupTarget.current = null;
    if (clientId) pickAccount(clientId, { id: String(sel.id), code: sel.code ?? "", name: sel.name ?? "" });
  }, CHART_OF_ACCOUNTS_PATH);

  const setCostCenter = (clientId: string, o: AutocompleteOption | null) =>
    patch(clientId, o
      ? { costCenterId: Number(o.id), costCenterCode: o.code ?? "", costCenterName: o.name ?? "", costCenterText: o.code ?? "" }
      : { costCenterId: null, costCenterCode: "", costCenterName: "", costCenterText: "" }, true);
  // Cost Center Code's search icon opens the Cost Centers screen in selection mode; its pick lands on
  // the line whose icon was clicked (only that line's cost center changes).
  const costCenterLookupTarget = useRef<string | null>(null);
  const { openFullScreen: openCostCenters } = useMasterLookupField(COST_CENTER_KEY, (sel) => {
    const clientId = costCenterLookupTarget.current;
    costCenterLookupTarget.current = null;
    if (clientId) setCostCenter(clientId, { id: String(sel.id), code: sel.code ?? "", name: sel.name ?? "" });
  }, COST_CENTERS_PATH);
  const setWorkOrder = (clientId: string, no: string) => patch(clientId, { manufacturingOrderNo: no, workOrderText: no }, true);

  // Typed text in Cost Center Code / Manufacturing Order No: empty clears the field, an exact code
  // from the list binds it, the current value stays; anything else is refused and reverted.
  const commitLookupText = (clientId: string, field: "costCenter" | "workOrder", text: string, options: AutocompleteOption[]) => {
    const line = linesRef.current.find((l) => l.clientId === clientId);
    if (!line) return;
    const t = text.trim().toLowerCase();
    const current = field === "costCenter" ? line.costCenterCode : line.manufacturingOrderNo;
    if (!t) return current ? (field === "costCenter" ? setCostCenter(clientId, null) : setWorkOrder(clientId, "")) : undefined;
    if (t !== current.toLowerCase()) {
      const exact = options.find((o) => (o.code ?? "").toLowerCase() === t);
      if (exact) return field === "costCenter" ? setCostCenter(clientId, exact) : setWorkOrder(clientId, exact.code ?? "");
      toast.error(field === "costCenter" ? "Choose a cost center from the list" : "Choose a work order from the list");
    }
    patch(clientId, field === "costCenter" ? { costCenterText: current } : { workOrderText: current });
  };

  useImperativeHandle(ref, () => ({
    reload: async () => { if (receiptId) await load(receiptId); },
    commitDrafts: async (id: number) => {
      let failed = 0;
      for (const l of linesRef.current) {
        if (l.id != null || isBlank(l)) continue;
        if (!l.accountId) { failed++; continue; }
        try { await api.createItem(id, toDto(l)); } catch (e: any) { failed++; toast.error(e?.message || "A line could not be saved"); }
      }
      await load(id);
      return failed;
    },
    savePending: async () => {
      for (const l of linesRef.current) if (l.id == null && !isBlank(l) && l.accountId) await persist(l.clientId);
      return linesRef.current.filter((l) => l.id == null && !isBlank(l)).length;
    },
    hasUnsaved: () => linesRef.current.some((l) => !isBlank(l) && (l.id == null || !l.accountId)),
  }));

  const removeLine = async () => {
    const line = pendingDelete;
    setPendingDelete(null);
    if (!line) return;
    if (line.id != null && receiptId) {
      try { await api.removeItem(receiptId, line.id); } catch (e: any) { toast.error(e?.message || "Could not delete the line"); return; }
      onSaved?.();
    }
    savedRef.current.delete(line.clientId);
    setLines((prev) => withTrailingBlank(prev.filter((l) => l.clientId !== line.clientId)));
    setSelected(null);
  };

  // Copy Line: a new unsaved line right below the selected one with its business values. It is not
  // the original's database line (id), not a generated voucher's source invoice line, and has no
  // party yet (a party is chosen on a saved line) — it is written by the per-line save / Save.
  const copyLine = () => {
    const src = selectedLine;
    if (!src || isBlank(src) || src.source) return;
    const copy: Line = { ...src, clientId: uid(), id: null, source: null, party: null };
    setLines((prev) => withTrailingBlank(insertCopyAfter(prev, prev.findIndex((l) => l.clientId === src.clientId), copy)));
    setSelected(copy.clientId);
  };

  // Manual GL receipts keep their existing layout ("glReceiptLineGrid", unchanged column set); a
  // voucher generated from an invoice has its own ("glJournalLineGrid") with the item columns.
  const columnDefs = useMemo(
    () => (invoiceColumns ? JV_COLUMNS : COLUMNS).map((c) => ({ key: c.key as ColKey | SrcKey, label: c.label, defaultWidth: c.width, minWidth: c.min })),
    [invoiceColumns],
  );
  const columns = useGridColumns<ColKey | SrcKey>({
    storageKey: invoiceColumns ? "glJournalLineGrid" : "glReceiptLineGrid",
    columns: columnDefs,
    fixedColumns: FIXED,
    defaultHidden: invoiceColumns ? JV_HIDDEN : undefined,
  });
  const shown = columns.displayColumnDefs.map((c) => BY_KEY.get(c.key)!).filter(Boolean);

  const EDIT = "h-full! w-full min-w-0 rounded-none border-0 bg-transparent px-1.5 text-[12px] shadow-none focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-primary/60";
  const TEXT = "block truncate px-1.5 leading-[22px]";

  const sourceCell = (l: Line, key: SrcKey) => {
    const def = SOURCE_BY_KEY.get(key)!;
    const s = l.source;
    if (!s) return <span className={TEXT} />;
    if (def.kind.text) {
      const v = def.kind.text(s) ?? "";
      return <span className={TEXT} title={v}>{v}</span>;
    }
    const n = def.kind.num!(s);
    const shownValue = n == null ? ""
      : def.kind.decimals === "plain" ? Number(n).toLocaleString(undefined, { maximumFractionDigits: 4 })
        : format(n, def.kind.decimals as DecimalFieldKey);
    return <span className={cn(TEXT, "text-right tabular-nums")}>{shownValue}</span>;
  };

  const cell = (l: Line, key: ColKey | SrcKey) => {
    const ro = readOnly;
    if (SOURCE_BY_KEY.has(key as SrcKey)) return sourceCell(l, key as SrcKey);
    switch (key) {
      case "accountCode":
        if (ro) return <span className={TEXT}>{l.accountCode}</span>;
        return (
          <div className="relative flex h-[22px]">
            <div className="min-w-0 flex-1 [&_input]:h-[22px]! [&_input]:px-1.5! [&_input]:text-[12px]! [&_input]:font-normal!">
              <AutocompleteTextCell
                value={l.accountText}
                options={accounts}
                startOpen={false}
                openOnFocus
                popoverClassName="min-w-[340px]"
                placeholder=""
                onChange={(v) => patch(l.clientId, { accountText: v })}
                onCommit={(v) => commitAccountText(l.clientId, v)}
                onCancel={() => patch(l.clientId, { accountText: l.accountCode })}
                onSelectOption={(o) => pickAccount(l.clientId, o)}
              />
            </div>
            <button
              type="button"
              className="flex w-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
              title="Find in Chart of Accounts"
              aria-label="Find in Chart of Accounts"
              onClick={() => { accountLookupTarget.current = l.clientId; openChartOfAccounts(); }}
            >
              <Search className="h-3 w-3" />
            </button>
          </div>
        );
      case "accountName":
        return <span className={TEXT} title={l.accountName}>{l.accountName}</span>;
      case "costCenterCode":
        if (ro) return <span className={TEXT}>{l.costCenterCode}</span>;
        return (
          <div className="relative flex h-[22px]">
            <div className="min-w-0 flex-1 [&_input]:h-[22px]! [&_input]:px-1.5! [&_input]:text-[12px]! [&_input]:font-normal!">
              <AutocompleteTextCell
                value={l.costCenterText}
                options={costCenters.options}
                startOpen={false}
                openOnFocus
                popoverClassName="min-w-[260px]"
                onChange={(v) => { patch(l.clientId, { costCenterText: v }); costCenters.setTerm(v); }}
                onCommit={(v) => commitLookupText(l.clientId, "costCenter", v, costCenters.options)}
                onCancel={() => patch(l.clientId, { costCenterText: l.costCenterCode })}
                onSelectOption={(o) => setCostCenter(l.clientId, o)}
              />
            </div>
            <button
              type="button"
              className="flex w-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
              title="Find in Cost Centers"
              aria-label="Find in Cost Centers"
              onClick={() => { costCenterLookupTarget.current = l.clientId; openCostCenters(); }}
            >
              <Search className="h-3 w-3" />
            </button>
          </div>
        );
      case "costCenterName":
        return <span className={TEXT} title={l.costCenterName}>{l.costCenterName}</span>;
      case "manufacturingOrderNo":
        if (ro) return <span className={TEXT}>{l.manufacturingOrderNo}</span>;
        return (
          <div className="h-[22px] [&_input]:h-[22px]! [&_input]:px-1.5! [&_input]:text-[12px]! [&_input]:font-normal!">
            <AutocompleteTextCell
              value={l.workOrderText}
              options={workOrders.options}
              startOpen={false}
              openOnFocus
              onChange={(v) => { patch(l.clientId, { workOrderText: v }); workOrders.setTerm(v); }}
              onCommit={(v) => commitLookupText(l.clientId, "workOrder", v, workOrders.options)}
              onCancel={() => patch(l.clientId, { workOrderText: l.manufacturingOrderNo })}
              onSelectOption={(o) => setWorkOrder(l.clientId, o.code ?? "")}
            />
          </div>
        );
      case "termDate":
        if (ro) return <span className={TEXT}>{showDate(l.termDate)}</span>;
        return (
          <input
            type="date"
            value={l.termDate}
            aria-label="Term Date"
            onChange={(e) => patch(l.clientId, { termDate: e.target.value })}
            onBlur={() => persist(l.clientId)}
            className={cn(EDIT, "h-[22px] outline-none")}
          />
        );
      case "explanation":
      case "documentNo":
        if (ro) return <span className={TEXT} title={l[key]}>{l[key]}</span>;
        return (
          <EditableGridInput value={l[key]} onChange={(v) => patch(l.clientId, { [key]: v } as Partial<Line>)} onBlur={() => persist(l.clientId)} className={cn(EDIT, "h-[22px]")} />
        );
      case "debit":
      case "credit":
        if (ro) return <span className={cn(TEXT, "text-right tabular-nums")}>{l[key] ? format(l[key], "amount") : ""}</span>;
        return (
          <EditableGridInput
            type="number" align="right" decimalKey="amount"
            value={l[key]}
            onChange={(v) => patch(l.clientId, { [key]: v } as Partial<Line>)}
            onBlur={() => persist(l.clientId)}
            className={cn(EDIT, "h-[22px] tabular-nums")}
          />
        );
    }
  };

  if (loading) return <Skeleton className="h-48 w-full rounded-sm" />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Columns is a view setting, so it stays available on a read-only (e.g. locked) receipt;
          Copy / Delete Line only while the receipt can be edited. */}
      {(!readOnly || invoiceColumns) && (
        <div className="flex items-center justify-end gap-1 border-b bg-muted/40 px-1 py-0.5">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={columns.manageColumns.openModal}>
            <ListOrdered className="mr-1 h-3 w-3" />Columns
          </Button>
          {!readOnly && (
            <Button
              variant="ghost" size="sm" className="h-6 px-2 text-[11px]" data-row-action="copy-line"
              disabled={!selectedLine || isBlank(selectedLine) || !!selectedLine.source}
              onClick={copyLine}
            >
              <Copy className="mr-1 h-3 w-3" />Copy Line
            </Button>
          )}
          {!readOnly && (
            <Button
              variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-destructive hover:text-destructive"
              disabled={!selectedLine || isBlank(selectedLine)}
              onClick={() => selectedLine && setPendingDelete(selectedLine)}
            >
              <Trash2 className="mr-1 h-3 w-3" />Delete Line
            </Button>
          )}
        </div>
      )}
      {/* min-h-0, not a fixed minimum: the page's grid box sets the minimum height, so this scroll
          box always fits inside it (a fixed min-height here overflowed that box onto the footer). */}
      <div className="min-h-0 flex-1 overflow-auto bg-background" data-testid="gl-lines">
        <table className="table-fixed border-collapse text-[12px]" style={{ width: columns.totalWidth(MARK_W), minWidth: "100%" }}>
          <colgroup>
            <col style={{ width: MARK_W }} />
            {shown.map((c) => <col key={c.key} style={{ width: columns.getWidth(c.key) }} />)}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              <th className="border-b border-r" />
              {shown.map((c) => {
                const drag = columns.getHeaderDragProps(c.key);
                return (
                  <th
                    key={c.key}
                    className={cn("relative border-b border-r px-1.5 py-1 text-left align-bottom font-normal leading-tight", columns.dragOverColumn === c.key && "bg-primary/15", c.right && "text-right")}
                    onDragOver={drag.onDragOver}
                    onDrop={drag.onDrop}
                  >
                    <span draggable={!FIXED.includes(c.key)} onDragStart={drag.onDragStart} onDragEnd={drag.onDragEnd} className="block whitespace-normal">{c.label}</span>
                    <div
                      className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-primary/30"
                      onMouseDown={columns.startResize(c.key)}
                      onDoubleClick={() => columns.resetWidth(c.key)}
                      aria-hidden="true"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const isSel = l.clientId === selected;
              return (
                <tr
                  key={l.clientId}
                  data-line={l.id ?? `new-${i}`}
                  onMouseDown={() => setSelected(l.clientId)}
                  onFocusCapture={() => setSelected(l.clientId)}
                  className={cn("h-[23px]", i % 2 === 1 && "bg-muted/30", isSel && "bg-selected/70 dark:bg-selected")}
                >
                  <td className="border-b border-r text-center text-primary">{isSel && <Play className="mx-auto h-2 w-2 fill-current" />}</td>
                  {shown.map((c) => (
                    <td key={c.key} data-col={c.key} className={cn("overflow-hidden border-b border-r p-0", c.right && "text-right")}>{cell(l, c.key)}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ManageColumnsModal
        state={columns.manageColumns} fixedColumns={FIXED} columns={columnDefs}
        description={invoiceColumns
          ? "Show, hide and reorder columns, including the source invoice line's item columns (display only). Account Code always stays first."
          : "Show, hide and reorder columns. Account Code always stays first."}
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete line</AlertDialogTitle>
            <AlertDialogDescription>
              Delete the {pendingDelete?.accountCode ? `${pendingDelete.accountCode} ` : ""}line from this GL receipt? The receipt&apos;s totals are updated.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={removeLine}>Yes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
