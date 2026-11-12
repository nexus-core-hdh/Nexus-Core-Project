import { ListPaging, runLegacyList } from './list-paging.util';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeRawRow } from './raw-row.util';
import { currentLegacyCompany } from './legacy-company-scope';
import { getColumnTypeMap, buildDbValueCoercer } from './legacy-db-types.util';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';
import { accountingSchemaReady } from './accounting-schema';
import { AuditService, AUDIT_ACTIONS, hasRealChanges, enrichDisplayRefs, FkResolver } from '../audit/audit.service';

const TABLE = 'FI_Account';

// Columns writable from the card form, grouped by the tab they belong to.
// All live on FI_Account — General/Detail/Financial Info/Personal/Manufacturing are one row.
// Exported for worklist-fields.service.ts (Customize Worklist field-metadata source) — raw
// column names as-is, matching exactly what unified-grid.service.ts's own `SELECT *` returns.
export const HEADER_COLUMNS = [
  // General
  'CurrentAccountCode', 'CurrentAccountName', 'AccessCode', 'SpecialCode', 'GroupId', 'SectorId',
  'TradingGroupId', 'CurrentAccountType', 'CurrentAccountKind', 'TradeName', 'EmployeeId', 'SellerId',
  'ChannelId', 'BrokerId', 'IsPotential', 'IsDealer', 'IsFactoring', 'CustomerGLAccountId',
  'SupplierGLAccountId', 'TermDay', 'PaymentPlanId', 'DiscountGroupCode', 'PriceGroupCode',
  'SalesDiscountId', 'PurchaseDiscountId', 'TaxOfficeId', 'TaxNo', 'ForexId', 'ForexRateId', 'InUse',
  // Detail
  'ParentId', 'StatusId', 'IsBlackList', 'IsVip', 'IsFrequent', 'IsAgent', 'IsSubSupplier', 'CardNo',
  'IsCardActive', 'WarehouseId', 'CostCenterId', 'ShipmentType', 'IsPartialShipment', 'MinShipmentRate',
  'TransporterId', 'Countries', 'ControlCode',
  // Financial Info
  'RiskLimit', 'ChequeRiskLimit', 'EndorsmentChequeRiskLimit', 'NoteRiskLimit', 'EndorsmentNoteRiskLimit',
  'ChequeRiskFactor', 'NoteRiskFactor', 'RiskTypeCheque', 'RiskTypeEndorsmentCheque', 'RiskType',
  'RiskOver', 'OrderRiskOver', 'DispatchRiskOver', 'ChequeRiskOver', 'InterestRate', 'PaymentType',
  'InvoicePaymentType', 'EvaluateChequeForex', 'NotForPaymentPlan', 'PaymentPlanDebit',
  'FactoringCompanyId', 'CorrespondingFactoringCompany', 'FactoringLimit', 'FactoringLimit2',
  'FactoringLimit3', 'FactoringPeriodStart', 'FactoringPeriodEnd', 'FundingLimit', 'IsReconciled',
  'ReconciliationDate',
  // Personal
  'EducationType', 'MaritalStatus', 'IdType', 'IdCardNo', 'IdNo', 'IdFathersName', 'IdMothersName',
  'SocialSecurityNo', 'Gender', 'BirthDate', 'BirthPlace', 'JobTitle', 'Profession', 'GsmPhone',
  'SpouseName', 'SpouseBirthDate', 'SpouseCompany', 'SpouseJobTitle', 'SpouseProfession',
  // Manufacturing
  'CuttingExtra', 'ProductionCertificates', 'CertificatesEndDate', 'CertificationId', 'AqlLevel',
  'EGovernmentUsageType', 'OrderShipmentControlType',
] as const;

const camel = (col: string) => col[0].toLowerCase() + col.slice(1);

const HEADER_SELECT = Prisma.raw(
  ['"RecId" as id', ...HEADER_COLUMNS.map((c) => `"${c}" as "${camel(c)}"`)].join(', '),
);

// FI_Account.CurrentAccountType — see current-accounts/page.tsx's own CURRENT_ACCOUNT_TYPE_OPTIONS
// for the same "0/1/2" convention this reuses (not duplicated here: kept in sync manually since
// the enum isn't shared between frontend/backend anywhere else in this module either).
const CODE_PREFIX_BY_TYPE: Record<string, string> = { '0': 'CS', '1': 'C', '2': 'S' };
const CODE_ENTITY = 'FI_Account';

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masterLookup: LegacyMasterLookupService,
    private readonly audit: AuditService,
  ) {}

  // Only fields with an already-registered LegacyMasterLookupService key are enriched — Sector/
  // TradingGroup/Seller/Channel/Transporter/PaymentPlan/SalesDiscount/PurchaseDiscount/
  // TaxOffice/ForexRate/Parent/Status/FactoringCompany have no existing key and are left as raw
  // ids rather than inventing one. Customer/Supplier GL Account resolve via 'gl-account'.
  private displayResolvers(): Record<string, FkResolver> {
    const byKey = (key: string): FkResolver => (id) => this.masterLookup.getById(key, Number(id), { includeInactive: true });
    return {
      groupId: byKey('group'),
      employeeId: byKey('employee'),
      brokerId: byKey('current-account'),
      forexId: byKey('forex'),
      warehouseId: byKey('warehouse'),
      costCenterId: byKey('cost-center'),
      certificationId: byKey('certification'),
      customerGLAccountId: byKey('gl-account'),
      supplierGLAccountId: byKey('gl-account'),
    };
  }

  // Customer/Supplier GL Account: a NEWLY chosen account (create, or changed on update) must be an
  // active, non-deleted GL_Account of the caller's company — rejects a stale pick (account deleted or
  // deactivated after the form loaded) and another company's id. An unchanged saved reference is left
  // alone even if that account has since been deactivated.
  private async assertGlAccounts(dto: Record<string, any>, current?: Record<string, any>) {
    const fields: Array<[string, string]> = [['customerGLAccountId', 'Customer GL Account'], ['supplierGLAccountId', 'Supplier GL Account']];
    for (const [key, label] of fields) {
      const value = dto[key];
      if (value === undefined || value === null || value === '') continue;
      if (current && String(current[key] ?? '') === String(value)) continue;
      const id = Number(value);
      const ok = Number.isInteger(id) && (await this.masterLookup.getById('gl-account', id));
      if (!ok) throw new BadRequestException(`${label} is not an active account in the Chart of Accounts`);
    }
  }

  private async toDb() {
    const columnTypes = await getColumnTypeMap(this.prisma, TABLE);
    return buildDbValueCoercer(columnTypes);
  }

  prefixForType(currentAccountType: unknown): string {
    const prefix = CODE_PREFIX_BY_TYPE[String(currentAccountType)];
    if (!prefix) throw new NotFoundException('A valid Current Account Type is required to generate a code');
    return prefix;
  }

  // Atomic, monotonic, never-reused sequence per prefix — a single INSERT ... ON CONFLICT DO
  // UPDATE ... RETURNING is one row-level-locked statement, so two concurrent callers can never
  // observe/return the same LastSeq (Postgres serializes the second writer behind the first's
  // row lock instead of both reading-then-writing the same stale value, which is what a plain
  // "SELECT MAX(...) + 1" would allow under load). The first time a given prefix is used, the
  // inserted seed comes from the highest existing "{prefix}-NNN" code already in FI_Account
  // (this table was migrated from a live legacy system, so C-001..C-00N etc. may already exist)
  // — every call after that increments the persisted counter itself, never re-deriving from the
  // live table again, which is what makes a deleted code's number impossible to reissue.
  private async nextSeq(prefix: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ LastSeq: number }[]>(Prisma.sql`
      INSERT INTO "LegacyCodeSequence" ("Entity", "Prefix", "LastSeq", "UpdatedAt")
      VALUES (
        ${CODE_ENTITY}, ${prefix},
        COALESCE((
          SELECT MAX((regexp_match("CurrentAccountCode", '^' || ${prefix} || '-(\d+)$'))[1]::int)
          FROM "FI_Account" WHERE "CurrentAccountCode" LIKE ${prefix + '-%'}
        ), 0) + 1,
        now()
      )
      ON CONFLICT ("Entity", "Prefix") DO UPDATE SET "LastSeq" = "LegacyCodeSequence"."LastSeq" + 1, "UpdatedAt" = now()
      RETURNING "LastSeq"
    `);
    return rows[0].LastSeq;
  }

  private async generateCode(currentAccountType: unknown): Promise<string> {
    const prefix = this.prefixForType(currentAccountType);
    const seq = await this.nextSeq(prefix);
    return `${prefix}-${String(seq).padStart(3, '0')}`;
  }

  // Preview only, for the Create form to display before Save — does NOT consume a sequence
  // slot (a plain SELECT, not the atomic INSERT above), so opening the form twice or leaving it
  // idle never burns numbers. The authoritative code is always (re)generated inside create()
  // itself at the moment of insert, which is what actually guarantees uniqueness under
  // concurrency; this is UX only.
  async previewNextCode(currentAccountType: unknown): Promise<string> {
    const prefix = this.prefixForType(currentAccountType);
    const rows = await this.prisma.$queryRaw<{ LastSeq: number }[]>(Prisma.sql`
      SELECT COALESCE(
        (SELECT "LastSeq" FROM "LegacyCodeSequence" WHERE "Entity" = ${CODE_ENTITY} AND "Prefix" = ${prefix}),
        (SELECT MAX((regexp_match("CurrentAccountCode", '^' || ${prefix} || '-(\d+)$'))[1]::int)
         FROM "FI_Account" WHERE "CurrentAccountCode" LIKE ${prefix + '-%'}),
        0
      ) as "LastSeq"
    `);
    const next = (rows[0]?.LastSeq ?? 0) + 1;
    return `${prefix}-${String(next).padStart(3, '0')}`;
  }

  async list(search?: string, paging: ListPaging | null = null) {
    // Debit / Credit / Balance: the supplier/customer subledger (FI_PartyLedgerEntry, see
    // party-ledger.service.ts) — posted invoice JVs, posted Financial Receipts and posted party lines
    // of manual vouchers, reversals included. NOT the legacy FI_AccountTotal (nothing writes it).
    // A party with no posted entries — or a database without the subledger — returns null amounts
    // and ledgerStatus 'none' / 'unavailable', which the screen shows as such, never as 0.00.
    // "BT" has no documented definition anywhere: returned null.
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId; // company isolation
    const where = search
      ? Prisma.sql`WHERE a."IsDeleted" = 0 AND a."CompanyId" = ${cid} AND (a."CurrentAccountCode" ILIKE ${`%${search}%`} OR a."CurrentAccountName" ILIKE ${`%${search}%`})`
      : Prisma.sql`WHERE a."IsDeleted" = 0 AND a."CompanyId" = ${cid}`;
    const ready = await accountingSchemaReady(this.prisma);
    const ledgerJoin = ready
      ? Prisma.sql`LEFT JOIN (
          SELECT e."currentAccountId", SUM(e."debit") as d, SUM(e."credit") as c, count(*)::int as n
          FROM "FI_PartyLedgerEntry" e JOIN "GL_Receipt" h ON h."RecId" = e."glReceiptId" AND COALESCE(h."IsDeleted", 0) = 0 AND COALESCE(h."IsCancelled", 0) = 0
          WHERE e."companyId" = ${cid} GROUP BY e."currentAccountId") pl ON pl."currentAccountId" = a."RecId"`
      : Prisma.empty;
    const debit = ready ? Prisma.sql`pl.d` : Prisma.sql`NULL::numeric`;
    const credit = ready ? Prisma.sql`pl.c` : Prisma.sql`NULL::numeric`;
    return runLegacyList(this.prisma, {
      select: Prisma.sql`a."RecId" as id, a."CurrentAccountCode" as "code", a."CurrentAccountName" as "name",
            a."SpecialCode" as "specialCode",
            ${debit}::float8 as "debit", ${credit}::float8 as "credit", (${debit} - ${credit})::float8 as "balance",
            ${ready ? Prisma.sql`COALESCE(pl.n, 0)` : Prisma.sql`0`}::int as "ledgerEntries"`,
      from: Prisma.sql`FROM "FI_Account" a ${ledgerJoin} ${where}`,
      countFrom: Prisma.sql`FROM "FI_Account" a ${where}`,
      sortable: {
        code: Prisma.sql`a."CurrentAccountCode"`, name: Prisma.sql`a."CurrentAccountName"`, specialCode: Prisma.sql`a."SpecialCode"`,
        debit, credit, balance: Prisma.sql`(${debit} - ${credit})`,
      },
      defaultSortBy: 'code', defaultSortDir: 'asc', tiebreak: Prisma.sql`a."RecId"`, legacyLimit: 100,
    }, paging, (rows) => sanitizeRawRow(rows).map((r: any) => ({
      ...r,
      balanceTrial: null,
      ledgerStatus: !ready ? 'unavailable' : r.ledgerEntries > 0 ? 'posted' : 'none',
    })));
  }

  async get(id: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${HEADER_SELECT} FROM "FI_Account" WHERE "RecId" = ${id} AND "IsDeleted" = 0
        AND "CompanyId" = ${(await currentLegacyCompany(this.prisma)).legacyCompanyId}
    `);
    if (!rows.length) throw new NotFoundException('Current account not found');
    return sanitizeRawRow(rows[0]);
  }

  async getByCode(code: string) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${HEADER_SELECT} FROM "FI_Account" WHERE "CurrentAccountCode" = ${code} AND "IsDeleted" = 0
        AND "CompanyId" = ${(await currentLegacyCompany(this.prisma)).legacyCompanyId}
    `);
    if (!rows.length) throw new NotFoundException('Current account not found');
    return sanitizeRawRow(rows[0]);
  }

  async create(dto: Record<string, any>, userId: number, currentUserId?: string, companyId?: string) {
    if (!dto.currentAccountName) {
      throw new NotFoundException('currentAccountName is required');
    }
    // Current Account Code is never accepted from the client — see prefixForType/generateCode
    // above. Whatever the caller sent in currentAccountCode (e.g. the earlier preview value,
    // now possibly stale) is discarded and replaced with a freshly, atomically generated one
    // at the actual moment of insert.
    await this.assertGlAccounts(dto);
    const toDb = await this.toDb();
    // Retried (not looped indefinitely — 5 attempts is generous slack for a genuine collision,
    // anything beyond that means something else is wrong) purely as defense-in-depth: the
    // atomic counter in generateCode() already makes a collision between two concurrent
    // requests impossible on its own, so this only matters if FI_Account's existing
    // "CompanyId","CurrentAccountCode" unique index (FI_Account_IX0 — already present from the
    // legacy migration, reused as-is) ever rejects a generated code for a reason the counter
    // couldn't foresee (e.g. a legacy-imported code that doesn't match the "PREFIX-NNN" pattern
    // the seed-scan regex expects).
    const MAX_CODE_RETRIES = 5;
    const ctx = await currentLegacyCompany(this.prisma); // the creating company owns the account
    for (let attempt = 1; attempt <= MAX_CODE_RETRIES; attempt++) {
      const currentAccountCode = await this.generateCode(dto.currentAccountType);
      const cols = HEADER_COLUMNS.filter((c) => c === 'CurrentAccountCode' || toDb(c, dto[camel(c)]) !== undefined);
      const colList = Prisma.raw(['"CompanyId"', '"WorkplaceId"', ...cols.map((c) => `"${c}"`), '"InsertedAt"', '"InsertedBy"', '"IsDeleted"', '"UUID"'].join(', '));
      const values = cols.map((c) => (c === 'CurrentAccountCode' ? currentAccountCode : toDb(c, dto[camel(c)])));
      const valuesSql = Prisma.join([ctx.legacyCompanyId, ctx.workplaceId, ...values]);
      try {
        const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
          INSERT INTO "FI_Account" (${colList})
          VALUES (${valuesSql}, now(), ${userId}, 0, gen_random_uuid())
          RETURNING ${HEADER_SELECT}
        `);
        const created = sanitizeRawRow(rows[0]);
        if (currentUserId && companyId) {
          const enriched = await enrichDisplayRefs(created, this.displayResolvers());
          this.audit.recordSafe({
            userId: currentUserId, companyId, screenKey: '/legacy-erp/current-accounts-list',
            entityType: 'CurrentAccount', entityId: String(created.id), action: AUDIT_ACTIONS.CREATE,
            documentNo: created.currentAccountCode, after: { 'Current Account (FI_Account)': enriched },
          });
        }
        return created;
      } catch (err: any) {
        // Same convention as YarnCardService.create()/PurchaseOrderService — the DB's real
        // (CompanyId, CurrentAccountCode) unique index (FI_Account_IX0) is the actual source of
        // truth; a collision against it just regenerates the next code and retries instead of
        // surfacing the raw Postgres error.
        const msg = String(err?.message ?? '');
        const isCodeCollision = msg.includes('23505') && msg.includes('CurrentAccountCode');
        if (isCodeCollision && attempt < MAX_CODE_RETRIES) continue;
        throw err;
      }
    }
    throw new ConflictException('Could not generate a unique Current Account code — please try again.');
  }

  async update(id: number, dto: Record<string, any>, userId: number, currentUserId?: string, companyId?: string) {
    const current = await this.get(id);
    await this.assertGlAccounts(dto, current);
    const toDb = await this.toDb();
    // CurrentAccountCode is immutable after creation — never editable via update, regardless
    // of what the client sends (the frontend's own Code field is already disabled, but this
    // closes the same gap at the actual source of truth, matching every other auto-generated
    // Code field in this module).
    const cols = HEADER_COLUMNS.filter((c) => c !== 'CurrentAccountCode' && toDb(c, dto[camel(c)]) !== undefined);
    if (!cols.length) return this.get(id);
    const assignments = Prisma.join(
      cols.map((c) => Prisma.sql`"${Prisma.raw(c)}" = ${toDb(c, dto[camel(c)])}`),
    );
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      UPDATE "FI_Account" SET ${assignments}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE "RecId" = ${id} AND "CompanyId" = ${(await currentLegacyCompany(this.prisma)).legacyCompanyId}
      RETURNING ${HEADER_SELECT}
    `);
    const updated = sanitizeRawRow(rows[0]);
    if (currentUserId && companyId && hasRealChanges(current, updated)) {
      const resolvers = this.displayResolvers();
      const [enrichedBefore, enrichedAfter] = await Promise.all([enrichDisplayRefs(current, resolvers), enrichDisplayRefs(updated, resolvers)]);
      this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: '/legacy-erp/current-accounts-list',
        entityType: 'CurrentAccount', entityId: String(id), action: AUDIT_ACTIONS.UPDATE,
        documentNo: updated.currentAccountCode,
        before: { 'Current Account (FI_Account)': enrichedBefore }, after: { 'Current Account (FI_Account)': enrichedAfter },
      });
    }
    return updated;
  }

  async remove(id: number, userId: number, currentUserId?: string, companyId?: string) {
    const before = await this.get(id);
    // Posted subledger history (or a party chosen on a draft voucher line) keeps the account.
    if (await accountingSchemaReady(this.prisma)) {
      const [x] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT EXISTS (SELECT 1 FROM "FI_PartyLedgerEntry" WHERE "currentAccountId" = ${id}) as posted,
               EXISTS (SELECT 1 FROM "GL_ReceiptItemParty" WHERE "currentAccountId" = ${id}) as draft`);
      if (x.posted || x.draft) {
        throw new ConflictException(`Current account ${before.currentAccountCode} has ${x.posted ? 'posted supplier/customer ledger entries' : 'draft GL voucher lines'} and cannot be deleted.`);
      }
    }
    await this.prisma.$executeRaw`
      UPDATE "FI_Account" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${id}
        AND "CompanyId" = ${(await currentLegacyCompany(this.prisma)).legacyCompanyId}
    `;
    if (currentUserId && companyId) {
      const enriched = await enrichDisplayRefs(before, this.displayResolvers());
      this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: '/legacy-erp/current-accounts-list',
        entityType: 'CurrentAccount', entityId: String(id), action: AUDIT_ACTIONS.DELETE,
        documentNo: before.currentAccountCode, before: { 'Current Account (FI_Account)': enriched },
      });
    }
    return { message: 'Deleted' };
  }
}
