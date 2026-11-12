import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { GlReceiptService } from './gl-receipt.service';
import { PartyLedgerService, PartyRole } from './party-ledger.service';
import { assertAccountingSchema } from './accounting-schema';
import { amountDecimals, localToday } from './amount-precision';

// Financial Receipt → General Ledger posting (supplier payments / customer receipts).
//
// A Financial Receipt (FI_Receipt + FI_ReceiptItem lines) records debits / credits to current
// accounts. Until posted it is a DRAFT: it is NOT in the GL and NOT in the supplier/customer ledger.
//
// MAPPINGS — only verified ones are used, nothing is guessed:
//  - Party side: each line's current account's Supplier GL Account (role supplier) or Customer GL
//    Account (role customer) — the same mapping invoice JVs use. When a party has both accounts the
//    poster must say which role the line is (one party can be both supplier and customer).
//  - Cash / bank side: the legacy cash and bank masters (FI_Cash, FI_BankAccount) carry NO GL account
//    and the legacy integration table (GL_Integration) is empty and undocumented, so there is no
//    stored cash/bank → GL mapping. The poster names the cash / bank GL account for this posting
//    (counterAccountId); without it posting is refused.
//  - Allocation of payments to individual invoices: no allocation model exists — not done.
//
// GL voucher (generated, posted, same transaction): one line per Financial Receipt line on the
// party's control account with the line's own debit / credit, plus one cash/bank line for the net
// (Σ credit − Σ debit of the party lines; omitted when it is zero). One subledger entry per party
// line. FI_Receipt.GLReceiptId links the voucher and IsLocked = 1 makes the receipt read-only.
// Reversal: a mirrored voucher (GL_ReceiptReversal), mirrored subledger entries, the receipt
// unlinked and unlocked for correction — the same model as an invoice JV.

const SCREEN_KEY = '/legacy-erp/financial-receipts';

export interface FiPostingActor { userId: number; auditUserId?: string; auditCompanyId?: string }

@Injectable()
export class FiReceiptPostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly glReceipts: GlReceiptService,
    private readonly audit: AuditService,
    private readonly partyLedger: PartyLedgerService = new PartyLedgerService(prisma),
  ) {}

  private async lockHeader(tx: Prisma.TransactionClient, id: number, cid: number) {
    const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "ReceiptNo" as "receiptNo", to_char("ReceiptDate", 'YYYY-MM-DD') as "receiptDate", "DocumentNo" as "documentNo",
        "GLReceiptId"::int as "glReceiptId", COALESCE("IsLocked", 0) = 1 as "isLocked", COALESCE("IsCancelled", 0) = 1 as "isCancelled"
      FROM "FI_Receipt" WHERE "RecId" = ${id} AND "ReceiptType" = 1 AND COALESCE("IsDeleted", 0) = 0 AND "CompanyId" = ${cid} FOR UPDATE`);
    if (!h) throw new NotFoundException('Financial receipt not found');
    return h;
  }

  /**
   * Post: dto.counterAccountId = the cash / bank GL account; dto.roles = { [currentAccountId]:
   * 'supplier' | 'customer' } for parties that have both GL accounts. Every problem listed at once.
   */
  async post(id: number, dto: { counterAccountId?: unknown; roles?: Record<string, unknown> }, actor: FiPostingActor) {
    await assertAccountingSchema(this.prisma);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const decimals = await amountDecimals(this.prisma);
    const counterId = Number(dto?.counterAccountId) || null;
    const result = await this.prisma.$transaction(async (tx) => {
      const h = await this.lockHeader(tx, id, cid);
      if (h.glReceiptId || h.isLocked) throw new ConflictException(`Financial receipt ${h.receiptNo} is already posted.`);
      if (h.isCancelled) throw new ConflictException(`Financial receipt ${h.receiptNo} is cancelled.`);
      if (!h.receiptDate) throw new UnprocessableEntityException(`Financial receipt ${h.receiptNo} has no date.`);
      const lines = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT i."RecId"::int as id, i."CurrentAccountId"::int as "partyId", a."CurrentAccountCode" as code, a."CurrentAccountName" as name,
          (a."RecId" IS NOT NULL AND a."CompanyId" = ${cid} AND COALESCE(a."IsDeleted", 0) = 0) as "ownParty",
          a."SupplierGLAccountId"::int as sup, a."CustomerGLAccountId"::int as cus,
          COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit,
          (COALESCE(i."Debit", 0) <> round(COALESCE(i."Debit", 0), ${decimals}::int) OR COALESCE(i."Credit", 0) <> round(COALESCE(i."Credit", 0), ${decimals}::int)) as "tooPrecise",
          i."ForexId" as "forexId", i."DocumentNo" as "documentNo", i."Explanation" as explanation, to_char(i."TermDate", 'YYYY-MM-DD') as "termDate"
        FROM "FI_ReceiptItem" i LEFT JOIN "FI_Account" a ON a."RecId" = i."CurrentAccountId"
        WHERE i."CurrentAccountReceiptId" = ${id} AND COALESCE(i."IsDeleted", 0) = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
      const errors: string[] = [];
      if (!lines.length) errors.push('The receipt has no lines.');
      const roles = dto?.roles ?? {};
      const resolved: Array<{ line: any; role: PartyRole; account: number }> = [];
      lines.forEach((l, n) => {
        const where = `Line ${n + 1}${l.code ? ` (${l.code})` : ''}`;
        const d = Number(l.debit);
        const c = Number(l.credit);
        if (!l.partyId || !l.ownParty) { errors.push(`${where} has no current account of this company.`); return; }
        if (d === 0 && c === 0) errors.push(`${where} has no amount.`);
        if (d > 0 && c > 0) errors.push(`${where} has both a debit and a credit.`);
        if (l.tooPrecise) errors.push(`${where} has more than ${decimals} decimal places (the Amount precision).`);
        if (l.forexId != null) errors.push(`${where} is in a foreign currency — foreign-currency receipts can't be posted (no conversion rule is defined).`);
        const asked = roles[String(l.partyId)];
        let role: PartyRole | null = asked === 'supplier' || asked === 'customer' ? asked : null;
        if (asked != null && !role) errors.push(`${where}: role must be supplier or customer.`);
        if (!role) {
          if (l.sup && l.cus) { errors.push(`${where}: ${l.code} — ${l.name} has both a Supplier and a Customer GL Account — choose which role this line is.`); return; }
          role = l.sup ? 'supplier' : l.cus ? 'customer' : null;
        }
        const account = role === 'supplier' ? l.sup : role === 'customer' ? l.cus : null;
        if (!role || !account) { errors.push(`${where}: ${l.code} — ${l.name} has no ${role === 'customer' ? 'Customer' : role === 'supplier' ? 'Supplier' : 'Supplier or Customer'} GL Account. Set it on the Current Account card.`); return; }
        resolved.push({ line: l, role, account });
      });
      const sumUnits = (k: 'debit' | 'credit') => lines.reduce((s, l) => s + Math.round(Number(l[k]) * 10 ** decimals), 0);
      const netUnits = sumUnits('credit') - sumUnits('debit'); // > 0: cash/bank is debited (money in)
      if (netUnits !== 0 && !counterId) errors.push('Choose the cash / bank GL account this receipt posts to (no cash/bank → GL account mapping exists).');
      const accountIds = [...new Set([counterId, ...resolved.map((r) => r.account)].filter(Boolean))] as number[];
      const accounts = accountIds.length
        ? await tx.$queryRaw<any[]>(Prisma.sql`
            SELECT "RecId"::int as id, "AccountCode" as code, "AccountName" as name, COALESCE("InUse", 0) = 1 as active FROM "GL_Account"
            WHERE "RecId" IN (${Prisma.join(accountIds)}) AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`)
        : [];
      const byId = new Map(accounts.map((a) => [a.id, a]));
      for (const aid of accountIds) {
        const a = byId.get(aid);
        const role = aid === counterId ? 'the cash / bank account' : 'a party control account';
        if (!a) errors.push(`GL account #${aid} (${role}) doesn't exist in this company's Chart of Accounts.`);
        else if (!a.active) errors.push(`GL account ${a.code} — ${a.name} (${role}) is inactive.`);
      }
      if (counterId && resolved.some((r) => r.account === counterId)) {
        errors.push('The cash / bank account is also a party control account of this receipt — the amounts would cancel inside one account.');
      }
      if (errors.length) throw new UnprocessableEntityException({ message: `Financial receipt ${h.receiptNo} can't be posted:\n- ${errors.join('\n- ')}`, errors });

      const text = (units: number) => (units / 10 ** decimals).toFixed(decimals);
      const glLines = resolved.map((r) => ({
        accountId: r.account, costCenterId: null, explanation: `${r.line.code} - ${r.line.name}`.slice(0, 100), manufacturingOrderNo: null,
        documentNo: r.line.documentNo ?? h.receiptNo, debit: r.line.debit, credit: r.line.credit, snapshot: null,
      }));
      if (netUnits !== 0) {
        glLines.push({
          accountId: counterId!, costCenterId: null, explanation: `Financial Receipt ${h.receiptNo}`.slice(0, 100), manufacturingOrderNo: null,
          documentNo: h.receiptNo, debit: netUnits > 0 ? text(netUnits) : text(0), credit: netUnits < 0 ? text(-netUnits) : text(0), snapshot: null,
        });
      }
      const jv = await this.glReceipts.insertGenerated(tx, {
        receiptDate: h.receiptDate, documentNo: h.receiptNo, explanation: `Financial Receipt ${h.receiptNo}`,
      }, glLines, actor.userId);
      for (const [i, r] of resolved.entries()) {
        await this.partyLedger.insert(tx, {
          companyId: cid, currentAccountId: r.line.partyId, role: r.role, glReceiptId: jv.id, glReceiptItemId: jv.lineIds[i], glAccountId: r.account,
          entryDate: h.receiptDate, dueDate: r.line.termDate, debit: r.line.debit, credit: r.line.credit, sourceType: 'financial-receipt', sourceId: id,
          documentNo: r.line.documentNo ?? h.receiptNo, explanation: r.line.explanation ?? `Financial Receipt ${h.receiptNo}`, createdBy: actor.userId,
        });
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_Receipt" SET "GLReceiptId" = ${jv.id}, "IsLocked" = 1, "LockedAt" = now(), "LockedBy" = ${actor.userId}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${id}`);
      return { receiptNo: h.receiptNo as string, glReceiptId: jv.id, glReceiptNo: jv.receiptNo };
    }, { timeout: 20000 });
    this.record(actor, id, result.receiptNo, AUDIT_ACTIONS.POST, { journalVoucher: result.glReceiptNo });
    return result;
  }

  /** Reverse a posted receipt: mirrored voucher + subledger entries; the receipt is reopened. */
  async reverse(id: number, actor: FiPostingActor) {
    await assertAccountingSchema(this.prisma);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const result = await this.prisma.$transaction(async (tx) => {
      const h = await this.lockHeader(tx, id, cid);
      if (!h.glReceiptId) throw new ConflictException(`Financial receipt ${h.receiptNo} is not posted.`);
      const already = await this.partyLedger.reversalOf(tx, h.glReceiptId);
      if (already) throw new ConflictException(`Its voucher has already been reversed by ${already.receiptNo}.`);
      const lines = await this.glReceipts.linesForReversal(tx, h.glReceiptId);
      if (!lines.length) throw new ConflictException('The posted voucher has no lines to reverse.');
      const date = localToday();
      const rev = await this.glReceipts.insertGenerated(tx, {
        receiptDate: date, documentNo: h.receiptNo, explanation: `Reversal of Financial Receipt ${h.receiptNo}`,
      }, lines.map((l: any) => ({ ...l, debit: String(l.credit), credit: String(l.debit) })), actor.userId);
      await this.partyLedger.recordReversal(tx, cid, h.glReceiptId, rev.id, 'financial-receipt', actor.userId);
      await this.partyLedger.mirrorReversal(tx, {
        companyId: cid, originalGlReceiptId: h.glReceiptId, reversalGlReceiptId: rev.id, reversalLineIds: rev.lineIds,
        sourceType: 'financial-receipt-reversal', entryDate: date, userId: actor.userId,
      });
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_Receipt" SET "GLReceiptId" = NULL, "IsLocked" = 0, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId} WHERE "RecId" = ${id}`);
      return { receiptNo: h.receiptNo as string, reversal: { id: rev.id, receiptNo: rev.receiptNo } };
    }, { timeout: 20000 });
    this.record(actor, id, result.receiptNo, AUDIT_ACTIONS.CANCEL, { reversingVoucher: result.reversal.receiptNo });
    return result;
  }

  private record(actor: FiPostingActor, id: number, receiptNo: string, action: string, after: Record<string, unknown>) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: SCREEN_KEY,
      entityType: 'FiReceipt', entityId: String(id), action: action as any, documentNo: receiptNo, after,
    });
  }
}

export const assertFiReceiptEditable = async (db: Prisma.TransactionClient, id: number) => {
  const [h] = await db.$queryRaw<any[]>(Prisma.sql`
    SELECT "ReceiptNo" as "receiptNo", "GLReceiptId" as "glReceiptId", COALESCE("IsLocked", 0) = 1 as "isLocked"
    FROM "FI_Receipt" WHERE "RecId" = ${id} FOR UPDATE`);
  if (!h) throw new NotFoundException('Financial receipt not found');
  if (h.glReceiptId != null || h.isLocked) {
    throw new ConflictException(`Financial receipt ${h.receiptNo} is posted and cannot be changed — reverse it first.`);
  }
};
