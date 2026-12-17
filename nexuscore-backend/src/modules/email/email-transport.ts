import { Injectable } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import * as net from 'net';
import * as tls from 'tls';

// Sending through a company's EmailAccount, and what a failure MEANS for a retry.
//
// SMTP is not idempotent: a message the server accepted cannot be "re-sent safely". So a failure is classified by
// HOW FAR the conversation got (nodemailer reports the SMTP command in progress):
//   • before the message body was handed over (connect, TLS, AUTH, MAIL FROM, RCPT TO) — nothing was accepted:
//       network / 4xx → retryable; 5xx → rejected (permanent); EAUTH → authentication (permanent until fixed).
//   • at the end of DATA the server ANSWERED with 4xx → it explicitly did not accept: retryable; 5xx → rejected.
//   • the connection broke while / after the body was sent with no answer → AMBIGUOUS: the server may or may not
//       have accepted it. Never retried automatically (a person decides), so a report is never sent twice by us.
// A provider "accepting" a message (250) is recorded as sent — it does not prove the recipient received or read it.

export type SendErrorCategory = 'auth' | 'connection' | 'rejected' | 'ambiguous' | 'config' | 'certificate';

export class EmailSendError extends Error {
  constructor(readonly category: SendErrorCategory, message: string, readonly retryable: boolean) {
    super(message);
  }
}

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  /** A certificate the mailbox administrator trusted for this server (see pinnedTls). */
  pin?: { sha256: string; certPem: string } | null;
}

/** What the server presented, for the administrator to decide on. Public data only. */
export interface ServerCertificate {
  subject: string;
  issuer: string;
  altNames: string | null;
  validFrom: string;
  validTo: string;
  sha256: string;
  selfSigned: boolean;
  /** Trusted without a pin (recognized authority and matching name)? Then nothing needs trusting. */
  trusted: boolean;
  trustError: string | null;
  pem: string;
}

const dn = (x: any) => (x ? Object.entries(x).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('+') : v}`).join(', ') : '');
const toPem = (raw: Buffer) => `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;

/**
 * TLS options for a pinned account. Verification stays ON: the trusted certificate is the only CA accepted (so the
 * server must prove it holds that certificate's private key), and the server's certificate must have exactly the
 * pinned SHA-256 fingerprint. The host NAME is not compared — the fingerprint is stronger — which is what lets a
 * company's own server be reached by its IP address.
 */
export function pinnedTls(pin: { sha256: string; certPem: string }): tls.ConnectionOptions {
  return {
    ca: [pin.certPem],
    rejectUnauthorized: true,
    checkServerIdentity: (_host, cert) =>
      cert?.fingerprint256 === pin.sha256 ? undefined : Object.assign(new Error('PINNED_CERT_MISMATCH: the server presented a different certificate'), { code: 'PINNED_CERT_MISMATCH' }),
  };
}

export interface OutgoingMail {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
  /** Our own stable Message-ID, so a reconciliation can recognise the message in the mailbox. */
  messageId?: string;
}

export interface SendResult {
  messageId: string | null;
  accepted: string[];
  rejected: string[];
  response: string | null;
}


/** A short, credential-free description of an error for users and logs. */
export function safeError(e: any): string {
  const text = String(e?.response || e?.message || e || 'Unknown error')
    // Node's TLS hint ("try running Node.js with --use-system-ca") is advice for developers, not for the user.
    .replace(/;?\s*if the root CA is installed locally[^.]*\.?/i, '')
    .replace(/\s+/g, ' ').trim();
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function certificateHelp(raw: string) {
  if (/PINNED_CERT_MISMATCH/.test(raw)) {
    return 'The mail server presented a different security certificate than the one trusted for this mailbox, so nothing was sent. '
      + 'If your mail administrator renewed it, review and trust the new certificate (Certificate button); otherwise someone may be intercepting the connection.';
  }
  if (/self[- ]signed/i.test(raw)) {
    return 'The mail server\'s security certificate is self-signed, so it cannot be trusted and nothing was sent. '
      + 'If this is your company\'s own mail server, a mailbox administrator can trust exactly this certificate (Certificate button); '
      + 'otherwise ask your mail administrator for a certificate from a recognized authority.';
  }
  if (/Hostname\/IP does not match|altname/i.test(raw)) {
    return 'The mail server\'s certificate is for a different name than the SMTP server entered here. Enter the server\'s host name exactly as its certificate shows (not its IP address). Nothing was sent.';
  }
  if (/expired|not yet valid/i.test(raw)) return 'The mail server\'s security certificate has expired or is not valid yet. Nothing was sent; ask your mail administrator to renew it.';
  return 'The mail server\'s security certificate could not be verified, so nothing was sent. Ask your mail administrator to install a certificate from a recognized authority.';
}

/** For a connection test (no message is ever sent): the same categories, with no "may have been delivered". */
export function classifyTestError(e: any): EmailSendError {
  const c = classifySendError(e);
  if (c.category !== 'ambiguous') return c;
  return new EmailSendError('connection', `The mail server closed the connection during the test: ${safeError(e)}`, false);
}

export function classifySendError(e: any): EmailSendError {
  if (e instanceof EmailSendError) return e;
  const code = String(e?.code ?? '');
  const status = Number(e?.responseCode ?? 0);
  const msg = safeError(e);
  // The server's TLS certificate was not trusted. The handshake comes before sign-in and before any message, so
  // nothing was sent; retrying cannot help until the certificate (or the server name used) is fixed.
  const certCodes = /^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|ERR_TLS_CERT_ALTNAME_INVALID)$/;
  const certText = /PINNED_CERT_MISMATCH|self[- ]signed certificate|unable to verify the first certificate|certificate has expired|certificate is not yet valid|Hostname\/IP does not match certificate|unable to get (local )?issuer certificate/i;
  if (certCodes.test(code) || certCodes.test(String(e?.cause?.code ?? '')) || certText.test(String(e?.message ?? ''))) {
    return new EmailSendError('certificate', certificateHelp(e?.pinned && !/expired|not yet valid/i.test(String(e?.message ?? '')) ? 'PINNED_CERT_MISMATCH' : String(e?.message ?? '')), false);
  }
  if (code === 'EAUTH') return new EmailSendError('auth', `The mail server refused the sign-in: ${msg}`, false);
  // An SMTP answer is unambiguous: 5xx = refused for good, 4xx = refused for now (nothing was accepted either way).
  // nodemailer reports a refusal at MAIL FROM / RCPT TO as EENVELOPE carrying that answer.
  if (status >= 500) return new EmailSendError('rejected', `The mail server rejected the message: ${msg}`, false);
  if (status >= 400) return new EmailSendError('connection', `The mail server temporarily refused the message: ${msg}`, true);
  if (code === 'EENVELOPE') return new EmailSendError('rejected', `No recipient was accepted: ${msg}`, false);
  // A network error is retried only when the connection was provably never established (refused, unknown host,
  // no greeting). nodemailer's "command" is not reliable here: a socket that breaks in the middle of DATA is still
  // reported as command CONN — so a broken / reset socket or a timeout after connecting is AMBIGUOUS.
  const neverConnected = code === 'ECONNECTION' || code === 'EDNS' || code === 'ECONNREFUSED'
    || (code === 'ETIMEDOUT' && /greeting never received|connection timeout/i.test(String(e?.message ?? '')));
  if (neverConnected) return new EmailSendError('connection', `Could not reach the mail server: ${msg}`, true);
  // Broke during / after DATA with no answer: may have been accepted.
  return new EmailSendError('ambiguous', `The connection to the mail server ended while the message was being sent; it may or may not have been delivered: ${msg}`, false);
}

/** Builds nodemailer transports. Tests replace this provider to point at a local SMTP sink. */
@Injectable()
export class EmailTransportFactory {
  create(s: SmtpSettings): nodemailer.Transporter {
    return nodemailer.createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: s.username ? { user: s.username, pass: s.password } : undefined,
      connectionTimeout: 20_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
      ...(s.pin ? { tls: pinnedTls(s.pin) } : {}),
    });
  }

  /** With a pin, ANY certificate failure means "not the trusted certificate" (a renewed self-signed one fails the CA step first). */
  private mark(s: SmtpSettings, e: any) {
    if (s.pin && e && typeof e === 'object') e.pinned = true;
    return e;
  }

  /**
   * Reads the certificate the server presents (implicit TLS, or STARTTLS after EHLO). Sends no credentials and no
   * message: greeting, EHLO, STARTTLS, handshake, then the connection is closed.
   */
  async inspectCertificate(host: string, port: number, secure: boolean, timeoutMs = 15_000): Promise<ServerCertificate> {
    const servername = net.isIP(host) ? undefined : host;
    const describe = (sock: tls.TLSSocket): ServerCertificate => {
      const c: any = sock.getPeerCertificate(true);
      if (!c || !c.raw) throw new EmailSendError('certificate', 'The mail server did not present a certificate', false);
      return {
        subject: dn(c.subject), issuer: dn(c.issuer), altNames: c.subjectaltname ?? null,
        validFrom: new Date(c.valid_from).toISOString(), validTo: new Date(c.valid_to).toISOString(), sha256: c.fingerprint256,
        selfSigned: c.issuerCertificate === c || dn(c.subject) === dn(c.issuer),
        trusted: sock.authorized, trustError: sock.authorized ? null : String(sock.authorizationError ?? 'not trusted'), pem: toPem(c.raw),
      };
    };
    return new Promise<ServerCertificate>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => fail(new EmailSendError('connection', 'The mail server did not answer in time', true)), timeoutMs);
      const sockets: net.Socket[] = [];
      // Only the outermost socket is destroyed: a TLS socket closes the plain one it wraps (destroying both can crash Node).
      const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); fn(); sockets[sockets.length - 1]?.destroy(); };
      const fail = (e: any) => finish(() => reject(e instanceof EmailSendError ? e : new EmailSendError('connection', `Could not reach the mail server: ${safeError(e)}`, true)));
      const upgrade = (plain?: net.Socket) => {
        const t = tls.connect({ ...(plain ? { socket: plain } : { host, port }), servername, rejectUnauthorized: false });
        sockets.push(t);
        t.on('error', fail);
        t.once('secureConnect', () => { try { const c = describe(t); finish(() => resolve(c)); } catch (e) { fail(e); } });
      };
      if (secure) return upgrade();
      const p = net.connect({ host, port });
      sockets.push(p);
      p.on('error', fail);
      let buf = '';
      let step: 'greet' | 'ehlo' | 'starttls' = 'greet';
      p.on('data', (d) => {
        buf += d.toString('latin1');
        const done = /(^|\r\n)(\d{3}) [^\r\n]*\r\n$/.exec(buf);
        if (!done) return;
        const code = Number(done[2]);
        const text = buf; buf = '';
        if (step === 'greet') { if (code !== 220) return fail(new EmailSendError('connection', `Unexpected greeting: ${text.trim()}`, false)); step = 'ehlo'; p.write('EHLO nexuscore.local\r\n'); return; }
        if (step === 'ehlo') {
          if (code !== 250) return fail(new EmailSendError('connection', `The server refused EHLO: ${text.trim()}`, false));
          if (!/STARTTLS/i.test(text)) return fail(new EmailSendError('config', 'This server does not offer encryption (STARTTLS) on this port', false));
          step = 'starttls'; p.write('STARTTLS\r\n'); return;
        }
        if (code !== 220) return fail(new EmailSendError('connection', `The server refused STARTTLS: ${text.trim()}`, false));
        p.removeAllListeners('data');
        upgrade(p);
      });
    });
  }

  async verify(s: SmtpSettings): Promise<void> {
    const t = this.create(s);
    try {
      await t.verify();
    } catch (e) {
      throw this.mark(s, e);
    } finally {
      t.close();
    }
  }

  async send(s: SmtpSettings, mail: OutgoingMail): Promise<SendResult> {
    const t = this.create(s);
    try {
      const info: any = await t.sendMail({
        from: mail.from, to: mail.to, cc: mail.cc?.length ? mail.cc : undefined, bcc: mail.bcc?.length ? mail.bcc : undefined,
        subject: mail.subject, text: mail.text, html: mail.html, attachments: mail.attachments, messageId: mail.messageId,
      });
      return {
        messageId: info?.messageId ?? mail.messageId ?? null,
        accepted: (info?.accepted ?? []).map(String),
        rejected: (info?.rejected ?? []).map(String),
        response: info?.response ? safeError({ message: info.response }) : null,
      };
    } catch (e) {
      throw classifySendError(this.mark(s, e));
    } finally {
      t.close();
    }
  }
}
