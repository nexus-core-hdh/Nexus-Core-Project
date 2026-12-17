# Scheduled Reports and Email Accounts (Phase 1)

Reports → **Scheduled Reports** emails a saved Report Builder report (PDF / XLSX / CSV) on a schedule.
Communication → **Email Accounts** holds the company SMTP mailboxes that send them.

Phase 1 is **send only, SMTP only**. Mailbox sync, threads, and Gmail / Microsoft 365 / Zoho OAuth sign-in are Phase 2. Until then, those providers connect through their SMTP server with an app password.

## Where the code is

| Part | Location |
|---|---|
| Migration (raw-SQL tables, not in `schema.prisma`) | `nexuscore-backend/prisma/migrations/20261217000000_email_accounts_report_schedules/` |
| Secret encryption | `src/common/security/secret-box.ts` |
| Email accounts | `src/modules/email/` (service, controller, SMTP transport and error classification) |
| Schedules | `src/modules/report-schedules/` — `recurrence.ts`, `report-schedules.service.ts` (CRUD and validation), `report-scheduler.service.ts` (worker), `report-schedule-runner.service.ts` (one run) |
| Screens | `frontend/components/email/`, pages under `app/[company]/(auth)/communication` and `app/[company]/(auth)/reports` |
| Menu entries | `frontend/lib/email/nav.ts` (merged on the client; no menu-items rows) |
| Tests | `nexuscore-backend/test/report-schedules/` (`npm run test:report-schedules`) and `frontend/scripts/email-schedules.browser.test.mjs` |

If the tables are missing, every route answers **503** with a message naming the migration. The rest of the app keeps working.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NEXUSCORE_SECRETS_KEY` | none | 32 random bytes, base64. Encrypts mailbox passwords (AES-256-GCM). Without it, no mailbox can be added and the screen says so. |
| `REPORT_SCHEDULER_ENABLED` | `true` | Runs the worker in this API process. Off when `NODE_ENV=test`. |
| `REPORT_SCHEDULER_INTERVAL_MS` | `30000` | How often the worker looks for due schedules. |
| `REPORT_SCHEDULER_STALE_MINUTES` | `30` | After this long, a run still marked *running* is treated as interrupted. |
| `REPORT_SCHEDULE_MAX_ATTACHMENT_MB` | `15` | Larger reports fail with a clear message instead of being sent. |

### The encryption key

- **Generate it:** `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Store it as a secret on the server, never in git or in these docs.
- **Keep it:** if the key is lost or changed, saved passwords can no longer be decrypted. The affected mailboxes show an error until someone re-enters their password; nothing is sent with a wrong credential.
- **Never sent out:** the password is never returned by the API, written to the audit log (it is recorded as `[encrypted]`), or sent to the browser. The browser only sees `hasCredential`.

## Permissions

**Scheduled Reports**

- Rights are `report-schedules:view / create / update / delete / run`. `run` covers Run now, Test email and Retry.
- These rights are synced into the catalog at startup and can be granted per role.
- To save a schedule, the user also needs `view` and `export` on that report's module (for example `legacy-erp-reports`) and send rights on the chosen mailbox.

**Email Accounts**

| Right | Allows |
|---|---|
| `email-accounts:view` | See all accounts |
| `email-accounts:create` | Connect an account |
| `email-accounts:update` | Mailbox administrator: every mailbox, plus Make default |
| `email-accounts:delete` | Disconnect |

Rights can also be given per mailbox (Read / Send / Manage) to a user or a role, using the people icon on the Email Accounts screen.

**At run time**

- Each run is checked again against the schedule owner's rights. The owner is whoever saved it last.
- If the owner lost a right or left the company, or the mailbox was disconnected, the run fails. The schedule is then **stopped** and the reason is shown, so it does not keep failing quietly.
- Saving the schedule again (by an authorized user) restarts it.

## How a schedule runs

- **Due runs are database-driven.**
  - Due schedules are claimed with `FOR UPDATE SKIP LOCKED`.
  - Each occurrence has a unique key `(scheduleId, occurrenceKey)`, so two API processes never send the same occurrence twice.
- **Missed runs.** After downtime, *one* catch-up run is sent, not one per missed occurrence. The run history shows how many occurrences were skipped.
- **Time zones.** Times are wall-clock times in the schedule's own IANA time zone.
- **Daylight saving.**
  - A time that does not exist (spring forward) runs at the first valid minute after it.
  - A time that happens twice (fall back) runs once, at the first occurrence.
- **Short months.** Monthly or yearly runs on day 29–31 use the month's last day when the month is shorter.
- **Retries — only when no message can have left.** Only a failure before the server accepted the connection is retried automatically: at most 3 attempts, with backoff.
  - A refused recipient is reported and the run is marked *partly sent*.
  - A wrong password stops the schedule and marks the mailbox *Sign-in failed*.
- **Uncertain delivery.**
  - If the connection drops after sending started, delivery is **ambiguous**: the email may already have arrived.
  - It is never retried automatically.
  - A manual Retry asks the user to confirm, warning that a duplicate is possible.
- **Interrupted runs.** A run interrupted while sending (for example, the process died) is marked ambiguous for the same reason.

## A company mail server with its own (self-signed) certificate

Migration `20261217020000_email_account_tls_pin` lets a mailbox administrator trust **one exact certificate** for one mailbox. It adds six nullable columns to `EmailAccount`.

- **Showing the certificate.** When **Test** fails because of the certificate, the Certificate dialog opens. It shows the certificate the server presents now, read with EHLO → STARTTLS → handshake only. No password and no message are sent.
- **Trusting it.** A mailbox administrator (`email-accounts:update`) confirms with their mail administrator that the SHA-256 fingerprint is the server's. Then they press **Trust this certificate**.
  - The server re-reads the certificate and stores it only if it still has the reviewed fingerprint.
  - The action is recorded in the audit log.
- **What changes for the connection.** Encryption and verification stay on.
  - The trusted certificate is the only accepted authority, and the server's certificate must have exactly that fingerprint.
  - The host *name* is not compared; the fingerprint is stronger. This is what allows connecting by IP address.
- **When the certificate changes.** A different certificate is refused and nothing is sent. Test says the certificate has changed. This happens when the certificate is renewed, or when someone may be intercepting the connection.
- **Server changes.** Changing the host, port or TLS mode forgets the trust. **Remove trust** forgets it too.
- **Never offered:** turning certificate checks off. That would send the mailbox password readable on the network.
- **Rollback:** drop the six `tls*` columns. Mailboxes then need a certificate from a recognized authority again.

## Test email and Run now

- **Test email** generates the real report and sends it only to the requesting user's own address, with `[Test]` in the subject. It does not change the schedule or its last-run status.
- **Run now** sends to all recipients immediately, after a confirmation.

## Rollback

The first migration only adds four tables (`EmailAccount`, `EmailAccountAccess`, `ReportSchedule`, `ReportScheduleRun`) and touches no existing table.

1. Set `REPORT_SCHEDULER_ENABLED=false`, or deploy the previous build.
2. If the tables must go, drop them in this order: `ReportScheduleRun`, `ReportSchedule`, `EmailAccountAccess`, `EmailAccount`. Then delete the migration's row from `_prisma_migrations`.
3. Dropping them loses only the schedules, mailboxes and run history created since. A backup taken before the migration restores the earlier state.

## What has been verified

- **Real SMTP traffic:** a local test SMTP server on 127.0.0.1 covered sign-in, refused recipients, temporary failures, and a connection dropped mid-message. These are not mocks.
- **Not yet tested:** sending through a real provider (your company's SMTP server, Gmail, or Microsoft 365). Before relying on it, add the mailbox, press **Test**, then **Test email** on a schedule.
