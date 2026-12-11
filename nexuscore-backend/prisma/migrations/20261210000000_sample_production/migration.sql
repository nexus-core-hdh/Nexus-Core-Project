-- Sample Production Tracking, Phase 1 (user decisions 2026-12-10, memory: sample-production-module-decisions).
-- Built on the existing Sample Card + Sampling Flow: a flow task (SampleFlowTask) IS a sample's process.
--   • PlmTemplateLine / SampleFlowTask: the process's own quantity Unit (legacy unit master MD_UnitSetItem —
--     units are never added together) and whether a passing quality inspection is required before the
--     process may hand over or complete. SampleFlowTask also gets its Planned Qty and short-close reason.
--   • SampleProductionEntry   — daily production entries. Input = Good + Rejected + Rework (rework returns to
--     the same process). Entries are never edited or deleted: a correction is a REVERSAL row (negative
--     quantities, reversalOf → the entry it reverses, at most one per entry).
--   • SampleHandover          — a process hands good output to a following process (issued → received /
--     cancelled). The receiver records what it received, accepted and rejected in ITS OWN unit.
--   • SampleInspection        — quality inspections (pass / fail) per process.
--   • SampleProductionAudit   — who did what, when (every write above, plus plan changes / complete / reopen).
-- History is protected: production rows reference their flow / task with ON DELETE RESTRICT.
--
-- STAGED — applied to the development database only when the user says so. Until then the Sample Production
-- screens answer 503 with a clear message (sample-production-schema.ts) and the Sampling Flow works as before.
-- Idempotent (IF NOT EXISTS / duplicate_object guards). Not declared in schema.prisma until applied.

ALTER TABLE "PlmTemplateLine" ADD COLUMN IF NOT EXISTS "unitId" BIGINT;
ALTER TABLE "PlmTemplateLine" ADD COLUMN IF NOT EXISTS "inspectionRequired" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "unitId" BIGINT;
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "unitCode" TEXT;
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "plannedQty" NUMERIC(14, 3);
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "inspectionRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "closeReason" TEXT;
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "completedBy" TEXT;

DO $$ BEGIN
  ALTER TABLE "PlmTemplateLine" ADD CONSTRAINT "FK_PlmTemplateLine_Unit_DbOnly"
    FOREIGN KEY ("unitId") REFERENCES "MD_UnitSetItem"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "FK_SampleFlowTask_Unit_DbOnly"
    FOREIGN KEY ("unitId") REFERENCES "MD_UnitSetItem"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "CK_SampleFlowTask_plannedQty" CHECK ("plannedQty" IS NULL OR "plannedQty" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "SampleProductionEntry" (
  "id"          TEXT PRIMARY KEY,
  "flowId"      TEXT NOT NULL REFERENCES "SampleFlow"("id") ON DELETE RESTRICT,
  "taskId"      TEXT NOT NULL REFERENCES "SampleFlowTask"("id") ON DELETE RESTRICT,
  "entryDate"   DATE NOT NULL,
  "shift"       TEXT,
  "inputQty"    NUMERIC(14, 3) NOT NULL,
  "goodQty"     NUMERIC(14, 3) NOT NULL DEFAULT 0,
  "rejectedQty" NUMERIC(14, 3) NOT NULL DEFAULT 0,
  "reworkQty"   NUMERIC(14, 3) NOT NULL DEFAULT 0,
  "unitCode"    TEXT,
  "team"        TEXT,
  "employeeId"  TEXT REFERENCES "EmployeeCard"("id") ON DELETE SET NULL,
  "machine"     TEXT,
  "remarks"     TEXT,
  "reversalOf"  TEXT UNIQUE REFERENCES "SampleProductionEntry"("id") ON DELETE RESTRICT,
  "reason"      TEXT,
  "requestKey"  TEXT UNIQUE,
  "branchId"    TEXT NOT NULL,
  "createdBy"   TEXT NOT NULL,
  "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "CK_SampleProductionEntry_balance" CHECK ("inputQty" = "goodQty" + "rejectedQty" + "reworkQty"),
  CONSTRAINT "CK_SampleProductionEntry_sign" CHECK (
    ("reversalOf" IS NULL AND "inputQty" > 0 AND "goodQty" >= 0 AND "rejectedQty" >= 0 AND "reworkQty" >= 0)
    OR ("reversalOf" IS NOT NULL AND "inputQty" < 0 AND "goodQty" <= 0 AND "rejectedQty" <= 0 AND "reworkQty" <= 0 AND "reason" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "IX_SampleProductionEntry_flow" ON "SampleProductionEntry"("flowId");
CREATE INDEX IF NOT EXISTS "IX_SampleProductionEntry_task" ON "SampleProductionEntry"("taskId", "entryDate");

CREATE TABLE IF NOT EXISTS "SampleHandover" (
  "id"             TEXT PRIMARY KEY,
  "flowId"         TEXT NOT NULL REFERENCES "SampleFlow"("id") ON DELETE RESTRICT,
  "fromTaskId"     TEXT NOT NULL REFERENCES "SampleFlowTask"("id") ON DELETE RESTRICT,
  "toTaskId"       TEXT NOT NULL REFERENCES "SampleFlowTask"("id") ON DELETE RESTRICT,
  "qty"            NUMERIC(14, 3) NOT NULL CHECK ("qty" > 0),
  "fromUnitCode"   TEXT,
  "issuedOn"       DATE NOT NULL,
  "issuedBy"       TEXT NOT NULL,
  "remarks"        TEXT,
  "status"         TEXT NOT NULL DEFAULT 'issued' CHECK ("status" IN ('issued', 'received', 'cancelled')),
  "receivedOn"     DATE,
  "receivedBy"     TEXT,
  "receivedQty"    NUMERIC(14, 3),
  "acceptedQty"    NUMERIC(14, 3),
  "rejectedQty"    NUMERIC(14, 3),
  "toUnitCode"     TEXT,
  "receiveRemarks" TEXT,
  "cancelledBy"    TEXT,
  "cancelledAt"    TIMESTAMPTZ,
  "requestKey"     TEXT UNIQUE,
  "branchId"       TEXT NOT NULL,
  "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "CK_SampleHandover_received" CHECK (
    "status" <> 'received' OR ("receivedQty" > 0 AND "acceptedQty" >= 0 AND "rejectedQty" >= 0 AND "receivedQty" = "acceptedQty" + "rejectedQty" AND "receivedOn" IS NOT NULL AND "receivedBy" IS NOT NULL)),
  CONSTRAINT "CK_SampleHandover_tasks" CHECK ("fromTaskId" <> "toTaskId")
);
CREATE INDEX IF NOT EXISTS "IX_SampleHandover_flow" ON "SampleHandover"("flowId");
CREATE INDEX IF NOT EXISTS "IX_SampleHandover_from" ON "SampleHandover"("fromTaskId");
CREATE INDEX IF NOT EXISTS "IX_SampleHandover_to" ON "SampleHandover"("toTaskId");

CREATE TABLE IF NOT EXISTS "SampleInspection" (
  "id"                TEXT PRIMARY KEY,
  "flowId"            TEXT NOT NULL REFERENCES "SampleFlow"("id") ON DELETE RESTRICT,
  "taskId"            TEXT NOT NULL REFERENCES "SampleFlowTask"("id") ON DELETE RESTRICT,
  "inspectedOn"       DATE NOT NULL,
  "inspectorId"       TEXT REFERENCES "EmployeeCard"("id") ON DELETE SET NULL,
  "result"            TEXT NOT NULL CHECK ("result" IN ('pass', 'fail')),
  "checklist"         JSONB NOT NULL DEFAULT '[]',
  "defectCategory"    TEXT,
  "defectDescription" TEXT,
  "acceptedQty"       NUMERIC(14, 3) CHECK ("acceptedQty" IS NULL OR "acceptedQty" >= 0),
  "rejectedQty"       NUMERIC(14, 3) CHECK ("rejectedQty" IS NULL OR "rejectedQty" >= 0),
  "reworkRequired"    BOOLEAN NOT NULL DEFAULT false,
  "remarks"           TEXT,
  "requestKey"        TEXT UNIQUE,
  "branchId"          TEXT NOT NULL,
  "createdBy"         TEXT NOT NULL,
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IX_SampleInspection_task" ON "SampleInspection"("taskId", "createdAt");
CREATE INDEX IF NOT EXISTS "IX_SampleInspection_flow" ON "SampleInspection"("flowId");

CREATE TABLE IF NOT EXISTS "SampleProductionAudit" (
  "id"       TEXT PRIMARY KEY,
  "flowId"   TEXT NOT NULL REFERENCES "SampleFlow"("id") ON DELETE RESTRICT,
  "taskId"   TEXT REFERENCES "SampleFlowTask"("id") ON DELETE RESTRICT,
  "action"   TEXT NOT NULL,
  "details"  JSONB NOT NULL DEFAULT '{}',
  "actorId"  TEXT NOT NULL,
  "at"       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IX_SampleProductionAudit_flow" ON "SampleProductionAudit"("flowId", "at");
