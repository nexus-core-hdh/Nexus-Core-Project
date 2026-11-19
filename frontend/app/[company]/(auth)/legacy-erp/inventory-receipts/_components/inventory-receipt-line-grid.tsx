"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useRouter } from "@/lib/app-navigation";
import { legacyErpApi, plmApi, fetchAllPages } from "@/lib/nexuscore-api";
import { loadSavedInventoryItems } from "@/lib/legacy-erp/saved-line-refs";
import { navigateOrOpenTab } from "@/lib/workspace/navigate";
import type { PlanningPrefillLine } from "@/lib/legacy-erp/planning-prefill";
import { getCurrentUser } from "@/lib/auth";
import { useGridColumns } from "@/hooks/use-grid-columns";
import { useGridUdf, isUdfColumnKey, type UdfColumnKey } from "@/hooks/use-grid-udf";
import { UdfGridCell } from "@/components/custom-fields/udf-grid-cell";
import { useDecimalParameters } from "@/hooks/use-decimal-parameters";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EditableGridInput } from "@/components/ui/editable-grid-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ManageColumnsModal } from "@/components/shared/manage-columns-modal";
import { CopyLineButton, insertCopyAfter } from "@/components/shared/copy-line-button";
import { Search, Plus, Trash2, ListOrdered, Layers, X } from "lucide-react";
import { InventoryCardsLookupDialog } from "@/components/legacy-erp/inventory-cards-lookup-dialog";
import { WorkOrdersLookupDialog } from "@/components/legacy-erp/work-orders-lookup";
import { cn } from "@/lib/utils";
import { AutocompleteTextCell } from "@/components/legacy-erp/autocomplete-text-cell";
import { useMasterLookupField } from "@/hooks/use-master-lookup-field";
import { RowContextMenu, type RowAction } from "@/components/legacy-erp/row-actions";
import { GenerateSerialCardsDialog } from "@/components/legacy-erp/generate-serial-cards-dialog";
import { receiptTotals, type ReceiptTotals } from "@/lib/legacy-erp/receipt-totals";
import { vatLine, POSTING_DEFAULT_DECIMALS } from "@/lib/legacy-erp/vat";
import { useDecimalParametersStore } from "@/lib/store/decimal-parameters-store";

// Inventory Receipt detail grid — same click-to-edit spreadsheet interaction model as
// purchase-order-line-grid.tsx (flush editors, one active cell at a time, no inline "always
// on" input chrome). Type/Code/Name/Explanation/Special Code/Quantity/Unit/Price/Forex keep
// their prior cell implementation and persistence path. Gross Quantity ("Gross Weight") and
// VAT (I/E)/VAT % are ALSO editable now (see the Gross Weight / VAT fix below) — everything
// else in COLUMNS is the remaining required column catalog: real IM_ReceiptItem columns
// rendered read-only where the data already exists (see `dataKey` below — every one names a
// column inventory-receipt.service.ts's ITEM_COLUMNS now actually selects), or an em dash
// where no such column exists on the table.
//
// GROSS WEIGHT FIX: GrossQuantity was rendered via the generic read-only `ro()`/extraValue path
// (no editor ever mounted, so "enter/edit/clear" had nothing to act on). It is now a first-class
// LineRow field (string, same "" default as every other editable numeric — Quantity/Price/etc.)
// with its own EditableGridInput cell, following the exact controlled-input convention already
// proven on Quantity/Price: never null, always a string, buildDto sends `undefined` (not "" or
// null) when cleared so the DB column reverts to NULL instead of writing 0.
//
// VAT FIX: VAT (I/E) and VAT % were both read-only extras. Purchase Order's own VAT flow
// (purchase-order-line-grid.tsx's vatType/vatPct cells + its recalc()) is the reference: VAT
// (I/E) is a Select bound to `vatIncluded` (0|1, Exclusive/Inclusive — same hardcoded two-value
// convention as PO's vatType, no lookup table exists for it there either) and VAT % is an
// EditableGridInput bound to `vatRate` (string). Both feed the same recalc() shape PO uses:
// itemTotal = Quantity x Price, netItemTotal = Inclusive ? itemTotal : itemTotal + itemTotal *
// vatRate/100 — mirroring PO's Quantity x Rate -> price -> lineAmount chain with IR's own field
// names (Price here IS the unit price PO calls Rate; there is no separate computed "Price"
// column on this grid, IR's Price is user-entered). Item Amount / Item Net Total now render
// these computed values (fmt2, same as PO's Price/Item Amount cells) instead of stale `extra`
// data. Only itemTotal/netItemTotal are sent to buildDto, matching PO's own buildDto exactly —
// PO never sends VatAmount either, so IR doesn't invent that here; VAT Amount/VAT Base stay
// plain read-only extras, unchanged.
//
// Manage Columns (order + visibility + resize, session/permanent persistence) AND per-header
// drag-to-reorder + drag-to-resize now come from the shared useGridColumns hook
// (hooks/use-grid-columns.ts, itself extracted from this grid's own original port of
// purchase-order-line-grid.tsx's mechanisms) — under IR-scoped keys ("irLineGrid") so it never
// collides with Purchase Order's own saved preferences in the same tablePreferences blob.
// Arrow-key/Enter/F2/Tab/Escape cell navigation stays local to this file, unaffected.

export type ColKey =
  | "itemOrderNo" | "type" | "itemId" | "code" | "name" | "color" | "stockOnHand" | "lastPurchasePrice" | "specialCode" | "explanation"
  | "manufacturingOrderNo" | "partyNo" | "accountCode" | "accountName" | "hsCode" | "hsDescription"
  | "c" | "lotCode" | "assortmentExplanation" | "lotQuantity"
  | "variant1" | "variant2" | "variant3" | "variant4" | "variant5"
  | "variant1Name" | "variant2Name" | "variant3Name" | "variant4Name" | "variant5Name"
  | "employeeCode" | "employeeName" | "projectCode" | "projectName"
  | "costCenterCode" | "costCenterName" | "machineCode" | "machineName"
  | "labColorCode" | "labColorName"
  | "rawWidth" | "rawWeight" | "dyeWidth" | "dyeWeight" | "fine" | "pus" | "fabricProductionType"
  | "grossQuantity" | "quantity" | "quantity2" | "quantity3" | "grossQuantity2" | "grossQuantity3"
  | "unit" | "wastagePct" | "calcAdditionalTaxAmount" | "calcAdditionalTaxForexAmount"
  | "rate" | "inventoryCostPrice" | "price" | "forex" | "forexRate" | "forexPrice"
  | "vatIE" | "vatPct" | "withholdingType" | "withholdingExplanation" | "withholdingFactor" | "withholdingDivisor"
  | "certificationCode" | "certificationName" | "exciseTaxCode" | "exciseTaxExplanation"
  | "price2" | "price3" | "forexPrice2" | "forexPrice3"
  | "extAddedToVatBase" | "extPct" | "extAmount"
  | "itemAmount" | "discountAmount" | "expenseAmount" | "vatAmount" | "vatBase"
  | "withholdingAmount1" | "withholdingAmount2" | "itemNetTotal" | "netQuantity" | "mainUnit"
  | "netPrice" | "forexNetPrice" | "itemForexAmount" | "forexDiscountAmount" | "forexExpenseAmount"
  | "forexVatAmount" | "forexVatBase" | "forexWithholdingAmount1" | "forexWithholdingAmount2" | "netItemForexAmount"
  | "closed" | "qcApproved" | "usedQuantity" | "returnQuantity" | "nonAllocatableQuantity" | "reservedQuantity"
  | "checked" | "taxExempt" | "customerOrderNo" | "packageQuantity" | "packageNo" | "packageCode"
  | "manProductCode" | "legacyManufacturingOrder" | "workOrderNo" | "workOrderCertification"
  | "vatReportGroupingField1" | "vatReportGroupingField2" | "routeExplanation" | "routeProcesses"
  | "ipac" | "ipacNo" | "ipacDocumentNo" | "remarks" | "shippingMarks"
  | "poNo";

type Kind = "text" | "number" | "boolean" | "vatie";

interface ColumnDef {
  key: ColKey;
  label: string;
  align: "left" | "right";
  editable: boolean;
  // Property name on the raw API row (stashed verbatim on LineRow.extra) that this read-only
  // column displays. Undefined = the catalog requires this column to exist, but no matching
  // column exists on IM_ReceiptItem today — renders "—" always, per spec ("still include the
  // column ... render an appropriate empty value ... DO NOT invent/fabricate values").
  dataKey?: string;
  kind: Kind;
}

// Read-only column shorthand — every dataKey here is a real, already-selected IM_ReceiptItem
// column (see inventory-receipt.service.ts's ITEM_COLUMNS); omitting dataKey is the deliberate
// "catalog requires it, table doesn't have it" case.
const ro = (key: ColKey, label: string, kind: Kind, dataKey?: string): ColumnDef => ({
  key, label, editable: false, dataKey, kind, align: kind === "number" ? "right" : "left",
});

const COLUMNS: ColumnDef[] = [
  ro("itemOrderNo", "ItemOrderNo", "number", "itemOrderNo"),
  { key: "type", label: "Type", align: "left", editable: true, kind: "text" },
  ro("itemId", "Item Id", "number"), // special-cased in render: reads row.inventoryId directly
  // Code is bound to the selected Inventory item and auto-populated — never typed directly,
  // matching Purchase Order/Purchase Contract's own locked Code cell. Search/select happens on
  // Name instead (below).
  { key: "code", label: "Code", align: "left", editable: false, kind: "text" },
  { key: "name", label: "Name", align: "left", editable: true, kind: "text" },
  // Color — IM_ReceiptItem.ColorCardId, the exact same field/master Purchase Order's own line
  // grid already uses for its "Colour" column (see purchase-order-line-grid.tsx's own "color"
  // cell). Already round-tripped through buildDto/fromApiRow; this is the missing UI column.
  { key: "color", label: "Color", align: "left", editable: true, kind: "text" },
  // Stock On Hand / Last Purchase Price — special-cased in render (like Item Id above): read
  // live off row.stockOnHand/row.lastPurchasePrice, not extra[dataKey] — neither is a real
  // IM_ReceiptItem column, both are derived server-side from real transaction history by the
  // same inventoryCards.list() call Code/Name already use to resolve, so there's nothing in
  // `extra` for them to read.
  ro("stockOnHand", "Stock On Hand", "number"),
  ro("lastPurchasePrice", "Last Purchase Price", "number"),
  { key: "specialCode", label: "Special Code", align: "left", editable: true, kind: "text" },
  { key: "explanation", label: "Explanation", align: "left", editable: true, kind: "text" },
  ro("partyNo", "Party (Lot No)", "text", "partyNo"),
  // The line's GL account: IM_ReceiptItem.GLAccountId -> GL_Account. Account Code is picked per
  // line from the Chart of Accounts (typeahead "Code — Name", or the search icon); Account Name
  // follows the pick. Both render from LineRow.glAccount* (special-cased below).
  { key: "accountCode", label: "Account Code", align: "left", editable: true, kind: "text" },
  ro("accountName", "Account Name", "text", "glAccountName"),
  ro("hsCode", "HS Code", "text"),
  ro("hsDescription", "HS Description", "text"),
  ro("c", "C", "text"),
  ro("lotCode", "Lot Code", "text"),
  ro("assortmentExplanation", "Assortment Explanation", "text"),
  ro("lotQuantity", "Lot Quantity", "number", "lotQuantity"),
  // Variant1 — IM_ReceiptItemVariant/IM_ItemVariant/IM_VariantItem, the existing Variant
  // breakdown relationship (see the "Variant1" cell render below); the missing UI column, same
  // status "color" was in before this pass. Variant2-5 and Variant1-5 Name stay read-only
  // placeholders (ro()) — out of scope, unchanged.
  { key: "variant1", label: "Variant1", align: "left", editable: true, kind: "text" },
  ro("variant2", "Variant2", "text"),
  ro("variant3", "Variant3", "text"),
  ro("variant4", "Variant4", "text"),
  ro("variant5", "Variant5", "text"),
  ro("variant1Name", "Variant1 Name", "text"),
  ro("variant2Name", "Variant2 Name", "text"),
  ro("variant3Name", "Variant3 Name", "text"),
  ro("variant4Name", "Variant4 Name", "text"),
  ro("variant5Name", "Variant5 Name", "text"),
  ro("employeeCode", "Employee Code", "text"),
  ro("employeeName", "Employee Name", "text"),
  ro("projectCode", "Project Code", "text"),
  ro("projectName", "Project Name", "text"),
  ro("costCenterCode", "Cost Center Code", "text"),
  ro("costCenterName", "Cost Center Name", "text"),
  ro("machineCode", "Machine Code", "text"),
  ro("machineName", "Machine Name", "text"),
  ro("labColorCode", "Laboratory Color Code", "text"),
  ro("labColorName", "Laboratory Color Name", "text"),
  ro("rawWidth", "Raw Width", "number", "rawWidth"),
  ro("rawWeight", "Raw Weight", "number", "rawWeight"),
  ro("dyeWidth", "Dye Width", "number", "dyeWidth"),
  ro("dyeWeight", "Dye Weight", "number", "dyeWeight"),
  ro("fine", "Fine", "number", "fine"),
  ro("pus", "Pus", "number", "pus"),
  ro("fabricProductionType", "Fabric Production Type", "number", "fabricProductionMethod"),
  { key: "grossQuantity", label: "Gross Quantity", align: "right", editable: true, kind: "number" },
  { key: "quantity", label: "Quantity", align: "right", editable: true, kind: "number" },
  ro("quantity2", "2.Quantity", "number", "quantity2"),
  ro("quantity3", "3.Quantity", "number", "quantity3"),
  ro("grossQuantity2", "Gross 2.Quantity", "number", "grossQuantity2"),
  ro("grossQuantity3", "Gross 3.Quantity", "number", "grossQuantity3"),
  { key: "unit", label: "Unit", align: "left", editable: true, kind: "text" },
  ro("wastagePct", "Wastage%", "number"),
  ro("calcAdditionalTaxAmount", "Calculated Additional Tax Amount", "number"),
  ro("calcAdditionalTaxForexAmount", "Calculated Additional Tax Forex Amount", "number"),
  ro("rate", "Rate", "number", "materialPrice"),
  ro("inventoryCostPrice", "Inventory Cost Price", "number", "costPrice"),
  { key: "price", label: "Price", align: "right", editable: true, kind: "number" },
  { key: "forex", label: "Forex", align: "left", editable: true, kind: "text" },
  ro("forexRate", "Forex Rate", "number", "forexRate"),
  ro("forexPrice", "Forex Price", "number", "forexUnitPrice"),
  { key: "vatIE", label: "VAT (I/E)", align: "left", editable: true, kind: "vatie" },
  { key: "vatPct", label: "VAT %", align: "right", editable: true, kind: "number" },
  ro("withholdingType", "Withholding Type", "number", "withholdingTypeId"),
  ro("withholdingExplanation", "Withholding Explanation", "text"),
  ro("withholdingFactor", "Withholding Factor", "number", "withholdingFactor"),
  ro("withholdingDivisor", "Withholding Divisor", "number", "withholdingDivisor"),
  ro("certificationCode", "Certification Code", "text"),
  ro("certificationName", "Certification Name", "text"),
  ro("exciseTaxCode", "Excise Tax Code", "text"),
  ro("exciseTaxExplanation", "Excise Tax Explanation", "text"),
  ro("price2", "2.Price", "number", "unitPrice2"),
  ro("price3", "3.Price", "number", "unitPrice3"),
  ro("forexPrice2", "Forex 2.Price", "number", "forexUnitPrice2"),
  ro("forexPrice3", "Forex 3.Price", "number", "forexUnitPrice3"),
  ro("extAddedToVatBase", "EXT Will be Added To VAT Base", "boolean", "addToVatBase"),
  ro("extPct", "EXT %", "number", "exciseTaxRate"),
  ro("extAmount", "EXT Amount", "number", "exciseTaxAmount"),
  ro("itemAmount", "Item Amount", "number", "itemTotal"),
  ro("discountAmount", "Discount Amount", "number", "discountAmount"),
  ro("expenseAmount", "Expense Amount", "number", "expenseAmount"),
  ro("vatAmount", "VAT Amount", "number", "vatAmount"),
  ro("vatBase", "VAT Base", "number", "vatBaseAmount"),
  ro("withholdingAmount1", "Withholding Amount-1", "number", "withholdingAmount1"),
  ro("withholdingAmount2", "Withholding Amount-2", "number", "withholdingAmount2"),
  ro("itemNetTotal", "Item Net Total", "number", "netItemTotal"),
  ro("netQuantity", "Net Quantity", "number", "netQuantity"),
  ro("mainUnit", "Main Unit", "text"),
  ro("netPrice", "Net Price", "number", "netUnitPrice"),
  ro("forexNetPrice", "Forex Net Price", "number", "netUnitPriceForex"),
  ro("itemForexAmount", "Item Forex Amount", "number", "itemTotalForex"),
  ro("forexDiscountAmount", "Forex Discount Amount", "number", "discountsTotalForex"),
  ro("forexExpenseAmount", "Forex Expense Amount", "number", "expensesTotalForex"),
  ro("forexVatAmount", "Forex VAT Amount", "number", "vatAmountForex"),
  ro("forexVatBase", "Forex VAT Base", "number", "vatBaseAmountForex"),
  ro("forexWithholdingAmount1", "Forex Withholding Amount-1", "number", "withholdingAmount1Forex"),
  ro("forexWithholdingAmount2", "Forex Withholding Amount-2", "number", "withholdingAmount2Forex"),
  ro("netItemForexAmount", "Net Item Forex Amount", "number", "netItemTotalForex"),
  ro("closed", "Closed", "boolean", "isClosed"),
  ro("qcApproved", "QC Approved", "boolean", "isQCApproved"),
  ro("usedQuantity", "Used Quantity", "number", "usedQuantity"),
  ro("returnQuantity", "Return Quantity", "number", "returnedQuantity"),
  ro("nonAllocatableQuantity", "NonAllocatable Quantity", "number", "noneAllocatableQuantity"),
  ro("reservedQuantity", "Reserved Quantity", "number"),
  ro("checked", "Checked", "boolean", "isChecked"),
  ro("taxExempt", "Tax Exempt", "boolean", "isTaxExempted"),
  ro("customerOrderNo", "Customer Order No", "text", "customerOrderNo"),
  ro("packageQuantity", "Package (Roll) Quantity", "number", "packageQuantity"),
  ro("packageNo", "Package No", "number", "packageNo"),
  ro("packageCode", "Package Code", "text"),
  ro("manProductCode", "Man.Product Code", "text"),
  // No IM_ReceiptItem column backs this (always "—"); hidden by default (LEGACY_HIDDEN_COLS), and
  // labelled apart from the real Manufacturing Order column below.
  ro("legacyManufacturingOrder", "Manufacturing Order (no data)", "text"),
  // Manufacturing Order — the legacy free-text reference IM_ReceiptItem.ManufacturingOrderNo,
  // shown read-only exactly as stored. Independent of the Work Order link next to it: this screen
  // never sends it (buildDto has no such field), so picking or clearing a Work Order leaves it as
  // is. Original "manufacturingOrderNo" key, so saved layouts keep their own setting for it.
  ro("manufacturingOrderNo", "Manufacturing Order", "text", "manufacturingOrderNo"),
  // Work Order — the line's real order link, IM_ReceiptItem.WorkOrderReceiptItemId (see
  // LineRow.workOrderReceiptItemId), picked through the Work Orders List popup
  // (WorkOrdersLookupDialog) Purchase Order's grid also uses. Special-cased in render: shows LineRow.workOrderNo (display text,
  // set on pick/prefill/import or resolved server-side on load), never the raw line id. Keeps the
  // old "workOrderNo" key so saved layouts keep this column's position and width.
  { key: "workOrderNo", label: "Work Order", align: "left", editable: true, kind: "text" },
  ro("workOrderCertification", "Work Order Certification", "text"),
  ro("vatReportGroupingField1", "VAT Report Grouping Field-1", "text", "vatListGField01"),
  ro("vatReportGroupingField2", "VAT Report Grouping Field-2", "text", "vatListGField02"),
  ro("routeExplanation", "Route Explanation", "text"),
  ro("routeProcesses", "Route Processes", "text"),
  ro("ipac", "IPAC", "number", "eximIpacItemId"),
  ro("ipacNo", "IPAC No", "number"),
  ro("ipacDocumentNo", "IPAC Document No", "text", "eximIpacItemDocumentNo"),
  ro("remarks", "Remarks", "text", "uD_Expfield"),
  ro("shippingMarks", "Shipping Marks", "text", "uD_ShippingMarks"),
  // PO No — Pending Orders import (Purchase Receipt -> Current Account -> right-click ->
  // Pending Orders). Special-cased in render like itemId/stockOnHand above (reads the
  // dedicated LineRow.poReceiptNo field, not extra[dataKey]) since it's resolved via a
  // separate join in inventory-receipt.service.ts's listItems(), not a plain IM_ReceiptItem
  // column.
  ro("poNo", "PO No", "text"),
];
const COLUMN_BY_KEY = new Map(COLUMNS.map((c) => [c.key, c]));

// Grid-level User Defined Fields ("InventoryReceiptLine" — this grid for every receipt type,
// hooks/use-grid-udf.ts) join the column set as `udf:<code>` columns: reorderable, hideable and
// resizable like any other, outside the arrow-key cell cursor (their cells carry their own editor).
type GridKey = ColKey | UdfColumnKey;
type DisplayColumn = Omit<ColumnDef, "key"> & { key: GridKey };

// Type/Code/Name are permanently first and unhideable — same rule as Purchase Order's own
// FIXED_COLS (purchase-order-line-grid.tsx), applied here to the same three columns.
const FIXED_COLS: ColKey[] = ["type", "code", "name"];

// The data-less Manufacturing Order placeholder: hidden by default, for existing saved layouts too
// (useGridColumns hideNewDefaultHiddenColumns), still available through Manage Columns.
const LEGACY_HIDDEN_COLS: ColKey[] = ["legacyManufacturingOrder"];

// Column resize/reorder/hide/persist mechanics now live in the shared useGridColumns hook
// (hooks/use-grid-columns.ts). storageKey "irLineGrid" below reproduces the exact
// tablePreferences keys already saved for existing users (irLineGridColumnOrder /
// irLineGridHiddenColumns) so no layout is orphaned.

const DEFAULT_WIDTHS: Record<ColKey, number> = Object.fromEntries(
  COLUMNS.map((c) => {
    // Shared columns follow purchase-order-line-grid.tsx's own DEFAULT_WIDTHS (Type/Code/Name/
    // Gross Quantity/Color/Rate; its Manufacturing Order lookup cell's 180 for the two order
    // columns, whose Work Order cell carries a search icon and a clear button).
    const overrides: Partial<Record<ColKey, number>> = {
      type: 116, code: 148, name: 280, explanation: 200, specialCode: 130,
      quantity: 100, unit: 90, price: 110, forex: 100, itemOrderNo: 96, itemId: 96,
      grossQuantity: 120, color: 120, rate: 100, manufacturingOrderNo: 180, workOrderNo: 180,
    };
    return [c.key, overrides[c.key] ?? (c.align === "right" ? 110 : 150)];
  }),
) as Record<ColKey, number>;

// Resize floor — same idea as purchase-order-line-grid.tsx's own MIN_WIDTHS: a flat
// numeric-narrow/text-roomy default for the catalog's ~100 mostly-generic columns, with a
// handful of overrides for the columns that actually get typed into or carry long labels.
const MIN_WIDTHS: Record<ColKey, number> = Object.fromEntries(
  COLUMNS.map((c) => {
    // Also enforced over saved widths (useGridColumns clamps restored widths to minWidth), so a
    // layout saved when Work Order was a narrow text column still fits its lookup cell.
    const overrides: Partial<Record<ColKey, number>> = {
      type: 96, code: 104, name: 150, explanation: 130, specialCode: 100,
      quantity: 82, unit: 70, price: 90, forex: 76, itemOrderNo: 80, itemId: 80,
      grossQuantity: 96, color: 90, rate: 80, manufacturingOrderNo: 150, workOrderNo: 150,
    };
    return [c.key, overrides[c.key] ?? (c.align === "right" ? 70 : 90)];
  }),
) as Record<ColKey, number>;

const ROW_H = "h-12";
const HEADER_H = "h-11";
const CELL_PAD = "px-3.5";
const CELL_BORDER = "border-r border-b border-border";
const FIRST_COL_BORDER = "border-l border-border";
const EDITOR_CONTROL = "h-full! w-full min-w-0 rounded-none border-0 bg-background px-3.5 text-[13px] font-medium shadow-none focus-visible:ring-0";
const EDITOR_WRAP = "flex h-12 items-stretch";

// GL account picker helpers (Account Code cell).
const CHART_OF_ACCOUNTS_PATH = "/finance-erp/general-ledger/chart-of-accounts";
type GlOption = { id: number; code: string; name: string };
const glLabel = (g: { code?: string | null; name?: string | null }) => (g.code ? `${g.code} — ${g.name ?? ""}` : g.name ?? "");
const DEL_W = 64;

// Same "no lookup/enum table for item type" situation as Purchase Order's own grid — Inventory
// only, matching the reference screenshot (no Service/Fixed Asset rows shown there).
const TYPE_OPTIONS = [{ value: "inventory", label: "Inventory" }];

const uid = () => Math.random().toString(36).slice(2, 10);
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fmtCell = (v: string) => (v === "" || v == null ? "—" : num(v).toLocaleString(undefined, { maximumFractionDigits: 4 }));
// Display for a COMPUTED numeric row field (itemTotal/netItemTotal) — same convention as
// purchase-order-line-grid.tsx's own fmt2 for its Price/Item Amount cells: always 2 decimals,
// "0.00" for null rather than an em dash (a computed total is never "not yet typed into").
const fmt2 = (n: number | null) => (n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Formatting for the read-only catalog columns — reads straight off LineRow.extra (the raw,
// unmodified API row for this line; see fromApiRow below). Never fabricates a value: a
// dataKey-less column, or one whose value is null/undefined/empty on this row, always renders
// "—", exactly as the spec requires.
const fmtBool = (v: any) => (v === 1 || v === true ? "Yes" : v === 0 || v === false ? "No" : "—");
const fmtVatIE = (v: any) => (v === 1 ? "Inclusive" : v === 0 ? "Exclusive" : "—");
const fmtText = (v: any) => (v === null || v === undefined || v === "" ? "—" : String(v));
const fmtNum = (v: any) => (v === null || v === undefined || v === "" ? "—" : num(v).toLocaleString(undefined, { maximumFractionDigits: 4 }));
const extraValue = (col: ColumnDef, extra: Record<string, any>): string => {
  if (!col.dataKey) return "—";
  const v = extra[col.dataKey];
  if (col.kind === "number") return fmtNum(v);
  if (col.kind === "boolean") return fmtBool(v);
  if (col.kind === "vatie") return fmtVatIE(v);
  return fmtText(v);
};

interface LineRow {
  clientId: string;
  __rowId: number | null;
  inventoryId: number | null;
  code: string;
  name: string;
  // Live-only, never persisted — see the stockOnHand/lastPurchasePrice ColumnDef comment above.
  stockOnHand: number | null;
  lastPurchasePrice: number | null;
  explanation: string;
  specialCode: string;
  quantity: string;
  unitId: number | null;
  unit: string;
  price: string;
  forexId: number | null;
  forexCode: string;
  // Gross Weight (Gross Quantity) — plain editable numeric, same "" default and string-typed
  // controlled-input convention as Quantity/Price above. Not part of the VAT/total calc chain.
  grossQuantity: string;
  // VAT — same shape as purchase-order-line-grid.tsx's own vatIncluded/vatRate: vatIncluded is
  // 0|1 (Exclusive/Inclusive), vatRate is the editable percentage. Both feed recalc() below.
  vatIncluded: 0 | 1;
  vatRate: string;
  // Computed, mirroring PO's own price/lineAmount: itemTotal = Quantity x Price, netItemTotal =
  // Inclusive ? itemTotal : itemTotal + VAT. Never directly edited — recalc() is the only writer.
  itemTotal: number | null;
  netItemTotal: number | null;
  // Pending Orders import — the originating Purchase Order line this receipt line was created
  // from (IM_ReceiptItem.OrderReceiptItemId, a real pre-existing FK — see
  // inventory-receipt.service.ts). Persisted via buildDto. poReceiptNo is display-only (the
  // PO's own ReceiptNo, resolved server-side on load or set locally at import time), same
  // "live-only, never persisted" treatment as stockOnHand/lastPurchasePrice above.
  orderReceiptItemId: number | null;
  poReceiptNo: string;
  // Related Receipt import — the originating receipt line (Receipt Type 2 or 11 — see
  // receipt-types.config.ts's RELATED_IMPORT_SOURCE_TYPES) this line was imported from
  // (IM_ReceiptItem.PurchaseReceiptItemId, the same self-reference column assertReturnQty()
  // already enforces for Purchase Return — see inventory-receipt.service.ts). Mutually exclusive
  // with orderReceiptItemId in practice (a line is either Pending-Orders-imported or
  // Related-Receipt-imported, never both), but kept as its own field rather than overloading
  // orderReceiptItemId since they're genuinely different source relationships/columns.
  // sourceReceiptNo/sourceReceiptType are display-only (resolved server-side on load, same
  // "live-only, never persisted" treatment as poReceiptNo above).
  purchaseReceiptItemId: number | null;
  sourceReceiptNo: string;
  sourceReceiptType: number | null;
  // Colour — IM_ReceiptItem.ColorCardId (ColorCard.id, text), the exact same field/master
  // Purchase Order's own line grid already uses for its "Colour" column. Populated today only
  // via Pending Orders import (carried straight across from the source PO line); persisted
  // through buildDto like every other real column here.
  colorCardId: string | null;
  // Display text for colorCardId — resolved client-side from colorOptions, never itself sent
  // through buildDto (colorCardId is the single source of truth), same convention as PO's own
  // LineRow.color.
  color: string;
  // Work Order relationship — IM_ReceiptItem.WorkOrderReceiptItemId, a real, pre-existing FK to
  // MA_WorkOrderItem (confirmed via inventory-receipt.service.ts's own ITEM_COLUMNS; already
  // read by fabric-planning.service.ts's own aggregateReceipts join — this is the SAME column
  // Planning's own Transaction Details depends on to find a receipt line at all). Populated from
  // the Planning menu's own prefill (Fabric/Yarn/Trim Planning -> Subcontractor Transactions ->
  // ... -> Send/Receive/Return) by resolving the target Work Order's own real "primary" Style
  // Info line (work-order.service.ts's listItems()[0] — the same primary-line convention
  // fabric-yarn-requirements.service.ts's own getManufacturingQuantityTotals already uses), never
  // a fabricated id. `workOrderNo` is the paired display-only text (never itself sent through
  // buildDto — same "live-only" treatment as poReceiptNo above): set immediately from the
  // Planning row's own already-real PlanningPrefillLine.workOrderNo for a fresh prefilled line,
  // or resolved server-side (inventory-receipt.service.ts's listItems(), mirroring its own
  // existing orderReceiptNo follow-up query) once a line is actually saved and reloaded.
  workOrderReceiptItemId: number | null;
  workOrderNo: string;
  // GL account — IM_ReceiptItem.GLAccountId (FK -> GL_Account.RecId), picked per line in the
  // Account Code cell (Chart of Accounts). glAccountId is what is saved; code/name are display
  // only, resolved by the server (inventory-receipt.service.ts attachGlAccounts) or the pick.
  glAccountId: number | null;
  glAccountCode: string;
  glAccountName: string;
  // Variant breakdown rows copied from the source PO line at import time, not yet created on
  // the server (createItemVariant needs this line's own real __rowId, which only exists after
  // this line itself is persisted — see persistRow/commitDrafts). Cleared once created; never
  // sent through buildDto, never itself a persisted column.
  pendingVariants: { inventoryVariantId: number; quantity: number; netUnitPrice: number | null; orderReceiptItemVariantId: number }[];
  // Variant1 cell — this line's OWN already-persisted IM_ReceiptItemVariant rows (from
  // listItems()'s existing "Variant breakdown read-back" query, r.variants; see load() below),
  // and the resolved display name for the first one (via itemVariantOptionsByInventoryId).
  // 0 rows = no Variant1 selected yet; 1 row = the simple, inline-editable case this cell
  // supports; >1 rows = a genuine multi-variant breakdown (built via the existing dedicated
  // dialog elsewhere) that this single-value cell deliberately shows read-only/disabled rather
  // than collapsing.
  variantLines: any[];
  variant1Name: string;
  // The raw API row this line was hydrated from (or {} for a not-yet-saved row) — every
  // read-only catalog column's dataKey is looked up in here, never a separately maintained
  // field, so there's exactly one place a saved line's extra data lives.
  extra: Record<string, any>;
}

const emptyLine = (): LineRow => ({
  clientId: uid(), __rowId: null, inventoryId: null, code: "", name: "",
  stockOnHand: null, lastPurchasePrice: null, explanation: "",
  specialCode: "", quantity: "", unitId: null, unit: "", price: "", forexId: null, forexCode: "",
  grossQuantity: "", vatIncluded: 0, vatRate: "", itemTotal: null, netItemTotal: null,
  orderReceiptItemId: null, poReceiptNo: "",
  purchaseReceiptItemId: null, sourceReceiptNo: "", sourceReceiptType: null,
  colorCardId: null, color: "", pendingVariants: [],
  workOrderReceiptItemId: null, workOrderNo: "",
  glAccountId: null, glAccountCode: "", glAccountName: "",
  variantLines: [], variant1Name: "",
  extra: {},
});

// Quantity x Price -> itemTotal -> VAT -> netItemTotal, the same calc chain as Purchase Order's
// own recalc() (purchase-order-line-grid.tsx), renamed to this grid's own field names (Price
// here is PO's Rate; there is no separate computed "Price" column on this grid).
function recalc(row: LineRow): LineRow {
  // effectiveQuantity = GrossQuantity > 0 ? GrossQuantity : Quantity — Gross Weight now drives
  // the total when set, instead of being captured-but-ignored.
  const effectiveQuantity = num(row.grossQuantity) > 0 ? num(row.grossQuantity) : num(row.quantity);
  const itemTotal = effectiveQuantity * num(row.price);
  const vatAmount = itemTotal * (num(row.vatRate) / 100);
  const netItemTotal = row.vatIncluded ? itemTotal : itemTotal + vatAmount;
  return { ...row, itemTotal, netItemTotal };
}

// A Planning row's real, already-resolved context (see lib/legacy-erp/planning-prefill.ts),
// mapped onto this grid's OWN real LineRow fields — inventoryId/code/name/quantity/unitId/unit/
// colorCardId/color are the exact same fields a manually looked-up item already sets (see
// selectItemOnRow below), never a parallel/invented set. `price` is deliberately left blank (a
// Planning row has a Requirement quantity, never a receipt price — inventing one would be a real
// fabrication).
//
// Work Order — workOrderNo is set immediately (display-only, already-real text straight off the
// Planning row, same as code/name/unit above). The real persisted FK, workOrderReceiptItemId
// (IM_ReceiptItem.WorkOrderReceiptItemId -> MA_WorkOrderItem), is deliberately left null HERE:
// PlanningPrefillLine only carries workOrderId (MA_WorkOrder.RecId, the HEADER), and this column
// needs a specific MA_WorkOrderItem LINE id, which this synchronous mapping function has no way
// to resolve. `p.workOrderId` is stashed on `extra` (this row's own scratch bag, same field every
// hydrate* function already reads/writes) purely so the async resolvePrefillWorkOrderLinks effect
// below can find it after mount — never sent through buildDto itself, same "internal-only,
// never persisted" convention as every other extra.* value.
const lineFromPrefill = (p: PlanningPrefillLine): LineRow =>
  recalc({
    ...emptyLine(),
    inventoryId: p.inventoryId, code: p.code ?? "", name: p.name ?? "",
    quantity: p.quantity ? String(p.quantity) : "",
    unitId: p.unitId, unit: p.unit ?? "",
    colorCardId: p.colorCardId, color: p.color ?? "",
    workOrderNo: p.workOrderNo ?? "",
    extra: { __prefillWorkOrderId: p.workOrderId ?? null },
  });

const isBlankLine = (row: LineRow) => !row.inventoryId && !row.code.trim();

/** The subset of legacyErpApi.inventoryReceipts this grid needs — legacyErpApi.receipts(type)
 *  (Receipt Screen Replication's generic client) satisfies this shape as-is. Variant methods are
 *  optional only so a hypothetical future caller that never wires them still type-checks; both
 *  real implementations (inventoryReceipts, receipts(type)) provide them. */
export interface InventoryReceiptItemsApi {
  listItems: (id: number) => Promise<any>;
  createItem: (id: number, d: any) => Promise<any>;
  updateItem: (id: number, itemId: number, d: any) => Promise<any>;
  removeItem: (id: number, itemId: number) => Promise<any>;
  itemVariantOptions?: (inventoryId: number) => Promise<any>;
  listItemVariants?: (id: number, itemId: number) => Promise<any>;
  createItemVariant?: (id: number, itemId: number, d: any) => Promise<any>;
  updateItemVariant?: (id: number, itemId: number, variantLineId: number, d: any) => Promise<any>;
  removeItemVariant?: (id: number, itemId: number, variantLineId: number) => Promise<any>;
}

interface Props {
  inventoryReceiptId: number | null;
  readOnly?: boolean;
  /** Why the lines are read-only (e.g. "Receipt IR-29 is approved — …"): shown when an editable
   *  column's cell is clicked / Enter / F2 on a read-only grid, instead of nothing happening. */
  readOnlyReason?: string;
  /** Line-values-only mode (an invoice editing its own line values, invoice-line.service.ts): only
   *  these columns can be edited; rows can't be added or deleted and the item / Work Order pickers are
   *  off. Clicking any other editable column says why (lockedColumnReason). */
  editableColumns?: ColKey[];
  lockedColumnReason?: string;
  /** Which receipt type's API this instance reads/writes through — defaults to Purchase
   *  Receipt's own client, unchanged for every existing caller that doesn't pass this. */
  api?: InventoryReceiptItemsApi;
  /** Real, already-resolved Planning row context (see lib/legacy-erp/planning-prefill.ts) to seed
   *  this grid's starting rows with, instead of the usual single blank row — ONLY consulted on a
   *  brand-new/not-yet-saved receipt (inventoryReceiptId null); an existing receipt always loads
   *  its own real persisted lines via listItems() as before. Omitted (every existing caller), the
   *  grid behaves byte-for-byte as before: one blank starter row. */
  initialLines?: PlanningPrefillLine[];
  /** Whether any grid UDF value has been edited and not saved yet (feeds the screen's dirty state). */
  onUdfDirtyChange?: (dirty: boolean) => void;
  /** Optional (Receipt Invoice screens): the document totals (lib/legacy-erp/receipt-totals.ts)
   *  over this grid's lines whenever they change. Not passed by the Inventory Receipt screen. */
  onTotalsChange?: (totals: ReceiptTotals, selected: { stockOnHand: number | null; unit: string } | null) => void;
  /** Optional (Receipt Invoice screens, which show their own totals area): hide this grid's own
   *  footer. Default false — the Inventory Receipt screen keeps its footer. */
  hideFooter?: boolean;
  /** Optional (Receipt Invoice screens): their own column layout — a separate saved-preferences key
   *  and default order; columns not listed start hidden (still available in Manage Columns).
   *  Omitted (the Inventory Receipt screen), the grid's own layout and "irLineGrid" key are used. */
  columnLayout?: { storageKey: string; order: ColKey[] };
  /** Optional: CSS max-height of the grid's own scroll area (the single element that scrolls both
   *  ways under the sticky column headers). Default 520px (the Inventory Receipt screen). Receipt
   *  Invoice screens size it to the visible content pane instead, so every row scrolls inside the
   *  grid with the headers in view, rather than the page scrolling the headers away. */
  scrollMaxHeight?: string;
  /** Company default VAT (GL_VatAccountSetting, VAT Accounts dialog) for NEW MANUALLY ENTERED lines
   *  only — the blank row(s) the user types into. Never applied to imported / copied / Planning lines
   *  (they start from emptyLine()) or to saved lines. Passed only by screens whose receipt type takes
   *  defaults; omitted / null = today's behaviour (Exclusive, no rate). */
  vatDefaults?: { rate: string | null; mode: 0 | 1 | null } | null;
}

// A Work Order header (MA_WorkOrder) -> the link a receipt line stores: its CURRENT live line
// (IM_ReceiptItem.WorkOrderReceiptItemId -> MA_WorkOrderItem) plus its WorkOrderNo for display.
// Same "primary line" convention the Planning prefill effect below resolves with (listItems()
// returns only non-deleted lines, ordered by ItemOrderNo/RecId). null = no live line to link.
async function resolveWorkOrderLink(workOrderId: number, knownWorkOrderNo?: string): Promise<{ workOrderReceiptItemId: number; workOrderNo: string } | null> {
  const [items, header]: any[] = await Promise.all([
    legacyErpApi.workOrders.listItems(workOrderId),
    knownWorkOrderNo ? Promise.resolve(null) : legacyErpApi.workOrders.get(workOrderId),
  ]);
  const lineId = Array.isArray(items) && items.length ? Number(items[0].id) : null;
  if (lineId == null) return null;
  return { workOrderReceiptItemId: lineId, workOrderNo: knownWorkOrderNo ?? header?.workOrderNo ?? "" };
}

export interface ImportedPendingLine {
  inventoryId: number; code: string; name: string; quantity: number;
  unitId: number | null; unit: string; unitPrice: number | null; orderReceiptItemId: number; poReceiptNo: string;
  colorCardId: string | null;
  /** The source order line's own Work Order (IM_OrderReceiptItem.ManufacturingOrderId -> MA_WorkOrder), if any. */
  manufacturingOrderId: number | null;
  variants: { inventoryVariantId: number; quantity: number; netUnitPrice: number | null; orderReceiptItemVariantId: number }[];
}

// Related Receipt import (Current-Account-aware) — same shape as ImportedPendingLine, sourced
// from a Receipt Type 2/11 line instead of a Purchase Order line. No variants: no equivalent
// IM_ReceiptItemVariant->IM_ReceiptItemVariant traceability column exists (only Order->Receipt
// variant linking is wired — see inventory-receipt.service.ts's ITEM_VARIANT_COLUMNS).
export interface ImportedRelatedLine {
  inventoryId: number; code: string; name: string; quantity: number;
  unitId: number | null; unit: string; unitPrice: number | null;
  purchaseReceiptItemId: number; sourceReceiptNo: string;
  colorCardId: string | null;
}

export interface InventoryReceiptLineGridHandle {
  commitDrafts: (newInventoryReceiptId: number) => Promise<void>;
  /** Pending Orders import — appends the given lines (replacing the trailing blank placeholder).
   *  Reuses the exact same draft-vs-persisted branching persistRow/commitDrafts already have:
   *  on an already-saved receipt these persist immediately; on a new/unsaved one they become
   *  ordinary drafts that the existing commitDrafts() creates for real on Save. */
  importLines: (lines: ImportedPendingLine[]) => Promise<void>;
  /** PO line ids already present on this grid (persisted or still-draft) — lets the Pending
   *  Orders dialog exclude lines already imported, even before the receipt is saved. */
  getImportedOrderReceiptItemIds: () => number[];
  /** Related Receipt import — same append/persist behavior as importLines above, for lines
   *  sourced from a Receipt Type 2/11 line instead of a Purchase Order line. */
  importRelatedLines: (lines: ImportedRelatedLine[]) => void;
  /** purchaseReceiptItemIds already present on this grid — lets the Related Receipt dialog
   *  exclude already-imported source lines, same role as getImportedOrderReceiptItemIds. */
  getImportedPurchaseReceiptItemIds: () => number[];
  /** Current Account change handling — invalidates every Related-Receipt-imported line (they
   *  were sourced under the OLD Current Account and are no longer guaranteed eligible under the
   *  new one). Unsaved draft lines are removed outright (nothing lost — never persisted); an
   *  already-persisted line has its stale purchaseReceiptItemId link cleared instead of the line
   *  itself being deleted, so the user's entered item/quantity isn't silently destroyed — it
   *  just becomes an ordinary manually-entered line. Returns counts for the caller's toast. */
  clearRelatedImportedLines: () => Promise<{ removedDrafts: number; detachedLines: number }>;
  /** Grid UDF Required check over the saved lines — call before the document's Save writes anything. */
  validateUdf: () => boolean;
  /** Stores the grid UDF values of every saved line — part of the document's Save. */
  saveUdf: (inventoryReceiptId: number) => Promise<boolean>;
  /** Saved receipt: writes the lines not saved yet (e.g. a Copy Line not edited since) — part of Save. */
  savePending: () => Promise<void>;
}

export const InventoryReceiptLineGrid = forwardRef<InventoryReceiptLineGridHandle, Props>(function InventoryReceiptLineGrid(
  { inventoryReceiptId, readOnly = false, readOnlyReason, editableColumns, lockedColumnReason, api = legacyErpApi.inventoryReceipts, initialLines, onUdfDirtyChange, onTotalsChange, hideFooter = false, columnLayout, scrollMaxHeight = "520px", vatDefaults },
  ref,
) {
  // A new MANUALLY entered line: the empty line plus the company default VAT, when one is set (see
  // the vatDefaults prop). Imports keep spreading emptyLine() so they never pick up the default.
  const vatDefaultsRef = useRef(vatDefaults ?? null);
  vatDefaultsRef.current = vatDefaults ?? null;
  const manualLine = useCallback((): LineRow => {
    const d = vatDefaultsRef.current;
    const line = emptyLine();
    return d && (d.rate != null || d.mode != null) ? { ...line, vatIncluded: d.mode === 1 ? 1 : 0, vatRate: d.rate ?? "" } : line;
  }, []);
  // Posting precision for the calculated VAT (Decimal Parameters "amount", else 4 — the server's).
  const amountDecimals = useDecimalParametersStore((s) => s.config.decimals.amount) ?? POSTING_DEFAULT_DECIMALS;
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const udf = useGridUdf({ grid: "InventoryReceiptLine", parentId: inventoryReceiptId });
  useEffect(() => { onUdfDirtyChange?.(udf.dirty); }, [udf.dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  // Generate Serial Cards — opened from this grid's own right-click menu (see getLineRowActions
  // below); a modal, not a navigation, so it's local dialog state rather than a route. The dialog
  // now stays open after Produce and shows the generated rows inline (full ERP entry-screen
  // pattern) — navigating to the dedicated, permanent Serial Cards SCREEN (real workspace tab at
  // /legacy-erp/serial-cards, scoped via `?receiptItemId=&receiptId=`) is the dialog's
  // own "List" button now, not an automatic hand-off on Produce. "View Serial Cards" (a separate
  // context action, below) still jumps straight to that screen without opening the dialog at all.
  const [serialCardsItemId, setSerialCardsItemId] = useState<number | null>(null);
  const openSerialCardsScreen = (itemId: number) => {
    if (!inventoryReceiptId) return;
    navigateOrOpenTab(router, `/legacy-erp/serial-cards?receiptItemId=${itemId}&receiptId=${inventoryReceiptId}`);
  };
  // `initialLines` (real Planning row context, see its own Props comment) seeds one real row per
  // entry instead of the usual single blank one; ignored once `inventoryReceiptId` is set (an
  // existing receipt's own load effect below replaces `rows` with its real persisted lines
  // regardless).
  const [rows, setRows] = useState<LineRow[]>(() => (initialLines?.length ? initialLines.map(lineFromPrefill) : [manualLine()]));
  // The company default can load after the starter row exists: give it to blank, unsaved rows whose
  // VAT nobody has touched yet (never to a saved, imported or already-typed line).
  useEffect(() => {
    if (!vatDefaults || (vatDefaults.rate == null && vatDefaults.mode == null) || readOnly || editableColumns) return;
    setRows((prev) => prev.map((r) => (r.__rowId == null && isBlankLine(r) && r.vatRate === "" && r.vatIncluded === 0 && !r.orderReceiptItemId && !r.purchaseReceiptItemId
      ? { ...r, vatIncluded: vatDefaults.mode === 1 ? 1 : 0, vatRate: vatDefaults.rate ?? "" } : r)));
  }, [vatDefaults?.rate, vatDefaults?.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  // Safety net for `initialLines` arriving a render or two AFTER this component's own first mount
  // — see purchase-order-line-grid.tsx's own identical effect for why. Only fires while `rows` is
  // STILL exactly the untouched single blank starter row, and only for a genuinely new/unsaved
  // receipt.
  useEffect(() => {
    if (inventoryReceiptId != null || !initialLines?.length) return;
    setRows((prev) => (prev.length === 1 && isBlankLine(prev[0]) ? initialLines.map(lineFromPrefill) : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLines, inventoryReceiptId]);
  // Resolves the real, persisted Work Order relationship for every Planning-prefilled row
  // (lineFromPrefill's own `extra.__prefillWorkOrderId` stash — see that function's own comment)
  // into IM_ReceiptItem.WorkOrderReceiptItemId, the actual FK column buildDto below now sends and
  // Planning's own Transaction Details aggregation (fabric-planning.service.ts's
  // aggregateReceipts) already joins on. A Work Order's real "primary" Style Info line —
  // legacyErpApi.workOrders.listItems(workOrderId)[0].id — is the SAME primary-line convention
  // fabric-yarn-requirements.service.ts's own getManufacturingQuantityTotals already establishes
  // for this exact table (MA_WorkOrderItem, ordered by ItemOrderNo/RecId), not a new one. Cached
  // per workOrderId (a multi-row Planning selection from the SAME Work Order resolves it once).
  // Only runs for a genuinely new/unsaved receipt — an existing receipt's own real persisted
  // WorkOrderReceiptItemId (loaded via listItems() -> fromApiRow) is never overwritten here.
  useEffect(() => {
    if (inventoryReceiptId != null || !initialLines?.some((l) => l.workOrderId != null)) return;
    let cancelled = false;
    const cache = new Map<number, Promise<number | null>>();
    const resolvePrimaryItemId = (workOrderId: number): Promise<number | null> => {
      let p = cache.get(workOrderId);
      if (!p) {
        p = legacyErpApi.workOrders.listItems(workOrderId)
          .then((r: any) => (Array.isArray(r) && r.length ? Number(r[0].id) : null))
          .catch(() => null);
        cache.set(workOrderId, p);
      }
      return p;
    };
    (async () => {
      const distinctWorkOrderIds = Array.from(new Set(initialLines!.map((l) => l.workOrderId).filter((id): id is number => id != null)));
      const resolvedByWorkOrderId = new Map<number, number | null>();
      await Promise.all(distinctWorkOrderIds.map(async (id) => resolvedByWorkOrderId.set(id, await resolvePrimaryItemId(id))));
      if (cancelled) return;
      setRows((prev) => prev.map((row) => {
        const pendingWorkOrderId = row.extra?.__prefillWorkOrderId;
        if (pendingWorkOrderId == null || row.workOrderReceiptItemId != null) return row;
        const itemId = resolvedByWorkOrderId.get(Number(pendingWorkOrderId));
        return itemId == null ? row : { ...row, workOrderReceiptItemId: itemId };
      }));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLines, inventoryReceiptId]);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [woLookupClientId, setWoLookupClientId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  // Decimal Parameters (Settings -> Screen Parameters -> Decimal) — round-on-blur for
  // Quantity/Unit Price cells below, via the shared decimalKey mechanism.
  const { round, ensureLoaded: ensureDecimalParamsLoaded } = useDecimalParameters();
  useEffect(() => { ensureDecimalParamsLoaded(); }, [ensureDecimalParamsLoaded]);
  const [forexOptions, setForexOptions] = useState<any[]>([]);
  // Unit — the flat cross-set MD_UnitSetItem list, kept ONLY to resolve an already-saved line's
  // Unit display label (see hydrateUnits/importLines below), the same narrow role
  // purchase-order-line-grid.tsx's own `unitOptions` plays there. The Unit CELL's actual
  // dropdown source is the item-scoped list below, not this one.
  const [unitOptions, setUnitOptions] = useState<any[]>([]);
  // Per-Item Unit options (IM_ItemUnitItemSize via legacyErpApi.lookupItemUnits) — the same
  // resolver purchase-order-line-grid.tsx's own itemUnitsByInventoryId already uses, reused
  // verbatim here instead of a second copy: keyed by inventoryId since each item has its own
  // configured unit set, and ordered by the backend with the item's Main Unit first.
  const [itemUnitsByInventoryId, setItemUnitsByInventoryId] = useState<Record<string, any[]>>({});
  const itemUnitsRef = useRef(itemUnitsByInventoryId);
  itemUnitsRef.current = itemUnitsByInventoryId;
  const itemUnitsFetchRef = useRef<Record<string, Promise<any[]> | undefined>>({});
  const fetchItemUnits = useCallback((inventoryId: number): Promise<any[]> => {
    const key = String(inventoryId);
    if (itemUnitsRef.current[key]) return Promise.resolve(itemUnitsRef.current[key]);
    const inFlight = itemUnitsFetchRef.current[key];
    if (inFlight) return inFlight;
    const p = legacyErpApi.lookupItemUnits(inventoryId)
      .then((r: any) => {
        const list = Array.isArray(r) ? r : [];
        setItemUnitsByInventoryId((prev) => ({ ...prev, [key]: list }));
        return list;
      })
      .catch(() => {
        setItemUnitsByInventoryId((prev) => ({ ...prev, [key]: [] }));
        return [];
      })
      .finally(() => { delete itemUnitsFetchRef.current[key]; });
    itemUnitsFetchRef.current[key] = p;
    return p;
  }, []);
  const ensureItemUnitsLoaded = useCallback((inventoryId: number | null | undefined) => {
    if (inventoryId == null) return;
    fetchItemUnits(Number(inventoryId));
  }, [fetchItemUnits]);
  // Variant1 cell — per-item IM_ItemVariant options (Variant1Id/Variant1Name resolved server-side
  // by the already-existing itemVariantOptions() query), cached by inventoryId exactly like
  // itemUnitsByInventoryId above: item-master-driven, not row- or receipt-specific, so every row
  // sharing an item shares one fetch/cache entry.
  const [itemVariantOptionsByInventoryId, setItemVariantOptionsByInventoryId] = useState<Record<string, any[]>>({});
  const itemVariantOptionsRef = useRef(itemVariantOptionsByInventoryId);
  itemVariantOptionsRef.current = itemVariantOptionsByInventoryId;
  const itemVariantOptionsFetchRef = useRef<Record<string, Promise<any[]> | undefined>>({});
  const fetchItemVariantOptions = useCallback((inventoryId: number): Promise<any[]> => {
    const key = String(inventoryId);
    if (itemVariantOptionsRef.current[key]) return Promise.resolve(itemVariantOptionsRef.current[key]);
    const inFlight = itemVariantOptionsFetchRef.current[key];
    if (inFlight) return inFlight;
    if (!api.itemVariantOptions) return Promise.resolve([]);
    const p = api.itemVariantOptions(inventoryId)
      .then((r: any) => {
        const list = Array.isArray(r) ? r : [];
        setItemVariantOptionsByInventoryId((prev) => ({ ...prev, [key]: list }));
        return list;
      })
      .catch(() => {
        setItemVariantOptionsByInventoryId((prev) => ({ ...prev, [key]: [] }));
        return [];
      })
      .finally(() => { delete itemVariantOptionsFetchRef.current[key]; });
    itemVariantOptionsFetchRef.current[key] = p;
    return p;
  }, [api]);
  // Code field's smart-search datasource — the SAME Inventory Card List aggregation
  // hydrateCodesNames already uses to resolve saved lines' Code/Name (see
  // purchase-order-line-grid.tsx's own inventoryOptions for the reference implementation),
  // fetched once here too so typing into a brand-new row's Code field has something to search
  // against immediately, without a per-keystroke request.
  const [inventoryOptions, setInventoryOptions] = useState<any[]>([]);
  // Color — the same plmApi.colors master Purchase Order's own line grid already uses for its
  // "Color" cell (purchase-order-line-grid.tsx:324,350). Feeds the color cell's autocomplete
  // options here the same way.
  const [colorOptions, setColorOptions] = useState<any[]>([]);
  const [cursor, setCursor] = useState<{ clientId: string; col: ColKey } | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    legacyErpApi.lookupTable("forex").then((r: any) => setForexOptions(Array.isArray(r) ? r : [])).catch(() => {});
    legacyErpApi.lookupTable("unit").then((r: any) => setUnitOptions(Array.isArray(r) ? r : [])).catch(() => {});
    fetchAllPages((req) => legacyErpApi.inventoryCards.list(undefined, req)).then((r: any) => setInventoryOptions(Array.isArray(r) ? r : [])).catch(() => {});
    plmApi.colors.list().then((r: any) => setColorOptions(Array.isArray(r) ? r : [])).catch(() => {});
  }, []);

  // GL account picker (Account Code cell): the company's active Chart of Accounts, loaded once.
  // Options are labelled "Code — Name"; the pick stores the account's RecId on the line.
  const [glOptions, setGlOptions] = useState<GlOption[]>([]);
  useEffect(() => {
    if (readOnly) return;
    legacyErpApi.glAccounts.list()
      .then((r: any) => setGlOptions((Array.isArray(r) ? r : []).filter((a: any) => a.inUse).map((a: any) => ({ id: a.id, code: a.accountCode ?? "", name: a.accountName ?? "" }))))
      .catch(() => {});
  }, [readOnly]);
  const glPickerOptions = useMemo(() => glOptions.map((g) => ({ id: String(g.id), name: glLabel(g) })), [glOptions]);
  const applyGlAccount = (clientId: string, acc: GlOption | null) =>
    updateRow(clientId, acc ? { glAccountId: Number(acc.id), glAccountCode: acc.code, glAccountName: acc.name } : { glAccountId: null, glAccountCode: "", glAccountName: "" }, true);
  // Search icon: opens Finance ERP > Chart of Accounts in selection mode as a workspace tab. The
  // hand-off lives here (not in the cell editor) so the pick still lands after that tab closes.
  const glLookupTargetRef = useRef<string | null>(null);
  const { openFullScreen: openGlLookup } = useMasterLookupField("gl-account", (sel) => {
    const clientId = glLookupTargetRef.current;
    glLookupTargetRef.current = null;
    if (clientId) applyGlAccount(clientId, { id: Number(sel.id), code: sel.code ?? "", name: sel.name ?? "" });
  }, CHART_OF_ACCOUNTS_PATH);

  // Resolves an inventory id back to its Inventory Card List record (sourceType etc.) — same
  // purpose as purchase-order-line-grid.tsx's own inventoryById.
  const inventoryById = useMemo(() => new Map(inventoryOptions.map((o) => [String(o.id), o])), [inventoryOptions]);

  // Right-click menu — "Generate Serial Card" (Fabric receipt lines only; see
  // generate-serial-cards-dialog.tsx's own top comment) and "View Serial Cards" (opens the same
  // dedicated list, without producing new ones — for a line that may already have cards from a
  // previous Produce). `sourceType` comes from the SAME already-fetched inventoryCards.list()
  // aggregation Code/Name resolution already uses above (inventory-card.service.ts sets
  // `sourceType = 'fabric'` for exactly the Fabric slice) — no second lookup. Both require a
  // persisted line (__rowId) since a serial card must link to a real IM_ReceiptItem row, not a
  // draft.
  const getLineRowActions = (row: LineRow): RowAction[] => {
    const item = row.inventoryId != null ? inventoryById.get(String(row.inventoryId)) : null;
    const isFabric = item?.sourceType === "fabric";
    const enabled = isFabric && row.__rowId != null && inventoryReceiptId != null;
    const disabledTitle = !row.inventoryId
      ? "This row has no resolved Inventory Item."
      : row.__rowId == null
        ? "Save this line before generating serial cards."
        : !isFabric
          ? "Only available for Fabric items."
          : undefined;
    return [
      {
        key: "generate-serial-cards", label: "Generate Serial Card", icon: Layers,
        onSelect: () => { if (row.__rowId != null) setSerialCardsItemId(row.__rowId); },
        disabled: !enabled,
        title: disabledTitle,
      },
      {
        key: "view-serial-cards", label: "View Serial Cards", icon: Layers,
        onSelect: () => { if (row.__rowId != null) openSerialCardsScreen(row.__rowId); },
        disabled: !enabled,
        title: disabledTitle,
      },
    ];
  };

  const hydrateCodesNames = async (list: LineRow[]): Promise<LineRow[]> => {
    if (!list.length) return list;
    // Shared saved-line resolver: Inventory Card List, then the by-id master lookup for any id
    // the list doesn't return (lib/legacy-erp/saved-line-refs.ts).
    const byId = await loadSavedInventoryItems(list.map((row) => row.inventoryId));
    return list.map((row) => {
      if (!row.inventoryId) return row;
      const match = byId.get(String(row.inventoryId));
      if (!match) return row;
      return { ...row, code: match.inventoryCode, name: match.inventoryName, stockOnHand: match.stockOnHand ?? null, lastPurchasePrice: match.lastPurchasePrice ?? null };
    });
  };

  const hydrateForex = async (list: LineRow[]): Promise<LineRow[]> => {
    if (!list.some((r) => r.forexId != null)) return list;
    try {
      const all: any = await legacyErpApi.lookupTable("forex");
      const byId = new Map<string, any>((Array.isArray(all) ? all : []).map((f: any) => [String(f.id), f]));
      return list.map((row) => (row.forexId == null ? row : { ...row, forexCode: byId.get(String(row.forexId))?.code || byId.get(String(row.forexId))?.name || row.forexCode }));
    } catch {
      return list;
    }
  };

  const hydrateUnits = async (list: LineRow[]): Promise<LineRow[]> => {
    if (!list.some((r) => r.unitId != null)) return list;
    try {
      const all: any = await legacyErpApi.lookupTable("unit");
      const byId = new Map<string, any>((Array.isArray(all) ? all : []).map((u: any) => [String(u.id), u]));
      return list.map((row) => (row.unitId == null ? row : { ...row, unit: byId.get(String(row.unitId))?.code || byId.get(String(row.unitId))?.name || row.unit }));
    } catch {
      return list;
    }
  };

  // Colour display resolution — same shape/purpose as purchase-order-line-grid.tsx's own
  // color-hydration step (lines 430-439): resolves each saved row's colorCardId to a
  // code/name for display, via its own fresh fetch rather than the colorOptions state (avoids
  // a race with that state's own mount-time fetch).
  const hydrateColors = async (list: LineRow[]): Promise<LineRow[]> => {
    if (!list.some((r) => r.colorCardId != null)) return list;
    try {
      const all: any = await plmApi.colors.list();
      const byId = new Map<string, any>((Array.isArray(all) ? all : []).map((c: any) => [String(c.id), c]));
      return list.map((row) => (row.colorCardId == null ? row : { ...row, color: byId.get(String(row.colorCardId))?.code || byId.get(String(row.colorCardId))?.name || row.color }));
    } catch {
      return list;
    }
  };

  // Variant1 display resolution — same shape/purpose as hydrateColors above: resolves each
  // saved row's first variantLines entry (already fetched inline by listItems()) to a
  // human-readable Variant1 name, via itemVariantOptions(inventoryId) grouped by item so rows
  // sharing an item only trigger one fetch each. Rows with 0 or >1 variant lines are left alone
  // (0 = nothing to resolve; >1 = the cell shows "Multiple" directly, no name needed).
  const hydrateVariants = async (list: LineRow[]): Promise<LineRow[]> => {
    if (!api.itemVariantOptions) return list;
    const itemIds = Array.from(new Set(
      list.filter((r) => r.variantLines.length === 1 && r.inventoryId != null).map((r) => r.inventoryId as number),
    ));
    if (!itemIds.length) return list;
    try {
      const results = await Promise.all(itemIds.map((id) => api.itemVariantOptions!(id).catch(() => [])));
      const optionsByItem = new Map<number, any[]>(itemIds.map((id, i) => [id, Array.isArray(results[i]) ? results[i] : []]));
      return list.map((row) => {
        if (row.variantLines.length !== 1 || row.inventoryId == null) return row;
        const options = optionsByItem.get(row.inventoryId) ?? [];
        const match = options.find((o: any) => Number(o.id) === Number(row.variantLines[0].inventoryVariantId));
        return match ? { ...row, variant1Name: match.variant1Name ?? "" } : row;
      });
    } catch {
      return list;
    }
  };

  const fromApiRow = (r: any): LineRow => recalc({
    clientId: uid(), __rowId: r.id, inventoryId: r.inventoryId ?? null,
    code: "", name: "", stockOnHand: null, lastPurchasePrice: null,
    explanation: r.explanation ?? "", specialCode: r.specialCode ?? "",
    quantity: r.quantity != null ? String(r.quantity) : "",
    unitId: r.unitId ?? null, unit: "",
    price: r.unitPrice != null ? String(r.unitPrice) : "",
    forexId: r.forexId ?? null, forexCode: "",
    grossQuantity: r.grossQuantity != null ? String(r.grossQuantity) : "",
    vatIncluded: r.vatIncluded ? 1 : 0,
    vatRate: r.vatRate != null ? String(r.vatRate) : "",
    itemTotal: r.itemTotal ?? null,
    netItemTotal: r.netItemTotal ?? null,
    orderReceiptItemId: r.orderReceiptItemId ?? null,
    poReceiptNo: r.orderReceiptNo ?? "",
    purchaseReceiptItemId: r.purchaseReceiptItemId ?? null,
    sourceReceiptNo: r.sourceReceiptNo ?? "",
    sourceReceiptType: r.sourceReceiptType ?? null,
    colorCardId: r.colorCardId ?? null, color: "",
    pendingVariants: [],
    workOrderReceiptItemId: r.workOrderReceiptItemId ?? null,
    workOrderNo: r.workOrderNo ?? "",
    glAccountId: r.glAccountId ?? null,
    glAccountCode: r.glAccountCode ?? "",
    glAccountName: r.glAccountName ?? "",
    // r.variants — already resolved by listItems()'s existing "Variant breakdown read-back"
    // query (inventory-receipt.service.ts), so this needs no extra fetch to arrive; only the
    // human-readable Variant1 name still needs hydrateVariants() below.
    variantLines: Array.isArray(r.variants) ? r.variants : [], variant1Name: "",
    extra: r,
  });

  // Only the newest load may write rows: on a first Save this grid stays mounted while its id
  // changes, so the id-change load and commitDrafts()'s own reload overlap — an earlier, staler
  // response must not land last.
  const loadSeqRef = useRef(0);
  const load = async (idOverride?: number | null) => {
    const seq = ++loadSeqRef.current;
    const id = idOverride ?? inventoryReceiptId;
    if (!id) {
      // Don't stomp a Planning-row prefill that the lazy useState initializer (or the safety-net
      // effect above) already seeded — this effect always runs once on mount too, and would
      // otherwise immediately reset those real rows back to a blank line.
      if (!initialLines?.length) setRows([manualLine()]);
      return;
    }
    setLoading(true);
    try {
      const r: any = await api.listItems(id);
      const list = (Array.isArray(r) ? r : []).map(fromApiRow);
      const withCodes = await hydrateCodesNames(list);
      const withForex = await hydrateForex(withCodes);
      const withUnits = await hydrateUnits(withForex);
      const withColors = await hydrateColors(withUnits);
      const withVariants = await hydrateVariants(withColors);
      if (seq !== loadSeqRef.current) return;
      setRows(withVariants.length ? withVariants : [manualLine()]);
      // Prefetch each distinct item's own valid units so the Unit cell's dropdown is ready the
      // moment a saved line is opened for edit — same prefetch purchase-order-line-grid.tsx's
      // own load() already does.
      Array.from(new Set(withUnits.map((r) => r.inventoryId).filter((id): id is number => id != null)))
        .forEach((id) => ensureItemUnitsLoaded(id));
    } catch (e: any) {
      if (seq !== loadSeqRef.current) return;
      toast.error(e.message || "Failed to load purchase receipt lines");
      setRows([manualLine()]);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => { load(); }, [inventoryReceiptId]);

  // Decimal Parameters rounding happens HERE (not just via each cell's own EditableGridInput
  // decimalKey, which is visual round-on-blur only) — every commit path for this grid converges
  // on buildDto before hitting the API, so rounding the DTO value right here guarantees the
  // persisted value is correct regardless of which commit path fired. See
  // purchase-order-line-grid.tsx's own buildDto for the identical rationale/precedent.
  const buildDto = useCallback((row: LineRow) => ({
    inventoryId: row.inventoryId,
    quantity: row.quantity === "" ? undefined : round(row.quantity, "quantity"),
    unitId: row.unitId ?? undefined,
    unitPrice: row.price === "" ? undefined : round(row.price, "unit-price"),
    forexId: row.forexId ?? undefined,
    explanation: row.explanation === "" ? undefined : row.explanation,
    specialCode: row.specialCode === "" ? undefined : row.specialCode,
    // Gross Weight — sent as explicit undefined (not 0) when cleared, same "don't write a false
    // zero" convention as every other optional numeric field here.
    grossQuantity: row.grossQuantity === "" ? undefined : round(row.grossQuantity, "quantity"),
    // VAT — mirrors purchase-order-line-grid.tsx's own buildDto exactly: vatIncluded/vatRate are
    // sent, plus the two computed totals (itemTotal/netItemTotal). PO never sends VatAmount
    // separately either, so this doesn't invent that here.
    vatIncluded: row.vatIncluded,
    vatRate: row.vatRate === "" ? undefined : num(row.vatRate),
    itemTotal: row.itemTotal ?? undefined,
    netItemTotal: row.netItemTotal ?? undefined,
    // Pending Orders import — carries the originating PO line reference through to
    // IM_ReceiptItem.OrderReceiptItemId; undefined (not sent) for every manually-added line,
    // exactly as before.
    orderReceiptItemId: row.orderReceiptItemId ?? undefined,
    // Related Receipt import — carries the originating Receipt Type 2/11 line reference through
    // to IM_ReceiptItem.PurchaseReceiptItemId; undefined (not sent) for every other line, exactly
    // like orderReceiptItemId above. The backend re-validates this server-side on create (Current
    // Account match + remaining quantity — see inventory-receipt.service.ts's createItem/
    // assertRelatedImportSource/assertReturnQty), so this is never trusted as the final word.
    purchaseReceiptItemId: row.purchaseReceiptItemId ?? undefined,
    // Colour — IM_ReceiptItem.ColorCardId, carried across from the source PO line at import
    // time (see importLines below); undefined for every manually-added line.
    colorCardId: row.colorCardId ?? undefined,
    // Work Order — IM_ReceiptItem.WorkOrderReceiptItemId, from a Planning-menu prefill (see the
    // resolvePrimaryItemId effect above), a Pending Orders import, or the Work Order lookup cell.
    // Sent as null (not omitted) when empty so clearing the lookup actually clears the link; a
    // loaded line always carries its real stored value (fromApiRow), so null only ever writes
    // NULL where there is no link or the user removed it.
    workOrderReceiptItemId: row.workOrderReceiptItemId,
    // GL account (IM_ReceiptItem.GLAccountId) — null clears it, same convention as Work Order above.
    glAccountId: row.glAccountId,
  }), [round]);

  // Variant breakdown — creates each of a just-persisted line's still-pending
  // IM_ReceiptItemVariant rows (copied from the source PO line at import time — see
  // importLines below), now that the line itself has a real id to hang them off. Hardcoded to
  // legacyErpApi.inventoryReceipts (not the generic `api` prop) because Pending Orders import,
  // and therefore pendingVariants, only ever exists on Purchase Receipt's own screen — the same
  // scoping the variant routes themselves have (see inventory-receipt.controller.ts).
  const createPendingVariants = async (receiptId: number, receiptItemId: number, variants: LineRow["pendingVariants"]) => {
    for (const v of variants) {
      try {
        await legacyErpApi.inventoryReceipts.createItemVariant(receiptId, receiptItemId, {
          inventoryVariantId: v.inventoryVariantId,
          quantity: v.quantity,
          netUnitPrice: v.netUnitPrice ?? undefined,
          orderReceiptItemVariantId: v.orderReceiptItemVariantId,
        });
      } catch (e: any) {
        toast.error(e.message || "Failed to save a variant line");
      }
    }
  };

  const persistRow = useCallback(async (clientId: string, row: LineRow) => {
    if (!inventoryReceiptId) return;
    if (row.__rowId == null && isBlankLine(row)) return;
    if (row.__rowId == null && editableColumns) return; // line-values-only: lines are the receipt's
    try {
      if (row.__rowId == null) {
        const saved: any = await api.createItem(inventoryReceiptId, buildDto(row));
        setRows((prev) => prev.map((r) => (r.clientId === clientId && r.__rowId == null ? { ...r, __rowId: saved.id, extra: saved, pendingVariants: [] } : r)));
        if (row.pendingVariants.length) await createPendingVariants(inventoryReceiptId, saved.id, row.pendingVariants);
      } else {
        const saved: any = await api.updateItem(inventoryReceiptId, row.__rowId, buildDto(row));
        setRows((prev) => prev.map((r) => (r.clientId === clientId ? { ...r, extra: saved ?? r.extra } : r)));
      }
    } catch (e: any) {
      toast.error(e.message || "Failed to save line");
    }
  }, [inventoryReceiptId, buildDto, api, editableColumns]);

  const commitDrafts = async (newInventoryReceiptId: number) => {
    const draftRows = rows.filter((r) => !isBlankLine(r) && r.__rowId == null);
    for (const row of draftRows) {
      try {
        const saved: any = await api.createItem(newInventoryReceiptId, buildDto(row));
        if (row.pendingVariants.length) await createPendingVariants(newInventoryReceiptId, saved.id, row.pendingVariants);
      } catch (e: any) {
        toast.error(e.message || "Failed to save a line item");
      }
    }
    await load(newInventoryReceiptId);
  };

  // Pending Orders import — appends new draft rows carrying each selected PO line's reference.
  // Deliberately reuses persistRow/commitDrafts rather than a new persistence path: when this
  // receipt already has an id, the freshly-appended rows are persisted immediately below (same
  // call persistRow's own Enter/Tab/blur handlers already make); when it doesn't yet, they're
  // left as ordinary drafts and the existing commitDrafts(newId) — already wired into the
  // header's own save() — creates them for real once the header is saved, exactly like any
  // manually-typed draft line.
  const importLines = async (lines: ImportedPendingLine[]) => {
    if (!lines.length) return;
    // Work Order — carry each source line's own Work Order across as its CURRENT live line (the
    // same link the Work Order lookup cell stores), resolved BEFORE the rows are created/persisted
    // so each new line is saved once, with its link. A line without one stays empty.
    const workOrderIds = Array.from(new Set(lines.map((l) => l.manufacturingOrderId).filter((id): id is number => id != null)));
    const links = new Map<number, Awaited<ReturnType<typeof resolveWorkOrderLink>>>();
    await Promise.all(workOrderIds.map(async (id) => {
      try { links.set(id, await resolveWorkOrderLink(id)); } catch { links.set(id, null); }
    }));
    const unlinked = workOrderIds.filter((id) => !links.get(id)).length;
    if (unlinked) toast.warning(`${unlinked} Work Order link(s) could not be resolved — left empty on the imported lines`);
    const newRows = lines.map((l) => {
      const link = l.manufacturingOrderId != null ? links.get(l.manufacturingOrderId) : null;
      // Resolve the Unit label from the same already-loaded unitOptions this grid's own "unit"
      // cell Select already uses — a PO line only carries unitId, not a display label.
      const unitMatch = l.unitId != null ? unitOptions.find((u) => String(u.id) === String(l.unitId)) : undefined;
      return recalc({
        ...emptyLine(),
        inventoryId: l.inventoryId, code: l.code, name: l.name,
        quantity: String(l.quantity), unitId: l.unitId, unit: l.unit || unitMatch?.code || unitMatch?.name || "",
        // Price — carried over from the originating PO line (IM_OrderReceiptItem.UnitPrice) via
        // buildDto's existing unitPrice field below; not a second price source.
        price: l.unitPrice != null ? String(l.unitPrice) : "",
        orderReceiptItemId: l.orderReceiptItemId, poReceiptNo: l.poReceiptNo,
        // Colour/Variant — carried over from the source PO line. colorCardId flows straight
        // through buildDto onto IM_ReceiptItem.ColorCardId; variants are held here until this
        // row itself is persisted (see persistRow/commitDrafts's createPendingVariants call).
        colorCardId: l.colorCardId,
        pendingVariants: l.variants ?? [],
        ...(link ?? {}),
      });
    });
    setRows((prev) => [...prev.filter((r) => !isBlankLine(r)), ...newRows, manualLine()]);
    if (inventoryReceiptId) {
      newRows.forEach((row) => persistRow(row.clientId, row));
    }
    // Prefer the item's own configured Unit over whatever Unit the PO line happened to carry —
    // per spec, a PO/global Unit that isn't actually one of the item's configured units must
    // never be blindly copied onto the receipt line. The PO's Unit is kept only when it's
    // genuinely one of the item's valid units (an explicitly-defined valid business rule);
    // otherwise it's replaced with the item's Main Unit, same normalization selectItemOnRow
    // applies on manual selection. Backend createItem/updateItem also re-normalizes this as a
    // safety net, so this stays correct even for a not-yet-saved header (import lines still
    // ordinary drafts here — see commitDrafts).
    newRows.forEach((row) => {
      if (row.inventoryId == null) return;
      fetchItemUnits(row.inventoryId).then((list) => {
        if (!list.length) return;
        const stillValid = row.unitId != null && list.some((u) => Number(u.id) === Number(row.unitId));
        if (stillValid) return;
        const main = list[0];
        updateRow(row.clientId, { unitId: Number(main.id), unit: main.code || main.name || "" }, !!inventoryReceiptId);
      });
    });
  };

  const getImportedOrderReceiptItemIds = () => rows.filter((r) => r.orderReceiptItemId != null).map((r) => r.orderReceiptItemId as number);

  // Related Receipt import — same append/persist shape as importLines above (Pending Orders),
  // sourced from a Receipt Type 2/11 line via purchaseReceiptItemId instead of orderReceiptItemId.
  const importRelatedLines = (lines: ImportedRelatedLine[]) => {
    if (!lines.length) return;
    const newRows = lines.map((l) => {
      const unitMatch = l.unitId != null ? unitOptions.find((u) => String(u.id) === String(l.unitId)) : undefined;
      return recalc({
        ...emptyLine(),
        inventoryId: l.inventoryId, code: l.code, name: l.name,
        quantity: String(l.quantity), unitId: l.unitId, unit: l.unit || unitMatch?.code || unitMatch?.name || "",
        price: l.unitPrice != null ? String(l.unitPrice) : "",
        purchaseReceiptItemId: l.purchaseReceiptItemId, sourceReceiptNo: l.sourceReceiptNo,
        colorCardId: l.colorCardId,
      });
    });
    setRows((prev) => [...prev.filter((r) => !isBlankLine(r)), ...newRows, manualLine()]);
    if (inventoryReceiptId) {
      newRows.forEach((row) => persistRow(row.clientId, row));
    }
    // Same item-configured-Unit normalization importLines applies above.
    newRows.forEach((row) => {
      if (row.inventoryId == null) return;
      fetchItemUnits(row.inventoryId).then((list) => {
        if (!list.length) return;
        const stillValid = row.unitId != null && list.some((u) => Number(u.id) === Number(row.unitId));
        if (stillValid) return;
        const main = list[0];
        updateRow(row.clientId, { unitId: Number(main.id), unit: main.code || main.name || "" }, !!inventoryReceiptId);
      });
    });
  };

  const getImportedPurchaseReceiptItemIds = () => rows.filter((r) => r.purchaseReceiptItemId != null).map((r) => r.purchaseReceiptItemId as number);

  // Current Account change handling (spec: "Clear/invalidate previously selected related receipt
  // lines that belong to the old Current Account... Do not allow stale or cross-account source
  // selections to remain silently active"). Draft rows are simply dropped — nothing persisted to
  // lose. A persisted row keeps its item/quantity but has its stale source link cleared via
  // updateItem (ITEM_COLUMNS-filter convention: explicit null IS sent and written, unlike
  // undefined which omits the column — see inventory-receipt.service.ts's updateItem), which
  // also makes the invalidation visible (poReceiptNo/sourceReceiptNo columns go blank) rather
  // than silently leaving a now-irrelevant reference active.
  const clearRelatedImportedLines = async (): Promise<{ removedDrafts: number; detachedLines: number }> => {
    const toDrop = rows.filter((r) => r.purchaseReceiptItemId != null && r.__rowId == null);
    const toDetach = rows.filter((r) => r.purchaseReceiptItemId != null && r.__rowId != null);
    if (!toDrop.length && !toDetach.length) return { removedDrafts: 0, detachedLines: 0 };

    if (inventoryReceiptId) {
      for (const row of toDetach) {
        try {
          await api.updateItem(inventoryReceiptId, row.__rowId as number, { purchaseReceiptItemId: null });
        } catch (e: any) {
          toast.error(e.message || "Failed to clear a related-receipt line");
        }
      }
    }
    const dropIds = new Set(toDrop.map((r) => r.clientId));
    const detachIds = new Set(toDetach.map((r) => r.clientId));
    setRows((prev) => {
      const next = prev
        .filter((r) => !dropIds.has(r.clientId))
        .map((r) => (detachIds.has(r.clientId) ? { ...r, purchaseReceiptItemId: null, sourceReceiptNo: "" } : r));
      return next.length ? next : [manualLine()];
    });
    return { removedDrafts: toDrop.length, detachedLines: toDetach.length };
  };

  const savedRowIds = () => rows.map((r) => r.__rowId).filter((id): id is number => id != null);
  useImperativeHandle(ref, () => ({
    commitDrafts, importLines, getImportedOrderReceiptItemIds,
    importRelatedLines, getImportedPurchaseReceiptItemIds, clearRelatedImportedLines,
    validateUdf: () => udf.validate(savedRowIds()),
    saveUdf: (id: number) => udf.save(id, savedRowIds()),
    savePending: async () => { for (const r of rows) if (r.__rowId == null && !isBlankLine(r)) await persistRow(r.clientId, r); },
  }), [rows, inventoryReceiptId, api, udf, persistRow]);

  // Copy Line: a new unsaved, manually-entered line right below the original with its business
  // values (item, quantity, unit, price, VAT, colour, work order, account, …). Never copied: the
  // database line (__rowId) and its server row (extra), the Purchase Order / related-receipt source
  // links (a copy would receive / return the same source line twice), and the original's saved
  // variant rows (they belong to that line) — Variant1 is picked again on the copy.
  const copyRow = (clientId: string) => setRows((prev) => {
    const i = prev.findIndex((r) => r.clientId === clientId);
    if (i < 0) return prev;
    return insertCopyAfter(prev, i, {
      ...prev[i], clientId: uid(), __rowId: null, extra: {},
      orderReceiptItemId: null, poReceiptNo: "", purchaseReceiptItemId: null, sourceReceiptNo: "", sourceReceiptType: null,
      pendingVariants: [], variantLines: [], variant1Name: "",
    });
  });

  const addRow = () => setRows((prev) => [...prev, manualLine()]);

  const removeRow = async (clientId: string) => {
    const row = rows.find((r) => r.clientId === clientId);
    if (!row) return;
    if (row.__rowId != null && inventoryReceiptId) {
      try {
        await api.removeItem(inventoryReceiptId, row.__rowId);
      } catch (e: any) {
        toast.error(e.message);
        return;
      }
    }
    setRows((prev) => prev.filter((r) => r.clientId !== clientId));
  };

  const updateRow = useCallback((clientId: string, patch: Partial<LineRow>, commit = false) => {
    setRows((prev) => prev.map((r) => {
      if (r.clientId !== clientId) return r;
      const updated = recalc({ ...r, ...patch });
      if (commit) persistRow(clientId, updated);
      return updated;
    }));
  }, [persistRow]);

  // Single shared Item -> Unit resolver for every item-selection path on this grid (Name
  // autocomplete, the full Inventory lookup dialog) — mirrors purchase-order-line-grid.tsx's
  // own item-selection handlers, plus auto-population: the previous item's Unit is cleared
  // immediately (never left stale on the new item), then the newly selected item's own
  // configured units are fetched and its Main Unit (list[0] — legacyErpApi.lookupItemUnits
  // already orders Main Unit first) is applied as soon as it resolves. An item with no
  // configured units at all leaves Unit blank for manual selection, same as today.
  const selectItemOnRow = useCallback((clientId: string, itemPatch: Partial<LineRow> & { inventoryId: number }) => {
    // A newly-selected Item must never inherit the previous Item's Color/Variant1 — both reset
    // immediately, same moment Unit resets, rather than silently carrying stale values across.
    updateRow(clientId, { ...itemPatch, unitId: null, unit: "", colorCardId: null, color: "", variantLines: [], variant1Name: "" }, false);
    fetchItemUnits(itemPatch.inventoryId).then((list) => {
      const main = list[0];
      updateRow(clientId, {
        ...itemPatch,
        unitId: main ? Number(main.id) : null,
        unit: main ? (main.code || main.name || "") : "",
      }, true);
    });
    // Prefetch the new item's Variant1 options so the cell's dropdown is ready the moment this
    // line is opened for edit — same prefetch pattern as fetchItemUnits above.
    fetchItemVariantOptions(itemPatch.inventoryId);
  }, [updateRow, fetchItemUnits, fetchItemVariantOptions]);

  // Item lookup — the Inventory Card List (same view, API, search, paging and worklists as its
  // Workspace screen) in a modal, so it floats above this grid instead of being a cell-sized
  // dropdown. The picked row feeds the same selectItemOnRow every item pick goes through.
  const [inventoryLookupClientId, setInventoryLookupClientId] = useState<string | null>(null);
  const selectInventoryCard = (clientId: string, card: any) => {
    selectItemOnRow(clientId, {
      inventoryId: Number(card.id), code: card.inventoryCode ?? "", name: card.inventoryName ?? "",
      stockOnHand: typeof card.stockOnHand === "number" ? card.stockOnHand : null,
      lastPurchasePrice: typeof card.lastPurchasePrice === "number" ? card.lastPurchasePrice : null,
    });
  };

  const visibleRows = useMemo(
    () => rows.filter((r) => isBlankLine(r) || !searchTerm.trim() ||
      [r.code, r.name, r.explanation, r.specialCode, r.unit].some((v) => (v || "").toLowerCase().includes(searchTerm.trim().toLowerCase()))),
    [rows, searchTerm],
  );

  // ---- Column resize/reorder/hide/persist — shared across every grid via useGridColumns ----
  const gridColumnDefs = useMemo(() => {
    const ordered = columnLayout
      ? [...columnLayout.order.map((k) => COLUMN_BY_KEY.get(k)!).filter(Boolean), ...COLUMNS.filter((c) => !columnLayout.order.includes(c.key))]
      : COLUMNS;
    return [
      ...ordered.map((c) => ({ key: c.key as GridKey, label: c.label, defaultWidth: DEFAULT_WIDTHS[c.key], minWidth: MIN_WIDTHS[c.key] })),
      ...udf.columnDefs,
    ];
  }, [udf.columnDefs, columnLayout]);
  const layoutHidden = useMemo<GridKey[]>(
    () => (columnLayout ? COLUMNS.filter((c) => !columnLayout.order.includes(c.key) && !FIXED_COLS.includes(c.key)).map((c) => c.key) : LEGACY_HIDDEN_COLS),
    [columnLayout],
  );
  const gridColumns = useGridColumns<GridKey>({
    storageKey: columnLayout?.storageKey ?? "irLineGrid",
    columns: gridColumnDefs,
    fixedColumns: FIXED_COLS,
    defaultHidden: layoutHidden,
    hideNewDefaultHiddenColumns: true,
  });
  const displayColumnDefs = useMemo(
    () => gridColumns.displayColumnDefs.map((c): DisplayColumn =>
      COLUMN_BY_KEY.get(c.key as ColKey) ?? { key: c.key, label: c.label, align: "left", editable: true, kind: "text" }),
    [gridColumns.displayColumnDefs],
  );

  const isActive = (clientId: string, col: ColKey) => cursor?.clientId === clientId && cursor.col === col;

  // ---- Arrow-key / Enter / F2 / Tab / Escape cell navigation — direct port of
  // purchase-order-line-grid.tsx's own moveCursor/handleStaticKeyDown/cancelEdit. Every
  // displayed column is navigable here (there's no PO-style `navigable` flag on this grid's
  // ColumnDef — every column, editable or read-only, is a stop, same as PO where every column
  // including its own computed Price/Item Amount cells is navigable too).
  const navOrder = useMemo(() => displayColumnDefs.filter((c) => !isUdfColumnKey(c.key)).map((c) => c.key as ColKey), [displayColumnDefs]);
  const cellRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const cellKey = (clientId: string, col: ColKey) => `${clientId}:${col}`;
  const registerCell = (key: string) => (el: HTMLDivElement | null) => {
    if (el) cellRefs.current.set(key, el);
    else cellRefs.current.delete(key);
  };

  const moveCursor = useCallback((rowDelta: number, colDelta: number) => {
    setCursor((current) => {
      if (!current) return current;
      const rowIdx = visibleRows.findIndex((r) => r.clientId === current.clientId);
      const colIdx = navOrder.indexOf(current.col);
      if (rowIdx === -1 || colIdx === -1) return current;
      const nextRow = visibleRows[Math.min(Math.max(rowIdx + rowDelta, 0), visibleRows.length - 1)];
      const nextCol = navOrder[Math.min(Math.max(colIdx + colDelta, 0), navOrder.length - 1)];
      return { clientId: nextRow.clientId, col: nextCol };
    });
    setEditing(false);
  }, [visibleRows, navOrder]);

  useEffect(() => {
    if (!cursor || editing) return;
    cellRefs.current.get(cellKey(cursor.clientId, cursor.col))?.focus();
  }, [cursor, editing]);

  // Snapshot of the row exactly as it was when editing began, so Escape restores it instead of
  // just closing the editor with whatever was already typed still sitting in row state — same
  // rationale as purchase-order-line-grid.tsx's own preEditSnapshotRef/cancelEdit.
  const preEditSnapshotRef = useRef<LineRow | null>(null);
  const cancelEdit = useCallback((clientId: string) => {
    const snap = preEditSnapshotRef.current;
    preEditSnapshotRef.current = null;
    if (snap && snap.clientId === clientId) {
      setRows((prev) => prev.map((r) => (r.clientId === clientId ? snap : r)));
    }
    setEditing(false);
  }, []);

  const activateCell = useCallback((row: LineRow, col: ColKey) => {
    if (readOnly) {
      // Locked lines (approved receipt / invoice): say why on an editable column, one toast at a time.
      if (readOnlyReason && COLUMN_BY_KEY.get(col)?.editable) toast.info(readOnlyReason, { id: "line-grid-read-only" });
      return;
    }
    setCursor({ clientId: row.clientId, col });
    const def = COLUMN_BY_KEY.get(col);
    if (!def?.editable) return;
    if (editableColumns && !editableColumns.includes(col)) {
      if (lockedColumnReason) toast.info(lockedColumnReason, { id: "line-grid-locked-column" });
      return;
    }
    // Work Order is purely a picker (no typable value) — open the Work Orders List popup, as Purchase
    // Order's grid does for its own Manufacturing Order cell.
    if (col === "workOrderNo") { setWoLookupClientId(row.clientId); return; }
    // Name (the item) is picked through the Inventory Cards List lookup dialog.
    if (col === "name") { setInventoryLookupClientId(row.clientId); return; }
    preEditSnapshotRef.current = row;
    setEditing(true);
  }, [readOnly, readOnlyReason, editableColumns, lockedColumnReason]);

  // Work Order lookup — the Work Orders List popup (WorkOrdersLookupDialog: MA_WorkOrder via the
  // Work Orders List screen's own workOrders.list(), non-deleted, searched by Order No), the same
  // picker Purchase Order's grid uses. The chosen Work Order is stored as its current live line
  // (resolveWorkOrderLink), through updateRow's normal commit: persisted at once on a saved
  // receipt, sent with the drafts on first Save otherwise.
  const selectWorkOrder = async (clientId: string, workOrder: { id: number | string; name: string }) => {
    try {
      const link = await resolveWorkOrderLink(Number(workOrder.id), workOrder.name);
      if (!link) { toast.error(`${workOrder.name} has no Work Order line to link to`); return; }
      updateRow(clientId, link, true);
    } catch (e: any) {
      toast.error(e?.message || "Failed to load the Work Order");
    }
  };

  const handleStaticKeyDown = useCallback((e: React.KeyboardEvent, row: LineRow, col: ColKey) => {
    switch (e.key) {
      case "ArrowUp": e.preventDefault(); moveCursor(-1, 0); break;
      case "ArrowDown": e.preventDefault(); moveCursor(1, 0); break;
      case "ArrowLeft": e.preventDefault(); moveCursor(0, -1); break;
      case "ArrowRight": e.preventDefault(); moveCursor(0, 1); break;
      case "Enter": case "F2": e.preventDefault(); activateCell(row, col); break;
    }
  }, [moveCursor, activateCell]);

  const handleEditorKeyDown = useCallback((e: React.KeyboardEvent, row: LineRow) => {
    if (e.key === "Escape") { e.preventDefault(); cancelEdit(row.clientId); return; }
    if (e.key === "Enter") { e.preventDefault(); persistRow(row.clientId, row); setEditing(false); moveCursor(1, 0); return; }
    if (e.key === "Tab") { e.preventDefault(); persistRow(row.clientId, row); setEditing(false); moveCursor(0, e.shiftKey ? -1 : 1); }
  }, [persistRow, moveCursor, cancelEdit]);

  const cellCls = (clientId: string, col: ColKey, extra?: string) =>
    cn(CELL_BORDER, isActive(clientId, col) && "ring-2 ring-inset ring-primary", extra);

  const staticCellProps = (row: LineRow, col: ColKey, value: React.ReactNode, align: "left" | "right" = "left", muted = false) => ({
    ref: registerCell(cellKey(row.clientId, col)),
    role: "gridcell", tabIndex: readOnly ? -1 : 0,
    title: typeof value === "string" ? value : undefined,
    onClick: () => activateCell(row, col),
    onKeyDown: (e: React.KeyboardEvent) => handleStaticKeyDown(e, row, col),
    className: cn(CELL_PAD, "flex h-full w-full items-center text-[13px] font-medium outline-none cursor-default select-none",
      align === "right" ? "justify-end tabular-nums" : "justify-start", muted && "font-normal text-muted-foreground"),
    children: <span data-col={col} className="min-w-0 truncate">{value}</span>,
  });

  // ---- Resize/reorder/hide state now lives in useGridColumns (gridColumns above) -----------
  const gridRootRef = useRef<HTMLDivElement>(null);
  const colWidths = gridColumns.colWidths;
  const startResize = gridColumns.startResize;
  const autoFitColumn = (key: GridKey) => gridColumns.autoFitColumn(key, gridRootRef.current);

  // Rows can be added / deleted only on a fully editable grid (not read-only, not line-values-only).
  const rowsEditable = !readOnly && !editableColumns;
  /** The column's own editor / picker controls are live. */
  const canEdit = (col: ColKey) => !readOnly && (!editableColumns || editableColumns.includes(col));
  const totalTableWidth = gridColumns.totalWidth(rowsEditable ? DEL_W : 0);

  // Item summary footer — same pattern as Purchase Order's own line grid
  // (purchase-order-line-grid.tsx): Total Records/Quantity/Amount from this grid's own rows,
  // plus Stock on Hand/Last Purchase Price for whichever row is currently the active cell.
  // stockOnHand/lastPurchasePrice are never fetched separately here either — they ride along
  // on the same inventoryCards.list() call hydrateCodesNames already makes to resolve Code/Name.
  const { totalRecords, totalQuantity, totalAmount } = useMemo(() => {
    const realRows = rows.filter((r) => !isBlankLine(r));
    return {
      totalRecords: realRows.length,
      totalQuantity: realRows.reduce((s, r) => s + num(r.quantity), 0),
      // Grand total by the shared VAT rule (per-line rounded), the same figure the invoice stores.
      totalAmount: receiptTotals(realRows, amountDecimals).grandTotal,
    };
  }, [rows, amountDecimals]);
  const stockRow = cursor ? rows.find((r) => r.clientId === cursor.clientId) : undefined;
  const showStock = !!stockRow && stockRow.inventoryId != null;
  // Receipt Invoice screens only (optional prop): totals for their own bottom totals area.
  useEffect(() => {
    if (onTotalsChange) onTotalsChange(receiptTotals(rows.filter((r) => !isBlankLine(r)), amountDecimals), showStock ? { stockOnHand: stockRow!.stockOnHand, unit: stockRow!.unit } : null);
  }, [rows, stockRow, showStock, amountDecimals]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading) return <Skeleton className="h-48 w-full rounded-lg" />;

  return (
    <div ref={gridRootRef} className="ir-grid rounded-lg border border-border bg-card shadow-sm overflow-hidden">
      {/* Single scrolling element for the whole grid (the shared Table component's own built-in
          wrapper) — same fix as purchase-order-line-grid.tsx's own .po-grid style block for the
          same reason: two nested overflow-auto containers desyncs a sticky header from the body
          it's scrolling with. */}
      <style>{`
        .ir-grid [data-slot="table-container"] {
          max-height: ${scrollMaxHeight};
          overflow: auto;
          scrollbar-width: thin;
          scrollbar-color: var(--border) transparent;
        }
        .ir-grid [data-slot="table-container"]::-webkit-scrollbar { height: 8px; width: 8px; }
        .ir-grid [data-slot="table-container"]::-webkit-scrollbar-track { background: transparent; }
        .ir-grid [data-slot="table-container"]::-webkit-scrollbar-thumb { background-color: var(--border); border-radius: 9999px; }
        .ir-grid [data-slot="table-container"]::-webkit-scrollbar-thumb:hover { background-color: var(--muted-foreground); }
        .ir-resize-handle:hover, .ir-resize-handle.active { background-color: var(--primary); }
      `}</style>

      {/* Toolbar — Search left, Manage Columns + Add Row right, same row, same placement as
          Purchase Order's own grid toolbar (purchase-order-line-grid.tsx). Manage Columns is a
          per-user view preference (doesn't touch the receipt), so it stays available in view mode
          (e.g. an Approved receipt) — only Add Row is edit-only. */}
      <div className={cn(HEADER_H, "flex items-center justify-between gap-3 border-b border-border px-3")}>
        <div className="relative w-full max-w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search lines..."
            aria-label="Search detail lines"
            className="h-7 border-0 bg-muted/40 pl-8 text-[13px] shadow-none focus-visible:ring-1"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-7 px-2.5 text-[13px]" onClick={gridColumns.manageColumns.openModal}>
            <ListOrdered className="h-3.5 w-3.5 mr-1" />Manage Columns
          </Button>
          {rowsEditable && (
            <Button variant="ghost" size="sm" className="h-7 px-2.5 text-[13px]" onClick={addRow}>
              <Plus className="h-3.5 w-3.5 mr-1" />Add Row
            </Button>
          )}
        </div>
      </div>

      <Table role="grid" aria-label="Purchase receipt detail lines" className="table-fixed" style={{ width: totalTableWidth, minWidth: "100%" }}>
        <colgroup>
          {displayColumnDefs.map((col) => <col key={col.key} style={{ width: gridColumns.getWidth(col.key) }} />)}
          {rowsEditable && <col style={{ width: DEL_W }} />}
        </colgroup>
        <TableHeader>
          <TableRow className={cn(HEADER_H, "bg-slate-700 hover:bg-slate-700 dark:bg-slate-800 dark:hover:bg-slate-800 [&>th]:text-white")}>
            {displayColumnDefs.map((col, i) => {
              const fixed = (FIXED_COLS as GridKey[]).includes(col.key);
              return (
                <TableHead
                  key={col.key}
                  role="columnheader"
                  scope="col"
                  onDragOver={gridColumns.getHeaderDragProps(col.key).onDragOver}
                  onDrop={gridColumns.getHeaderDragProps(col.key).onDrop}
                  className={cn(
                    "relative p-0 text-[11px] font-semibold uppercase tracking-wide text-white",
                    CELL_BORDER, i === 0 && FIRST_COL_BORDER,
                    gridColumns.dragOverColumn === col.key && "bg-primary/15",
                  )}
                >
                  <span
                    title={col.label}
                    draggable={!fixed}
                    onDragStart={gridColumns.getHeaderDragProps(col.key).onDragStart}
                    onDragEnd={gridColumns.getHeaderDragProps(col.key).onDragEnd}
                    data-col={col.key}
                    className={cn(
                      HEADER_H, "flex w-full min-w-0 items-center justify-center truncate text-center", CELL_PAD,
                      !fixed && "cursor-grab active:cursor-grabbing",
                    )}
                  >
                    {col.label}
                  </span>
                  <div
                    className="ir-resize-handle absolute right-0 top-0 h-full w-1.5 cursor-col-resize"
                    onMouseDown={startResize(col.key)}
                    onDoubleClick={() => autoFitColumn(col.key)}
                    title="Drag to resize · double-click to auto-fit"
                    aria-hidden="true"
                  />
                </TableHead>
              );
            })}
            {rowsEditable && <TableHead role="columnheader" aria-label="Delete line actions" className={cn("p-0", CELL_BORDER)} />}
          </TableRow>
        </TableHeader>
        <TableBody>
            {visibleRows.map((r, idx) => {
              const rowBg = idx % 2 === 1 ? "bg-muted/20" : "bg-card";

              const rowEl = (
                <TableRow key={r.clientId} className={cn(ROW_H, "group transition-colors [&>td]:p-0", "hover:bg-muted/60", rowBg)}>
                  {displayColumnDefs.map((col, i) => {
                    const firstBorder = i === 0 ? FIRST_COL_BORDER : undefined;

                    if (isUdfColumnKey(col.key)) {
                      const field = udf.fieldForColumn(col.key);
                      return (
                        <TableCell key={col.key} className={cn(CELL_BORDER, firstBorder)} data-col={col.key}>
                          {field && (
                            <UdfGridCell
                              field={field}
                              value={udf.valueOf(r.__rowId, field.id)}
                              onChange={(v) => r.__rowId != null && udf.setValue(r.__rowId, field.id, v)}
                              readOnly={readOnly}
                              unsavedRow={r.__rowId == null}
                              invalid={udf.isMissing(r.__rowId, field.id)}
                            />
                          )}
                        </TableCell>
                      );
                    }

                    if (col.key === "type") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "type", firstBorder)}>
                          {isActive(r.clientId, "type") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <Select value="inventory" defaultOpen onOpenChange={(open) => !open && setEditing(false)}>
                                <SelectTrigger className={EDITOR_CONTROL}><SelectValue /></SelectTrigger>
                                <SelectContent>{TYPE_OPTIONS.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                              </Select>
                            </div>
                          ) : <div {...staticCellProps(r, "type", "Inventory")} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "itemId") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "itemId", firstBorder)}>
                          <div {...staticCellProps(r, "itemId", r.inventoryId != null ? String(r.inventoryId) : "—", "right", r.inventoryId == null)} />
                        </TableCell>
                      );
                    }

                    // PO NO — read-only, Pending Orders import reference (see LineRow.poReceiptNo
                    // comment above).
                    if (col.key === "poNo") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "poNo", firstBorder)}>
                          <div {...staticCellProps(r, "poNo", r.poReceiptNo || "—", "left", !r.poReceiptNo)} />
                        </TableCell>
                      );
                    }

                    // WORK ORDER — lookup cell: click / Enter / F2 opens the Work Orders List popup
                    // (see activateCell); the × clears the link. Read-only screens show the number only.
                    if (col.key === "workOrderNo") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "workOrderNo", firstBorder)}>
                          <div
                            {...staticCellProps(r, "workOrderNo", r.workOrderNo || "", "left", !r.workOrderNo)}
                            title={r.workOrderNo || (!canEdit("workOrderNo") ? undefined : "Select Work Order")}>
                            {canEdit("workOrderNo") && <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                            <span data-col="workOrderNo" className="min-w-0 flex-1 truncate">{r.workOrderNo || (readOnly ? "—" : "")}</span>
                            {canEdit("workOrderNo") && r.workOrderReceiptItemId != null && (
                              <button
                                type="button" aria-label="Clear Work Order" title="Clear Work Order"
                                className="ml-1 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                onClick={(e) => { e.stopPropagation(); updateRow(r.clientId, { workOrderReceiptItemId: null, workOrderNo: "" }, true); }}>
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </TableCell>
                      );
                    }

                    // CODE — read-only, bound to whichever Inventory item Name's search/select
                    // resolved (see the Name cell below). Never typed directly, never
                    // regenerated. editable:false in COLUMNS already makes activateCell() a
                    // no-op beyond moving the cursor here, so this cell has no editing branch.
                    if (col.key === "code") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "code", firstBorder)}>
                          <div {...staticCellProps(r, "code", r.code || "—", "left", !r.code)} />
                        </TableCell>
                      );
                    }

                    // NAME — the item: click / Enter / F2 opens the Inventory Cards List lookup
                    // dialog (see activateCell); picking a card fills inventoryId + Code + Name
                    // (+ Stock On Hand / Last Purchase Price) through selectItemOnRow. Code stays
                    // read-only, auto-filled from the pick.
                    if (col.key === "name") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "name", firstBorder)}>
                          <div
                            {...staticCellProps(r, "name", r.name || "", "left", !r.name)}
                            title={r.name || (!canEdit("name") ? undefined : "Select Inventory")}>
                            {canEdit("name") && <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                            <span data-col="name" className="min-w-0 flex-1 truncate">{r.name || (readOnly ? "—" : "")}</span>
                          </div>
                        </TableCell>
                      );
                    }

                    // STOCK ON HAND / LAST PURCHASE PRICE — read-only, live values (see the
                    // ColumnDef/LineRow comments above), refreshed whenever Name's selection
                    // changes the row's inventoryId.
                    if (col.key === "stockOnHand") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "stockOnHand", firstBorder)}>
                          <div {...staticCellProps(r, "stockOnHand", r.stockOnHand != null ? r.stockOnHand.toLocaleString() : "—", "right", r.stockOnHand == null)} />
                        </TableCell>
                      );
                    }
                    if (col.key === "lastPurchasePrice") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "lastPurchasePrice", firstBorder)}>
                          <div {...staticCellProps(r, "lastPurchasePrice", r.lastPurchasePrice != null ? r.lastPurchasePrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—", "right", r.lastPurchasePrice == null)} />
                        </TableCell>
                      );
                    }

                    // COLOR — IM_ReceiptItem.ColorCardId (ColorCard.id, text), the exact same
                    // field/master/widget Purchase Order's own line grid already uses for its
                    // "Color" cell (purchase-order-line-grid.tsx) — same AutocompleteTextCell,
                    // same colorOptions (plmApi.colors.list(), global — no item-scoped Color
                    // relationship exists in the DB to filter by; confirmed no such FK on
                    // IM_Item/ColorCard). Selecting an existing option sets colorCardId; typing
                    // free text with no match creates a new ColorCard row (matches PO's own
                    // "custom Color" behavior) so colorCardId always stays a valid FK. Selecting
                    // a new item (selectItemOnRow) resets colorCardId/color so a new item never
                    // inherits the previous item's Color.
                    if (col.key === "color") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "color", firstBorder)}>
                          {isActive(r.clientId, "color") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <AutocompleteTextCell
                                autoFocus
                                value={r.color}
                                options={colorOptions}
                                disabled={readOnly}
                                onChange={(v) => updateRow(r.clientId, { color: v })}
                                onCancel={() => cancelEdit(r.clientId)}
                                onCommit={async (finalValue) => {
                                  setEditing(false);
                                  const text = finalValue.trim();
                                  if (!text) { updateRow(r.clientId, { colorCardId: null, color: "" }, true); return; }
                                  const match = colorOptions.find((c) =>
                                    (c.code || "").toLowerCase() === text.toLowerCase() || (c.name || "").toLowerCase() === text.toLowerCase());
                                  if (match) { updateRow(r.clientId, { colorCardId: match.id, color: match.code || match.name || text }, true); return; }
                                  try {
                                    // Matches the existing Color Card management screen's own
                                    // create payload shape exactly (same as PO's identical cell).
                                    const user = getCurrentUser();
                                    const created: any = await plmApi.colors.create({ code: text, name: text, color: "#000000", branchId: user?.branchId });
                                    setColorOptions((prev) => [...prev, created]);
                                    updateRow(r.clientId, { colorCardId: created.id, color: created.code || created.name || text }, true);
                                  } catch (e: any) {
                                    toast.error(e.message || "Failed to create color");
                                  }
                                }}
                              />
                            </div>
                          ) : <div {...staticCellProps(r, "color", r.color || "—", "left", !r.color)} />}
                        </TableCell>
                      );
                    }

                    // ACCOUNT CODE — the line's GL account (IM_ReceiptItem.GLAccountId). Click /
                    // Enter / F2 types to search the active Chart of Accounts ("Code — Name", by
                    // code or name); the search icon opens the Chart of Accounts screen in selection
                    // mode; × clears it. Only a listed account can be committed — unmatched text is
                    // reverted. The server re-checks every new pick (active, same company).
                    if (col.key === "accountCode") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "accountCode", firstBorder)}>
                          {isActive(r.clientId, "accountCode") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <AutocompleteTextCell
                                autoFocus
                                value={r.glAccountCode}
                                options={glPickerOptions}
                                disabled={readOnly}
                                placeholder="Code or name"
                                popoverClassName="min-w-72"
                                maxResults={50}
                                onChange={(v) => updateRow(r.clientId, { glAccountCode: v })}
                                onCancel={() => cancelEdit(r.clientId)}
                                onSelectOption={(o) => {
                                  setEditing(false);
                                  preEditSnapshotRef.current = null;
                                  const acc = glOptions.find((g) => String(g.id) === String(o.id));
                                  if (acc) applyGlAccount(r.clientId, acc);
                                }}
                                onCommit={(finalValue) => {
                                  const text = finalValue.trim().toLowerCase();
                                  if (!text) { setEditing(false); preEditSnapshotRef.current = null; applyGlAccount(r.clientId, null); return; }
                                  const acc = glOptions.find((g) => g.code.toLowerCase() === text || glLabel(g).toLowerCase() === text);
                                  if (acc) { setEditing(false); preEditSnapshotRef.current = null; applyGlAccount(r.clientId, acc); return; }
                                  const unchanged = r.glAccountId != null && text === (preEditSnapshotRef.current?.glAccountCode ?? "").toLowerCase();
                                  cancelEdit(r.clientId);
                                  if (!unchanged) toast.error(`No active GL account matches "${finalValue.trim()}"`);
                                }}
                              />
                            </div>
                          ) : (
                            <div
                              {...staticCellProps(r, "accountCode", r.glAccountCode || "", "left", !r.glAccountCode)}
                              title={r.glAccountId != null ? glLabel({ code: r.glAccountCode, name: r.glAccountName }) : (readOnly ? undefined : "Select GL Account")}>
                              {!readOnly && (
                                <button
                                  type="button" aria-label="Open Chart of Accounts" title="Open Chart of Accounts (selection)"
                                  className="mr-1.5 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  onClick={(e) => { e.stopPropagation(); glLookupTargetRef.current = r.clientId; openGlLookup(); }}>
                                  <Search className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <span data-col="accountCode" className="min-w-0 flex-1 truncate">{r.glAccountCode || (readOnly ? "—" : "")}</span>
                              {!readOnly && r.glAccountId != null && (
                                <button
                                  type="button" aria-label="Clear GL Account" title="Clear GL Account"
                                  className="ml-1 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  onClick={(e) => { e.stopPropagation(); applyGlAccount(r.clientId, null); }}>
                                  <X className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </TableCell>
                      );
                    }
                    // ACCOUNT NAME — read-only, follows the Account Code pick.
                    if (col.key === "accountName") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "accountName", firstBorder)}>
                          <div {...staticCellProps(r, "accountName", r.glAccountName || "—", "left", !r.glAccountName)} />
                        </TableCell>
                      );
                    }

                    // VARIANT1 — IM_ReceiptItemVariant.InventoryVariantId (-> IM_ItemVariant ->
                    // IM_VariantItem.ItemName for the Variant1Id dimension), the existing
                    // "Variant breakdown" relationship (already fully built as a separate
                    // CRUD — see the itemVariant* API methods) reused here as a simple inline
                    // single-select for the common case: a line with 0 or 1 breakdown rows.
                    // - 0 lines: empty, editable — picking a value creates the one row.
                    // - 1 line: editable — picking a different value updates it.
                    // - >1 lines (a genuine multi-variant split, built via the dedicated
                    //   breakdown dialog elsewhere): shown as "Multiple", disabled — this
                    //   single-value cell must never collapse/corrupt a real breakdown.
                    // Disabled whenever there's no item, the line isn't saved yet (variant rows
                    // need a real IM_ReceiptItem.RecId to attach to), or the item genuinely has
                    // no IM_ItemVariant configuration (options.length === 0) — a clean, honest
                    // empty state rather than a dead-looking-but-technically-active control.
                    if (col.key === "variant1") {
                      const options = r.inventoryId != null ? (itemVariantOptionsByInventoryId[String(r.inventoryId)] ?? []) : [];
                      const hasMultiple = r.variantLines.length > 1;
                      const currentLine = r.variantLines[0];
                      const disabled = readOnly || !r.__rowId || r.inventoryId == null || options.length === 0 || hasMultiple || !api.createItemVariant;
                      const displayValue = hasMultiple ? "Multiple" : (r.variant1Name || "—");
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "variant1", firstBorder)}>
                          {isActive(r.clientId, "variant1") && editing && !disabled ? (
                            <div className={EDITOR_WRAP}>
                              <Select
                                value={currentLine ? String(currentLine.inventoryVariantId) : ""}
                                defaultOpen
                                onOpenChange={(open) => !open && setEditing(false)}
                                onValueChange={async (v) => {
                                  setEditing(false);
                                  if (!inventoryReceiptId || !r.__rowId) return;
                                  const chosen = options.find((o: any) => String(o.id) === v);
                                  try {
                                    if (currentLine) {
                                      const updated: any = await api.updateItemVariant!(inventoryReceiptId, r.__rowId, currentLine.id, { inventoryVariantId: Number(v) });
                                      updateRow(r.clientId, { variantLines: [updated], variant1Name: chosen?.variant1Name ?? "" });
                                    } else {
                                      const created: any = await api.createItemVariant!(inventoryReceiptId, r.__rowId, { inventoryVariantId: Number(v), quantity: num(r.quantity) });
                                      updateRow(r.clientId, { variantLines: [created], variant1Name: chosen?.variant1Name ?? "" });
                                    }
                                  } catch (e: any) {
                                    toast.error(e.message || "Failed to save Variant1");
                                  }
                                }}
                              >
                                <SelectTrigger className={EDITOR_CONTROL}><SelectValue placeholder="—" /></SelectTrigger>
                                <SelectContent>
                                  {options.map((o: any) => <SelectItem key={o.id} value={String(o.id)}>{o.variant1Name || "—"}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            </div>
                          ) : <div {...staticCellProps(r, "variant1", displayValue, "left", displayValue === "—")} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "explanation") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "explanation", firstBorder)}>
                          {isActive(r.clientId, "explanation") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus value={r.explanation} disabled={readOnly}
                                onChange={(v) => updateRow(r.clientId, { explanation: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "explanation", r.explanation || "—", "left", !r.explanation)} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "specialCode") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "specialCode", firstBorder)}>
                          {isActive(r.clientId, "specialCode") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus value={r.specialCode} disabled={readOnly}
                                onChange={(v) => updateRow(r.clientId, { specialCode: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "specialCode", r.specialCode || "—", "left", !r.specialCode)} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "quantity") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "quantity", firstBorder)}>
                          {isActive(r.clientId, "quantity") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus type="number" align="right" value={r.quantity} disabled={readOnly} decimalKey="quantity"
                                onChange={(v) => updateRow(r.clientId, { quantity: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "quantity", fmtCell(r.quantity), "right", r.quantity === "")} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "unit") {
                      // Scoped to the selected item's own configured units (IM_ItemUnitItemSize)
                      // — not every MD_UnitSetItem in the database. Empty until an item is
                      // picked, same restriction purchase-order-line-grid.tsx's own Unit cell
                      // already applies.
                      const rowUnitOptions = r.inventoryId != null ? (itemUnitsByInventoryId[String(r.inventoryId)] ?? []) : [];
                      // Base Unit + Unit Conversion display hint (spec Section 9) — same additive
                      // tooltip as purchase-order-line-grid.tsx's own Unit cell, reusing the same
                      // unitFactor/unitDivisor/isMainUnit fields listItemUnits now returns.
                      const selectedUnit = rowUnitOptions.find((u: any) => String(u.id) === String(r.unitId));
                      const baseUnit = rowUnitOptions.find((u: any) => u.isMainUnit);
                      const conversionHint = selectedUnit && !selectedUnit.isMainUnit && baseUnit && selectedUnit.unitFactor && selectedUnit.unitDivisor
                        ? `${selectedUnit.unitFactor} ${selectedUnit.code || selectedUnit.name} = ${selectedUnit.unitDivisor} ${baseUnit.code || baseUnit.name}`
                        : undefined;
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "unit", firstBorder)}>
                          {isActive(r.clientId, "unit") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <Select value={r.unitId != null ? String(r.unitId) : ""} defaultOpen
                                onOpenChange={(open) => !open && setEditing(false)}
                                onValueChange={(v) => { const m = rowUnitOptions.find((u) => String(u.id) === v); updateRow(r.clientId, { unitId: Number(v), unit: m?.code || m?.name || "" }, true); setEditing(false); }}>
                                <SelectTrigger className={EDITOR_CONTROL}><SelectValue placeholder="—" /></SelectTrigger>
                                <SelectContent>{rowUnitOptions.map((u) => <SelectItem key={u.id} value={String(u.id)}>{u.code || u.name}</SelectItem>)}</SelectContent>
                              </Select>
                            </div>
                          ) : <div {...staticCellProps(r, "unit", r.unit || "—", "left", !r.unit)} title={conversionHint || (r.unit || "—")} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "price") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "price", firstBorder)}>
                          {isActive(r.clientId, "price") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus type="number" align="right" value={r.price} disabled={readOnly} decimalKey="unit-price"
                                onChange={(v) => updateRow(r.clientId, { price: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "price", fmtCell(r.price), "right", r.price === "")} />}
                        </TableCell>
                      );
                    }

                    if (col.key === "forex") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "forex", firstBorder)}>
                          {isActive(r.clientId, "forex") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <Select value={r.forexId != null ? String(r.forexId) : ""} defaultOpen
                                onOpenChange={(open) => !open && setEditing(false)}
                                onValueChange={(v) => { const m = forexOptions.find((f) => String(f.id) === v); updateRow(r.clientId, { forexId: Number(v), forexCode: m?.code || m?.name || "" }, true); setEditing(false); }}>
                                <SelectTrigger className={EDITOR_CONTROL}><SelectValue placeholder="—" /></SelectTrigger>
                                <SelectContent>{forexOptions.map((f) => <SelectItem key={f.id} value={String(f.id)}>{f.code || f.name}</SelectItem>)}</SelectContent>
                              </Select>
                            </div>
                          ) : <div {...staticCellProps(r, "forex", r.forexCode || "—", "left", !r.forexCode)} />}
                        </TableCell>
                      );
                    }

                    // GROSS WEIGHT (Gross Quantity) — plain editable numeric, identical
                    // structure to Quantity/Price above (the fix for the reported bug: this used
                    // to fall through to the generic read-only branch below).
                    if (col.key === "grossQuantity") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "grossQuantity", firstBorder)}>
                          {isActive(r.clientId, "grossQuantity") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus type="number" align="right" value={r.grossQuantity} disabled={readOnly} decimalKey="quantity"
                                onChange={(v) => updateRow(r.clientId, { grossQuantity: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "grossQuantity", fmtCell(r.grossQuantity), "right", r.grossQuantity === "")} />}
                        </TableCell>
                      );
                    }

                    // VAT (I/E) — Select bound to vatIncluded, same Exclusive/Inclusive hardcoded
                    // two-value convention as purchase-order-line-grid.tsx's own vatType cell (no
                    // lookup table exists for this there either).
                    if (col.key === "vatIE") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "vatIE", firstBorder)}>
                          {isActive(r.clientId, "vatIE") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <Select value={r.vatIncluded ? "Inclusive" : "Exclusive"} defaultOpen
                                onOpenChange={(open) => !open && setEditing(false)}
                                onValueChange={(v) => { updateRow(r.clientId, { vatIncluded: v === "Inclusive" ? 1 : 0 }, true); setEditing(false); }}>
                                <SelectTrigger className={EDITOR_CONTROL}><SelectValue /></SelectTrigger>
                                <SelectContent><SelectItem value="Exclusive">Exclusive</SelectItem><SelectItem value="Inclusive">Inclusive</SelectItem></SelectContent>
                              </Select>
                            </div>
                          ) : <div {...staticCellProps(r, "vatIE", r.vatIncluded ? "Inclusive" : "Exclusive", "left")} />}
                        </TableCell>
                      );
                    }

                    // VAT % — editable numeric, same pattern as Quantity/Price, feeds recalc().
                    if (col.key === "vatPct") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "vatPct", firstBorder)}>
                          {isActive(r.clientId, "vatPct") && editing ? (
                            <div className={EDITOR_WRAP}>
                              <EditableGridInput autoFocus type="number" align="right" value={r.vatRate} disabled={readOnly}
                                onChange={(v) => updateRow(r.clientId, { vatRate: v })}
                                onBlur={() => { persistRow(r.clientId, r); setEditing(false); }}
                                onKeyDown={(e) => handleEditorKeyDown(e, r)} className={EDITOR_CONTROL} />
                            </div>
                          ) : <div {...staticCellProps(r, "vatPct", fmtCell(r.vatRate), "right", r.vatRate === "")} />}
                        </TableCell>
                      );
                    }

                    // ITEM AMOUNT / ITEM NET TOTAL — computed (recalc()), read-only, same fmt2
                    // convention as PO's own Price/Item Amount cells. No editor branch: these
                    // are derived, never directly typed into, exactly like PO's price/itemAmount.
                    if (col.key === "itemAmount") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "itemAmount", firstBorder)}>
                          <div {...staticCellProps(r, "itemAmount", fmt2(r.itemTotal), "right")} />
                        </TableCell>
                      );
                    }
                    if (col.key === "itemNetTotal") {
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, "itemNetTotal", firstBorder)}>
                          <div {...staticCellProps(r, "itemNetTotal", fmt2(r.netItemTotal), "right")} />
                        </TableCell>
                      );
                    }

                    // VAT Amount / VAT Base: calculated, read-only — the line's amount, VAT % and I/E by
                    // the shared rule (lib/legacy-erp/vat.ts), the same split the server stores and posts.
                    if (col.key === "vatAmount" || col.key === "vatBase") {
                      const split = isBlankLine(r) ? null : vatLine({ quantity: r.quantity, grossQuantity: r.grossQuantity, unitPrice: r.price, vatRate: r.vatRate, vatIncluded: r.vatIncluded }, amountDecimals);
                      const shown = split ? fmtNum(col.key === "vatAmount" ? split.vat : split.base) : "—";
                      return (
                        <TableCell key={col.key} className={cellCls(r.clientId, col.key, firstBorder)}>
                          <div {...staticCellProps(r, col.key, shown, "right", shown === "—")} data-testid={col.key === "vatAmount" ? "line-vat-amount" : undefined} />
                        </TableCell>
                      );
                    }

                    // Every remaining catalog column: real-data-when-available, read-only cell.
                    const value = extraValue(col as ColumnDef, r.extra);
                    return (
                      <TableCell key={col.key} className={cellCls(r.clientId, col.key, firstBorder)}>
                        <div {...staticCellProps(r, col.key, value, col.align, value === "—")} />
                      </TableCell>
                    );
                  })}

                  {rowsEditable && (
                    <TableCell className={cn("text-center", CELL_BORDER)}>
                      <div className="flex h-full items-center justify-center gap-0.5">
                        {!isBlankLine(r) && <CopyLineButton className="h-6 w-6" iconClassName="h-4 w-4" onCopy={() => copyRow(r.clientId)} />}
                        {rows.length > 1 && (
                          <Trash2 role="button" tabIndex={0} aria-label="Delete line"
                            onClick={() => setPendingDeleteId(r.clientId)}
                            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setPendingDeleteId(r.clientId); } }}
                            className="h-4 w-4 cursor-pointer text-muted-foreground outline-none hover:text-destructive focus-visible:text-destructive" />
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
              return <RowContextMenu key={r.clientId} actions={getLineRowActions(r)}>{rowEl}</RowContextMenu>;
            })}
          </TableBody>
        </Table>

      {/* Footer — Total Records / Total Quantity / Total Amount, plus the selected item's Stock
          on Hand / Last Purchase Price. Same markup/placement as Purchase Order's own grid
          footer (purchase-order-line-grid.tsx) so this reads as the same feature, not a
          lookalike rebuilt from scratch. */}
      <div className={cn(HEADER_H, "flex items-center justify-end gap-5 px-3 text-[13px]", hideFooter && "hidden")}>
        <span className="text-muted-foreground">Total Records <span className="ml-1.5 font-semibold text-foreground tabular-nums">{totalRecords}</span></span>
        <span className="text-muted-foreground">Total Quantity <span className="ml-1.5 font-semibold text-foreground tabular-nums">{totalQuantity.toLocaleString(undefined, { maximumFractionDigits: 4 })}</span></span>
        <span className="text-muted-foreground">Total Amount <span className="ml-1.5 font-semibold text-foreground tabular-nums">{totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span></span>
        {showStock && (
          <span className="border-l border-border pl-5 text-muted-foreground">
            Stock on Hand
            <span className="ml-1.5 font-semibold text-foreground tabular-nums">
              {(stockRow!.stockOnHand ?? 0).toLocaleString()}{stockRow!.unit ? ` ${stockRow!.unit}` : ""}
            </span>
          </span>
        )}
        {showStock && stockRow!.lastPurchasePrice != null && (
          <span className="border-l border-border pl-5 text-muted-foreground">
            Last Purchase Price
            <span className="ml-1.5 font-semibold text-foreground tabular-nums">
              {stockRow!.lastPurchasePrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </span>
        )}
      </div>

      <AlertDialog open={pendingDeleteId !== null} onOpenChange={(open) => !open && setPendingDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this line?</AlertDialogTitle>
            <AlertDialogDescription>This removes the line item. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90"
              onClick={() => { if (pendingDeleteId !== null) removeRow(pendingDeleteId); setPendingDeleteId(null); }}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ManageColumnsModal
        state={gridColumns.manageColumns}
        fixedColumns={FIXED_COLS}
        columns={gridColumnDefs}
        description="Show, hide and reorder columns. Type, Code and Name are required and always stay first."
      />

      <InventoryCardsLookupDialog
        open={inventoryLookupClientId !== null}
        onOpenChange={(open) => !open && setInventoryLookupClientId(null)}
        onSelect={(card) => { if (inventoryLookupClientId) selectInventoryCard(inventoryLookupClientId, card); }}
      />

      <WorkOrdersLookupDialog
        open={woLookupClientId !== null}
        onOpenChange={(open) => !open && setWoLookupClientId(null)}
        onSelect={(w: any) => { if (woLookupClientId) void selectWorkOrder(woLookupClientId, { id: w.id, name: w.workOrderNo }); }}
      />

      <GenerateSerialCardsDialog
        open={serialCardsItemId != null}
        onOpenChange={(open) => !open && setSerialCardsItemId(null)}
        receiptId={inventoryReceiptId}
        itemId={serialCardsItemId}
      />
    </div>
  );
});
