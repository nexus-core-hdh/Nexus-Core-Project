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
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { AutocompleteTextCell, type AutocompleteOption } from "@/components/legacy-erp/autocomplete-text-cell";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { legacyErpApi, fetchAllPages } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { CA_LINE_GRID_ORDER, caLineColumnsFor, caLineGridStorageKey, type AmountSide, type CaLineColKey } from "@/lib/finance-erp/general-ledger/current-account-receipt";

// Current Account Receipt detail grid — FI_ReceiptItem lines (legacyErpApi.currentAccountReceipts).
// Columns = the legacy Column Definitions list (CA_RECEIPT_LINE_COLUMNS), shown / hidden in the legacy
// dialog (Close = this session, Save = permanently for the user, per receipt type), starting in the
// legacy screen's order. A debit-only type (1) has no credit columns, a credit-only type (2) no debit
// columns. A saved receipt's lines save as each cell is committed (a new line once it has a current
// account); a new receipt's lines save with its first Save (commitDrafts). The server re-validates all.

const uid = () => Math.random().toString(36).slice(2, 10);

interface Line {
  clientId: string; id: number | null; itemOrderNo: number | null;
  currentAccountId: number | null; currentAccountCode: string; currentAccountName: string;
  dealerId: number | null; dealerCode: string; dealerName: string;
  costCenterId: number | null; costCenterCode: string; costCenterName: string;
  projectId: number | null; projectCode: string; projectName: string;
  paymentCardId: number | null; paymentCode: string; paymentName: string;
  controlCode: string; specialCode: string; accessCode: string; explanation: string; manufacturingOrderNo: string;
  termDate: string; documentNo: string; cardNo: string; installmentCount: string;
  debit: string; credit: string;
  forexId: number | null; forexCode: string; forexRate: string; forexDebit: string; forexCredit: string;
  tranForexId: number | null; tranForexCode: string; tranForexRate: string; tranForexDebit: string; tranForexCredit: string;
}

const s = (v: unknown) => (v == null ? "" : String(v));
const n = (v: unknown) => (v == null || v === "" || Number(v) === 0 ? "" : String(v));
const blank = (): Line => ({
  clientId: uid(), id: null, itemOrderNo: null,
  currentAccountId: null, currentAccountCode: "", currentAccountName: "", dealerId: null, dealerCode: "", dealerName: "",
  costCenterId: null, costCenterCode: "", costCenterName: "", projectId: null, projectCode: "", projectName: "",
  paymentCardId: null, paymentCode: "", paymentName: "",
  controlCode: "", specialCode: "", accessCode: "", explanation: "", manufacturingOrderNo: "", termDate: "", documentNo: "", cardNo: "", installmentCount: "",
  debit: "", credit: "", forexId: null, forexCode: "", forexRate: "", forexDebit: "", forexCredit: "",
  tranForexId: null, tranForexCode: "", tranForexRate: "", tranForexDebit: "", tranForexCredit: "",
});
const fromApi = (r: any): Line => ({
  ...blank(), id: r.id, itemOrderNo: r.itemOrderNo ?? null,
  currentAccountId: r.currentAccountId ?? null, currentAccountCode: s(r.currentAccountCode), currentAccountName: s(r.currentAccountName),
  dealerId: r.dealerId ?? null, dealerCode: s(r.dealerCode), dealerName: s(r.dealerName),
  costCenterId: r.costCenterId ?? null, costCenterCode: s(r.costCenterCode), costCenterName: s(r.costCenterName),
  projectId: r.projectId ?? null, projectCode: s(r.projectCode), projectName: s(r.projectName),
  paymentCardId: r.paymentCardId ?? null, paymentCode: s(r.paymentCode), paymentName: s(r.paymentName),
  controlCode: r.controlCode == null ? "" : String(r.controlCode), specialCode: s(r.specialCode), accessCode: s(r.accessCode),
  explanation: s(r.explanation), manufacturingOrderNo: s(r.manufacturingOrderNo), termDate: s(r.termDate), documentNo: s(r.documentNo),
  cardNo: s(r.cardNo), installmentCount: r.installmentCount == null ? "" : String(r.installmentCount),
  debit: n(r.debit), credit: n(r.credit),
  forexId: r.forexId ?? null, forexCode: s(r.forexCode), forexRate: r.forexRate == null ? "" : String(r.forexRate), forexDebit: n(r.forexDebit), forexCredit: n(r.forexCredit),
  tranForexId: r.tranForexId ?? null, tranForexCode: s(r.tranForexCode), tranForexRate: r.tranForexRate == null ? "" : String(r.tranForexRate),
  tranForexDebit: n(r.tranForexDebit), tranForexCredit: n(r.tranForexCredit),
});
const isBlank = (l: Line) => l.id == null && !l.currentAccountId && !l.explanation && !l.documentNo && !l.debit && !l.credit;
const amount = (v: string) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

type LookupKey = "currentAccountCode" | "dealerCode" | "costCenterCode" | "projectCode" | "paymentCode" | "forex" | "tranForex";
const LOOKUP: Record<LookupKey, { id: keyof Line; code: keyof Line; name?: keyof Line }> = {
  currentAccountCode: { id: "currentAccountId", code: "currentAccountCode", name: "currentAccountName" },
  dealerCode: { id: "dealerId", code: "dealerCode", name: "dealerName" },
  costCenterCode: { id: "costCenterId", code: "costCenterCode", name: "costCenterName" },
  projectCode: { id: "projectId", code: "projectCode", name: "projectName" },
  paymentCode: { id: "paymentCardId", code: "paymentCode", name: "paymentName" },
  forex: { id: "forexId", code: "forexCode" },
  tranForex: { id: "tranForexId", code: "tranForexCode" },
};
const FIELD: Partial<Record<CaLineColKey, keyof Line>> = { tranForex: "tranForexCode", forex: "forexCode" };

export interface CaReceiptItemsApi {
  listItems: (id: number) => Promise<any>;
  createItem: (id: number, d: Record<string, any>) => Promise<any>;
  updateItem: (id: number, itemId: number, d: Record<string, any>) => Promise<any>;
  removeItem: (id: number, itemId: number) => Promise<any>;
}
export interface CaReceiptLineGridHandle {
  commitDrafts: (receiptId: number) => Promise<number>;
  hasUnsaved: () => boolean;
  /** Saved receipt: writes the not-yet-saved lines that can be saved (e.g. a Copy Line not edited
   *  since) through the per-line save; returns how many unsaved lines are left. */
  savePending: () => Promise<number>;
  reload: () => Promise<void>;
}
export interface CaTotals { debit: number; credit: number; forexDebit: number; forexCredit: number }

interface Props {
  receiptId: number | null;
  receiptType: number;
  amountSide: AmountSide;
  readOnly?: boolean;
  api?: CaReceiptItemsApi;
  onTotalsChange?: (t: CaTotals) => void;
  onSelectAccount?: (a: { id: number; name: string } | null) => void;
}

function useOptions(load: () => Promise<AutocompleteOption[]>, enabled: boolean): [AutocompleteOption[], boolean] {
  const [options, setOptions] = useState<AutocompleteOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    Promise.resolve().then(load).then((o) => live && setOptions(o)).catch(() => live && setOptions([])).finally(() => live && setLoaded(true));
    return () => { live = false; };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return [options, loaded];
}
const toOptions = (r: any, map: (o: any) => AutocompleteOption) => (Array.isArray(r) ? r : r?.rows ?? []).map(map);
const lookupOptions = (key: "cost-center" | "project" | "forex") => () =>
  legacyErpApi.lookupTable(key).then((r: any) => toOptions(r, (o) => ({ id: String(o.id), code: o.code ?? o.name, name: o.name })));

export const CaReceiptLineGrid = forwardRef<CaReceiptLineGridHandle, Props>(function CaReceiptLineGrid(
  { receiptId, receiptType, amountSide, readOnly = false, api = legacyErpApi.currentAccountReceipts, onTotalsChange, onSelectAccount },
  ref,
) {
  const { round, ensureLoaded } = useDecimalParameters();
  useEffect(() => { ensureLoaded(); }, [ensureLoaded]);
  const [lines, setLines] = useState<Line[]>([blank()]);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const creating = useRef(new Set<string>());
  const committed = useRef(new Map<string, Line>());
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Line | null>(null);

  const editable = !readOnly;
  const [accountOptions, accountsLoaded] = useOptions(
    () => fetchAllPages((req) => legacyErpApi.accounts.list(undefined, req)).then((r: any) => toOptions(r, (a) => ({ id: String(a.id), code: a.code, name: a.name }))), editable);
  const forexOptions = useOptions(lookupOptions("forex"), editable)[0];
  const options: Record<LookupKey, AutocompleteOption[]> = {
    currentAccountCode: accountOptions,
    dealerCode: accountOptions,
    costCenterCode: useOptions(lookupOptions("cost-center"), editable)[0],
    projectCode: useOptions(lookupOptions("project"), editable)[0],
    paymentCode: useOptions(() => legacyErpApi.currentAccountReceipts.paymentCards().then((r: any) => toOptions(r, (o) => ({ id: String(o.id), code: o.code, name: o.name }))), editable)[0],
    forex: forexOptions,
    tranForex: forexOptions,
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
    onSelectAccount?.(l?.currentAccountId ? { id: l.currentAccountId, name: l.currentAccountName } : null);
  }, [selected, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  const dto = useCallback((l: Line) => {
    const num = (v: string) => (v.trim() === "" ? 0 : round(v, "amount"));
    const debitOk = amountSide !== "credit";
    const creditOk = amountSide !== "debit";
    const opt = (v: string) => (v.trim() === "" ? null : Number(v));
    return {
      currentAccountId: l.currentAccountId, dealerId: l.dealerId, costCenterId: l.costCenterId, projectId: l.projectId, paymentCardId: l.paymentCardId,
      forexId: l.forexId, tranForexId: l.tranForexId,
      controlCode: opt(l.controlCode), specialCode: l.specialCode, accessCode: l.accessCode, explanation: l.explanation,
      manufacturingOrderNo: l.manufacturingOrderNo, termDate: l.termDate || null, documentNo: l.documentNo, cardNo: l.cardNo,
      installmentCount: opt(l.installmentCount),
      debit: debitOk ? num(l.debit) : 0, credit: creditOk ? num(l.credit) : 0,
      forexRate: opt(l.forexRate), forexDebit: debitOk ? num(l.forexDebit) : 0, forexCredit: creditOk ? num(l.forexCredit) : 0,
      tranForexRate: opt(l.tranForexRate), tranForexDebit: debitOk ? num(l.tranForexDebit) : 0, tranForexCredit: creditOk ? num(l.tranForexCredit) : 0,
    };
  }, [round, amountSide]);

  const patch = (clientId: string, p: Partial<Line>) => setLines((prev) => prev.map((l) => (l.clientId === clientId ? { ...l, ...p } : l)));

  const persist = useCallback(async (l: Line) => {
    if (!receiptId || readOnly) return;
    try {
      if (l.id == null) {
        if (!l.currentAccountId || creating.current.has(l.clientId)) return;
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
    commit(clientId, p);
  };

  const revert = (l: Line, key: LookupKey) => patch(l.clientId, { [LOOKUP[key].code]: committed.current.get(l.clientId)?.[LOOKUP[key].code] ?? "" } as Partial<Line>);
  const commitTyped = (l: Line, key: LookupKey, text: string) => {
    const t = text.trim().toLowerCase();
    if (!t) return pick(l.clientId, key, null);
    const match = options[key].find((o) => (o.code ?? "").toLowerCase() === t);
    if (match) return pick(l.clientId, key, match);
    revert(l, key);
    toast.error(`No match for "${text}"`);
  };

  const commitDrafts = async (id: number) => {
    let failed = 0;
    for (const l of linesRef.current.filter((x) => x.id == null && !isBlank(x))) {
      if (!l.currentAccountId) { failed++; continue; }
      try { await api.createItem(id, dto(l)); } catch (e: any) { failed++; toast.error(e?.message || "A line could not be saved"); }
    }
    await load(id);
    return failed;
  };
  useImperativeHandle(ref, () => ({
    commitDrafts,
    hasUnsaved: () => linesRef.current.some((l) => l.id == null && !isBlank(l)),
    savePending: async () => {
      for (const l of linesRef.current) if (l.id == null && !isBlank(l) && l.currentAccountId) await persist(l);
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

  // ---- Column Definitions ----
  const columns = useMemo(() => caLineColumnsFor(amountSide), [amountSide]);
  const byKey = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  const columnDefs = useMemo(() => CA_LINE_GRID_ORDER.filter((k) => byKey.has(k)).map((k) => {
    const c = byKey.get(k)!;
    return { key: c.key, label: c.label, defaultWidth: c.width, minWidth: 40 };
  }), [byKey]);
  const grid = useGridColumns<CaLineColKey>({
    storageKey: caLineGridStorageKey(receiptType),
    columns: columnDefs,
    defaultHidden: columns.filter((c) => c.defaultHidden).map((c) => c.key),
    hideNewDefaultHiddenColumns: true,
    // Current Account Code identifies a line (required on the server): always first, never hidden.
    fixedColumns: ["currentAccountCode"],
  });
  const display = grid.displayColumnDefs;
  const mc = grid.manageColumns;
  // A resized column keeps its width for this session right away (Save Permanently stores it too).
  const widthsKey = JSON.stringify(grid.colWidths);
  const firstWidths = useRef(widthsKey);
  useEffect(() => { if (widthsKey !== firstWidths.current) grid.persistWidthsSession(); }, [widthsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const DEL_W = 52;
  const IND_W = 16;

  const CELL = "h-[26px] border-b border-r p-0 align-middle";
  const EDIT = "h-[25px]! w-full min-w-0 rounded-none border-0 bg-transparent px-1.5 text-[12px] shadow-none focus-visible:ring-1 focus-visible:ring-primary";
  const TEXT = "block truncate px-1.5 text-[12px] leading-[25px]";

  const cell = (l: Line, key: CaLineColKey) => {
    const col = byKey.get(key)!;
    const ro = readOnly;
    if (col.kind === "lookup") {
      const lk = key as LookupKey;
      const value = l[LOOKUP[lk].code] as string;
      if (ro) return <span className={TEXT}>{value}</span>;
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
            onCancel={() => revert(l, lk)}
            onSelectOption={(o) => pick(l.clientId, lk, o)}
          />
        </div>
      );
    }
    const field = (FIELD[key] ?? key) as keyof Line;
    if (col.kind === "display") {
      const v = s(l[field]);
      return <span className={cn(TEXT, "text-muted-foreground")} title={v}>{v}</span>;
    }
    if (col.kind === "date") {
      return (
        <input type="date" aria-label={col.label} value={l[field] as string} disabled={ro}
          onChange={(e) => patch(l.clientId, { [field]: e.target.value } as Partial<Line>)} onBlur={() => commit(l.clientId)}
          className="h-[25px] w-full min-w-0 bg-transparent px-1 text-[12px] outline-none focus:ring-1 focus:ring-primary disabled:opacity-100" />
      );
    }
    const numeric = col.kind !== "text";
    return (
      <EditableGridInput
        value={l[field] as string}
        disabled={ro}
        type={numeric ? "number" : undefined}
        align={numeric ? "right" : "left"}
        decimalKey={col.kind === "amount" ? "amount" : undefined}
        nonNegative={col.kind === "amount" || col.kind === "rate"}
        aria-label={col.label}
        onChange={(v) => patch(l.clientId, { [field]: v } as Partial<Line>)}
        onBlur={() => commit(l.clientId)}
        className={EDIT}
      />
    );
  };

  if (loading) return <div className="h-48" />;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="car-grid">
      <div className="flex shrink-0 items-center justify-end gap-1 border-b px-1 py-0.5">
        {editable && accountsLoaded && !accountOptions.length && (
          <span className="mr-auto flex items-center gap-1 px-1 text-[11.5px] text-amber-700 dark:text-amber-400" data-testid="car-no-accounts">
            <Info className="h-3.5 w-3.5 shrink-0" />
            No current accounts exist for this company yet — lines can be saved once a current account exists.
          </span>
        )}
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[12px]" onClick={mc.openModal} data-testid="car-columns">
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
                const right = ["amount", "rate", "number"].includes(byKey.get(c.key)?.kind ?? "");
                return (
                  <th key={c.key} data-col={c.key} className={cn("relative border-b border-r px-1.5 py-1 text-left font-normal leading-tight", grid.dragOverColumn === c.key && "bg-primary/15", right && "text-right")}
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
        fixedColumns={["currentAccountCode"]}
        columns={columnDefs}
        showMoveButtons
        title="Column Manager"
        description="Show, hide and reorder columns. Current Account Code is required and always stays first."
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete line</AlertDialogTitle>
            <AlertDialogDescription>Delete this line{pendingDelete?.currentAccountCode ? ` (${pendingDelete.currentAccountCode})` : ""}? This cannot be undone.</AlertDialogDescription>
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
