// Users & Access Control → Approval Matrix (user decisions 2026-12-28). Per screen: approval required, self-approval
// (the existing ApprovalConfiguration row — General Settings' old page now points here) and the amount bands, each
// with its levels and the roles that approve each level. First screens: the ones already on the central approval
// engine — Purchase Orders, Subcontract Orders, Inventory Receipts (every type) and Bank Receipts.
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ApprovalConfigurationService } from './approval-configuration.service';
import { loadAllBands, loadBands, normaliseBands, saveBands } from './approval-matrix';
import { RECEIPT_TYPES } from '../legacy-erp/receipt-types.config';

const AUDIT_SCREEN = '/administration/users-roles';
const BANK_RECEIPTS = { screenKey: '/finance-erp/general-ledger/bank-receipts', screenName: 'Bank Receipts' };
/** The covered screens, keyed exactly as their services key their approvals (purchase-order / inventory-receipt / bank-receipt screenKeyFor). */
const COVERED: { screenKey: string; screenName: string }[] = [
  { screenKey: '/legacy-erp/purchase-orders-list', screenName: 'Purchase Orders' },
  { screenKey: '/legacy-erp/subcontract-orders-list', screenName: 'Subcontract Orders' },
  ...RECEIPT_TYPES.map((t) => ({ screenKey: t.receiptType === 2 ? '/legacy-erp/inventory-receipts-list' : `/legacy-erp/inventory-receipts-list?receiptType=${t.receiptType}`, screenName: t.label })),
  BANK_RECEIPTS,
];

/** Which screens the matrix covers (phase 1) and the group each is listed under. */
function groupOf(screenKey: string): string | null {
  if (screenKey.startsWith('/legacy-erp/purchase-orders-list')) return 'Purchase';
  if (screenKey.startsWith('/legacy-erp/subcontract-orders-list')) return 'Subcontract';
  if (screenKey.startsWith('/legacy-erp/inventory-receipts-list')) return 'Inventory Receipts';
  if (screenKey === BANK_RECEIPTS.screenKey) return 'Finance';
  return null;
}

@Injectable()
export class ApprovalMatrixService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ApprovalConfigurationService,
  ) {}

  private async screens() {
    const configs = await this.prisma.approvalConfiguration.findMany({ where: { screenKey: { in: COVERED.map((c) => c.screenKey) } } });
    const byKey = new Map(configs.map((c) => [c.screenKey, c]));
    return COVERED.map((s) => {
      const cfg = byKey.get(s.screenKey);
      return {
        screenKey: s.screenKey, screenName: s.screenName, group: groupOf(s.screenKey)!,
        approvalRequired: !!cfg && cfg.isActive && cfg.approvalRequired, selfApprovalAllowed: cfg?.selfApprovalAllowed ?? false, updatedAt: cfg?.updatedAt ?? null,
      };
    });
  }

  /** Every covered screen with its settings and bands, plus the roles that can be chosen as approvers. */
  async list() {
    const [screens, bands, roles, pending] = await Promise.all([
      this.screens(),
      loadAllBands(this.prisma),
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT id, name, "isSystem" FROM "Role" ORDER BY "isSystem" DESC, name`),
      this.prisma.$queryRaw<{ screenKey: string; n: number }[]>(Prisma.sql`
        SELECT "screenKey", count(*)::int AS n FROM "ApprovalRequest" WHERE status = 'pending_approval' GROUP BY 1`),
    ]);
    const pendingOf = new Map(pending.map((p) => [p.screenKey, p.n]));
    return {
      screens: screens.map((s) => ({ ...s, bands: bands.filter((b) => b.screenKey === s.screenKey), pending: pendingOf.get(s.screenKey) ?? 0 })),
      roles,
    };
  }

  async save(body: any, actor: { id: string; companyId?: string }) {
    const screenKey = String(body?.screenKey ?? '');
    const screen = (await this.screens()).find((s) => s.screenKey === screenKey);
    if (!screen) throw new BadRequestException('This screen is not on the Approval Matrix');
    const roles = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "Role"`);
    const bands = normaliseBands(screenKey, body?.bands ?? [], new Set(roles.map((r) => r.id)));
    const approvalRequired = !!body?.approvalRequired;
    if (bands.length && !approvalRequired) throw new BadRequestException('Turn on "Approval required" to use approval levels, or remove the levels');
    const before = { approvalRequired: screen.approvalRequired, selfApprovalAllowed: screen.selfApprovalAllowed, bands: await loadBands(this.prisma, screenKey) };
    await this.config.update(screenKey, { approvalRequired, isActive: true, selfApprovalAllowed: !!body?.selfApprovalAllowed }, actor.id, actor.companyId);
    await this.prisma.$transaction(async (tx) => saveBands(tx, screenKey, bands, actor.id));
    if (actor.companyId) {
      await this.audit.recordSafe({
        userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'ApprovalMatrix', entityId: screenKey, action: 'update',
        documentNo: screen.screenName,
        before: { approvalRequired: before.approvalRequired, selfApprovalAllowed: before.selfApprovalAllowed, bands: before.bands.length, levels: before.bands.map((b) => b.levels.length) },
        after: { approvalRequired, selfApprovalAllowed: !!body?.selfApprovalAllowed, bands: bands.length, levels: bands.map((b) => b.levels.length) },
      });
    }
    return (await this.list()).screens.find((s) => s.screenKey === screenKey);
  }
}
