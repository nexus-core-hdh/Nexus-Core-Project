import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// The accounting subledger tables (staged migration
// prisma/staged-migrations/20261114000000_accounting_subledger) may not be applied to a database
// yet. Everything that writes or reads them checks first:
//  - writes (posting, reversal, invoice JV, party tags) are REFUSED with an actionable message —
//    a voucher must never be posted without its subledger entries;
//  - reads report the subledger as "unavailable" instead of showing a zero balance.
// The answer is cached per process for a short while (a database only gains the tables once).

export const ACCOUNTING_TABLES = ['FI_PartyLedgerEntry', 'GL_ReceiptItemParty', 'GL_ReceiptReversal'] as const;
export const ACCOUNTING_MIGRATION = '20261114000000_accounting_subledger';
export const ACCOUNTING_SCHEMA_MISSING =
  `The accounting subledger isn't installed in this database yet (migration ${ACCOUNTING_MIGRATION} is staged, not applied). ` +
  'Posting is disabled until an administrator applies it.';

type Db = { $queryRaw: <T = unknown>(query: Prisma.Sql) => Promise<T> };
let cache: { ready: boolean; at: number } | null = null;
const TTL_MS = 30_000;

export async function accountingSchemaReady(db: Db): Promise<boolean> {
  if (cache && (cache.ready || Date.now() - cache.at < TTL_MS)) return cache.ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int as n FROM unnest(${[...ACCOUNTING_TABLES]}::text[]) t WHERE to_regclass('"' || t || '"') IS NOT NULL`);
  const ready = (rows[0]?.n ?? 0) === ACCOUNTING_TABLES.length;
  cache = { ready, at: Date.now() };
  return ready;
}

export async function assertAccountingSchema(db: Db): Promise<void> {
  if (!(await accountingSchemaReady(db))) throw new ServiceUnavailableException(ACCOUNTING_SCHEMA_MISSING);
}

/** Tests only: forget the cached answer. */
export function resetAccountingSchemaCache() {
  cache = null;
}
