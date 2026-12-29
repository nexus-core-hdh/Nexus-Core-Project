-- Approval Matrix (user decisions 2026-12-28): multi-level approval, one approver role set per level, chosen by the
-- document's amount band. Raw-SQL tables (not in schema.prisma), read/written by modules/approval/approval-matrix.ts.

-- One screen's amount bands, in order. A band covers amounts up to "upToAmount" (NULL = and above); the first band
-- starts at 0 and each next band starts where the previous one ended. "levels" = [{ "level": 1, "roleIds": ["…"] }, …].
CREATE TABLE IF NOT EXISTS "ApprovalBand" (
  "id"          TEXT PRIMARY KEY,
  "screenKey"   TEXT NOT NULL,
  "sortOrder"   INTEGER NOT NULL,
  "upToAmount"  NUMERIC(18, 2),
  "levels"      JSONB NOT NULL DEFAULT '[]'::jsonb,
  "updatedBy"   TEXT,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "ApprovalBand_screenKey_idx" ON "ApprovalBand" ("screenKey", "sortOrder");

-- One submitted document's walk through its levels. The levels are a snapshot taken at submission, so changing the
-- matrix never re-routes a document already in the queue. "steps" = [{ "level", "userId", "userName", "at", "remarks" }].
CREATE TABLE IF NOT EXISTS "ApprovalProgress" (
  "screenKey"     TEXT NOT NULL,
  "transactionId" TEXT NOT NULL,
  "amount"        NUMERIC(18, 2),
  "bandId"        TEXT,
  "levels"        JSONB NOT NULL DEFAULT '[]'::jsonb,
  "currentLevel"  INTEGER NOT NULL DEFAULT 1,
  "steps"         JSONB NOT NULL DEFAULT '[]'::jsonb,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("screenKey", "transactionId")
);
