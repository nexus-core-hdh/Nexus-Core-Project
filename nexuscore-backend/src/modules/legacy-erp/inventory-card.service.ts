import { ListPaging, runLegacyList } from './list-paging.util';
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeRawRow } from './raw-row.util';
import { getColumnTypeMap } from './legacy-db-types.util';
import { screenKeyFor } from './inventory-receipt.service';
import { baseQuantitySql, baseQuantityJoinSql, fromBaseQuantitySql, unitConversionIssueSql } from './unit-conversion.util';
import { STOCK_IN_RECEIPT_TYPES, STOCK_OUT_RECEIPT_TYPES } from './receipt-types.config';
import { currentLegacyCompany } from './legacy-company-scope';

/** Receipt types whose approval workflow is wired to stock (see stockApprovalGateSql). */
export const STOCK_APPROVAL_GATED_TYPES = [2, 122, 16, 101] as const;

// Approval gate for every stock figure (Stock on Hand here, Item Statement's ledger) — moved here
// unchanged from item-statement.service.ts's own inline filter. Purchase Receipt/Return (2/122),
// Counting Stock Receipt (16 — adds stock) and Counting Stockovers Receipt (101 — takes stock out),
// both user decisions 2026-11-28, have an approval workflow wired to stock; a receipt of one of these types sitting at
// pending_approval/rejected (an ApprovalRequest row with status <> 'approved') doesn't move stock
// yet. A receipt with no ApprovalRequest row at all always counts (see stockSumSql's APPROVAL
// GATE comment). Every other type passes through ungated.
export function stockApprovalGateSql(recAlias: string): Prisma.Sql {
  const rec = Prisma.raw(`"${recAlias}"`);
  const gated = STOCK_APPROVAL_GATED_TYPES.map((t) => Prisma.sql`(${rec}."ReceiptType" = ${t} AND NOT EXISTS (
      SELECT 1 FROM "ApprovalRequest" ar
      WHERE ar."screenKey" = ${screenKeyFor(t)} AND ar."transactionId" = ${rec}."RecId"::text AND ar."status" <> 'approved'
    ))`);
  return Prisma.sql`(
    ${rec}."ReceiptType" NOT IN (${Prisma.join([...STOCK_APPROVAL_GATED_TYPES])})
    OR ${Prisma.join(gated, ' OR ')}
  )`;
}

// Read-only aggregation over the three existing IM_Item-based inventory cards (Fabric, Yarn,
// Trim) for the "Inventory Card List" screen — a UNION ALL of the same three AccessCode-
// scoped slices fabric-card.service.ts / yarn-card.service.ts / trim-inventory-card.service.ts
// already query individually, not a new table or materialized view: nothing here can drift
// out of sync with those services, because it reads the exact same rows they do.
//
// Unit resolution is unified across all three cards: the item's Base Unit, resolved the same
// way for Fabric, Yarn and Trim — from the shared "unit" satellite tab (IM_ItemUnitItemSize
// -> MD_UnitSetItem, the same table yarn-card-satellites.service.ts's own 'unit' tab writes),
// preferring whichever row is flagged the item's Main Unit (IsMainUnit), falling back to the
// first one. This is the same Base Unit concept the "Base Unit + Unit Conversion" feature
// (unit-conversion.util.ts) uses everywhere else — Yarn previously showed IM_Item.UnitId's
// MD_UnitSet name instead, a different/legacy field that isn't the configured Base Unit.
//
// InsertedBy resolves against the real Users/Auth table ("User", the same one every other
// part of NexusCore signs in against) via IM_Item.InsertedByUserId — a separate, additive
// column from the legacy InsertedBy integer (which every fabric/yarn/trim-card.service.ts
// create() populates from CurrentUser('id'), a real uuid, unlike the legacy InsertedBy int
// which Number(uuid) always collapses to a meaningless fallback). Falls back to "Unknown
// User" when the column is null (record created before this column existed) or the user was
// deleted since — never a fabricated placeholder like "User #1".
// An Inventory item's Unit as the Inventory Card list shows it: its Main Unit (else first unit) from
// the item's unit tab (IM_ItemUnitItemSize -> MD_UnitSetItem.UnitName). A LATERAL join exposing
// "unit_lookup"."unitName" for the IM_Item row aliased `itemAlias`. Shared so every reader of an
// item's Unit (this list, Costing Raw Material lines) resolves the same value.
export function itemUnitNameLateral(itemAlias: string): Prisma.Sql {
  const item = Prisma.raw(`"${itemAlias}"`);
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT usi."UnitName" AS "unitName"
      FROM "IM_ItemUnitItemSize" iuis
      JOIN "MD_UnitSetItem" usi ON usi."RecId" = iuis."UnitItemId"
      WHERE iuis."InventoryId" = ${item}."RecId" AND iuis."IsDeleted" = 0
      ORDER BY iuis."IsMainUnit" DESC NULLS LAST, iuis."RecId" ASC
      LIMIT 1
    ) unit_lookup ON true`;
}

// --- Stock Value ------------------------------------------------------------------------------
// Stock Value = Stock In Hand × the item's existing receipt price — no new costing method:
//  - Stock In Hand: the one existing stock formula (stockSumSql below — approved, non-deleted
//    receipt lines, converted to the item's Base Unit, IN types added, OUT types subtracted);
//  - price: the UnitPrice already stored on the item's most recent priced stock-IN receipt line
//    (IM_ReceiptItem.UnitPrice — e.g. a Purchase Receipt), approval-gated like stock, latest by
//    receipt date. A line's UnitPrice is per that line's own unit, so it is expressed per Base Unit
//    with the same per-item conversion stock uses (UnitPrice × UnitFactor / UnitDivisor) before
//    multiplying by the Base-Unit stock. Lines whose unit cannot be converted are skipped, exactly
//    as stock skips them.
// No stock in hand (0 or negative) → value 0. Stock but no priced receipt → value null (shown as
// "—", never a made-up 0).
export interface StockValuation {
  stockOnHand: number;
  stockUnit: string | null;
  stockUnitPrice: number | null;
  stockValue: number | null;
  stockPriceReceiptNo: string | null;
  stockPriceReceiptDate: string | null;
}

export function stockPriceSql(itemRef: Prisma.Sql, legacyCompanyId: number | Prisma.Sql) {
  const inTypes = Prisma.join([...STOCK_IN_RECEIPT_TYPES]);
  return Prisma.sql`
    SELECT ${fromBaseQuantitySql(Prisma.sql`ri."UnitPrice"`, 'pu')} AS "price",
           rec."ReceiptNo" AS "receiptNo", rec."ReceiptDate" AS "receiptDate"
    FROM "IM_ReceiptItem" ri
    JOIN "IM_Receipt" rec ON rec."RecId" = ri."InventoryReceiptId" AND rec."IsDeleted" = 0
    ${baseQuantityJoinSql(Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'pu')}
    WHERE ri."InventoryId" = ${itemRef} AND ri."IsDeleted" = 0
      AND rec."ReceiptType" IN (${inTypes})
      AND ri."UnitPrice" > 0
      AND rec."CompanyId" = ${legacyCompanyId}
      AND ${stockApprovalGateSql('rec')}
      AND ${unitConversionIssueSql(Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'pu')} IS NULL
    ORDER BY rec."ReceiptDate" DESC NULLS LAST, rec."RecId" DESC, ri."RecId" DESC
    LIMIT 1`;
}

/**
 * Scalar SQL twins of loadStockValuations, for report sources (one value per item row):
 *  - itemBaseUnitNameSql: the item's Base Unit exactly as itemUnitNameLateral resolves it;
 *  - stockUnitPriceSql: the per-Base-Unit price from stockPriceSql (null when never priced);
 *  - stockValueSql: 0 when nothing is in hand, null when in hand but never priced, else
 *    round(stock × price, 2) — the same rule as loadStockValuations.
 */
export function itemBaseUnitNameSql(itemRef: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT usi."UnitName" FROM "IM_ItemUnitItemSize" iuis
      JOIN "MD_UnitSetItem" usi ON usi."RecId" = iuis."UnitItemId"
      WHERE iuis."InventoryId" = ${itemRef} AND iuis."IsDeleted" = 0
      ORDER BY iuis."IsMainUnit" DESC NULLS LAST, iuis."RecId" ASC LIMIT 1)`;
}
export function stockUnitPriceSql(itemRef: Prisma.Sql, legacyCompanyId: number | Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT sp."price" FROM (${stockPriceSql(itemRef, legacyCompanyId)}) sp)`;
}
export function stockValueSql(itemRef: Prisma.Sql, legacyCompanyId: number | Prisma.Sql): Prisma.Sql {
  const qty = Prisma.sql`COALESCE((SELECT sq."qty" FROM (${stockOnHandSumSql(itemRef, legacyCompanyId)}) sq), 0)`;
  return Prisma.sql`(CASE WHEN ${qty} <= 0 THEN 0 ELSE round((${qty} * ${stockUnitPriceSql(itemRef, legacyCompanyId)})::numeric, 2) END)`;
}

/** Stock valuation for a batch of items (one query, however many ids) — e.g. one list page. */
export async function loadStockValuations(prisma: PrismaService, itemIds: number[]): Promise<Map<number, StockValuation>> {
  const ids = [...new Set(itemIds.filter((v) => Number.isInteger(v) && v > 0))];
  const out = new Map<number, StockValuation>();
  if (!ids.length) return out;
  // Company isolation: stock and price from the current company's receipts only.
  const { legacyCompanyId } = await currentLegacyCompany(prisma);
  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT i."RecId" AS id, COALESCE(stock."qty", 0) AS "qty", unit_lookup."unitName" AS "unit",
           price."price", price."receiptNo", price."receiptDate"
    FROM "IM_Item" i
    ${itemUnitNameLateral('i')}
    LEFT JOIN LATERAL ( ${stockOnHandSumSql(Prisma.sql`i."RecId"`, legacyCompanyId)} ) stock ON true
    LEFT JOIN LATERAL ( ${stockPriceSql(Prisma.sql`i."RecId"`, legacyCompanyId)} ) price ON true
    WHERE i."RecId" IN (${Prisma.join(ids)})`);
  for (const r of rows) {
    const qty = Number(r.qty ?? 0);
    const price = r.price === null || r.price === undefined ? null : Number(r.price);
    out.set(Number(r.id), {
      stockOnHand: qty,
      stockUnit: r.unit ?? null,
      stockUnitPrice: price,
      // Nothing in hand (zero, or negative where issues exceed receipts) → value 0; the negative
      // quantity itself stays visible in stockOnHand.
      stockValue: qty <= 0 ? 0 : price === null ? null : Math.round(qty * price * 100) / 100,
      stockPriceReceiptNo: r.receiptNo ?? null,
      stockPriceReceiptDate: r.receiptDate ? new Date(r.receiptDate).toISOString().slice(0, 10) : null,
    });
  }
  return out;
}

/**
 * Adds the StockValuation fields to the rows of a card list()/get() result — an array, a paged
 * result ({ rows }), or a single row. One valuation query for all rows; other fields untouched.
 */
export async function withStockValuation<T>(prisma: PrismaService, result: T): Promise<T> {
  const r: any = result;
  const rows: any[] = Array.isArray(r) ? r : Array.isArray(r?.rows) ? r.rows : r && typeof r === 'object' ? [r] : [];
  if (!rows.length) return result;
  const valuations = await loadStockValuations(prisma, rows.map((row) => Number(row.id)));
  for (const row of rows) Object.assign(row, valuations.get(Number(row.id)) ?? { stockOnHand: 0, stockUnit: null, stockUnitPrice: null, stockValue: 0, stockPriceReceiptNo: null, stockPriceReceiptDate: null });
  return result;
}

const SORTABLE_COLUMNS: Record<string, string> = {
  inventoryCode: 'inventoryCode',
  inventoryName: 'inventoryName',
  insertedAt: 'insertedAt',
  insertedBy: 'insertedBy',
};

// Exported for worklist-fields.service.ts (Customize Worklist field-metadata source) — the
// synthetic UNION ALL's own fixed output columns (see list() below), not a real table's raw
// columns like every other *_COLUMNS export in this module. Used only to drive the Worklist
// Design field picker; the frontend resolves a custom worklist for this one screen by
// projecting/reordering the rows its existing list() call already returns (see worklist-rows
// .service.ts's own comment on why this source has no LIST_SCREEN_TABLES entry).
export const INVENTORY_CARD_COLUMNS = [
  'sourceType', 'inventoryCode', 'inventoryName', 'inventoryType', 'unit',
  'stockOnHand', 'lastPurchasePrice', 'insertedAt', 'insertedBy',
  // currentAccount: the item's Current Account NAME (never the id); stockValue: see withStockValuation.
  'currentAccount', 'stockValue',
] as const;

export interface InventoryCardListParams {
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  /** Narrow to one card type (fabric | yarn | trim | fixedasset), applied before paging. */
  sourceType?: string;
}

// Stock on Hand SQL for one item (see the comment on InventoryCardService.stockSumSql, which
// delegates here). Exported so other read-only consumers (the Report Builder's Legacy ERP
// inventory reports) use this exact formula instead of a second, divergent one.
/** Company isolation: `legacyCompanyId` is required — stock is always ONE legacy company's receipts
 *  (IM_Receipt."CompanyId"; receipt lines inherit their receipt's company). */
export function stockOnHandSumSql(itemRef: Prisma.Sql, legacyCompanyId: number | Prisma.Sql): Prisma.Sql {
  const baseQty = baseQuantitySql(Prisma.sql`ri."Quantity"`, Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'ri');
  const inTypes = Prisma.join([...STOCK_IN_RECEIPT_TYPES]);
  const outTypes = Prisma.join([...STOCK_OUT_RECEIPT_TYPES]);
  return Prisma.sql`
    SELECT COALESCE(SUM(
      CASE
        WHEN rec."ReceiptType" IN (${inTypes}) THEN ${baseQty}
        WHEN rec."ReceiptType" IN (${outTypes}) THEN -${baseQty}
        ELSE 0
      END
    ), 0) AS "qty"
    FROM "IM_ReceiptItem" ri
    JOIN "IM_Receipt" rec ON rec."RecId" = ri."InventoryReceiptId" AND rec."IsDeleted" = 0
    ${baseQuantityJoinSql(Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'ri')}
    WHERE ri."InventoryId" = ${itemRef} AND ri."IsDeleted" = 0
      AND rec."ReceiptType" IN (${inTypes}, ${outTypes})
      AND rec."CompanyId" = ${legacyCompanyId}
      AND ${stockApprovalGateSql('rec')}
      AND ${unitConversionIssueSql(Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'ri')} IS NULL
  `;
}

@Injectable()
export class InventoryCardService {
  constructor(private readonly prisma: PrismaService) {}

  // Display-name priority, per spec: User.name, else User.fullName (if that column exists),
  // else CONCAT(firstName, lastName) (if both exist), else "Unknown User" — never a raw id.
  // Built from a live column introspection of "User" (reusing the same pg_catalog lookup
  // legacy-db-types.util.ts already uses for domain-type coercion) rather than hardcoding
  // the assumption that fullName/firstName/lastName exist: today's schema only has `name`,
  // so this resolves to `COALESCE(NULLIF(creator."name",''), 'Unknown User')` — but if
  // fullName or firstName+lastName are ever added to User, this starts using them with zero
  // code changes, and never errors by referencing a column that doesn't exist.
  private async creatorNameExpr(): Promise<Prisma.Sql> {
    const userColumns = await getColumnTypeMap(this.prisma, 'User');
    const tiers: Prisma.Sql[] = [];
    if (userColumns.has('name')) tiers.push(Prisma.sql`NULLIF(creator."name", '')`);
    if (userColumns.has('fullName')) tiers.push(Prisma.sql`NULLIF(creator."fullName", '')`);
    if (userColumns.has('firstName') && userColumns.has('lastName')) {
      tiers.push(Prisma.sql`NULLIF(TRIM(CONCAT(creator."firstName", ' ', creator."lastName")), '')`);
    }
    tiers.push(Prisma.sql`'Unknown User'`);
    return Prisma.sql`COALESCE(${Prisma.join(tiers, ', ')})`;
  }

  async list(params: InventoryCardListParams, paging: ListPaging | null = null) {
    if (params.sortBy && !SORTABLE_COLUMNS[params.sortBy]) {
      throw new BadRequestException(`Cannot sort by "${params.sortBy}"`);
    }

    const conditions: Prisma.Sql[] = [];
    if (params.search) {
      conditions.push(Prisma.sql`("inventoryCode" ILIKE ${`%${params.search}%`} OR "inventoryName" ILIKE ${`%${params.search}%`} OR "inventoryType" ILIKE ${`%${params.search}%`} OR "insertedBy" ILIKE ${`%${params.search}%`})`);
    }
    if (params.sourceType) conditions.push(Prisma.sql`"sourceType" = ${params.sourceType}`);
    const whereSearch = conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.sql``;

    const creatorName = await this.creatorNameExpr();
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;

    // Stock Value (and its price) for the rows of this page — one valuation query, see withStockValuation.
    return withStockValuation(this.prisma, await runLegacyList(this.prisma, {
      select: Prisma.sql`*`,
      from: Prisma.sql`FROM (
        ${this.fabricAndTrimSlice('FABRIC', 'Fabric', 'fabric', creatorName, cid)}
        UNION ALL
        ${this.yarnSlice(creatorName, cid)}
        UNION ALL
        ${this.fabricAndTrimSlice('TRIM', 'Trim', 'trim', creatorName, cid)}
        UNION ALL
        ${this.fabricAndTrimSlice('FIXEDASSET', 'Fixed Asset', 'fixedasset', creatorName, cid)}
      ) combined
      ${whereSearch}`,
      sortable: Object.fromEntries(Object.entries(SORTABLE_COLUMNS).map(([k, col]) => [k, Prisma.sql`${Prisma.raw(`"${col}"`)}`])),
      // Legacy callers pass sortBy/sortDir as their own query params; paged callers via paging.
      defaultSortBy: params.sortBy ?? 'inventoryCode',
      defaultSortDir: params.sortDir === 'desc' ? 'desc' : 'asc',
      // every slice is IM_Item, so "id" (its RecId) is unique across the union
      tiebreak: Prisma.sql`"id"`,
      legacyLimit: 200,
    }, paging, sanitizeRawRow));
  }

  // Fabric, Trim and Fixed Asset share the exact same "no direct Unit column, resolve via the
  // unit satellite tab" shape, so this one query template serves all three — just the
  // AccessCode/display label/sourceType differ. Fixed Asset has no dedicated item master of
  // its own (confirmed via pg_catalog): IM_FixedAssetDepreciation/Expense/Inflation all key
  // off InventoryId -> IM_Item the same way Fabric/Trim/Yarn do, so a Fixed Asset item is
  // just an IM_Item row with AccessCode = 'FIXEDASSET' (0 rows today — no fake data).
  private fabricAndTrimSlice(accessCode: string, label: string, sourceType: string, creatorName: Prisma.Sql, cid: number) {
    return Prisma.sql`
      SELECT
        i."RecId" AS id,
        ${sourceType} AS "sourceType",
        i."InventoryCode" AS "inventoryCode",
        i."InventoryName" AS "inventoryName",
        ${label} AS "inventoryType",
        COALESCE(unit_lookup."unitName", '') AS "unit",
        (SELECT a."CurrentAccountName" FROM "FI_Account" a WHERE a."RecId" = i."CurrentAccountId") AS "currentAccount",
        COALESCE(stock."qty", 0) AS "stockOnHand",
        last_price."price" AS "lastPurchasePrice",
        i."InsertedAt" AS "insertedAt",
        ${creatorName} AS "insertedBy"
      FROM "IM_Item" i
      ${itemUnitNameLateral('i')}
      ${this.stockLateral(cid)}
      ${this.lastPurchasePriceLateral(cid)}
      LEFT JOIN "User" creator ON creator."id" = i."InsertedByUserId"
      WHERE i."IsDeleted" = 0 AND i."AccessCode" = ${accessCode} AND i."CompanyId" = ${cid}
    `;
  }

  private yarnSlice(creatorName: Prisma.Sql, cid: number) {
    return Prisma.sql`
      SELECT
        i."RecId" AS id,
        'yarn' AS "sourceType",
        i."InventoryCode" AS "inventoryCode",
        i."InventoryName" AS "inventoryName",
        'Yarn' AS "inventoryType",
        COALESCE(unit_lookup."unitName", '') AS "unit",
        (SELECT a."CurrentAccountName" FROM "FI_Account" a WHERE a."RecId" = i."CurrentAccountId") AS "currentAccount",
        COALESCE(stock."qty", 0) AS "stockOnHand",
        last_price."price" AS "lastPurchasePrice",
        i."InsertedAt" AS "insertedAt",
        ${creatorName} AS "insertedBy"
      FROM "IM_Item" i
      ${itemUnitNameLateral('i')}
      ${this.stockLateral(cid)}
      ${this.lastPurchasePriceLateral(cid)}
      LEFT JOIN "User" creator ON creator."id" = i."InsertedByUserId"
      WHERE i."IsDeleted" = 0 AND i."AccessCode" = 'YARN' AND i."CompanyId" = ${cid}
    `;
  }

  // Stock on Hand — signed by receipt-types.config.ts's DIRECTION_CLASS, the same map the Item
  // Statement ledger replays (previously hardcoded to Purchase Receipt/Return 2/122 only, which
  // left out e.g. Outside Process Receive/Sent and made Current Stock disagree with the ledger):
  // 'IN' types add, 'OUT' types subtract, 'TRANSFER' nets zero company-wide and 'UNKNOWN' types
  // (no confirmed direction) are never counted. Lines whose unit can't be normalized to the Base
  // Unit (unitConversionIssueSql) are excluded, exactly as the ledger excludes them. Scope:
  // company-wide (no warehouse; no CompanyId filter — no read in this module filters by it),
  // non-deleted line AND header, approval-gated per stockApprovalGateSql.
  //
  // BUG FIX: also requires the owning IM_Receipt header to be non-deleted. removeItem's own
  // IsDeleted=0 filter only ever checked the LINE's own flag — but IM_Receipt.remove() (like
  // every other header/detail pair in this module) soft-deletes only the header, never cascades
  // to its items (confirmed live: several IM_OrderReceipt rows in the dev DB are IsDeleted=1
  // with still-active IsDeleted=0 line items). Without this join, a cancelled/deleted Purchase
  // Receipt or Return's quantity still counted toward Stock on Hand.
  //
  // BUG FIX: filters on the HEADER's "ReceiptType" (rec), not the line item's own denormalized
  // copy (ri."ReceiptType"). inventory-receipt.service.ts's createItem does stamp both the same
  // value at insert time, but confirmed live that at least one existing IM_ReceiptItem row has a
  // stale/mismatched value on the item copy (item ReceiptType=1, its own header ReceiptType=2) —
  // which silently excluded a real Purchase Receipt line from this sum. The header's ReceiptType
  // is the single source of truth for "what kind of receipt this is" everywhere else in this
  // module (list/get/nextReceiptNo all filter on it), so trusting it here instead is strictly
  // more correct, not a new business rule.
  //
  // APPROVAL GATE: gated on the real ApprovalRequest row for this exact receipt (General
  // Settings -> Approval Configuration's screenKey/transactionId, the same table
  // ApprovalService.submit()/approve()/reject() already write — see inventory-receipt.service
  // .ts), NOT on the current live "is approval required" config flag. This distinction matters:
  // a receipt created back when Approval Required was OFF has no ApprovalRequest row at all —
  // NOT EXISTS is true for it, so it keeps counting toward stock forever, exactly as before,
  // even after an admin later turns Approval Required ON for this screen. Only a receipt that
  // actually went through submit() and is sitting at pending_approval/rejected (status <>
  // 'approved') is excluded. This is the one and only place stock is computed (see class
  // comment / final report: there is no separate stored quantity to "not update"), so gating
  // this SUM *is* the enforcement — approval-OFF / never-submitted behavior is untouched.
  // `itemRef` is the correlated `i."RecId"` column reference when embedded in the per-row
  // LATERAL join below, or a literal item id when used as a standalone scalar query (see
  // getStockOnHand, added for item-statement.service.ts) — same SQL text either way, so the
  // two call sites can never silently drift apart into two different stock formulas.
  // Base Unit + Unit Conversion (spec Section 7): two receipts of the same item in different
  // units (e.g. one in Bags, one in Kg) must aggregate into one Stock on Hand figure, in Base
  // Unit — a raw SUM("Quantity") across mixed units is meaningless. Reuses the one conversion
  // formula in unit-conversion.util.ts (the same one purchase-order.service.ts's listPending and
  // inventory-receipt.service.ts's assertPendingQty use) rather than a second stock formula.
  private stockSumSql(itemRef: Prisma.Sql, cid: number) {
    return stockOnHandSumSql(itemRef, cid);
  }

  private stockLateral(cid: number) {
    return Prisma.sql`LEFT JOIN LATERAL ( ${this.stockSumSql(Prisma.sql`i."RecId"`, cid)} ) stock ON true`;
  }

  // Single-item entry point for item-statement.service.ts's "Current Stock" header field and
  // its cross-check against the statement's own transaction-derived closing balance — same
  // formula as the list() grid's "Stock on Hand" column above, just scalar instead of a
  // per-row LATERAL join. Never a second, divergent stock calculation.
  async getStockOnHand(itemId: number): Promise<number> {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const rows = await this.prisma.$queryRaw<any[]>(this.stockSumSql(Prisma.sql`${itemId}`, cid));
    return Number(rows[0]?.qty ?? 0);
  }

  // "Stock Price" has no source anywhere in this schema (no cost/valuation column on IM_Item,
  // no ledger) — approximated here as the most recent UnitPrice actually paid for this item,
  // across either a Purchase Order line or a Purchase Receipt line, whichever is more recent.
  // Exposed as "lastPurchasePrice" (not "stockPrice") so callers surface it honestly as a last-
  // paid-price approximation rather than implying a true costed valuation.
  //
  // BUG FIX: same header-soft-delete gap as stockLateral above, on both sides of the UNION —
  // confirmed live that this was actually surfacing prices from cancelled Purchase Orders
  // (7 of 10 IM_OrderReceipt rows in the dev DB are soft-deleted with still-active items) before
  // this join was added.
  //
  // BUG FIX: the IM_ReceiptItem side also filters on the HEADER's "ReceiptType" (rec), same
  // stale-denormalized-column reasoning as stockLateral above.
  private lastPurchasePriceLateral(cid: number) {
    return Prisma.sql`
      LEFT JOIN LATERAL (
        SELECT p."price"
        FROM (
          SELECT ooi."UnitPrice" AS "price", ooi."InsertedAt" AS "ts"
          FROM "IM_OrderReceiptItem" ooi
          JOIN "IM_OrderReceipt" po ON po."RecId" = ooi."OrderReceiptId" AND po."IsDeleted" = 0 AND po."CompanyId" = ${cid}
          WHERE ooi."InventoryId" = i."RecId" AND ooi."IsDeleted" = 0 AND ooi."UnitPrice" IS NOT NULL
          UNION ALL
          SELECT ri."UnitPrice" AS "price", ri."InsertedAt" AS "ts"
          FROM "IM_ReceiptItem" ri
          JOIN "IM_Receipt" rec ON rec."RecId" = ri."InventoryReceiptId" AND rec."IsDeleted" = 0 AND rec."CompanyId" = ${cid}
          WHERE ri."InventoryId" = i."RecId" AND ri."IsDeleted" = 0 AND rec."ReceiptType" = 2 AND ri."UnitPrice" IS NOT NULL
        ) p
        ORDER BY p."ts" DESC
        LIMIT 1
      ) last_price ON true
    `;
  }
}
