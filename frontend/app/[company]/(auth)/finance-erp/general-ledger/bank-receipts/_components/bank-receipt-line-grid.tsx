"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Info, ListOrdered, Play, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EditableGridInput } from "@/components/ui/editable-grid-input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AutocompleteTextCell, type AutocompleteOption } from "@/components/legacy-erp/autocomplete-text-cell";
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { legacyErpApi, fetchAllPages } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { BANK_LINE_GRID_ORDER, bankLineColumnsFor, bankLineGridStorageKey, type BankLineColKey } from "@/lib/finance-erp/general-ledger/bank-receipt";

// Bank Receipt detail grid — FI_BankReceiptItem lines through legacyErpApi.bankReceipts. Its columns
// are the legacy Column Definitions list (BANK_RECEIPT_LINE_COLUMNS): shown / hidden / reordered /
// resized through the shared Manage Columns dialog (useGridColumns), with the legacy defaults (the
// unchecked ones start hidden) and the layout kept per receipt type. Credit-only types (type 4) have
// no Debit / Forex Debit columns.
// A saved receipt's lines are saved as each cell is committed (a new line once it has a bank account);
// a new receipt's lines are saved by the screen's first Save (commitDrafts). The server validates
// every value again (company, active masters, amount rules).

const uid = () => Math.random().toString(36).slice(2, 10);

interface Line {
  clientId: string;
  id: number | null;
  itemOrderNo: number | null;
  bankAccountId: number | null; bankCode: string; bankName: string;
  bankAccountSpecialCode: string; bankAccountAccountNo: string; bankAccountIbanNo: string;
  currentAccountId: number | null; currentAccountCode: string; currentAccountName: string;
  currentAccountBank: string; currentAccountBankBranch: string; currentAccountAccountNo: string; ibanNo: string;
  isAdvancePayment: boolean;
  glAccountId: number | null; glAccountCode: string; glAccountName: string;
  controlCode: string;
  costCenterId: number | null; costCenterCode: string; costCenterName: string;
  projectId: number | null; projectCode: string; projectName: string;
  documentNo: string; explanation: string; importDocumentNo: string; exportDocumentNo: string;
  debit: string; credit: string;
  forexId: number | null; forexCode: string; forexRate: string; forexDebit: string; forexCredit: string;
}

const s = (v: unknown) => (v == null ? "" : String(v));
const n = (v: unknown) => (v == null || v === "" || Number(v) === 0 ? "" : String(v));
const blank = (): Line => ({
  clientId: uid(), id: null, itemOrderNo: null,
  bankAccountId: null, bankCode: "", bankName: "", bankAccountSpecialCode: "", bankAccountAccountNo: "", bankAccountIbanNo: "",
  currentAccountId: null, currentAccountCode: "", currentAccountName: "",
  currentAccountBank: "", currentAccountBankBranch: "", currentAccountAccountNo: "", ibanNo: "", isAdvancePayment: false,
  glAccountId: null, glAccountCode: "", glAccountName: "", controlCode: "",
  costCenterId: null, costCenterCode: "", costCenterName: "", projectId: null, projectCode: "", projectName: "",
  documentNo: "", explanation: "", importDocumentNo: "", exportDocumentNo: "",
  debit: "", credit: "", forexId: null, forexCode: "", forexRate: "", forexDebit: "", forexCredit: "",
});
const fromApi = (r: any): Line => ({
  ...blank(), id: r.id, itemOrderNo: r.itemOrderNo ?? null,
  bankAccountId: r.bankAccountId ?? null, bankCode: s(r.bankAccountCode), bankName: s(r.bankAccountName),
  bankAccountSpecialCode: s(r.bankAccountSpecialCode), bankAccountAccountNo: s(r.bankAccountAccountNo), bankAccountIbanNo: s(r.bankAccountIbanNo),
  currentAccountId: r.currentAccountId ?? null, currentAccountCode: s(r.currentAccountCode), currentAccountName: s(r.currentAccountName),
  currentAccountBank: s(r.currentAccountBank), currentAccountBankBranch: s(r.currentAccountBankBranch), currentAccountAccountNo: s(r.currentAccountAccountNo),
  ibanNo: s(r.ibanNo), isAdvancePayment: !!r.isAdvancePayment,
  glAccountId: r.glAccountId ?? null, glAccountCode: s(r.glAccountCode), glAccountName: s(r.glAccountName),
  controlCode: r.controlCode == null ? "" : String(r.controlCode),
  costCenterId: r.costCenterId ?? null, costCenterCode: s(r.costCenterCode), costCenterName: s(r.costCenterName),
  projectId: r.projectId ?? null, projectCode: s(r.projectCode), projectName: s(r.projectName),
  documentNo: s(r.documentNo), explanation: s(r.explanation), importDocumentNo: s(r.importDocumentNo), exportDocumentNo: s(r.exportDocumentNo),
  debit: n(r.debit), credit: n(r.credit), forexId: r.forexId ?? null, forexCode: s(r.forexCode),
  forexRate: r.forexRate == null ? "" : String(r.forexRate), forexDebit: n(r.forexDebit), forexCredit: n(r.forexCredit),
});
const isBlank = (l: Line) => l.id == null && !l.bankAccountId && !l.currentAccountId && !l.glAccountId && !l.documentNo && !l.explanation && !l.debit && !l.credit;
const amount = (v: string) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

/** Lookup columns: which Line fields a picked option fills. */
type LookupKey = "bankCode" | "currentAccountCode" | "glAccountCode" | "costCenterCode" | "projectCode" | "forex";
const LOOKUP: Record<LookupKey, { id: keyof Line; code: keyof Line; name?: keyof Line }> = {
  bankCode: { id: "bankAccountId", code: "bankCode", name: "bankName" },
  currentAccountCode: { id: "currentAccountId", code: "currentAccountCode", name: "currentAccountName" },
  glAccountCode: { id: "glAccountId", code: "glAccountCode", name: "glAccountName" },
  costCenterCode: { id: "costCenterId", code: "costCenterCode", name: "costCenterName" },
  projectCode: { id: "projectId", code: "projectCode", name: "projectName" },
  forex: { id: "forexId", code: "forexCode" },
};

export interface BankReceiptItemsApi {
  listItems: (id: number) => Promise<any>;
  createItem: (id: number, d: Record<string, any>) => Promise<any>;
  updateItem: (id: number, itemId: number, d: Record<string, any>) => Promise<any>;
  removeItem: (id: number, itemId: number) => Promise<any>;
}

export interface BankReceiptLineGridHandle {
  /** Saves a new receipt's draft lines; returns how many could not be saved. */
  commitDrafts: (receiptId: number) => Promise<number>;
  hasUnsaved: () => boolean;
  /** Saved receipt: writes the not-yet-saved lines that can be saved (e.g. a Copy Line not edited
   *  since) through the per-line save; returns how many unsaved lines are left. */
  savePending: () => Promise<number>;
  reload: () => Promise<void>;
}

interface Props {
  receiptId: number | null;
  receiptType: number;
  amountSide: "credit" | "both";
  readOnly?: boolean;
  api?: BankReceiptItemsApi;
  onTotalsChange?: (t: { debit: number; credit: number; forexDebit: number; forexCredit: number }) => void;
  onSelectBankAccount?: (a: { id: number; name: string } | null) => void;
}

/** [options, loaded] — loaded once the first request has answered (empty masters show a notice). */
function useOptions(load: () => Promise<AutocompleteOption[]>, enabled: boolean): [AutocompleteOption[], boolean] {
  const [options, setOptions] = useState<AutocompleteOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // Promise.resolve().then: a missing client (stubbed API) becomes a rejection, never a crash.
    Promise.resolve().then(load).then((o) => live && setOptions(o)).catch(() => live && setOptions([])).finally(() => live && setLoaded(true));
    return () => { live = false; };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return [options, loaded];
}
const toOptions = (r: any, map: (o: any) => AutocompleteOption) => (Array.isArray(r) ? r : r?.rows ?? []).map(map);
const lookupOptions = (key: "cost-center" | "project" | "forex") => () =>
  legacyErpApi.lookupTable(key).then((r: any) => toOptions(r, (o) => ({ id: String(o.id), code: o.code ?? o.name, name: o.name })));

export const BankReceiptLineGrid = forwardRef<BankReceiptLineGridHandle, Props>(function BankReceiptLineGrid(
  { receiptId, receiptType, amountSide, readOnly = false, api = legacyErpApi.bankReceipts, onTotalsChange, onSelectBankAccount },
  ref,
) {
  const { round, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const creating = useRef(new Set<string>());
  // Last committed state of each line — what an unmatched typed code reverts to.
  const committed = useRef(new Map<string, Line>());
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Line | null>(null);

  const editable = !readOnly;
  const [bankOptions, bankLoaded] = useOptions(() => legacyErpApi.bankReceipts.bankAccounts().then((r: any) => toOptions(r, (o) => ({ id: String(o.id), code: o.code, name: o.name, ...o }))), editable);
  const options: Record<LookupKey, AutocompleteOption[]> = {
    bankCode: bankOptions,
    currentAccountCode: useOptions(() => fetchAllPages((req) => legacyErpApi.accounts.list(undefined, req)).then((r: any) => toOptions(r, (a) => ({ id: String(a.id), code: a.code, name: a.name }))), editable)[0],
    glAccountCode: useOptions(() => legacyErpApi.glAccounts.list().then((r: any) => toOptions(r, (a) => ({ id: String(a.id), code: a.accountCode, name: a.accountName, inUse: a.inUse } as any)).filter((a: any) => a.inUse)), editable)[0],
    costCenterCode: useOptions(lookupOptions("cost-center"), editable)[0],
    projectCode: useOptions(lookupOptions("project"), editable)[0],
    forex: useOptions(lookupOptions("forex"), editable)[0],
  };

  const withTrailingBlank = useCallback((list: Line[]) => (readOnly || (list.length && isBlank(list[list.length - 1])) ? list : [...list, blank()]), [readOnly]);

  const load = useCallback(async (id: number | null) => {
    if (!id) { setLines(withTrailingBlank([])); return; }
    setLoading(true);
    try {
      const r: any = await api.listItems(id);
      const list = (Array.isArray(r) ? r : []).map(fromApi);
      committed.current = new Map(list.map((l) => [l.clientId, l]));
      setLines(withTrailingBlank(list));
    } catch (e: any) {
      toast.error(e?.message || "Could not load the receipt lines");
    } finally {
      setLoading(false);
    }
  }, [api, withTrailingBlank]);
  useEffect(() => { load(receiptId); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [receiptId, readOnly]);

  const totals = useMemo(() => lines.reduce((t, l) => ({
    debit: t.debit + amount(l.debit), credit: t.credit + amount(l.credit),
    forexDebit: t.forexDebit + amount(l.forexDebit), forexCredit: t.forexCredit + amount(l.forexCredit),
  }), { debit: 0, credit: 0, forexDebit: 0, forexCredit: 0 }), [lines]);
  useEffect(() => { onTotalsChange?.(totals); }, [totals.debit, totals.credit, totals.forexDebit, totals.forexCredit]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const l = lines.find((x) => x.clientId === selected);
    onSelectBankAccount?.(l?.bankAccountId ? { id: l.bankAccountId, name: l.bankName } : null);
  }, [selected, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  const dto = useCallback((l: Line) => {
    const num = (v: string) => (v.trim() === "" ? 0 : round(v, "amount"));
    return {
      bankAccountId: l.bankAccountId, currentAccountId: l.currentAccountId, glAccountId: l.glAccountId,
      costCenterId: l.costCenterId, projectId: l.projectId, forexId: l.forexId,
      currentAccountBank: l.currentAccountBank, currentAccountBankBranch: l.currentAccountBankBranch, currentAccountAccountNo: l.currentAccountAccountNo,
      ibanNo: l.ibanNo, isAdvancePayment: l.isAdvancePayment, controlCode: l.controlCode.trim() === "" ? null : Number(l.controlCode),
      documentNo: l.documentNo, explanation: l.explanation,
      debit: amountSide === "credit" ? 0 : num(l.debit), credit: num(l.credit),
      forexRate: l.forexRate.trim() === "" ? null : Number(l.forexRate),
      forexDebit: amountSide === "credit" ? 0 : num(l.forexDebit), forexCredit: num(l.forexCredit),
    };
  }, [round, amountSide]);

  const patch = (clientId: string, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.clientId === clientId ? { ...l, ...p } : l)));

  /** Saves one line of a saved receipt (new lines once they have a bank account). */
  const persist = useCallback(async (l: Line) => {
    if (!receiptId || readOnly) return;
    try {
      if (l.id == null) {
        if (!l.bankAccountId || creating.current.has(l.clientId)) return;
        creating.current.add(l.clientId);
        try {
          const saved: any = await api.createItem(receiptId, dto(l));
          setLines((prev) => withTrailingBlank(prev.map((x) => (x.clientId === l.clientId ? { ...x, id: saved.id, itemOrderNo: saved.itemOrderNo ?? null } : x))));
        } finally {
          creating.current.delete(l.clientId);
        }
      } else {
        await api.updateItem(receiptId, l.id, dto(l));
      }
    } catch (e: any) {
      toast.error(e?.message || "The line could not be saved");
      if (l.id != null) await load(receiptId);
    }
  }, [receiptId, readOnly, api, dto, load, withTrailingBlank]);

  const commit = (clientId: string, p: Partial<Line> = {}) => {
    const current = linesRef.current.find((l) => l.clientId === clientId);
    if (!current) return;
    const next = { ...current, ...p };
    committed.current.set(clientId, next);
    patch(clientId, p);
    if (!receiptId) setLines((prev) => withTrailingBlank(prev));
    void persist(next);
  };

  const pick = (clientId: string, key: LookupKey, o: AutocompleteOption | null) => {
    const f = LOOKUP[key];
    const p: Partial<Line> = { [f.id]: o ? Number(o.id) : null, [f.code]: o?.code ?? "" } as Partial<Line>;
    if (f.name) (p as any)[f.name] = o?.name ?? "";
    if (key === "bankCode") {
      const x = o as any;
      Object.assign(p, { bankAccountSpecialCode: s(x?.specialCode), bankAccountAccountNo: s(x?.accountNo), bankAccountIbanNo: s(x?.ibanNo) });
    }
    commit(clientId, p);
  };

  /** Typed text: an exact code match picks that option; empty clears; anything else reverts. */
  const commitTyped = (l: Line, key: LookupKey, text: string) => {
    const t = text.trim().toLowerCase();
    if (!t) return pick(l.clientId, key, null);
    const match = options[key].find((o) => (o.code ?? "").toLowerCase() === t);
    if (match) return pick(l.clientId, key, match);
    patch(l.clientId, { [LOOKUP[key].code]: committed.current.get(l.clientId)?.[LOOKUP[key].code] ?? "" } as Partial<Line>);
    toast.error(`No match for "${text}"`);
  };

  const commitDrafts = async (id: number) => {
    let failed = 0;
    for (const l of linesRef.current.filter((x) => x.id == null && !isBlank(x))) {
      if (!l.bankAccountId) { failed++; continue; }
      try { await api.createItem(id, dto(l)); } catch (e: any) { failed++; toast.error(e?.message || "A line could not be saved"); }
    }
    await load(id);
    return failed;
  };
  useImperativeHandle(ref, () => ({
    commitDrafts,
    hasUnsaved: () => linesRef.current.some((l) => l.id == null && !isBlank(l)),
    savePending: async () => {
      for (const l of linesRef.current) if (l.id == null && !isBlank(l) && l.bankAccountId) await persist(l);
      return linesRef.current.filter((l) => l.id == null && !isBlank(l)).length;
    },
    reload: () => load(receiptId),
  }));

  // Copy Line: a new unsaved line right below the original with its business values — never the
  // original's database line (id) or its line order number (the server numbers a new line).
  const copyLine = (src: Line) => {
    const copy: Line = { ...src, clientId: uid(), id: null, itemOrderNo: null };
    committed.current.set(copy.clientId, copy);
    setLines((prev) => withTrailingBlank(insertCopyAfter(prev, prev.findIndex((x) => x.clientId === src.clientId), copy)));
    setSelected(copy.clientId);
  };

  const confirmRemove = async () => {
    const l = pendingDelete;
    setPendingDelete(null);
    if (!l) return;
    if (l.id != null && receiptId) {
      try { await api.removeItem(receiptId, l.id); } catch (e: any) { toast.error(e?.message || "The line could not be deleted"); return; }
    }
    setLines((prev) => withTrailingBlank(prev.filter((x) => x.clientId !== l.clientId)));
  };

  // ---- Column Definitions (show / hide / reorder / resize, saved per receipt type) ----
  const columns = useMemo(() => bankLineColumnsFor(amountSide), [amountSide]);
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  // The grid starts in the legacy screen's column order; the dialog lists the columns in their own order.
  const columnDefs = useMemo(() => BANK_LINE_GRID_ORDER.filter((k) => byKey.has(k)).map((k) => {
    const c = byKey.get(k)!;
    return { key: c.key, label: c.label, defaultWidth: c.width, minWidth: 40 };
  }), [byKey]);
  const grid = useGridColumns<BankLineColKey>({
    storageKey: bankLineGridStorageKey(receiptType),
    columns: columnDefs,
    defaultHidden: columns.filter((c) => c.defaultHidden).map((c) => c.key),
    hideNewDefaultHiddenColumns: true,
    // Bank Code identifies a line (required on the server): always first, never hidden.
    fixedColumns: ["bankCode"],
  });
  const display = grid.displayColumnDefs;
  const DEL_W = 52;
  const IND_W = 16;
  const mc = grid.manageColumns;
  // A resized column keeps its width for this session right away (Save Permanently stores it too).
  const widthsKey = JSON.stringify(grid.colWidths);
  const firstWidths = useRef(widthsKey);
  useEffect(() => { if (widthsKey !== firstWidths.current) grid.persistWidthsSession(); }, [widthsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const CELL = "h-[26px] border-b border-r p-0 align-middle";
  const EDIT = "h-[25px]! w-full min-w-0 rounded-none border-0 bg-transparent px-1.5 text-[12px] shadow-none focus-visible:ring-1 focus-visible:ring-primary";
  const TEXT = "block truncate px-1.5 text-[12px] leading-[25px]";

  const cell = (l: Line, key: BankLineColKey) => {
    const col = byKey.get(key)!;
    const ro = readOnly;
    if (col.kind === "lookup") {
      const lk = key as LookupKey;
      const value = l[LOOKUP[lk].code] as string;
      if (ro) return <span className={TEXT}>{value}</span>;
      // Opens its suggestions only while the cell has focus (never one popover per row).
      return (
        <div className="h-[25px] [&_input]:h-[25px]! [&_input]:px-1.5! [&_input]:text-[12px]! [&_input]:font-normal!">
          <AutocompleteTextCell
            value={value}
            options={options[lk]}
            showDropdownIcon
            startOpen={false}
            openOnFocus
            popoverClassName="min-w-[300px]"
            placeholder=""
            onChange={(v) => patch(l.clientId, { [LOOKUP[lk].code]: v } as Partial<Line>)}
            onCommit={(v) => commitTyped(l, lk, v)}
            onCancel={() => patch(l.clientId, { [LOOKUP[lk].code]: committed.current.get(l.clientId)?.[LOOKUP[lk].code] ?? "" } as Partial<Line>)}
            onSelectOption={(o) => pick(l.clientId, lk, o)}
          />
        </div>
      );
    }
    if (col.kind === "display") {
      const v = key === "itemOrderNo" ? s(l.itemOrderNo) : (l[key as keyof Line] as string);
      return <span className={cn(TEXT, "text-muted-foreground")} title={v}>{v}</span>;
    }
    if (col.kind === "check") {
      return (
        <div className="flex h-[25px] items-center justify-center">
          <input type="checkbox" aria-label={col.label} checked={l.isAdvancePayment} disabled={ro} onChange={(e) => commit(l.clientId, { isAdvancePayment: e.target.checked })} />
        </div>
      );
    }
    const field = key as keyof Line;
    const isAmount = col.kind === "amount" || col.kind === "number";
    return (
      <EditableGridInput
        value={l[field] as string}
        disabled={ro}
        type={isAmount ? "number" : undefined}
        align={isAmount ? "right" : "left"}
        decimalKey={col.kind === "amount" && key !== "forexRate" ? "amount" : undefined}
        nonNegative={col.kind === "amount"}
        aria-label={col.label}
        onChange={(v) => patch(l.clientId, { [field]: v } as Partial<Line>)}
        onBlur={() => commit(l.clientId)}
        className={EDIT}
      />
    );
  };

  if (loading) return <div className="h-48" />;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="br-grid">
      <div className="flex shrink-0 items-center justify-end gap-1 border-b px-1 py-0.5">
        {editable && bankLoaded && !bankOptions.length && (
          <span className="mr-auto flex items-center gap-1 px-1 text-[11.5px] text-amber-700 dark:text-amber-400" data-testid="br-no-bank-accounts">
            <Info className="h-3.5 w-3.5 shrink-0" />
            No bank accounts are set up for this company yet — lines can be saved once a bank account exists.
          </span>
        )}
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={mc.openModal} data-testid="br-columns">
          <ListOrdered className="mr-1 h-3.5 w-3.5" />Column Manager
        </Button>
        {!readOnly && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={() => setLines((prev) => [...prev, blank()])}>
            <Plus className="mr-1 h-3.5 w-3.5" />Add Row
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="table-fixed border-collapse text-[12px]" style={{ width: grid.totalWidth((readOnly ? 0 : DEL_W) + IND_W), minWidth: "100%" }}>
          <colgroup>
            <col style={{ width: IND_W }} />
            {display.map((c) => <col key={c.key} style={{ width: grid.getWidth(c.key) }} />)}
            {!readOnly && <col style={{ width: DEL_W }} />}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-muted">
            <tr>
              <th className="border-b border-r" aria-hidden="true" />
              {display.map((c) => {
                const drag = grid.getHeaderDragProps(c.key);
                const right = ["amount", "number"].includes(byKey.get(c.key)?.kind ?? "");
                return (
                  <th key={c.key} data-col={c.key} className={cn("relative border-b border-r px-1.5 py-1 text-left font-normal", grid.dragOverColumn === c.key && "bg-primary/15", right && "text-right")}
                    onDragOver={drag.onDragOver} onDrop={drag.onDrop}>
                    <span draggable={!!drag.draggable} onDragStart={drag.onDragStart} onDragEnd={drag.onDragEnd} className={cn("block truncate", drag.draggable && "cursor-grab")} title={c.label}>{c.label}</span>
                    <div className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize select-none hover:bg-primary/30" data-resize={c.key} title="Drag to resize · double-click to reset width"
                      onMouseDown={(e) => { e.stopPropagation(); grid.startResize(c.key)(e); }} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); grid.resetWidth(c.key); }} aria-hidden="true" />
                  </th>
                );
              })}
              {!readOnly && <th className="border-b" />}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.clientId} data-line={l.id ?? "new"} onClick={() => setSelected(l.clientId)} className={cn("hover:bg-muted/40", selected === l.clientId && "bg-selected/60 hover:bg-selected/60")}>
                <td className="h-[26px] border-b border-r p-0 text-center text-primary" aria-hidden="true">{selected === l.clientId && <Play className="mx-auto h-2 w-2 fill-current" />}</td>
                {display.map((c) => <td key={c.key} data-col={c.key} className={CELL}>{cell(l, c.key)}</td>)}
                {!readOnly && (
                  <td className="h-[26px] border-b p-0 text-center">
                    {!isBlank(l) && (
                      <div className="flex items-center justify-center">
                        <CopyLineButton className="h-5 w-5" iconClassName="h-3 w-3" onCopy={() => copyLine(l)} />
                        <Button variant="ghost" size="icon" className="h-5 w-5 text-muted-foreground hover:text-destructive" title="Delete" aria-label="Delete line" onClick={() => setPendingDelete(l)}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ManageColumnsModal
        state={mc}
        fixedColumns={["bankCode"]}
        columns={columnDefs}
        showMoveButtons
        title="Column Manager"
        description="Show, hide and reorder columns. Bank Code is required and always stays first."
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete line</AlertDialogTitle>
            <AlertDialogDescription>Delete this line{pendingDelete?.bankCode ? ` (${pendingDelete.bankCode})` : ""}? This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>No</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={confirmRemove}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
