import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { userGrants } from '../../common/security/user-permissions';
import { emailScheduleReady, assertEmailSchedule } from '../email/email-schema';
import { safeError } from '../email/email-transport';
import { nextOccurrence } from './recurrence';
import { ReportScheduleRunner } from './report-schedule-runner.service';
import { ruleOf, SCREEN, ScheduleUser } from './report-schedules.service';

// The durable scheduler. State lives in the database, not in memory: every schedule's next run (nextRunAt +
// nextRunKey, its local "YYYY-MM-DDTHH:mm") is stored, so after a restart the scheduler simply continues.
//
// Every REPORT_SCHEDULER_INTERVAL_MS (default 30 s) each API instance:
//   1. Marks runs left 'running' by a crash (older than REPORT_SCHEDULER_STALE_MINUTES, default 30) as failed —
//      interrupted while SENDING → delivery 'ambiguous' (it may have gone out; never re-sent automatically).
//   2. Claims due schedules one at a time: SELECT … FOR UPDATE SKIP LOCKED (other instances skip a row being
//      claimed), inserts the run for that occurrence (UNIQUE (scheduleId, occurrenceKey) — a second claim of the
//      same occurrence inserts nothing) and moves nextRunAt to the first occurrence after NOW, in one transaction.
//   3. Executes the claimed runs.
// Missed occurrences (server down, or many due at once): ONE catch-up run is made for the earliest missed one and the
// rest are skipped (counted in the run's skippedOccurrences) — a report is never sent repeatedly to catch up.
// Run Now / Test Email / Retry create their own runs (occurrence keys manual:/test:/retry:) and never move nextRunAt.
// Disable with REPORT_SCHEDULER_ENABLED=false (e.g. on a read-only replica); tests drive tick() directly.

@Injectable()
export class ReportSchedulerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('[NexusCore] ReportScheduler');
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  staleMinutes = Number(process.env.REPORT_SCHEDULER_STALE_MINUTES ?? 30);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ReportScheduleRunner,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    const enabled = process.env.REPORT_SCHEDULER_ENABLED !== 'false' && process.env.NODE_ENV !== 'test';
    if (!enabled) {
      this.logger.log('Scheduled report worker is disabled (REPORT_SCHEDULER_ENABLED=false)');
      return;
    }
    const every = Math.max(5_000, Number(process.env.REPORT_SCHEDULER_INTERVAL_MS ?? 30_000));
    this.timer = setInterval(() => void this.tick(), every);
    this.timer.unref?.();
    this.logger.log(`Scheduled report worker started (every ${Math.round(every / 1000)} s)`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass: recover interrupted runs, claim and execute due schedules. Returns the runs executed. */
  async tick(now: Date = new Date(), limit = 20): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    const done: string[] = [];
    try {
      if (!(await emailScheduleReady(this.prisma))) return done;
      await this.recoverInterrupted(now);
      for (let i = 0; i < limit; i++) {
        const runId = await this.claimNext(now);
        if (runId === undefined) break;
        if (runId) {
          await this.runner.execute(runId);
          done.push(runId);
        }
      }
    } catch (e) {
      this.logger.error(`Scheduler pass failed: ${safeError(e)}`);
    } finally {
      this.busy = false;
    }
    return done;
  }

  async recoverInterrupted(now: Date = new Date()) {
    const cutoff = new Date(now.getTime() - this.staleMinutes * 60_000);
    const n = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "ReportScheduleRun" SET "status" = 'failed', "finishedAt" = ${now},
        "generationStatus" = CASE WHEN "generationStatus" = 'pending' THEN 'failed' ELSE "generationStatus" END,
        "deliveryStatus" = CASE WHEN "stage" = 'sending' THEN 'ambiguous' ELSE 'skipped' END,
        "errorCategory" = 'interrupted',
        "errorMessage" = CASE WHEN "stage" = 'sending'
          THEN 'The server stopped while this email was being sent; it may or may not have been delivered. Check the recipients'' inbox before retrying.'
          ELSE 'The server stopped while this report was being generated.' END
      WHERE "status" = 'running' AND "startedAt" < ${cutoff}`);
    if (n) this.logger.warn(`Marked ${n} interrupted scheduled-report run(s) as failed`);
    return n;
  }

  /** Claims the most overdue due schedule: the new run's id, null when another worker had it, undefined when none is due. */
  async claimNext(now: Date = new Date()): Promise<string | null | undefined> {
    return this.prisma.$transaction(async (tx) => {
      const [s] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT * FROM "ReportSchedule"
        WHERE "status" = 'active' AND "deletedAt" IS NULL AND "nextRunAt" IS NOT NULL AND "nextRunAt" <= ${now}
        ORDER BY "nextRunAt" LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!s) return undefined;
      const rule = ruleOf(s);
      // Skip every other occurrence up to now; the next run is the first one after now.
      let skipped = 0;
      let next = nextOccurrence(rule, new Date(s.nextRunAt));
      while (next && next.at.getTime() <= now.getTime() && skipped < 10_000) {
        skipped++;
        next = nextOccurrence(rule, next.at);
      }
      const key = s.nextRunKey ?? new Date(s.nextRunAt).toISOString();
      const [run] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "ReportScheduleRun" ("scheduleId", "companyId", "occurrenceKey", "kind", "scheduledFor", "startedAt", "reportId", "format", "skippedOccurrences", "triggeredBy")
        VALUES (${s.id}, ${s.companyId}, ${key}, 'scheduled', ${s.nextRunAt}, ${now}, ${s.reportId}, ${s.format}, ${skipped}, NULL)
        ON CONFLICT ("scheduleId", "occurrenceKey") DO NOTHING
        RETURNING "id"`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ReportSchedule" SET "nextRunAt" = ${next?.at ?? null}, "nextRunKey" = ${next?.key ?? null},
          "status" = CASE WHEN ${!next} THEN 'ended' ELSE "status" END,
          "statusReason" = CASE WHEN ${!next} THEN 'No further runs (one-time schedule sent, or its end date passed)' ELSE "statusReason" END
        WHERE "id" = ${s.id}`);
      return run?.id ?? null;
    });
  }

  // ── manual runs ─────────────────────────────────────────────────────────────────────────────────

  private async assertRun(user: ScheduleUser) {
    const { permissions } = await userGrants(this.prisma, user.id);
    if (!permissions.has('report-schedules:run')) throw new ForbiddenException('Insufficient permissions');
  }

  private async scheduleOf(id: string, user: ScheduleUser) {
    const [s] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportSchedule" WHERE "id" = ${id} AND "companyId" = ${user.companyId} AND "deletedAt" IS NULL`);
    if (!s) throw new NotFoundException('Scheduled report not found');
    return s;
  }

  private async newRun(s: any, kind: 'manual' | 'test' | 'retry', user: ScheduleUser, retryOf: string | null = null) {
    const [run] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "ReportScheduleRun" ("scheduleId", "companyId", "occurrenceKey", "kind", "retryOf", "reportId", "format", "triggeredBy")
      VALUES (${s.id}, ${s.companyId}, ${`${kind}:${randomUUID()}`}, ${kind}, ${retryOf}, ${s.reportId}, ${s.format}, ${user.id})
      RETURNING "id"`);
    return run.id as string;
  }

  /** Generates and sends now, to the schedule's recipients. The regular next run is unchanged. */
  async runNow(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRun(user);
    const s = await this.scheduleOf(id, user);
    if (s.status === 'disabled') throw new BadRequestException(`This schedule is stopped: ${s.statusReason}. Edit and save it first.`);
    const runId = await this.newRun(s, 'manual', user);
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: id, action: 'run-now', documentNo: s.name });
    return this.runner.execute(runId);
  }

  /** Generates the real report and sends it ONLY to the requesting user, marked [Test]. The schedule is not touched. */
  async testEmail(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRun(user);
    const s = await this.scheduleOf(id, user);
    const me = await this.prisma.user.findUnique({ where: { id: user.id }, select: { email: true } });
    if (!me?.email) throw new BadRequestException('Your user has no email address to send the test to');
    const runId = await this.newRun(s, 'test', user);
    return this.runner.execute(runId, { testRecipient: me.email });
  }

  /** Retries a failed run as a new run. A possibly-delivered (ambiguous) one needs confirmAmbiguous. */
  async retry(runId: string, user: ScheduleUser, opts: { confirmAmbiguous?: boolean } = {}) {
    await assertEmailSchedule(this.prisma);
    await this.assertRun(user);
    const [run] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportScheduleRun" WHERE "id" = ${runId} AND "companyId" = ${user.companyId}`);
    if (!run) throw new NotFoundException('Run not found');
    if (run.kind === 'test') throw new BadRequestException('A test email is not retried; send another test');
    if (run.status === 'running') throw new ConflictException('This run is still running');
    if (run.status === 'succeeded') throw new BadRequestException('This run succeeded; use Run Now to send the report again');
    if (run.deliveryStatus === 'ambiguous' && !opts.confirmAmbiguous) {
      throw new ConflictException({ message: 'This email may already have been delivered. Check with the recipients, then confirm to send it again.', errors: { code: 'AMBIGUOUS_DELIVERY' } });
    }
    const [done] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "id" FROM "ReportScheduleRun" WHERE "retryOf" = ${runId} AND "status" IN ('running', 'succeeded', 'partial') LIMIT 1`);
    if (done) throw new ConflictException('This run was already retried');
    const s = await this.scheduleOf(run.scheduleId, user);
    if (s.status === 'disabled') throw new BadRequestException(`This schedule is stopped: ${s.statusReason}. Edit and save it first.`);
    const newId = await this.newRun(s, 'retry', user, runId);
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: s.id, action: 'retry', documentNo: s.name, after: { retryOf: runId, confirmAmbiguous: !!opts.confirmAmbiguous } });
    return this.runner.execute(newId);
  }
}
