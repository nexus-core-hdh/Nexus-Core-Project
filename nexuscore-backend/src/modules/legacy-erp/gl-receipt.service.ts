import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ListPaging, runLegacyList } from './list-paging.util';
import { DeleteDependencyService } from './delete-dependency.service';
import { getReceiptTypeConfig } from './receipt-types.config';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { GlBalanceService } from './gl-balance.service';
import { PartyLedgerService } from './party-ledger.service';
import { assertAccountingSchema } from './accounting-schema';
import { amountDecimals, localToday } from './amount-precision';

// GL Receipt (journal voucher) — the existing legacy GL_Receipt / GL_ReceiptItem tables (no new
// column on them). Backs Finance ERP › General Ledger › GL Receipts. A system-generated invoice JV's
// item lines also have a row each in GL_ReceiptItemSourceSnapshot (the invoice line's item details
// as posted — display only; see insertGenerated / ITEM_FROM).
//
// Verified against the live schema (information_schema / pg_constraint):
//  - GL_ReceiptItem.GLReceiptId -> GL_Receipt.RecId (the lines), AccountId -> GL_Account.RecId,
//    CostCenterId -> FI_CostCenter.RecId; GL_Receipt.ProjectId -> FI_Project.RecId,
//    WorkplaceId -> MD_Workplace.RecId; GL_ReceiptAttachment.ReceiptId -> GL_Receipt.RecId.
//  - ManufacturingOrderNo is a plain varchar on the line (no FK): it holds a Work Order number
//    (MA_WorkOrder.WorkOrderNo), validated here against the company's work orders.
//  - Source documents point AT a GL receipt through their own GLReceiptId (IM_Invoice, IM_Receipt,
//    FI_Receipt, ...); that link is what the screen's Resource fields show (resolveResource).
//  - No unique index on ReceiptNo: numbering and the duplicate check run under a per-company
//    advisory transaction lock.
//
// Rules (manual GL receipts; an invoice's generated JV and its reversal are inserted by
// invoice-journal.service.ts through insertGenerated(), locked from the start):
//  - Debit/Credit totals on the header are the sum of its live lines, kept in step on every line write.
//  - A line has one GL account of the company (an active one when chosen), non-negative amounts,
//    and never both a debit and a credit.
//  - A receipt flagged approved, locked, closed or cancelled (legacy flags) is read-only.
//  - Dates are exchanged as plain YYYY-MM-DD text (to_char / ::timestamp), so no time-zone shift.
const RECEIPT_TYPE = 1;
export const GL_RECEIPT_TYPE_LABEL = 'General Ledger Receipt';
const NUMBER_DIGITS = 8;
const SCREEN_KEY = '/finance-erp/general-ledger/gl-receipts';

/** An invoice line's item details as they stood when its JV line was posted (GL_ReceiptItemSourceSnapshot).
 *  Numbers are exact decimal text as read from the receipt line, never re-rounded. */
export interface ItemSourceSnapshot {
  sourceReceiptItemId: number; sourceReceiptNo: string | null;
  itemCode: string | null; itemName: string | null; colorCode: string | null; colorName: string | null; variant1Name: string | null; unitCode: string | null;
  grossQuantity: string | null; quantity: string | null; unitPrice: string | null; vatIncluded: boolean | null; vatRate: string | null;
  itemTotal: string | null; discountRate: string | null; discountAmount: string | null; vatAmount: string | null; vatBaseAmount: string | null; netItemTotal: string | null;
}

export interface GlReceiptActor { userId: number; auditUserId?: string; auditCompanyId?: string }

const HEADER_SELECT = Prisma.raw(`
  h."RecId"::int as id, h."ReceiptType" as "receiptType", h."ReceiptNo" as "receiptNo",
  to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate", h."DocumentNo" as "documentNo",
  h."ControlCode" as "controlCode", h."SpecialCode" as "specialCode", h."AccessCode" as "accessCode",
  h."ProjectId" as "projectId", p."ProjectCode" as "projectCode", p."ProjectName" as "projectName",
  h."Explanation" as "explanation", h."RegBookNo" as "regBookNo",
  h."WorkplaceId" as "workplaceId", w."WorkplaceName" as "workplaceName",
  COALESCE(h."Debit", 0)::float8 as "debit", COALESCE(h."Credit", 0)::float8 as "credit",
  COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
  COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
`);
const HEADER_FROM = Prisma.raw(`
  FROM "GL_Receipt" h
  LEFT JOIN "FI_Project" p ON p."RecId" = h."ProjectId"
  LEFT JOIN "MD_Workplace" w ON w."RecId" = h."WorkplaceId"
`);

const ITEM_SELECT = Prisma.raw(`
  i."RecId"::int as id, i."GLReceiptId"::int as "glReceiptId", i."ItemOrderNo" as "itemOrderNo",
  i."AccountId" as "accountId", a."AccountCode" as "accountCode", a."AccountName" as "accountName",
  i."CostCenterId" as "costCenterId", c."CostCenterCode" as "costCenterCode", c."CostCenterName" as "costCenterName",
  i."Explanation" as "explanation",
  -- Work Order No: the line's own; a generated invoice JV line posted before the JV carried it shows
  -- its source receipt line's Work Order (see ITEM_FROM) — display only, the posted row is unchanged.
  COALESCE(NULLIF(btrim(i."ManufacturingOrderNo"), ''), swo."WorkOrderNo") as "manufacturingOrderNo",
  to_char(i."TermDate", 'YYYY-MM-DD') as "termDate", i."DocumentNo" as "documentNo",
  COALESCE(i."Debit", 0)::float8 as "debit", COALESCE(i."Credit", 0)::float8 as "credit",
  -- Invoice item details AS POSTED (GL_ReceiptItemSourceSnapshot, see ITEM_FROM): null on manual lines,
  -- on a JV's party line and on vouchers generated before the snapshot table existed.
  ss."sourceReceiptItemId"::int as "sourceItemId", ss."sourceReceiptNo" as "sourceReceiptNo",
  ss."itemCode" as "itemCode", ss."itemName" as "itemName", ss."colorCode" as "colorCode", ss."colorName" as "colorName",
  ss."variant1Name" as "variant1Name", ss."unitCode" as "unitCode",
  ss."grossQuantity"::float8 as "grossQuantity", ss."quantity"::float8 as "quantity", ss."unitPrice"::float8 as "unitPrice",
  CASE WHEN ss."vatIncluded" IS NULL THEN NULL WHEN ss."vatIncluded" THEN 1 ELSE 0 END as "vatIncluded", ss."vatRate"::float8 as "vatRate",
  ss."itemTotal"::float8 as "itemTotal", ss."discountRate"::float8 as "discountRate", ss."discountAmount"::float8 as "discountAmount",
  ss."vatAmount"::float8 as "vatAmount", ss."vatBaseAmount"::float8 as "vatBaseAmount", ss."netItemTotal"::float8 as "netItemTotal"
`);
// A generated JV line's invoice item details are read ONLY from the snapshot written with the line
// (GL_ReceiptItemSourceSnapshot, migration 20261111000000) — never from the live invoice line, so a
// voucher keeps showing what was posted after its invoice is reversed and edited, or a master renamed.
// The snapshot must belong to the voucher's own company. Manual lines never have one.
const ITEM_FROM = Prisma.raw(`
  FROM "GL_ReceiptItem" i
  LEFT JOIN "GL_Account" a ON a."RecId" = i."AccountId"
  LEFT JOIN "FI_CostCenter" c ON c."RecId" = i."CostCenterId"
  LEFT JOIN "GL_Receipt" gh ON gh."RecId" = i."GLReceiptId"
  LEFT JOIN "GL_ReceiptItemSourceSnapshot" ss ON ss."glReceiptItemId" = i."RecId" AND ss."companyId" = gh."CompanyId"
  -- The Work Order of a generated line's source receipt line (snapshot sourceReceiptItemId ->
  -- IM_ReceiptItem.WorkOrderReceiptItemId -> MA_WorkOrderItem -> MA_WorkOrder of the voucher's
  -- company): one row each by primary key. Manual lines have no snapshot, so none.
  LEFT JOIN "IM_ReceiptItem" sri ON sri."RecId" = ss."sourceReceiptItemId"
  LEFT JOIN "MA_WorkOrderItem" swi ON swi."RecId" = sri."WorkOrderReceiptItemId"
  LEFT JOIN "MA_WorkOrder" swo ON swo."RecId" = swi."WorkOrderId" AND swo."CompanyId" = gh."CompanyId"
`);

// Source documents that link to a GL receipt (header tables with their own ReceiptNo/ReceiptType).
// Line-level referrers (FI_ReceiptItem, FI_ChequeReceiptItem, FI_EximImportWarehouseItem) have no
// document number of their own and are not shown as a Resource.
// `kind` is the stable key the GL Receipt screen uses to open the source document's own screen.
const RESOURCE_TABLES: Array<[table: string, label: string, typeLabels: boolean, kind: string]> = [
  ['IM_Invoice', 'Invoice', true, 'invoice'],
  ['IM_Receipt', 'Inventory Receipt', true, 'inventory-receipt'],
  ['IM_OrderReceipt', 'Purchase Order', false, 'purchase-order'],
  ['IM_DemandReceipt', 'Demand Receipt', false, 'demand-receipt'],
  ['IM_QuotationReceipt', 'Quotation', false, 'quotation'],
  ['FI_Receipt', 'Financial Receipt', false, 'financial-receipt'],
  ['FI_BankReceipt', 'Bank Receipt', false, 'bank-receipt'],
  ['FI_ChequeReceipt', 'Cheque Receipt', false, 'cheque-receipt'],
  ['FI_BankCredit', 'Bank Credit', false, 'bank-credit'],
  ['SM_Contract', 'Contract', false, 'contract'],
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const has = (o: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};

@Injectable()
export class GlReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly deleteGuard: DeleteDependencyService,
    private readonly audit: AuditService,
    private readonly glBalances: GlBalanceService = new GlBalanceService(prisma),
    private readonly partyLedger: PartyLedgerService = new PartyLedgerService(prisma),
  ) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId; // company isolation
  }

  // ── Value checks ────────────────────────────────────────────────────────────────────────
  private date(v: unknown, label: string, required: boolean): string | null {
    const s = text(v);
    if (!s) {
      if (required) throw new BadRequestException(`${label} is required`);
      return null;
    }
    const d = s.slice(0, 10);
    if (!DATE_RE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new BadRequestException(`${label} must be a date (YYYY-MM-DD)`);
    return d;
  }

  private amount(v: unknown, label: string): number {
    if (v == null || v === '') return 0;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new BadRequestException(`${label} must be a number`);
    if (n < 0) throw new BadRequestException(`${label} cannot be negative`);
    return n;
  }

  private smallint(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < -32768 || n > 32767) throw new BadRequestException(`${label} must be a whole number`);
    return n;
  }

  private id(v: unknown): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException('Invalid reference id');
    return n;
  }

  /** A company-owned (or shared NULL-company) master row that is not deleted, else 400. */
  private async assertMaster(db: Prisma.TransactionClient | PrismaService, table: 'FI_Project', id: number | null, label: string) {
    if (id == null) return;
    const cid = await this.cid();
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "RecId" = ${id}
        AND ("CompanyId" = ${cid} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!rows.length) throw new BadRequestException(`${label} not found`);
  }

  /**
   * A cost center (FI_CostCenter) of the company — or a shared NULL-company row — that is not
   * deleted; a newly chosen one must also be active (InUse = 1), the same rule as accounts below and
   * as the Cost Centers screen / pickers (Master Lookup "cost-center", activeColumn InUse). A line
   * keeps a cost center it already has even if that cost center was deactivated since.
   */
  private async assertCostCenter(db: Prisma.TransactionClient, id: number | null, mustBeActive: boolean) {
    if (id == null) return;
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT "CostCenterCode" as code, COALESCE("InUse", 0) = 1 as active FROM "FI_CostCenter"
      WHERE "RecId" = ${id} AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!rows.length) throw new BadRequestException('Cost center not found');
    if (mustBeActive && !rows[0].active) throw new BadRequestException(`Cost center ${rows[0].code} is inactive and cannot be selected`);
  }

  /** A GL account of the company; a newly chosen account must also be active (InUse = 1). */
  private async assertAccount(db: Prisma.TransactionClient, accountId: number | null, mustBeActive: boolean) {
    if (accountId == null) throw new BadRequestException('Account is required');
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT "AccountCode" as code, COALESCE("InUse", 0) = 1 as active FROM "GL_Account"
      WHERE "RecId" = ${accountId} AND "CompanyId" = ${await this.cid()} AND "IsDeleted" = 0`);
    if (!rows.length) throw new BadRequestException('Account not found');
    if (mustBeActive && !rows[0].active) throw new BadRequestException(`Account ${rows[0].code} is inactive and cannot be selected`);
  }

  private async assertWorkOrderNo(db: Prisma.TransactionClient, no: string | null) {
    if (!no) return;
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "MA_WorkOrder" WHERE "WorkOrderNo" = ${no}
        AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0 LIMIT 1`);
    if (!rows.length) throw new BadRequestException(`Manufacturing order ${no} not found`);
  }

  private readOnlyReason(h: { isApproved?: boolean; isLocked?: boolean; isClosed?: boolean; isCancelled?: boolean }): string | null {
    if (h.isCancelled) return 'cancelled';
    if (h.isClosed) return 'closed';
    if (h.isLocked) return 'posted';
    if (h.isApproved) return 'approved';
    return null;
  }

  /** Lifecycle state shown to users (gl-balance.service.ts defines which states count in balances):
   *  draft (editable, not in balances) → posted (locked; corrected only by a reversal). */
  private postingStatus(h: { isApproved?: boolean; isLocked?: boolean; isClosed?: boolean; isCancelled?: boolean }) {
    if (h.isCancelled) return 'cancelled';
    if (h.isLocked) return 'posted';
    if (h.isClosed) return 'closed';
    if (h.isApproved) return 'approved-not-posted';
    return 'draft';
  }

  // ── Header ──────────────────────────────────────────────────────────────────────────────
  private whereOwn(cid: number) {
    return Prisma.sql`h."IsDeleted" = 0 AND h."ReceiptType" = ${RECEIPT_TYPE} AND h."CompanyId" = ${cid}`;
  }

  private shape(row: any) {
    const r = sanitizeRawRow(row);
    return { ...r, receiptTypeLabel: GL_RECEIPT_TYPE_LABEL, readOnlyReason: this.readOnlyReason(r), postingStatus: this.postingStatus(r) };
  }

  /** Reversal links of a voucher (GL_ReceiptReversal), when the subledger schema is installed. */
  private async reversalInfo(id: number) {
    if (!(await this.partyLedger.ready())) return { reversedBy: null, reverses: null };
    return { reversedBy: await this.partyLedger.reversalOf(this.prisma, id), reverses: await this.partyLedger.originalOf(this.prisma, id) };
  }

  async list(search?: string, paging: ListPaging | null = null) {
    const term = text(search);
    const filter = term
      ? Prisma.sql`AND (h."ReceiptNo" ILIKE ${`%${term}%`} OR h."DocumentNo" ILIKE ${`%${term}%`} OR h."Explanation" ILIKE ${`%${term}%`})`
      : Prisma.empty;
    return runLegacyList(this.prisma, {
      select: HEADER_SELECT,
      from: Prisma.sql`${HEADER_FROM} WHERE ${this.whereOwn(await this.cid())} ${filter}`,
      sortable: {
        receiptNo: Prisma.sql`h."ReceiptNo"`, receiptDate: Prisma.sql`h."ReceiptDate"`, documentNo: Prisma.sql`h."DocumentNo"`,
        debit: Prisma.sql`h."Debit"`, credit: Prisma.sql`h."Credit"`,
      },
      defaultSortBy: 'receiptNo', defaultSortDir: 'desc', tiebreak: Prisma.sql`h."RecId"`, legacyLimit: 200,
    }, paging, (rows) => rows.map((r) => this.shape(r)));
  }

  private async findOne(where: Prisma.Sql, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`SELECT ${HEADER_SELECT} ${HEADER_FROM} WHERE ${this.whereOwn(await this.cid())} AND ${where}`);
    if (!rows.length) throw new NotFoundException('GL receipt not found');
    return this.shape(rows[0]);
  }

  async get(id: number) {
    const header = await this.findOne(Prisma.sql`h."RecId" = ${id}`);
    return { ...header, resource: await this.resolveResource(id), hasInvoiceLines: await this.hasInvoiceLines(id), ...(await this.reversalInfo(id)) };
  }

  async getByReceiptNo(receiptNo: string) {
    const header = await this.findOne(Prisma.sql`h."ReceiptNo" = ${String(receiptNo).trim()}`);
    return { ...header, resource: await this.resolveResource(header.id), hasInvoiceLines: await this.hasInvoiceLines(header.id), ...(await this.reversalInfo(header.id)) };
  }

  /** True when a line of this receipt carries the posted item details of the invoice line it was
   *  generated from (its snapshot): the screen then offers the invoice item columns (its JV layout). */
  private async hasInvoiceLines(id: number) {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(ss."id")::int as n ${ITEM_FROM} WHERE i."GLReceiptId" = ${id} AND i."IsDeleted" = 0`);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** The source document that points at this GL receipt (its own GLReceiptId), if any. */
  private async resolveResource(id: number) {
    const parts = RESOURCE_TABLES.map(([table], i) => Prisma.sql`
      SELECT ${i}::int as k, "RecId"::int as rid, "ReceiptNo"::text as no, "ReceiptType"::int as t FROM ${Prisma.raw(`"${table}"`)}
      WHERE "GLReceiptId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM (${Prisma.join(parts, ' UNION ALL ')}) x ORDER BY k LIMIT 1`);
    if (!rows.length) return null;
    const [, label, typeLabels, kind] = RESOURCE_TABLES[rows[0].k];
    const t = rows[0].t;
    const typeLabel = typeLabels && t != null ? getReceiptTypeConfig(Number(t))?.label : undefined;
    return {
      resource: label,
      resourceType: t == null ? null : typeLabel ? `${t}-${typeLabel}` : String(t),
      resourceNo: rows[0].no ?? null,
      // What the screen needs to open the source document itself (its record id + type).
      resourceKind: kind,
      resourceId: rows[0].rid ?? null,
      resourceReceiptType: t == null ? null : Number(t),
    };
  }

  private async lockNumbering(tx: Prisma.TransactionClient, cid: number) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`GL_Receipt:${cid}:${RECEIPT_TYPE}`}))`);
  }

  private async nextNo(db: Prisma.TransactionClient | PrismaService, cid: number): Promise<string> {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE(MAX(("ReceiptNo")::numeric), 0)::text as last FROM "GL_Receipt"
      WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${RECEIPT_TYPE} AND "ReceiptNo" ~ '^[0-9]{1,18}$'`);
    const next = BigInt(rows[0]?.last ?? '0') + 1n;
    return next.toString().padStart(NUMBER_DIGITS, '0');
  }

  /** Preview only — the number is assigned when the receipt is saved. */
  async nextReceiptNo() {
    return this.nextNo(this.prisma, await this.cid());
  }

  private async assertNoFree(db: Prisma.TransactionClient, cid: number, no: string, excludeId?: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "GL_Receipt" WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${RECEIPT_TYPE} AND "IsDeleted" = 0
        AND LOWER("ReceiptNo") = LOWER(${no}) ${excludeId ? Prisma.sql`AND "RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A GL receipt with Receipt No ${no} already exists`);
  }

  /** Header fields a user may set, validated. Only keys present in dto are returned. */
  private async headerValues(dto: Record<string, any>, creating: boolean) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'receiptDate')) v.ReceiptDate = this.date(dto.receiptDate, 'Receipt Date', true);
    if (has(dto, 'documentNo')) v.DocumentNo = text(dto.documentNo);
    if (has(dto, 'controlCode')) v.ControlCode = this.smallint(dto.controlCode, 'C');
    if (has(dto, 'specialCode')) v.SpecialCode = text(dto.specialCode);
    if (has(dto, 'accessCode')) v.AccessCode = text(dto.accessCode);
    if (has(dto, 'explanation')) v.Explanation = text(dto.explanation);
    if (has(dto, 'projectId')) {
      v.ProjectId = this.id(dto.projectId);
      await this.assertMaster(this.prisma, 'FI_Project', v.ProjectId as number | null, 'Project');
    }
    return v;
  }

  private sqlValue(col: string, value: unknown): Prisma.Sql {
    if (value == null) return Prisma.sql`NULL`;
    if (col === 'ReceiptDate' || col === 'TermDate') return Prisma.sql`${value}::timestamp`;
    if (col === 'Debit' || col === 'Credit') return Prisma.sql`${String(value)}::numeric`;
    return Prisma.sql`${value}`;
  }

  async create(dto: Record<string, any>, actor: GlReceiptActor) {
    const values = await this.headerValues(dto ?? {}, true);
    const ctx = await currentLegacyCompany(this.prisma);
    const manualNo = text(dto?.receiptNo);
    const id = await this.prisma.$transaction(async (tx) => {
      await this.lockNumbering(tx, ctx.legacyCompanyId);
      const receiptNo = manualNo ?? (await this.nextNo(tx, ctx.legacyCompanyId));
      await this.assertNoFree(tx, ctx.legacyCompanyId, receiptNo);
      const cols = Object.keys(values);
      const rows = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "GL_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))},
          "Debit", "Credit", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, ${RECEIPT_TYPE}, ${receiptNo}, ${Prisma.join(cols.map((c) => this.sqlValue(c, values[c])))},
          0, 0, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      return rows[0].id as number;
    });
    const created = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'GLReceipt', id, created.receiptNo, undefined, created);
    return created;
  }

  /**
   * A system-generated voucher (an invoice's JV, or the reversal of one — invoice-journal.service.ts):
   * header + lines inserted inside the CALLER's transaction (so they commit or roll back with the
   * source document's link), numbered in the same per-company series as manual GL receipts under the
   * same advisory lock, and created LOCKED (IsLocked = 1, the existing legacy flag) — lockEditable()
   * then refuses every manual-entry route (header, lines, attachments, delete) for it. Lines must
   * already be rounded and balanced; this re-checks Σ debit = Σ credit as a last guard.
   */
  async insertGenerated(
    tx: Prisma.TransactionClient,
    header: { receiptDate: string; documentNo: string | null; explanation: string | null },
    lines: Array<{ accountId: number; costCenterId: number | null; explanation: string | null; manufacturingOrderNo: string | null; documentNo: string | null; debit: string; credit: string;
      /** The invoice line's item details as posted (written to GL_ReceiptItemSourceSnapshot; its
       *  sourceReceiptItemId also goes to GL_ReceiptItem.SourceId); null on the party line. */
      snapshot?: ItemSourceSnapshot | null }>,
    userId: number,
  ): Promise<{ id: number; receiptNo: string; lineIds: number[] }> {
    const toCents = (s: string) => Math.round(Number(s) * 1e8);
    const debit = lines.reduce((s, l) => s + toCents(l.debit), 0);
    const credit = lines.reduce((s, l) => s + toCents(l.credit), 0);
    if (!lines.length || debit !== credit || debit === 0) throw new BadRequestException('A journal voucher must have lines whose debits equal their credits');
    // Text columns are legacy varchar domains (UdtExpShort = 50, UdtExpLong = 100): a value that
    // doesn't fit is refused here, naming the field, before anything is written — never cut silently,
    // never left to surface as a bare database error.
    const tooLong: string[] = [];
    const fits = (where: string, value: string | null | undefined, max: number) => {
      if (value != null && value.length > max) tooLong.push(`${where} is ${value.length} characters — at most ${max}`);
    };
    fits('Document No', header.documentNo, 50);
    fits('Explanation', header.explanation, 100);
    lines.forEach((l, i) => {
      fits(`Line ${i + 1} Explanation`, l.explanation, 100);
      fits(`Line ${i + 1} Document No`, l.documentNo, 50);
      fits(`Line ${i + 1} Manufacturing Order No`, l.manufacturingOrderNo, 50);
    });
    if (tooLong.length) throw new BadRequestException(`The journal voucher can't be saved: ${tooLong.join('; ')}.`);
    const date = this.date(header.receiptDate, 'Receipt Date', true)!;
    const ctx = await currentLegacyCompany(this.prisma);
    await this.lockNumbering(tx, ctx.legacyCompanyId);
    const receiptNo = await this.nextNo(tx, ctx.legacyCompanyId);
    await this.assertNoFree(tx, ctx.legacyCompanyId, receiptNo);
    const total = (debit / 1e8).toFixed(8);
    const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "GL_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", "ReceiptDate", "DocumentNo", "Explanation",
        "Debit", "Credit", "IsLocked", "LockedAt", "LockedBy", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, ${RECEIPT_TYPE}, ${receiptNo}, ${date}::timestamp, ${header.documentNo}, ${header.explanation},
        ${total}::numeric, ${total}::numeric, 1, now(), ${userId}, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId"::int as id`);
    let order = 0;
    const lineIds: number[] = [];
    for (const l of lines) {
      const snap = l.snapshot ?? null;
      const [item] = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
        INSERT INTO "GL_ReceiptItem" ("GLReceiptId", "ReceiptType", "ReceiptDate", "ItemOrderNo", "AccountId", "CostCenterId", "Explanation",
          "ManufacturingOrderNo", "DocumentNo", "Debit", "Credit", "SourceId", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${h.id}, ${RECEIPT_TYPE}, ${date}::timestamp, ${++order}, ${l.accountId}, ${l.costCenterId}, ${l.explanation},
          ${l.manufacturingOrderNo}, ${l.documentNo}, ${l.debit}::numeric, ${l.credit}::numeric, ${snap?.sourceReceiptItemId ?? null}::bigint, now(), ${userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      lineIds.push(item.id);
      // The line's item details as posted — same transaction, so a JV never exists without them.
      if (snap) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "GL_ReceiptItemSourceSnapshot" ("glReceiptItemId", "companyId", "sourceReceiptItemId", "sourceReceiptNo",
            "itemCode", "itemName", "colorCode", "colorName", "variant1Name", "unitCode",
            "grossQuantity", "quantity", "unitPrice", "vatIncluded", "vatRate", "itemTotal", "discountRate", "discountAmount",
            "vatAmount", "vatBaseAmount", "netItemTotal", "createdBy")
          VALUES (${item.id}, ${ctx.legacyCompanyId}, ${snap.sourceReceiptItemId}::bigint, ${snap.sourceReceiptNo},
            ${snap.itemCode}, ${snap.itemName}, ${snap.colorCode}, ${snap.colorName}, ${snap.variant1Name}, ${snap.unitCode},
            ${snap.grossQuantity}::numeric, ${snap.quantity}::numeric, ${snap.unitPrice}::numeric, ${snap.vatIncluded}::boolean, ${snap.vatRate}::numeric,
            ${snap.itemTotal}::numeric, ${snap.discountRate}::numeric, ${snap.discountAmount}::numeric,
            ${snap.vatAmount}::numeric, ${snap.vatBaseAmount}::numeric, ${snap.netItemTotal}::numeric, ${userId})`);
      }
    }
    return { id: h.id as number, receiptNo, lineIds };
  }

  /** Live lines of a GL receipt of this company, for a reversal (invoice-journal.service.ts). */
  async linesForReversal(tx: Prisma.TransactionClient, id: number) {
    const rows = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT i."AccountId"::int as "accountId", i."CostCenterId" as "costCenterId", i."Explanation" as explanation,
        i."ManufacturingOrderNo" as "manufacturingOrderNo", i."DocumentNo" as "documentNo",
        COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit,
        ss."id"::text as "snapshotId", ss."sourceReceiptItemId"::int as "sourceReceiptItemId", ss."sourceReceiptNo" as "sourceReceiptNo",
        ss."itemCode" as "itemCode", ss."itemName" as "itemName", ss."colorCode" as "colorCode", ss."colorName" as "colorName",
        ss."variant1Name" as "variant1Name", ss."unitCode" as "unitCode",
        ss."grossQuantity"::text as "grossQuantity", ss."quantity"::text as "quantity", ss."unitPrice"::text as "unitPrice",
        ss."vatIncluded" as "vatIncluded", ss."vatRate"::text as "vatRate", ss."itemTotal"::text as "itemTotal",
        ss."discountRate"::text as "discountRate", ss."discountAmount"::text as "discountAmount",
        ss."vatAmount"::text as "vatAmount", ss."vatBaseAmount"::text as "vatBaseAmount", ss."netItemTotal"::text as "netItemTotal"
      FROM "GL_ReceiptItem" i JOIN "GL_Receipt" h ON h."RecId" = i."GLReceiptId"
      LEFT JOIN "GL_ReceiptItemSourceSnapshot" ss ON ss."glReceiptItemId" = i."RecId" AND ss."companyId" = h."CompanyId"
      WHERE i."GLReceiptId" = ${id} AND i."IsDeleted" = 0 AND ${this.whereOwn(await this.cid())}
      ORDER BY i."ItemOrderNo", i."RecId"`);
    // A reversal copies each original line's snapshot unchanged, so it shows the same posted details.
    return rows.map(({ snapshotId, sourceReceiptItemId, sourceReceiptNo, itemCode, itemName, colorCode, colorName, variant1Name, unitCode,
      grossQuantity, quantity, unitPrice, vatIncluded, vatRate, itemTotal, discountRate, discountAmount, vatAmount, vatBaseAmount, netItemTotal, ...line }) => ({
      ...line,
      snapshot: snapshotId == null ? null : ({
        sourceReceiptItemId, sourceReceiptNo, itemCode, itemName, colorCode, colorName, variant1Name, unitCode,
        grossQuantity, quantity, unitPrice, vatIncluded, vatRate, itemTotal, discountRate, discountAmount, vatAmount, vatBaseAmount, netItemTotal,
      } as ItemSourceSnapshot),
    }));
  }

  /** Locks the header row for the rest of the transaction; refuses a read-only receipt. */
  private async lockEditable(tx: Prisma.TransactionClient, id: number) {
    const rows = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate",
        COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
        COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
      FROM "GL_Receipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(await this.cid())} FOR UPDATE`);
    if (!rows.length) throw new NotFoundException('GL receipt not found');
    const reason = this.readOnlyReason(rows[0]);
    if (reason) throw new ConflictException(`GL receipt ${rows[0].receiptNo} is ${reason} and cannot be changed`);
    return rows[0] as { id: number; receiptNo: string; receiptDate: string | null };
  }

  async update(id: number, dto: Record<string, any>, actor: GlReceiptActor) {
    const before = await this.get(id);
    const values = await this.headerValues(dto ?? {}, false);
    const newNo = has(dto, 'receiptNo') ? text(dto.receiptNo) : undefined;
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, id);
      const sets = Object.keys(values).map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, values[c])}`);
      if (newNo !== undefined && newNo !== before.receiptNo) {
        if (!newNo) throw new BadRequestException('Receipt No is required');
        await this.lockNumbering(tx, await this.cid());
        await this.assertNoFree(tx, await this.cid(), newNo, id);
        sets.push(Prisma.sql`"ReceiptNo" = ${newNo}`);
      }
      if (!sets.length) return;
      await tx.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET ${Prisma.join(sets)}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
      // Lines carry a copy of the receipt date (legacy denormalised column) — keep it in step.
      if (values.ReceiptDate !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE "GL_ReceiptItem" SET "ReceiptDate" = ${this.sqlValue('ReceiptDate', values.ReceiptDate)} WHERE "GLReceiptId" = ${id} AND "IsDeleted" = 0`);
      }
    });
    const after = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'GLReceipt', id, after.receiptNo, before, after);
    return after;
  }

  async remove(id: number, actor: GlReceiptActor) {
    const before = await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, id);
      await this.deleteGuard.assertDeletable('GL_Receipt', id, tx);
      await tx.$executeRaw(Prisma.sql`UPDATE "GL_ReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "GLReceiptId" = ${id} AND "IsDeleted" = 0`);
      await tx.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'GLReceipt', id, before.receiptNo, before, undefined);
    return { message: 'Deleted' };
  }

  // ── Lines ───────────────────────────────────────────────────────────────────────────────
  private async assertOwned(id: number) {
    await this.findOne(Prisma.sql`h."RecId" = ${id}`);
  }

  async listItems(receiptId: number) {
    await this.assertOwned(receiptId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."GLReceiptId" = ${receiptId} AND i."IsDeleted" = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
    return this.withParties(sanitizeRawRow(rows));
  }

  /** Adds each line's party (its posted subledger entry, else the party chosen on the draft line). */
  private async withParties(rows: any[]) {
    const parties = await this.partyLedger.partiesForLines(rows.map((r) => Number(r.id)));
    return rows.map((r) => {
      const p = parties.get(Number(r.id));
      return { ...r, partyId: p?.currentAccountId ?? null, partyCode: p?.code ?? null, partyName: p?.name ?? null, partyRole: p?.role ?? null };
    });
  }

  /** Drops a draft line's party choice (its account changed, or the line was deleted). */
  private async clearItemParty(tx: Prisma.TransactionClient, itemId: number) {
    if (await this.partyLedger.ready()) await tx.$executeRaw(Prisma.sql`DELETE FROM "GL_ReceiptItemParty" WHERE "glReceiptItemId" = ${itemId}`);
  }

  private async getItem(db: Prisma.TransactionClient | PrismaService, receiptId: number, itemId: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."RecId" = ${itemId} AND i."GLReceiptId" = ${receiptId} AND i."IsDeleted" = 0`);
    if (!rows.length) throw new NotFoundException('Line not found');
    return sanitizeRawRow(rows[0]);
  }

  /** Validated line values for the keys present in dto, merged over `current` for the cross-field rules. */
  private async itemValues(tx: Prisma.TransactionClient, dto: Record<string, any>, current: Record<string, any> | null) {
    const v: Record<string, unknown> = {};
    if (!current || has(dto, 'accountId')) v.AccountId = this.id(dto.accountId);
    if (has(dto, 'costCenterId')) v.CostCenterId = this.id(dto.costCenterId);
    if (has(dto, 'explanation')) v.Explanation = text(dto.explanation);
    if (has(dto, 'manufacturingOrderNo')) v.ManufacturingOrderNo = text(dto.manufacturingOrderNo);
    if (has(dto, 'termDate')) v.TermDate = this.date(dto.termDate, 'Term Date', false);
    if (has(dto, 'documentNo')) v.DocumentNo = text(dto.documentNo);
    if (!current || has(dto, 'debit')) v.Debit = this.amount(dto.debit, 'Debit');
    if (!current || has(dto, 'credit')) v.Credit = this.amount(dto.credit, 'Credit');

    const accountId = (v.AccountId !== undefined ? v.AccountId : current?.accountId) as number | null;
    const accountChanged = !current || (v.AccountId !== undefined && Number(v.AccountId) !== Number(current.accountId));
    await this.assertAccount(tx, accountId, accountChanged);
    if (v.CostCenterId !== undefined) {
      const costCenterChanged = !current || Number(v.CostCenterId) !== Number(current.costCenterId) || current.costCenterId == null;
      await this.assertCostCenter(tx, v.CostCenterId as number | null, costCenterChanged);
    }
    if (v.ManufacturingOrderNo !== undefined) await this.assertWorkOrderNo(tx, v.ManufacturingOrderNo as string | null);
    const debit = (v.Debit !== undefined ? v.Debit : current?.debit ?? 0) as number;
    const credit = (v.Credit !== undefined ? v.Credit : current?.credit ?? 0) as number;
    if (debit > 0 && credit > 0) throw new BadRequestException('A line can have a debit or a credit amount, not both');
    return v;
  }

  private async recalcTotals(tx: Prisma.TransactionClient, receiptId: number, userId: number) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "GL_Receipt" h SET
        "Debit" = COALESCE((SELECT SUM(COALESCE("Debit", 0)) FROM "GL_ReceiptItem" WHERE "GLReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "Credit" = COALESCE((SELECT SUM(COALESCE("Credit", 0)) FROM "GL_ReceiptItem" WHERE "GLReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE h."RecId" = ${receiptId}`);
  }

  async createItem(receiptId: number, dto: Record<string, any>, actor: GlReceiptActor) {
    const itemId = await this.prisma.$transaction(async (tx) => {
      const header = await this.lockEditable(tx, receiptId);
      const v = await this.itemValues(tx, dto ?? {}, null);
      const cols = Object.keys(v);
      const rows = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "GL_ReceiptItem" ("GLReceiptId", "ReceiptType", "ReceiptDate", "ItemOrderNo", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))},
          "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${receiptId}, ${RECEIPT_TYPE}, ${this.sqlValue('ReceiptDate', header.receiptDate)},
          (SELECT COALESCE(MAX("ItemOrderNo"), 0) + 1 FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${receiptId}),
          ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      await this.recalcTotals(tx, receiptId, actor.userId);
      return rows[0].id as number;
    });
    const created = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'GLReceiptItem', itemId, undefined, undefined, created, receiptId);
    return created;
  }

  async updateItem(receiptId: number, itemId: number, dto: Record<string, any>, actor: GlReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      const v = await this.itemValues(tx, dto ?? {}, before);
      const cols = Object.keys(v);
      if (!cols.length) return;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "GL_ReceiptItem" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))},
          "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "GLReceiptId" = ${receiptId}`);
      if (v.AccountId !== undefined && Number(v.AccountId) !== Number(before.accountId)) await this.clearItemParty(tx, itemId);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    const after = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'GLReceiptItem', itemId, undefined, before, after, receiptId);
    return after;
  }

  async removeItem(receiptId: number, itemId: number, actor: GlReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      await this.deleteGuard.assertDeletable('GL_ReceiptItem', itemId, tx);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "GL_ReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "GLReceiptId" = ${receiptId}`);
      await this.clearItemParty(tx, itemId);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'GLReceiptItem', itemId, undefined, before, undefined, receiptId);
    return { message: 'Deleted' };
  }

  // ── Account balance (bottom panel) ──────────────────────────────────────────────────────
  /** POSTED balance of one GL account plus its unposted draft amounts — GlBalanceService, the one
   *  balance calculation (drafts never count in the balance; they are returned separately). */
  async accountBalance(accountId: number) {
    return this.glBalances.accountSummary(accountId);
  }

  // ── Posting lifecycle (manual vouchers) ─────────────────────────────────────────────────
  /** Source document whose generated voucher this is (it is reversed from that document, not here). */
  private async sourceDocument(db: Prisma.TransactionClient, id: number): Promise<string | null> {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 'Invoice ' || "ReceiptNo" as label FROM "IM_Invoice" WHERE "GLReceiptId" = ${id} AND COALESCE("IsDeleted", 0) = 0
      UNION ALL
      SELECT 'Financial Receipt ' || "ReceiptNo" FROM "FI_Receipt" WHERE "GLReceiptId" = ${id} AND COALESCE("IsDeleted", 0) = 0
      LIMIT 1`);
    return rows[0]?.label ?? null;
  }

  /** Current accounts of the company whose Supplier or Customer GL Account is one of `accountIds`. */
  private async controlParties(db: Prisma.TransactionClient, cid: number, accountIds: number[]) {
    if (!accountIds.length) return [];
    return db.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "CurrentAccountCode" as code, "CurrentAccountName" as name,
        "SupplierGLAccountId"::int as sup, "CustomerGLAccountId"::int as cus
      FROM "FI_Account" WHERE "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0
        AND ("SupplierGLAccountId" IN (${Prisma.join(accountIds)}) OR "CustomerGLAccountId" IN (${Prisma.join(accountIds)}))`);
  }

  /**
   * POST a draft manual voucher. Validated as a whole (every problem listed at once, nothing written
   * unless all pass):
   *  - at least one debit and one credit line; every line has exactly one positive amount, with no
   *    more decimals than the system's Amount precision;
   *  - every account is an active, non-deleted GL account of this company;
   *  - Σ debit = Σ credit exactly;
   *  - a line on a GL account that is some Current Account's Supplier / Customer GL Account (an
   *    existing, verified mapping) must name its party — the subledger entry is written from it — and
   *    a named party must use that account for the chosen role.
   * Then, in one transaction with the header row locked: IsLocked = 1 (posted — read-only from now on)
   * and one subledger entry per party line. A second or concurrent request finds it posted (409).
   */
  async post(id: number, actor: GlReceiptActor) {
    await assertAccountingSchema(this.prisma);
    const cid = await this.cid();
    const decimals = await amountDecimals(this.prisma);
    const result = await this.prisma.$transaction(async (tx) => {
      const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate", h."DocumentNo" as "documentNo",
          COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
          COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
        FROM "GL_Receipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(cid)} FOR UPDATE`);
      if (!h) throw new NotFoundException('GL receipt not found');
      if (h.isLocked) throw new ConflictException(`GL receipt ${h.receiptNo} is already posted.`);
      const reason = this.readOnlyReason(h);
      if (reason) throw new ConflictException(`GL receipt ${h.receiptNo} is ${reason} and cannot be posted.`);

      const lines = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT i."RecId"::int as id, i."AccountId"::int as "accountId", a."AccountCode" as code, a."AccountName" as name,
          (a."RecId" IS NOT NULL AND a."CompanyId" = ${cid} AND COALESCE(a."IsDeleted", 0) = 0) as "ownAccount", COALESCE(a."InUse", 0) = 1 as active,
          COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit,
          (COALESCE(i."Debit", 0) <> round(COALESCE(i."Debit", 0), ${decimals}::int) OR COALESCE(i."Credit", 0) <> round(COALESCE(i."Credit", 0), ${decimals}::int)) as "tooPrecise",
          i."DocumentNo" as "documentNo", i."Explanation" as explanation, to_char(i."TermDate", 'YYYY-MM-DD') as "termDate",
          p."currentAccountId"::int as "partyId", p."role" as "partyRole"
        FROM "GL_ReceiptItem" i
        LEFT JOIN "GL_Account" a ON a."RecId" = i."AccountId"
        LEFT JOIN "GL_ReceiptItemParty" p ON p."glReceiptItemId" = i."RecId"
        WHERE i."GLReceiptId" = ${id} AND COALESCE(i."IsDeleted", 0) = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
      const [tot] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT COALESCE(SUM(COALESCE("Debit", 0)), 0)::text as debit, COALESCE(SUM(COALESCE("Credit", 0)), 0)::text as credit,
          COALESCE(SUM(COALESCE("Debit", 0)), 0) = COALESCE(SUM(COALESCE("Credit", 0)), 0) as balanced
        FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);

      const errors: string[] = [];
      if (!lines.some((l) => Number(l.debit) > 0) || !lines.some((l) => Number(l.credit) > 0)) {
        errors.push('A voucher needs at least one debit line and one credit line.');
      }
      lines.forEach((l, n) => {
        const where = `Line ${n + 1}${l.code ? ` (${l.code})` : ''}`;
        const d = Number(l.debit);
        const c = Number(l.credit);
        if (d === 0 && c === 0) errors.push(`${where} has no amount — enter a debit or a credit, or delete the line.`);
        if (d > 0 && c > 0) errors.push(`${where} has both a debit and a credit.`);
        if (l.tooPrecise) errors.push(`${where} has more than ${decimals} decimal places (the Amount precision).`);
        if (!l.ownAccount) errors.push(`${where}: GL account #${l.accountId} doesn't exist in this company's Chart of Accounts.`);
        else if (!l.active) errors.push(`${where}: GL account ${l.code} — ${l.name} is inactive.`);
      });
      if (!tot.balanced) errors.push(`Debits (${tot.debit}) and credits (${tot.credit}) are not equal.`);

      // Party lines: an existing Supplier / Customer GL mapping makes the account a control account.
      const accountIds = [...new Set(lines.map((l) => l.accountId).filter(Boolean))] as number[];
      const controls = await this.controlParties(tx, cid, accountIds);
      const partyIds = [...new Set(lines.map((l) => l.partyId).filter(Boolean))] as number[];
      const named = partyIds.length
        ? await tx.$queryRaw<any[]>(Prisma.sql`
            SELECT "RecId"::int as id, "CurrentAccountCode" as code, "CurrentAccountName" as name, "SupplierGLAccountId"::int as sup, "CustomerGLAccountId"::int as cus
            FROM "FI_Account" WHERE "RecId" IN (${Prisma.join(partyIds)}) AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`)
        : [];
      const partyById = new Map(named.map((p) => [p.id, p]));
      lines.forEach((l, n) => {
        const where = `Line ${n + 1}${l.code ? ` (${l.code})` : ''}`;
        const usedBy = controls.filter((p) => p.sup === l.accountId || p.cus === l.accountId);
        if (!l.partyId) {
          if (usedBy.length) {
            errors.push(`${where} posts to GL account ${l.code} — ${l.name}, the Supplier/Customer GL Account of ${usedBy.map((p) => p.code).join(', ')}: choose the party for this line so its balance is recorded.`);
          }
          return;
        }
        const p = partyById.get(l.partyId);
        if (!p) { errors.push(`${where}: its party is not a current account of this company.`); return; }
        const expected = l.partyRole === 'supplier' ? p.sup : p.cus;
        if (expected !== l.accountId) {
          errors.push(`${where}: GL account ${l.code} is not the ${l.partyRole === 'supplier' ? 'Supplier' : 'Customer'} GL Account of ${p.code} — ${p.name}.`);
        }
      });
      if (errors.length) {
        throw new UnprocessableEntityException({ message: `GL receipt ${h.receiptNo} can't be posted:\n- ${errors.join('\n- ')}`, errors });
      }

      await tx.$executeRaw(Prisma.sql`
        UPDATE "GL_Receipt" SET "IsLocked" = 1, "LockedAt" = now(), "LockedBy" = ${actor.userId}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${id}`);
      await this.recalcTotals(tx, id, actor.userId);
      let entries = 0;
      for (const l of lines) {
        if (!l.partyId) continue;
        await this.partyLedger.insert(tx, {
          companyId: cid, currentAccountId: l.partyId, role: l.partyRole, glReceiptId: id, glReceiptItemId: l.id, glAccountId: l.accountId,
          entryDate: h.receiptDate, dueDate: l.termDate, debit: l.debit, credit: l.credit, sourceType: 'gl-voucher', sourceId: id,
          documentNo: l.documentNo ?? h.documentNo ?? h.receiptNo, explanation: l.explanation, createdBy: actor.userId,
        });
        entries++;
      }
      return { receiptNo: h.receiptNo as string, debit: tot.debit, credit: tot.credit, entries };
    });
    this.record(actor, AUDIT_ACTIONS.POST, 'GLReceipt', id, result.receiptNo, undefined, { posted: true, debit: result.debit, credit: result.credit, partyEntries: result.entries });
    return this.get(id);
  }

  /**
   * REVERSE a posted manual voucher: a new posted voucher dated today with every line's debit and
   * credit swapped (and its subledger entries mirrored), linked through GL_ReceiptReversal. The
   * original is kept unchanged. Refused for a voucher generated by a source document (reverse it
   * there), for a reversal itself, and for a voucher already reversed (also enforced by UNIQUE keys).
   */
  async reverse(id: number, actor: GlReceiptActor) {
    await assertAccountingSchema(this.prisma);
    const cid = await this.cid();
    const result = await this.prisma.$transaction(async (tx) => {
      const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", h."DocumentNo" as "documentNo",
          COALESCE(h."IsLocked", 0) = 1 as "isLocked", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
        FROM "GL_Receipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(cid)} FOR UPDATE`);
      if (!h) throw new NotFoundException('GL receipt not found');
      if (h.isCancelled || !h.isLocked) throw new ConflictException(`GL receipt ${h.receiptNo} is not posted — only a posted voucher can be reversed (a draft can still be edited or deleted).`);
      const source = await this.sourceDocument(tx, id);
      if (source) throw new ConflictException(`GL receipt ${h.receiptNo} was generated by ${source} — reverse it from that document.`);
      const reversedBy = await this.partyLedger.reversalOf(tx, id);
      if (reversedBy) throw new ConflictException(`GL receipt ${h.receiptNo} has already been reversed by ${reversedBy.receiptNo}.`);
      const original = await this.partyLedger.originalOf(tx, id);
      if (original) throw new ConflictException(`GL receipt ${h.receiptNo} is the reversal of ${original.receiptNo} and can't be reversed again.`);
      const lines = await this.linesForReversal(tx, id);
      if (!lines.length) throw new ConflictException(`GL receipt ${h.receiptNo} has no lines to reverse.`);
      const date = localToday();
      const rev = await this.insertGenerated(tx, {
        receiptDate: date, documentNo: h.documentNo ?? h.receiptNo, explanation: `Reversal of GL receipt ${h.receiptNo}`,
      }, lines.map((l: any) => ({ ...l, debit: String(l.credit), credit: String(l.debit) })), actor.userId);
      await this.partyLedger.recordReversal(tx, cid, id, rev.id, 'gl-voucher', actor.userId);
      const entries = await this.partyLedger.mirrorReversal(tx, {
        companyId: cid, originalGlReceiptId: id, reversalGlReceiptId: rev.id, reversalLineIds: rev.lineIds, sourceType: 'gl-voucher-reversal', entryDate: date, userId: actor.userId,
      });
      return { receiptNo: h.receiptNo as string, reversal: { id: rev.id, receiptNo: rev.receiptNo }, entries };
    });
    this.record(actor, AUDIT_ACTIONS.CANCEL, 'GLReceipt', id, result.receiptNo, undefined, { reversedBy: result.reversal.receiptNo, partyEntries: result.entries });
    this.record(actor, AUDIT_ACTIONS.POST, 'GLReceipt', result.reversal.id, result.reversal.receiptNo, undefined, { reverses: result.receiptNo });
    return { reversal: result.reversal, voucher: await this.get(id) };
  }

  /**
   * Party of a DRAFT line (copied to the subledger when the voucher is posted). The line's GL account
   * must be that party's Supplier GL Account (role supplier) or Customer GL Account (role customer);
   * when it is both, the role must be given. `currentAccountId: null` clears it.
   */
  async setItemParty(receiptId: number, itemId: number, dto: { currentAccountId?: unknown; role?: unknown }, actor: GlReceiptActor) {
    await assertAccountingSchema(this.prisma);
    const cid = await this.cid();
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, receiptId);
      const item = await this.getItem(tx, receiptId, itemId);
      const partyId = this.id(dto?.currentAccountId);
      if (partyId == null) { await this.clearItemParty(tx, itemId); return; }
      const [p] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int as id, "CurrentAccountCode" as code, "CurrentAccountName" as name, "SupplierGLAccountId"::int as sup, "CustomerGLAccountId"::int as cus
        FROM "FI_Account" WHERE "RecId" = ${partyId} AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`);
      if (!p) throw new BadRequestException('Current account not found');
      const acc = Number(item.accountId);
      const fits: string[] = [...(p.sup === acc ? ['supplier'] : []), ...(p.cus === acc ? ['customer'] : [])];
      const asked = dto?.role == null || dto.role === '' ? null : String(dto.role);
      if (asked !== null && asked !== 'supplier' && asked !== 'customer') throw new BadRequestException('Role must be supplier or customer');
      if (!fits.length) throw new BadRequestException(`GL account ${item.accountCode} is neither the Supplier nor the Customer GL Account of ${p.code} — ${p.name}.`);
      const role = asked ?? (fits.length === 1 ? fits[0] : null);
      if (!role) throw new BadRequestException(`GL account ${item.accountCode} is both the Supplier and the Customer GL Account of ${p.code}: choose supplier or customer.`);
      if (!fits.includes(role)) throw new BadRequestException(`GL account ${item.accountCode} is not the ${role === 'supplier' ? 'Supplier' : 'Customer'} GL Account of ${p.code}.`);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "GL_ReceiptItemParty" ("glReceiptItemId", "companyId", "currentAccountId", "role", "createdBy", "updatedBy")
        VALUES (${itemId}::bigint, ${cid}, ${partyId}, ${role}, ${actor.userId}, ${actor.userId})
        ON CONFLICT ("glReceiptItemId") DO UPDATE SET "currentAccountId" = EXCLUDED."currentAccountId", "role" = EXCLUDED."role",
          "updatedAt" = CURRENT_TIMESTAMP, "updatedBy" = EXCLUDED."updatedBy"`);
    });
    const [after] = await this.withParties([await this.getItem(this.prisma, receiptId, itemId)]);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'GLReceiptItem', itemId, undefined, undefined, { party: after.partyCode, role: after.partyRole }, receiptId);
    return after;
  }

  // ── Audit ───────────────────────────────────────────────────────────────────────────────
  private record(actor: GlReceiptActor, action: string, entityType: string, id: number, documentNo?: string, before?: unknown, after?: unknown, parentId?: number) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: SCREEN_KEY,
      entityType, entityId: String(id), action: action as any, documentNo: documentNo ?? null,
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
      ...(parentId ? { parentEntityType: 'GLReceipt', parentEntityId: String(parentId) } : {}),
    });
  }
}
