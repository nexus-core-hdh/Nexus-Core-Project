import { BadRequestException, Body, Controller, Get, Injectable, Put } from '@nestjs/common';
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
}

@Injectable()
export class GlVatAccountService {
  constructor(private readonly prisma: PrismaService, private readonly lookup: LegacyMasterLookupService, private readonly audit: AuditService) {}

  /** The company's VAT accounts (nulls when not set). `client` lets a JV read them inside its transaction. */
  async get(client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<VatAccounts> {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const [r] = await client.$queryRaw<any[]>(Prisma.sql`
      SELECT s."inputVatAccountId", i."AccountCode" as "inputVatAccountCode", i."AccountName" as "inputVatAccountName",
        s."outputVatAccountId", o."AccountCode" as "outputVatAccountCode", o."AccountName" as "outputVatAccountName"
      FROM "GL_VatAccountSetting" s
      LEFT JOIN "GL_Account" i ON i."RecId" = s."inputVatAccountId" AND i."CompanyId" = ${cid}
      LEFT JOIN "GL_Account" o ON o."RecId" = s."outputVatAccountId" AND o."CompanyId" = ${cid}
      WHERE s."companyId" = ${cid}`);
    return {
      inputVatAccountId: r?.inputVatAccountId ?? null, inputVatAccountCode: r?.inputVatAccountCode ?? null, inputVatAccountName: r?.inputVatAccountName ?? null,
      outputVatAccountId: r?.outputVatAccountId ?? null, outputVatAccountCode: r?.outputVatAccountCode ?? null, outputVatAccountName: r?.outputVatAccountName ?? null,
    };
  }

  /** Sets either / both accounts (null clears one). Only keys present in `dto` change. */
  async update(dto: Record<string, any>, actor: { userId: number; auditUserId?: string; auditCompanyId?: string }) {
    dto = dto ?? {};
    const unknown = Object.keys(dto).filter((k) => k !== 'inputVatAccountId' && k !== 'outputVatAccountId');
    if (unknown.length) throw new BadRequestException(`Not a VAT account setting: ${unknown.join(', ')}`);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const before = await this.get();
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
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO "GL_VatAccountSetting" ("companyId", "inputVatAccountId", "outputVatAccountId", "createdBy", "updatedBy")
      VALUES (${cid}, ${next.inputVatAccountId}::int, ${next.outputVatAccountId}::int, ${actor.userId}, ${actor.userId})
      ON CONFLICT ("companyId") DO UPDATE SET "inputVatAccountId" = EXCLUDED."inputVatAccountId", "outputVatAccountId" = EXCLUDED."outputVatAccountId",
        "updatedAt" = now(), "updatedBy" = EXCLUDED."updatedBy"`);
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
