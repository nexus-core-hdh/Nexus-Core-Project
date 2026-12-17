-- Email accounts + Scheduled Reports (Phase 1), user decisions 2026-12-17 (memory: email-report-scheduling-decisions).
-- Four new tables; NO existing table is altered.
--   • EmailAccount        — a company's sending mailbox (Phase 1: SMTP; the provider column is ready for Gmail /
--                           Microsoft 365 / Zoho OAuth in Phase 2). The credential is stored ENCRYPTED in "secret"
--                           (AES-256-GCM, server key NEXUSCORE_SECRETS_KEY — src/common/security/secret-box.ts) and is
--                           never returned to a client. Disconnecting keeps the row (history, audit) and wipes the secret.
--   • EmailAccountAccess  — who may read / send from / manage a mailbox: one user OR one role per row. ERP access
--                           alone grants nothing; holders of email-accounts:update manage every mailbox of their company.
--   • ReportSchedule      — a saved Report Builder report (ReportDefinition) generated on a recurrence in an explicit
--                           IANA time zone and emailed from an EmailAccount. Deleting marks deletedAt (runs stay).
--   • ReportScheduleRun   — one row per attempt (scheduled / manual / test / retry). (scheduleId, occurrenceKey) is
--                           unique, so two workers can never both run the same occurrence. Report generation and email
--                           delivery are recorded separately.
-- Read / written with raw SQL (email/email-schema.ts checks these tables exist); not declared in schema.prisma.
-- Idempotent (IF NOT EXISTS / duplicate_object guards).

CREATE TABLE IF NOT EXISTS "EmailAccount" (
  "id"             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "companyId"      TEXT NOT NULL REFERENCES "Company"("id") ON DELETE CASCADE,
  "provider"       VARCHAR(20) NOT NULL DEFAULT 'smtp',
  "displayName"    VARCHAR(120) NOT NULL,
  "emailAddress"   VARCHAR(254) NOT NULL,
  "smtpHost"       VARCHAR(255),
  "smtpPort"       INTEGER,
  "smtpSecure"     BOOLEAN NOT NULL DEFAULT false,
  "smtpUsername"   VARCHAR(254),
  "imapHost"       VARCHAR(255),
  "imapPort"       INTEGER,
  "imapSecure"     BOOLEAN NOT NULL DEFAULT true,
  "secret"         TEXT,
  "status"         VARCHAR(20) NOT NULL DEFAULT 'untested',
  "isDefault"      BOOLEAN NOT NULL DEFAULT false,
  "lastTestAt"     TIMESTAMPTZ,
  "lastTestOk"     BOOLEAN,
  "lastError"      VARCHAR(500),
  "lastErrorAt"    TIMESTAMPTZ,
  "lastSyncAt"     TIMESTAMPTZ,
  "createdBy"      TEXT,
  "updatedBy"      TEXT,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "disconnectedAt" TIMESTAMPTZ,
  "disconnectedBy" TEXT
);
DO $$ BEGIN
  ALTER TABLE "EmailAccount" ADD CONSTRAINT "CK_EmailAccount_values" CHECK (
    "provider" IN ('smtp', 'gmail', 'microsoft', 'zoho')
    AND "status" IN ('untested', 'active', 'error', 'reauth-required', 'disconnected')
    AND ("smtpPort" IS NULL OR "smtpPort" BETWEEN 1 AND 65535)
    AND ("imapPort" IS NULL OR "imapPort" BETWEEN 1 AND 65535)
    AND ("disconnectedAt" IS NULL OR ("status" = 'disconnected' AND "secret" IS NULL AND NOT "isDefault")));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- One connected account per address per company, and at most one default sender.
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_EmailAccount_address" ON "EmailAccount" ("companyId", lower("emailAddress")) WHERE "disconnectedAt" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_EmailAccount_default" ON "EmailAccount" ("companyId") WHERE "isDefault" AND "disconnectedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "IX_EmailAccount_company" ON "EmailAccount" ("companyId");

CREATE TABLE IF NOT EXISTS "EmailAccountAccess" (
  "id"        TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "accountId" TEXT NOT NULL REFERENCES "EmailAccount"("id") ON DELETE CASCADE,
  "userId"    TEXT REFERENCES "User"("id") ON DELETE CASCADE,
  "roleId"    TEXT REFERENCES "Role"("id") ON DELETE CASCADE,
  "canRead"   BOOLEAN NOT NULL DEFAULT false,
  "canSend"   BOOLEAN NOT NULL DEFAULT false,
  "canManage" BOOLEAN NOT NULL DEFAULT false,
  "createdBy" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
DO $$ BEGIN
  ALTER TABLE "EmailAccountAccess" ADD CONSTRAINT "CK_EmailAccountAccess_subject" CHECK (("userId" IS NULL) <> ("roleId" IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_EmailAccountAccess_user" ON "EmailAccountAccess" ("accountId", "userId") WHERE "userId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_EmailAccountAccess_role" ON "EmailAccountAccess" ("accountId", "roleId") WHERE "roleId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "IX_EmailAccountAccess_user" ON "EmailAccountAccess" ("userId");
CREATE INDEX IF NOT EXISTS "IX_EmailAccountAccess_role" ON "EmailAccountAccess" ("roleId");

CREATE TABLE IF NOT EXISTS "ReportSchedule" (
  "id"             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "companyId"      TEXT NOT NULL REFERENCES "Company"("id") ON DELETE CASCADE,
  "name"           VARCHAR(150) NOT NULL,
  "reportModule"   VARCHAR(40) NOT NULL,
  "reportId"       TEXT NOT NULL,
  "params"         JSONB NOT NULL DEFAULT '{}'::jsonb,
  "format"         VARCHAR(10) NOT NULL,
  "frequency"      VARCHAR(10) NOT NULL,
  "interval"       INTEGER NOT NULL DEFAULT 1,
  "weekdays"       SMALLINT[],
  "monthDay"       SMALLINT,
  "month"          SMALLINT,
  "timeOfDay"      VARCHAR(5) NOT NULL,
  "timezone"       VARCHAR(64) NOT NULL,
  "startDate"      DATE NOT NULL,
  "endDate"        DATE,
  "toRecipients"   TEXT[] NOT NULL DEFAULT '{}',
  "ccRecipients"   TEXT[] NOT NULL DEFAULT '{}',
  "bccRecipients"  TEXT[] NOT NULL DEFAULT '{}',
  "emailAccountId" TEXT REFERENCES "EmailAccount"("id") ON DELETE RESTRICT,
  "subject"        VARCHAR(200) NOT NULL,
  "message"        TEXT,
  "status"         VARCHAR(12) NOT NULL DEFAULT 'active',
  "statusReason"   VARCHAR(300),
  "nextRunAt"      TIMESTAMPTZ,
  "nextRunKey"     VARCHAR(20),
  "lastRunAt"      TIMESTAMPTZ,
  "lastRunStatus"  VARCHAR(12),
  "ownerId"        TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdBy"      TEXT,
  "updatedBy"      TEXT,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  "deletedAt"      TIMESTAMPTZ,
  "deletedBy"      TEXT
);
DO $$ BEGIN
  ALTER TABLE "ReportSchedule" ADD CONSTRAINT "CK_ReportSchedule_values" CHECK (
    "format" IN ('pdf', 'xlsx', 'csv')
    AND "frequency" IN ('once', 'daily', 'weekly', 'monthly', 'yearly')
    AND "interval" BETWEEN 1 AND 366
    AND ("monthDay" IS NULL OR "monthDay" BETWEEN 1 AND 31)
    AND ("month" IS NULL OR "month" BETWEEN 1 AND 12)
    AND "timeOfDay" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND ("endDate" IS NULL OR "endDate" >= "startDate")
    AND "status" IN ('active', 'paused', 'ended', 'disabled')
    AND cardinality("toRecipients") >= 1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "IX_ReportSchedule_company" ON "ReportSchedule" ("companyId") WHERE "deletedAt" IS NULL;
-- The scheduler's due-work scan.
CREATE INDEX IF NOT EXISTS "IX_ReportSchedule_due" ON "ReportSchedule" ("nextRunAt") WHERE "status" = 'active' AND "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS "ReportScheduleRun" (
  "id"                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "scheduleId"        TEXT NOT NULL REFERENCES "ReportSchedule"("id") ON DELETE RESTRICT,
  "companyId"         TEXT NOT NULL REFERENCES "Company"("id") ON DELETE CASCADE,
  "occurrenceKey"     VARCHAR(60) NOT NULL,
  "kind"              VARCHAR(10) NOT NULL,
  "retryOf"           TEXT REFERENCES "ReportScheduleRun"("id") ON DELETE SET NULL,
  "scheduledFor"      TIMESTAMPTZ,
  "startedAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  "finishedAt"        TIMESTAMPTZ,
  "stage"             VARCHAR(12) NOT NULL DEFAULT 'queued',
  "status"            VARCHAR(12) NOT NULL DEFAULT 'running',
  "generationStatus"  VARCHAR(12) NOT NULL DEFAULT 'pending',
  "deliveryStatus"    VARCHAR(12) NOT NULL DEFAULT 'pending',
  "reportId"          TEXT NOT NULL,
  "reportName"        VARCHAR(200),
  "format"            VARCHAR(10) NOT NULL,
  "fileName"          VARCHAR(255),
  "fileSize"          INTEGER,
  "rowCount"          INTEGER,
  "truncated"         BOOLEAN,
  "recipients"        JSONB,
  "emailAccountId"    TEXT REFERENCES "EmailAccount"("id") ON DELETE SET NULL,
  "providerMessageId" VARCHAR(255),
  "attempts"          INTEGER NOT NULL DEFAULT 0,
  "errorCategory"     VARCHAR(30),
  "errorMessage"      VARCHAR(1000),
  "skippedOccurrences" INTEGER NOT NULL DEFAULT 0,
  "triggeredBy"       TEXT
);
DO $$ BEGIN
  ALTER TABLE "ReportScheduleRun" ADD CONSTRAINT "CK_ReportScheduleRun_values" CHECK (
    "kind" IN ('scheduled', 'manual', 'test', 'retry')
    AND "stage" IN ('queued', 'generating', 'sending', 'done')
    AND "status" IN ('running', 'succeeded', 'failed', 'partial')
    AND "generationStatus" IN ('pending', 'succeeded', 'failed')
    AND "deliveryStatus" IN ('pending', 'sent', 'failed', 'ambiguous', 'skipped'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- The duplicate-execution guard: one row per intended occurrence.
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_ReportScheduleRun_occurrence" ON "ReportScheduleRun" ("scheduleId", "occurrenceKey");
CREATE INDEX IF NOT EXISTS "IX_ReportScheduleRun_company" ON "ReportScheduleRun" ("companyId", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "IX_ReportScheduleRun_running" ON "ReportScheduleRun" ("startedAt") WHERE "status" = 'running';
