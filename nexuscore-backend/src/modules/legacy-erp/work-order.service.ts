import { ListPaging, runLegacyList } from './list-paging.util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { assertSameCompany, currentLegacyCompany, legacyStampSql } from './legacy-company-scope';
import { ownStyleCardIdForRequest } from '../plm/plm-card-scope';
import { sanitizeRawRow } from './raw-row.util';
import { getReceiptTypeConfig } from './receipt-types.config';
import { getOrderTypeConfig } from './order-types.config';
import { getColumnTypeMap, buildDbValueCoercer } from './legacy-db-types.util';
import { assertAllNonNegative } from './numeric-guards.util';
import { AuditService, AUDIT_ACTIONS, hasRealChanges, enrichDisplayRefs, FkResolver } from '../audit/audit.service';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';
import { normalizeSizeQuantities, readSizeQuantities, sizeQuantitiesKey, takesSizes } from './bom-size-quantities.util';

// Real MenuItem.href for the Work Order List screen (confirmed live: MenuItem row {title:"Work
// Order", group:"Legacy ERP", href:"/legacy-erp/work-orders-list"}) — same screenKey
// convention ApprovalConfiguration/AuditService already use, not a new/invented key.
// Exported for fabric-yarn-requirements.service.ts's own audit calls — Requirements is a tab
// within the Work Order document, not a separate screen, so it deliberately shares this exact
// screenKey rather than inventing a second one.
export const WORK_ORDER_SCREEN_KEY = '/legacy-erp/work-orders-list';

// Work Order — NOT a new entity. MA_WorkOrder/MA_WorkOrderItem/MA_WorkOrderItemVariant are
// already-existing, already-migrated legacy tables (confirmed via information_schema: 161/100/21
// real columns respectively, 0 rows — first writer, not a duplicate of anything). This is the
// exact same "raw SQL against a pre-existing legacy table, curated column subset" convention
// fabric-card.service.ts/purchase-order.service.ts already use — no schema change, no migration.
const HEADER_TABLE = 'MA_WorkOrder';
const ITEM_TABLE = 'MA_WorkOrderItem';
const ITEM_VARIANT_TABLE = 'MA_WorkOrderItemVariant';

// Curated subset of MA_WorkOrder's 161 real columns — only the ones the reference screen's own
// General tab needs (Order No, Date, Customer, Brand, Delivery/A.Delivery/Planned/Shipment dates,
// Quantity, Closed, Sample, Revision #, Reason of Revision). UD_Brands is plain free text on this
// table (confirmed via information_schema — character varying, no FK) — no existing Brand master/
// lookup exists anywhere in this codebase (grepped legacy-master-lookup.service.ts's TABLES map),
// so Brand is a plain text field bound to it, not a new lookup component.
// Detail tab (added later) — 26 more real MA_WorkOrder columns, all confirmed live via
// information_schema + pg_catalog FK constraints before adding (see work-order.controller.ts's
// git history / the session's own inspection): SpecialCode/CustomerOrderNo are the HEADER-level
// columns, distinct from MA_WorkOrderItem's own per-style-row SpecialCode/CustomerOrderNo already
// used on the Style Info grid — same names, two different real tables, not a duplicate. Quantity2
// is a best-effort mapping for "Cutting Extra" (no column literally named that exists).
// ProductionColorCumulativeType maps "Color Based Manufacturing" and RowColor maps "Main Color
// Column" — both best-effort by name proximity, documented in the frontend where they're bound.
// FactoryId/BrokerId both FK into FI_Account (the same table CurrentAccountId/Customer already
// uses) — Factory and Commissioner are Account records, not separate masters.
const DETAIL_COLUMNS = [
  'SpecialCode', 'CustomerOrderNo', 'Quantity2', 'CmtPrice', 'CmtForexId',
  'WarehouseId', 'FactoryId', 'CountryId', 'EmployeeId', 'Status', 'SeasonCode',
  'ProductionColorCumulativeType', 'RowColor', 'ProductionCertificates', 'CertificationId', 'InitialCostId',
  'ProjectId', 'BrokerId', 'ComissionPercent', 'GeneralExpensePercent',
  'DiscountAmount', 'DiscountType', 'IsItemDiscount', 'TypeOfShipment',
  'HandoverDate', 'CuttingApprovedDate',
] as const;

export const HEADER_COLUMNS = [
  'WorkOrderNo', 'WorkOrderDate', 'IsClosed', 'IsSample',
  'CurrentAccountId', 'UD_Brands',
  'DeliveryDate', 'AgreedDeliveryDate', 'PlanDate', 'ShipmentDate',
  'Quantity', 'UD_SampleRevision', 'UD_reasonOfRevision', 'Explanation',
  ...DETAIL_COLUMNS,
  // "Create Order" from a Style Card (PLM) — the genuine, durable link back to the real Prisma
  // StyleCard this Work Order was created for. Previously no such column existed anywhere on
  // MA_WorkOrder/MA_WorkOrderItem (confirmed via information_schema — see this migration's own
  // comment), so Style selection on this screen was in-memory/display-only and never survived a
  // reload ("Global Rule #5", work-orders/page.tsx). A real nullable TEXT column + FK constraint
  // to "StyleCard"("id") — added in migration 20260908092625_add_style_card_link_to_work_order —
  // is the minimal new storage for this; it plugs into the exact same generic column
  // read/write/coerce pipeline every other HEADER_COLUMNS entry already uses below, so create()/
  // update()/get()/list() all support it with zero new per-field code.
  'StyleCardId',
  // Detail -> "Initial Cost": the linked PLM Costing Sheet (migration
  // 20261103010000_work_order_costing_sheet_link — same text-column + FK shape as StyleCardId).
  // Picked from CostingService.lookup; checked against the caller's company in assertHeaderRefs.
  'CostingSheetId',
] as const;

// Style Info grid — curated subset of MA_WorkOrderItem's 100 real columns. InventoryId is the
// same generic "which IM_Item" reference every other card in this app already uses (Fabric/Trim/
// Yarn Card), but IM_Item.AccessCode in this migrated DB only has FABRIC/TRIM/YARN values today
// (confirmed via a live DISTINCT query) — no "STYLE" access code exists, so this column is real
// and reused, but currently has no master data to resolve a name against. RouteId has no existing
// Route master/lookup anywhere in this codebase (grepped) so it's a plain numeric reference, not a
// resolved name. Forex/ForexUnitPrice/UnitPrice reuse the existing 'forex' master lookup
// (legacy-master-lookup.service.ts) — the same one Purchase Order's own Forex column already
// uses. "Packaging" has no matching column on this table; PackageQuantity is the closest existing
// field and is used for it, reported as a best-effort mapping, not an exact one. This table has
// no literal "DeliveryDate" column (confirmed live — 42703 undefined column error caught this);
// ShipmentDate is the closest existing date field and is used for it instead.
export const ITEM_COLUMNS = [
  'ItemOrderNo', 'InventoryId', 'Explanation', 'SpecialCode',
  'RouteId', 'ForexId', 'ForexUnitPrice', 'UnitPrice', 'PackageQuantity',
  'CustomerOrderNo', 'PartOrderNo', 'ShipmentDate',
] as const;

// Manufacturing Quantities grid — MA_WorkOrderItemVariant, the real one-to-many Color/Size
// breakdown child of a WorkOrderItem line (confirmed via information_schema — 21 real columns,
// InventoryVariantId already FKs into IM_ItemVariant, the exact same per-item variant-combination
// table Purchase Order's own Color/Size breakdown already resolves through). No StyleCard-sourced
// Style has a real IM_ItemVariant Color×Size matrix (no "STYLE" AccessCode exists in this DB), so
// InventoryVariantId is left unresolved here; Color and Size are instead encoded together into
// the existing Explanation column as "Color‖Size" (client-side convention only, no schema
// change), AdditionalQuantity is reused for "Cutting/Manufacturing Surplus", and Barcode is
// reused as the closest existing free-text field for "Lot" — all genuinely-existing columns,
// documented here since their reuse isn't self-evident from the name alone.
export const ITEM_VARIANT_COLUMNS = ['InventoryVariantId', 'Explanation', 'Quantity', 'UnitPrice', 'AdditionalQuantity', 'Barcode'] as const;

// Work Order BOM (Fabric/Trim/Ornament/Process) — MA_Recipe (header) + MA_RecipeItem (lines), the
// real pre-existing legacy Recipe/BOM master (confirmed via information_schema: 106/106 columns,
// 0 rows — first writer). MA_Recipe.WorkOrderId is a genuine existing bigint FK column already
// linking a Recipe header to a Work Order — not an invented bridge. One MA_Recipe header row per
// (WorkOrderId, RecipeType); RecipeType has no lookup/enum table in this migrated schema (same
// undocumented-smallint convention as ReceiptType/ItemType elsewhere in this codebase), so this
// service assigns its own documented convention below rather than inventing a new master table.
export const BOM_LINE_TYPES = ['fabric', 'trim', 'ornament', 'process'] as const;
export type BomLineType = (typeof BOM_LINE_TYPES)[number];
const RECIPE_TYPE_BY_LINE_TYPE: Record<BomLineType, number> = { fabric: 1, trim: 2, ornament: 3, process: 4 };

// Curated subset of MA_RecipeItem's 106 real columns, matched 1:1 to the SAME columns the
// existing, canonical BOM implementation (plm/style-cards/[id]/_components/bom-tab.tsx's BomTab,
// reused as-is by both Style Card and Sample Card) already uses against StyleBomLine — Work
// Order's BOM tab mounts that exact component in "workOrder" mode, so its column set must persist
// through here. Fabric Code/Name/Unit text resolve live from InventoryId/UnitId (same as every
// other Fabric/Trim lookup in this app — no denormalized copy needed). "Process" has no free-text
// column on this table (ProcessId is a numeric legacy FK with no matching lookup master anywhere
// in this codebase) — UD_Remarks (a generic, otherwise-unused free-text column) is repurposed to
// carry it instead, matching this session's established "reuse the closest existing generic
// column, documented" convention (see AdditionalQuantity/Barcode on MA_WorkOrderItemVariant).
// "Row/Column" has no matching column at all and stays genuinely unsupported. Waste %/Dye
// Wastage %/Other Wastage % are three separate BomTab fields but only one `Wastage` column exists
// here — BomTab's Work Order mode persists their COMBINED total into it (Calculated Qty/Total
// Waste % survive a reload exactly; only the 3-way split doesn't). IsMaster maps "Main Fabric",
// IsCutting maps "Will be Cut". MarkerWidth/MarkerLength/M2Weight back BomTab's Market
// Width/Length/Weight — real columns here, unlike StyleBomLine which has none for them.
// NotForRequirement/IsFixQuantity (legacy UdtBool 0/1 columns, like IsCutting/IsMaster) carry the
// Style Card BOM's "NOT for Requirement"/"Use Fix Quantity" flags. NULL (every legacy row) means
// "not set": the Work Order follows the Style Card's flag, or off when it has none.
export const RECIPE_ITEM_COLUMNS = [
  'InventoryId', 'Explanation', 'Variant1', 'Variant2', 'IsCutting', 'IsMaster',
  'UnitId', 'Quantity', 'MarkerWidth', 'MarkerLength', 'M2Weight',
  'UD_Dia', 'UD_Guage', 'UD_FinishWidth', 'UD_FinishRoute', 'UD_Revision', 'UD_Component', 'UD_Placement', 'UD_Remarks',
  'Price', 'ForexId', 'ColorCardId', 'Wastage', 'NotForRequirement', 'IsFixQuantity',
  // Trim "Select Size" (migration 20261223000000) — JSON text [{ size, quantity }]; read back as an
  // array by listStoredBom, written by upsertBom (bom-size-quantities.util.ts).
  'SizeQuantities',
] as const;

// Effective BOM — the Work Order BOM fields a Style Card line supplies (exactly what
// styleLineToRecipeLine copies, minus the material identity InventoryId/Variant1). Each one is
// inherited live from the linked Style Card unless the Work Order explicitly changed it; see
// WorkOrderService.resolveEffectiveBom. Variant2 (Production Color) and the Marker fields have no
// Style Card counterpart, so they always stay the Work Order's own.
export const BOM_INHERITED_FIELDS = [
  'quantity', 'wastage', 'unitId', 'price', 'colorCardId', 'isCutting', 'isMaster', 'explanation',
  'uD_Component', 'uD_Dia', 'uD_Guage', 'uD_FinishWidth', 'uD_FinishRoute', 'uD_Revision', 'uD_Placement', 'uD_Remarks',
  'notForRequirement', 'isFixQuantity', 'sizeQuantities',
] as const;
const BOM_NUMERIC_FIELDS = new Set<string>(['quantity', 'wastage', 'unitId', 'price', 'isCutting', 'isMaster', 'notForRequirement', 'isFixQuantity']);
// Requirements-only flags: a stored NULL is "not set" (never an override), so a write that does not
// carry them (a legacy row, a caller that doesn't know them) keeps following the Style Card.
const BOM_OPTIONAL_FLAG_FIELDS = new Set<string>(['notForRequirement', 'isFixQuantity']);
// Quantity and Wastage together make a line's Consumption (calculatedBomConsumption), so an
// override of either keeps both — an explicitly set Consumption never shifts with a later Style
// Card Quantity or Waste change.
const BOM_CONSUMPTION_FIELDS = ['quantity', 'wastage'] as const;

// A BOM line's Consumption: its Quantity with the line's total Waste % applied once — the Style
// Card BOM's own "Calculated Qty" (frontend lib/legacy-erp/waste-calc.ts applyWaste: Quantity x
// (1 + total Waste % / 100), rounded to 4 decimals). `wastage` is already the line's summed
// Waste + Dye + Print + Other %.
export const calculatedBomConsumption = (l: { quantity?: any; wastage?: any }) =>
  Math.round((Number(l.quantity) || 0) * (1 + (Number(l.wastage) || 0) / 100) * 10000) / 10000;
const sameBomValue = (field: string, a: any, b: any) =>
  field === 'sizeQuantities' ? sizeQuantitiesKey(a) === sizeQuantitiesKey(b)
  : BOM_NUMERIC_FIELDS.has(field)
    ? Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-6
    : String(a ?? '').trim() === String(b ?? '').trim();
// Material identity used to line Work Order lines up with Style Card lines — the same
// Variant-1-else-card grouping C/S Details, Cutting and Order Manufacturing already use.
const bomMaterialKey = (l: any) => `${l.inventoryId ?? ''}|${String(l.variant1 ?? '').trim().toLowerCase()}`;
const groupByMaterial = (lines: any[]) => {
  const m = new Map<string, any[]>();
  for (const l of lines) (m.get(bomMaterialKey(l)) ?? m.set(bomMaterialKey(l), []).get(bomMaterialKey(l))!).push(l);
  return m;
};

const camel = (col: string) => col[0].toLowerCase() + col.slice(1);
const HEADER_SELECT = Prisma.raw(['"RecId" as id', ...HEADER_COLUMNS.map((c) => `"${c}" as "${camel(c)}"`)].join(', '));
const ITEM_SELECT = Prisma.raw(['"RecId" as id', '"WorkOrderId" as "workOrderId"', ...ITEM_COLUMNS.map((c) => `"${c}" as "${camel(c)}"`)].join(', '));
const ITEM_VARIANT_SELECT = Prisma.raw(['"RecId" as id', '"WorkOrderItemId" as "workOrderItemId"', ...ITEM_VARIANT_COLUMNS.map((c) => `"${c}" as "${camel(c)}"`)].join(', '));
const RECIPE_ITEM_SELECT = Prisma.raw(['"RecId" as id', '"RecipeId" as "recipeId"', ...RECIPE_ITEM_COLUMNS.map((c) => `"${c}" as "${camel(c)}"`)].join(', '));

@Injectable()
export class WorkOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly masterLookupSvc: LegacyMasterLookupService,
  ) {}

  // Display resolvers for this header's own real FK columns — same generic
  // enrichDisplayRefs()/FkResolver mechanism purchase-order.service.ts/inventory-receipt.
  // service.ts already use, every entry reusing an already-existing LegacyMasterLookupService
  // key — none invented (confirmed present: current-account, forex, warehouse, country,
  // employee, certification, initial-cost, project). Factory/Broker both FK into FI_Account —
  // same 'current-account' resolver Customer already uses (see DETAIL_COLUMNS' own comment).
  // styleCardId is a Prisma-native FK (not a legacy master-lookup table), so it gets a direct
  // Prisma lookup instead, same ad-hoc pattern PO/IR already use for colorCardId.
  private displayResolvers(): Record<string, FkResolver> {
    const byKey = (key: string): FkResolver => (id) => this.masterLookupSvc.getById(key, Number(id), { includeInactive: true });
    return {
      currentAccountId: byKey('current-account'),
      cmtForexId: byKey('forex'),
      warehouseId: byKey('warehouse'),
      factoryId: byKey('current-account'),
      countryId: byKey('country'),
      employeeId: byKey('employee'),
      certificationId: byKey('certification'),
      initialCostId: byKey('initial-cost'),
      projectId: byKey('project'),
      brokerId: byKey('current-account'),
      styleCardId: async (id) => {
        const own = await this.ownStyleCard(id); // another company's Style Card (an older link) is never named
        const sc = own ? await this.prisma.styleCard.findUnique({ where: { id: own }, select: { styleNumber: true, title: true } }).catch(() => null) : null;
        return sc ? { code: sc.styleNumber, name: sc.title } : null;
      },
      costingSheetId: async (id) => {
        const cs = await this.prisma.costingSheet.findUnique({ where: { id: String(id) }, select: { costingNo: true, styleCode: true } }).catch(() => null);
        return cs ? { code: cs.costingNo, name: cs.styleCode || cs.costingNo } : null;
      },
    };
  }

  private async headerToDb() {
    return buildDbValueCoercer(await getColumnTypeMap(this.prisma, HEADER_TABLE));
  }
  private async itemToDb() {
    return buildDbValueCoercer(await getColumnTypeMap(this.prisma, ITEM_TABLE));
  }
  private async itemVariantToDb() {
    return buildDbValueCoercer(await getColumnTypeMap(this.prisma, ITEM_VARIANT_TABLE));
  }

  // `styleCardId` — additive optional filter (Style Card's own Order Info tab: "the relevant
  // Work Order(s) associated with that Style Card"), reusing this same list() rather than a
  // second method/route. Omitted entirely, existing callers (work-orders-list/page.tsx's own
  // search box) are byte-for-byte unaffected.
  /** The caller's legacy company id (company isolation: Work Orders are always one company's own). */
  private async cid(): Promise<number> {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }

  /** The Style Card id when it is the caller's company's own, else null — a Work Order's older link to another
   *  company's Style Card (from before company isolation) is treated as no Style Card: nothing of that card is
   *  read, shown, compared or copied (plm-card-scope.ts). */
  async ownStyleCard(styleCardId: unknown): Promise<string | null> {
    return ownStyleCardIdForRequest(this.prisma, styleCardId);
  }

  /** A Work Order of the caller's company, else 404 — guards every child read/write by Work Order id. */
  async assertOwned(workOrderId: number) {
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${Number(workOrderId)} AND "IsDeleted" = 0 AND "CompanyId" = ${await this.cid()}`;
    if (!rows.length) throw new NotFoundException('Work order not found');
  }

  /** The Work Order owning a Style Info line must be the caller's company's own, else 404. */
  private async assertItemOwned(workOrderItemId: number) {
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT 1 FROM "MA_WorkOrderItem" wi JOIN "MA_WorkOrder" wo ON wo."RecId" = wi."WorkOrderId"
      WHERE wi."RecId" = ${Number(workOrderItemId)} AND wo."CompanyId" = ${await this.cid()}`;
    if (!rows.length) throw new NotFoundException('Work order line not found');
  }

  /** Linked records on a Work Order header / its lines must be the caller's company's own. */
  private async assertHeaderRefs(dto: Record<string, any>) {
    const ctx = await currentLegacyCompany(this.prisma);
    if (dto.currentAccountId != null) await assertSameCompany(this.prisma, ctx, 'FI_Account', [Number(dto.currentAccountId)], 'Current Account', { badRequest: true });
    if (dto.warehouseId != null) await assertSameCompany(this.prisma, ctx, 'IM_Warehouse', [Number(dto.warehouseId)], 'Warehouse', { badRequest: true });
    if (dto.styleCardId != null && dto.styleCardId !== '') {
      const ok = await this.prisma.$queryRaw<any[]>`
        SELECT 1 FROM "StyleCard" s JOIN "Branch" b ON b.id = s."branchId" WHERE s.id = ${String(dto.styleCardId)} AND b."companyId" = ${ctx.companyId}`;
      if (!ok.length) throw new BadRequestException("Style Card is not one of your company's Style Cards");
    }
    // Initial Cost (Costing Sheet): any of the caller's company's sheets — never another company's.
    if (dto.costingSheetId != null && dto.costingSheetId !== '') {
      const ok = await this.prisma.$queryRaw<any[]>`
        SELECT 1 FROM "CostingSheet" c JOIN "Branch" b ON b.id = c."branchId" WHERE c.id = ${String(dto.costingSheetId)} AND b."companyId" = ${ctx.companyId}`;
      if (!ok.length) throw new BadRequestException("Initial Cost must be one of your company's Costing Sheets");
    }
  }

  async list(search?: string, styleCardId?: string, paging: ListPaging | null = null) {
    const cid = await this.cid();
    const searchFilter = search ? Prisma.sql`AND "WorkOrderNo" ILIKE ${`%${search}%`}` : Prisma.sql``;
    // Another company's Style Card id matches nothing (Style Card → Order Info shows only the company's own card's orders).
    const ownStyle = styleCardId ? await this.ownStyleCard(styleCardId) : null;
    const styleFilter = styleCardId ? (ownStyle ? Prisma.sql`AND "StyleCardId" = ${ownStyle}` : Prisma.sql`AND FALSE`) : Prisma.sql``;
    return runLegacyList(this.prisma, {
      // currentAccountName: display value for a Customized Worklist's "Current Account" column
      // (the raw currentAccountId stays on the row).
      select: Prisma.sql`${HEADER_SELECT}, (SELECT a."CurrentAccountName" FROM "FI_Account" a WHERE a."RecId" = "MA_WorkOrder"."CurrentAccountId") as "currentAccountName",
        (SELECT json_build_object('styleNumber', sc."styleNumber", 'title', sc."title", 'attachments', sc."attachments")
           FROM "StyleCard" sc WHERE sc."id" = "MA_WorkOrder"."StyleCardId") as "styleCard"`,
      // styleCard: the linked Style Card's code, name and attachments (its picture) for the List and Card views.
      from: Prisma.sql`FROM "MA_WorkOrder" WHERE "IsDeleted" = 0 AND "CompanyId" = ${cid} ${searchFilter} ${styleFilter}`,
      sortable: {
        workOrderNo: Prisma.sql`"WorkOrderNo"`, workOrderDate: Prisma.sql`"WorkOrderDate"`,
        documentNo: Prisma.sql`"DocumentNo"`, status: Prisma.sql`"Status"`,
      },
      defaultSortBy: 'workOrderNo', defaultSortDir: 'desc', tiebreak: Prisma.sql`"RecId"`, legacyLimit: 50,
    }, paging, sanitizeRawRow);
  }

  async get(id: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${HEADER_SELECT} FROM "MA_WorkOrder" WHERE "RecId" = ${id} AND "IsDeleted" = 0 AND "CompanyId" = ${await this.cid()}
    `);
    if (!rows.length) throw new NotFoundException('Work order not found');
    return sanitizeRawRow(rows[0]);
  }

  async nextWorkOrderNo(): Promise<string> {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "WorkOrderNo" as code FROM "MA_WorkOrder"
      WHERE "WorkOrderNo" ~ '^W/O-[0-9]+$'
      ORDER BY (regexp_replace("WorkOrderNo", '^W/O-', ''))::int DESC LIMIT 1
    `);
    const lastSeq = rows.length ? parseInt(String(rows[0].code).split('-').pop() || '0', 10) : 0;
    const next = (Number.isFinite(lastSeq) ? lastSeq : 0) + 1;
    return `W/O-${String(next).padStart(6, '0')}`;
  }

  private async assertWorkOrderNoAvailable(workOrderNo: string, excludeId?: number) {
    const exclude = excludeId ? Prisma.sql`AND "RecId" != ${excludeId}` : Prisma.sql``;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" FROM "MA_WorkOrder" WHERE "IsDeleted" = 0 AND LOWER("WorkOrderNo") = LOWER(${workOrderNo}) ${exclude}
    `);
    if (rows.length) throw new ConflictException('A work order already exists with this number.');
  }

  // Header-level normal business quantities/values — none of these has a legitimate signed
  // meaning on MA_WorkOrder (unlike FI_Receipt's Debit/Credit or IM_Receipt's ReceiptType-shared
  // Quantity — see numeric-guards.util.ts's own comment). Quantity2 is "Extra Cutting %" (the
  // Will Be Cut feature — a negative Extra Cutting % would silently round production quantities
  // DOWN below what was actually produced, the same class of bug as the screenshot's -1).
  private assertHeaderQuantitiesNonNegative(source: Record<string, any>) {
    assertAllNonNegative({
      Quantity: source.quantity, 'Extra Cutting %': source.quantity2, 'CMT Price': source.cmtPrice,
      'Commission %': source.comissionPercent, 'General Expense %': source.generalExpensePercent,
      'Discount Amount': source.discountAmount,
    });
  }

  async create(dto: Record<string, any>, userId: number, currentUserId?: string, companyId?: string) {
    this.assertHeaderQuantitiesNonNegative(dto);
    await this.assertHeaderRefs(dto);
    const toDb = await this.headerToDb();
    const manualNo = String(dto.workOrderNo ?? '').trim();
    const workOrderNo = manualNo || (await this.nextWorkOrderNo());
    if (manualNo) await this.assertWorkOrderNoAvailable(manualNo);
    const effective = { ...dto, workOrderNo };
    const cols = HEADER_COLUMNS.filter((c) => c !== 'WorkOrderNo' && toDb(c, effective[camel(c)]) !== undefined);
    const colList = Prisma.raw(['"CompanyId"', '"WorkplaceId"', '"WorkOrderNo"', ...cols.map((c) => `"${c}"`), '"InsertedAt"', '"InsertedBy"', '"IsDeleted"', '"UUID"'].join(', '));
    const values = cols.map((c) => toDb(c, effective[camel(c)]));
    // Prisma.join([]) on zero optional columns would leave a dangling ", ," in the VALUES list —
    // this middle segment is only included at all when there's actually something to join.
    const valuesMiddle = values.length ? Prisma.sql`${Prisma.join(values)}, ` : Prisma.sql``;
    try {
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "MA_WorkOrder" (${colList})
        VALUES (${await legacyStampSql(this.prisma)}, ${workOrderNo}, ${valuesMiddle}now(), ${userId}, 0, gen_random_uuid())
        RETURNING ${HEADER_SELECT}
      `);
      const created = sanitizeRawRow(rows[0]);
      // Audit — real, structured snapshot (this exact row), never a placeholder text. Best-effort:
      // currentUserId/companyId are only absent for a caller that hasn't been updated to pass them
      // yet (none currently); a missing companyId is skipped rather than guessed.
      if (currentUserId && companyId) {
        const enriched = await enrichDisplayRefs(created, this.displayResolvers());
        await this.audit.recordSafe({
          userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
          entityType: 'MA_WorkOrder', entityId: String(created.id), action: AUDIT_ACTIONS.CREATE,
          documentNo: created.workOrderNo, after: { 'Work Order': enriched },
        });
      }
      return created;
    } catch (err: any) {
      const msg = String(err?.message ?? '');
      if (msg.includes('23505') && msg.includes('WorkOrderNo')) throw new ConflictException('A work order already exists with this number.');
      throw err;
    }
  }

  async update(id: number, dto: Record<string, any>, userId: number, currentUserId?: string, companyId?: string) {
    const before = await this.get(id);
    this.assertHeaderQuantitiesNonNegative(dto);
    await this.assertHeaderRefs(dto);
    const toDb = await this.headerToDb();
    const cols = HEADER_COLUMNS.filter((c) => c !== 'WorkOrderNo' && toDb(c, dto[camel(c)]) !== undefined);
    // WorkOrderNo ("Edit Code") is handled separately from the generic column loop above — it's
    // the one column create() already treats specially (auto-generated vs. manual), and the same
    // existing uniqueness guard (assertWorkOrderNoAvailable, already used by create()) applies
    // here too, just with excludeId so the record's own current number doesn't conflict with
    // itself. Not a new validation mechanism — the helper already existed, just wasn't wired into
    // update() before.
    const newNo = typeof dto.workOrderNo === 'string' ? dto.workOrderNo.trim() : undefined;
    if (newNo) await this.assertWorkOrderNoAvailable(newNo, id);
    const codeAssignment = newNo ? [Prisma.sql`"WorkOrderNo" = ${newNo}`] : [];
    if (!cols.length && !codeAssignment.length) return this.get(id);
    const assignments = Prisma.join([...codeAssignment, ...cols.map((c) => Prisma.sql`"${Prisma.raw(c)}" = ${toDb(c, dto[camel(c)])}`)]);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      UPDATE "MA_WorkOrder" SET ${assignments}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE "RecId" = ${id} AND "CompanyId" = ${await this.cid()}
      RETURNING ${HEADER_SELECT}
    `);
    const updated = sanitizeRawRow(rows[0]);
    // Only log UPDATE when a submitted value actually differs from what was already persisted —
    // see hasRealChanges' own comment for why this exists (a no-op Save must never fabricate an
    // Updated history entry).
    if (currentUserId && companyId && hasRealChanges(before, updated)) {
      const resolvers = this.displayResolvers();
      const [enrichedBefore, enrichedAfter] = await Promise.all([enrichDisplayRefs(before, resolvers), enrichDisplayRefs(updated, resolvers)]);
      await this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_WorkOrder', entityId: String(id), action: AUDIT_ACTIONS.UPDATE,
        documentNo: updated?.workOrderNo ?? before.workOrderNo,
        before: { 'Work Order': enrichedBefore }, after: { 'Work Order': enrichedAfter },
      });
    }
    return updated;
  }

  async remove(id: number, userId: number, currentUserId?: string, companyId?: string) {
    const before = await this.get(id);
    await this.assertDeletable(id, before.workOrderNo);
    await this.prisma.$executeRaw`
      UPDATE "MA_WorkOrder" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${id} AND "CompanyId" = ${await this.cid()}
    `;
    if (currentUserId && companyId) {
      const enriched = await enrichDisplayRefs(before, this.displayResolvers());
      await this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_WorkOrder', entityId: String(id), action: AUDIT_ACTIONS.DELETE,
        documentNo: before.workOrderNo, before: { 'Work Order': enriched },
      });
    }
    return { message: 'Deleted' };
  }

  /**
   * A Work Order can't be deleted while anything is built on it (user rule 2026-12-29):
   *   1. its saved requirements (MA_Requirement — Fabric / Yarn / Trim / Ornament) until every one is deleted;
   *   2. receipts and orders against it (IM_ReceiptItem / IM_OrderReceiptItem lines linked to the Work Order, directly
   *      or through an order line) until those documents are deleted.
   * The line → Work Order link is the same one the order / receipt lists' Work Order filter uses. Work Order lines are
   * replaced on every save, so the requirement / line joins don't filter the Work Order line's own IsDeleted.
   */
  private async assertDeletable(id: number, workOrderNo: string | null) {
    const name = workOrderNo || `Work Order #${id}`;
    const req = await this.prisma.$queryRaw<{ t: number; n: number }[]>(Prisma.sql`
      SELECT q."RequirementType"::int AS t, count(*)::int AS n
      FROM "MA_Requirement" q JOIN "MA_WorkOrderItem" wi ON wi."RecId" = q."WorkOrderItemId"
      WHERE q."IsDeleted" = 0 AND wi."WorkOrderId" = ${id} GROUP BY 1 ORDER BY 1`);
    if (req.length) {
      const label: Record<number, string> = { 1: 'Fabric', 2: 'Yarn', 3: 'Trim', 4: 'Ornament' };
      throw new BadRequestException(`${name} can't be deleted: it has saved requirements (${req.map((r) => `${label[r.t] ?? `Type ${r.t}`} ${r.n}`).join(', ')}). Delete its requirements first.`);
    }
    const docs = await this.prisma.$queryRaw<{ kind: string; type: number; no: string }[]>(Prisma.sql`
      SELECT DISTINCT 'receipt' AS kind, r."ReceiptType"::int AS type, r."ReceiptNo" AS no
      FROM "IM_ReceiptItem" ri JOIN "IM_Receipt" r ON r."RecId" = ri."InventoryReceiptId" AND r."IsDeleted" = 0
      LEFT JOIN "MA_WorkOrderItem" wwi ON wwi."RecId" = ri."WorkOrderReceiptItemId"
      LEFT JOIN "IM_OrderReceiptItem" woi ON woi."RecId" = ri."OrderReceiptItemId"
      LEFT JOIN "MA_WorkOrderItem" owi ON owi."RecId" = woi."WorkOrderReceiptItemId"
      WHERE COALESCE(ri."IsDeleted", 0) = 0 AND (wwi."WorkOrderId" = ${id} OR woi."ManufacturingOrderId" = ${id} OR owi."WorkOrderId" = ${id})
      UNION
      SELECT DISTINCT 'order', o."ReceiptType"::int, o."ReceiptNo"
      FROM "IM_OrderReceiptItem" oi JOIN "IM_OrderReceipt" o ON o."RecId" = oi."OrderReceiptId" AND o."IsDeleted" = 0
      LEFT JOIN "MA_WorkOrderItem" owi ON owi."RecId" = oi."WorkOrderReceiptItemId"
      WHERE COALESCE(oi."IsDeleted", 0) = 0 AND (oi."ManufacturingOrderId" = ${id} OR owi."WorkOrderId" = ${id})
      ORDER BY 1, 2, 3`);
    if (docs.length) {
      const label = (d: { kind: string; type: number }) => (d.kind === 'order' ? getOrderTypeConfig(d.type)?.label : getReceiptTypeConfig(d.type)?.label) ?? (d.kind === 'order' ? 'Order' : 'Receipt');
      const shown = docs.slice(0, 8).map((d) => `${label(d)} ${d.no}`).join(', ');
      throw new BadRequestException(`${name} can't be deleted: it is used by ${shown}${docs.length > 8 ? ` and ${docs.length - 8} more` : ''}. Delete those first.`);
    }
  }

  // Style Info lines (MA_WorkOrderItem) — replace-all per save, same pattern
  // style-extras.service.ts's own upsertBomLines already uses for StyleBomLine.
  async listItems(workOrderId: number) {
    await this.assertOwned(workOrderId);
    // Each Style row's own linked Style Card (staged migration 20261127000000_work_order_item_style_card);
    // `styleCardId` is only present on the rows once that column exists.
    const linkCol = (await this.hasItemStyleCardColumn()) ? Prisma.sql`, "StyleCardId" as "styleCardId"` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT}${linkCol} FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId} AND "IsDeleted" = 0 ORDER BY "ItemOrderNo", "RecId"
    `);
    return sanitizeRawRow(rows);
  }

  // MA_WorkOrderItem."StyleCardId" — added by a STAGED migration, so it may not exist yet. Checked live
  // (not the cached column-type map) so applying the migration takes effect without a restart; a found
  // column is remembered.
  private itemStyleCardColumn = false;
  async hasItemStyleCardColumn(): Promise<boolean> {
    if (this.itemStyleCardColumn) return true;
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT 1 FROM information_schema.columns WHERE table_name = 'MA_WorkOrderItem' AND column_name = 'StyleCardId' AND table_schema = current_schema()`;
    this.itemStyleCardColumn = rows.length > 0;
    return this.itemStyleCardColumn;
  }

  /**
   * Each Style row's Style Card link, validated BEFORE anything is written: every id must be one of the
   * caller's company's Style Cards. Without the column (migration not applied yet) row 1's link still
   * lives on the Work Order header, but a link on a later row cannot be stored — refused with a clear
   * message rather than silently dropped (the row would come back unlinked on reopen).
   */
  private async itemStyleCardIds(lines: any[]): Promise<{ column: boolean; ids: (string | null)[] }> {
    const ids = (lines || []).map((l) => (l?.styleCardId != null && String(l.styleCardId).trim() !== '' ? String(l.styleCardId).trim() : null));
    const distinct = [...new Set(ids.filter((v): v is string => !!v))];
    if (distinct.length) {
      const ctx = await currentLegacyCompany(this.prisma);
      const ok = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT s.id FROM "StyleCard" s JOIN "Branch" b ON b.id = s."branchId" WHERE s.id IN (${Prisma.join(distinct)}) AND b."companyId" = ${ctx.companyId}`;
      const found = new Set(ok.map((r) => r.id));
      const bad = ids.findIndex((v) => v && !found.has(v));
      if (bad >= 0) throw new BadRequestException(`Style row ${bad + 1}: the Style Card is not one of your company's Style Cards`);
    }
    const column = await this.hasItemStyleCardColumn();
    if (!column) {
      const later = ids.findIndex((v, i) => i > 0 && !!v);
      if (later >= 0) {
        throw new BadRequestException(
          `Style row ${later + 1} can't be linked to its Style Card yet: the database update "20261127000000_work_order_item_style_card" ` +
          `(one Style Card column per Style row) has not been applied. Only the first Style row's Style Card can be saved until then.`);
      }
    }
    return { column, ids };
  }

  // Bulk "replace the whole line set" save — audited as ONE UPDATE event per call (not per row),
  // since that's what the operation actually is; gated by hasRealChanges on the two full arrays
  // so resubmitting an unchanged set writes nothing (matches every other update()'s no-op guard).
  async upsertItems(workOrderId: number, lines: any[], userId: number, currentUserId?: string, companyId?: string) {
    const header = await this.get(workOrderId);
    const inventoryIds = (lines || []).map((l) => l?.inventoryId).filter((v) => v != null).map(Number);
    if (inventoryIds.length) await assertSameCompany(this.prisma, await currentLegacyCompany(this.prisma), 'IM_Item', inventoryIds, 'Item', { badRequest: true });
    const styleLinks = await this.itemStyleCardIds(lines || []);
    const before = currentUserId && companyId ? await this.listItems(workOrderId) : null;
    const toDb = await this.itemToDb();
    await this.prisma.$executeRaw`UPDATE "MA_WorkOrderItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "WorkOrderId" = ${workOrderId} AND "IsDeleted" = 0`;
    for (const [i, line] of (lines || []).entries()) {
      const effective = { ...line, itemOrderNo: line.itemOrderNo ?? i + 1 };
      assertAllNonNegative({ 'Unit Price': effective.unitPrice, 'Forex Unit Price': effective.forexUnitPrice, 'Packaging': effective.packageQuantity });
      const cols: string[] = ITEM_COLUMNS.filter((c) => toDb(c, effective[camel(c)]) !== undefined);
      if (!cols.length) continue;
      const values = cols.map((c) => toDb(c, effective[camel(c)]));
      // The row's own Style Card link (validated above) — written only once its column exists.
      if (styleLinks.column && styleLinks.ids[i]) { cols.push('StyleCardId'); values.push(styleLinks.ids[i]); }
      const colList = Prisma.raw(['"WorkOrderId"', ...cols.map((c) => `"${c}"`), '"InsertedAt"', '"InsertedBy"', '"IsDeleted"', '"UUID"'].join(', '));
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "MA_WorkOrderItem" (${colList}) VALUES (${workOrderId}, ${Prisma.join(values)}, now(), ${userId}, 0, gen_random_uuid())
      `);
    }
    const after = await this.listItems(workOrderId);
    if (currentUserId && companyId && hasRealChanges({ lines: before }, { lines: after })) {
      this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_WorkOrderItem', entityId: String(workOrderId), action: AUDIT_ACTIONS.UPDATE,
        parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: header.workOrderNo,
        before: { 'Work Order Items (MA_WorkOrderItem)': before }, after: { 'Work Order Items (MA_WorkOrderItem)': after },
      });
    }
    return after;
  }

  // Manufacturing Quantities (MA_WorkOrderItemVariant) — child of the primary Style Info line
  // (workOrderItemId). Same replace-all pattern as items above.
  async listItemVariants(workOrderItemId: number) {
    await this.assertItemOwned(workOrderItemId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_VARIANT_SELECT} FROM "MA_WorkOrderItemVariant" WHERE "WorkOrderItemId" = ${workOrderItemId} AND "IsDeleted" = 0 ORDER BY "SubNo", "RecId"
    `);
    return sanitizeRawRow(rows);
  }

  // Resolves the owning Work Order (and its number) from a Style Info line id — the item table
  // has no denormalized document number of its own, same reason PO/IR's own variantAuditCtx()
  // needs a small lookup query before it can call the header-level audit context.
  private async workOrderCtxForItem(workOrderItemId: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "WorkOrderId" as "workOrderId" FROM "MA_WorkOrderItem" WHERE "RecId" = ${workOrderItemId}
    `);
    if (!rows.length) return null;
    const workOrderId = Number(rows[0].workOrderId);
    const header = await this.get(workOrderId).catch(() => null);
    return { workOrderId, documentNo: header?.workOrderNo ?? null };
  }

  async upsertItemVariants(workOrderItemId: number, lines: any[], userId: number, currentUserId?: string, companyId?: string) {
    await this.assertItemOwned(workOrderItemId);
    const before = currentUserId && companyId ? await this.listItemVariants(workOrderItemId) : null;
    const toDb = await this.itemVariantToDb();
    await this.prisma.$executeRaw`UPDATE "MA_WorkOrderItemVariant" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "WorkOrderItemId" = ${workOrderItemId} AND "IsDeleted" = 0`;
    for (const [i, line] of (lines || []).entries()) {
      const effective = { ...line, subNo: line.subNo ?? i + 1 };
      // Manufacturing Quantities — the exact field family the screenshot's -1 bug came from
      // (Quantity, per Color+Size). AdditionalQuantity is "Cutting/Mfg Surplus" — also always a
      // magnitude, never a signed adjustment, on this table.
      assertAllNonNegative({ Quantity: effective.quantity, 'Cutting/Mfg Surplus': effective.additionalQuantity, 'Unit Price': effective.unitPrice });
      const cols = ITEM_VARIANT_COLUMNS.filter((c) => toDb(c, effective[camel(c)]) !== undefined);
      if (!cols.length) continue;
      const colList = Prisma.raw(['"WorkOrderItemId"', '"SubNo"', ...cols.map((c) => `"${c}"`), '"InsertedAt"', '"InsertedBy"', '"IsDeleted"', '"UUID"'].join(', '));
      const values = cols.map((c) => toDb(c, effective[camel(c)]));
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "MA_WorkOrderItemVariant" (${colList}) VALUES (${workOrderItemId}, ${effective.subNo}, ${Prisma.join(values)}, now(), ${userId}, 0, gen_random_uuid())
      `);
    }
    const after = await this.listItemVariants(workOrderItemId);
    if (currentUserId && companyId && hasRealChanges({ lines: before }, { lines: after })) {
      const ctx = await this.workOrderCtxForItem(workOrderItemId);
      if (ctx) {
        this.audit.recordSafe({
          userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
          entityType: 'MA_WorkOrderItemVariant', entityId: String(workOrderItemId), action: AUDIT_ACTIONS.UPDATE,
          parentEntityType: 'MA_WorkOrderItem', parentEntityId: String(workOrderItemId), parentDocumentNo: ctx.documentNo,
          before: { 'Work Order Item Variants (MA_WorkOrderItemVariant)': before }, after: { 'Work Order Item Variants (MA_WorkOrderItemVariant)': after },
        });
      }
    }
    return after;
  }

  // ── BOM (Fabric/Trim/Ornament/Process) — MA_Recipe + MA_RecipeItem ──────────────────────────

  private async recipeItemToDb() {
    return buildDbValueCoercer(await getColumnTypeMap(this.prisma, 'MA_RecipeItem'));
  }

  private async findRecipeHeader(workOrderId: number, lineType: BomLineType) {
    const recipeType = RECIPE_TYPE_BY_LINE_TYPE[lineType];
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id FROM "MA_Recipe"
      WHERE "WorkOrderId" = ${workOrderId} AND "RecipeType" = ${recipeType} AND "IsDeleted" = 0
      LIMIT 1
    `);
    return rows[0]?.id as number | undefined;
  }

  private async getOrCreateRecipeHeader(workOrderId: number, lineType: BomLineType, userId: number) {
    const existing = await this.findRecipeHeader(workOrderId, lineType);
    if (existing) return existing;
    const recipeType = RECIPE_TYPE_BY_LINE_TYPE[lineType];
    const recipeCode = `WO${workOrderId}-${lineType.toUpperCase()}`;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "MA_Recipe" ("CompanyId", "WorkplaceId", "WorkOrderId", "RecipeType", "RecipeCode", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${await legacyStampSql(this.prisma)}, ${workOrderId}, ${recipeType}, ${recipeCode}, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId" as id
    `);
    return rows[0].id as number;
  }

  // The Work Order's EFFECTIVE BOM for one lineType — what every screen and calculation reads
  // (BOM tab, C/S Details, Requirements, Planning, Cutting, Order Manufacturing, Copy Order).
  // See resolveEffectiveBom. `[]` still means "the Work Order owns no lines of this type", so
  // callers keep falling back to the Style Card's live BOM exactly as before.
  async listBom(workOrderId: number, lineType: BomLineType) {
    return (await this.resolveEffectiveBom(workOrderId, lineType)).lines;
  }

  // Has this Work Order's BOM of `lineType` been INITIALIZED (an MA_Recipe header exists)? The header
  // is created by the first write that carries lines (a Transfer from Style Card, a BOM-tab Save
  // with lines) and kept when every line is later removed. So:
  //  - header + lines      → the Work Order's own BOM (authoritative);
  //  - header, no lines    → intentionally EMPTY (still authoritative — never refilled from the Style Card);
  //  - no header           → UNINITIALIZED: only reads may show the Style Card BOM as a preview;
  //                          nothing writes it unless the user runs Transfer from Style Card.
  //
  // TRIM only (2026-12-11, user-confirmed): a Trim header that has NEVER held a line (no MA_RecipeItem
  // row at all, not even a removed one) counts as UNINITIALIZED. Such headers were created empty by an
  // older save (before upsertBom's guard below) and would otherwise hide the Style Card's Trim BOM for
  // good. A Trim BOM whose lines the user removed (removed rows exist) stays intentionally empty.
  // Fabric / Ornament / Process are unchanged.
  async isBomInitialized(workOrderId: number, lineType: BomLineType): Promise<boolean> {
    const recipeId = await this.findRecipeHeader(workOrderId, lineType);
    if (recipeId == null) return false;
    return lineType === 'trim' ? this.recipeEverHadLines(recipeId) : true;
  }

  private async recipeEverHadLines(recipeId: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "MA_RecipeItem" WHERE "RecipeId" = ${recipeId} LIMIT 1`);
    return rows.length > 0;
  }

  // READ ONLY — per BOM type: initialized? and how many saved lines (see isBomInitialized).
  async getBomStatus(workOrderId: number) {
    await this.assertOwned(workOrderId);
    const out: Record<string, { initialized: boolean; lines: number }> = {};
    for (const lt of BOM_LINE_TYPES) {
      const recipeId = await this.findRecipeHeader(workOrderId, lt);
      const n = recipeId
        ? Number((await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "MA_RecipeItem" WHERE "RecipeId" = ${recipeId} AND "IsDeleted" = 0`))[0]?.n ?? 0)
        : 0;
      out[lt] = { initialized: recipeId != null && (lt !== 'trim' || n > 0 || (await this.recipeEverHadLines(recipeId))), lines: n };
    }
    return out;
  }

  // The rows physically stored in MA_RecipeItem, with no Style Card inheritance applied.
  async listStoredBom(workOrderId: number, lineType: BomLineType) {
    await this.assertOwned(workOrderId);
    const recipeId = await this.findRecipeHeader(workOrderId, lineType);
    if (!recipeId) return [];
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${RECIPE_ITEM_SELECT} FROM "MA_RecipeItem" WHERE "RecipeId" = ${recipeId} AND "IsDeleted" = 0 ORDER BY "RecId"
    `);
    // SizeQuantities is JSON text in this legacy table — every reader gets the array (or null).
    return sanitizeRawRow(rows).map((r: any) => ({ ...r, sizeQuantities: readSizeQuantities(r.sizeQuantities) }));
  }

  // READ ONLY. Every (material, Material Color) of this Work Order's BOM type that has EVER been saved
  // with a Production Color (Variant2) — over every saved generation: upsertBom soft-deletes the
  // previous rows (IsDeleted = 1) on each write, so that history is all here. A line that is blank
  // NOW but appears here was cleared by a user; one that never appears was simply never mapped.
  // The Work Order screen's automatic Style-Card mapping uses this to fill only never-mapped
  // colours, so a user's Clear is never undone (explicit Work Order values > Style Card defaults).
  async listBomMappingHistory(workOrderId: number, lineType: BomLineType) {
    await this.assertOwned(workOrderId);
    const recipeId = await this.findRecipeHeader(workOrderId, lineType);
    if (!recipeId) return [];
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT DISTINCT "InventoryId" as "inventoryId", "Variant1" as "variant1", "ColorCardId" as "colorCardId"
      FROM "MA_RecipeItem"
      WHERE "RecipeId" = ${recipeId} AND COALESCE(TRIM("Variant2"), '') <> '' AND "ColorCardId" IS NOT NULL
    `);
    return sanitizeRawRow(rows);
  }

  private async styleCardIdOf(workOrderId: number): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "StyleCardId" as "styleCardId" FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} AND "IsDeleted" = 0
    `);
    return this.ownStyleCard(rows[0]?.styleCardId ?? null);
  }

  // The Style Card's current lines of one type, in Work Order BOM shape (the Transfer mapping),
  // ordered the same way every transfer copies them.
  private async styleLinesAsRecipe(styleCardId: string, lineType: BomLineType) {
    const rows = await this.prisma.styleBomLine.findMany({ where: { styleCardId, lineType }, orderBy: { sortOrder: 'asc' } });
    // Decimal columns as plain numbers — the same type a stored MA_RecipeItem row carries.
    return rows.map((l) => {
      const r: any = this.styleLineToRecipeLine(l);
      return { id: l.id, ...r, quantity: r.quantity != null ? Number(r.quantity) : undefined, price: r.price != null ? Number(r.price) : undefined };
    });
  }

  // Baseline = the Style Card values the Work Order's stored lines were last written against
  // (captured by upsertBom). A stored value that still equals its baseline was never changed on
  // the Work Order, so it inherits the Style Card's CURRENT value; one that differs is an explicit
  // Work Order override. Work Orders written before baselines existed have none recorded — for
  // those the first saved generation of the Work Order's own BOM (the rows its first transfer/save
  // wrote, kept as soft-deleted MA_RecipeItem rows once replaced, or the live rows if never
  // re-saved) stands in for it, so values untouched since then inherit and values edited since
  // then stay overrides.
  private async readBomBaseline(workOrderId: number, lineType: BomLineType, styleCardId: string, storedLines: any[]) {
    const saved = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "styleCardId", "lines" FROM "WorkOrderBomBaseline" WHERE "workOrderId" = ${workOrderId} AND "lineType" = ${lineType} LIMIT 1
    `);
    if (saved[0]) return saved[0].styleCardId === styleCardId ? (saved[0].lines as any[]) : null;
    const recipeId = await this.findRecipeHeader(workOrderId, lineType);
    if (!recipeId) return null;
    const firstGeneration = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${RECIPE_ITEM_SELECT} FROM "MA_RecipeItem"
      WHERE "RecipeId" = ${recipeId} AND "IsDeleted" = 1
        AND "DeletedAt" = (SELECT min("DeletedAt") FROM "MA_RecipeItem" WHERE "RecipeId" = ${recipeId} AND "IsDeleted" = 1)
      ORDER BY "RecId"
    `);
    return firstGeneration.length ? sanitizeRawRow(firstGeneration) : storedLines;
  }

  private async writeBomBaseline(workOrderId: number, lineType: BomLineType, styleCardId: string | null) {
    if (!styleCardId) {
      await this.prisma.$executeRaw(Prisma.sql`DELETE FROM "WorkOrderBomBaseline" WHERE "workOrderId" = ${workOrderId} AND "lineType" = ${lineType}`);
      return;
    }
    const lines = await this.styleLinesAsRecipe(styleCardId, lineType);
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "WorkOrderBomBaseline" ("id", "workOrderId", "lineType", "styleCardId", "lines", "capturedAt")
      VALUES (gen_random_uuid()::text, ${workOrderId}, ${lineType}, ${styleCardId}, ${JSON.stringify(lines)}::jsonb, now())
      ON CONFLICT ("workOrderId", "lineType") DO UPDATE SET "styleCardId" = EXCLUDED."styleCardId", "lines" = EXCLUDED."lines", "capturedAt" = now()
    `);
  }

  // The Work Order's BOM of one lineType — what every screen and calculation reads. Business rule
  // (approved 2026-11-22): the Style Card BOM is copied into a Work Order only by creating it /
  // "Transfer from Style Card" (an explicit action); after that the Work Order's OWN saved BOM is
  // authoritative and independent. So `lines` are EXACTLY the stored lines — no Style Card value is
  // merged in, no Style Card material is added, no Work Order line is dropped because the Style
  // Card changed (before, untouched fields followed the Style Card live and the next normal Save
  // persisted them).
  // The linked Style Card's CURRENT BOM is only compared, for information (Requirements' BOM
  // source notice) and for "Use Fix Quantity" (Requirements take that line's Style Card quantity —
  // never written to the BOM): per line, `styleCardValues` and the fields that differ
  // (`overriddenFields`), matched per material (bomMaterialKey) by occurrence; `removedOnWorkOrder`
  // = Style Card materials this Work Order does not have. No Style Card linked, or nothing stored:
  // the stored lines as they are.
  async resolveEffectiveBom(workOrderId: number, lineType: BomLineType) {
    const stored = await this.listStoredBom(workOrderId, lineType);
    const styleCardId = stored.length ? await this.styleCardIdOf(workOrderId) : null;
    const none = { lines: stored as any[], styleCardId, hasOwnLines: stored.length > 0, removedOnWorkOrder: [] as any[], removedFromStyleCard: [] as any[] };
    if (!styleCardId) return none;
    const style = await this.styleLinesAsRecipe(styleCardId, lineType);
    const styleByKey = groupByMaterial(style);
    const occurrence = new Map<string, number>();
    const lines: any[] = [];
    for (const own of stored) {
      const key = bomMaterialKey(own);
      const i = occurrence.get(key) ?? 0;
      occurrence.set(key, i + 1);
      const styleLines = styleByKey.get(key);
      // Not (or no longer) on the Style Card: the Work Order's own line, kept as it is.
      if (!styleLines?.length) { lines.push({ ...own, bomSource: 'work-order', overriddenFields: [] }); continue; }
      // Extra lines the Work Order split a material into (e.g. one per Production Color) compare
      // against that material's last Style line.
      const current = styleLines[Math.min(i, styleLines.length - 1)];
      const changed = BOM_INHERITED_FIELDS.filter((f) =>
        !(BOM_OPTIONAL_FLAG_FIELDS.has(f) && own[f] == null) && !sameBomValue(f, own[f], current[f]));
      const overriddenFields = BOM_INHERITED_FIELDS.filter((f) =>
        changed.includes(f) || ((BOM_CONSUMPTION_FIELDS as readonly string[]).includes(f) && BOM_CONSUMPTION_FIELDS.some((c) => changed.includes(c))));
      const styleCardValues: Record<string, any> = {};
      for (const f of BOM_INHERITED_FIELDS) styleCardValues[f] = current[f] ?? null;
      lines.push({ ...own, bomSource: 'style-card', overriddenFields, styleCardValues });
    }
    const storedKeys = new Set(stored.map(bomMaterialKey));
    const removedOnWorkOrder = style.filter((l) => !storedKeys.has(bomMaterialKey(l)));
    return { lines, styleCardId, hasOwnLines: true, removedOnWorkOrder, removedFromStyleCard: [] as any[] };
  }

  async upsertBom(workOrderId: number, lineType: BomLineType, lines: any[], userId: number, currentUserId?: string, companyId?: string) {
    const header = await this.get(workOrderId);
    // Writing NO lines to a type that was never initialized changes nothing: it must not create the
    // header and so turn "never initialized" into "intentionally empty" (the BOM tab saves all four
    // types, including ones the user never touched). Emptying an INITIALIZED type still writes.
    if (!(lines || []).length && !(await this.isBomInitialized(workOrderId, lineType))) return [];
    // Select Size is validated BEFORE anything is written (a bad size list must not leave the BOM
    // half-replaced); stored as JSON text, Fabric / Trim / Ornament only — Process never keeps one.
    lines = (lines || []).map((line) => {
      if (line?.sizeQuantities === undefined) return line;
      const sizes = takesSizes(lineType) ? normalizeSizeQuantities(line.sizeQuantities) : null;
      return { ...line, sizeQuantities: sizes ? JSON.stringify(sizes) : null };
    });
    const before = currentUserId && companyId ? await this.listStoredBom(workOrderId, lineType) : null;
    const recipeId = await this.getOrCreateRecipeHeader(workOrderId, lineType, userId);
    const toDb = await this.recipeItemToDb();
    await this.prisma.$executeRaw`UPDATE "MA_RecipeItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecipeId" = ${recipeId} AND "IsDeleted" = 0`;
    const recipeType = RECIPE_TYPE_BY_LINE_TYPE[lineType];
    for (const line of lines || []) {
      // BOM/Recipe line quantities — Consumption (Quantity), Marker dimensions, Weight and
      // Wastage % are all magnitudes with no signed meaning on MA_RecipeItem; Price is an
      // ordinary per-unit cost here (no discount/adjustment feature exists on a BOM line).
      assertAllNonNegative({
        Quantity: line.quantity, 'Marker Width': line.markerWidth, 'Marker Length': line.markerLength,
        'M2 Weight': line.m2Weight, Wastage: line.wastage, Price: line.price,
      });
      const cols = RECIPE_ITEM_COLUMNS.filter((c) => toDb(c, line[camel(c)]) !== undefined);
      if (!cols.length) continue;
      const colList = Prisma.raw(['"RecipeId"', '"RecipeType"', ...cols.map((c) => `"${c}"`), '"InsertedAt"', '"InsertedBy"', '"IsDeleted"', '"UUID"'].join(', '));
      const values = cols.map((c) => toDb(c, line[camel(c)]));
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "MA_RecipeItem" (${colList}) VALUES (${recipeId}, ${recipeType}, ${Prisma.join(values)}, now(), ${userId}, 0, gen_random_uuid())
      `);
    }
    // Every Work Order BOM write (BOM tab, C/S Details, Transfer, Requirements edits, Copy Order)
    // comes through here, so this is where the baseline for resolveEffectiveBom is recorded: the
    // lines just written were based on the Style Card as it is now.
    await this.writeBomBaseline(workOrderId, lineType, await this.ownStyleCard(header.styleCardId ?? null));
    const after = await this.listStoredBom(workOrderId, lineType);
    if (currentUserId && companyId && hasRealChanges({ lines: before }, { lines: after })) {
      this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_RecipeItem', entityId: String(recipeId), action: AUDIT_ACTIONS.UPDATE,
        parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: header.workOrderNo,
        before: { [`Work Order BOM ${lineType} (MA_RecipeItem)`]: before }, after: { [`Work Order BOM ${lineType} (MA_RecipeItem)`]: after },
      });
    }
    return this.listBom(workOrderId, lineType);
  }

  // "Transfer from Style Card" — reads the EXISTING StyleBomLine rows for the selected Style
  // (Prisma-native, same table style-extras.service.ts already reads/writes for the Style Card's
  // own BOM tab) and copies them into this Work Order's OWN MA_RecipeItem rows. This is a one-way
  // copy: the Work Order's copy is then independently editable and never writes back to
  // StyleBomLine/StyleCard, satisfying "Work Order BOM is a Work-Order-specific COPY".
  // Key names here must match camel(col) exactly (upsertBom looks each column up via
  // line[camel(c)]) — a UD_ column camelizes to "uD_Xxx" (first char lowercased, rest untouched),
  // not "udXxx". Shared by previewBomTransferFromStyleCard and transferBomFromStyleCardForType
  // (fabric-yarn-requirements.service.ts's own per-line Material Color edit) can reuse the exact
  // same field mapping for a single lineType instead of duplicating this list.
  private styleLineToRecipeLine(l: any) {
    return {
      inventoryId: l.fabricInventoryId ?? undefined,
      explanation: l.explanation ?? undefined,
      variant1: l.variant ?? undefined,
      isCutting: l.willBeCut ? 1 : 0,
      isMaster: l.mainFabric ? 1 : 0,
      unitId: l.unitId ?? undefined,
      quantity: l.quantity ?? undefined,
      price: l.unitPrice ?? undefined,
      colorCardId: l.colorCardId ?? undefined,
      // StyleBomLine's wastePct/dyeWastagePct/printWastagePct/otherWastagePct combine into
      // MA_RecipeItem's single Wastage column — the same non-compound sum the Style Card's own
      // Calculated Qty (applyWaste) and BomTab's Work Order save path use, Print Wastage included.
      wastage: (Number(l.wastePct) || 0) + (Number(l.dyeWastagePct) || 0) + (Number(l.printWastagePct) || 0) + (Number(l.otherWastagePct) || 0),
      uD_Component: l.component ?? undefined,
      uD_Dia: l.dia ?? undefined,
      uD_Guage: l.gauge ?? undefined,
      uD_FinishWidth: l.finishWidth ?? undefined,
      uD_FinishRoute: l.finishRoute ?? undefined,
      uD_Revision: l.revision ?? undefined,
      uD_Placement: l.placement ?? undefined,
      uD_Remarks: l.process ?? undefined, // Process has no free-text column here — see RECIPE_ITEM_COLUMNS' own comment
      notForRequirement: l.notForRequirement ? 1 : 0,
      isFixQuantity: l.useFixQuantity ? 1 : 0,
      // "Select Size" — copied as it is (Fabric / Trim / Ornament; none = every size).
      sizeQuantities: takesSizes(l.lineType) ? readSizeQuantities(l.sizeQuantities) ?? undefined : undefined,
      // MarkerWidth/MarkerLength/M2Weight are NOT transferred — StyleBomLine has no columns
      // for them at all (they're calculator-only inputs in StyleCard mode), so there is
      // nothing to copy; a Work Order user re-enters them directly if needed.
    };
  }

  // Matches fabric-yarn-requirements.service.ts's/work-orders/page.tsx's own COLOR_SIZE_SEP
  // exactly — the existing client-side convention encoding Manufacturing Quantities' Color+Size
  // into MA_WorkOrderItemVariant.Explanation.
  private static readonly COLOR_SIZE_SEP = '‖';

  // This Work Order's own real, saved Production Colors (Manufacturing Quantities), in the order
  // each first appears — never invented, never a Style Card colorway.
  async resolveProductionColors(workOrderId: number): Promise<string[]> {
    const items = await this.listItems(workOrderId);
    const primaryItemId = items[0]?.id;
    if (primaryItemId == null) return [];
    const variants = await this.listItemVariants(primaryItemId);
    const seen = new Set<string>();
    const colors: string[] = [];
    for (const v of variants as any[]) {
      const [colorRaw] = String(v.explanation || '').split(WorkOrderService.COLOR_SIZE_SEP);
      const color = colorRaw.trim();
      if (color && !seen.has(color.toLowerCase())) { seen.add(color.toLowerCase()); colors.push(color); }
    }
    return colors;
  }

  // "Transfer from Style Card" — READ ONLY. Returns the Style Card's BOM already mapped into this
  // Work Order's own MA_RecipeItem line shape (the same styleLineToRecipeLine field mapping the
  // transfer has always applied — one Work Order line per Style line, in sortOrder, Variant-2
  // blank: a Production Color mapping is only ever set explicitly), keyed by lineType, and writes
  // NOTHING. The Work Order screen loads these lines into its BOM grid as an unsaved edit; they are
  // persisted only by the Work Order's own Save (BomTab's save → upsertBom), exactly like any other
  // BOM change — so closing without Save leaves the saved BOM untouched. `lineType` narrows the
  // result to one type; omitted, every type is returned.
  async previewBomTransferFromStyleCard(workOrderId: number, styleCardId: string, lineType?: BomLineType) {
    if (!styleCardId) throw new BadRequestException('styleCardId is required');
    if (lineType && !BOM_LINE_TYPES.includes(lineType)) throw new BadRequestException(`Unknown BOM line type "${lineType}"`);
    await this.get(workOrderId);
    if (!(await this.ownStyleCard(styleCardId))) throw new NotFoundException('Style card not found');
    const lineTypes = lineType ? [lineType] : [...BOM_LINE_TYPES];
    const styleLines = await this.prisma.styleBomLine.findMany({ where: { styleCardId, lineType: { in: lineTypes } }, orderBy: { sortOrder: 'asc' } });
    const lines: Record<string, any[]> = {};
    for (const lt of lineTypes) {
      lines[lt] = styleLines.filter((l) => l.lineType === lt).map((l) => this.styleLineToRecipeLine(l));
    }
    return { styleCardId, lineTypes, lines };
  }

  // Scoped, single-lineType version of the above — transfers ONLY the given lineType's Style BOM
  // lines into the Work Order's own real BOM, never touching the other three types (a full
  // all-types transfer would silently overwrite an already-owned Trim/Ornament/Process
  // BOM the user separately edited, just because Fabric needed to be promoted). Used by
  // fabric-yarn-requirements.service.ts's setMaterialColorForLine() to implicitly promote a
  // Style-Card-fallback Requirements row into a real, independently-editable BOM line the moment
  // its Material Color is changed — the same "first edit promotes the fallback" rule the Work
  // Order's own C/S Details material columns already apply. Ordered by StyleBomLine's own
  // sortOrder so the Nth line here is always the Nth line resolveBomLines()/getMaterialRequirements
  // would have shown, letting the caller match a clicked row back to its newly-created own line by
  // position.
  async transferBomFromStyleCardForType(workOrderId: number, styleCardId: string, lineType: BomLineType, userId: number) {
    await this.get(workOrderId);
    if (!(await this.ownStyleCard(styleCardId))) throw new NotFoundException('Style card not found');
    const styleLines = await this.prisma.styleBomLine.findMany({ where: { styleCardId, lineType }, orderBy: { sortOrder: 'asc' } });
    // One line per Style line, in the same order (the caller's implicit-promotion matching depends
    // on position), Variant-2 blank — no Production Color is ever assigned here.
    const lines = styleLines.map((l) => this.styleLineToRecipeLine(l));
    return this.upsertBom(workOrderId, lineType, lines, userId);
  }
}
