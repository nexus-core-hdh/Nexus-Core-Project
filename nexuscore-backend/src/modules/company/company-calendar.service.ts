import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_WORKING_DAYS, parseWorkingDays, workingDaysOrDefault } from '../plm/working-days';

// A company's weekly Working Days (Companies screen → Create / company details), used by every generated
// planned schedule (Sampling Flow today). Stored in the existing per-company settings table — SystemSetting,
// key "company.workingDays", that company's id, no branch — as JSON { "days": [1,2,3,4,5,6] } (0 = Sunday …
// 6 = Saturday). No row (or an unreadable one) = DEFAULT_WORKING_DAYS (Sunday off, Monday–Saturday working),
// never "every day". Always read by the company id the server resolved (the signed-in user's company, or the
// company a platform administrator names) — never from a user's branch or a Resource Card.

export const WORKING_DAYS_KEY = 'company.workingDays';

type Db = PrismaService | Prisma.TransactionClient;

@Injectable()
export class CompanyCalendarService {
  constructor(private readonly prisma: PrismaService) {}

  /** The company's working weekdays (the default when none is saved). */
  async workingDays(companyId: string, db: Db = this.prisma): Promise<number[]> {
    const row = await db.systemSetting.findFirst({ where: { key: WORKING_DAYS_KEY, companyId, branchId: null }, select: { value: true } });
    if (!row) return [...DEFAULT_WORKING_DAYS];
    try { return workingDaysOrDefault(JSON.parse(row.value)?.days); } catch { return [...DEFAULT_WORKING_DAYS]; }
  }

  /** Validates a submitted calendar: weekdays 0–6, at least one. */
  static validate(value: unknown): number[] {
    const days = parseWorkingDays(value);
    if (!days) throw new BadRequestException({ message: 'Working Days: choose at least one day (Sunday … Saturday).', errors: { workingDays: 'invalid' } });
    return days;
  }

  /** Saves the company's calendar (one row per company; a second call updates it). */
  async setWorkingDays(companyId: string, value: unknown, db: Db = this.prisma): Promise<number[]> {
    const days = CompanyCalendarService.validate(value);
    const json = JSON.stringify({ days });
    const write = async (tx: Prisma.TransactionClient) => {
      // branchId is NULL here, and a unique index treats NULLs as distinct — so find-then-update under a
      // per-company lock (two first-time saves at once can't both insert).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${WORKING_DAYS_KEY + ':' + companyId}))`;
      const existing = await tx.systemSetting.findFirst({ where: { key: WORKING_DAYS_KEY, companyId, branchId: null }, select: { id: true } });
      if (existing) await tx.systemSetting.update({ where: { id: existing.id }, data: { value: json } });
      else await tx.systemSetting.create({ data: { key: WORKING_DAYS_KEY, companyId, branchId: null, value: json } });
    };
    if (db === this.prisma) await this.prisma.$transaction((tx) => write(tx));
    else await write(db as Prisma.TransactionClient);
    return days;
  }
}
