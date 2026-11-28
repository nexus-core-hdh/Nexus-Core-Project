import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { accountingSchemaReady, assertAccountingSchema } from './accounting-schema';

// Supplier / customer subledger — FI_PartyLedgerEntry (migration 20261116000000_accounting_subledger).
//
// WHY A DEDICATED TABLE (not the legacy FI_ReceiptItem): FI_ReceiptItem is also the editable line
// table of the Financial Receipt screen, so it holds DRAFT party lines that never reached the GL,
// and its ReceiptType / SourceModule / SourceType codes are undocumented. A posted-only table tied
// 1:1 to the GL line it came from keeps one meaning: "this posted GL line moved this party's balance".
//
// RULES
//  - An entry is written only in the transaction that POSTS its GL voucher (invoice JV, Financial
//    Receipt posting, manual GL voucher posting) and never changes afterwards.
//  - glReceiptItemId is UNIQUE: a GL line can't be counted twice. reversesEntryId is UNIQUE: an
//    entry is reversed at most once; the reversal is a new entry on the reversal voucher's line
//    (debit and credit swapped), so history is kept and the two net to zero.
//  - The party and role are those of the posting itself — later Current Account mapping changes
//    never move old entries.
//  - Balances are Σ debit − Σ credit of entries whose voucher is live (not deleted / cancelled).
//    Debit-positive: a supplier we owe shows a negative (credit) balance, a customer who owes us a
//    positive (debit) balance. One party acting as both nets into one balance; the role column
//    splits it into supplier and customer activity.
//  - Every query is limited to the caller's legacy company.

export type PartyRole = 'supplier' | 'customer';
export type PartySourceType = 'invoice' | 'invoice-reversal' | 'financial-receipt' | 'financial-receipt-reversal' | 'gl-voucher' | 'gl-voucher-reversal'
  | 'bank-receipt' | 'bank-receipt-reversal'; // the last two need staged migration 20261117000000_bank_receipt_party_ledger_source

export interface PartyEntryInput {
  companyId: number;
  currentAccountId: number;
  role: PartyRole;
  glReceiptId: number;
  glReceiptItemId: number;
  glAccountId: number;
  entryDate: string;
  dueDate?: string | null;
  debit: string;
  credit: string;
  sourceType: PartySourceType;
  sourceId?: number | null;
  invoiceId?: number | null;
  documentNo?: string | null;
  explanation?: string | null;
  reversesEntryId?: number | null;
  createdBy?: number | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateOrNull = (v: unknown) => (typeof v === 'string' && DATE_RE.test(v.slice(0, 10)) ? v.slice(0, 10) : null);
const clip = (s: string | null | undefined, max: number) => (s == null ? null : s.length <= max ? s : `${s.slice(0, max - 1)}…`);

/** Live (posted, not deleted / cancelled) vouchers only — entries of anything else don't count. */
const LIVE_ENTRY = Prisma.sql`JOIN "GL_Receipt" h ON h."RecId" = e."glReceiptId" AND COALESCE(h."IsDeleted", 0) = 0 AND COALESCE(h."IsCancelled", 0) = 0`;

@Injectable()
export class PartyLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }

  async ready() {
    return accountingSchemaReady(this.prisma);
  }

  // ── Writes (inside the caller's posting transaction) ──────────────────────────────────────
  async insert(tx: Prisma.TransactionClient, e: PartyEntryInput): Promise<number> {
    try {
      const [row] = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
        INSERT INTO "FI_PartyLedgerEntry" ("companyId", "currentAccountId", "role", "glReceiptId", "glReceiptItemId", "glAccountId",
          "entryDate", "dueDate", "debit", "credit", "sourceType", "sourceId", "invoiceId", "documentNo", "explanation", "reversesEntryId", "createdBy")
        VALUES (${e.companyId}, ${e.currentAccountId}, ${e.role}, ${e.glReceiptId}::bigint, ${e.glReceiptItemId}::bigint, ${e.glAccountId},
          ${e.entryDate}::date, ${dateOrNull(e.dueDate)}::date, ${e.debit}::numeric, ${e.credit}::numeric, ${e.sourceType},
          ${e.sourceId ?? null}::bigint, ${e.invoiceId ?? null}::bigint, ${clip(e.documentNo, 50)}, ${clip(e.explanation, 100)},
          ${e.reversesEntryId ?? null}::bigint, ${e.createdBy ?? null}::int)
        RETURNING "id"::int as id`);
      return row.id;
    } catch (err: any) {
      if (String(err?.message ?? '').includes('23505')) {
        throw new ConflictException('This posting is already recorded in the supplier/customer ledger (duplicate refused).');
      }
      throw err;
    }
  }

  /** Records that `reversalId` reverses `originalId` (both GL vouchers). UNIQUE on both sides. */
  async recordReversal(tx: Prisma.TransactionClient, companyId: number, originalId: number, reversalId: number, sourceType: string, userId: number) {
    try {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "GL_ReceiptReversal" ("companyId", "originalGlReceiptId", "reversalGlReceiptId", "sourceType", "createdBy")
        VALUES (${companyId}, ${originalId}::bigint, ${reversalId}::bigint, ${sourceType}, ${userId})`);
    } catch (err: any) {
      if (String(err?.message ?? '').includes('23505')) throw new ConflictException('This voucher has already been reversed.');
      throw err;
    }
  }

  /** The reversal voucher of `glReceiptId`, if it has been reversed (company-scoped). */
  async reversalOf(db: Prisma.TransactionClient | PrismaService, glReceiptId: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT r."reversalGlReceiptId"::int as id, h."ReceiptNo" as "receiptNo" FROM "GL_ReceiptReversal" r
      JOIN "GL_Receipt" h ON h."RecId" = r."reversalGlReceiptId"
      WHERE r."originalGlReceiptId" = ${glReceiptId} AND r."companyId" = ${await this.cid()}`);
    return rows[0] ?? null;
  }

  /** The voucher `glReceiptId` reverses, if it is a reversal (company-scoped). */
  async originalOf(db: Prisma.TransactionClient | PrismaService, glReceiptId: number) {
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT r."originalGlReceiptId"::int as id, h."ReceiptNo" as "receiptNo" FROM "GL_ReceiptReversal" r
      JOIN "GL_Receipt" h ON h."RecId" = r."originalGlReceiptId"
      WHERE r."reversalGlReceiptId" = ${glReceiptId} AND r."companyId" = ${await this.cid()}`);
    return rows[0] ?? null;
  }

  /**
   * Mirror entries for a reversal voucher: every entry of the original voucher gets a counter-entry
   * (debit/credit swapped) on the reversal line that reverses its GL line. `reversalLineIds` are the
   * reversal's line ids in the same order as the original's live lines (ItemOrderNo, RecId) — the
   * order GlReceiptService.linesForReversal / insertGenerated use.
   */
  async mirrorReversal(tx: Prisma.TransactionClient, p: {
    companyId: number; originalGlReceiptId: number; reversalGlReceiptId: number; reversalLineIds: number[];
    sourceType: PartySourceType; entryDate: string; userId: number;
  }) {
    const originalLines = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`
      SELECT "RecId"::int as id FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${p.originalGlReceiptId} AND COALESCE("IsDeleted", 0) = 0
      ORDER BY "ItemOrderNo", "RecId"`);
    if (originalLines.length !== p.reversalLineIds.length) throw new ConflictException('The reversal voucher does not mirror the original line for line.');
    const lineMap = new Map(originalLines.map((l, i) => [l.id, p.reversalLineIds[i]]));
    const entries = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT "id"::int as id, "currentAccountId" as "currentAccountId", "role", "glReceiptItemId"::int as "lineId", "glAccountId" as "glAccountId",
        "debit"::text as debit, "credit"::text as credit, "sourceId"::int as "sourceId", "invoiceId"::int as "invoiceId",
        "documentNo" as "documentNo", "explanation"
      FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" = ${p.originalGlReceiptId} AND "companyId" = ${p.companyId} ORDER BY "id"`);
    for (const e of entries) {
      const line = lineMap.get(e.lineId);
      if (!line) throw new ConflictException('A ledger entry of the original voucher has no matching reversal line.');
      await this.insert(tx, {
        companyId: p.companyId, currentAccountId: e.currentAccountId, role: e.role, glReceiptId: p.reversalGlReceiptId, glReceiptItemId: line,
        glAccountId: e.glAccountId, entryDate: p.entryDate, debit: e.credit, credit: e.debit, sourceType: p.sourceType,
        sourceId: e.sourceId, invoiceId: e.invoiceId, documentNo: e.documentNo, explanation: `Reversal: ${e.explanation ?? ''}`.trim(), reversesEntryId: e.id,
        createdBy: p.userId,
      });
    }
    return entries.length;
  }

  // ── Reads ─────────────────────────────────────────────────────────────────────────────────
  /** Party of each GL line that has one: its posted entry, else the party chosen on the draft line. */
  async partiesForLines(lineIds: number[]) {
    const out = new Map<number, { currentAccountId: number; code: string | null; name: string | null; role: PartyRole; posted: boolean }>();
    if (!lineIds.length || !(await this.ready())) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineId", x."currentAccountId", x."role", x.posted, a."CurrentAccountCode" as code, a."CurrentAccountName" as name FROM (
        SELECT "glReceiptItemId"::int as "lineId", "currentAccountId", "role", true as posted FROM "FI_PartyLedgerEntry" WHERE "glReceiptItemId" IN (${Prisma.join(lineIds)})
        UNION ALL
        SELECT "glReceiptItemId"::int, "currentAccountId", "role", false FROM "GL_ReceiptItemParty" WHERE "glReceiptItemId" IN (${Prisma.join(lineIds)})
      ) x LEFT JOIN "FI_Account" a ON a."RecId" = x."currentAccountId"
      ORDER BY x.posted DESC`);
    for (const r of rows) if (!out.has(r.lineId)) out.set(r.lineId, { currentAccountId: r.currentAccountId, code: r.code, name: r.name, role: r.role, posted: r.posted });
    return out;
  }

  /**
   * Balance of every current account of the company that has entries (or of one). Amounts are exact
   * decimal text; `balance` is Σ debit − Σ credit (debit-positive). `null` when the subledger isn't
   * installed — callers show "unavailable", never zero.
   */
  async balances(currentAccountId?: number) {
    if (!(await this.ready())) return null;
    const cid = await this.cid();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT e."currentAccountId" as "currentAccountId", count(*)::int as entries,
        SUM(e."debit")::text as debit, SUM(e."credit")::text as credit, (SUM(e."debit") - SUM(e."credit"))::text as balance,
        COALESCE(SUM(e."debit" - e."credit") FILTER (WHERE e."role" = 'supplier'), 0)::text as "supplierBalance",
        COALESCE(SUM(e."debit" - e."credit") FILTER (WHERE e."role" = 'customer'), 0)::text as "customerBalance",
        to_char(max(e."entryDate"), 'YYYY-MM-DD') as "lastEntryDate"
      FROM "FI_PartyLedgerEntry" e ${LIVE_ENTRY}
      WHERE e."companyId" = ${cid} ${currentAccountId ? Prisma.sql`AND e."currentAccountId" = ${currentAccountId}` : Prisma.empty}
      GROUP BY e."currentAccountId"`);
    return new Map(rows.map((r) => [Number(r.currentAccountId), r]));
  }

  private async assertParty(currentAccountId: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "CurrentAccountCode" as code, "CurrentAccountName" as name FROM "FI_Account"
      WHERE "RecId" = ${currentAccountId} AND "CompanyId" = ${await this.cid()}`);
    if (!rows.length) throw new NotFoundException('Current account not found');
    return rows[0];
  }

  /** Account statement: opening balance (before `from`), each movement with its running balance, closing. */
  async statement(currentAccountId: number, from?: string | null, to?: string | null) {
    await assertAccountingSchema(this.prisma);
    const party = await this.assertParty(currentAccountId);
    const cid = await this.cid();
    const f = dateOrNull(from);
    const t = dateOrNull(to);
    const [open] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE(SUM(e."debit" - e."credit"), 0)::text as opening FROM "FI_PartyLedgerEntry" e ${LIVE_ENTRY}
      WHERE e."companyId" = ${cid} AND e."currentAccountId" = ${currentAccountId} AND ${f}::date IS NOT NULL AND e."entryDate" < ${f}::date`);
    const lines = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT e."id"::int as id, to_char(e."entryDate", 'YYYY-MM-DD') as date, to_char(e."dueDate", 'YYYY-MM-DD') as "dueDate",
        h."ReceiptNo" as "voucherNo", e."glReceiptId"::int as "glReceiptId", e."documentNo" as "documentNo", e."explanation",
        e."sourceType" as "sourceType", e."role", e."debit"::text as debit, e."credit"::text as credit,
        (${open.opening}::numeric + SUM(e."debit" - e."credit") OVER (ORDER BY e."entryDate", e."id"))::text as balance
      FROM "FI_PartyLedgerEntry" e ${LIVE_ENTRY}
      WHERE e."companyId" = ${cid} AND e."currentAccountId" = ${currentAccountId}
        AND (${f}::date IS NULL OR e."entryDate" >= ${f}::date) AND (${t}::date IS NULL OR e."entryDate" <= ${t}::date)
      ORDER BY e."entryDate", e."id"`);
    const [tot] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT COALESCE(SUM(x.d), 0)::text as debit, COALESCE(SUM(x.c), 0)::text as credit,
        (${open.opening}::numeric + COALESCE(SUM(x.d - x.c), 0))::text as closing
      FROM (SELECT e."debit" d, e."credit" c FROM "FI_PartyLedgerEntry" e ${LIVE_ENTRY}
        WHERE e."companyId" = ${cid} AND e."currentAccountId" = ${currentAccountId}
          AND (${f}::date IS NULL OR e."entryDate" >= ${f}::date) AND (${t}::date IS NULL OR e."entryDate" <= ${t}::date)) x`);
    return { party, from: f, to: t, opening: open.opening, lines, totalDebit: tot.debit, totalCredit: tot.credit, closing: tot.closing };
  }

  /** Monthly debit / credit per calendar year (no fiscal-year configuration exists), the shape of
   *  the Current Account card's monthly tab. Base currency only (foreign currency isn't posted). */
  async monthly(currentAccountId: number) {
    if (!(await this.ready())) return null;
    await this.assertParty(currentAccountId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT extract(year from e."entryDate")::int as y, extract(month from e."entryDate")::int as m,
        SUM(e."debit")::float8 as d, SUM(e."credit")::float8 as c
      FROM "FI_PartyLedgerEntry" e ${LIVE_ENTRY}
      WHERE e."companyId" = ${await this.cid()} AND e."currentAccountId" = ${currentAccountId}
      GROUP BY 1, 2 ORDER BY 1 DESC, 2`);
    const years = new Map<number, Record<string, any>>();
    for (const r of rows) {
      const row = years.get(r.y) ?? { id: r.y, fiscalYear: r.y, forexId: null };
      const mm = String(r.m).padStart(2, '0');
      row[`debit${mm}`] = r.d;
      row[`credit${mm}`] = r.c;
      years.set(r.y, row);
    }
    return [...years.values()].map((row) => {
      for (let i = 1; i <= 12; i++) {
        const mm = String(i).padStart(2, '0');
        row[`debit${mm}`] ??= 0;
        row[`credit${mm}`] ??= 0;
      }
      return row;
    });
  }
}
