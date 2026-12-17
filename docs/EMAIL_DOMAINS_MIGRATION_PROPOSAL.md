# Proposal: Email Domains and sender identities (migration — awaiting approval)

**Status:** proposal only. Nothing is applied. No migration file exists yet.

## What it is for

- A company proves it owns a domain, such as `yourcompany.com`, by publishing a TXT record.
- NexusCore checks it with a server-side DNS lookup.
- Only a company that has verified a domain may send from addresses on it.
- A domain verified by one company cannot be claimed by another.
- MX, SPF, DKIM and DMARC are **read and reported only**. NexusCore never changes DNS and never suggests replacing an existing SPF record. It also never claims that mail for the domain (MX) goes to NexusCore.

## Proposed schema

Two new tables, raw SQL like the Phase 1 tables. **No existing table or column is changed.**

```sql
CREATE TABLE "EmailDomain" (
  "id"                text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "companyId"         text NOT NULL REFERENCES "Company"("id") ON DELETE RESTRICT,
  "domain"            text NOT NULL,            -- lower-case, IDN stored as punycode
  "status"            text NOT NULL DEFAULT 'pending',   -- pending | verified | failed | removed
  "verificationToken" text NOT NULL,            -- random 32 bytes, base64url; TXT at _nexuscore-verify.<domain>
  "verifiedAt"        timestamptz,
  "lastCheckedAt"     timestamptz,
  "lastCheckError"    text,
  "dnsReport"         jsonb,                    -- last MX / SPF / DKIM / DMARC reading (status only)
  "createdBy"         text REFERENCES "User"("id") ON DELETE SET NULL,
  "createdAt"         timestamptz NOT NULL DEFAULT now(),
  "updatedAt"         timestamptz NOT NULL DEFAULT now(),
  "removedAt"         timestamptz,
  CONSTRAINT "CK_EmailDomain_status" CHECK ("status" IN ('pending','verified','failed','removed'))
);
-- one live entry per company and domain
CREATE UNIQUE INDEX "UQ_EmailDomain_company" ON "EmailDomain" ("companyId", lower("domain")) WHERE "removedAt" IS NULL;
-- cross-tenant protection: a domain can be VERIFIED by one company only
CREATE UNIQUE INDEX "UQ_EmailDomain_verified" ON "EmailDomain" (lower("domain")) WHERE "status" = 'verified' AND "removedAt" IS NULL;

CREATE TABLE "EmailSenderIdentity" (
  "id"          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "companyId"   text NOT NULL REFERENCES "Company"("id") ON DELETE RESTRICT,
  "accountId"   text NOT NULL REFERENCES "EmailAccount"("id") ON DELETE RESTRICT,
  "address"     text NOT NULL,                  -- an alias the mailbox may send as
  "displayName" text,
  "domainId"    text REFERENCES "EmailDomain"("id") ON DELETE RESTRICT,
  "status"      text NOT NULL DEFAULT 'active', -- active | disabled
  "createdBy"   text REFERENCES "User"("id") ON DELETE SET NULL,
  "createdAt"   timestamptz NOT NULL DEFAULT now(),
  "updatedAt"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "CK_EmailSenderIdentity_status" CHECK ("status" IN ('active','disabled'))
);
CREATE UNIQUE INDEX "UQ_EmailSenderIdentity" ON "EmailSenderIdentity" ("accountId", lower("address"));
```

## Effect on existing data

- **Additive only.** Nothing is updated, reset, truncated or deleted.
- Existing email accounts and scheduled reports keep working exactly as today, because the new checks below are off until you turn them on.
- **Disconnecting a domain** sets `removedAt` and keeps the row and all send history.

## The decision this needs from you (security-model change)

Should sending require a verified domain? There are three options:

1. **Off (default).** Domains are shown and verified, and sender identities are checked, but unverified-domain mailboxes can still send. *No change for anyone today.*
2. **Warn.** Scheduled Reports show a warning when the sender's domain is not verified.
3. **Enforce.** A company setting, `email.requireVerifiedDomain`, makes a run fail with a clear reason, and the schedule stops, when the sender's domain is not verified by the company. Turning this on can stop existing schedules, which is why it needs your approval.

## Backup and apply

1. Before applying, take a `pg_dump -Fc` of `nexuscore_db` to `Desktop\nexuscore-db-backups\`, the same as for Phase 1.
2. Check the dump's TABLE DATA count.
3. Apply with `prisma migrate deploy` on the **dev DB only**.

## Rollback

```sql
DROP TABLE "EmailSenderIdentity";
DROP TABLE "EmailDomain";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '<this migration>';
```

This loses only domains and identities created since the migration. Everything else is untouched, and the backup restores the earlier state.

## Tests to be written with it

The 14 tests in the brief, using a DNS test double; no real DNS is changed:

- TXT found, missing and wrong.
- Cross-tenant claim refused.
- Case and IDN normalization.
- SPF, DKIM and DMARC reading without any modification.
- Alias authorized versus refused.
- Disconnect keeps history.
- Scheduled Reports validation of mailbox, domain and sender.
- Permission checks.
- No secrets in responses.
