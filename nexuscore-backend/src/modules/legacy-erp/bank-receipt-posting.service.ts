import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { GlReceiptService } from './gl-receipt.service';
import { PartyLedgerService } from './party-ledger.service';
import { assertAccountingSchema } from './accounting-schema';
import { amountDecimals, localToday } from './amount-precision';
import { getBankReceiptType } from './bank-receipt-types.config';

// Bank Receipt → General Ledger posting. Approval (bank-receipt.service.ts) and posting are separate,
// explicit operations: only an APPROVED receipt can be posted.
//
// RULES — each one confirmed by the business (2026-11-17) or taken from legacy evidence; nothing guessed:
//  - Direction: a bank receipt line's Debit / Credit are the BANK ACCOUNT's own debit / credit. Legacy
//    evidence: trigger FI_BankReceiptItemInsert passes the line's Debit / Credit unchanged to
//    EditBankAccountTotal for the line's BankAccountId, with no sign change per receipt type (legacy
//    schema, CreativeApparel_20260203 export).
//  - Only receipt types listed in BANK_RECEIPT_POSTING are posted; every other type is refused until its
//    accounting rule is verified separately. Type 4 (Bank Payment, credit-only lines):
//      Dr the opposite-side account / Cr the bank-side account, for the line's Credit amount.
//  - Bank side: the line's bank account's Integration row (FI_BankAccountIA) of Account Type 1
//    (CHS-Current Account): exactly one live row, In Use, whose GL account is this company's, active and
//    not deleted. Its Cost Center goes on the bank-side GL line.
//  - Opposite side, never both: the line's current account → its Supplier GL Account (and a supplier
//    subledger entry); otherwise the line's own GL account (no subledger entry); neither → refused.
//    With both chosen, the current account wins and the GL account is reported as NOT used (a warning).
//    The line's Cost Center goes on the opposite-side GL line. Same account on both sides → refused.
//  - Amounts are posted in the base currency as stored; a line carrying foreign-currency amounts is
//    refused (no conversion rule is defined) — the same rule as Financial Receipt posting.
// Voucher (generated + posted in ONE transaction, after a row lock on the receipt): per receipt line, the
// opposite-side line then the bank-side line, so every pair balances. FI_BankReceipt.GLReceiptId links
// the voucher and IsLocked = 1, set only after the voucher exists. Reversal: the existing model (mirrored
// voucher recorded in GL_ReceiptReversal, mirrored subledger entries); the receipt goes back to
// approved and unposted.

/** Receipt type → how it posts. Type 4 only (business decision 2026-11-17). */
export const BANK_RECEIPT_POSTING: Record<number, { bankAccountTypeNo: number; bankAccountTypeLabel: string; role: 'supplier' }> = {
  4: { bankAccountTypeNo: 1, bankAccountTypeLabel: 'CHS-Current Account', role: 'supplier' },
};

const SCREEN_KEY = '/finance-erp/general-ledger/bank-receipts';
const PARTY_SOURCE = 'bank-receipt';
const STAGED_MIGRATION = '20261117000000_bank_receipt_party_ledger_source';

export interface BankPostingActor { userId: number; auditUserId?: string; auditCompanyId?: string }

export interface BankPostingLine {
  receiptLine: number;
  side: 'opposite' | 'bank';
  accountId: number;
  accountCode: string;
  accountName: string;
  costCenterId: number | null;
  debit: string;
  credit: string;
  partyId: number | null;
}

export interface BankPostingPlan {
  receiptNo: string;
  receiptType: number;
  postable: boolean;
  errors: string[];
  warnings: string[];
  lines: BankPostingLine[];
  totalDebit: string;
  totalCredit: string;
}

type Db = Prisma.TransactionClient | PrismaService;

/** Whether the subledger accepts 'bank-receipt' entries (staged migration applied). */
export async function bankReceiptLedgerReady(db: Db): Promise<boolean> {
  const rows = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_source_check'
      AND pg_get_constraintdef(oid) LIKE '%bank-receipt-reversal%') as ok`);
  return !!rows[0]?.ok;
}

@Injectable()
export class BankReceiptPostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly glReceipts: GlReceiptService,
    private readonly audit: AuditService,
    private readonly partyLedger: PartyLedgerService = new PartyLedgerService(prisma),
  ) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }

  private async header(db: Db, id: number, cid: number, lock: boolean) {
    const [h] = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "ReceiptNo" as "receiptNo", "ReceiptType"::int as "receiptType", to_char("ReceiptDate", 'YYYY-MM-DD') as "receiptDate",
        "GLReceiptId"::int as "glReceiptId", COALESCE("IsApproved", 0) = 1 as "isApproved", COALESCE("IsLocked", 0) = 1 as "isLocked",
        COALESCE("IsClosed", 0) = 1 as "isClosed", COALESCE("IsCancelled", 0) = 1 as "isCancelled"
      FROM "FI_BankReceipt" WHERE "RecId" = ${id} AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0 ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
    if (!h) throw new NotFoundException('Bank receipt not found');
    return h;
  }

  /**
   * Resolves every account and amount of the voucher WITHOUT writing anything: the preview the screen
   * shows before posting, and the exact plan post() writes. Every problem is listed at once.
   */
  private async plan(db: Db, h: any, cid: number): Promise<BankPostingPlan> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const decimals = await amountDecimals(this.prisma);
    const rule = BANK_RECEIPT_POSTING[Number(h.receiptType)];
    const empty = (): BankPostingPlan => ({ receiptNo: h.receiptNo, receiptType: Number(h.receiptType), postable: false, errors, warnings, lines: [], totalDebit: '0', totalCredit: '0' });
    if (!rule) {
      const label = getBankReceiptType(Number(h.receiptType))?.label ?? `type ${h.receiptType}`;
      errors.push(`Posting is not configured for ${h.receiptType}-${label}: only 4-Bank Payment can be posted until this type's accounting rule is verified.`);
      return empty();
    }
    if (!h.receiptDate) errors.push(`Bank receipt ${h.receiptNo} has no date.`);

    const lines = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT i."RecId"::int as id, i."BankAccountId"::int as "bankAccountId", ba."AccountCode" as "bankAccountCode",
        (ba."RecId" IS NOT NULL AND b."CompanyId" = ${cid} AND COALESCE(ba."IsDeleted", 0) = 0) as "ownBankAccount",
        i."CurrentAccountId"::int as "partyId", a."CurrentAccountCode" as "partyCode", a."CurrentAccountName" as "partyName",
        (a."RecId" IS NOT NULL AND a."CompanyId" = ${cid} AND COALESCE(a."IsDeleted", 0) = 0) as "ownParty", a."SupplierGLAccountId"::int as "supplierGl",
        i."GLAccountId"::int as "glAccountId", i."CostCenterId"::int as "costCenterId",
        COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit,
        (COALESCE(i."ForexDebit", 0) <> 0 OR COALESCE(i."ForexCredit", 0) <> 0) as "hasForex",
        (COALESCE(i."Debit", 0) <> round(COALESCE(i."Debit", 0), ${decimals}::int) OR COALESCE(i."Credit", 0) <> round(COALESCE(i."Credit", 0), ${decimals}::int)) as "tooPrecise",
        i."DocumentNo" as "documentNo", i."Explanation" as explanation, to_char(i."TermDate", 'YYYY-MM-DD') as "termDate"
      FROM "FI_BankReceiptItem" i
      LEFT JOIN "FI_BankAccount" ba ON ba."RecId" = i."BankAccountId"
      LEFT JOIN "FI_Bank" b ON b."RecId" = ba."BankId"
      LEFT JOIN "FI_Account" a ON a."RecId" = i."CurrentAccountId"
      WHERE i."BankReceiptId" = ${h.id} AND COALESCE(i."IsDeleted", 0) = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
    if (!lines.length) errors.push('The receipt has no lines.');

    // Bank side: each bank account's Integration rows of the rule's Account Type.
    const bankIds = [...new Set(lines.map((l) => l.bankAccountId).filter((v) => v != null))] as number[];
    const ia = bankIds.length
      ? await db.$queryRaw<any[]>(Prisma.sql`
          SELECT "BankAccountId"::int as "bankAccountId", "GLAccountId"::int as "glAccountId", "CostCenterId"::int as "costCenterId", COALESCE("InUse", 0) = 1 as "inUse"
          FROM "FI_BankAccountIA" WHERE "BankAccountId" IN (${Prisma.join(bankIds)}) AND "TypeNo" = ${rule.bankAccountTypeNo} AND COALESCE("IsDeleted", 0) = 0`)
      : [];
    const bankGl = new Map<number, { glAccountId: number; costCenterId: number | null }>();
    const typeName = `${rule.bankAccountTypeLabel} Integration`;
    for (const bankId of bankIds) {
      const code = lines.find((l) => l.bankAccountId === bankId)?.bankAccountCode ?? `#${bankId}`;
      const rows = ia.filter((r) => r.bankAccountId === bankId);
      if (!rows.length) errors.push(`Bank account ${code} has no ${typeName} mapping. Set it on the Bank Account card's Integration tab.`);
      else if (rows.length > 1) errors.push(`Bank account ${code} has ${rows.length} ${typeName} rows — it must have exactly one.`);
      else if (!rows[0].inUse) errors.push(`Bank account ${code}'s ${typeName} mapping is not In Use.`);
      else if (!rows[0].glAccountId) errors.push(`Bank account ${code}'s ${typeName} mapping has no GL account.`);
      else bankGl.set(bankId, { glAccountId: rows[0].glAccountId, costCenterId: rows[0].costCenterId });
    }

    // Opposite side, per line.
    type Resolved = { line: any; n: number; bank: { glAccountId: number; costCenterId: number | null }; opposite: number; partyId: number | null; amount: string };
    const resolved: Resolved[] = [];
    lines.forEach((l, i) => {
      const n = i + 1;
      const where = `Line ${n}`;
      const d = Number(l.debit);
      const c = Number(l.credit);
      if (d !== 0) errors.push(`${where} has a Debit amount — a Bank Payment line is credit-only.`);
      if (c <= 0) errors.push(`${where} has no Credit amount.`);
      if (l.tooPrecise) errors.push(`${where} has more than ${decimals} decimal places (the Amount precision).`);
      if (l.hasForex) errors.push(`${where} has foreign-currency amounts — they can't be posted (no conversion rule is defined).`);
      if (l.bankAccountId == null || !l.ownBankAccount) { errors.push(`${where} has no bank account of this company.`); return; }
      const bank = bankGl.get(l.bankAccountId);
      let opposite: number | null = null;
      let partyId: number | null = null;
      if (l.partyId != null) {
        if (!l.ownParty) { errors.push(`${where}: its current account isn't one of this company's.`); return; }
        if (!l.supplierGl) { errors.push(`${where}: ${l.partyCode} — ${l.partyName} has no Supplier GL Account. Set it on the Current Account card.`); return; }
        opposite = l.supplierGl;
        partyId = l.partyId;
        if (l.glAccountId != null) {
          warnings.push(`Line ${n}: the line's GL Account will NOT be used — a current account is selected, so the line posts to ${l.partyCode}'s Supplier GL Account.`);
        }
      } else if (l.glAccountId != null) {
        opposite = l.glAccountId;
      } else {
        errors.push(`${where} has neither a Current Account nor a GL Account to post against.`);
        return;
      }
      if (bank && opposite != null) resolved.push({ line: l, n, bank, opposite, partyId, amount: l.credit });
    });

    // Every GL account used: this company's, active, not deleted; never the same account on both sides.
    const accountIds = [...new Set(resolved.flatMap((r) => [r.bank.glAccountId, r.opposite]))];
    const accounts = accountIds.length
      ? await db.$queryRaw<any[]>(Prisma.sql`
          SELECT "RecId"::int as id, "AccountCode" as code, "AccountName" as name, COALESCE("InUse", 0) = 1 as active
          FROM "GL_Account" WHERE "RecId" IN (${Prisma.join(accountIds)}) AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`)
      : [];
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const reported = new Set<number>();
    for (const r of resolved) {
      for (const [aid, role] of [[r.bank.glAccountId, 'bank-side'], [r.opposite, 'opposite-side']] as const) {
        if (reported.has(aid)) continue;
        const a = byId.get(aid);
        if (!a) { errors.push(`Line ${r.n}: GL account #${aid} (${role}) doesn't exist in this company's Chart of Accounts.`); reported.add(aid); }
        else if (!a.active) { errors.push(`Line ${r.n}: GL account ${a.code} — ${a.name} (${role}) is inactive.`); reported.add(aid); }
      }
      if (r.bank.glAccountId === r.opposite) {
        const a = byId.get(r.opposite);
        errors.push(`Line ${r.n}: the opposite-side account ${a ? `${a.code} — ${a.name}` : `#${r.opposite}`} is the bank account's own GL account — the amounts would cancel inside one account.`);
      }
    }
    if (resolved.some((r) => r.partyId != null) && !(await bankReceiptLedgerReady(db))) {
      errors.push(`A line posts through a current account, which needs a supplier subledger entry — the database doesn't accept Bank Receipt subledger entries yet (migration ${STAGED_MIGRATION} is awaiting approval).`);
    }

    const glLines: BankPostingLine[] = [];
    for (const r of resolved) {
      const opp = byId.get(r.opposite);
      const bank = byId.get(r.bank.glAccountId);
      glLines.push({ receiptLine: r.n, side: 'opposite', accountId: r.opposite, accountCode: opp?.code ?? '', accountName: opp?.name ?? '', costCenterId: r.line.costCenterId ?? null, debit: r.amount, credit: '0', partyId: r.partyId });
      glLines.push({ receiptLine: r.n, side: 'bank', accountId: r.bank.glAccountId, accountCode: bank?.code ?? '', accountName: bank?.name ?? '', costCenterId: r.bank.costCenterId ?? null, debit: '0', credit: r.amount, partyId: null });
    }
    const units = (s: string) => Math.round(Number(s) * 10 ** decimals);
    const debit = glLines.reduce((s, l) => s + units(l.debit), 0);
    const credit = glLines.reduce((s, l) => s + units(l.credit), 0);
    if (!errors.length && (debit !== credit || debit === 0)) errors.push('The voucher would not balance.');
    const text = (u: number) => (u / 10 ** decimals).toFixed(decimals);
    return {
      receiptNo: h.receiptNo, receiptType: Number(h.receiptType), postable: errors.length === 0, errors, warnings,
      lines: errors.length ? [] : glLines, totalDebit: text(debit), totalCredit: text(credit),
    };
  }

  /** The voucher posting would create, with every error / warning — reads only. */
  async preview(id: number): Promise<BankPostingPlan & { status: 'posted' | 'approved' | 'unapproved' | 'closed' }> {
    const cid = await this.cid();
    const h = await this.header(this.prisma, id, cid, false);
    const p = await this.plan(this.prisma, h, cid);
    if (h.glReceiptId || h.isLocked) return { ...p, postable: false, errors: [`Bank receipt ${h.receiptNo} is already posted.`, ...p.errors], status: 'posted' };
    if (h.isCancelled || h.isClosed) return { ...p, postable: false, errors: [`Bank receipt ${h.receiptNo} is ${h.isCancelled ? 'cancelled' : 'closed'}.`, ...p.errors], status: 'closed' };
    if (!h.isApproved) return { ...p, postable: false, errors: [`Bank receipt ${h.receiptNo} must be approved before it can be posted.`, ...p.errors], status: 'unapproved' };
    return { ...p, status: 'approved' };
  }

  async post(id: number, actor: BankPostingActor) {
    await assertAccountingSchema(this.prisma);
    const cid = await this.cid();
    const result = await this.prisma.$transaction(async (tx) => {
      const h = await this.header(tx, id, cid, true); // row lock: a concurrent post waits here, then sees the link
      if (h.glReceiptId || h.isLocked) throw new ConflictException(`Bank receipt ${h.receiptNo} is already posted.`);
      if (h.isCancelled || h.isClosed) throw new ConflictException(`Bank receipt ${h.receiptNo} is ${h.isCancelled ? 'cancelled' : 'closed'}.`);
      if (!h.isApproved) throw new ConflictException(`Bank receipt ${h.receiptNo} must be approved before it can be posted.`);
      const p = await this.plan(tx, h, cid);
      if (!p.postable) throw new UnprocessableEntityException({ message: `Bank receipt ${h.receiptNo} can't be posted:\n- ${p.errors.join('\n- ')}`, errors: p.errors });

      const lineRows = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT i."DocumentNo" as "documentNo", i."Explanation" as explanation, to_char(i."TermDate", 'YYYY-MM-DD') as "termDate",
          a."CurrentAccountCode" as "partyCode", a."CurrentAccountName" as "partyName"
        FROM "FI_BankReceiptItem" i LEFT JOIN "FI_Account" a ON a."RecId" = i."CurrentAccountId"
        WHERE i."BankReceiptId" = ${id} AND COALESCE(i."IsDeleted", 0) = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
      const label = `Bank Payment ${h.receiptNo}`;
      const jv = await this.glReceipts.insertGenerated(tx, { receiptDate: h.receiptDate, documentNo: h.receiptNo, explanation: label },
        p.lines.map((l) => {
          const src = lineRows[l.receiptLine - 1] ?? {};
          const explanation = l.side === 'opposite' && src.partyCode ? `${src.partyCode} - ${src.partyName}` : (src.explanation ?? label);
          return { accountId: l.accountId, costCenterId: l.costCenterId, explanation: String(explanation).slice(0, 100), manufacturingOrderNo: null,
            documentNo: src.documentNo ?? h.receiptNo, debit: l.debit, credit: l.credit, snapshot: null };
        }), actor.userId);
      for (const [i, l] of p.lines.entries()) {
        if (l.side !== 'opposite' || l.partyId == null) continue; // direct GL account: no subledger entry
        const src = lineRows[l.receiptLine - 1] ?? {};
        await this.partyLedger.insert(tx, {
          companyId: cid, currentAccountId: l.partyId, role: 'supplier', glReceiptId: jv.id, glReceiptItemId: jv.lineIds[i], glAccountId: l.accountId,
          entryDate: h.receiptDate, dueDate: src.termDate ?? null, debit: l.debit, credit: l.credit, sourceType: PARTY_SOURCE, sourceId: id,
          documentNo: src.documentNo ?? h.receiptNo, explanation: src.explanation ?? label, createdBy: actor.userId,
        });
      }
      // Only now, with the voucher written: link it and lock the receipt.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceipt" SET "GLReceiptId" = ${jv.id}, "IsLocked" = 1, "LockedAt" = now(), "LockedBy" = ${actor.userId}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${id}`);
      return { receiptNo: h.receiptNo as string, glReceiptId: jv.id, glReceiptNo: jv.receiptNo, warnings: p.warnings };
    }, { timeout: 20000 });
    this.record(actor, id, result.receiptNo, AUDIT_ACTIONS.POST, { journalVoucher: result.glReceiptNo });
    return result;
  }

  /** Reverse a posted receipt: mirrored voucher + subledger entries; the receipt stays approved, unposted. */
  async reverse(id: number, actor: BankPostingActor) {
    await assertAccountingSchema(this.prisma);
    const cid = await this.cid();
    const result = await this.prisma.$transaction(async (tx) => {
      const h = await this.header(tx, id, cid, true);
      if (!h.glReceiptId) throw new ConflictException(`Bank receipt ${h.receiptNo} is not posted.`);
      const already = await this.partyLedger.reversalOf(tx, h.glReceiptId);
      if (already) throw new ConflictException(`Its voucher has already been reversed by ${already.receiptNo}.`);
      const lines = await this.glReceipts.linesForReversal(tx, h.glReceiptId);
      if (!lines.length) throw new ConflictException('The posted voucher has no lines to reverse.');
      const date = localToday();
      const rev = await this.glReceipts.insertGenerated(tx, {
        receiptDate: date, documentNo: h.receiptNo, explanation: `Reversal of Bank Payment ${h.receiptNo}`,
      }, lines.map((l: any) => ({ ...l, debit: String(l.credit), credit: String(l.debit) })), actor.userId);
      await this.partyLedger.recordReversal(tx, cid, h.glReceiptId, rev.id, PARTY_SOURCE, actor.userId);
      await this.partyLedger.mirrorReversal(tx, {
        companyId: cid, originalGlReceiptId: h.glReceiptId, reversalGlReceiptId: rev.id, reversalLineIds: rev.lineIds,
        sourceType: 'bank-receipt-reversal', entryDate: date, userId: actor.userId,
      });
      await tx.$executeRaw(Prisma.sql`
        UPDATE "FI_BankReceipt" SET "GLReceiptId" = NULL, "IsLocked" = 0, "LockedAt" = NULL, "LockedBy" = NULL, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${id}`);
      return { receiptNo: h.receiptNo as string, reversal: { id: rev.id, receiptNo: rev.receiptNo } };
    }, { timeout: 20000 });
    this.record(actor, id, result.receiptNo, AUDIT_ACTIONS.CANCEL, { reversingVoucher: result.reversal.receiptNo });
    return result;
  }

  private record(actor: BankPostingActor, id: number, receiptNo: string, action: string, after: Record<string, unknown>) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: SCREEN_KEY,
      entityType: 'BankReceipt', entityId: String(id), action: action as any, documentNo: receiptNo, after,
    });
  }
}
