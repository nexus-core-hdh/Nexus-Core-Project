import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ReportBuilderService } from '../reports/report-builder.service';
import { ReportExportFormat, ReportExportService } from '../reports/report-export.service';
import { REPORT_MODULES } from '../reports/report-modules';
import { EmailAccountsService } from '../email/email-accounts.service';
import { EmailSendError, safeError } from '../email/email-transport';
import { userGrants } from '../../common/security/user-permissions';
import { isTrialExpired } from '../../common/company-trial';

// Executes ONE ReportScheduleRun row: checks (company licence, owner, rights, mailbox) → fresh report through the
// Report Builder with the owner's company / branch scope → validated file → email from the schedule's account.
// Every outcome is written to the run: generationStatus and deliveryStatus are separate, so "the report was built
// but the email failed" is recorded as exactly that. Nothing here throws to the caller; the run row is the result.
//
// Retries: only a send that provably did not hand the message over (EmailSendError.retryable) is retried, up to
// MAX_SEND_ATTEMPTS with exponential backoff + jitter, inside the same run. An ambiguous outcome is never retried.

const INACTIVE_SUBSCRIPTION = new Set(['Inactive', 'Cancelled', 'Expired']);
export const MAX_SEND_ATTEMPTS = 3;

class RunFailure extends Error {
  constructor(readonly category: string, message: string, readonly disableSchedule = false) {
    super(message);
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

@Injectable()
export class ReportScheduleRunner {
  private readonly logger = new Logger('[NexusCore] ScheduledReports');
  /** Backoff base (ms) between send attempts; tests shorten it. */
  retryBaseMs = Number(process.env.REPORT_SCHEDULER_RETRY_BASE_MS ?? 2000);
  maxAttachmentBytes = Math.round(Number(process.env.REPORT_SCHEDULE_MAX_ATTACHMENT_MB ?? 15) * 1024 * 1024);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportBuilderService,
    private readonly exporter: ReportExportService,
    private readonly accounts: EmailAccountsService,
  ) {}

  private async setRun(id: string, fields: Prisma.Sql) {
    await this.prisma.$executeRaw(Prisma.sql`UPDATE "ReportScheduleRun" SET ${fields} WHERE "id" = ${id}`);
  }

  /** Runs the run; returns its final row. `testRecipient`: a test email goes ONLY to this address. */
  async execute(runId: string, opts: { testRecipient?: string } = {}) {
    const [run] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportScheduleRun" WHERE "id" = ${runId}`);
    if (!run) return null;
    const [s] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportSchedule" WHERE "id" = ${run.scheduleId}`);
    let generated = false;
    try {
      await this.setRun(runId, Prisma.sql`"stage" = 'generating'`);
      if (!s || s.deletedAt) throw new RunFailure('schedule', 'The schedule was deleted');

      // ── who and what may run ─────────────────────────────────────────────────────────────────────
      const company = await this.prisma.company.findUnique({ where: { id: s.companyId } });
      if (!company) throw new RunFailure('company', 'The company no longer exists');
      if (INACTIVE_SUBSCRIPTION.has(String(company.subscriptionStatus)) || isTrialExpired(company)) {
        throw new RunFailure('license', `The company's subscription is not active (${isTrialExpired(company) ? 'trial ended' : company.subscriptionStatus}); scheduled reports are not sent`);
      }
      const owner = await this.prisma.user.findUnique({ where: { id: s.ownerId }, select: { id: true, name: true, email: true, isActive: true, companyId: true, branchId: true } });
      if (!owner || !owner.isActive || owner.companyId !== s.companyId) {
        throw new RunFailure('permission', `The schedule's owner (${owner?.name ?? 'a removed user'}) is no longer an active user of the company`, true);
      }
      const mod = REPORT_MODULES[s.reportModule];
      const { permissions } = await userGrants(this.prisma, owner.id);
      if (!mod || !permissions.has(`${mod.permission}:view`) || !permissions.has(`${mod.permission}:export`)) {
        throw new RunFailure('permission', `The schedule's owner (${owner.name}) can no longer export ${mod?.label ?? s.reportModule} reports`, true);
      }
      if (!s.emailAccountId || !(await this.accounts.canSend(owner.id, s.companyId, s.emailAccountId))) {
        throw new RunFailure('mailbox', `The schedule's owner (${owner.name}) can no longer send from the chosen email account, or it was disconnected`, true);
      }

      // ── generate ─────────────────────────────────────────────────────────────────────────────────
      const reportUser = { id: owner.id, companyId: s.companyId, branchId: owner.branchId ?? null, company: { name: company.name } };
      let result;
      try {
        result = await this.reports.run(s.reportModule, s.reportId, s.params ?? {}, reportUser);
      } catch (e: any) {
        throw new RunFailure('report', `The report could not be generated: ${safeError(e)}`);
      }
      if (result.notice && !result.rowCount && !(result.sections?.length)) {
        throw new RunFailure('parameters', `The report needs a value it was not given: ${result.notice}`);
      }
      let file;
      try {
        file = await this.exporter.export(result, s.format as ReportExportFormat, company.name);
      } catch (e: any) {
        throw new RunFailure('export', `The ${String(s.format).toUpperCase()} file could not be produced: ${safeError(e)}`);
      }
      const magic = file.buffer.subarray(0, 4).toString('latin1');
      const valid = file.buffer.length > 0 && (s.format === 'pdf' ? magic === '%PDF' : s.format === 'xlsx' ? magic.startsWith('PK') : true);
      if (!valid) throw new RunFailure('export', `The generated ${String(s.format).toUpperCase()} file is not valid`);
      await this.setRun(runId, Prisma.sql`
        "generationStatus" = 'succeeded', "reportName" = ${result.report.name.slice(0, 200)}, "fileName" = ${file.fileName.slice(0, 255)},
        "fileSize" = ${file.buffer.length}, "rowCount" = ${result.rowCount}, "truncated" = ${!!result.truncated}`);
      generated = true;
      if (file.buffer.length > this.maxAttachmentBytes) {
        throw new RunFailure('too-large', `The ${(file.buffer.length / 1048576).toFixed(1)} MB file is larger than the ${(this.maxAttachmentBytes / 1048576).toFixed(0)} MB email limit; narrow the report with its parameters or use CSV`);
      }

      // ── deliver ──────────────────────────────────────────────────────────────────────────────────
      const test = !!opts.testRecipient;
      const to = test ? [opts.testRecipient!] : (s.toRecipients as string[]);
      const cc = test ? [] : (s.ccRecipients as string[]);
      const bcc = test ? [] : (s.bccRecipients as string[]);
      await this.setRun(runId, Prisma.sql`"stage" = 'sending', "emailAccountId" = ${s.emailAccountId}, "recipients" = ${JSON.stringify({ to, cc, bcc })}::jsonb`);
      const when = new Intl.DateTimeFormat('en-GB', { timeZone: s.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
      const lines = [
        ...(s.message ? [String(s.message), ''] : []),
        `Report: ${result.report.name}`,
        `Generated: ${when} (${s.timezone})`,
        ...(result.appliedFilters?.length ? [`Filters: ${result.appliedFilters.join('; ')}`] : []),
        `Rows: ${result.rowCount}${result.truncated ? ' (the report reached its row limit; narrow it with its parameters to see everything)' : ''}`,
        '',
        `Sent by NexusCore scheduled report "${s.name}".`,
      ];
      const text = lines.join('\n');
      const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">${lines.map((l) => (l ? `<p style="margin:0 0 6px">${escapeHtml(l)}</p>` : '<br>')).join('')}</div>`;
      const subject = (test ? `[Test] ${s.subject}` : s.subject).slice(0, 220);
      const messageId = `<report-run-${runId}@nexuscore.local>`;
      for (let attempt = 1; ; attempt++) {
        await this.setRun(runId, Prisma.sql`"attempts" = ${attempt}`);
        try {
          const sent = await this.accounts.sendFrom(s.emailAccountId, s.companyId, {
            to, cc, bcc, subject, text, html, messageId, attachments: [{ filename: file.fileName, content: file.buffer, contentType: file.contentType }],
          });
          const rejected = sent.rejected ?? [];
          const status = rejected.length ? 'partial' : 'succeeded';
          await this.setRun(runId, Prisma.sql`
            "deliveryStatus" = 'sent', "status" = ${status}, "stage" = 'done', "finishedAt" = now(), "providerMessageId" = ${sent.messageId?.slice(0, 255) ?? null},
            "recipients" = ${JSON.stringify({ to, cc, bcc, accepted: sent.accepted, rejected })}::jsonb,
            "errorCategory" = ${rejected.length ? 'rejected' : null}, "errorMessage" = ${rejected.length ? `Not accepted by the mail server: ${rejected.join(', ')}`.slice(0, 1000) : null}`);
          break;
        } catch (e: any) {
          const err = e instanceof EmailSendError ? e : new EmailSendError('ambiguous', safeError(e), false);
          if (err.retryable && attempt < MAX_SEND_ATTEMPTS) {
            const wait = this.retryBaseMs * 4 ** (attempt - 1) * (0.8 + Math.random() * 0.4);
            await new Promise((r) => setTimeout(r, wait));
            continue;
          }
          await this.setRun(runId, Prisma.sql`
            "deliveryStatus" = ${err.category === 'ambiguous' ? 'ambiguous' : 'failed'}, "status" = 'failed', "stage" = 'done', "finishedAt" = now(),
            "errorCategory" = ${err.category}, "errorMessage" = ${err.message.slice(0, 1000)}`);
          break;
        }
      }
    } catch (e: any) {
      const f = e instanceof RunFailure ? e : new RunFailure('internal', safeError(e));
      if (!(e instanceof RunFailure)) this.logger.error(`Run ${runId} failed unexpectedly: ${safeError(e)}`);
      await this.setRun(runId, Prisma.sql`
        "status" = 'failed', "stage" = 'done', "finishedAt" = now(),
        "generationStatus" = ${generated ? 'succeeded' : 'failed'}, "deliveryStatus" = 'skipped',
        "errorCategory" = ${f.category}, "errorMessage" = ${f.message.slice(0, 1000)}`);
      if (f.disableSchedule && s && !s.deletedAt && run.kind !== 'test') {
        await this.prisma.$executeRaw(Prisma.sql`
          UPDATE "ReportSchedule" SET "status" = 'disabled', "statusReason" = ${f.message.slice(0, 300)}, "updatedAt" = now()
          WHERE "id" = ${s.id} AND "status" IN ('active', 'paused')`);
      }
    }
    const [final] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportScheduleRun" WHERE "id" = ${runId}`);
    if (s && run.kind !== 'test') {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "ReportSchedule" SET "lastRunAt" = ${final.startedAt}, "lastRunStatus" = ${final.status} WHERE "id" = ${s.id}`);
    }
    this.logger.log(`Run ${runId} (${run.kind}) of schedule ${run.scheduleId}: ${final.status} — generation ${final.generationStatus}, delivery ${final.deliveryStatus}${final.errorCategory ? `, ${final.errorCategory}` : ''}`);
    return final;
  }
}
