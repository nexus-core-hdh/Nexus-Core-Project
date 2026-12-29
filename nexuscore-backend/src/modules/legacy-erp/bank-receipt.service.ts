import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ListPaging, runLegacyList } from './list-paging.util';
import { DeleteDependencyService } from './delete-dependency.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { BANK_RECEIPT_TYPES, getBankReceiptType } from './bank-receipt-types.config';
import { ApprovalService, ApprovalAuditContext } from '../approval/approval.service';

// Bank Receipts — the existing legacy FI_BankReceipt / FI_BankReceiptItem / FI_BankReceiptAttachment
// tables (baseline migration; no Prisma model, no new table or column). Backs Finance ERP › General
// Ledger › Bank Receipts.
//
// Verified against the live schema (information_schema / pg_constraint, read-only):
//  - FI_BankReceiptItem.BankReceiptId -> FI_BankReceipt.RecId (the lines);
//    FI_BankReceiptAttachment.ReceiptId -> FI_BankReceipt.RecId.
//  - Line FKs: BankAccountId -> FI_BankAccount, CurrentAccountId -> FI_Account, GLAccountId ->
//    GL_Account, CostCenterId -> FI_CostCenter, ProjectId -> FI_Project, ForexId -> MD_Forex,
//    EximImportId -> FI_EximImport, EximExportId -> FI_EximExport.
//  - Header FKs: CompanyId -> MD_Company, WorkplaceId -> MD_Workplace, CostCenterId, CashId -> FI_Cash,
//    ForexId -> MD_Forex, GLReceiptId -> GL_Receipt.
//  - FI_BankAccount has no CompanyId: it belongs to a company through BankId -> FI_Bank.CompanyId.
//  - Only primary-key indexes; no unique index on ReceiptNo (numbering runs under an advisory lock).
//
// Rules here (nothing beyond what the schema and the legacy screens show):
//  - Every query is limited to the caller's legacy company; lines inherit their receipt's company.
//  - ReceiptType must be one of BANK_RECEIPT_TYPES; Receipt No is numbered per company + type
//    (00000001, 00000002, ... as on the legacy list), and a manual number must be free in that type.
//  - A line names one bank account of the company (every line on the legacy screen has one); its other
//    references must be the company's own (or shared NULL-company masters where the legacy tables
//    allow that); newly chosen accounts / cost centers must be active.
//  - Amounts are non-negative and a line has a debit or a credit, never both; type 4 lines are
//    credit-only (bank-receipt-types.config.ts). Header Debit/Credit = Σ live lines.
//  - Forex amounts are stored as entered — no conversion is computed (the legacy rule is unverified).
//  - A receipt flagged approved / locked / closed / cancelled, or already linked to a GL receipt
//    (GLReceiptId), is read-only. Approve / Unapprove are below (shared ApprovalService); posting and
//    reversal live in bank-receipt-posting.service.ts.
//  - Dates travel as YYYY-MM-DD text (to_char / ::timestamp) — no time-zone shift.
/** Customize Worklist fields (worklist-fields.service.ts) — FI_BankReceipt header columns, every one of
 *  which list() rows carry (camelCase, ids with their code/name), so a worklist is a client-side projection. */
export const BANK_RECEIPT_WORKLIST_COLUMNS = [
  'ReceiptType', 'ReceiptNo', 'ReceiptDate', 'DocumentNo', 'ControlCode', 'SpecialCode', 'AccessCode', 'Explanation',
  'CostCenterId', 'ForexId', 'ForexRate', 'CashId', 'WorkplaceId', 'GLReceiptId', 'Debit', 'Credit',
  'IsApproved', 'IsLocked', 'IsClosed', 'IsCancelled',
] as const;

const NUMBER_DIGITS = 8;
const SCREEN_KEY = '/finance-erp/general-ledger/bank-receipts';

export interface BankReceiptActor { userId: number; auditUserId?: string; auditCompanyId?: string }

const HEADER_SELECT = Prisma.raw(`
  h."RecId"::int as id, h."ReceiptType" as "receiptType", h."ReceiptNo" as "receiptNo",
  to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate", h."DocumentNo" as "documentNo",
  h."ControlCode" as "controlCode", h."SpecialCode" as "specialCode", h."AccessCode" as "accessCode",
  h."Explanation" as "explanation",
  h."CostCenterId" as "costCenterId", cc."CostCenterCode" as "costCenterCode", cc."CostCenterName" as "costCenterName",
  h."ForexId" as "forexId", fx."ForexCode" as "forexCode", h."ForexRate"::float8 as "forexRate",
  h."CashId" as "cashId", cs."CashCode" as "cashCode", cs."Explanation" as "cashName",
  h."WorkplaceId" as "workplaceId", w."WorkplaceName" as "workplaceName",
  h."SourceModule" as "sourceModule", h."SourceId"::text as "sourceId",
  h."GLReceiptId"::int as "glReceiptId", gl."ReceiptNo" as "glReceiptNo", to_char(gl."ReceiptDate", 'YYYY-MM-DD') as "glReceiptDate",
  COALESCE(h."Debit", 0)::float8 as "debit", COALESCE(h."Credit", 0)::float8 as "credit",
  COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
  COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled"
`);
const HEADER_FROM = Prisma.raw(`
  FROM "FI_BankReceipt" h
  LEFT JOIN "FI_CostCenter" cc ON cc."RecId" = h."CostCenterId"
  LEFT JOIN "MD_Forex" fx ON fx."RecId" = h."ForexId"
  LEFT JOIN "FI_Cash" cs ON cs."RecId" = h."CashId"
  LEFT JOIN "MD_Workplace" w ON w."RecId" = h."WorkplaceId"
  LEFT JOIN "GL_Receipt" gl ON gl."RecId" = h."GLReceiptId"
`);

const ITEM_SELECT = Prisma.raw(`
  i."RecId"::int as id, i."BankReceiptId"::int as "bankReceiptId", i."ItemOrderNo" as "itemOrderNo",
  i."BankAccountId" as "bankAccountId", ba."AccountCode" as "bankAccountCode", ba."AccountName" as "bankAccountName",
  ba."SpecialCode" as "bankAccountSpecialCode", ba."AccountNo" as "bankAccountAccountNo", ba."IbanNo" as "bankAccountIbanNo",
  b."BankCode" as "bankCode", b."BankName" as "bankName",
  i."CurrentAccountId"::int as "currentAccountId", ca."CurrentAccountCode" as "currentAccountCode", ca."CurrentAccountName" as "currentAccountName",
  i."CurrentAccountBank" as "currentAccountBank", i."CurrentAccountBankBranch" as "currentAccountBankBranch",
  i."CurrentAccountAccountNo" as "currentAccountAccountNo", i."IbanNo" as "ibanNo",
  COALESCE(i."IsAdvancePayment", 0) = 1 as "isAdvancePayment",
  i."GLAccountId" as "glAccountId", a."AccountCode" as "glAccountCode", a."AccountName" as "glAccountName",
  i."ControlCode" as "controlCode",
  i."CostCenterId" as "costCenterId", c."CostCenterCode" as "costCenterCode", c."CostCenterName" as "costCenterName",
  i."ProjectId" as "projectId", p."ProjectCode" as "projectCode", p."ProjectName" as "projectName",
  i."DocumentNo" as "documentNo", i."Explanation" as "explanation",
  i."EximImportId"::int as "eximImportId", ei."ImportNo" as "importDocumentNo",
  i."EximExportId"::int as "eximExportId", ee."ExportNo" as "exportDocumentNo",
  COALESCE(i."Debit", 0)::float8 as "debit", COALESCE(i."Credit", 0)::float8 as "credit",
  i."ForexId" as "forexId", fx."ForexCode" as "forexCode", i."ForexRate"::float8 as "forexRate",
  COALESCE(i."ForexDebit", 0)::float8 as "forexDebit", COALESCE(i."ForexCredit", 0)::float8 as "forexCredit"
`);
const ITEM_FROM = Prisma.raw(`
  FROM "FI_BankReceiptItem" i
  LEFT JOIN "FI_BankAccount" ba ON ba."RecId" = i."BankAccountId"
  LEFT JOIN "FI_Bank" b ON b."RecId" = ba."BankId"
  LEFT JOIN "FI_Account" ca ON ca."RecId" = i."CurrentAccountId"
  LEFT JOIN "GL_Account" a ON a."RecId" = i."GLAccountId"
  LEFT JOIN "FI_CostCenter" c ON c."RecId" = i."CostCenterId"
  LEFT JOIN "FI_Project" p ON p."RecId" = i."ProjectId"
  LEFT JOIN "FI_EximImport" ei ON ei."RecId" = i."EximImportId"
  LEFT JOIN "FI_EximExport" ee ON ee."RecId" = i."EximExportId"
  LEFT JOIN "MD_Forex" fx ON fx."RecId" = i."ForexId"
`);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const has = (o: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};

/** Legacy varchar domains: UdtExpShort = 50, UdtExpLong = 100, UdtSpecial = 15, UdtCode = 25. */
const MAX_LEN: Record<string, [label: string, max: number]> = {
  ReceiptNo: ['Receipt No', 25], DocumentNo: ['Document', 50], SpecialCode: ['Special Code', 15], AccessCode: ['Access Code', 15],
  Explanation: ['Explanation', 100], IbanNo: ['IBAN No', 50], CurrentAccountBank: ['Bank', 50],
  CurrentAccountBankBranch: ['Branch', 50], CurrentAccountAccountNo: ['Account No', 50],
};

@Injectable()
export class BankReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly deleteGuard: DeleteDependencyService,
    private readonly audit: AuditService,
    // Approve / Unapprove (General Settings › Approval Configuration). Optional so the existing
    // CRUD-only tests can construct the service without it.
    private readonly approvalSvc?: ApprovalService,
  ) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId; // company isolation
  }

  types() {
    return BANK_RECEIPT_TYPES.map((t) => ({ receiptType: t.receiptType, label: t.label, amountSide: t.amountSide }));
  }

  // ── Value checks ────────────────────────────────────────────────────────────────────────
  private receiptType(v: unknown): number {
    const n = Number(v);
    if (!Number.isInteger(n) || !getBankReceiptType(n)) throw new BadRequestException(`Unknown bank receipt type "${v ?? ''}"`);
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
    if (v == null || v === '') return null;
    return this.amount(v, label);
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

  private flag(v: unknown): number {
    return v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
  }

  // ── Reference checks (company isolation on writes) ───────────────────────────────────────
  private async one(db: Prisma.TransactionClient | PrismaService, sql: Prisma.Sql) {
    return (await db.$queryRaw<any[]>(sql))[0] as { code: string | null; active: boolean } | undefined;
  }

  /** A bank account whose bank (FI_Bank) is the company's own or shared; new choices must be in use. */
  private async assertBankAccount(db: Prisma.TransactionClient, id: number | null, mustBeActive: boolean) {
    if (id == null) throw new BadRequestException('Bank account is required');
    const row = await this.one(db, Prisma.sql`
      SELECT ba."AccountCode" as code, COALESCE(ba."InUse", 0) = 1 as active
      FROM "FI_BankAccount" ba JOIN "FI_Bank" b ON b."RecId" = ba."BankId"
      WHERE ba."RecId" = ${id} AND COALESCE(ba."IsDeleted", 0) = 0 AND COALESCE(b."IsDeleted", 0) = 0
        AND (b."CompanyId" = ${await this.cid()} OR b."CompanyId" IS NULL)`);
    if (!row) throw new BadRequestException('Bank account not found');
    if (mustBeActive && !row.active) throw new BadRequestException(`Bank account ${row.code} is not in use and cannot be selected`);
  }

  private async assertCurrentAccount(db: Prisma.TransactionClient, id: number | null) {
    if (id == null) return;
    const row = await this.one(db, Prisma.sql`
      SELECT "CurrentAccountCode" as code, true as active FROM "FI_Account"
      WHERE "RecId" = ${id} AND "CompanyId" = ${await this.cid()} AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Current account not found');
  }

  private async assertGlAccount(db: Prisma.TransactionClient, id: number | null, mustBeActive: boolean) {
    if (id == null) return;
    const row = await this.one(db, Prisma.sql`
      SELECT "AccountCode" as code, COALESCE("InUse", 0) = 1 as active FROM "GL_Account"
      WHERE "RecId" = ${id} AND "CompanyId" = ${await this.cid()} AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Account not found');
    if (mustBeActive && !row.active) throw new BadRequestException(`Account ${row.code} is inactive and cannot be selected`);
  }

  private async assertCostCenter(db: Prisma.TransactionClient | PrismaService, id: number | null, mustBeActive: boolean) {
    if (id == null) return;
    const row = await this.one(db, Prisma.sql`
      SELECT "CostCenterCode" as code, COALESCE("InUse", 0) = 1 as active FROM "FI_CostCenter"
      WHERE "RecId" = ${id} AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Cost center not found');
    if (mustBeActive && !row.active) throw new BadRequestException(`Cost center ${row.code} is inactive and cannot be selected`);
  }

  private async assertProject(db: Prisma.TransactionClient, id: number | null) {
    if (id == null) return;
    const row = await this.one(db, Prisma.sql`
      SELECT "ProjectCode" as code, true as active FROM "FI_Project"
      WHERE "RecId" = ${id} AND ("CompanyId" = ${await this.cid()} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Project not found');
  }

  /** MD_Forex is shared reference data (no CompanyId). */
  private async assertForex(db: Prisma.TransactionClient | PrismaService, id: number | null) {
    if (id == null) return;
    const row = await this.one(db, Prisma.sql`SELECT "ForexCode" as code, true as active FROM "MD_Forex" WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
    if (!row) throw new BadRequestException('Forex not found');
  }

  private readOnlyReason(h: { isApproved?: boolean; isLocked?: boolean; isClosed?: boolean; isCancelled?: boolean; glReceiptId?: number | null }): string | null {
    if (h.isCancelled) return 'cancelled';
    if (h.isClosed) return 'closed';
    // Posting sets both GLReceiptId and IsLocked: report it as posted, not merely locked.
    if (h.glReceiptId) return 'posted to the general ledger';
    if (h.isLocked) return 'locked';
    if (h.isApproved) return 'approved';
    return null;
  }

  // ── Header ──────────────────────────────────────────────────────────────────────────────
  private whereOwn(cid: number) {
    return Prisma.sql`h."IsDeleted" = 0 AND h."CompanyId" = ${cid}`;
  }

  private shape(row: any) {
    const r = sanitizeRawRow(row);
    const t = getBankReceiptType(Number(r.receiptType));
    return { ...r, receiptTypeLabel: t?.label ?? null, amountSide: t?.amountSide ?? 'both', readOnlyReason: this.readOnlyReason(r) };
  }

  /** List filters (the list's filter panel): receipt type and a receipt-date range. */
  async list(search?: string, filters: { receiptType?: string; dateFrom?: string; dateTo?: string } = {}, paging: ListPaging | null = null) {
    const term = text(search);
    const where: Prisma.Sql[] = [this.whereOwn(await this.cid())];
    if (term) where.push(Prisma.sql`(h."ReceiptNo" ILIKE ${`%${term}%`} OR h."DocumentNo" ILIKE ${`%${term}%`} OR h."Explanation" ILIKE ${`%${term}%`})`);
    if (text(filters.receiptType)) where.push(Prisma.sql`h."ReceiptType" = ${this.receiptType(filters.receiptType)}`);
    const from = this.date(filters.dateFrom, 'From date', false);
    const to = this.date(filters.dateTo, 'To date', false);
    if (from) where.push(Prisma.sql`h."ReceiptDate" >= ${from}::timestamp`);
    if (to) where.push(Prisma.sql`h."ReceiptDate" < (${to}::date + 1)::timestamp`);
    return runLegacyList(this.prisma, {
      select: HEADER_SELECT,
      from: Prisma.sql`${HEADER_FROM} WHERE ${Prisma.join(where, ' AND ')}`,
      sortable: {
        receiptNo: Prisma.sql`h."ReceiptNo"`, receiptType: Prisma.sql`h."ReceiptType"`, receiptDate: Prisma.sql`h."ReceiptDate"`,
        documentNo: Prisma.sql`h."DocumentNo"`, explanation: Prisma.sql`h."Explanation"`,
        debit: Prisma.sql`h."Debit"`, credit: Prisma.sql`h."Credit"`,
      },
      defaultSortBy: 'receiptDate', defaultSortDir: 'desc', tiebreak: Prisma.sql`h."RecId"`, legacyLimit: 200,
    }, paging, (rows) => rows.map((r) => this.shape(r)));
  }

  private async findOne(where: Prisma.Sql, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`SELECT ${HEADER_SELECT} ${HEADER_FROM} WHERE ${this.whereOwn(await this.cid())} AND ${where}`);
    if (!rows.length) throw new NotFoundException('Bank receipt not found');
    return this.shape(rows[0]);
  }

  async get(id: number) {
    const h = await this.findOne(Prisma.sql`h."RecId" = ${id}`);
    // The screen submits after Save and offers Approve only while pending when approval is on (Approval Matrix).
    return { ...h, approvalRequired: this.approvalSvc ? await this.approvalSvc.isApprovalRequired(SCREEN_KEY) : false };
  }

  // ── Approval (General Settings › Approval Configuration) ──────────────────────────────────
  // The same thin adapter over the shared ApprovalService as Inventory Receipts
  // (inventory-receipt.service.ts): ApprovalService owns the policy (pending state, self-approval) and
  // its ApprovalRequest / AuditLog rows; this only flips FI_BankReceipt.IsApproved. Without an Approval
  // Configuration for this screen, Approve / Unapprove are direct flips (behind approval:approve on the
  // route). Approval is NOT posting: an approved receipt is read-only but has no GL effect until it is
  // posted (bank-receipt-posting.service.ts).

  private async approvalCtx(header: any, companyId?: string): Promise<ApprovalAuditContext | undefined> {
    // The receipt's amount (its debit or credit side, whichever is larger) picks its Approval Matrix amount band.
    const [{ total }] = await this.prisma.$queryRaw<{ total: number | null }[]>(Prisma.sql`
      SELECT GREATEST(SUM(COALESCE("Debit", 0)), SUM(COALESCE("Credit", 0)))::float8 AS total
      FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = ${Number(header?.id)} AND "IsDeleted" = 0`);
    const amount = total == null ? null : Number(total);
    return companyId ? { companyId, entityType: 'BankReceipt', documentNo: header?.receiptNo ?? null, amount } : ({ amount } as any);
  }

  private approvals(): ApprovalService {
    if (!this.approvalSvc) throw new Error('BankReceiptService was constructed without ApprovalService');
    return this.approvalSvc;
  }

  /** The header row, locked for this transaction, with its approval / posting state. */
  private async lockState(tx: Prisma.TransactionClient, id: number) {
    const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
        COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled", h."GLReceiptId"::int as "glReceiptId"
      FROM "FI_BankReceipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(await this.cid())} FOR UPDATE`);
    if (!h) throw new NotFoundException('Bank receipt not found');
    return h;
  }

  async submitForApproval(id: number, userId: string, companyId?: string) {
    const header = await this.get(id);
    if (header.readOnlyReason) throw new ConflictException(`Bank receipt ${header.receiptNo} is ${header.readOnlyReason}`);
    return this.approvals().submit(SCREEN_KEY, String(id), userId, undefined, await this.approvalCtx(header, companyId));
  }

  async approve(id: number, userId: string, remarks: string | undefined, companyId?: string) {
    const header = await this.get(id);
    if (header.isApproved) return header;
    const approvalRequired = await this.approvals().isApprovalRequired(SCREEN_KEY);
    await this.prisma.$transaction(async (tx) => {
      const h = await this.lockState(tx, id);
      if (h.isApproved) return; // approved meanwhile
      const reason = this.readOnlyReason(h);
      if (reason) throw new ConflictException(`Bank receipt ${h.receiptNo} is ${reason} and cannot be approved`);
      const [{ n }] = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
        SELECT count(*)::int as n FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = ${id} AND "IsDeleted" = 0`);
      if (!n) throw new BadRequestException('Add at least one line before approving.');
      if (approvalRequired) {
        const r = await this.approvals().approve(SCREEN_KEY, String(id), userId, remarks, tx, await this.approvalCtx(header, companyId));
        if (r.status !== 'approved') return; // Approval Matrix: a level cleared, more to go — still pending
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceipt" SET "IsApproved" = 1, "ApprovedAt" = now(), "ApprovedBy" = ${Number(userId) || 1}, "UpdatedAt" = now(), "UpdatedBy" = ${Number(userId) || 1}
        WHERE "RecId" = ${id}`);
    });
    if (!approvalRequired) await this.recordApprovalAudit(header, userId, companyId, AUDIT_ACTIONS.APPROVE, 'Approved');
    return this.get(id);
  }

  /** Approved → Unapproved (editable again). Refused while the receipt is posted — reverse it first. */
  async unapprove(id: number, userId: string, companyId?: string) {
    const header = await this.get(id);
    if (!header.isApproved) return header;
    const approvalRequired = await this.approvals().isApprovalRequired(SCREEN_KEY);
    await this.prisma.$transaction(async (tx) => {
      const h = await this.lockState(tx, id);
      if (!h.isApproved) return;
      if (h.glReceiptId || h.isLocked) {
        throw new ConflictException(`Bank receipt ${h.receiptNo} is posted to the general ledger — reverse the posting before unapproving it.`);
      }
      if (h.isCancelled || h.isClosed) throw new ConflictException(`Bank receipt ${h.receiptNo} is ${h.isCancelled ? 'cancelled' : 'closed'}`);
      // As Inventory Receipts: with a configuration it goes back to Pending Approval.
      if (approvalRequired) await this.approvals().submit(SCREEN_KEY, String(id), userId, tx, await this.approvalCtx(header, companyId));
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceipt" SET "IsApproved" = 0, "ApprovedAt" = NULL, "ApprovedBy" = NULL, "UpdatedAt" = now(), "UpdatedBy" = ${Number(userId) || 1}
        WHERE "RecId" = ${id}`);
    });
    if (!approvalRequired) await this.recordApprovalAudit(header, userId, companyId, 'unapprove', 'Unapproved');
    return this.get(id);
  }

  async reject(id: number, userId: string, remarks: string, companyId?: string) {
    const header = await this.get(id);
    return this.approvals().reject(SCREEN_KEY, String(id), userId, remarks, undefined, await this.approvalCtx(header, companyId));
  }

  async getApprovalStatus(id: number) {
    await this.get(id); // company isolation
    return this.approvals().getStatus(SCREEN_KEY, String(id));
  }

  /** Log Tracking row for an Approve / Unapprove made without an Approval Configuration. */
  private async recordApprovalAudit(header: any, userId: string, companyId: string | undefined, action: string, status: string) {
    if (!companyId) return;
    await this.audit.recordSafe({
      userId, companyId, screenKey: SCREEN_KEY, entityType: 'BankReceipt', entityId: String(header.id),
      action: action as any, documentNo: header.receiptNo,
      before: { Status: header.isApproved ? 'Approved' : 'Unapproved' }, after: { Status: status },
    });
  }

  async getByReceiptNo(receiptType: number, receiptNo: string) {
    return this.findOne(Prisma.sql`h."ReceiptType" = ${this.receiptType(receiptType)} AND h."ReceiptNo" = ${String(receiptNo).trim()}`);
  }

  private async lockNumbering(tx: Prisma.TransactionClient, cid: number, type: number) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`FI_BankReceipt:${cid}:${type}`}))`);
  }

  private async nextNo(db: Prisma.TransactionClient | PrismaService, cid: number, type: number): Promise<string> {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE(MAX(("ReceiptNo")::numeric), 0)::text as last FROM "FI_BankReceipt"
      WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${type} AND "ReceiptNo" ~ '^[0-9]{1,18}$'`);
    return (BigInt(rows[0]?.last ?? '0') + 1n).toString().padStart(NUMBER_DIGITS, '0');
  }

  /** Preview only — the number is assigned when the receipt is saved. */
  async nextReceiptNo(receiptType: number) {
    return this.nextNo(this.prisma, await this.cid(), this.receiptType(receiptType));
  }

  private async assertNoFree(db: Prisma.TransactionClient, cid: number, type: number, no: string, excludeId?: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "FI_BankReceipt" WHERE "CompanyId" = ${cid} AND "ReceiptType" = ${type} AND "IsDeleted" = 0
        AND LOWER("ReceiptNo") = LOWER(${no}) ${excludeId ? Prisma.sql`AND "RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A ${getBankReceiptType(type)?.label ?? 'bank receipt'} with Receipt No ${no} already exists`);
  }

  /** Header fields a user may set, validated. Only keys present in dto are returned. */
  private async headerValues(dto: Record<string, any>, creating: boolean) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'receiptDate')) v.ReceiptDate = this.date(dto.receiptDate, 'Receipt Date', true);
    for (const [key, col] of [['documentNo', 'DocumentNo'], ['specialCode', 'SpecialCode'], ['accessCode', 'AccessCode'], ['explanation', 'Explanation']] as const) {
      if (has(dto, key)) v[col] = this.str(col, dto[key]);
    }
    if (has(dto, 'controlCode')) v.ControlCode = this.smallint(dto.controlCode, 'C');
    if (has(dto, 'forexRate')) v.ForexRate = this.rate(dto.forexRate, 'Forex Rate');
    if (has(dto, 'forexId')) {
      v.ForexId = this.id(dto.forexId);
      await this.assertForex(this.prisma, v.ForexId as number | null);
    }
    if (has(dto, 'costCenterId')) {
      v.CostCenterId = this.id(dto.costCenterId);
      await this.assertCostCenter(this.prisma, v.CostCenterId as number | null, true);
    }
    return v;
  }

  private sqlValue(col: string, value: unknown): Prisma.Sql {
    if (value == null) return Prisma.sql`NULL`;
    if (col === 'ReceiptDate') return Prisma.sql`${value}::timestamp`;
    if (['Debit', 'Credit', 'ForexRate', 'ForexDebit', 'ForexCredit'].includes(col)) return Prisma.sql`${String(value)}::numeric`;
    return Prisma.sql`${value}`;
  }

  async create(dto: Record<string, any>, actor: BankReceiptActor) {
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
        INSERT INTO "FI_BankReceipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))},
          "Debit", "Credit", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, ${type}, ${receiptNo}, ${Prisma.join(cols.map((c) => this.sqlValue(c, values[c])))},
          0, 0, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      return rows[0].id as number;
    });
    const created = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'BankReceipt', id, created.receiptNo, undefined, created);
    return created;
  }

  /** Locks the header row for the rest of the transaction; refuses a read-only receipt. */
  private async lockEditable(tx: Prisma.TransactionClient, id: number) {
    const rows = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", h."ReceiptType" as "receiptType", to_char(h."ReceiptDate", 'YYYY-MM-DD') as "receiptDate",
        COALESCE(h."IsApproved", 0) = 1 as "isApproved", COALESCE(h."IsLocked", 0) = 1 as "isLocked",
        COALESCE(h."IsClosed", 0) = 1 as "isClosed", COALESCE(h."IsCancelled", 0) = 1 as "isCancelled", h."GLReceiptId"::int as "glReceiptId"
      FROM "FI_BankReceipt" h WHERE h."RecId" = ${id} AND ${this.whereOwn(await this.cid())} FOR UPDATE`);
    if (!rows.length) throw new NotFoundException('Bank receipt not found');
    const reason = this.readOnlyReason(rows[0]);
    if (reason) throw new ConflictException(`Bank receipt ${rows[0].receiptNo} is ${reason} and cannot be changed`);
    return rows[0] as { id: number; receiptNo: string; receiptType: number; receiptDate: string | null };
  }

  async update(id: number, dto: Record<string, any>, actor: BankReceiptActor) {
    const before = await this.get(id);
    if (has(dto, 'receiptType') && Number(dto.receiptType) !== Number(before.receiptType)) {
      throw new BadRequestException('The receipt type of a saved bank receipt cannot be changed');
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
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_BankReceipt" SET ${Prisma.join(sets)}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
      // Lines carry a copy of the receipt date (legacy denormalised column) — keep it in step.
      if (values.ReceiptDate !== undefined) {
        await tx.$executeRaw(Prisma.sql`UPDATE "FI_BankReceiptItem" SET "ReceiptDate" = ${this.sqlValue('ReceiptDate', values.ReceiptDate)} WHERE "BankReceiptId" = ${id} AND "IsDeleted" = 0`);
      }
    });
    const after = await this.get(id);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'BankReceipt', id, after.receiptNo, before, after);
    return after;
  }

  async remove(id: number, actor: BankReceiptActor) {
    const before = await this.get(id);
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, id);
      await this.deleteGuard.assertDeletable('FI_BankReceipt', id, tx);
      const items = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT "RecId"::int as id FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = ${id} AND "IsDeleted" = 0`);
      for (const it of items) await this.deleteGuard.assertDeletable('FI_BankReceiptItem', it.id, tx);
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_BankReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "BankReceiptId" = ${id} AND "IsDeleted" = 0`);
      await tx.$executeRaw(Prisma.sql`UPDATE "FI_BankReceipt" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'BankReceipt', id, before.receiptNo, before, undefined);
    return { message: 'Deleted' };
  }

  // ── Lines ───────────────────────────────────────────────────────────────────────────────
  async listItems(receiptId: number) {
    await this.get(receiptId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."BankReceiptId" = ${receiptId} AND i."IsDeleted" = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
    return sanitizeRawRow(rows);
  }

  private async getItem(db: Prisma.TransactionClient | PrismaService, receiptId: number, itemId: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT ${ITEM_SELECT} ${ITEM_FROM} WHERE i."RecId" = ${itemId} AND i."BankReceiptId" = ${receiptId} AND i."IsDeleted" = 0`);
    if (!rows.length) throw new NotFoundException('Line not found');
    return sanitizeRawRow(rows[0]);
  }

  /** Validated line values for the keys present in dto, merged over `current` for the cross-field rules. */
  private async itemValues(tx: Prisma.TransactionClient, receiptType: number, dto: Record<string, any>, current: Record<string, any> | null) {
    const v: Record<string, unknown> = {};
    if (!current || has(dto, 'bankAccountId')) v.BankAccountId = this.id(dto.bankAccountId);
    if (has(dto, 'currentAccountId')) v.CurrentAccountId = this.id(dto.currentAccountId);
    if (has(dto, 'glAccountId')) v.GLAccountId = this.id(dto.glAccountId);
    if (has(dto, 'costCenterId')) v.CostCenterId = this.id(dto.costCenterId);
    if (has(dto, 'projectId')) v.ProjectId = this.id(dto.projectId);
    if (has(dto, 'forexId')) v.ForexId = this.id(dto.forexId);
    for (const [key, col] of [
      ['documentNo', 'DocumentNo'], ['explanation', 'Explanation'], ['ibanNo', 'IbanNo'], ['currentAccountBank', 'CurrentAccountBank'],
      ['currentAccountBankBranch', 'CurrentAccountBankBranch'], ['currentAccountAccountNo', 'CurrentAccountAccountNo'],
    ] as const) {
      if (has(dto, key)) v[col] = this.str(col, dto[key]);
    }
    if (has(dto, 'controlCode')) v.ControlCode = this.smallint(dto.controlCode, 'C');
    if (has(dto, 'isAdvancePayment')) v.IsAdvancePayment = this.flag(dto.isAdvancePayment);
    if (has(dto, 'forexRate')) v.ForexRate = this.rate(dto.forexRate, 'Forex Rate');
    if (!current || has(dto, 'debit')) v.Debit = this.amount(dto.debit, 'Debit');
    if (!current || has(dto, 'credit')) v.Credit = this.amount(dto.credit, 'Credit');
    if (!current || has(dto, 'forexDebit')) v.ForexDebit = this.amount(dto.forexDebit, 'Forex Debit');
    if (!current || has(dto, 'forexCredit')) v.ForexCredit = this.amount(dto.forexCredit, 'Forex Credit');

    const changed = (col: string, key: string) => !current || (v[col] !== undefined && Number(v[col]) !== Number(current[key]));
    const bankAccountId = (v.BankAccountId !== undefined ? v.BankAccountId : current?.bankAccountId) as number | null;
    await this.assertBankAccount(tx, bankAccountId, changed('BankAccountId', 'bankAccountId'));
    if (v.CurrentAccountId !== undefined) await this.assertCurrentAccount(tx, v.CurrentAccountId as number | null);
    if (v.GLAccountId !== undefined) await this.assertGlAccount(tx, v.GLAccountId as number | null, changed('GLAccountId', 'glAccountId'));
    if (v.CostCenterId !== undefined) await this.assertCostCenter(tx, v.CostCenterId as number | null, changed('CostCenterId', 'costCenterId'));
    if (v.ProjectId !== undefined) await this.assertProject(tx, v.ProjectId as number | null);
    if (v.ForexId !== undefined) await this.assertForex(tx, v.ForexId as number | null);

    const pick = (col: string, key: string) => Number(v[col] !== undefined ? v[col] : current?.[key] ?? 0);
    const debit = pick('Debit', 'debit');
    const credit = pick('Credit', 'credit');
    const forexDebit = pick('ForexDebit', 'forexDebit');
    const forexCredit = pick('ForexCredit', 'forexCredit');
    if (debit > 0 && credit > 0) throw new BadRequestException('A line can have a debit or a credit amount, not both');
    if (forexDebit > 0 && forexCredit > 0) throw new BadRequestException('A line can have a forex debit or a forex credit, not both');
    if (getBankReceiptType(receiptType)?.amountSide === 'credit' && (debit > 0 || forexDebit > 0)) {
      throw new BadRequestException(`${getBankReceiptType(receiptType)!.label} lines are credit-only`);
    }
    return v;
  }

  private async recalcTotals(tx: Prisma.TransactionClient, receiptId: number, userId: number) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "FI_BankReceipt" h SET
        "Debit" = COALESCE((SELECT SUM(COALESCE("Debit", 0)) FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "Credit" = COALESCE((SELECT SUM(COALESCE("Credit", 0)) FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = h."RecId" AND "IsDeleted" = 0), 0),
        "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE h."RecId" = ${receiptId}`);
  }

  async createItem(receiptId: number, dto: Record<string, any>, actor: BankReceiptActor) {
    const itemId = await this.prisma.$transaction(async (tx) => {
      const header = await this.lockEditable(tx, receiptId);
      const v = await this.itemValues(tx, header.receiptType, dto ?? {}, null);
      const cols = Object.keys(v);
      const rows = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "FI_BankReceiptItem" ("BankReceiptId", "ReceiptType", "ReceiptDate", "ItemOrderNo", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))},
          "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${receiptId}, ${header.receiptType}, ${this.sqlValue('ReceiptDate', header.receiptDate)},
          (SELECT COALESCE(MAX("ItemOrderNo"), 0) + 1 FROM "FI_BankReceiptItem" WHERE "BankReceiptId" = ${receiptId}),
          ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${actor.userId}, 0, gen_random_uuid())
        RETURNING "RecId"::int as id`);
      await this.recalcTotals(tx, receiptId, actor.userId);
      return rows[0].id as number;
    });
    const created = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.CREATE, 'BankReceiptItem', itemId, undefined, undefined, created, receiptId);
    return created;
  }

  async updateItem(receiptId: number, itemId: number, dto: Record<string, any>, actor: BankReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      const header = await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      const v = await this.itemValues(tx, header.receiptType, dto ?? {}, before);
      const cols = Object.keys(v);
      if (!cols.length) return;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceiptItem" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))},
          "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "BankReceiptId" = ${receiptId}`);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    const after = await this.getItem(this.prisma, receiptId, itemId);
    this.record(actor, AUDIT_ACTIONS.UPDATE, 'BankReceiptItem', itemId, undefined, before, after, receiptId);
    return after;
  }

  async removeItem(receiptId: number, itemId: number, actor: BankReceiptActor) {
    let before: any;
    await this.prisma.$transaction(async (tx) => {
      await this.lockEditable(tx, receiptId);
      before = await this.getItem(tx, receiptId, itemId);
      await this.deleteGuard.assertDeletable('FI_BankReceiptItem', itemId, tx);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceiptItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${actor.userId}
        WHERE "RecId" = ${itemId} AND "BankReceiptId" = ${receiptId}`);
      await this.recalcTotals(tx, receiptId, actor.userId);
    });
    this.record(actor, AUDIT_ACTIONS.DELETE, 'BankReceiptItem', itemId, undefined, before, undefined, receiptId);
    return { message: 'Deleted' };
  }

  // ── Bank account picker ─────────────────────────────────────────────────────────────────
  /** In-use bank accounts whose bank (FI_Bank) is the company's own or shared. `id` = one by id
   *  (in use or not — a saved line keeps showing its account). */
  async bankAccounts(search?: string, id?: number) {
    const term = text(search);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ba."RecId"::int as id, ba."AccountCode" as code, ba."AccountName" as name, b."BankCode" as "bankCode", b."BankName" as "bankName",
        ba."AccountNo" as "accountNo", ba."IbanNo" as "ibanNo", ba."SpecialCode" as "specialCode", ba."ForexId" as "forexId",
        COALESCE(ba."InUse", 0) = 1 as active
      FROM "FI_BankAccount" ba JOIN "FI_Bank" b ON b."RecId" = ba."BankId"
      WHERE COALESCE(ba."IsDeleted", 0) = 0 AND COALESCE(b."IsDeleted", 0) = 0
        AND (b."CompanyId" = ${await this.cid()} OR b."CompanyId" IS NULL)
        ${id ? Prisma.sql`AND ba."RecId" = ${id}` : Prisma.sql`AND COALESCE(ba."InUse", 0) = 1`}
        ${term ? Prisma.sql`AND (ba."AccountCode" ILIKE ${`%${term}%`} OR ba."AccountName" ILIKE ${`%${term}%`} OR b."BankName" ILIKE ${`%${term}%`})` : Prisma.empty}
      ORDER BY ba."AccountCode", ba."RecId" LIMIT 200`);
    return sanitizeRawRow(rows);
  }

  private record(actor: BankReceiptActor, action: string, entityType: string, id: number, documentNo?: string, before?: unknown, after?: unknown, parentId?: number) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: SCREEN_KEY,
      entityType, entityId: String(id), action: action as any, documentNo: documentNo ?? null,
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
      ...(parentId ? { parentEntityType: 'BankReceipt', parentEntityId: String(parentId) } : {}),
    });
  }
}
