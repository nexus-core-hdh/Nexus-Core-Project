import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { accountingSchemaReady, ACCOUNTING_SCHEMA_MISSING } from './accounting-schema';
import { GlBalanceService, isoDateOrNull, voucherStatusCte } from './gl-balance.service';

// Accounting reconciliation (read-only). Each check reports ok / fail / warning / not-supported
// with the records behind it — a failure is shown, never adjusted away. Company-scoped throughout.
//  1 posted GL debits = posted GL credits (period and all-time)
//  2 every locked voucher balances (a locked, unbalanced voucher is an "exception" and isn't counted)
//  3 subledger ↔ GL control accounts: for every GL account that carries party entries, the posted GL
//    net equals the subledger net; and posted lines on a Current Account's Supplier/Customer GL
//    Account that have no party entry (history posted before the subledger, or self-cancelling
//    vouchers) are listed — they need an approved backfill or a correction.
//  4 payment allocations — no allocation model exists: not supported
//  5 reversals net to zero per account, and every party entry of a reversed voucher is mirrored
//  6 duplicates: one voucher linked from several documents; more than one live JV per invoice
//  7 company isolation: entries / lines whose company differs from their voucher's
//  8 periods: no fiscal-period configuration exists — balances are by voucher date

export type Status = 'ok' | 'fail' | 'warning' | 'not-supported' | 'unavailable';
export interface Check { key: string; label: string; status: Status; detail: string; items?: any[] }

@Injectable()
export class AccountingReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly glBalances: GlBalanceService,
  ) {}

  async run(q: { from?: string | null; to?: string | null } = {}) {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const from = isoDateOrNull(q.from);
    const to = isoDateOrNull(q.to);
    const ready = await accountingSchemaReady(this.prisma);
    const checks: Check[] = [];

    // 1 + 2
    const tb = await this.glBalances.trialBalance({ from, to });
    checks.push({
      key: 'gl-balanced', label: 'Posted debits equal posted credits',
      status: tb.totals.debit === tb.totals.credit && Number(tb.totals.closing) === 0 ? 'ok' : 'fail',
      detail: `Period debit ${tb.totals.debit}, credit ${tb.totals.credit}; all posted up to the end date net ${tb.totals.closing}.`,
    });
    const exceptions = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", to_char(v.d, 'YYYY-MM-DD') as date,
        COALESCE(h."Debit", 0)::text as debit, COALESCE(h."Credit", 0)::text as credit
      FROM v JOIN "GL_Receipt" h ON h."RecId" = v.id WHERE v.status = 'exception' ORDER BY h."RecId"`);
    checks.push({
      key: 'vouchers-balanced', label: 'Every posted voucher is balanced',
      status: exceptions.length ? 'fail' : 'ok',
      detail: exceptions.length ? `${exceptions.length} locked voucher(s) don't balance and are excluded from balances.` : 'All locked vouchers balance.',
      items: exceptions,
    });
    const drafts = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT h."RecId"::int as id, h."ReceiptNo" as "receiptNo", to_char(v.d, 'YYYY-MM-DD') as date,
        COALESCE(h."Debit", 0)::text as debit, COALESCE(h."Credit", 0)::text as credit,
        COALESCE(h."Debit", 0) = COALESCE(h."Credit", 0) as balanced
      FROM v JOIN "GL_Receipt" h ON h."RecId" = v.id WHERE v.status = 'draft' ORDER BY h."RecId"`);
    checks.push({
      key: 'drafts', label: 'Unposted draft vouchers (not in balances)',
      status: drafts.length ? 'warning' : 'ok',
      detail: drafts.length ? `${drafts.length} draft voucher(s); ${drafts.filter((d) => !d.balanced).length} of them unbalanced. Drafts never count in balances.` : 'No drafts.',
      items: drafts,
    });

    if (!ready) {
      for (const [key, label] of [['subledger-gl', 'Supplier/customer ledger reconciles to GL control accounts'], ['reversals', 'Reversals net to zero'], ['duplicates', 'No duplicate postings'], ['isolation', 'Company isolation']] as const) {
        checks.push({ key, label, status: 'unavailable', detail: ACCOUNTING_SCHEMA_MISSING });
      }
    } else {
      // 3
      const control = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        WITH ${voucherStatusCte(cid)},
        accts AS (
          SELECT DISTINCT "glAccountId" as acc FROM "FI_PartyLedgerEntry" WHERE "companyId" = ${cid}
          UNION SELECT "SupplierGLAccountId" FROM "FI_Account" WHERE "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0 AND "SupplierGLAccountId" IS NOT NULL
          UNION SELECT "CustomerGLAccountId" FROM "FI_Account" WHERE "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0 AND "CustomerGLAccountId" IS NOT NULL
        )
        SELECT a."RecId"::int as "accountId", a."AccountCode" as "accountCode", a."AccountName" as "accountName",
          COALESCE((SELECT SUM(l.dr - l.cr) FROM l WHERE l.acc = a."RecId" AND l.status = 'posted'), 0)::text as "glNet",
          COALESCE((SELECT SUM(e."debit" - e."credit") FROM "FI_PartyLedgerEntry" e JOIN v ON v.id = e."glReceiptId" AND v.status = 'posted'
                    WHERE e."glAccountId" = a."RecId" AND e."companyId" = ${cid}), 0)::text as "ledgerNet"
        FROM accts JOIN "GL_Account" a ON a."RecId" = accts.acc AND a."CompanyId" = ${cid}
        ORDER BY a."AccountCode"`);
      const mismatched = control.filter((r) => r.glNet !== r.ledgerNet && Number(r.glNet) !== Number(r.ledgerNet));
      const unrecorded = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        WITH ${voucherStatusCte(cid)}
        SELECT h."ReceiptNo" as "voucherNo", h."DocumentNo" as "documentNo", i."RecId"::int as "lineId", ga."AccountCode" as "accountCode",
          COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit
        FROM "GL_ReceiptItem" i JOIN v ON v.id = i."GLReceiptId" AND v.status = 'posted'
        JOIN "GL_Receipt" h ON h."RecId" = v.id
        JOIN "GL_Account" ga ON ga."RecId" = i."AccountId"
        WHERE COALESCE(i."IsDeleted", 0) = 0
          AND EXISTS (SELECT 1 FROM "FI_Account" f WHERE f."CompanyId" = ${cid} AND COALESCE(f."IsDeleted", 0) = 0
                      AND (f."SupplierGLAccountId" = i."AccountId" OR f."CustomerGLAccountId" = i."AccountId"))
          AND NOT EXISTS (SELECT 1 FROM "FI_PartyLedgerEntry" e WHERE e."glReceiptItemId" = i."RecId")
        ORDER BY h."RecId", i."ItemOrderNo"`);
      checks.push({
        key: 'subledger-gl', label: 'Supplier/customer ledger reconciles to GL control accounts',
        status: mismatched.length ? 'fail' : unrecorded.length ? 'warning' : 'ok',
        detail: `${control.length} control account(s) checked; ${mismatched.length} differ. ${unrecorded.length} posted line(s) on a Supplier/Customer GL Account have no party entry`
          + ' (posted before the subledger existed, or an item/VAT line on a control account) — they need an approved backfill or correction.',
        items: [...mismatched.map((r) => ({ type: 'difference', ...r })), ...unrecorded.map((r) => ({ type: 'no-party-entry', ...r }))],
      });
      // 5
      const reversals = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT r."originalGlReceiptId"::int as original, o."ReceiptNo" as "originalNo", r."reversalGlReceiptId"::int as reversal, x."ReceiptNo" as "reversalNo",
          (SELECT count(*) FROM (
             SELECT i."AccountId", SUM(COALESCE(i."Debit", 0) - COALESCE(i."Credit", 0)) as n
             FROM "GL_ReceiptItem" i WHERE i."GLReceiptId" IN (r."originalGlReceiptId", r."reversalGlReceiptId") AND COALESCE(i."IsDeleted", 0) = 0
             GROUP BY i."AccountId" HAVING SUM(COALESCE(i."Debit", 0) - COALESCE(i."Credit", 0)) <> 0) z)::int as "accountsNotNetted",
          (SELECT count(*) FROM "FI_PartyLedgerEntry" e WHERE e."glReceiptId" = r."originalGlReceiptId"
             AND NOT EXISTS (SELECT 1 FROM "FI_PartyLedgerEntry" m WHERE m."reversesEntryId" = e."id"))::int as "entriesNotMirrored"
        FROM "GL_ReceiptReversal" r JOIN "GL_Receipt" o ON o."RecId" = r."originalGlReceiptId" JOIN "GL_Receipt" x ON x."RecId" = r."reversalGlReceiptId"
        WHERE r."companyId" = ${cid} ORDER BY r."id"`);
      const badRev = reversals.filter((r) => r.accountsNotNetted > 0 || r.entriesNotMirrored > 0);
      checks.push({
        key: 'reversals', label: 'Reversals net to zero',
        status: badRev.length ? 'fail' : 'ok',
        detail: `${reversals.length} recorded reversal(s); ${badRev.length} don't net to zero. Reversals made before the reversal link existed are not tracked here.`,
        items: badRev,
      });
      // 6
      const dupVoucher = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT g as "glReceiptId", count(*)::int as documents FROM (
          SELECT "GLReceiptId" as g FROM "IM_Invoice" WHERE "GLReceiptId" IS NOT NULL AND COALESCE("IsDeleted", 0) = 0 AND "CompanyId" = ${cid}
          UNION ALL SELECT "GLReceiptId" FROM "FI_Receipt" WHERE "GLReceiptId" IS NOT NULL AND COALESCE("IsDeleted", 0) = 0 AND "CompanyId" = ${cid}) x
        GROUP BY g HAVING count(*) > 1`);
      const dupInvoice = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT e."invoiceId"::int as "invoiceId", count(*) FILTER (WHERE e."sourceType" = 'invoice')::int as postings,
          count(*) FILTER (WHERE e."sourceType" = 'invoice-reversal')::int as reversals
        FROM "FI_PartyLedgerEntry" e WHERE e."companyId" = ${cid} AND e."invoiceId" IS NOT NULL
        GROUP BY e."invoiceId"
        HAVING count(*) FILTER (WHERE e."sourceType" = 'invoice') - count(*) FILTER (WHERE e."sourceType" = 'invoice-reversal') > 1`);
      checks.push({
        key: 'duplicates', label: 'No duplicate postings',
        status: dupVoucher.length || dupInvoice.length ? 'fail' : 'ok',
        detail: 'A GL line can carry at most one party entry and an entry can be reversed once (database-enforced). Checked here: vouchers linked from several documents, invoices with more than one live posting.',
        items: [...dupVoucher.map((r) => ({ type: 'voucher-linked-twice', ...r })), ...dupInvoice.map((r) => ({ type: 'invoice-posted-twice', ...r }))],
      });
      // 7
      const leaks = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT 'entry' as type, e."id"::int as id FROM "FI_PartyLedgerEntry" e
          JOIN "GL_Receipt" h ON h."RecId" = e."glReceiptId" LEFT JOIN "FI_Account" a ON a."RecId" = e."currentAccountId"
          WHERE (e."companyId" = ${cid} OR h."CompanyId" = ${cid}) AND (h."CompanyId" <> e."companyId" OR a."CompanyId" IS DISTINCT FROM e."companyId")
        UNION ALL
        SELECT 'line', i."RecId"::int FROM "GL_ReceiptItem" i JOIN "GL_Receipt" h ON h."RecId" = i."GLReceiptId"
          JOIN "GL_Account" ga ON ga."RecId" = i."AccountId"
          WHERE h."CompanyId" = ${cid} AND COALESCE(h."IsDeleted", 0) = 0 AND COALESCE(i."IsDeleted", 0) = 0 AND ga."CompanyId" IS DISTINCT FROM h."CompanyId"`);
      checks.push({
        key: 'isolation', label: 'Company isolation',
        status: leaks.length ? 'fail' : 'ok',
        detail: leaks.length ? `${leaks.length} record(s) mix companies and are excluded from this company's balances.` : 'Every entry and line belongs to its voucher\'s company.',
        items: leaks,
      });
    }
    checks.push({ key: 'allocations', label: 'Payment allocations within outstanding amounts', status: 'not-supported',
      detail: 'No payment-allocation model exists, so invoice-level outstanding amounts and allocation limits cannot be checked.' });
    checks.push({ key: 'periods', label: 'Opening balances and periods', status: 'warning',
      detail: 'No fiscal-year or period-closing configuration exists. Balances are by voucher date; with a start date, the opening balance is everything posted before it.' });

    return {
      companyId: cid, from, to, subledgerInstalled: ready,
      ok: checks.every((c) => c.status === 'ok' || c.status === 'warning' || c.status === 'not-supported'),
      checks,
    };
  }
}
