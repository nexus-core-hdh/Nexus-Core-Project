-- Production TNA (Time & Action), user decisions 2026-12-12 (memory: production-tna-decisions).
-- Four new tables; NO existing table is altered.
--   • ProductionTna          — the TNA template header (TNA No., Explanation, Customer, Style, Style Group, Brand,
--                              Style Department, In Use), owned by one legacy company (MD_Company).
--   • ProductionTnaLine      — the Process Details grid: one row per Item No. Process = legacy process master
--                              (MA_Process), Resource = MA_Resource, Sample Type = StyleSampleType.
--   • WorkOrderTna           — a TNA assigned to a Production Order (MA_WorkOrder). At most ONE active assignment per
--                              Work Order (partial unique index); a re-assignment closes the previous one
--                              (removedAt), which stays as history.
--   • WorkOrderTnaLine       — the order-specific process records: a SNAPSHOT of the template line at assignment
--                              time (so later template edits never change an order's history) plus the planned
--                              dates generated for that order and the link to the Work Order's Production Plan row
--                              (MA_WorkOrderPlan — the plan Production Tracking already reads). Actuals are never
--                              stored here: they come from Order Manufacturing Entry, like Production Tracking.
--                              The manual On Hold flag (with reason) lives here.
-- History is protected: a TNA that is assigned to a Work Order cannot be deleted (ON DELETE RESTRICT).
-- Read / written with raw SQL (production-tna-schema.ts checks these tables exist); not declared in schema.prisma.
-- Idempotent (IF NOT EXISTS / duplicate_object guards).

CREATE TABLE IF NOT EXISTS "ProductionTna" (
  "id"                SERIAL PRIMARY KEY,
  "companyId"         INTEGER NOT NULL,
  "tnaNo"             VARCHAR(20) NOT NULL,
  "explanation"       VARCHAR(200) NOT NULL,
  "customerAccountId" BIGINT,
  "styleCardId"       TEXT,
  "styleGroup"        VARCHAR(100),
  "brand"             VARCHAR(100),
  "styleDepartmentId" TEXT,
  "inUse"             BOOLEAN NOT NULL DEFAULT true,
  "createdBy"         TEXT,
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"         TEXT,
  "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductionTna_company_tnaNo_key" ON "ProductionTna" ("companyId", "tnaNo");
CREATE INDEX IF NOT EXISTS "ProductionTna_customer_idx" ON "ProductionTna" ("customerAccountId");
CREATE INDEX IF NOT EXISTS "ProductionTna_style_idx" ON "ProductionTna" ("styleCardId");

CREATE TABLE IF NOT EXISTS "ProductionTnaLine" (
  "id"                  SERIAL PRIMARY KEY,
  "tnaId"               INTEGER NOT NULL,
  "itemNo"              INTEGER NOT NULL,
  "previousOrderNo"     VARCHAR(20),
  "sampleTypeId"        TEXT,
  "processId"           INTEGER NOT NULL,
  "activityExplanation" VARCHAR(200),
  "durationDays"        INTEGER NOT NULL DEFAULT 0,
  "resourceId"          BIGINT,
  "capacity"            NUMERIC(18, 4),
  "explanation"         VARCHAR(500),
  "specialCode"         VARCHAR(50),
  "inUse"               BOOLEAN NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductionTnaLine_tna_itemNo_key" ON "ProductionTnaLine" ("tnaId", "itemNo");
CREATE INDEX IF NOT EXISTS "ProductionTnaLine_process_idx" ON "ProductionTnaLine" ("processId");

CREATE TABLE IF NOT EXISTS "WorkOrderTna" (
  "id"             SERIAL PRIMARY KEY,
  "workOrderId"    BIGINT NOT NULL,
  "tnaId"          INTEGER NOT NULL,
  "tnaNo"          VARCHAR(20) NOT NULL,
  "tnaExplanation" VARCHAR(200),
  "styleCardId"    TEXT,
  "startDate"      DATE NOT NULL,
  "assignedBy"     TEXT,
  "assignedAt"     TIMESTAMPTZ NOT NULL DEFAULT now(),
  "removedBy"      TEXT,
  "removedAt"      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderTna_active_workOrder_key" ON "WorkOrderTna" ("workOrderId") WHERE "removedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "WorkOrderTna_tna_idx" ON "WorkOrderTna" ("tnaId");

CREATE TABLE IF NOT EXISTS "WorkOrderTnaLine" (
  "id"                  SERIAL PRIMARY KEY,
  "assignmentId"        INTEGER NOT NULL,
  "tnaLineId"           INTEGER,
  "itemNo"              INTEGER NOT NULL,
  "previousOrderNo"     VARCHAR(20),
  "sampleTypeId"        TEXT,
  "processId"           INTEGER NOT NULL,
  "activityExplanation" VARCHAR(200),
  "durationDays"        INTEGER NOT NULL DEFAULT 0,
  "resourceId"          BIGINT,
  "capacity"            NUMERIC(18, 4),
  "explanation"         VARCHAR(500),
  "specialCode"         VARCHAR(50),
  "plannedStart"        DATE,
  "plannedEnd"          DATE,
  "planId"              BIGINT,
  "onHold"              BOOLEAN NOT NULL DEFAULT false,
  "holdReason"          VARCHAR(500),
  "holdBy"              TEXT,
  "holdAt"              TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderTnaLine_assignment_itemNo_key" ON "WorkOrderTnaLine" ("assignmentId", "itemNo");
CREATE INDEX IF NOT EXISTS "WorkOrderTnaLine_tnaLine_idx" ON "WorkOrderTnaLine" ("tnaLineId");
CREATE INDEX IF NOT EXISTS "WorkOrderTnaLine_plan_idx" ON "WorkOrderTnaLine" ("planId");

DO $$ BEGIN
  ALTER TABLE "ProductionTna" ADD CONSTRAINT "FK_ProductionTna_Company_DbOnly" FOREIGN KEY ("companyId") REFERENCES "MD_Company"("RecId") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTna" ADD CONSTRAINT "FK_ProductionTna_Customer_DbOnly" FOREIGN KEY ("customerAccountId") REFERENCES "FI_Account"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTna" ADD CONSTRAINT "FK_ProductionTna_StyleCard_DbOnly" FOREIGN KEY ("styleCardId") REFERENCES "StyleCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTna" ADD CONSTRAINT "FK_ProductionTna_StyleDepartment_DbOnly" FOREIGN KEY ("styleDepartmentId") REFERENCES "DepartmentCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Tna_DbOnly" FOREIGN KEY ("tnaId") REFERENCES "ProductionTna"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Process_DbOnly" FOREIGN KEY ("processId") REFERENCES "MA_Process"("RecId") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Resource_DbOnly" FOREIGN KEY ("resourceId") REFERENCES "MA_Resource"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_SampleType_DbOnly" FOREIGN KEY ("sampleTypeId") REFERENCES "StyleSampleType"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "CK_ProductionTnaLine_values" CHECK ("itemNo" > 0 AND "durationDays" >= 0 AND ("capacity" IS NULL OR "capacity" >= 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkOrderTna" ADD CONSTRAINT "FK_WorkOrderTna_WorkOrder_DbOnly" FOREIGN KEY ("workOrderId") REFERENCES "MA_WorkOrder"("RecId") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTna" ADD CONSTRAINT "FK_WorkOrderTna_Tna_DbOnly" FOREIGN KEY ("tnaId") REFERENCES "ProductionTna"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTna" ADD CONSTRAINT "FK_WorkOrderTna_StyleCard_DbOnly" FOREIGN KEY ("styleCardId") REFERENCES "StyleCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_Assignment_DbOnly" FOREIGN KEY ("assignmentId") REFERENCES "WorkOrderTna"("id") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_TnaLine_DbOnly" FOREIGN KEY ("tnaLineId") REFERENCES "ProductionTnaLine"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_Process_DbOnly" FOREIGN KEY ("processId") REFERENCES "MA_Process"("RecId") ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_Resource_DbOnly" FOREIGN KEY ("resourceId") REFERENCES "MA_Resource"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_SampleType_DbOnly" FOREIGN KEY ("sampleTypeId") REFERENCES "StyleSampleType"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_Plan_DbOnly" FOREIGN KEY ("planId") REFERENCES "MA_WorkOrderPlan"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
