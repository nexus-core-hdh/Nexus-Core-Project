import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

// Email accounts + Scheduled Reports tables come from migration 20261217000000_email_accounts_report_schedules; like
// Production TNA's they are deliberately NOT in schema.prisma (read and written with raw SQL, only once they exist).
// Until then these screens answer 503 with this message and nothing else changes.

export const EMAIL_SCHEDULE_MIGRATION = '20261217000000_email_accounts_report_schedules';
export const EMAIL_TLS_PIN_MIGRATION = '20261217020000_email_account_tls_pin';
export const EMAIL_SCHEDULE_MISSING =
  `Email accounts and Scheduled Reports aren't available yet: this database doesn't have their tables (migrations ${EMAIL_SCHEDULE_MIGRATION} and ${EMAIL_TLS_PIN_MIGRATION} are not both applied). Ask an administrator to apply it.`;

const TABLES = ['EmailAccount', 'EmailAccountAccess', 'ReportSchedule', 'ReportScheduleRun'];
type Db = Pick<PrismaService, '$queryRaw'>;
let ready = false;
let checkedAt = 0;

/** True once every table exists (cached for good once true; re-checked every 30 s while false). */
export async function emailScheduleReady(db: Db): Promise<boolean> {
  if (ready || Date.now() - checkedAt < 30_000) return ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(TABLES)})`);
  const [pin] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'EmailAccount' AND column_name = 'tlsPinSha256'`);
  ready = Number(rows[0]?.n ?? 0) === TABLES.length && Number(pin?.n ?? 0) === 1;
  checkedAt = Date.now();
  return ready;
}

export async function assertEmailSchedule(db: Db) {
  if (!(await emailScheduleReady(db))) throw new ServiceUnavailableException(EMAIL_SCHEDULE_MISSING);
}
