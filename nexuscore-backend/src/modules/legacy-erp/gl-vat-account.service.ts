import { BadRequestException, Body, Controller, Get, Injectable, Put, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';

// VAT accounts (GL_VatAccountSetting, migration 20261113000000): which GL account of the company
// receives INPUT VAT (purchase invoices and their returns) and OUTPUT VAT (sales invoices and their
// returns) when an invoice's Journal Voucher is created (invoice-journal.service.ts). One row per
// legacy company; set by an accountant on the Chart of Accounts screen. Nothing is defaulted or
// inferred from account names: while the account a JV needs is not set, a VAT invoice's JV is refused.
// A newly chosen account must be an ACTIVE GL account of the caller's company (the 'gl-account'
// lookup is active-only and company-scoped); the JV re-checks it when it posts.

export interface VatAccounts {
  inputVatAccountId: number | null; inputVatAccountCode: string | null; inputVatAccountName: string | null;
  outputVatAccountId: number | null; outputVatAccountCode: string | null; outputVatAccountName: string | null;
  /** Company default VAT % for NEW manually entered lines (exact decimal text), null = none. */
  defaultVatRate: string | null;
  /** 0 = Exclusive, 1 = Inclusive; null = none (a new line starts Exclusive, as before). */
  defaultVatMode: 0 | 1 | null;
  /** False while the staged migration 20261115000000_vat_defaults isn't applied (defaults can't be set). */
  defaultsAvailable: boolean;
}

// The two default columns come from a STAGED migration (prisma/staged-migrations/20261115000000_vat_defaults);
// until it is applied they are neither read nor written. Cached per process (re-checked every 30 s
// until present).
let defaultsCache: { ready: boolean; at: number } | null = null;
export async function vatDefaultsReady(db: { $queryRaw: <T = unknown>(q: Prisma.Sql) => Promise<T> }): Promise<boolean> {
  if (defaultsCache && (defaultsCache.ready || Date.now() - defaultsCache.at < 30_000)) return defaultsCache.ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int as n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'GL_VatAccountSetting' AND column_name IN ('defaultVatRate', 'defaultVatMode')`);
  defaultsCache = { ready: (rows[0]?.n ?? 0) === 2, at: Date.now() };
  return defaultsCache.ready;
}
/** Tests only. */
export const resetVatDefaultsCache = () => { defaultsCache = null; };

const RATE_RE = /^\d{1,3}(\.\d{1,8})?$/;

@Injectable()
export class GlVatAccountService {
  constructor(private readonly prisma: PrismaService, private readonly lookup: LegacyMasterLookupService, private readonly audit: AuditService) {}

  /** The company's VAT accounts (nulls when not set). `client` lets a JV read them inside its transaction. */
  async get(client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<VatAccounts> {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const defaultsAvailable = await vatDefaultsReady(client);
    const defaults = defaultsAvailable
      ? Prisma.sql`, s."defaultVatRate"::text as "defaultVatRate", s."defaultVatMode"::int as "defaultVatMode"`
      : Prisma.empty;
    const [r] = await client.$queryRaw<any[]>(Prisma.sql`
      SELECT s."inputVatAccountId", i."AccountCode" as "inputVatAccountCode", i."AccountName" as "inputVatAccountName",
        s."outputVatAccountId", o."AccountCode" as "outputVatAccountCode", o."AccountName" as "outputVatAccountName" ${defaults}
      FROM "GL_VatAccountSetting" s
      LEFT JOIN "GL_Account" i ON i."RecId" = s."inputVatAccountId" AND i."CompanyId" = ${cid}
      LEFT JOIN "GL_Account" o ON o."RecId" = s."outputVatAccountId" AND o."CompanyId" = ${cid}
      WHERE s."companyId" = ${cid}`);
    return {
      inputVatAccountId: r?.inputVatAccountId ?? null, inputVatAccountCode: r?.inputVatAccountCode ?? null, inputVatAccountName: r?.inputVatAccountName ?? null,
      outputVatAccountId: r?.outputVatAccountId ?? null, outputVatAccountCode: r?.outputVatAccountCode ?? null, outputVatAccountName: r?.outputVatAccountName ?? null,
      // Exact text without trailing zeros ("18.00000000" → "18").
      defaultVatRate: r?.defaultVatRate == null ? null : String(Number(r.defaultVatRate)),
      defaultVatMode: r?.defaultVatMode === 0 || r?.defaultVatMode === 1 ? r.defaultVatMode : null,
      defaultsAvailable,
    };
  }

  /** Validated default VAT % (null clears): a plain decimal 0–100 with at most 8 decimals. */
  private parseRate(v: unknown): string | null {
    if (v === null || v === '') return null;
    const s = String(v).trim();
    if (!RATE_RE.test(s) || Number(s) > 100) throw new BadRequestException('Default VAT % must be a number from 0 to 100 (at most 8 decimals)');
    return s;
  }

  /** Validated default VAT mode (null clears): 0 = Exclusive, 1 = Inclusive. */
  private parseMode(v: unknown): 0 | 1 | null {
    if (v === null || v === '') return null;
    if (v === 0 || v === 1 || v === '0' || v === '1') return Number(v) as 0 | 1;
    if (v === 'exclusive' || v === 'Exclusive') return 0;
    if (v === 'inclusive' || v === 'Inclusive') return 1;
    throw new BadRequestException('Default VAT mode must be Exclusive (0) or Inclusive (1)');
  }

  /**
   * Sets the accounts and / or the company defaults (null clears one). Only keys present in `dto`
   * change; the others keep their values (setting a default never touches the account mapping and
   * vice versa). The defaults apply to NEW manually entered lines only — never to saved lines.
   */
  async update(dto: Record<string, any>, actor: { userId: number; auditUserId?: string; auditCompanyId?: string }) {
    dto = dto ?? {};
    const KEYS = ['inputVatAccountId', 'outputVatAccountId', 'defaultVatRate', 'defaultVatMode'];
    const unknown = Object.keys(dto).filter((k) => !KEYS.includes(k));
    if (unknown.length) throw new BadRequestException(`Not a VAT account setting: ${unknown.join(', ')}`);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const before = await this.get();
    const touchesDefaults = dto.defaultVatRate !== undefined || dto.defaultVatMode !== undefined;
    if (touchesDefaults && !before.defaultsAvailable) {
      throw new ServiceUnavailableException('Default VAT settings are not installed in this database yet (staged migration 20261115000000_vat_defaults). An administrator must apply it first.');
    }
    const defaults = {
      rate: dto.defaultVatRate !== undefined ? this.parseRate(dto.defaultVatRate) : before.defaultVatRate,
      mode: dto.defaultVatMode !== undefined ? this.parseMode(dto.defaultVatMode) : before.defaultVatMode,
    };
    const next = { inputVatAccountId: before.inputVatAccountId, outputVatAccountId: before.outputVatAccountId };
    for (const key of ['inputVatAccountId', 'outputVatAccountId'] as const) {
      if (dto[key] === undefined) continue;
      const v = dto[key];
      if (v === null || v === '') { next[key] = null; continue; }
      const id = Number(v);
      const label = key === 'inputVatAccountId' ? 'Input VAT Account' : 'Output VAT Account';
      if (id !== before[key] && (!Number.isInteger(id) || !(await this.lookup.getById('gl-account', id)))) {
        throw new BadRequestException(`${label} must be an active account in this company's Chart of Accounts`);
      }
      next[key] = id;
    }
    if (before.defaultsAvailable) {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "GL_VatAccountSetting" ("companyId", "inputVatAccountId", "outputVatAccountId", "defaultVatRate", "defaultVatMode", "createdBy", "updatedBy")
        VALUES (${cid}, ${next.inputVatAccountId}::int, ${next.outputVatAccountId}::int, ${defaults.rate}::numeric, ${defaults.mode}::smallint, ${actor.userId}, ${actor.userId})
        ON CONFLICT ("companyId") DO UPDATE SET "inputVatAccountId" = EXCLUDED."inputVatAccountId", "outputVatAccountId" = EXCLUDED."outputVatAccountId",
          "defaultVatRate" = EXCLUDED."defaultVatRate", "defaultVatMode" = EXCLUDED."defaultVatMode",
          "updatedAt" = now(), "updatedBy" = EXCLUDED."updatedBy"`);
    } else {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "GL_VatAccountSetting" ("companyId", "inputVatAccountId", "outputVatAccountId", "createdBy", "updatedBy")
        VALUES (${cid}, ${next.inputVatAccountId}::int, ${next.outputVatAccountId}::int, ${actor.userId}, ${actor.userId})
        ON CONFLICT ("companyId") DO UPDATE SET "inputVatAccountId" = EXCLUDED."inputVatAccountId", "outputVatAccountId" = EXCLUDED."outputVatAccountId",
          "updatedAt" = now(), "updatedBy" = EXCLUDED."updatedBy"`);
    }
    const after = await this.get();
    if (actor.auditUserId && actor.auditCompanyId) {
      void this.audit.recordSafe({
        userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: '/finance-erp/general-ledger/chart-of-accounts',
        entityType: 'GL_VatAccountSetting', entityId: String(cid), action: AUDIT_ACTIONS.UPDATE, documentNo: 'VAT Accounts',
        before: { 'VAT Accounts': before }, after: { 'VAT Accounts': after },
      });
    }
    return after;
  }
}

// Same 'master-data' permission module as the Chart of Accounts (gl-account.controller.ts): reading
// needs sign-in; PUT needs master-data:update.
@ApiTags('Legacy ERP - Chart of Accounts')
@PermissionModule('master-data', 'Master data')
@Controller('legacy-erp/gl-vat-accounts')
export class GlVatAccountController {
  constructor(private readonly svc: GlVatAccountService) {}

  @Get() get() {
    return this.svc.get();
  }

  @Put() update(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.update(dto, { userId: Number(userId) || 1, auditUserId: userId, auditCompanyId: companyId });
  }
}
