-- Sample Card -> Start Sampling Flow: the confirmed flow and its Request Tasks.
-- Nothing in the schema could hold them: PlmOrder / PlmTask have no Process, Sample Type, Previous Order
-- No, Mandatory, Duration or template-line link, and CriticalPath belongs to Style Cards only. Approved by
-- the user 2026-12-01 as two NEW tables (no existing table is altered, no data is read, moved or changed).
--
-- SampleFlow      one flow on a Sample Card: the PLM Template it was generated from (plus a code/name
--                 snapshot), the selected Sample Types, start / delivery date, sample quantity, version and
--                 status (active | cancelled | revised). At most ONE active flow per Sample Card (partial
--                 unique index). "requestKey" makes Confirm idempotent: a repeated / retried Confirm carrying
--                 the same key returns the flow already created instead of creating another.
-- SampleFlowTask  one Request Task: the template detail line it came from, its Item No and Previous Order No
--                 (as on the template), Sample Type, Process, Activity, explanation, resource (EmployeeCard),
--                 Mandatory, Duration, planned start / end (DATE — a calendar day, no time zone), status
--                 (planned | started | completed), actual dates, and the PLM Task raised by "Request Task".
--
-- STAGED — to be applied by the user (move to prisma/migrations, then `npm run db:deploy`). Until it is
-- applied, the Sample Card screen says the sampling flow is not available yet; nothing else changes.
-- Idempotent (IF NOT EXISTS / duplicate_object guards).

CREATE TABLE IF NOT EXISTS "SampleFlow" (
  "id"             TEXT         NOT NULL,
  "sampleCardId"   TEXT         NOT NULL,
  "templateId"     TEXT,
  "templateCode"   TEXT,
  "templateName"   TEXT,
  "sampleTypeIds"  JSONB        NOT NULL DEFAULT '[]',
  "version"        INTEGER      NOT NULL DEFAULT 1,
  "status"         TEXT         NOT NULL DEFAULT 'active',
  "startDate"      DATE         NOT NULL,
  "deliveryDate"   DATE,
  "sampleQuantity" INTEGER      NOT NULL DEFAULT 1,
  "requestKey"     TEXT,
  "previousFlowId" TEXT,
  "branchId"       TEXT         NOT NULL,
  "createdBy"      TEXT         NOT NULL,
  "cancelledBy"    TEXT,
  "cancelledAt"    TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SampleFlow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SampleFlowTask" (
  "id"                 TEXT         NOT NULL,
  "flowId"             TEXT         NOT NULL,
  "templateLineId"     TEXT,
  "itemNo"             INTEGER      NOT NULL,
  "previousOrderNo"    TEXT,
  "previousItemNo"     INTEGER,
  "sequence"           INTEGER      NOT NULL DEFAULT 0,
  "sampleTypeId"       TEXT,
  "processId"          TEXT,
  "activityTypeId"     TEXT,
  "explanation"        TEXT,
  "resourceEmployeeId" TEXT,
  "mandatory"          BOOLEAN      NOT NULL DEFAULT false,
  "duration"           INTEGER      NOT NULL,
  "plannedStart"       DATE         NOT NULL,
  "plannedEnd"         DATE         NOT NULL,
  "status"             TEXT         NOT NULL DEFAULT 'planned',
  "actualStart"        DATE,
  "actualEnd"          DATE,
  "plmTaskId"          TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SampleFlowTask_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SampleFlow_requestKey_key" ON "SampleFlow"("requestKey");
CREATE INDEX IF NOT EXISTS "SampleFlow_sampleCardId_idx" ON "SampleFlow"("sampleCardId");
-- One ACTIVE flow per Sample Card (cancelled / revised flows are kept as history).
CREATE UNIQUE INDEX IF NOT EXISTS "SampleFlow_one_active_per_card" ON "SampleFlow"("sampleCardId") WHERE "status" = 'active';
CREATE INDEX IF NOT EXISTS "SampleFlowTask_flowId_idx" ON "SampleFlowTask"("flowId");
CREATE UNIQUE INDEX IF NOT EXISTS "SampleFlowTask_flowId_itemNo_key" ON "SampleFlowTask"("flowId", "itemNo");

DO $$ BEGIN
  ALTER TABLE "SampleFlow" ADD CONSTRAINT "SampleFlow_sampleCardId_fkey"
    FOREIGN KEY ("sampleCardId") REFERENCES "SampleCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlow" ADD CONSTRAINT "SampleFlow_templateId_fkey"
    FOREIGN KEY ("templateId") REFERENCES "PlmTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_flowId_fkey"
    FOREIGN KEY ("flowId") REFERENCES "SampleFlow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_templateLineId_fkey"
    FOREIGN KEY ("templateLineId") REFERENCES "PlmTemplateLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_sampleTypeId_fkey"
    FOREIGN KEY ("sampleTypeId") REFERENCES "StyleSampleType"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_processId_fkey"
    FOREIGN KEY ("processId") REFERENCES "ProcessCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_activityTypeId_fkey"
    FOREIGN KEY ("activityTypeId") REFERENCES "ActivityTypeCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_resourceEmployeeId_fkey"
    FOREIGN KEY ("resourceEmployeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "SampleFlowTask_plmTaskId_fkey"
    FOREIGN KEY ("plmTaskId") REFERENCES "PlmTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
