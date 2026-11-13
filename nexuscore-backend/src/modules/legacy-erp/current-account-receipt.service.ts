import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ListPaging, runLegacyList } from './list-paging.util';
import { DeleteDependencyService } from './delete-dependency.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { PartyLedgerService } from './party-ledger.service';
import { CURRENT_ACCOUNT_RECEIPT_TYPES, getCurrentAccountReceiptType } from './current-account-receipt-types.config';

// Current Account Receipts — the existing legacy FI_Receipt / FI_ReceiptItem tables (the same tables
// as the Financial Receipt screen, fi-receipt.service.ts, which keeps handling its own type-1 "FR-n"
// vouchers and their posting unchanged). Backs Finance ERP › General Ledger › Current Account Receipts:
// every receipt type of CURRENT_ACCOUNT_RECEIPT_TYPES, numbered 00000001… per company + type.
//
// Verified against the live schema (pg_constraint, read-only):
//  - FI_ReceiptItem.CurrentAccountReceiptId -> FI_Receipt (lines); CurrentAccountId / DealerId ->
//    FI_Account; CostCenterId; ProjectId -> FI_Project; ForexId / TransactionForexId -> MD_Forex;
//    PaymentCardId -> FI_PaymentCard. Header: CashId -> FI_Cash, CostCenterId, ForexId, WorkplaceId,
//    GLReceiptId -> GL_Receipt. Both tables carry CompanyId; lines get their receipt's company.
// Rules: company-scoped everywhere; a line needs a current account of the company; amounts are
// non-negative and one-sided (and per the type's amount side); header Debit/Credit = Σ lines; a
// receipt that is posted (GLReceiptId), approved, locked, closed or cancelled is read-only. Forex /
// transaction-forex amounts are stored as entered (no conversion rule is verified). Nothing posts.
/** Customize Worklist fields (worklist-fields.service.ts) — FI_Receipt header columns, every one of which
 *  list() rows carry (camelCase, ids with their code/name), so a worklist is a client-side projection. */
export const CURRENT_ACCOUNT_RECEIPT_WORKLIST_COLUMNS = [
  'ReceiptType', 'ReceiptNo', 'ReceiptDate', 'DocumentNo', 'ControlCode', 'SpecialCode', 'AccessCode', 'Explanation',
  'CostCenterId', 'ForexId', 'ForexRate', 'CashId', 'WorkplaceId', 'GLReceiptId', 'Debit', 'Credit',
  'IsApproved', 'IsLocked', 'IsClosed', 'IsCancelled',
] as const;

const NUMBER_DIGITS = 8;
const SCREEN_KEY = '/finance-erp/general-ledger/current-account-receipts';

export interface CurrentAccountReceiptActor { userId: number; auditUserId?: string; auditCompanyId?: string }

const HEADER_SELECT = Prisma.raw(`
  h."RecId"::int as id, h."ReceiptType" as "receiptType", h."ReceiptNo" as "receiptNo",
  to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate", h."DocumentNo" as "documentNo",
  h."ControlCode" as "controlCode", h."SpecialCode" as "specialCode", h."AccessCode" as "accessCode", h."Explanation" as "explanation",
  h."CostCenterId" as "costCenterId", cc."CostCenterCode" as "costCenterCode", cc."CostCenterName" as "costCenterName",
  h."ForexId" as "forexId", fx."ForexCode" as "forexCode", h."ForexRate"::float8 as "forexRate",
  h."CashId" as "cashId", cs."CashCode" as "cashCode", cs."Explanation" as "cashName",
  h."WorkplaceId" as "workplaceId", w."WorkplaceName" as "workplaceName",
  h."GLReceiptId"::int as "glReceiptId", gl."ReceiptNo" as "glReceiptNo", to_char(gl."ReceiptDate", 'YYYY-MM-DD') as "glReceiptDate",
  COALESCE(h."Debit", 0)::float8 as "debit", COALESCE(h."Credit", 0)::float8 as "credit",
  COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
  COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
`);
const HEADER_FROM = Prisma.raw(`
  FROM "FI_Receipt" h
  LEFT JOIN "FI_CostCenter" cc ON cc."RecId" = h."CostCenterId"
  LEFT JOIN "MD_Forex" fx ON fx."RecId" = h."ForexId"
  LEFT JOIN "FI_Cash" cs ON cs."RecId" = h."CashId"
  LEFT JOIN "MD_Workplace" w ON w."RecId" = h."WorkplaceId"
  LEFT JOIN "GL_Receipt" gl ON gl."RecId" = h."GLReceiptId"
`);

const ITEM_SELECT = Prisma.raw(`
  i."RecId"::int as id, i."CurrentAccountReceiptId"::int as "receiptId", i."ItemOrderNo" as "itemOrderNo",
  i."CurrentAccountId"::int as "currentAccountId", ca."CurrentAccountCode" as "currentAccountCode", ca."CurrentAccountName" as "currentAccountName",
  i."DealerId"::int as "dealerId", d."CurrentAccountCode" as "dealerCode", d."CurrentAccountName" as "dealerName",
  i."ControlCode" as "controlCode", i."SpecialCode" as "specialCode", i."AccessCode" as "accessCode",
  i."CostCenterId" as "costCenterId", c."CostCenterCode" as "costCenterCode", c."CostCenterName" as "costCenterName",
  i."ProjectId" as "projectId", p."ProjectCode" as "projectCode", p."ProjectName" as "projectName",
  i."Explanation" as "explanation", i."ManufacturingOrderNo" as "manufacturingOrderNo",
  to_char(i."TermDate", 'YYYY-MM-DD') as "termDate", i."DocumentNo" as "documentNo",
  i."PaymentCardNo" as "cardNo", i."InstallmentCount" as "installmentCount",
  i."PaymentCardId" as "paymentCardId", pc."PaymentCode" as "paymentCode", pc."PaymentName" as "paymentName",
  COALESCE(i."Debit", 0)::float8 as "debit", COALESCE(i."Credit", 0)::float8 as "credit",
  i."ForexId" as "forexId", fx."ForexCode" as "forexCode", i."ForexRate"::float8 as "forexRate",
  COALESCE(i."ForexDebit", 0)::float8 as "forexDebit", COALESCE(i."ForexCredit", 0)::float8 as "forexCredit",
  i."TransactionForexId" as "tranForexId", tfx."ForexCode" as "tranForexCode", i."TransactionForexRate"::float8 as "tranForexRate",
  COALESCE(i."TransactionForexDebit", 0)::float8 as "tranForexDebit", COALESCE(i."TransactionForexCredit", 0)::float8 as "tranForexCredit"
`);
const ITEM_FROM = Prisma.raw(`
  FROM "FI_ReceiptItem" i
  LEFT JOIN "FI_Account" ca ON ca."RecId" = i."CurrentAccountId"
  LEFT JOIN "FI_Account" d ON d."RecId" = i."DealerId"
  LEFT JOIN "FI_CostCenter" c ON c."RecId" = i."CostCenterId"
  LEFT JOIN "FI_Project" p ON p."RecId" = i."ProjectId"
  LEFT JOIN "FI_PaymentCard" pc ON pc."RecId" = i."PaymentCardId"
  LEFT JOIN "MD_Forex" fx ON fx."RecId" = i."ForexId"
  LEFT JOIN "MD_Forex" tfx ON tfx."RecId" = i."TransactionForexId"
`);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const has = (o: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};
/** varchar lengths read from information_schema. */
const MAX_LEN: Record<string, [label: string, max: number]> = {
  ReceiptNo: ['Receipt No', 25], DocumentNo: ['Document', 50], SpecialCode: ['Special Code', 15], AccessCode: ['Access Code', 15],
  Explanation: ['Explanation', 100], ManufacturingOrderNo: ['Manufacturing Order No', 50], PaymentCardNo: ['Card No', 25],
};
const AMOUNTS = ['Debit', 'Credit', 'ForexRate', 'ForexDebit', 'ForexCredit', 'TransactionForexRate', 'TransactionForexDebit', 'TransactionForexCredit'];

@Injectable()
export class CurrentAccountReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly deleteGuard: DeleteDependencyService,
    private readonly audit: AuditService,
    private readonly partyLedger: PartyLedgerService = new PartyLedgerService(prisma),
  ) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId; // company isolation
  }

  types() {
    return CURRENT_ACCOUNT_RECEIPT_TYPES.map((t) => ({ ...t }));
  }

  // ── Value checks ────────────────────────────────────────────────────────────────────────
  private receiptType(v: unknown): number {
    const n = Number(v);
    if (!Number.isInteger(n) || !getCurrentAccountReceiptType(n)) throw new BadRequestException(`Unknown current account receipt type "${v ?? ''}"`);
    return n;
  }
  private str(col: string, v: unknown): string | null {
    const s = text(v);
    const [label, max] = MAX_LEN[col] ?? [col, 100];
    if (s && s.length > max) throw new BadRequestException(`${label} is ${s.length} characters — at most ${max}`);
    return s;
  }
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
  private rate(v: unknown, label: string): number | null {
    return v == null || v === '' ? null : this.amount(v, label);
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

  // ── Reference checks ────────────────────────────────────────────────────────────────────
  private async exists(db: Prisma.TransactionClient | PrismaService, sql: Prisma.Sql) {
    return (await db.$queryRaw<any[]>(sql))[0] as { code: string | null; active: boolean } | undefined;
  }
  private async assertAccount(db: Prisma.TransactionClient, id: number | null, label: string, required: boolean) {
    if (id == null) { if (required) throw new BadRequestException(`${label} is required`); return; }
    const row = await this.exists(db, Prisma.sql`SELECT "CurrentAccountCode" as code, true as active FROM "FI_Account"
      WHERE "RecId" = ${id} AND "CompanyId" = ${await this.cid()} AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException(`${label} not found`);
  }
  private async assertCostCenter(db: Prisma.TransactionClient | PrismaService, id: number | null, mustBeActive: boolean) {
    if (id == null) return;
    const row = await this.exists(db, Prisma.sql`SELECT "CostCenterCode" as code, COALESCE("InUse", 0) = 1 as active FROM "FI_CostCenter"
      WHERE "RecId" = ${id} AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Cost center not found');
    if (mustBeActive && !row.active) throw new BadRequestException(`Cost center ${row.code} is inactive and cannot be selected`);
  }
  private async assertShared(db: Prisma.TransactionClient | PrismaService, table: 'FI_Project' | 'FI_Cash' | 'FI_PaymentCard', id: number | null, label: string) {
    if (id == null) return;
    const row = await this.exists(db, Prisma.sql`SELECT 1 as code, true as active FROM ${Prisma.raw(`"${table}"`)}
      WHERE "RecId" = ${id} AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException(`${label} not found`);
  }
  private async assertForex(db: Prisma.TransactionClient | PrismaService, id: number | null, label = 'Forex') {
    if (id == null) return;
    const row = await this.exists(db, Prisma.sql`SELECT "ForexCode" as code, true as active FROM "MD_Forex" WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException(`${label} not found`);
  }
  private async assertWorkOrderNo(db: Prisma.TransactionClient, no: string | null) {
    if (!no) return;
    const rows = await db.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "WorkOrderNo" = ${no}
      AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0 LIMIT 1`);
    if (!rows.length) throw new BadRequestException(`Manufacturing order ${no} not found`);
  }

  private readOnlyReason(h: { isApproved?: boolean; isLocked?: boolean; isClosed?: boolean; isCancelled?: boolean; glReceiptId?: number | null }): string | null {
    if (h.isCancelled) return 'cancelled';
    if (h.isClosed) return 'closed';
    if (h.glReceiptId) return 'posted';
    if (h.isLocked) return 'locked';
    if (h.isApproved) return 'approved';
    return null;
  }

  // ── Header ──────────────────────────────────────────────────────────────────────────────
  /** Only the configured types: other FI_Receipt rows are never shown or touched here. */
  private whereOwn(cid: number) {
    return Prisma.sql`h."IsDeleted" = 0 AND h."CompanyId" = ${cid} AND h."ReceiptType" IN (${Prisma.join(CURRENT_ACCOUNT_RECEIPT_TYPES.map((t) => t.receiptType))})`;
  }
  private shape(row: any) {
    const r = sanitizeRawRow(row);
    const t = getCurrentAccountReceiptType(Number(r.receiptType));
    return { ...r, receiptTypeLabel: t?.label ?? null, amountSide: t?.amountSide ?? 'both', readOnlyReason: this.readOnlyReason(r) };
  }

  async list(search?: string, filters: { receiptType?: string; dateFrom?: string; dateTo?: string } = {}, paging: ListPaging | null = null) {
    const term = text(search);
    const where: Prisma.Sql[] = [this.whereOwn(await this.cid())];
    if (term) where.push(Prisma.sql`(h."ReceiptNo" ILIKE ${`%${term}%`} OR h."DocumentNo" ILIKE ${`%${term}%`} OR h."Explanation" ILIKE ${`%${term}%`} OR cs."CashCode" ILIKE ${`%${term}%`})`);
    if (text(filters.receiptType)) where.push(Prisma.sql`h."ReceiptType" = ${this.receiptType(filters.receiptType)}`);
    const from = this.date(filters.dateFrom, 'From date', false);
    const to = this.date(filters.dateTo, 'To date', false);
    if (from) where.push(Prisma.sql`h."ReceiptDate" >= ${from}::timestamp`);
    if (to) where.push(Prisma.sql`h."ReceiptDate" < (${to}::date + 1)::timestamp`);
    return runLegacyList(this.prisma, {
      select: HEADER_SELECT,
      from: Prisma.sql`${HEADER_FROM} WHERE ${Prisma.join(where, ' AND ')}`,
      sortable: {
        receiptType: Prisma.sql`h."ReceiptType"`, receiptNo: Prisma.sql`h."ReceiptNo"`, receiptDate: Prisma.sql`h."ReceiptDate"`,
        documentNo: Prisma.sql`h."DocumentNo"`, cashCode: Prisma.sql`cs."CashCode"`,
      },
      defaultSortBy: 'receiptDate', defaultSortDir: 'desc', tiebreak: Prisma.sql`h."RecId"`, legacyLimit: 200,
    }, paging, (rows) => rows.map((r) => this.shape(r)));
  }

  private async findOne(where: Prisma.Sql, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`SELECT ${HEADER_SELECT} ${HEADER_FROM} WHERE ${this.whereOwn(await this.cid())} AND ${where}`);
    if (!rows.length) throw new NotFoundException('Current account receipt not found');
    return this.shape(rows[0]);
  }
  get(id: number) {
    return this.findOne(Prisma.sql`h."RecId" = ${id}`);
  }
  getByReceiptNo(receiptType: number, receiptNo: string) {
    return this.findOne(Prisma.sql`h."ReceiptType" = ${this.receiptType(receiptType)} AND h."ReceiptNo" = ${String(receiptNo).trim()}`);
  }

  private async lockNumbering(tx: Prisma.TransactionClient, cid: number, type: number) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`FI_Receipt:${cid}:${type}`}))`);
  }
  private async nextNo(db: Prisma.TransactionClient | PrismaService, cid: number, type: number): Promise<string> {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE(MAX(("ReceiptNo")::numeric), 0)::text as last FROM "FI_Receipt"
      WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${type} AND "ReceiptNo" ~ '^[0-9]{1,18}$'`);
    return (BigInt(rows[0]?.last ?? '0') + 1n).toString().padStart(NUMBER_DIGITS, '0');
  }
  async nextReceiptNo(receiptType: number) {
    return this.nextNo(this.prisma, await this.cid(), this.receiptType(receiptType));
  }
  private async assertNoFree(db: Prisma.TransactionClient, cid: number, type: number, no: string, excludeId?: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "FI_Receipt" WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${type} AND "IsDeleted" = 0
        AND LOWER("ReceiptNo") = LOWER(${no}) ${excludeId ? Prisma.sql`AND "RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A ${getCurrentAccountReceiptType(type)?.label ?? 'receipt'} with Receipt No ${no} already exists`);
  }

  private async headerValues(dto: Record<string, any>, creating: boolean) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'receiptDate')) v.ReceiptDate = this.date(dto.receiptDate, 'Receipt Date', true);
    for (const [key, col] of [['documentNo', 'DocumentNo'], ['specialCode', 'SpecialCode'], ['accessCode', 'AccessCode'], ['explanation', 'Explanation']] as const) {
      if (has(dto, key)) v[col] = this.str(col, dto[key]);
    }
    if (has(dto, 'controlCode')) v.ControlCode = this.smallint(dto.controlCode, 'C');
    if (has(dto, 'forexRate')) v.ForexRate = this.rate(dto.forexRate, 'Forex Rate');
    if (has(dto, 'forexId')) { v.ForexId = this.id(dto.forexId); await this.assertForex(this.prisma, v.ForexId as number | null); }
    if (has(dto, 'costCenterId')) { v.CostCenterId = this.id(dto.costCenterId); await this.assertCostCenter(this.prisma, v.CostCenterId as number | null, true); }
    if (has(dto, 'cashId')) { v.CashId = this.id(dto.cashId); await this.assertShared(this.prisma, 'FI_Cash', v.CashId as number | null, 'Cash'); }
    return v;
  }

  private sqlValue(col: string, value: unknown): Prisma.Sql {
    if (value == null) return Prisma.sql`NULL`;
    if (col === 'ReceiptDate' || col === 'TermDate') return Prisma.sql`${value}::timestamp`;
    if (AMOUNTS.includes(col)) return Prisma.sql`${String(value)}::numeric`;
    return Prisma.sql`${value}`;
  }

  async create(dto: Record<string, any>, actor: CurrentAccountReceiptActor) {
    const type = this.receiptType(dto?.receiptType);
    const values = await this.headerValues(dto ?? {}, true);
    const manualNo = this.str('ReceiptNo', dto?.receiptNo);
    const ctx = await currentLegacyCompany(this.prisma);
    const id = await this.prisma.$transaction(async (tx) => {
      await this.lockNumbering(tx, ctx.legacyCompanyId, type);
      const receiptNo = manualNo ?? (await this.nextNo(tx, ctx.legacyCompanyId, type));
      await this.assertNoFree(tx, ctx.legacyCompanyId, type, receiptNo);
      const cols = Object.keys(values);
      const rows = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "FI_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))},
          "Debit", "Credit", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, ${type}, ${receiptNo}, ${Prisma.join(cols.map((c) => this.sqlValue(c, values[c])))},
          0, 0, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      return rows[0].id as number;
    });
    const created = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'CurrentAccountReceipt', id, created.receiptNo, undefined, created);
    return created;
  }

  private async lockEditable(tx: Prisma.TransactionClient, id: number) {
    const rows = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", h."ReceiptType" as "receiptType", to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate",
        h."CompanyId" as "companyId", h."WorkplaceId" as "workplaceId",
        COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
        COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled", h."GLReceiptId"::int as "glReceiptId"
      FROM "FI_Receipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(await this.cid())} FOR UPDATE`);
    if (!rows.length) throw new NotFoundException('Current account receipt not found');
    const reason = this.readOnlyReason(rows[0]);
    if (reason) throw new ConflictException(`Receipt ${rows[0].receiptNo} is ${reason} and cannot be changed`);
    return rows[0] as { id: number; receiptNo: string; receiptType: number; receiptDate: string | null; companyId: number; workplaceId: number | null };
  }

  /** For attachment writes: the receipt must be this company's own and editable. */
  async assertWritable(id: number) {
    const h = await this.get(id);
    if (h.readOnlyReason) throw new ConflictException(`Receipt ${h.receiptNo} is ${h.readOnlyReason} and cannot be changed`);
  }

  async update(id: number, dto: Record<string, any>, actor: CurrentAccountReceiptActor) {
    const before = await this.get(id);
    if (has(dto, 'receiptType') && Number(dto.receiptType) !== Number(before.receiptType)) {
      throw new BadRequestException('The receipt type of a saved receipt cannot be changed');
    }
    const values = await this.headerValues(dto ?? {}, false);
    const newNo = has(dto, 'receiptNo') ? this.str('ReceiptNo', dto.receiptNo) : undefined;
    await this.prisma.$transaction(async (tx) => {
      const h = await this.lockEditable(tx, id);
      const sets = Object.keys(values).map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, values[c])}`);
      if (newNo !== undefined && newNo !== before.receiptNo) {
        if (!newNo) throw new BadRequestException('Receipt No is required');
        const cid = await this.cid();
        await this.lockNumbering(tx, cid, h.receiptType);
        await this.assertNoFree(tx, cid, h.receiptType, newNo, id);
        sets.push(Prisma.sql`"ReceiptNo" = ${newNo}`);
      }
      if (!sets.length) return;
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_Receipt" SET ${Prisma.join(sets)}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
      if (values.ReceiptDate !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE "FI_ReceiptItem" SET "ReceiptDate" = ${this.sqlValue('ReceiptDate', values.ReceiptDate)} WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0`);
      }
    });
    const after = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'CurrentAccountReceipt', id, after.receiptNo, before, after);
    return after;
  }

  async remove(id: number, actor: CurrentAccountReceiptActor) {
    const before = await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, id);
      await this.deleteGuard.assertDeletable('FI_Receipt', id, tx);
      const items = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT "RecId"::int as id FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0`);
      for (const it of items) await this.deleteGuard.assertDeletable('FI_ReceiptItem', it.id, tx);
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_ReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0`);
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_Receipt" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'CurrentAccountReceipt', id, before.receiptNo, before, undefined);
    return { message: 'Deleted' };
  }

  // ── Lines ───────────────────────────────────────────────────────────────────────────────
  async listItems(receiptId: number) {
    await this.get(receiptId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."CurrentAccountReceiptId" = ${receiptId} AND i."IsDeleted" = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
    return sanitizeRawRow(rows);
  }

  private async getItem(db: Prisma.TransactionClient | PrismaService, receiptId: number, itemId: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."RecId" = ${itemId} AND i."CurrentAccountReceiptId" = ${receiptId} AND i."IsDeleted" = 0`);
    if (!rows.length) throw new NotFoundException('Line not found');
    return sanitizeRawRow(rows[0]);
  }

  private async itemValues(tx: Prisma.TransactionClient, receiptType: number, dto: Record<string, any>, current: Record<string, any> | null) {
    const v: Record<string, unknown> = {};
    if (!current || has(dto, 'currentAccountId')) v.CurrentAccountId = this.id(dto.currentAccountId);
    for (const [key, col] of [['dealerId', 'DealerId'], ['costCenterId', 'CostCenterId'], ['projectId', 'ProjectId'], ['forexId', 'ForexId'],
      ['tranForexId', 'TransactionForexId'], ['paymentCardId', 'PaymentCardId']] as const) {
      if (has(dto, key)) v[col] = this.id(dto[key]);
    }
    for (const [key, col] of [['specialCode', 'SpecialCode'], ['accessCode', 'AccessCode'], ['explanation', 'Explanation'],
      ['manufacturingOrderNo', 'ManufacturingOrderNo'], ['documentNo', 'DocumentNo'], ['cardNo', 'PaymentCardNo']] as const) {
      if (has(dto, key)) v[col] = this.str(col, dto[key]);
    }
    if (has(dto, 'controlCode')) v.ControlCode = this.smallint(dto.controlCode, 'C');
    if (has(dto, 'installmentCount')) v.InstallmentCount = this.smallint(dto.installmentCount, 'Instalment Count');
    if (has(dto, 'termDate')) v.TermDate = this.date(dto.termDate, 'Term Date', false);
    if (has(dto, 'forexRate')) v.ForexRate = this.rate(dto.forexRate, 'Forex Rate');
    if (has(dto, 'tranForexRate')) v.TransactionForexRate = this.rate(dto.tranForexRate, 'Tran.Forex Rate');
    for (const [key, col, label] of [['debit', 'Debit', 'Debit'], ['credit', 'Credit', 'Credit'], ['forexDebit', 'ForexDebit', 'Forex Debit'],
      ['forexCredit', 'ForexCredit', 'Forex Credit'], ['tranForexDebit', 'TransactionForexDebit', 'Tran.Forex Debit'], ['tranForexCredit', 'TransactionForexCredit', 'Tran.Forex Credit']] as const) {
      if (!current || has(dto, key)) v[col] = this.amount(dto[key], label);
    }

    const accountId = (v.CurrentAccountId !== undefined ? v.CurrentAccountId : current?.currentAccountId) as number | null;
    await this.assertAccount(tx, accountId, 'Current account', true);
    if (v.DealerId !== undefined) await this.assertAccount(tx, v.DealerId as number | null, 'Dealer', false);
    if (v.CostCenterId !== undefined) {
      const changed = !current || Number(v.CostCenterId) !== Number(current.costCenterId);
      await this.assertCostCenter(tx, v.CostCenterId as number | null, changed);
    }
    if (v.ProjectId !== undefined) await this.assertShared(tx, 'FI_Project', v.ProjectId as number | null, 'Project');
    if (v.PaymentCardId !== undefined) await this.assertShared(tx, 'FI_PaymentCard', v.PaymentCardId as number | null, 'Payment type');
    if (v.ForexId !== undefined) await this.assertForex(tx, v.ForexId as number | null);
    if (v.TransactionForexId !== undefined) await this.assertForex(tx, v.TransactionForexId as number | null, 'Tran.Forex');
    if (v.ManufacturingOrderNo !== undefined) await this.assertWorkOrderNo(tx, v.ManufacturingOrderNo as string | null);

    const pick = (col: string, key: string) => Number(v[col] !== undefined ? v[col] : current?.[key] ?? 0);
    const pairs: Array<[number, number, string]> = [
      [pick('Debit', 'debit'), pick('Credit', 'credit'), 'a debit or a credit amount'],
      [pick('ForexDebit', 'forexDebit'), pick('ForexCredit', 'forexCredit'), 'a forex debit or a forex credit'],
      [pick('TransactionForexDebit', 'tranForexDebit'), pick('TransactionForexCredit', 'tranForexCredit'), 'a Tran.Forex debit or a Tran.Forex credit'],
    ];
    for (const [d, c, what] of pairs) if (d > 0 && c > 0) throw new BadRequestException(`A line can have ${what}, not both`);
    const t = getCurrentAccountReceiptType(receiptType)!;
    if (t.amountSide === 'debit' && pairs.some(([, c]) => c > 0)) throw new BadRequestException(`${t.label} lines are debit-only`);
    if (t.amountSide === 'credit' && pairs.some(([d]) => d > 0)) throw new BadRequestException(`${t.label} lines are credit-only`);
    return v;
  }

  private async recalcTotals(tx: Prisma.TransactionClient, receiptId: number, userId: number) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "FI_Receipt" h SET
        "Debit" = COALESCE((SELECT SUM(COALESCE("Debit", 0)) FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "Credit" = COALESCE((SELECT SUM(COALESCE("Credit", 0)) FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE h."RecId" = ${receiptId}`);
  }

  async createItem(receiptId: number, dto: Record<string, any>, actor: CurrentAccountReceiptActor) {
    const itemId = await this.prisma.$transaction(async (tx) => {
      const h = await this.lockEditable(tx, receiptId);
      const v = await this.itemValues(tx, h.receiptType, dto ?? {}, null);
      const cols = Object.keys(v);
      const rows = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "FI_ReceiptItem" ("CurrentAccountReceiptId", "CompanyId", "WorkplaceId", "ReceiptType", "ReceiptDate", "ItemOrderNo",
          ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))}, "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${receiptId}, ${h.companyId}, ${h.workplaceId}, ${h.receiptType}, ${this.sqlValue('ReceiptDate', h.receiptDate)},
          (SELECT COALESCE(MAX("ItemOrderNo"), 0) + 1 FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = ${receiptId}),
          ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      await this.recalcTotals(tx, receiptId, actor.userId);
      return rows[0].id as number;
    });
    const created = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'CurrentAccountReceiptItem', itemId, undefined, undefined, created, receiptId);
    return created;
  }

  async updateItem(receiptId: number, itemId: number, dto: Record<string, any>, actor: CurrentAccountReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      const h = await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      const v = await this.itemValues(tx, h.receiptType, dto ?? {}, before);
      const cols = Object.keys(v);
      if (!cols.length) return;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_ReceiptItem" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))},
          "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "CurrentAccountReceiptId" = ${receiptId}`);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    const after = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'CurrentAccountReceiptItem', itemId, undefined, before, after, receiptId);
    return after;
  }

  async removeItem(receiptId: number, itemId: number, actor: CurrentAccountReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      await this.deleteGuard.assertDeletable('FI_ReceiptItem', itemId, tx);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_ReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "CurrentAccountReceiptId" = ${receiptId}`);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'CurrentAccountReceiptItem', itemId, undefined, before, undefined, receiptId);
    return { message: 'Deleted' };
  }

  // ── Pickers / footer ────────────────────────────────────────────────────────────────────
  /** Payment types (FI_PaymentCard) of the company or shared, in use. */
  async paymentCards() {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "PaymentCode" as code, "PaymentName" as name FROM "FI_PaymentCard"
      WHERE COALESCE("IsDeleted", 0) = 0 AND COALESCE("InUse", 0) = 1 AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL)
      ORDER BY "PaymentCode", "RecId" LIMIT 500`);
    return sanitizeRawRow(rows);
  }

  /** Current account balance from the supplier/customer subledger (POSTED entries only) —
   *  { available: false } while that subledger isn't installed; never a made-up zero. */
  async accountBalance(currentAccountId: number) {
    const map = await this.partyLedger.balances(currentAccountId);
    if (map === null) return { available: false };
    const row = map.get(currentAccountId);
    return { available: true, balance: row?.balance ?? '0', debit: row?.debit ?? '0', credit: row?.credit ?? '0' };
  }

  private record(actor: CurrentAccountReceiptActor, action: string, entityType: string, id: number, documentNo?: string, before?: unknown, after?: unknown, parentId?: number) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: SCREEN_KEY,
      entityType, entityId: String(id), action: action as any, documentNo: documentNo ?? null,
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
      ...(parentId ? { parentEntityType: 'CurrentAccountReceipt', parentEntityId: String(parentId) } : {}),
    });
  }
}
