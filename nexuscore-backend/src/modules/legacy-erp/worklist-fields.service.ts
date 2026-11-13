import { Injectable } from '@nestjs/common';
import { HEADER_COLUMNS as PURCHASE_RECEIPT_COLUMNS, ITEM_COLUMNS as PURCHASE_RECEIPT_ITEM_COLUMNS } from './inventory-receipt.service';
import { HEADER_COLUMNS as YARN_CARD_COLUMNS } from './yarn-card.service';
import { HEADER_COLUMNS as FABRIC_CARD_COLUMNS } from './fabric-card.service';
import { HEADER_COLUMNS as CURRENT_ACCOUNT_COLUMNS } from './account.service';
import { WAREHOUSE_COLUMNS } from './warehouse.service';
import { HEADER_COLUMNS as FINANCIAL_RECEIPT_COLUMNS } from './fi-receipt.service';
import { HEADER_COLUMNS as TRIM_CARD_COLUMNS } from './trim-card.service';
import { HEADER_COLUMNS as TRIM_INVENTORY_CARD_COLUMNS } from './trim-inventory-card.service';
import { HEADER_COLUMNS as PURCHASE_ORDER_COLUMNS } from './purchase-order.service';
import { HEADER_COLUMNS as CONTRACT_COLUMNS } from './contract.service';
import { HEADER_COLUMNS as SIZE_SET_COLUMNS } from './size-set.service';
import { HEADER_COLUMNS as UNIT_SET_COLUMNS } from './unit-set.service';
import { INVENTORY_CARD_COLUMNS } from './inventory-card.service';
import { HEADER_COLUMNS as WORK_ORDER_COLUMNS } from './work-order.service';
import { HEADER_COLUMNS as PACKING_LIST_COLUMNS } from './packing-list.service';
import { INVOICE_WORKLIST_COLUMNS } from './invoice.service';
import { BANK_RECEIPT_WORKLIST_COLUMNS } from './bank-receipt.service';
import { CURRENT_ACCOUNT_RECEIPT_WORKLIST_COLUMNS } from './current-account-receipt.service';

export type WorklistSourceKey =
  | 'purchase-receipt' | 'purchase-receipt-item' | 'yarn-card' | 'fabric-card' | 'current-account' | 'warehouse' | 'financial-receipt'
  | 'trim-card' | 'trim-inventory-card' | 'purchase-order' | 'contract' | 'size-set' | 'unit-set' | 'inventory-card'
  | 'work-order' | 'subcontract-type' | 'subcontract-receipt' | 'script' | 'packing-list' | 'invoice'
  | 'bank-receipt' | 'current-account-receipt';

// Subcontract Type / Subcontract Receipt — the two real columns on MD_SubcontractType/
// MD_SubcontractReceipt (see legacy-master-lookup.service.ts's TABLES config for the master CRUD
// side of these same two tables). Declared inline rather than imported from that service, which
// only exports column NAMES as string literals inside its TABLES config, not a reusable array —
// same "just the real column names" convention as every other SOURCES entry below.
const SUBCONTRACT_TYPE_COLUMNS = ['SubcontractTypeCode', 'SubcontractTypeName'] as const;
const SUBCONTRACT_RECEIPT_COLUMNS = ['SubcontractReceiptCode', 'SubcontractReceiptName'] as const;

export interface WorklistSourceFields {
  source: WorklistSourceKey;
  label: string;
  fields: readonly string[];
}

// Read-only field metadata for every Legacy ERP "Customize Worklist" designer — originally just
// the Receipt & Master Data screen (see receipt-master-data/page.tsx + worklist-design-modal.tsx),
// now shared by every per-entity list screen too. No DB query — this just re-exposes each owning
// service's own already-existing raw column list (the exact same PascalCase names each screen's
// own SELECT already returns as row keys), so the worklist picker and the grid always agree on
// what a given field key means. No new table, no new column, no duplicated data source.
const SOURCES: WorklistSourceFields[] = [
  { source: 'purchase-receipt', label: 'Purchase Receipt List', fields: PURCHASE_RECEIPT_COLUMNS },
  // Related Receipt Import (Purchase Return -> Current Account -> Import Related Receipt) is the
  // one screen that needs line-level Purchase Receipt fields, not just the header ones the
  // "purchase-receipt" source above already covers for Receipt & Master Data's own flat grid.
  // Reuses inventory-receipt.service.ts's own ITEM_COLUMNS wholesale — same convention as every
  // other entry here — rather than a hand-picked subset.
  { source: 'purchase-receipt-item', label: 'Purchase Receipt Item List', fields: PURCHASE_RECEIPT_ITEM_COLUMNS },
  { source: 'yarn-card', label: 'Yarn Card List', fields: YARN_CARD_COLUMNS },
  // Fabric/Trim cards keep their Unit only on the Unit tab (no Unit column in their own header
  // columns), so "UnitId" is offered here too — worklist-rows.service.ts displays it as the item's
  // Base Unit name, the same value Yarn's UnitId shows.
  { source: 'fabric-card', label: 'Fabric Card List', fields: [...FABRIC_CARD_COLUMNS, 'UnitId'] },
  { source: 'current-account', label: 'Current Account List', fields: CURRENT_ACCOUNT_COLUMNS },
  { source: 'warehouse', label: 'Warehouse List', fields: WAREHOUSE_COLUMNS },
  { source: 'financial-receipt', label: 'Financial Receipt List', fields: FINANCIAL_RECEIPT_COLUMNS },
  { source: 'trim-card', label: 'Trim Card List', fields: TRIM_CARD_COLUMNS },
  { source: 'trim-inventory-card', label: 'Trim Inventory Card List', fields: [...TRIM_INVENTORY_CARD_COLUMNS, 'UnitId'] },
  { source: 'purchase-order', label: 'Purchase Order List', fields: PURCHASE_ORDER_COLUMNS },
  { source: 'contract', label: 'Contract List', fields: CONTRACT_COLUMNS },
  { source: 'size-set', label: 'Size List', fields: SIZE_SET_COLUMNS },
  { source: 'unit-set', label: 'Unit Set List', fields: UNIT_SET_COLUMNS },
  { source: 'inventory-card', label: 'Inventory Card List', fields: INVENTORY_CARD_COLUMNS },
  // Work Orders List — MA_WorkOrder's own header columns (work-order.service.ts), every one of
  // which that screen's existing list() already returns on each row; like Inventory Card List, a
  // custom worklist there is a client-side projection of those rows (no resolve() round-trip).
  { source: 'work-order', label: 'Work Order List', fields: WORK_ORDER_COLUMNS },
  // Packing List — IM_PackagingList header columns (packing-list.service.ts); list() rows carry every
  // one, so a custom worklist is a client-side projection like Work Order List above.
  { source: 'packing-list', label: 'Packing List', fields: PACKING_LIST_COLUMNS },
  // Invoices (all 18 invoice-type lists) — IM_Invoice header columns (invoice.service.ts); list() rows
  // carry every one, so a custom worklist is a client-side projection like Packing List above.
  { source: 'invoice', label: 'Invoice List', fields: INVOICE_WORKLIST_COLUMNS },
  // Finance › General Ledger › Bank Receipts / Current Account Receipts — header columns their list()
  // rows carry, so a custom worklist is a client-side projection (like Invoices above).
  { source: 'bank-receipt', label: 'Bank Receipt List', fields: BANK_RECEIPT_WORKLIST_COLUMNS },
  { source: 'current-account-receipt', label: 'Current Account Receipt List', fields: CURRENT_ACCOUNT_RECEIPT_WORKLIST_COLUMNS },
  // Joined targets ONLY (see worklist-rows.service.ts's RELATIONSHIPS['purchase-receipt']) — a
  // worklist field with one of these sources resolves the real Name via a LEFT JOIN off the raw
  // SubcontractTypeId/SubcontractReceiptId columns already on IM_Receipt (Standard's own "Add
  // Record" grid still shows the raw id from the 'purchase-receipt' self-source unchanged; this
  // is an additional, human-readable alternative, not a replacement).
  { source: 'subcontract-type', label: 'Subcontract Type', fields: SUBCONTRACT_TYPE_COLUMNS },
  { source: 'subcontract-receipt', label: 'Subcontract Receipt', fields: SUBCONTRACT_RECEIPT_COLUMNS },
  // Script — joined target only (see worklist-rows.service.ts's RELATIONSHIPS['purchase-receipt']
  // .script), the parent Subcontract Order (IM_OrderReceipt, ReceiptType=3) a Subcontract Receipt
  // references via its own new ScriptId column. Reuses Purchase Order's own HEADER_COLUMNS
  // wholesale (same table, same columns — see order-types.config.ts) exactly like the existing
  // 'purchase-order' source already does for Subcontract Order's own self-source fields.
  { source: 'script', label: 'Script (Subcontract Order)', fields: PURCHASE_ORDER_COLUMNS },
];

// Scopes the field picker to one screen's own source(s) when that screen's page.tsx passes its
// own `primaryTable` as `primary` (see worklist-fields.controller.ts). Receipt & Master Data /
// Financial Receipt & Master Data never pass `primary`, so `list()` keeps returning every source
// for them exactly as before — this is purely additive. Keyed by the same screen-specific
// `primaryTable` strings worklist-rows.service.ts's LIST_SCREEN_TABLES uses, so a page only ever
// needs to know its own one key.
const ALLOWED_SOURCES_BY_PRIMARY: Partial<Record<string, WorklistSourceKey[]>> = {
  'yarn-card-list': ['yarn-card'],
  'fabric-card-list': ['fabric-card'],
  'trim-inventory-card-list': ['trim-inventory-card'],
  'current-account-list': ['current-account'],
  'warehouse-list': ['warehouse'],
  'trim-card-list': ['trim-card'],
  'purchase-order-list': ['purchase-order'],
  // Subcontract Order shares Purchase Order's exact same IM_OrderReceipt HEADER_COLUMNS (same
  // table, same columns) — reuses the 'purchase-order' source as-is rather than a new one.
  'subcontract-order-list': ['purchase-order'],
  'size-set-list': ['size-set'],
  'unit-set-list': ['unit-set'],
  'purchase-contract-list': ['contract'],
  'sale-contract-list': ['contract'],
  'inventory-card-list': ['inventory-card'],
  'work-order-list': ['work-order'],
  'packing-list-list': ['packing-list'],
  'receipt-invoice-list': ['invoice'],
  'bank-receipt-list': ['bank-receipt'],
  'current-account-receipt-list': ['current-account-receipt'],
  // Purchase Return's "Import Related Receipt" dialog — not itself a *-list screen (it's a
  // selection dialog, not a page with a table-key), so it gets its own explicit primary key
  // rather than reusing "purchase-receipt-list" (which doesn't exist — Purchase Receipt has no
  // Customize Worklist of its own today). Both header and item fields are relevant here, unlike
  // every other entry above which only ever needs one source.
  'related-receipt-import': ['purchase-receipt', 'purchase-receipt-item'],
};

/** Sources offered only to the screens that name them in ALLOWED_SOURCES_BY_PRIMARY. */
const SCOPED_ONLY = new Set<WorklistSourceKey>(['invoice', 'bank-receipt', 'current-account-receipt']);

@Injectable()
export class WorklistFieldsService {
  list(primary?: string): WorklistSourceFields[] {
    // The invoice source only exists for the invoice lists: Receipt & Master Data and the other
    // unscoped designers keep exactly the sources they offered before it was added.
    const unscoped = SOURCES.filter((sf) => !SCOPED_ONLY.has(sf.source));
    if (!primary) return unscoped;
    const allowed = ALLOWED_SOURCES_BY_PRIMARY[primary];
    if (!allowed) return unscoped; // unrecognized primary — fail open to today's unrestricted behavior
    return SOURCES.filter((sf) => allowed.includes(sf.source));
  }
}
