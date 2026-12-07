import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { legacyCompanyOrNull } from '../legacy-erp/legacy-company-scope';

// PLM Style Card / Sample Card → General → Customer = a Current Account (legacy FI_Account), user-approved
// 2026-12-04 — replaces the CRM "Customer" lookup (an empty, separate list). Stored in "CurrentAccountId"
// (migration 20261204000000_plm_card_current_account), read / written here with raw SQL because FI_Account
// isn't a Prisma model.
//
// Eligible as a Customer (user's decision): an FI_Account of the caller's legacy company (company isolation:
// currentLegacyCompany — never client input), not deleted, CurrentAccountType 0 (Customer + Supplier) or
// 1 (Customer) — Supplier-only (2) is excluded — and not marked out of use (InUse = 0). A blank type or blank
// In Use counts as eligible (existing data has them). An already-saved link stays valid even if the account
// later becomes ineligible (it's shown as such); only a NEW choice must be eligible.

export const CUSTOMER_ACCOUNT_MIGRATION = '20261204000000_plm_card_current_account';
export const CUSTOMER_ACCOUNT_MISSING = `Customer (Current Account) isn't available yet: migration ${CUSTOMER_ACCOUNT_MIGRATION} is not applied to this database.`;
export type CardTable = 'StyleCard' | 'SampleCard';

export interface CustomerAccountRef {
  id: number;
  code: string | null;
  name: string | null;
  /** 0 = Customer + Supplier, 1 = Customer, 2 = Supplier (FI_Account.CurrentAccountType). */
  type: number | null;
  /** Can be chosen now (not deleted, a customer type, in use, this company). */
  eligible: boolean;
}

let ready: boolean | null = null;
export async function customerAccountLinkReady(prisma: PrismaService | Prisma.TransactionClient): Promise<boolean> {
  if (ready) return true;
  const rows = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name IN ('StyleCard', 'SampleCard') AND column_name = 'CurrentAccountId'`);
  ready = (rows[0]?.n ?? 0) === 2;
  return ready;
}
/** Tests only. */
export const resetCustomerAccountLinkCache = () => { ready = null; };

const ELIGIBLE = Prisma.sql`a."IsDeleted" = 0 AND COALESCE(a."CurrentAccountType", 1) IN (0, 1) AND COALESCE(a."InUse", 1) <> 0`;
const REF_SELECT = (cid: number) => Prisma.sql`a."RecId"::int AS id, a."CurrentAccountCode" AS code, a."CurrentAccountName" AS name,
  a."CurrentAccountType"::int AS type, (${ELIGIBLE} AND a."CompanyId" = ${cid}) AS eligible`;

/** Customer lookup: the company's eligible Current Accounts, searched by Account Code or Name. */
export async function searchCustomerAccounts(prisma: PrismaService, search?: string, limit = 50): Promise<CustomerAccountRef[]> {
  const ctx = await legacyCompanyOrNull(prisma);
  if (!ctx) return []; // a company without a legacy ERP mapping has no Current Accounts
  const q = String(search ?? '').trim();
  const filter = q ? Prisma.sql`AND (a."CurrentAccountCode" ILIKE ${`%${q}%`} OR a."CurrentAccountName" ILIKE ${`%${q}%`})` : Prisma.empty;
  return prisma.$queryRaw<CustomerAccountRef[]>(Prisma.sql`
    SELECT ${REF_SELECT(ctx.legacyCompanyId)} FROM "FI_Account" a
    WHERE a."CompanyId" = ${ctx.legacyCompanyId} AND ${ELIGIBLE} ${filter}
    ORDER BY a."CurrentAccountCode" NULLS LAST, a."RecId" LIMIT ${Math.min(Math.max(limit, 1), 200)}`);
}

/** The saved Customer (Current Account) of each card id (null when none). */
export async function readCustomerAccounts(prisma: PrismaService | Prisma.TransactionClient, table: CardTable, cardIds: string[]): Promise<Map<string, CustomerAccountRef | null>> {
  const out = new Map<string, CustomerAccountRef | null>(cardIds.map((id) => [id, null]));
  if (!cardIds.length || !(await customerAccountLinkReady(prisma))) return out;
  const ctx = await legacyCompanyOrNull(prisma as PrismaService);
  if (!ctx) return out; // no legacy ERP mapping: no Current Accounts to show
  // Only the caller's company's accounts are ever shown (deleted / out-of-use ones too, flagged not eligible).
  const rows = await prisma.$queryRaw<(CustomerAccountRef & { cardId: string })[]>(Prisma.sql`
    SELECT c.id AS "cardId", ${REF_SELECT(ctx.legacyCompanyId)}
    FROM ${Prisma.raw(`"${table}"`)} c JOIN "FI_Account" a ON a."RecId" = c."CurrentAccountId" AND a."CompanyId" = ${ctx.legacyCompanyId}
    WHERE c.id IN (${Prisma.join(cardIds)})`);
  for (const { cardId, ...ref } of rows) out.set(cardId, ref);
  return out;
}

/**
 * The Customer a save asks for: `undefined` (not sent) = unchanged; null / '' = cleared; else the account id,
 * which must be an eligible Current Account of the caller's company — unless it is the card's SAVED link
 * (kept as it is). Throws 400 for anything else, before anything is written.
 */
export async function resolveCustomerAccountChoice(
  prisma: PrismaService, table: CardTable, cardId: string | null, value: unknown,
): Promise<number | null | undefined> {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const id = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0) throw new BadRequestException('Customer: choose a Current Account from the list.');
  if (!(await customerAccountLinkReady(prisma))) throw new ServiceUnavailableException(CUSTOMER_ACCOUNT_MISSING);
  if (cardId) {
    const saved = await prisma.$queryRaw<{ v: number | null }[]>(Prisma.sql`SELECT "CurrentAccountId"::int AS v FROM ${Prisma.raw(`"${table}"`)} WHERE id = ${cardId}`);
    if (saved[0]?.v === id) return id; // unchanged: keep the existing link
  }
  const ctx = await legacyCompanyOrNull(prisma);
  const ok = ctx && (await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM "FI_Account" a WHERE a."RecId" = ${id} AND a."CompanyId" = ${ctx.legacyCompanyId} AND ${ELIGIBLE}`))[0]?.n;
  if (!ok) throw new BadRequestException('Customer: that Current Account is not a customer of your company (it may be a supplier-only, out-of-use, deleted or another company\'s account).');
  return id;
}

/** Writes the card's Customer link (inside the save's transaction). */
export async function writeCustomerAccount(tx: Prisma.TransactionClient, table: CardTable, cardId: string, accountId: number | null): Promise<void> {
  await tx.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET "CurrentAccountId" = ${accountId} WHERE id = ${cardId}`);
}
