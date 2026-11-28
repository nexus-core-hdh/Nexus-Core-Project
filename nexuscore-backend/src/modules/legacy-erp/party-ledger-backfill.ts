import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { INVOICE_JOURNAL_RULES } from './invoice-journal.service';
import { accountingSchemaReady } from './accounting-schema';

// Supplier/customer ledger BACKFILL for invoice JVs posted before the subledger existed.
// Pure planning + an explicit, opt-in apply. Used by scripts/backfill-party-ledger.ts.
//
// A posted invoice JV gets a ledger entry only when ALL of this holds (anything else is REJECTED
// with its reason, never guessed):
//  - the voucher is linked from exactly one live invoice (IM_Invoice.GLReceiptId) of the company,
//    is locked, not cancelled, balanced, and has no ledger entry yet;
//  - the invoice type posts (INVOICE_JOURNAL_RULES) and its current account belongs to the company;
//  - exactly one line has no SourceId and sits on the party side (purchase: credit, sale: debit,
//    returns swapped) — the invoice JV builder writes the party line that way — and its amount
//    equals the invoice Grand Total;
//  - no other line of the voucher uses that line's GL account (otherwise the voucher cancels the
//    party amount inside one account and there is nothing reliable to record);
//  - that account is still the party's Supplier / Customer GL Account for the invoice's role. The
//    mapping at posting time isn't recorded, so a changed mapping is rejected.
// Every accepted proposal still needs explicit confirmation (its voucher number) to be applied —
// whether the account is the right control account is an accounting decision.
// Vouchers that look like invoice JVs but are linked from no invoice (reversed or orphaned) are
// reported, not backfilled.

export interface BackfillProposal {
  glReceiptId: number; voucherNo: string; invoiceId: number; invoiceNo: string; receiptType: number;
  currentAccountId: number; partyCode: string; role: 'supplier' | 'customer';
  glReceiptItemId: number; glAccountId: number; accountCode: string; entryDate: string; dueDate: string | null; debit: string; credit: string;
}
export interface BackfillRejection { glReceiptId: number; voucherNo: string; documentNo: string | null; reason: string }

export async function planPartyLedgerBackfill(prisma: PrismaService, companyId: number) {
  const installed = await accountingSchemaReady(prisma);
  const vouchers = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT h."RecId"::int as id, h."ReceiptNo" as "voucherNo", h."DocumentNo" as "documentNo", to_char(h."ReceiptDate", 'YYYY-MM-DD') as date,
      COALESCE(h."IsLocked", 0) = 1 as locked, COALESCE(h."IsCancelled", 0) = 1 as cancelled,
      (SELECT COALESCE(SUM(COALESCE("Debit", 0)), 0) = COALESCE(SUM(COALESCE("Credit", 0)), 0) FROM "GL_ReceiptItem" WHERE "GLReceiptId" = h."RecId" AND COALESCE("IsDeleted", 0) = 0) as balanced,
      (SELECT count(*)::int FROM "IM_Invoice" v WHERE v."GLReceiptId" = h."RecId" AND COALESCE(v."IsDeleted", 0) = 0) as links
    FROM "GL_Receipt" h
    WHERE h."CompanyId" = ${companyId} AND COALESCE(h."IsDeleted", 0) = 0 AND h."ReceiptType" = 1
      AND (EXISTS (SELECT 1 FROM "IM_Invoice" v WHERE v."GLReceiptId" = h."RecId") OR h."Explanation" LIKE 'JV of Invoice%')
    ORDER BY h."RecId"`);
  const withEntries = new Set<number>();
  if (installed && vouchers.length) {
    const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT DISTINCT "glReceiptId"::int as id FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" IN (${Prisma.join(vouchers.map((v) => v.id))})`);
    rows.forEach((r) => withEntries.add(r.id));
  }
  const proposals: BackfillProposal[] = [];
  const rejected: BackfillRejection[] = [];
  const skippedAlreadyRecorded: string[] = [];
  const reject = (v: any, reason: string) => rejected.push({ glReceiptId: v.id, voucherNo: v.voucherNo, documentNo: v.documentNo, reason });

  for (const v of vouchers) {
    if (withEntries.has(v.id)) { skippedAlreadyRecorded.push(v.voucherNo); continue; }
    if (v.links === 0) { reject(v, 'Not linked from any invoice (reversed or orphaned JV) — not backfilled.'); continue; }
    if (v.links > 1) { reject(v, 'Linked from more than one invoice — ambiguous.'); continue; }
    if (!v.locked || v.cancelled) { reject(v, 'Not a posted voucher (unlocked or cancelled).'); continue; }
    if (!v.balanced) { reject(v, 'Voucher does not balance.'); continue; }
    const [inv] = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT v."RecId"::int as id, v."ReceiptNo" as "invoiceNo", v."ReceiptType"::int as "receiptType", v."GrandTotal"::text as "grandTotal",
        to_char(v."TermDate", 'YYYY-MM-DD') as "termDate", v."CompanyId" as "invoiceCompany",
        a."RecId"::int as "partyId", a."CurrentAccountCode" as "partyCode", a."CompanyId" as "partyCompany", COALESCE(a."IsDeleted", 0) as "partyDeleted",
        a."SupplierGLAccountId"::int as sup, a."CustomerGLAccountId"::int as cus
      FROM "IM_Invoice" v LEFT JOIN "FI_Account" a ON a."RecId" = v."CurrentAccountId"
      WHERE v."GLReceiptId" = ${v.id} AND COALESCE(v."IsDeleted", 0) = 0`);
    const rule = INVOICE_JOURNAL_RULES[inv.receiptType];
    if (!rule) { reject(v, `Invoice ${inv.invoiceNo}: receipt type ${inv.receiptType} has no posting rule.`); continue; }
    if (Number(inv.invoiceCompany) !== companyId || !inv.partyId || Number(inv.partyCompany) !== companyId || Number(inv.partyDeleted)) {
      reject(v, `Invoice ${inv.invoiceNo}: no current account of this company.`); continue;
    }
    const lines = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."RecId"::int as id, i."AccountId"::int as acc, ga."AccountCode" as code, i."SourceId" as "sourceId",
        COALESCE(i."Debit", 0)::text as debit, COALESCE(i."Credit", 0)::text as credit
      FROM "GL_ReceiptItem" i LEFT JOIN "GL_Account" ga ON ga."RecId" = i."AccountId"
      WHERE i."GLReceiptId" = ${v.id} AND COALESCE(i."IsDeleted", 0) = 0 ORDER BY i."ItemOrderNo", i."RecId"`);
    const partySide: 'debit' | 'credit' = (rule.party === 'supplier') !== rule.isReturn ? 'credit' : 'debit';
    const onSide = lines.filter((l) => l.sourceId == null && Number(l[partySide]) > 0 && Number(l[partySide]) === Number(inv.grandTotal));
    if (onSide.length !== 1) {
      reject(v, `Invoice ${inv.invoiceNo}: ${onSide.length === 0 ? 'no' : 'more than one'} line on the party side equals the invoice total (${inv.grandTotal}) — the party line can't be identified.`);
      continue;
    }
    const party = onSide[0];
    if (lines.some((o) => o.id !== party.id && o.acc === party.acc)) {
      reject(v, `Invoice ${inv.invoiceNo}: GL account ${party.code} carries both the party line and other lines of the voucher — the party amount cancels inside one account. Reverse and repost after correcting the accounts.`);
      continue;
    }
    const mapped = rule.party === 'supplier' ? inv.sup : inv.cus;
    if (mapped !== party.acc) {
      reject(v, `Invoice ${inv.invoiceNo}: the party line's account ${party.code} is no longer ${inv.partyCode}'s ${rule.party === 'supplier' ? 'Supplier' : 'Customer'} GL Account — the mapping at posting time can't be verified.`);
      continue;
    }
    proposals.push({
      glReceiptId: v.id, voucherNo: v.voucherNo, invoiceId: inv.id, invoiceNo: inv.invoiceNo, receiptType: inv.receiptType,
      currentAccountId: inv.partyId, partyCode: inv.partyCode, role: rule.party, glReceiptItemId: party.id, glAccountId: party.acc,
      accountCode: party.code, entryDate: v.date, dueDate: inv.termDate, debit: party.debit, credit: party.credit,
    });
  }
  return { companyId, subledgerInstalled: installed, proposals, rejected, skippedAlreadyRecorded };
}

/**
 * Writes the CONFIRMED proposals (voucher numbers in `confirmVoucherNos`) — one transaction per
 * voucher, re-planned first so nothing stale is written; the UNIQUE key on the GL line makes a re-run
 * a no-op. Refuses when the subledger isn't installed.
 */
export async function applyPartyLedgerBackfill(prisma: PrismaService, companyId: number, confirmVoucherNos: string[], userId: number | null = null) {
  if (!(await accountingSchemaReady(prisma))) throw new Error('The accounting subledger is not installed in this database — apply migration 20261116000000_accounting_subledger first.');
  const plan = await planPartyLedgerBackfill(prisma, companyId);
  const wanted = new Set(confirmVoucherNos.map((s) => s.trim()).filter(Boolean));
  const applied: string[] = [];
  const notApplied: Array<{ voucherNo: string; reason: string }> = [];
  for (const no of wanted) {
    const p = plan.proposals.find((x) => x.voucherNo === no);
    if (!p) {
      const r = plan.rejected.find((x) => x.voucherNo === no);
      notApplied.push({ voucherNo: no, reason: r ? r.reason : plan.skippedAlreadyRecorded.includes(no) ? 'Already recorded.' : 'Not an invoice JV of this company.' });
      continue;
    }
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "FI_PartyLedgerEntry" ("companyId", "currentAccountId", "role", "glReceiptId", "glReceiptItemId", "glAccountId",
          "entryDate", "dueDate", "debit", "credit", "sourceType", "sourceId", "invoiceId", "documentNo", "explanation", "createdBy")
        VALUES (${companyId}, ${p.currentAccountId}, ${p.role}, ${p.glReceiptId}::bigint, ${p.glReceiptItemId}::bigint, ${p.glAccountId},
          ${p.entryDate}::date, ${p.dueDate}::date, ${p.debit}::numeric, ${p.credit}::numeric, 'invoice', ${p.invoiceId}::bigint, ${p.invoiceId}::bigint,
          ${p.invoiceNo}, ${`Invoice ${p.invoiceNo} (backfilled)`}, ${userId}::int)
        ON CONFLICT ("glReceiptItemId") DO NOTHING`);
    });
    applied.push(no);
  }
  return { applied, notApplied };
}
