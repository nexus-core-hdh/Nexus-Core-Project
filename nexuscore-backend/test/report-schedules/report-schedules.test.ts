// Email accounts + Scheduled Reports (Phase 1), through the REAL services on the throwaway test database (migration
// 20261217000000_email_accounts_report_schedules is applied there by prepare-test-db) and a local SMTP sink
// (smtp-sink.ts) that nodemailer really talks SMTP to. A real saved Report Builder report (PLM "style-cards" source)
// is generated as XLSX / PDF / CSV.
// Covers: credentials encrypted at rest and never returned; mailbox rights (view / create / admin / per-mailbox
// send); validation (recipients, domain policy, rights, other company's report / mailbox, a past one-time run);
// the scheduler (due run claimed once even by parallel workers, next run moved, missed runs → one catch-up, end of a
// one-time schedule); Run Now / Test Email leave the schedule's next run alone; generation and delivery recorded
// separately; retryable vs permanent vs ambiguous send failures; owner losing rights disables the schedule; licence;
// interrupted-run recovery; pause / resume / delete; company isolation.
// Run: npm run test:report-schedules
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, beforeEach, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ReportBuilderService } from '../../src/modules/reports/report-builder.service';
import { ReportExportService } from '../../src/modules/reports/report-export.service';
import { EmailAccountsService } from '../../src/modules/email/email-accounts.service';
import { EmailTransportFactory, classifySendError } from '../../src/modules/email/email-transport';
import { ReportSchedulesService } from '../../src/modules/report-schedules/report-schedules.service';
import { ReportScheduleRunner } from '../../src/modules/report-schedules/report-schedule-runner.service';
import { ReportSchedulerService } from '../../src/modules/report-schedules/report-scheduler.service';
import { ReportSchedulesController } from '../../src/modules/report-schedules/report-schedules.controller';
import { EmailAccountsController } from '../../src/modules/email/email-accounts.controller';
import { PERMISSIONS_KEY, ALLOW_AUTHENTICATED_KEY } from '../../src/common/decorators/permissions.decorator';
import { SmtpSink } from './smtp-sink';

process.env.NEXUSCORE_SECRETS_KEY = Buffer.alloc(32, 3).toString('base64');

let prisma: PrismaService;
let accounts: EmailAccountsService;
let schedules: ReportSchedulesService;
let runner: ReportScheduleRunner;
let scheduler: ReportSchedulerService;
const sink = new SmtpSink();
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;

type U = { id: string; companyId: string; branchId: string; email: string };
let A: U; let A2: U; let Aview: U; let B: U;
let reportA: string; let reportB: string;
let acctA: string; let acctB: string;

const ALL = ['report-schedules:view', 'report-schedules:create', 'report-schedules:update', 'report-schedules:delete', 'report-schedules:run',
  'plm-reports:view', 'plm-reports:export', 'email-accounts:view', 'email-accounts:create', 'email-accounts:update', 'email-accounts:delete'];

async function role(perms: string[]) {
  const r = await prisma.role.create({ data: { name: uniq('role') } });
  for (const p of perms) {
    const [module, action] = p.split(':');
    const perm = await prisma.permission.upsert({ where: { module_action: { module, action } }, update: {}, create: { module, action } });
    await prisma.rolePermission.create({ data: { roleId: r.id, permissionId: perm.id } });
  }
  return r.id;
}
async function user(companyId: string, branchId: string, perms: string[]): Promise<U> {
  const email = `${uniq('u')}@a.test`.toLowerCase();
  const u = await prisma.user.create({ data: { companyId, branchId, name: uniq('User '), email, password: 'x' } });
  if (perms.length) await prisma.userRole.create({ data: { userId: u.id, roleId: await role(perms) } });
  return { id: u.id, companyId, branchId, email };
}
const reportDef = (companyId: string) => prisma.reportDefinition.create({
  data: {
    module: 'plm', name: uniq('Styles '), dataSource: 'style-cards', companyId,
    columns: [{ field: 'styleNumber' }, { field: 'title' }, { field: 'season' }],
    filters: [{ id: 'season', field: 'season', operator: 'equals', prompt: true }],
    sorting: [{ field: 'styleNumber', direction: 'asc' }],
  },
}).then((r) => r.id);

const smtp = (over: any = {}) => ({ displayName: 'Reports', emailAddress: uniq('reports') + '@a.test', smtpHost: '127.0.0.1', smtpPort: sink.port, smtpSecure: false, smtpUsername: 'reports@a.test', password: 'secret-pass', ...over });
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const base = (over: any = {}) => ({
  name: uniq('Daily styles '), reportModule: 'plm', reportId: reportA, params: { season: { value: 'SS27' } }, format: 'xlsx',
  frequency: 'daily', interval: 1, time: '07:30', timezone: 'Asia/Karachi', startDate: tomorrow(),
  to: ['merch@a.test'], cc: ['qa@a.test'], bcc: [], emailAccountId: acctA, subject: 'Daily styles', message: 'Good morning,\nthe style list is attached.', ...over,
});
const run = async (id: string) => (await prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportScheduleRun" WHERE "id" = ${id}`))[0];
const sched = async (id: string) => (await prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportSchedule" WHERE "id" = ${id}`))[0];
/** Makes the schedule due: its stored next run moves to `ms` ago (as if the time came). */
const makeDue = (id: string, msAgo = 1000) => prisma.$executeRaw(Prisma.sql`UPDATE "ReportSchedule" SET "nextRunAt" = now() - ${`${msAgo} milliseconds`}::interval WHERE "id" = ${id}`);
const rejects = async (p: Promise<unknown>, re: RegExp, status?: number) => {
  try { await p; } catch (e: any) {
    const msg = String(e?.response?.message ?? e?.message);
    assert.match(msg, re);
    if (status) assert.equal(e.getStatus?.(), status);
    return e;
  }
  assert.fail(`expected rejection ${re}`);
};

before(async () => {
  prisma = new PrismaService();
  await prisma.$connect();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  await sink.start();
  const audit = new AuditService(prisma);
  accounts = new EmailAccountsService(prisma, audit, new EmailTransportFactory());
  const builder = new ReportBuilderService(prisma, audit);
  schedules = new ReportSchedulesService(prisma, audit, builder, accounts);
  runner = new ReportScheduleRunner(prisma, builder, new ReportExportService(), accounts);
  runner.retryBaseMs = 5;
  scheduler = new ReportSchedulerService(prisma, runner, audit);

  const ca = await prisma.company.create({ data: { name: uniq('Knit A'), slug: uniq('a').toLowerCase() } });
  const cb = await prisma.company.create({ data: { name: uniq('Knit B'), slug: uniq('b').toLowerCase() } });
  const ba = (await prisma.branch.create({ data: { companyId: ca.id, name: uniq('HQ') } })).id;
  const bb = (await prisma.branch.create({ data: { companyId: cb.id, name: uniq('HQ') } })).id;
  A = await user(ca.id, ba, ALL);
  A2 = await user(ca.id, ba, ['report-schedules:view', 'report-schedules:create', 'report-schedules:update', 'report-schedules:run', 'plm-reports:view', 'plm-reports:export']);
  Aview = await user(ca.id, ba, ['report-schedules:view']);
  B = await user(cb.id, bb, ALL);
  for (const [n, season] of [['ST-1', 'SS27'], ['ST-2', 'SS27'], ['ST-3', 'AW27']] as const) {
    await prisma.styleCard.create({ data: { styleNumber: uniq(n), title: `${n} Sweater`, season, status: 'concept', branchId: ba, createdBy: A.id } });
  }
  await prisma.styleCard.create({ data: { styleNumber: uniq('B-1'), title: 'B secret style', season: 'SS27', status: 'concept', branchId: bb, createdBy: B.id } });
  reportA = await reportDef(ca.id);
  reportB = await reportDef(cb.id);
  acctA = (await accounts.create(smtp(), A)).id;
  acctB = (await accounts.create(smtp({ emailAddress: uniq('b') + '@b.test' }), B)).id;
});
after(async () => {
  await sink.stop();
  await prisma?.$disconnect();
});
beforeEach(() => sink.reset());

describe('Email accounts', () => {
  test('the password is stored encrypted and never returned; the first account is the default', async () => {
    const [row] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "secret", "isDefault" FROM "EmailAccount" WHERE "id" = ${acctA}`);
    assert.match(row.secret, /^v1:/);
    assert.ok(!row.secret.includes('secret-pass'));
    assert.equal(row.isDefault, true);
    const listed = await accounts.list(A);
    const a = listed.accounts.find((x: any) => x.id === acctA)!;
    assert.equal(a.hasCredential, true);
    assert.ok(!('secret' in a) && !JSON.stringify(listed).includes('secret-pass') && !JSON.stringify(listed).includes('v1:'));
    // Audit has the change, not the password.
    const audit = await prisma.auditLog.findFirst({ where: { entityType: 'EmailAccount', entityId: acctA, action: 'create' } });
    assert.ok(audit && !JSON.stringify(audit).includes('secret-pass'));
  });

  test('Test connection signs in over SMTP (no message sent); a wrong password marks it reauth-required', async () => {
    const ok = await accounts.test(acctA, A);
    assert.equal(ok.ok, true);
    assert.equal(ok.account.status, 'active');
    assert.equal(sink.messages.length, 0);
    const bad = (await accounts.create(smtp({ password: 'wrong' }), A)).id;
    const r = await accounts.test(bad, A);
    assert.equal(r.ok, false);
    assert.match(r.result, /refused the sign-in/);
    assert.equal(r.account.status, 'reauth-required');
    await accounts.disconnect(bad, A);
  });

  test('rights: no mailbox right → sees nothing and cannot send; a per-mailbox send grant allows exactly that mailbox', async () => {
    assert.deepEqual((await accounts.list(A2)).accounts, []);
    assert.equal(await accounts.canSend(A2.id, A.companyId, acctA), false);
    await rejects(accounts.create(smtp(), A2), /cannot connect/);
    await rejects(accounts.test(acctA, A2), /cannot manage/);
    await accounts.setAccess(acctA, { userId: A2.id, canSend: true }, A);
    assert.equal(await accounts.canSend(A2.id, A.companyId, acctA), true);
    assert.deepEqual((await accounts.senders(A2)).map((s) => s.id), [acctA]);
    await rejects(accounts.test(acctA, A2), /cannot manage/); // send ≠ manage
  });

  test('company isolation: B never sees, edits, grants on or sends from A\'s mailbox; a duplicate address is refused', async () => {
    assert.ok(!(await accounts.list(B)).accounts.some((a: any) => a.id === acctA));
    await rejects(accounts.get(acctA, B), /not found/);
    await rejects(accounts.update(acctA, { displayName: 'x' }, B), /not found|cannot manage/);
    await rejects(accounts.setAccess(acctA, { userId: B.id, canSend: true }, B), /not found|cannot manage/);
    await rejects(accounts.setAccess(acctA, { userId: B.id, canSend: true }, A), /User not found in your company/);
    assert.equal(await accounts.canSend(B.id, B.companyId, acctA), false);
    await rejects(accounts.sendFrom(acctA, B.companyId, { to: ['x@b.test'], subject: 's', text: 't' }), /no longer exists/);
    const addr = (await accounts.get(acctA, A)).emailAddress;
    await rejects(accounts.create(smtp({ emailAddress: addr.toUpperCase() }), A), /already connected/, 409);
  });

  test('a server with a self-signed certificate: Test says so plainly (no "may have been delivered"), nothing is retried', async (t) => {
    // A throwaway key + self-signed certificate made now with openssl (skipped when openssl is not installed);
    // a TLS server on 127.0.0.1 presents it, exactly like a company mail server with its own certificate.
    const { execFileSync } = await import('node:child_process');
    const fsx = await import('node:fs'); const os = await import('node:os'); const pathx = await import('node:path'); const tls = await import('node:tls');
    const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'selfsigned-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=mail.selfsigned.test',
        '-keyout', pathx.join(dir, 'k.pem'), '-out', pathx.join(dir, 'c.pem')], { stdio: 'ignore' });
    } catch { t.skip('openssl not available'); return; }
    const server = tls.createServer({ key: fsx.readFileSync(pathx.join(dir, 'k.pem')), cert: fsx.readFileSync(pathx.join(dir, 'c.pem')) }, (s) => { s.on('error', () => undefined); s.write('220 ok\r\n'); });
    server.on('tlsClientError', () => undefined);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (server.address() as any).port;
      const a = await accounts.create(smtp({ emailAddress: uniq('tls') + '@a.test', smtpPort: port, smtpSecure: true }), A);
      const r: any = await accounts.test(a.id, A);
      assert.equal(r.ok, false);
      assert.match(r.result, /self-signed/);
      assert.match(r.result, /nothing was sent/);
      assert.doesNotMatch(r.result, /delivered|--use-system-ca/);
      assert.equal(r.account.status, 'error');
      // The same error while sending: category certificate, not retried, not ambiguous.
      await assert.rejects(new EmailTransportFactory().send({ host: '127.0.0.1', port, secure: true, username: 'x', password: 'y' } as any,
        { from: 'x@a.test', to: ['y@a.test'], subject: 's', text: 't' } as any), (e: any) => e.category === 'certificate' && e.retryable === false);
      await accounts.disconnect(a.id, A);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      fsx.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('trusting the company server\'s own certificate (pinning): exact fingerprint only, admins only, real send over TLS, a swapped certificate is refused', async (t) => {
    const { execFileSync } = await import('node:child_process');
    const fsx = await import('node:fs'); const os = await import('node:os'); const pathx = await import('node:path');
    const tls = await import('node:tls'); const { X509Certificate } = await import('node:crypto');
    const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'pin-'));
    const make = (n: string) => {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/O=Company/CN=mail${n}.company.test`,
        '-keyout', pathx.join(dir, n + 'k.pem'), '-out', pathx.join(dir, n + 'c.pem')], { stdio: 'ignore' });
      const cert = fsx.readFileSync(pathx.join(dir, n + 'c.pem'));
      return { key: fsx.readFileSync(pathx.join(dir, n + 'k.pem')), cert, sha256: new X509Certificate(cert).fingerprint256 };
    };
    let one: any; let two: any;
    try { one = make('1'); two = make('2'); } catch { t.skip('openssl not available'); return; }
    // The local SMTP sink, spoken over implicit TLS with the company's self-signed certificate.
    const server = tls.createServer({ key: one.key, cert: one.cert }, (sock) => (sink as any).session(sock));
    server.on('tlsClientError', () => undefined);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (server.address() as any).port;
      const acc = await accounts.create(smtp({ emailAddress: uniq('pin') + '@a.test', smtpPort: port, smtpSecure: true }), A);
      const first: any = await accounts.test(acc.id, A);
      assert.equal(first.ok, false); assert.equal(first.certificate, true);

      // What the server presents (no sign-in): self-signed, not trusted, its real fingerprint.
      const seen: any = await accounts.inspectCertificate(acc.id, A);
      assert.equal(seen.sha256, one.sha256); assert.equal(seen.selfSigned, true); assert.equal(seen.trusted, false); assert.equal(seen.pinned, false);
      assert.match(seen.subject, /CN=mail1\.company\.test/); assert.equal('pem' in seen, false);

      // A mailbox manager may look but not trust; route needs email-accounts:update.
      const mgr = await user(A.companyId, A.branchId, []);
      await accounts.setAccess(acc.id, { userId: mgr.id, canManage: true }, A);
      assert.equal(((await accounts.inspectCertificate(acc.id, mgr)) as any).sha256, one.sha256);
      await rejects(accounts.trustCertificate(acc.id, one.sha256, mgr), /Only a mailbox administrator/, 403);
      assert.equal(Reflect.getMetadata(PERMISSIONS_KEY, EmailAccountsController.prototype.trustCertificate)?.map((x: any) => `${x.module}:${x.action}`).join(), 'email-accounts:update');
      // Only the fingerprint that was reviewed (and that the server presents now).
      await rejects(accounts.trustCertificate(acc.id, two.sha256, A), /different certificate than the one you reviewed/, 409);
      await rejects(accounts.trustCertificate(acc.id, 'nonsense', A), /SHA-256 fingerprint/, 400);

      const trusted: any = await accounts.trustCertificate(acc.id, one.sha256, A);
      assert.equal(trusted.tlsPinSha256, one.sha256); assert.equal('tlsPinCert' in trusted, false); assert.equal('secret' in trusted, false);
      const ok: any = await accounts.test(acc.id, A);
      assert.equal(ok.ok, true, ok.result); assert.equal(ok.account.status, 'active');

      // A real message over the encrypted, pinned connection.
      sink.reset();
      await accounts.sendFrom(acc.id, A.companyId, { to: ['ops@a.test'], subject: 'Pinned', text: 'over TLS' } as any);
      assert.equal(sink.messages.length, 1); assert.match(sink.messages[0].data, /Subject: Pinned/);

      // The server now presents another certificate (renewed, or someone in between): refused, nothing sent.
      server.setSecureContext({ key: two.key, cert: two.cert });
      const swapped: any = await accounts.test(acc.id, A);
      assert.equal(swapped.ok, false); assert.equal(swapped.certificate, true);
      assert.match(swapped.result, /different security certificate than the one trusted/);
      sink.reset();
      await assert.rejects(accounts.sendFrom(acc.id, A.companyId, { to: ['ops@a.test'], subject: 'x', text: 'y' } as any), (e: any) => e.category === 'certificate' && !e.retryable);
      assert.equal(sink.messages.length, 0);

      // The company's other mailboxes on the same server: listed, and trusted too only when asked; another company's never.
      server.setSecureContext({ key: one.key, cert: one.cert });
      await accounts.trustCertificate(acc.id, one.sha256, A);
      const sib = await accounts.create(smtp({ emailAddress: uniq('sib') + '@a.test', smtpPort: port, smtpSecure: true }), A);
      const sib2 = await accounts.create(smtp({ emailAddress: uniq('sib2') + '@a.test', smtpPort: port, smtpSecure: true }), A);
      const foreign = await accounts.create(smtp({ emailAddress: uniq('far') + '@b.test', smtpPort: port, smtpSecure: true }), B);
      const fromSib: any = await accounts.inspectCertificate(sib.id, A);
      assert.deepEqual(fromSib.sameServer.map((o: any) => [o.id, o.trustsThis]).sort(), [[acc.id, true], [sib2.id, false]].sort());
      const one1: any = await accounts.trustCertificate(sib.id, one.sha256, A);           // just this one
      assert.deepEqual(one1.alsoTrusted, []);
      assert.equal(((await accounts.get(sib2.id, A)) as any).tlsPinSha256, null);
      await accounts.untrustCertificate(sib.id, A);
      const all: any = await accounts.trustCertificate(sib.id, one.sha256, A, { sameServer: true });
      assert.deepEqual(all.alsoTrusted, [((await accounts.get(sib2.id, A)) as any).emailAddress]);
      assert.equal(((await accounts.test(sib2.id, A)) as any).ok, true);
      assert.equal(((await accounts.get(foreign.id, B)) as any).tlsPinSha256, null, 'another company is never touched');
      for (const x of [sib.id, sib2.id]) await accounts.disconnect(x, A);
      await accounts.disconnect(foreign.id, B);

      // Forgetting the trust, and a change of server forgets it too.
      await accounts.trustCertificate(acc.id, one.sha256, A);
      const moved: any = await accounts.update(acc.id, { smtpPort: port + 1 } as any, A);
      assert.equal(moved.tlsPinSha256, null);
      await accounts.update(acc.id, { smtpPort: port } as any, A);
      await accounts.trustCertificate(acc.id, one.sha256, A);
      assert.equal(((await accounts.untrustCertificate(acc.id, A)) as any).tlsPinSha256, null);
      assert.equal(((await accounts.test(acc.id, A)) as any).ok, false);
      await accounts.disconnect(acc.id, A);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      fsx.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('only SMTP can be connected now (OAuth providers are not offered as working)', async () => {
    await rejects(accounts.create({ ...smtp(), provider: 'gmail' }, A), /Only SMTP accounts/);
  });

  test('send errors are classified by how far SMTP got (retry only when nothing was handed over)', () => {
    assert.equal(classifySendError({ code: 'ECONNECTION', command: 'CONN' }).retryable, true);
    assert.equal(classifySendError({ code: 'ETIMEDOUT', command: 'CONN', message: 'Greeting never received' }).retryable, true);
    // nodemailer reports a socket broken mid-DATA as command CONN: still ambiguous.
    assert.equal(classifySendError({ code: 'ESOCKET', command: 'CONN', message: 'write ECONNABORTED' }).category, 'ambiguous');
    assert.equal(classifySendError({ code: 'ETIMEDOUT', command: 'DATA', message: 'Timeout' }).category, 'ambiguous');
    assert.equal(classifySendError({ code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 451 }).retryable, true);
    assert.equal(classifySendError({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550 }).category, 'rejected');
    // A broken write with no SMTP command: how far it got is unknown → ambiguous, never retried.
    assert.equal(classifySendError({ code: 'ECONNABORTED' }).category, 'ambiguous');
    assert.equal(classifySendError({ code: 'EMESSAGE', command: 'MAIL FROM', responseCode: 451 }).retryable, true);
    assert.equal(classifySendError({ code: 'EMESSAGE', command: 'DATA', responseCode: 554 }).category, 'rejected');
    const amb = classifySendError({ code: 'ESOCKET', command: 'DATA' });
    assert.equal(amb.category, 'ambiguous');
    assert.equal(amb.retryable, false);
    assert.equal(classifySendError({ code: 'EAUTH', command: 'AUTH PLAIN' }).category, 'auth');
  });
});

describe('Scheduled Reports — saving', () => {
  test('a valid schedule saves with its first run computed in its own time zone (07:30 Karachi = 02:30 UTC)', async () => {
    const s = await schedules.create(base({ name: 'First' }), A);
    assert.equal(s.status, 'active');
    assert.equal(new Date(s.nextRunAt).toISOString(), `${tomorrow()}T02:30:00.000Z`);
    assert.equal(s.owner.id, A.id);
    assert.deepEqual(s.params, { season: { value: 'SS27' } });
  });

  test('validation: recipients, subject, format, rule — reported in plain words', async () => {
    const e = await rejects(schedules.create(base({ to: ['not-an-email'], cc: ['qa@a.test', 'QA@a.test'], subject: '', format: 'docx', frequency: 'weekly', weekdays: [] }), A), /./);
    const errors: string[] = e.response.errors;
    for (const re of [/To: not a valid email/, /more than once/, /subject/, /Output format/, /weekday/]) assert.ok(errors.some((x) => re.test(x)), `missing ${re}`);
    await rejects(schedules.create(base({ to: Array.from({ length: 51 }, (_, i) => `r${i}@a.test`), cc: [] }), A), /At most 50/);
    await rejects(schedules.create(base({ frequency: 'once', startDate: daysAgo(3) }), A), /never run/);
    await rejects(schedules.create(base({ timezone: 'Not/AZone' }), A), /Time zone/);
  });

  test('the company recipient-domain policy is enforced when set', async () => {
    const st = await prisma.systemSetting.create({ data: { key: 'reports.allowedRecipientDomains', value: 'a.test, partner.test', companyId: A.companyId } });
    try {
      await rejects(schedules.create(base({ to: ['buyer@gmail.com'] }), A), /only allows report emails to @a\.test, @partner\.test/);
      assert.ok((await schedules.create(base({ to: ['buyer@partner.test'] }), A)).id);
    } finally {
      await prisma.systemSetting.delete({ where: { id: st.id } });
    }
  });

  test('rights: export on the report module, send on the mailbox; another company\'s report or mailbox is refused', async () => {
    await rejects(schedules.create(base(), Aview), /Insufficient permissions/);
    const noExport = await user(A.companyId, A.branchId, ['report-schedules:create', 'plm-reports:view']);
    await rejects(schedules.create(base(), noExport), /view and export rights/);
    const noMailbox = await user(A.companyId, A.branchId, ['report-schedules:create', 'plm-reports:view', 'plm-reports:export']);
    await rejects(schedules.create(base(), noMailbox), /cannot send from this email account/);
    await rejects(schedules.create(base({ reportId: reportB }), A), /exists in your company/);
    await rejects(schedules.create(base({ emailAccountId: acctB }), A), /cannot send from this email account/);
    // Prompt answers are kept only for the report's own prompt filters.
    const s = await schedules.create(base({ params: { season: { value: 'SS27' }, other: { value: 'x' } } }), A);
    assert.deepEqual(s.params, { season: { value: 'SS27' } });
  });

  test('the schedulable report list and its prompts come from real saved reports of the company', async () => {
    const list = await schedules.schedulableReports(A);
    assert.ok(list.some((r) => r.id === reportA && r.hasPrompts && r.formats.join() === 'pdf,xlsx,csv'));
    assert.ok(!list.some((r) => r.id === reportB));
    const prompts = await schedules.reportPrompts('plm', reportA, A);
    assert.deepEqual(prompts.map((p: any) => [p.id, p.label, p.operatorLabel]), [['season', 'Season', 'is']]);
    assert.deepEqual(await schedules.schedulableReports(Aview), []);
  });

  test('every route carries its permission', () => {
    const p = (cls: any, m: string) => Reflect.getMetadata(PERMISSIONS_KEY, cls.prototype[m])?.map((x: any) => `${x.module}:${x.action}`).join();
    const C = ReportSchedulesController;
    const expect: Record<string, string> = { dashboard: 'view', reports: 'view', prompts: 'view', runs: 'view', list: 'view', get: 'view', create: 'create', update: 'update', pause: 'update', resume: 'update', remove: 'delete', runNow: 'run', testEmail: 'run', retry: 'run' };
    for (const [m, a] of Object.entries(expect)) assert.equal(p(C, m), `report-schedules:${a}`, m);
    const E = EmailAccountsController;
    assert.equal(p(E, 'create'), 'email-accounts:create');
    assert.equal(p(E, 'disconnect'), 'email-accounts:delete');
    assert.equal(p(E, 'setDefault'), 'email-accounts:update');
    for (const m of ['list', 'senders', 'get', 'update', 'test', 'certificate', 'listAccess', 'setAccess', 'removeAccess']) assert.equal(Reflect.getMetadata(ALLOW_AUTHENTICATED_KEY, E.prototype[m]), true, m);
  });

  test('access (menus and buttons) reports each user\'s real rights; any signed-in user may ask', async () => {
    assert.equal(Reflect.getMetadata(ALLOW_AUTHENTICATED_KEY, ReportSchedulesController.prototype.access), true);
    const full = await schedules.access(A);
    assert.equal(full.ready, true);
    assert.deepEqual(full.schedules, { view: true, create: true, update: true, delete: true, run: true });
    assert.deepEqual(full.emailAccounts, { view: true, create: true, admin: true, remove: true });
    const viewer = await schedules.access(Aview);
    assert.deepEqual(viewer.schedules, { view: true, create: false, update: false, delete: false, run: false });
    assert.equal(viewer.emailAccounts.view, false);
    const nobody = await user(A.companyId, A.branchId, []);
    const none = await schedules.access(nobody);
    assert.equal(none.schedules.view, false);
    assert.equal(none.emailAccounts.view, false);
    // A mailbox shared with a user (no email-accounts permission) makes Email Accounts visible to them.
    await accounts.setAccess(acctA, { userId: nobody.id, canSend: true }, A);
    assert.equal((await schedules.access(nobody)).emailAccounts.view, true);
    assert.equal((await schedules.access(nobody)).emailAccounts.create, false);
  });
});

describe('Scheduled Reports — running', () => {
  test('a due schedule runs once: real XLSX of the company\'s own data, sent over SMTP; next run moves to tomorrow', async () => {
    const s = await schedules.create(base({ startDate: daysAgo(0) }), A);
    await makeDue(s.id);
    const done = await scheduler.tick();
    const mine: any[] = [];
    for (const id of done) { const r = await run(id); if (r.scheduleId === s.id) mine.push(r); }
    assert.equal(mine.length, 1);
    const r = mine[0];
    assert.equal(r.kind, 'scheduled');
    assert.equal(r.status, 'succeeded');
    assert.equal(r.generationStatus, 'succeeded');
    assert.equal(r.deliveryStatus, 'sent');
    assert.equal(r.rowCount, 2); // SS27 only, and never company B's SS27 style
    assert.match(r.fileName, /\.xlsx$/);
    assert.match(r.providerMessageId, /report-run-/);
    const m = sink.messages.find((x) => x.data.includes(`report-run-${r.id}`))!;
    assert.ok(m);
    assert.deepEqual(m.to.sort(), ['merch@a.test', 'qa@a.test']);
    assert.match(m.data, /Subject: Daily styles/);
    assert.match(m.data, /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
    assert.match(m.data, /Good morning/);
    assert.ok(!m.data.includes('B secret style'));
    const after1 = await sched(s.id);
    assert.ok(new Date(after1.nextRunAt).getTime() > Date.now());
    assert.equal(after1.lastRunStatus, 'succeeded');
    // Another pass: nothing due → no second run.
    const again = await scheduler.tick();
    assert.ok(!(await Promise.all(again.map(run))).some((x) => x.scheduleId === s.id));
  });

  test('two workers claiming at the same moment create exactly one run for the occurrence', async () => {
    const s = await schedules.create(base({ startDate: daysAgo(0) }), A);
    await makeDue(s.id);
    const claims = await Promise.all([scheduler.claimNext(), scheduler.claimNext(), scheduler.claimNext()]);
    const runs = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ReportScheduleRun" WHERE "scheduleId" = ${s.id}`);
    assert.equal(runs.length, 1);
    assert.equal(claims.filter((c) => c === runs[0].id).length, 1);
    // Re-inserting the same occurrence is impossible (unique) — a stale nextRunAt can't double-send.
    await prisma.$executeRaw(Prisma.sql`UPDATE "ReportSchedule" SET "nextRunAt" = now() - interval '1 second', "nextRunKey" = ${runs[0].occurrenceKey} WHERE "id" = ${s.id}`);
    assert.equal(await scheduler.claimNext(), null);
    await runner.execute(runs[0].id);
  });

  test('missed occurrences (server down 3 days): ONE catch-up run, the rest counted as skipped', async () => {
    const s = await schedules.create(base({ startDate: daysAgo(5) }), A);
    await prisma.$executeRaw(Prisma.sql`UPDATE "ReportSchedule" SET "nextRunAt" = now() - interval '3 days' - interval '1 hour' WHERE "id" = ${s.id}`);
    const id = await scheduler.claimNext();
    const r = await run(id as string);
    assert.ok(r.skippedOccurrences >= 2 && r.skippedOccurrences <= 3, String(r.skippedOccurrences));
    assert.ok(new Date((await sched(s.id)).nextRunAt).getTime() > Date.now());
    await runner.execute(r.id);
  });

  test('a one-time schedule ends after its run', async () => {
    const s = await schedules.create(base({ frequency: 'once', startDate: tomorrow() }), A);
    // Its time comes: the once-date is now in the past (stored occurrence unchanged).
    await prisma.$executeRaw(Prisma.sql`UPDATE "ReportSchedule" SET "startDate" = "startDate" - 2, "nextRunAt" = "nextRunAt" - interval '2 days' WHERE "id" = ${s.id}`);
    const id = await scheduler.claimNext();
    await runner.execute(id as string);
    const after1 = await sched(s.id);
    assert.equal(after1.status, 'ended');
    assert.equal(after1.nextRunAt, null);
  });

  test('Run Now sends to the recipients and does NOT move the next run; Test Email goes only to me, marked [Test], schedule untouched', async () => {
    const s = await schedules.create(base({ format: 'pdf' }), A);
    const before1 = await sched(s.id);
    const r = await scheduler.runNow(s.id, A);
    assert.equal(r.kind, 'manual');
    assert.equal(r.status, 'succeeded');
    assert.match(r.fileName, /\.pdf$/);
    assert.equal((await sched(s.id)).nextRunAt.getTime(), before1.nextRunAt.getTime());
    assert.equal((await sched(s.id)).lastRunStatus, 'succeeded');
    sink.reset();
    const t = await scheduler.testEmail(s.id, A);
    assert.equal(t.kind, 'test');
    assert.equal(t.status, 'succeeded');
    assert.deepEqual(sink.messages[0].to, [A.email]);
    assert.match(sink.messages[0].data, /Subject: \[Test\] Daily styles/);
    const after1 = await sched(s.id);
    assert.equal(after1.nextRunAt.getTime(), before1.nextRunAt.getTime());
    assert.equal(after1.lastRunAt.getTime(), (await run(r.id)).startedAt.getTime()); // a test is not "the last run"
  });

  test('CSV output; a recipient refused by the server → partial, the others still get it', async () => {
    const s = await schedules.create(base({ format: 'csv', to: ['merch@a.test', 'gone@a.test'], cc: [] }), A);
    sink.behaviour.rejectRcpt = ['gone@a.test'];
    const r = await scheduler.runNow(s.id, A);
    assert.equal(r.status, 'partial');
    assert.equal(r.deliveryStatus, 'sent');
    assert.match(r.errorMessage, /gone@a\.test/);
    assert.deepEqual(sink.messages[0].to, ['merch@a.test']);
    assert.match(sink.messages[0].data, /text\/csv/);
  });

  test('a temporary refusal before the message is handed over is retried (backoff) and then succeeds', async () => {
    const s = await schedules.create(base(), A);
    sink.behaviour.tempFailMail = 1;
    const r = await scheduler.runNow(s.id, A);
    assert.equal(r.status, 'succeeded');
    assert.equal(r.attempts, 2);
    assert.equal(sink.messages.length, 1);
  });

  test('a connection lost during DATA is AMBIGUOUS: not retried; a manual retry needs explicit confirmation', async () => {
    const s = await schedules.create(base(), A);
    sink.behaviour.dropInData = true;
    const r = await scheduler.runNow(s.id, A);
    assert.equal(r.generationStatus, 'succeeded');
    assert.equal(r.deliveryStatus, 'ambiguous');
    assert.equal(r.status, 'failed');
    assert.equal(r.attempts, 1);
    sink.behaviour.dropInData = false;
    const e = await rejects(scheduler.retry(r.id, A), /may already have been delivered/, 409);
    assert.equal(e.response.errors.code, 'AMBIGUOUS_DELIVERY');
    const again = await scheduler.retry(r.id, A, { confirmAmbiguous: true });
    assert.equal(again.kind, 'retry');
    assert.equal(again.retryOf, r.id);
    assert.equal(again.status, 'succeeded');
    await rejects(scheduler.retry(r.id, A, { confirmAmbiguous: true }), /already retried/);
    await rejects(scheduler.retry(again.id, A), /succeeded/);
  });

  test('wrong mailbox password: report generated, delivery failed (separately recorded), mailbox flagged', async () => {
    const bad = (await accounts.create(smtp({ password: 'wrong-now' }), A)).id;
    const s = await schedules.create(base({ emailAccountId: bad }), A);
    const r = await scheduler.runNow(s.id, A);
    assert.equal(r.generationStatus, 'succeeded');
    assert.equal(r.deliveryStatus, 'failed');
    assert.equal(r.errorCategory, 'auth');
    assert.equal((await accounts.get(bad, A)).status, 'reauth-required');
    // A mailbox still used by a schedule cannot be disconnected.
    await rejects(accounts.disconnect(bad, A), /still send from this account/, 409);
    await schedules.remove(s.id, A);
    await accounts.disconnect(bad, A);
    const [row] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "secret", "status" FROM "EmailAccount" WHERE "id" = ${bad}`);
    assert.equal(row.secret, null);
    assert.equal(row.status, 'disconnected');
    // History kept.
    assert.equal((await run(r.id)).id, r.id);
  });

  test('the owner losing export rights: the run fails (nothing sent) and the schedule is DISABLED until an authorised user saves it', async () => {
    const owner = await user(A.companyId, A.branchId, ['report-schedules:view', 'report-schedules:create', 'report-schedules:update', 'report-schedules:run', 'plm-reports:view', 'plm-reports:export']);
    await accounts.setAccess(acctA, { userId: owner.id, canSend: true }, A);
    const s = await schedules.create(base(), owner);
    await prisma.userRole.deleteMany({ where: { userId: owner.id } });
    await prisma.userRole.create({ data: { userId: owner.id, roleId: await role(['report-schedules:view', 'report-schedules:run', 'plm-reports:view']) } });
    await makeDue(s.id);
    const id = await scheduler.claimNext();
    const r = await runner.execute(id as string);
    assert.equal(r.status, 'failed');
    assert.equal(r.errorCategory, 'permission');
    assert.equal(r.deliveryStatus, 'skipped');
    assert.equal(sink.messages.length, 0);
    const s1 = await sched(s.id);
    assert.equal(s1.status, 'disabled');
    assert.match(s1.statusReason, /can no longer export/);
    await rejects(schedules.resume(s.id, A), /stopped/);
    await rejects(scheduler.runNow(s.id, A), /stopped/);
    // Saved by A (who has the rights) → A becomes the owner and it is active again.
    const fixed = await schedules.update(s.id, {}, A);
    assert.equal(fixed.status, 'active');
    assert.equal(fixed.owner.id, A.id);
  });

  test('a company whose subscription is not active sends nothing (the schedule is not disabled)', async () => {
    const s = await schedules.create(base(), A);
    await prisma.company.update({ where: { id: A.companyId }, data: { subscriptionStatus: 'Inactive' } });
    try {
      const r = await scheduler.runNow(s.id, A);
      assert.equal(r.errorCategory, 'license');
      assert.equal(sink.messages.length, 0);
      assert.equal((await sched(s.id)).status, 'active');
    } finally {
      await prisma.company.update({ where: { id: A.companyId }, data: { subscriptionStatus: 'Active' } });
    }
  });

  test('a run left "running" by a crash: interrupted while sending → ambiguous (never auto re-sent)', async () => {
    const s = await schedules.create(base(), A);
    const [r] = await prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "ReportScheduleRun" ("scheduleId", "companyId", "occurrenceKey", "kind", "startedAt", "stage", "generationStatus", "reportId", "format")
      VALUES (${s.id}, ${A.companyId}, 'crash-1', 'scheduled', now() - interval '2 hours', 'sending', 'succeeded', ${reportA}, 'xlsx') RETURNING "id"`);
    await scheduler.recoverInterrupted();
    const x = await run(r.id);
    assert.equal(x.status, 'failed');
    assert.equal(x.deliveryStatus, 'ambiguous');
    assert.equal(x.errorCategory, 'interrupted');
  });

  test('pause stops runs; resume starts from now (missed runs are not sent later); delete keeps history', async () => {
    const s = await schedules.create(base({ startDate: daysAgo(2) }), A);
    await schedules.pause(s.id, A);
    await makeDue(s.id, 86_400_000);
    assert.equal(await scheduler.claimNext().then(async (id) => (id ? (await run(id)).scheduleId : null)) === s.id, false);
    const resumed = await schedules.resume(s.id, A);
    assert.equal(resumed.status, 'active');
    assert.ok(new Date(resumed.nextRunAt).getTime() > Date.now());
    const r = await scheduler.runNow(s.id, A);
    await schedules.remove(s.id, A);
    await rejects(schedules.get(s.id, A), /not found/);
    assert.equal((await run(r.id)).scheduleId, s.id);
    const hist = await schedules.runs(A, { scheduleId: s.id });
    assert.equal(hist.total, 1);
  });

  test('company isolation: B cannot see, edit, run, test or retry A\'s schedules or runs', async () => {
    const s = await schedules.create(base(), A);
    const r = await scheduler.runNow(s.id, A);
    await rejects(schedules.get(s.id, B), /not found/);
    await rejects(schedules.update(s.id, { name: 'x' }, B), /not found/);
    await rejects(scheduler.runNow(s.id, B), /not found/);
    await rejects(scheduler.testEmail(s.id, B), /not found/);
    await rejects(scheduler.retry(r.id, B), /not found/);
    assert.ok(!(await schedules.list(B)).some((x) => x.id === s.id));
    assert.ok(!(await schedules.runs(B)).rows.some((x: any) => x.id === r.id));
    const dash = await schedules.dashboard(B);
    assert.equal(dash.schedules.total, 0);
  });

  test('dashboard counts come from real rows', async () => {
    const d = await schedules.dashboard(A);
    const [{ n }] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "ReportSchedule" WHERE "companyId" = ${A.companyId} AND "deletedAt" IS NULL`);
    assert.equal(d.schedules.total, n);
    assert.ok(d.last30Days.sent >= 1);
    assert.ok(d.nextRun);
  });
});
