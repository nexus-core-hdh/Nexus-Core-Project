import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';

// THE general-ledger balance calculation. Chart of Accounts, the GL Receipt account panel, the
// Trial Balance, the Account Ledger and the reconciliation all read balances through this service;
// nothing else sums GL lines.
//
// VOUCHER STATUS (GL_Receipt of the caller's company, GL receipt type 1, not deleted):
//  - posted    — IsLocked = 1, not cancelled, and its live lines balance (Σ debit = Σ credit > 0).
//                Locked is the state every posting path sets: invoice JVs and their reversals
//                (insertGenerated), posted Financial Receipts and manual vouchers posted through
//                GlReceiptService.post. Only posted vouchers make up the official balances.
//  - draft     — not locked, not cancelled (still editable). Shown separately, never in balances.
//                The legacy IsApproved flag alone does not post: no workflow sets it on GL vouchers.
//  - exception — locked but NOT balanced. Never counted; listed by the reconciliation.
//  - cancelled — IsCancelled = 1. Ignored.
// Lines: live (IsDeleted = 0) lines whose account is a GL account of the same company. A reversal is
// its own posted voucher, so the original and its reversal are both counted and net to zero.
// AMOUNTS stay NUMERIC in SQL and are returned as exact decimal text; net balances are
// debit-positive (Σ debit − Σ credit), with side 'DB' / 'CR' for display — accounts carry no
// documented type, so no "normal balance" sign is applied.
// PERIODS: no fiscal-year / period-closing configuration exists, so balances are all-time up to
// `to`; with `from`, the opening balance is everything posted before it. Dates are voucher dates.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isoDateOrNull = (v: unknown): string | null => (typeof v === 'string' && DATE_RE.test(v.slice(0, 10)) ? v.slice(0, 10) : null);
export const sideOf = (net: string | number) => (Number(net) > 0 ? 'DB' : Number(net) < 0 ? 'CR' : '');

/** Per-voucher status of the company's GL vouchers (see header comment). */
export const voucherStatusCte = (cid: number) => Prisma.sql`
  v AS (
    SELECT h."RecId" as id, h."ReceiptDate"::date as d,
      CASE WHEN COALESCE(h."IsCancelled", 0) = 1 THEN 'cancelled'
           WHEN COALESCE(h."IsLocked", 0) = 1 AND s.dr = s.cr AND s.dr > 0 THEN 'posted'
           WHEN COALESCE(h."IsLocked", 0) = 1 THEN 'exception'
           ELSE 'draft' END as status
    FROM "GL_Receipt" h
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(COALESCE(i."Debit", 0)), 0) as dr, COALESCE(SUM(COALESCE(i."Credit", 0)), 0) as cr
      FROM "GL_ReceiptItem" i WHERE i."GLReceiptId" = h."RecId" AND COALESCE(i."IsDeleted", 0) = 0) s
    WHERE h."CompanyId" = ${cid} AND COALESCE(h."IsDeleted", 0) = 0 AND h."ReceiptType" = 1
  ),
  l AS (
    SELECT i."AccountId" as acc, v.id as voucher, v.status, v.d, COALESCE(i."Debit", 0) as dr, COALESCE(i."Credit", 0) as cr
    FROM "GL_ReceiptItem" i JOIN v ON v.id = i."GLReceiptId"
    JOIN "GL_Account" ga ON ga."RecId" = i."AccountId" AND ga."CompanyId" = ${cid}
    WHERE COALESCE(i."IsDeleted", 0) = 0 AND v.status IN ('posted', 'draft')
  )`;

export interface BalanceQuery {
  from?: string | null;
  to?: string | null;
  accountId?: number | null;
  /** Only accounts with any posted or draft line in range. */
  activeOnly?: boolean;
}

@Injectable()
export class GlBalanceService {
  constructor(private readonly prisma: PrismaService) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }

  /**
   * One row per GL account of the company: opening (posted before `from`), period debit / credit
   * (posted, within from..to), closing (posted up to `to`), and draft debit / credit (unposted, up to
   * `to`). All exact decimal text.
   */
  async balances(q: BalanceQuery = {}) {
    const cid = await this.cid();
    const from = isoDateOrNull(q.from);
    const to = isoDateOrNull(q.to);
    const inTo = Prisma.sql`(${to}::date IS NULL OR l.d <= ${to}::date)`;
    const inPeriod = Prisma.sql`(${from}::date IS NULL OR l.d >= ${from}::date) AND ${inTo}`;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT a."RecId"::int as "accountId", a."AccountCode" as "accountCode", a."AccountName" as "accountName",
        COALESCE(a."InUse", 0) = 1 as active,
        COALESCE(SUM(l.dr - l.cr) FILTER (WHERE l.status = 'posted' AND ${from}::date IS NOT NULL AND l.d < ${from}::date), 0)::text as opening,
        COALESCE(SUM(l.dr) FILTER (WHERE l.status = 'posted' AND ${inPeriod}), 0)::text as debit,
        COALESCE(SUM(l.cr) FILTER (WHERE l.status = 'posted' AND ${inPeriod}), 0)::text as credit,
        COALESCE(SUM(l.dr - l.cr) FILTER (WHERE l.status = 'posted' AND ${inTo}), 0)::text as closing,
        COALESCE(SUM(l.dr) FILTER (WHERE l.status = 'draft' AND ${inTo}), 0)::text as "draftDebit",
        COALESCE(SUM(l.cr) FILTER (WHERE l.status = 'draft' AND ${inTo}), 0)::text as "draftCredit",
        count(l.acc) FILTER (WHERE ${inTo})::int as lines
      FROM "GL_Account" a LEFT JOIN l ON l.acc = a."RecId"
      WHERE a."CompanyId" = ${cid} AND COALESCE(a."IsDeleted", 0) = 0
        ${q.accountId ? Prisma.sql`AND a."RecId" = ${q.accountId}` : Prisma.empty}
      GROUP BY a."RecId", a."AccountCode", a."AccountName", a."InUse"
      ORDER BY a."AccountCode", a."RecId"`);
    const out = rows.map((r) => ({ ...r, side: sideOf(r.closing) }));
    return q.activeOnly ? out.filter((r) => r.lines > 0 || Number(r.opening) !== 0) : out;
  }

  /** The GL Receipt screen's balance panel: posted balance of one account plus its unposted drafts. */
  async accountSummary(accountId: number) {
    const [row] = await this.balances({ accountId });
    if (!row) throw new NotFoundException('Account not found');
    const net = Number(row.closing);
    return {
      id: row.accountId, accountCode: row.accountCode, accountName: row.accountName,
      debit: row.debit, credit: row.credit, balance: Math.abs(net).toString(), net: row.closing, side: row.side,
      draftDebit: row.draftDebit, draftCredit: row.draftCredit,
      basis: 'posted' as const,
    };
  }

  /** Trial balance: every account with activity, plus totals and whether posted debits = credits. */
  async trialBalance(q: { from?: string | null; to?: string | null } = {}) {
    const rows = await this.balances({ ...q, activeOnly: true });
    const cid = await this.cid();
    const from = isoDateOrNull(q.from);
    const to = isoDateOrNull(q.to);
    const [t] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT
        COALESCE(SUM(l.dr - l.cr) FILTER (WHERE l.status = 'posted' AND ${from}::date IS NOT NULL AND l.d < ${from}::date), 0)::text as opening,
        COALESCE(SUM(l.dr) FILTER (WHERE l.status = 'posted' AND (${from}::date IS NULL OR l.d >= ${from}::date) AND (${to}::date IS NULL OR l.d <= ${to}::date)), 0)::text as debit,
        COALESCE(SUM(l.cr) FILTER (WHERE l.status = 'posted' AND (${from}::date IS NULL OR l.d >= ${from}::date) AND (${to}::date IS NULL OR l.d <= ${to}::date)), 0)::text as credit,
        COALESCE(SUM(l.dr - l.cr) FILTER (WHERE l.status = 'posted' AND (${to}::date IS NULL OR l.d <= ${to}::date)), 0)::text as closing,
        COALESCE(SUM(l.dr) FILTER (WHERE l.status = 'draft' AND (${to}::date IS NULL OR l.d <= ${to}::date)), 0)::text as "draftDebit",
        COALESCE(SUM(l.cr) FILTER (WHERE l.status = 'draft' AND (${to}::date IS NULL OR l.d <= ${to}::date)), 0)::text as "draftCredit"
      FROM l`);
    const [x] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT count(*) FILTER (WHERE status = 'exception')::int as exceptions, count(*) FILTER (WHERE status = 'draft')::int as drafts FROM v`);
    const closingDebit = rows.reduce((s, r) => (Number(r.closing) > 0 ? s + Number(r.closing) : s), 0);
    const closingCredit = rows.reduce((s, r) => (Number(r.closing) < 0 ? s - Number(r.closing) : s), 0);
    return {
      from, to, rows,
      totals: { ...t, closingDebit: closingDebit.toString(), closingCredit: closingCredit.toString() },
      balanced: t.debit === t.credit && Number(t.closing) === 0 && Number(t.opening) === 0,
      draftVouchers: x.drafts, exceptionVouchers: x.exceptions,
    };
  }

  /** Account ledger: opening, each posted line with its running balance, closing. */
  async accountLedger(accountId: number, q: { from?: string | null; to?: string | null } = {}) {
    const cid = await this.cid();
    const from = isoDateOrNull(q.from);
    const to = isoDateOrNull(q.to);
    const [acc] = await this.balances({ accountId, from, to });
    if (!acc) throw new NotFoundException('Account not found');
    const lines = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      WITH ${voucherStatusCte(cid)}
      SELECT i."RecId"::int as "lineId", h."RecId"::int as "glReceiptId", h."ReceiptNo" as "voucherNo", to_char(v.d, 'YYYY-MM-DD') as date,
        h."DocumentNo" as "documentNo", COALESCE(i."Explanation", h."Explanation") as explanation,
        COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit,
        (${acc.opening}::numeric + SUM(COALESCE(i."Debit", 0) - COALESCE(i."Credit", 0)) OVER (ORDER BY v.d, h."RecId", i."ItemOrderNo", i."RecId"))::text as balance
      FROM "GL_ReceiptItem" i JOIN v ON v.id = i."GLReceiptId" AND v.status = 'posted'
      JOIN "GL_Receipt" h ON h."RecId" = v.id
      WHERE i."AccountId" = ${accountId} AND COALESCE(i."IsDeleted", 0) = 0
        AND (${from}::date IS NULL OR v.d >= ${from}::date) AND (${to}::date IS NULL OR v.d <= ${to}::date)
      ORDER BY v.d, h."RecId", i."ItemOrderNo", i."RecId"`);
    return { account: acc, from, to, opening: acc.opening, lines, totalDebit: acc.debit, totalCredit: acc.credit, closing: acc.closing };
  }
}
