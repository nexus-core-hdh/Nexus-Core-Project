import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { userGrants } from '../../common/security/user-permissions';
import { ReportBuilderService } from '../reports/report-builder.service';
import { REPORT_MODULES } from '../reports/report-modules';
import { EmailAccountsService, isEmail } from '../email/email-accounts.service';
import { assertEmailSchedule, emailScheduleReady } from '../email/email-schema';
import { nextOccurrence, RecurrenceRule, validateRule } from './recurrence';

// Scheduled Reports: a saved Report Builder report (PLM / Legacy ERP / Docket Management — every report a company has
// designed or was seeded with) generated on a recurrence and emailed as PDF / Excel / CSV.
//
// Authority: a schedule runs with its OWNER's rights — the user who last saved it. Saving needs report-schedules:create /
// update, plus view AND export on the report's module and the right to send from the chosen mailbox. At every run the
// owner must still be an active user of the company with those rights; if not, the run fails and the schedule is
// DISABLED (with the reason) until someone with the rights edits it (becoming its owner) and resumes it. A background
// run therefore never reaches data its owner could not export by hand.
// Recipients: To / Cc / Bcc, at most 50 together, valid addresses; if the company setting
// "reports.allowedRecipientDomains" (comma-separated) exists, every recipient must be in one of those domains.

export const SCREEN = '/reports/scheduled-reports';
export const MAX_RECIPIENTS = 50;
export const FORMATS = ['pdf', 'xlsx', 'csv'] as const;
export type ScheduleUser = { id: string; companyId: string; branchId?: string | null; email?: string | null; company?: { name?: string | null } | null };

export interface ScheduleInput {
  name?: string;
  reportModule?: string;
  reportId?: string;
  params?: Record<string, { value?: string; value2?: string }>;
  format?: string;
  frequency?: string;
  interval?: number;
  weekdays?: number[] | null;
  monthDay?: number | null;
  month?: number | null;
  time?: string;
  timezone?: string;
  startDate?: string;
  endDate?: string | null;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  emailAccountId?: string;
  subject?: string;
  message?: string | null;
}

const d = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? null : String(v).slice(0, 10));
export const ruleOf = (s: any): RecurrenceRule => ({
  frequency: s.frequency, interval: Number(s.interval ?? 1), weekdays: s.weekdays ?? null, monthDay: s.monthDay ?? null, month: s.month ?? null,
  time: s.timeOfDay, timezone: s.timezone, startDate: d(s.startDate)!, endDate: d(s.endDate),
});

@Injectable()
export class ReportSchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reports: ReportBuilderService,
    private readonly accounts: EmailAccountsService,
  ) {}

  // ── what the signed-in user may do (sidebar entries and screen buttons; the routes still check) ──

  async access(user: ScheduleUser) {
    const { permissions } = await userGrants(this.prisma, user.id);
    const ready = await emailScheduleReady(this.prisma);
    const a = ready ? await this.accounts.rights(user) : null;
    const has = (x: string) => permissions.has(`report-schedules:${x}`);
    return {
      ready,
      schedules: { view: has('view'), create: has('create'), update: has('update'), delete: has('delete'), run: has('run') },
      emailAccounts: {
        view: !!a && (a.view || a.admin || a.create || a.perAccount.size > 0),
        create: !!a?.create, admin: !!a?.admin, remove: !!a?.remove,
      },
    };
  }

  // ── reports that can be scheduled ───────────────────────────────────────────────────────────────

  /** Report modules where the user may view AND export (export is what a schedule does). */
  async exportableModules(userId: string) {
    const { permissions } = await userGrants(this.prisma, userId);
    return Object.values(REPORT_MODULES).filter((m) => permissions.has(`${m.permission}:view`) && permissions.has(`${m.permission}:export`));
  }

  /** The company's saved reports the user could schedule, grouped by module. */
  async schedulableReports(user: ScheduleUser) {
    const mods = await this.exportableModules(user.id);
    if (!mods.length) return [];
    const defs = await this.prisma.reportDefinition.findMany({
      where: { companyId: user.companyId, module: { in: mods.map((m) => m.key) } },
      select: { id: true, module: true, name: true, description: true, dataSource: true, filters: true },
      orderBy: [{ module: 'asc' }, { name: 'asc' }],
    });
    return defs.map((r) => ({
      module: r.module, moduleLabel: REPORT_MODULES[r.module]?.label ?? r.module, id: r.id, name: r.name, description: r.description,
      formats: [...FORMATS], hasPrompts: ((r.filters as any[]) ?? []).some((f) => f?.prompt),
    }));
  }

  /** The prompt filters of one report (what a schedule stores answers for). */
  async reportPrompts(module: string, id: string, user: ScheduleUser) {
    if (!(await this.exportableModules(user.id)).some((m) => m.key === module)) throw new ForbiddenException('You cannot export this module\'s reports');
    return this.reports.prompts(module, id, { id: user.id, companyId: user.companyId, branchId: user.branchId ?? null });
  }

  // ── validation ──────────────────────────────────────────────────────────────────────────────────

  private async recipientPolicy(companyId: string): Promise<string[] | null> {
    const row = await this.prisma.systemSetting.findFirst({ where: { companyId, key: 'reports.allowedRecipientDomains' }, select: { value: true } });
    const list = (row?.value ?? '').split(/[,\s;]+/).map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    return list.length ? list : null;
  }

  private cleanList(v: unknown, label: string, errors: string[]): string[] {
    const arr = (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]+/) : []).map((x) => String(x ?? '').trim()).filter(Boolean);
    const bad = arr.filter((x) => !isEmail(x));
    if (bad.length) errors.push(`${label}: not a valid email address — ${bad.slice(0, 3).join(', ')}`);
    return arr;
  }

  /** Validates everything a schedule needs; returns the clean values and its first occurrence. */
  async validate(dto: ScheduleInput, user: ScheduleUser, current?: any) {
    const errors: string[] = [];
    const pick = <K extends keyof ScheduleInput>(k: K, fallback: any) => (dto[k] !== undefined ? dto[k] : fallback);
    const name = String(pick('name', current?.name) ?? '').trim();
    if (!name || name.length > 150) errors.push('Schedule name is required (up to 150 characters)');
    const reportModule = String(pick('reportModule', current?.reportModule) ?? '');
    const reportId = String(pick('reportId', current?.reportId) ?? '');
    const format = String(pick('format', current?.format) ?? '');
    if (!FORMATS.includes(format as any)) errors.push('Output format must be PDF, Excel (XLSX) or CSV');
    const rule: RecurrenceRule = {
      frequency: pick('frequency', current?.frequency) as any,
      interval: Number(pick('interval', current?.interval ?? 1) ?? 1),
      weekdays: pick('weekdays', current?.weekdays ?? null),
      monthDay: pick('monthDay', current?.monthDay ?? null),
      month: pick('month', current?.month ?? null),
      time: String(pick('time', current?.timeOfDay) ?? ''),
      timezone: String(pick('timezone', current?.timezone) ?? ''),
      startDate: String(pick('startDate', d(current?.startDate)) ?? ''),
      endDate: (pick('endDate', d(current?.endDate)) as string | null) || null,
    };
    if (rule.frequency === 'once') rule.interval = 1;
    if (rule.frequency !== 'weekly') rule.weekdays = null;
    if (rule.frequency !== 'monthly' && rule.frequency !== 'yearly') rule.monthDay = null;
    if (rule.frequency !== 'yearly') rule.month = null;
    if (rule.weekdays) rule.weekdays = [...new Set(rule.weekdays.map(Number))].sort();
    errors.push(...validateRule(rule));

    const to = this.cleanList(pick('to', current?.toRecipients), 'To', errors);
    const cc = this.cleanList(pick('cc', current?.ccRecipients), 'Cc', errors);
    const bcc = this.cleanList(pick('bcc', current?.bccRecipients), 'Bcc', errors);
    if (!to.length) errors.push('Add at least one To recipient');
    const all = [...to, ...cc, ...bcc].map((x) => x.toLowerCase());
    if (all.length > MAX_RECIPIENTS) errors.push(`At most ${MAX_RECIPIENTS} recipients in total`);
    if (new Set(all).size !== all.length) errors.push('A recipient is listed more than once');
    const domains = await this.recipientPolicy(user.companyId);
    if (domains) {
      const outside = all.filter((x) => !domains.includes(x.split('@')[1]));
      if (outside.length) errors.push(`Your company only allows report emails to ${domains.map((x) => '@' + x).join(', ')} — not ${outside.slice(0, 3).join(', ')}`);
    }

    const subject = String(pick('subject', current?.subject) ?? '').trim();
    if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) errors.push('Email subject is required (one line, up to 200 characters)');
    const message = (pick('message', current?.message) as string | null) ?? null;
    if (message && message.length > 5000) errors.push('Message is limited to 5000 characters');
    const emailAccountId = String(pick('emailAccountId', current?.emailAccountId) ?? '');
    if (!emailAccountId) errors.push('Choose the email account to send from');
    if (errors.length) throw new BadRequestException({ message: errors[0], errors });

    // Report: exists in the company, and the user may export its module.
    if (!(await this.exportableModules(user.id)).some((m) => m.key === reportModule)) {
      throw new ForbiddenException('You need view and export rights on this report\'s module to schedule it');
    }
    const def = await this.prisma.reportDefinition.findFirst({ where: { id: reportId, module: reportModule, companyId: user.companyId }, select: { id: true, name: true, filters: true } });
    if (!def) throw new BadRequestException('Choose a report that exists in your company');
    // Parameters: answers to the report's prompt filters only.
    const prompts = new Map(((def.filters as any[]) ?? []).filter((f) => f?.prompt).map((f) => [String(f.id), f]));
    const rawParams = (pick('params', current?.params) ?? {}) as Record<string, any>;
    if (typeof rawParams !== 'object' || Array.isArray(rawParams)) throw new BadRequestException('Report parameters are not valid');
    const params: Record<string, { value?: string; value2?: string }> = {};
    for (const [k, v] of Object.entries(rawParams)) {
      if (!prompts.has(k)) continue;
      const value = String(v?.value ?? '').trim().slice(0, 500);
      const value2 = String(v?.value2 ?? '').trim().slice(0, 500);
      if (value || value2) params[k] = { ...(value ? { value } : {}), ...(value2 ? { value2 } : {}) };
    }
    if (!(await this.accounts.canSend(user.id, user.companyId, emailAccountId))) {
      throw new ForbiddenException('You cannot send from this email account (or it is disconnected)');
    }
    const next = nextOccurrence(rule, new Date());
    return { name, reportModule, reportId, reportName: def.name, params, format, rule, to, cc, bcc, subject, message: message?.trim() || null, emailAccountId, next };
  }

  // ── read ────────────────────────────────────────────────────────────────────────────────────────

  private async assertRight(user: ScheduleUser, action: 'view' | 'create' | 'update' | 'delete' | 'run') {
    const { permissions } = await userGrants(this.prisma, user.id);
    if (!permissions.has(`report-schedules:${action}`)) throw new ForbiddenException('Insufficient permissions');
  }

  private shape(s: any) {
    return {
      id: s.id, name: s.name, reportModule: s.reportModule, reportModuleLabel: REPORT_MODULES[s.reportModule]?.label ?? s.reportModule,
      reportId: s.reportId, reportName: s.reportName ?? null, params: s.params ?? {}, format: s.format,
      frequency: s.frequency, interval: s.interval, weekdays: s.weekdays ?? null, monthDay: s.monthDay, month: s.month,
      time: s.timeOfDay, timezone: s.timezone, startDate: d(s.startDate), endDate: d(s.endDate),
      to: s.toRecipients ?? [], cc: s.ccRecipients ?? [], bcc: s.bccRecipients ?? [],
      emailAccountId: s.emailAccountId, emailAccount: s.accountAddress ? { emailAddress: s.accountAddress, displayName: s.accountName, connected: !s.accountDisconnected } : null,
      subject: s.subject, message: s.message, status: s.status, statusReason: s.statusReason,
      nextRunAt: s.nextRunAt, lastRunAt: s.lastRunAt, lastRunStatus: s.lastRunStatus,
      owner: { id: s.ownerId, name: s.ownerName ?? null }, createdAt: s.createdAt, updatedAt: s.updatedAt,
    };
  }

  private selectSql(where: Prisma.Sql) {
    return Prisma.sql`
      SELECT s.*, r."name" AS "reportName", a."emailAddress" AS "accountAddress", a."displayName" AS "accountName", (a."disconnectedAt" IS NOT NULL) AS "accountDisconnected",
             u."name" AS "ownerName"
      FROM "ReportSchedule" s
      LEFT JOIN "ReportDefinition" r ON r."id" = s."reportId" AND r."companyId" = s."companyId"
      LEFT JOIN "EmailAccount" a ON a."id" = s."emailAccountId"
      LEFT JOIN "User" u ON u."id" = s."ownerId"
      WHERE s."deletedAt" IS NULL AND ${where}`;
  }

  async list(user: ScheduleUser, q: { status?: string; search?: string } = {}) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'view');
    const status = q.status && q.status !== 'all' ? q.status : null;
    const filter = status === 'failed' ? Prisma.sql`AND s."lastRunStatus" = 'failed'`
      : status ? Prisma.sql`AND s."status" = ${status}` : Prisma.empty;
    const search = q.search?.trim() ? Prisma.sql`AND (s."name" ILIKE ${'%' + q.search.trim() + '%'} OR r."name" ILIKE ${'%' + q.search.trim() + '%'})` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`${this.selectSql(Prisma.sql`s."companyId" = ${user.companyId}`)} ${filter} ${search}
      ORDER BY (s."status" = 'active') DESC, s."nextRunAt" NULLS LAST, lower(s."name")`);
    return rows.map((s) => this.shape(s));
  }

  async get(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'view');
    return this.shape(await this.owned(id, user));
  }

  async owned(id: string, user: { companyId: string }) {
    const [row] = await this.prisma.$queryRaw<any[]>(this.selectSql(Prisma.sql`s."id" = ${id} AND s."companyId" = ${user.companyId}`));
    if (!row) throw new NotFoundException('Scheduled report not found');
    return row;
  }

  async dashboard(user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'view');
    const [c] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE "status" = 'active')::int AS active,
             count(*) FILTER (WHERE "status" = 'paused')::int AS paused,
             count(*) FILTER (WHERE "status" IN ('disabled', 'ended'))::int AS stopped,
             count(*) FILTER (WHERE "lastRunStatus" = 'failed')::int AS failing
      FROM "ReportSchedule" WHERE "companyId" = ${user.companyId} AND "deletedAt" IS NULL`);
    const [r] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT count(*) FILTER (WHERE "deliveryStatus" = 'sent')::int AS sent,
             count(*) FILTER (WHERE "deliveryStatus" IN ('failed', 'ambiguous') OR ("generationStatus" = 'failed'))::int AS failed
      FROM "ReportScheduleRun" WHERE "companyId" = ${user.companyId} AND "kind" <> 'test' AND "startedAt" >= now() - interval '30 days'`);
    const [next] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "id", "name", "nextRunAt", "timezone" FROM "ReportSchedule"
      WHERE "companyId" = ${user.companyId} AND "deletedAt" IS NULL AND "status" = 'active' AND "nextRunAt" IS NOT NULL ORDER BY "nextRunAt" LIMIT 1`);
    return { schedules: c, last30Days: r, nextRun: next ?? null };
  }

  async runs(user: ScheduleUser, q: { scheduleId?: string; status?: string; page?: number; pageSize?: number } = {}) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'view');
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 25));
    const page = Math.max(1, Number(q.page) || 1);
    const where = Prisma.sql`x."companyId" = ${user.companyId}
      ${q.scheduleId ? Prisma.sql`AND x."scheduleId" = ${q.scheduleId}` : Prisma.empty}
      ${q.status === 'failed' ? Prisma.sql`AND x."status" IN ('failed', 'partial')` : q.status ? Prisma.sql`AND x."status" = ${q.status}` : Prisma.empty}`;
    const [{ n }] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "ReportScheduleRun" x WHERE ${where}`);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."id", x."scheduleId", s."name" AS "scheduleName", x."occurrenceKey", x."kind", x."retryOf", x."scheduledFor", x."startedAt", x."finishedAt",
             x."stage", x."status", x."generationStatus", x."deliveryStatus", x."reportName", x."format", x."fileName", x."fileSize", x."rowCount", x."truncated",
             x."recipients", a."emailAddress" AS "sentFrom", x."providerMessageId", x."attempts", x."errorCategory", x."errorMessage", x."skippedOccurrences",
             u."name" AS "triggeredByName"
      FROM "ReportScheduleRun" x JOIN "ReportSchedule" s ON s."id" = x."scheduleId"
      LEFT JOIN "EmailAccount" a ON a."id" = x."emailAccountId" LEFT JOIN "User" u ON u."id" = x."triggeredBy"
      WHERE ${where} ORDER BY x."startedAt" DESC, x."id" LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    return { rows, total: Number(n), page, pageSize, pageCount: Math.max(1, Math.ceil(Number(n) / pageSize)) };
  }

  // ── write ───────────────────────────────────────────────────────────────────────────────────────

  async create(dto: ScheduleInput, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'create');
    const v = await this.validate(dto, user);
    const next = v.next;
    if (!next) throw new BadRequestException('This schedule would never run: its date and time (and end date) are all in the past');
    const id = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "ReportSchedule" ("companyId", "name", "reportModule", "reportId", "params", "format", "frequency", "interval", "weekdays", "monthDay", "month",
          "timeOfDay", "timezone", "startDate", "endDate", "toRecipients", "ccRecipients", "bccRecipients", "emailAccountId", "subject", "message",
          "status", "nextRunAt", "nextRunKey", "ownerId", "createdBy", "updatedBy")
        VALUES (${user.companyId}, ${v.name}, ${v.reportModule}, ${v.reportId}, ${JSON.stringify(v.params)}::jsonb, ${v.format}, ${v.rule.frequency}, ${v.rule.interval},
          ${v.rule.weekdays}::smallint[], ${v.rule.monthDay}, ${v.rule.month}, ${v.rule.time}, ${v.rule.timezone}, ${v.rule.startDate}::date, ${v.rule.endDate}::date,
          ${v.to}::text[], ${v.cc}::text[], ${v.bcc}::text[], ${v.emailAccountId}, ${v.subject}, ${v.message},
          'active', ${next.at}, ${next.key}, ${user.id}, ${user.id}, ${user.id})
        RETURNING "id"`);
      await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: row.id, action: 'create', documentNo: v.name, after: this.auditView(v) }, tx);
      return row.id as string;
    });
    return this.get(id, user);
  }

  private auditView(v: any) {
    return { name: v.name, report: `${v.reportModule}:${v.reportName}`, format: v.format, rule: v.rule, to: v.to, cc: v.cc, bcc: v.bcc, emailAccountId: v.emailAccountId, subject: v.subject };
  }

  /** Saves changes; the editor becomes the owner (the schedule then runs with their rights). Active schedules get a fresh next run. */
  async update(id: string, dto: ScheduleInput, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'update');
    const cur = await this.owned(id, user);
    const v = await this.validate(dto, user, { ...cur, params: cur.params });
    // Saving by a user who passed every check restarts a schedule that ended or was stopped for lost rights; a paused one stays paused.
    const resume = cur.status !== 'paused';
    if (resume && !v.next) throw new BadRequestException('This schedule would never run: its date and time (and end date) are all in the past');
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.$executeRaw(Prisma.sql`
        UPDATE "ReportSchedule" SET "name" = ${v.name}, "reportModule" = ${v.reportModule}, "reportId" = ${v.reportId}, "params" = ${JSON.stringify(v.params)}::jsonb,
          "format" = ${v.format}, "frequency" = ${v.rule.frequency}, "interval" = ${v.rule.interval}, "weekdays" = ${v.rule.weekdays}::smallint[],
          "monthDay" = ${v.rule.monthDay}, "month" = ${v.rule.month}, "timeOfDay" = ${v.rule.time}, "timezone" = ${v.rule.timezone},
          "startDate" = ${v.rule.startDate}::date, "endDate" = ${v.rule.endDate}::date, "toRecipients" = ${v.to}::text[], "ccRecipients" = ${v.cc}::text[],
          "bccRecipients" = ${v.bcc}::text[], "emailAccountId" = ${v.emailAccountId}, "subject" = ${v.subject}, "message" = ${v.message},
          "status" = CASE WHEN ${resume} THEN 'active' ELSE "status" END,
          "statusReason" = CASE WHEN ${resume} THEN NULL ELSE "statusReason" END,
          "nextRunAt" = ${v.next?.at ?? null}, "nextRunKey" = ${v.next?.key ?? null},
          "ownerId" = ${user.id}, "updatedBy" = ${user.id}, "updatedAt" = now()
        WHERE "id" = ${id} AND "companyId" = ${user.companyId} AND "deletedAt" IS NULL
          -- JS dates carry milliseconds, the column microseconds: compare at millisecond precision.
          AND date_trunc('milliseconds', "updatedAt") = ${cur.updatedAt}`);
      if (!n) throw new ConflictException('This schedule was changed by someone else; reload it and try again');
      await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: id, action: 'update', documentNo: v.name,
        before: this.auditView({ ...this.shape(cur), rule: ruleOf(cur), reportName: cur.reportName }), after: this.auditView(v) }, tx);
    });
    return this.get(id, user);
  }

  async pause(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'update');
    const cur = await this.owned(id, user);
    if (cur.status !== 'active') throw new BadRequestException('Only an active schedule can be paused');
    await this.prisma.$executeRaw(Prisma.sql`UPDATE "ReportSchedule" SET "status" = 'paused', "statusReason" = NULL, "updatedBy" = ${user.id}, "updatedAt" = now() WHERE "id" = ${id}`);
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: id, action: 'pause', documentNo: cur.name });
    return this.get(id, user);
  }

  /** Resumes from NOW: runs missed while paused are not sent afterwards. A disabled schedule must be edited first. */
  async resume(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'update');
    const cur = await this.owned(id, user);
    if (cur.status === 'active') return this.get(id, user);
    if (cur.status === 'disabled') throw new BadRequestException(`This schedule was stopped: ${cur.statusReason ?? 'see its last run'}. Edit and save it (as a user with the needed rights) to start it again.`);
    const next = nextOccurrence(ruleOf(cur), new Date());
    if (!next) throw new BadRequestException('This schedule has no future run (its end date or once-date has passed); edit its dates first');
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "ReportSchedule" SET "status" = 'active', "statusReason" = NULL, "nextRunAt" = ${next.at}, "nextRunKey" = ${next.key}, "updatedBy" = ${user.id}, "updatedAt" = now()
      WHERE "id" = ${id}`);
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: id, action: 'resume', documentNo: cur.name });
    return this.get(id, user);
  }

  /** Deletes (marks deleted): it stops and leaves the list; its run history is kept. */
  async remove(id: string, user: ScheduleUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertRight(user, 'delete');
    const cur = await this.owned(id, user);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "ReportSchedule" SET "deletedAt" = now(), "deletedBy" = ${user.id}, "nextRunAt" = NULL, "nextRunKey" = NULL, "updatedAt" = now() WHERE "id" = ${id}`);
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'ReportSchedule', entityId: id, action: 'delete', documentNo: cur.name, before: { name: cur.name } });
    return { deleted: true };
  }
}
