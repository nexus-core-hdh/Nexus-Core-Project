import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// PlmTemplateLine.processId — the process chosen on a PLM Template detail line (→ ProcessCard). Added by
// migration prisma/migrations/20261123000000_plm_template_line_process (approved and applied to the
// development database 2026-11-23) and declared on the PlmTemplateLine model in schema.prisma. Since it is
// on the model, Prisma selects it on every template read: like any migration, it must be applied wherever
// this code runs (`npm run db:deploy`; start:dev's prestart runs it). This check stays as a guard: it backs
// GET templates/line-process-status (the screen only offers PROCESS once it says available) and refuses a
// save carrying a line process, before anything is written, if the column is ever missing.
// The answer is cached per process for a short while (a database only gains the column once).

export const PLM_LINE_PROCESS_MIGRATION = '20261123000000_plm_template_line_process';
export const PLM_LINE_PROCESS_MISSING =
  `A process can't be saved on a template line yet: this database doesn't have the PLM Template line Process column ` +
  `(migration ${PLM_LINE_PROCESS_MIGRATION} is not applied). Clear the Process or ask an administrator to apply it.`;

type Db = { $queryRaw: <T = unknown>(query: Prisma.Sql) => Promise<T> };
let cache: { ready: boolean; at: number } | null = null;
const TTL_MS = 30_000;

export async function plmLineProcessReady(db: Db): Promise<boolean> {
  if (cache && (cache.ready || Date.now() - cache.at < TTL_MS)) return cache.ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int as n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'PlmTemplateLine' AND column_name = 'processId'`);
  const ready = (rows[0]?.n ?? 0) === 1;
  cache = { ready, at: Date.now() };
  return ready;
}

export async function assertPlmLineProcess(db: Db): Promise<void> {
  if (!(await plmLineProcessReady(db))) throw new ServiceUnavailableException(PLM_LINE_PROCESS_MISSING);
}

/** Tests only: forget the cached answer. */
export function resetPlmLineProcessCache() {
  cache = null;
}
