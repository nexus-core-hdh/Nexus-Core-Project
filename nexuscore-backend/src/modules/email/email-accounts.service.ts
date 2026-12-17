import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { openSecret, sealSecret, secretsConfigured, SecretKeyMissingError } from '../../common/security/secret-box';
import { userGrants } from '../../common/security/user-permissions';
import { assertEmailSchedule } from './email-schema';
import { EmailSendError, EmailTransportFactory, OutgoingMail, SendResult, SmtpSettings, classifySendError, classifyTestError, safeError } from './email-transport';

// A company's email accounts (mailboxes) and who may use them.
//
// Rights:
//   • email-accounts:view    — see every account of the company (never its credential).
//   • email-accounts:create  — connect an account.            • email-accounts:delete — disconnect one.
//   • email-accounts:update  — mailbox administrator: edit / test / make default / grant access on every account,
//                              and send from any of them.
//   • Per mailbox (EmailAccountAccess, to a user or a role): canRead, canSend, canManage (edit / test / access).
//   ERP access alone grants nothing on a mailbox.
// Phase 1 connects SMTP accounts (incl. Gmail / Microsoft 365 / Zoho through their SMTP with an app password);
// OAuth connections for those providers arrive in Phase 2 — the provider column is already there.

export const SCREEN = '/communication/email-accounts';
const EMAIL_RE = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[^\s@<>(),;:"\[\]]{2,}$/;
export const isEmail = (s: unknown) => typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s.trim());

export interface AccountUser { id: string; companyId: string }

export interface EmailAccountInput {
  provider?: string;
  displayName?: string;
  emailAddress?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUsername?: string;
  password?: string;
  imapHost?: string | null;
  imapPort?: number | null;
  imapSecure?: boolean;
}

export interface AccessInput { userId?: string | null; roleId?: string | null; canRead?: boolean; canSend?: boolean; canManage?: boolean }

const PUBLIC_COLUMNS = Prisma.sql`a."id", a."provider", a."displayName", a."emailAddress", a."smtpHost", a."smtpPort", a."smtpSecure", a."smtpUsername",
  a."imapHost", a."imapPort", a."imapSecure", a."status", a."isDefault", a."lastTestAt", a."lastTestOk", a."lastError", a."lastErrorAt", a."lastSyncAt",
  a."createdAt", a."updatedAt", a."disconnectedAt", (a."secret" IS NOT NULL) AS "hasCredential",
  a."tlsPinSha256", a."tlsPinSubject", a."tlsPinExpiresAt", a."tlsPinnedAt"`;

@Injectable()
export class EmailAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly transports: EmailTransportFactory,
  ) {}

  // ── rights ──────────────────────────────────────────────────────────────────────────────────────

  /** What the user may do with each account of their company (admin = email-accounts:update). */
  async rights(user: AccountUser) {
    const g = await userGrants(this.prisma, user.id);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."accountId", bool_or(x."canRead") AS "canRead", bool_or(x."canSend") AS "canSend", bool_or(x."canManage") AS "canManage"
      FROM "EmailAccountAccess" x JOIN "EmailAccount" a ON a."id" = x."accountId" AND a."companyId" = ${user.companyId}
      WHERE x."userId" = ${user.id} ${g.roleIds.length ? Prisma.sql`OR x."roleId" IN (${Prisma.join(g.roleIds)})` : Prisma.empty}
      GROUP BY x."accountId"`);
    return {
      view: g.permissions.has('email-accounts:view'),
      create: g.permissions.has('email-accounts:create'),
      admin: g.permissions.has('email-accounts:update'),
      remove: g.permissions.has('email-accounts:delete'),
      perAccount: new Map(rows.filter((r) => r.accountId).map((r) => [r.accountId as string, { read: !!r.canRead, send: !!r.canSend, manage: !!r.canManage }])),
    };
  }

  private async owned(id: string, user: AccountUser, tx: Prisma.TransactionClient | PrismaService = this.prisma, lock = false) {
    const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "EmailAccount" WHERE "id" = ${id} AND "companyId" = ${user.companyId} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
    if (!row) throw new NotFoundException('Email account not found');
    return row;
  }

  private async assertManage(id: string, user: AccountUser) {
    const r = await this.rights(user);
    if (!r.admin && !r.perAccount.get(id)?.manage) throw new ForbiddenException('You cannot manage this email account');
    return r;
  }

  /** Whether the user may send from this (connected) account. */
  async canSend(userId: string, companyId: string, accountId: string): Promise<boolean> {
    const r = await this.rights({ id: userId, companyId });
    if (!r.admin && !r.perAccount.get(accountId)?.send && !r.perAccount.get(accountId)?.manage) return false;
    const [a] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "EmailAccount" WHERE "id" = ${accountId} AND "companyId" = ${companyId} AND "disconnectedAt" IS NULL`);
    return !!a;
  }

  // ── read ────────────────────────────────────────────────────────────────────────────────────────

  /** Accounts the user can see: all (view / admin) or those they hold a right on. Never the credential. */
  async list(user: AccountUser, opts: { includeDisconnected?: boolean } = {}) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    const all = r.view || r.admin;
    const ids = [...r.perAccount.keys()];
    if (!all && !ids.length) return { accounts: [], rights: { create: r.create, admin: r.admin, remove: r.remove, view: r.view }, encryptionReady: secretsConfigured() };
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${PUBLIC_COLUMNS} FROM "EmailAccount" a
      WHERE a."companyId" = ${user.companyId}
        ${opts.includeDisconnected ? Prisma.empty : Prisma.sql`AND a."disconnectedAt" IS NULL`}
        ${all ? Prisma.empty : Prisma.sql`AND a."id" IN (${Prisma.join(ids)})`}
      ORDER BY a."disconnectedAt" NULLS FIRST, a."isDefault" DESC, lower(a."emailAddress")`);
    return {
      accounts: rows.map((a) => {
        const p = r.perAccount.get(a.id);
        return { ...a, my: { send: r.admin || !!p?.send || !!p?.manage, manage: r.admin || !!p?.manage, read: r.admin || !!p?.read || !!p?.manage } };
      }),
      rights: { create: r.create, admin: r.admin, remove: r.remove, view: r.view },
      encryptionReady: secretsConfigured(),
    };
  }

  /** Connected accounts the user may send from (the Scheduled Report form's sender list). */
  async senders(user: AccountUser) {
    const { accounts } = await this.list(user);
    return accounts.filter((a) => a.my.send).map((a) => ({ id: a.id, displayName: a.displayName, emailAddress: a.emailAddress, isDefault: a.isDefault, status: a.status }));
  }

  // ── write ───────────────────────────────────────────────────────────────────────────────────────

  private clean(dto: EmailAccountInput, current?: any) {
    const provider = (dto.provider ?? current?.provider ?? 'smtp').trim();
    if (provider !== 'smtp') {
      throw new BadRequestException('Only SMTP accounts can be connected now. Gmail, Microsoft 365 and Zoho sign-in (OAuth) is not available yet — connect them through their SMTP server with an app password.');
    }
    const displayName = String(dto.displayName ?? current?.displayName ?? '').trim();
    const emailAddress = String(dto.emailAddress ?? current?.emailAddress ?? '').trim();
    const smtpHost = String(dto.smtpHost ?? current?.smtpHost ?? '').trim();
    const smtpPort = Number(dto.smtpPort ?? current?.smtpPort ?? 587);
    const smtpSecure = dto.smtpSecure ?? current?.smtpSecure ?? smtpPort === 465;
    const smtpUsername = String(dto.smtpUsername ?? current?.smtpUsername ?? emailAddress).trim();
    const imapHost = dto.imapHost === undefined ? current?.imapHost ?? null : (String(dto.imapHost ?? '').trim() || null);
    const imapPort = dto.imapPort === undefined ? current?.imapPort ?? null : (dto.imapPort == null || (dto.imapPort as any) === '' ? null : Number(dto.imapPort));
    const imapSecure = dto.imapSecure ?? current?.imapSecure ?? true;
    const errors: string[] = [];
    if (!displayName || displayName.length > 120) errors.push('Name is required (up to 120 characters)');
    if (!isEmail(emailAddress)) errors.push('Email address is not valid');
    if (!smtpHost || smtpHost.length > 255 || /[\s/]/.test(smtpHost)) errors.push('SMTP server is required (a host name, e.g. smtp.example.com)');
    else if (smtpHost.includes('@')) errors.push('SMTP server must be the mail server host name (e.g. smtp.gmail.com), not an email address');
    if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) errors.push('SMTP port must be 1–65535');
    if (!smtpUsername) errors.push('SMTP user name is required');
    if (imapPort != null && (!Number.isInteger(imapPort) || imapPort < 1 || imapPort > 65535)) errors.push('IMAP port must be 1–65535');
    if (errors.length) throw new BadRequestException({ message: errors[0], errors });
    return { provider, displayName, emailAddress, smtpHost, smtpPort, smtpSecure: !!smtpSecure, smtpUsername, imapHost, imapPort, imapSecure: !!imapSecure };
  }

  private seal(password: string) {
    try {
      return sealSecret({ password });
    } catch (e) {
      if (e instanceof SecretKeyMissingError) throw new ServiceUnavailableException(e.message);
      throw e;
    }
  }

  private conflict(e: any): never {
    const m = String(e?.message ?? '');
    if (m.includes('UQ_EmailAccount_address') || (m.includes('23505') && m.includes('emailAddress'))) throw new ConflictException('This email address is already connected for your company');
    throw e;
  }

  async create(dto: EmailAccountInput, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    if (!r.create) throw new ForbiddenException('You cannot connect email accounts');
    const v = this.clean(dto);
    const password = String(dto.password ?? '');
    if (!password) throw new BadRequestException('Password (or app password) is required');
    const secret = this.seal(password);
    const id = await this.prisma.$transaction(async (tx) => {
      const [{ n }] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "EmailAccount" WHERE "companyId" = ${user.companyId} AND "disconnectedAt" IS NULL AND "isDefault"`);
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "EmailAccount" ("companyId", "provider", "displayName", "emailAddress", "smtpHost", "smtpPort", "smtpSecure", "smtpUsername",
          "imapHost", "imapPort", "imapSecure", "secret", "isDefault", "createdBy", "updatedBy")
        VALUES (${user.companyId}, ${v.provider}, ${v.displayName}, ${v.emailAddress}, ${v.smtpHost}, ${v.smtpPort}, ${v.smtpSecure}, ${v.smtpUsername},
          ${v.imapHost}, ${v.imapPort}, ${v.imapSecure}, ${secret}, ${Number(n) === 0}, ${user.id}, ${user.id})
        RETURNING "id"`).catch((e) => this.conflict(e));
      await this.audit.record({
        userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: row.id, action: 'create',
        documentNo: v.emailAddress, after: { ...v, password: '[encrypted]' },
      }, tx);
      return row.id as string;
    });
    return this.get(id, user);
  }

  async get(id: string, user: AccountUser) {
    const { accounts } = await this.list(user, { includeDisconnected: true });
    const a = accounts.find((x) => x.id === id);
    if (!a) throw new NotFoundException('Email account not found');
    return a;
  }

  async update(id: string, dto: EmailAccountInput, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    await this.prisma.$transaction(async (tx) => {
      const cur = await this.owned(id, user, tx, true);
      if (cur.disconnectedAt) throw new BadRequestException('This account is disconnected; connect it again as a new account');
      const v = this.clean(dto, cur);
      const newSecret = dto.password ? this.seal(String(dto.password)) : null;
      const connectionChanged = newSecret || v.smtpHost !== cur.smtpHost || v.smtpPort !== cur.smtpPort || v.smtpSecure !== cur.smtpSecure
        || v.smtpUsername !== cur.smtpUsername || v.emailAddress.toLowerCase() !== String(cur.emailAddress).toLowerCase();
      // A trusted certificate belongs to one server: another host / port / TLS mode forgets it.
      const serverChanged = v.smtpHost !== cur.smtpHost || v.smtpPort !== cur.smtpPort || v.smtpSecure !== cur.smtpSecure;
      await tx.$executeRaw(Prisma.sql`
        UPDATE "EmailAccount" SET "displayName" = ${v.displayName}, "emailAddress" = ${v.emailAddress}, "smtpHost" = ${v.smtpHost}, "smtpPort" = ${v.smtpPort},
          "smtpSecure" = ${v.smtpSecure}, "smtpUsername" = ${v.smtpUsername}, "imapHost" = ${v.imapHost}, "imapPort" = ${v.imapPort}, "imapSecure" = ${v.imapSecure},
          "secret" = COALESCE(${newSecret}, "secret"),
          "status" = CASE WHEN ${!!connectionChanged} THEN 'untested' ELSE "status" END,
          "tlsPinSha256" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinSha256" END, "tlsPinCert" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinCert" END,
          "tlsPinSubject" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinSubject" END, "tlsPinExpiresAt" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinExpiresAt" END,
          "tlsPinnedBy" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinnedBy" END, "tlsPinnedAt" = CASE WHEN ${serverChanged} THEN NULL ELSE "tlsPinnedAt" END,
          "updatedBy" = ${user.id}, "updatedAt" = now()
        WHERE "id" = ${id}`).catch((e) => this.conflict(e));
      const strip = (x: any) => ({ displayName: x.displayName, emailAddress: x.emailAddress, smtpHost: x.smtpHost, smtpPort: x.smtpPort, smtpSecure: x.smtpSecure, smtpUsername: x.smtpUsername, imapHost: x.imapHost, imapPort: x.imapPort });
      await this.audit.record({
        userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'update', documentNo: v.emailAddress,
        before: strip(cur), after: { ...strip(v), ...(newSecret ? { password: '[changed, encrypted]' } : {}) },
      }, tx);
    });
    return this.get(id, user);
  }

  /** The SMTP settings with the decrypted credential — server-side only, never returned by a route. */
  private settingsOf(a: any): SmtpSettings {
    if (!a.secret) throw new EmailSendError('config', 'This account has no stored credential; enter its password again', false);
    let password: string;
    try {
      password = openSecret<{ password: string }>(a.secret).password;
    } catch (e) {
      throw new EmailSendError('config', e instanceof SecretKeyMissingError ? e.message : 'The stored credential cannot be read with the server key; enter the password again', false);
    }
    const pin = a.tlsPinSha256 && a.tlsPinCert ? { sha256: a.tlsPinSha256, certPem: a.tlsPinCert } : null;
    return { host: a.smtpHost, port: a.smtpPort, secure: a.smtpSecure, username: a.smtpUsername, password, pin };
  }

  private async recordHealth(id: string, ok: boolean, error: string | null, opts: { test?: boolean; authFailed?: boolean } = {}) {
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "EmailAccount" SET
        "status" = CASE WHEN "disconnectedAt" IS NOT NULL THEN "status" WHEN ${ok} THEN 'active' WHEN ${!!opts.authFailed} THEN 'reauth-required' ELSE 'error' END,
        "lastTestAt" = CASE WHEN ${!!opts.test} THEN now() ELSE "lastTestAt" END,
        "lastTestOk" = CASE WHEN ${!!opts.test} THEN ${ok} ELSE "lastTestOk" END,
        "lastError" = CASE WHEN ${ok} THEN "lastError" ELSE ${error} END,
        "lastErrorAt" = CASE WHEN ${ok} THEN "lastErrorAt" ELSE now() END
      WHERE "id" = ${id}`);
  }

  /** Signs in to the SMTP server (no message is sent) and records the result. */
  async test(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    const a = await this.owned(id, user);
    if (a.disconnectedAt) throw new BadRequestException('This account is disconnected');
    let ok = false;
    let message: string;
    let authFailed = false;
    let certificate = false;
    try {
      await this.transports.verify(this.settingsOf(a));
      ok = true;
      message = 'Connected: the mail server accepted the sign-in.';
    } catch (e: any) {
      authFailed = e?.code === 'EAUTH';
      const c = classifyTestError(e);
      message = c.message;
      certificate = c.category === 'certificate';
    }
    await this.recordHealth(id, ok, ok ? null : message, { test: true, authFailed });
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'test', documentNo: a.emailAddress, after: { ok } });
    // "result", not "message": the global response interceptor lifts a payload's message into the envelope.
    return { ok, result: message, certificate, account: await this.get(id, user) };
  }

  async setDefault(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    if (!r.admin) throw new ForbiddenException('Only a mailbox administrator can choose the default sending account');
    await this.prisma.$transaction(async (tx) => {
      const a = await this.owned(id, user, tx, true);
      if (a.disconnectedAt) throw new BadRequestException('This account is disconnected');
      await tx.$executeRaw(Prisma.sql`UPDATE "EmailAccount" SET "isDefault" = false WHERE "companyId" = ${user.companyId} AND "isDefault" AND "id" <> ${id}`);
      await tx.$executeRaw(Prisma.sql`UPDATE "EmailAccount" SET "isDefault" = true, "updatedBy" = ${user.id}, "updatedAt" = now() WHERE "id" = ${id}`);
      await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'set-default', documentNo: a.emailAddress }, tx);
    });
    return this.get(id, user);
  }

  // ── trusting a server's own certificate (pinning) ─────────────────────────────────────────────────

  /** The certificate the account's server presents now (no sign-in, nothing sent). Mailbox managers may look. */
  async inspectCertificate(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    const a = await this.owned(id, user);
    if (a.disconnectedAt) throw new BadRequestException('This account is disconnected');
    let c;
    try {
      c = await this.transports.inspectCertificate(a.smtpHost, a.smtpPort, a.smtpSecure);
    } catch (e) {
      throw new BadRequestException(classifyTestError(e).message);
    }
    const { pem: _pem, ...cert } = c;
    const others = await this.sameServer(a);
    return {
      ...cert, expired: new Date(c.validTo) < new Date(), pinned: a.tlsPinSha256 === c.sha256, pinnedSha256: a.tlsPinSha256 ?? null,
      // Other mailboxes of this company on the same server (host, port, TLS mode) — and whether they trust this certificate.
      sameServer: others.map((o) => ({ id: o.id, emailAddress: o.emailAddress, trustsThis: o.tlsPinSha256 === c.sha256 })),
    };
  }

  /**
   * Trusts exactly the certificate the server presents now — only if it is the one the administrator reviewed (same
   * fingerprint), so a certificate swapped in between is never trusted. Mailbox administrators only (route-checked).
   */
  private sameServer(a: any) {
    return this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "id", "emailAddress", "tlsPinSha256" FROM "EmailAccount"
      WHERE "companyId" = ${a.companyId} AND "id" <> ${a.id} AND "disconnectedAt" IS NULL
        AND lower("smtpHost") = lower(${a.smtpHost}) AND "smtpPort" = ${a.smtpPort} AND "smtpSecure" = ${a.smtpSecure}
      ORDER BY lower("emailAddress")`);
  }

  async trustCertificate(id: string, sha256: string, user: AccountUser, opts: { sameServer?: boolean } = {}) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    if (!r.admin) throw new ForbiddenException('Only a mailbox administrator can trust a server certificate');
    const want = String(sha256 ?? '').trim().toUpperCase();
    if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(want)) throw new BadRequestException('Give the SHA-256 fingerprint of the certificate you reviewed');
    const a = await this.owned(id, user);
    if (a.disconnectedAt) throw new BadRequestException('This account is disconnected');
    let c;
    try {
      c = await this.transports.inspectCertificate(a.smtpHost, a.smtpPort, a.smtpSecure);
    } catch (e) {
      throw new BadRequestException(classifyTestError(e).message);
    }
    if (c.sha256 !== want) throw new ConflictException('The server now presents a different certificate than the one you reviewed. Review it again before trusting it.');
    if (new Date(c.validTo) < new Date()) throw new BadRequestException('This certificate has expired; it cannot be trusted. Ask your mail administrator to renew it.');
    // Optionally the company's other mailboxes on the very same server (the certificate is the server's, not the mailbox's).
    const targets = [{ id, emailAddress: a.emailAddress, tlsPinSha256: a.tlsPinSha256 ?? null },
      ...(opts.sameServer ? (await this.sameServer(a)).filter((o) => o.tlsPinSha256 !== c.sha256) : [])];
    await this.prisma.$transaction(async (tx) => {
      for (const t of targets) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "EmailAccount" SET "tlsPinSha256" = ${c.sha256}, "tlsPinCert" = ${c.pem}, "tlsPinSubject" = ${c.subject.slice(0, 300)},
            "tlsPinExpiresAt" = ${new Date(c.validTo)}, "tlsPinnedBy" = ${user.id}, "tlsPinnedAt" = now(), "status" = 'untested', "updatedBy" = ${user.id}, "updatedAt" = now()
          WHERE "id" = ${t.id} AND "companyId" = ${user.companyId} AND "disconnectedAt" IS NULL`);
        await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: t.id, action: 'trust-certificate', documentNo: t.emailAddress,
          before: { tlsPinSha256: t.tlsPinSha256 }, after: { tlsPinSha256: c.sha256, subject: c.subject, validTo: c.validTo, server: `${a.smtpHost}:${a.smtpPort}`, ...(t.id !== id ? { via: a.emailAddress } : {}) } }, tx);
      }
    });
    return { ...(await this.get(id, user)), alsoTrusted: targets.filter((t) => t.id !== id).map((t) => t.emailAddress) };
  }

  /** Forgets a trusted certificate (connections then need a certificate from a recognized authority again). */
  async untrustCertificate(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    if (!r.admin) throw new ForbiddenException('Only a mailbox administrator can change a trusted certificate');
    const a = await this.owned(id, user);
    if (!a.tlsPinSha256) return this.get(id, user);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "EmailAccount" SET "tlsPinSha256" = NULL, "tlsPinCert" = NULL, "tlsPinSubject" = NULL, "tlsPinExpiresAt" = NULL, "tlsPinnedBy" = NULL, "tlsPinnedAt" = NULL,
        "status" = CASE WHEN "disconnectedAt" IS NULL THEN 'untested' ELSE "status" END, "updatedBy" = ${user.id}, "updatedAt" = now()
      WHERE "id" = ${id}`);
    await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'untrust-certificate', documentNo: a.emailAddress,
      before: { tlsPinSha256: a.tlsPinSha256 }, after: { tlsPinSha256: null } });
    return this.get(id, user);
  }

  /** Disconnects: wipes the credential and keeps the row (history / audit). Refused while a schedule still sends from it. */
  async disconnect(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    const r = await this.rights(user);
    if (!r.remove) throw new ForbiddenException('You cannot disconnect email accounts');
    await this.prisma.$transaction(async (tx) => {
      const a = await this.owned(id, user, tx, true);
      if (a.disconnectedAt) return;
      const using = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "name" FROM "ReportSchedule" WHERE "emailAccountId" = ${id} AND "deletedAt" IS NULL AND "status" IN ('active', 'paused') ORDER BY "name" LIMIT 6`);
      if (using.length) {
        const names = using.slice(0, 5).map((s) => `"${s.name}"`).join(', ') + (using.length > 5 ? ', …' : '');
        throw new ConflictException(`Scheduled reports still send from this account (${names}). Choose another sender for them, or pause / delete them, first.`);
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "EmailAccount" SET "secret" = NULL, "status" = 'disconnected', "isDefault" = false, "disconnectedAt" = now(), "disconnectedBy" = ${user.id}, "updatedAt" = now()
        WHERE "id" = ${id}`);
      await this.audit.record({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'disconnect', documentNo: a.emailAddress }, tx);
    });
    return { disconnected: true };
  }

  // ── access ──────────────────────────────────────────────────────────────────────────────────────

  async listAccess(id: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    await this.owned(id, user);
    return this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."id", x."userId", x."roleId", x."canRead", x."canSend", x."canManage", u."name" AS "userName", u."email" AS "userEmail", r."name" AS "roleName"
      FROM "EmailAccountAccess" x LEFT JOIN "User" u ON u."id" = x."userId" LEFT JOIN "Role" r ON r."id" = x."roleId"
      WHERE x."accountId" = ${id} ORDER BY r."name" NULLS LAST, u."name"`);
  }

  async setAccess(id: string, dto: AccessInput, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    const a = await this.owned(id, user);
    const userId = dto.userId ? String(dto.userId) : null;
    const roleId = dto.roleId ? String(dto.roleId) : null;
    if (!!userId === !!roleId) throw new BadRequestException('Choose either one user or one role');
    // A user must belong to the same company. Roles are shared across companies (Role has no company), but a role
    // grant only ever reaches this company's users: rights() joins the account's company.
    if (userId) {
      const u = await this.prisma.user.findFirst({ where: { id: userId, companyId: user.companyId }, select: { id: true } });
      if (!u) throw new BadRequestException('User not found in your company');
    } else {
      const role = await this.prisma.role.findUnique({ where: { id: roleId! }, select: { id: true } });
      if (!role) throw new BadRequestException('Role not found');
    }
    const canRead = !!dto.canRead, canSend = !!dto.canSend, canManage = !!dto.canManage;
    if (!canRead && !canSend && !canManage) throw new BadRequestException('Give at least one right (read, send or manage), or remove the access');
    const existing = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "id" FROM "EmailAccountAccess" WHERE "accountId" = ${id} AND ${userId ? Prisma.sql`"userId" = ${userId}` : Prisma.sql`"roleId" = ${roleId}`}`);
    if (existing.length) {
      await this.prisma.$executeRaw(Prisma.sql`UPDATE "EmailAccountAccess" SET "canRead" = ${canRead}, "canSend" = ${canSend}, "canManage" = ${canManage}, "updatedAt" = now() WHERE "id" = ${existing[0].id}`);
    } else {
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "EmailAccountAccess" ("accountId", "userId", "roleId", "canRead", "canSend", "canManage", "createdBy")
        VALUES (${id}, ${userId}, ${roleId}, ${canRead}, ${canSend}, ${canManage}, ${user.id})`);
    }
    await this.audit.recordSafe({
      userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'access', documentNo: a.emailAddress,
      after: { userId, roleId, canRead, canSend, canManage },
    });
    return this.listAccess(id, user);
  }

  async removeAccess(id: string, accessId: string, user: AccountUser) {
    await assertEmailSchedule(this.prisma);
    await this.assertManage(id, user);
    const a = await this.owned(id, user);
    const n = await this.prisma.$executeRaw(Prisma.sql`DELETE FROM "EmailAccountAccess" WHERE "id" = ${accessId} AND "accountId" = ${id}`);
    if (!n) throw new NotFoundException('Access entry not found');
    await this.audit.recordSafe({ userId: user.id, companyId: user.companyId, screenKey: SCREEN, entityType: 'EmailAccount', entityId: id, action: 'access-removed', documentNo: a.emailAddress, before: { accessId } });
    return this.listAccess(id, user);
  }

  // ── sending (server-side callers: Scheduled Reports) ────────────────────────────────────────────

  /** Sends from the company's account. Throws EmailSendError (classified); records auth / connection health. */
  async sendFrom(accountId: string, companyId: string, mail: Omit<OutgoingMail, 'from'>): Promise<SendResult & { from: string }> {
    const [a] = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "EmailAccount" WHERE "id" = ${accountId} AND "companyId" = ${companyId}`);
    if (!a) throw new EmailSendError('config', 'The sending email account no longer exists', false);
    if (a.disconnectedAt) throw new EmailSendError('config', `The sending email account ${a.emailAddress} is disconnected`, false);
    const from = a.displayName ? `"${String(a.displayName).replace(/["\\\r\n]/g, '')}" <${a.emailAddress}>` : a.emailAddress;
    try {
      const result = await this.transports.send(this.settingsOf(a), { ...mail, from });
      if (a.status !== 'active') await this.recordHealth(accountId, true, null);
      return { ...result, from: a.emailAddress };
    } catch (e: any) {
      const err = e instanceof EmailSendError ? e : new EmailSendError('ambiguous', safeError(e), false);
      if (err.category === 'auth' || err.category === 'config' || err.category === 'certificate') await this.recordHealth(accountId, false, err.message, { authFailed: err.category === 'auth' });
      throw err;
    }
  }
}
