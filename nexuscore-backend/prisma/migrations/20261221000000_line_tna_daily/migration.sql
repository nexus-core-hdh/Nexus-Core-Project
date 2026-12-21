-- Line-wise Production TNA, Phase B (user decisions 2026-12-19, memory line-wise-tna-decisions;
-- docs/LINE_WISE_TNA_IMPLEMENTATION_MAP.md). ADDITIVE ONLY: four new tables. No existing row or column is changed.
--
--   WorkOrderLineDailyPlan     the planned quantity of a line process for one date (and optionally one shift).
--                              One row per process × date × shift (duplicate guard: unique index).
--   WorkOrderLineActual        the line-wise detail of an Order Manufacturing Entry receipt (decision 2): every daily
--                              actual writes the normal MA_WorkOrderProduction IN row (Good = its received quantity,
--                              read live from that row, never copied) plus this row (line process, rejected, rework,
--                              employee, shift, resource, downtime, delay reason). A deleted actual is kept here with
--                              its reason (the production row is soft-deleted the legacy way).
--   WorkOrderLineHandover      good output handed from one line process to a following process of the same order (on
--                              its own or another line): issued → received (accepted + rejected) or cancelled.
--   WorkOrderLineReallocation  history of quantity moved from an approved line allocation to another line (the target
--                              is a new draft; if that draft is later removed the history keeps the line, link cleared).
-- Read / written with raw SQL (line-tna-daily.service.ts checks they exist); not declared in schema.prisma.
-- Rollback: DROP the four new tables; existing data is untouched by this migration.
-- Idempotent (IF NOT EXISTS / duplicate_object guards).

CREATE TABLE IF NOT EXISTS "WorkOrderLineDailyPlan" (
  "id"                   SERIAL PRIMARY KEY,
  "lineProcessId"        INTEGER NOT NULL,
  "planDate"             DATE NOT NULL,
  "shiftId"              TEXT,
  "plannedQty"           NUMERIC(18, 4) NOT NULL,
  "supervisorEmployeeId" TEXT,
  "teamId"               INTEGER,
  "remarks"              VARCHAR(500),
  "source"               VARCHAR(10) NOT NULL DEFAULT 'manual',
  "createdBy"            TEXT,
  "createdAt"            TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"            TEXT,
  "updatedAt"            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineDailyPlan_proc_date_shift_key" ON "WorkOrderLineDailyPlan" ("lineProcessId", "planDate", COALESCE("shiftId", ''));
CREATE INDEX IF NOT EXISTS "WorkOrderLineDailyPlan_date_idx" ON "WorkOrderLineDailyPlan" ("planDate");

CREATE TABLE IF NOT EXISTS "WorkOrderLineActual" (
  "id"              SERIAL PRIMARY KEY,
  "lineProcessId"   INTEGER NOT NULL,
  "productionId"    BIGINT NOT NULL,
  "actualDate"      DATE NOT NULL,
  "shiftId"         TEXT,
  "employeeId"      TEXT,
  "resourceId"      BIGINT,
  "rejectedQty"     NUMERIC(18, 4) NOT NULL DEFAULT 0,
  "reworkQty"       NUMERIC(18, 4) NOT NULL DEFAULT 0,
  "downtimeMinutes" INTEGER NOT NULL DEFAULT 0,
  "delayReason"     VARCHAR(200),
  "remarks"         VARCHAR(500),
  "requestKey"      VARCHAR(80),
  "createdBy"       TEXT,
  "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"       TEXT,
  "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT now(),
  "deletedBy"       TEXT,
  "deletedAt"       TIMESTAMPTZ,
  "deleteReason"    VARCHAR(500)
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineActual_production_key" ON "WorkOrderLineActual" ("productionId");
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineActual_requestKey_key" ON "WorkOrderLineActual" ("requestKey") WHERE "requestKey" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "WorkOrderLineActual_process_idx" ON "WorkOrderLineActual" ("lineProcessId", "actualDate");
CREATE INDEX IF NOT EXISTS "WorkOrderLineActual_date_idx" ON "WorkOrderLineActual" ("actualDate");

CREATE TABLE IF NOT EXISTS "WorkOrderLineHandover" (
  "id"                SERIAL PRIMARY KEY,
  "workOrderId"       BIGINT NOT NULL,
  "fromLineProcessId" INTEGER NOT NULL,
  "toLineProcessId"   INTEGER NOT NULL,
  "qty"               NUMERIC(18, 4) NOT NULL,
  "handoverDate"      DATE NOT NULL,
  "remarks"           VARCHAR(500),
  "status"            VARCHAR(10) NOT NULL DEFAULT 'issued',
  "issuedBy"          TEXT NOT NULL,
  "issuedAt"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  "receivedDate"      DATE,
  "receivedBy"        TEXT,
  "receivedAt"        TIMESTAMPTZ,
  "receivedQty"       NUMERIC(18, 4),
  "acceptedQty"       NUMERIC(18, 4),
  "rejectedQty"       NUMERIC(18, 4),
  "receiveRemarks"    VARCHAR(500),
  "cancelledBy"       TEXT,
  "cancelledAt"       TIMESTAMPTZ,
  "cancelReason"      VARCHAR(500),
  "requestKey"        VARCHAR(80)
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineHandover_requestKey_key" ON "WorkOrderLineHandover" ("requestKey") WHERE "requestKey" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "WorkOrderLineHandover_workOrder_idx" ON "WorkOrderLineHandover" ("workOrderId", "status");
CREATE INDEX IF NOT EXISTS "WorkOrderLineHandover_from_idx" ON "WorkOrderLineHandover" ("fromLineProcessId");
CREATE INDEX IF NOT EXISTS "WorkOrderLineHandover_to_idx" ON "WorkOrderLineHandover" ("toLineProcessId");

CREATE TABLE IF NOT EXISTS "WorkOrderLineReallocation" (
  "id"               SERIAL PRIMARY KEY,
  "workOrderId"      BIGINT NOT NULL,
  "fromAllocationId" INTEGER NOT NULL,
  "toAllocationId"   INTEGER,
  "toLineId"         INTEGER NOT NULL,
  "quantity"         NUMERIC(18, 4) NOT NULL,
  "fromQtyBefore"    NUMERIC(18, 4) NOT NULL,
  "startedQty"       NUMERIC(18, 4) NOT NULL,
  "reason"           VARCHAR(500) NOT NULL,
  "createdBy"        TEXT NOT NULL,
  "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "WorkOrderLineReallocation_workOrder_idx" ON "WorkOrderLineReallocation" ("workOrderId");

-- ── constraints ──────────────────────────────────────────────────────────────────────────────────────────────────
DO $$ BEGIN ALTER TABLE "WorkOrderLineDailyPlan" ADD CONSTRAINT "FK_WorkOrderLineDailyPlan_Process_DbOnly" FOREIGN KEY ("lineProcessId") REFERENCES "WorkOrderLineProcess"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDailyPlan" ADD CONSTRAINT "FK_WorkOrderLineDailyPlan_Shift_DbOnly" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDailyPlan" ADD CONSTRAINT "FK_WorkOrderLineDailyPlan_Supervisor_DbOnly" FOREIGN KEY ("supervisorEmployeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDailyPlan" ADD CONSTRAINT "FK_WorkOrderLineDailyPlan_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDailyPlan" ADD CONSTRAINT "CK_WorkOrderLineDailyPlan_values" CHECK ("plannedQty" >= 0 AND "source" IN ('manual', 'generated')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "FK_WorkOrderLineActual_Process_DbOnly" FOREIGN KEY ("lineProcessId") REFERENCES "WorkOrderLineProcess"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "FK_WorkOrderLineActual_Production_DbOnly" FOREIGN KEY ("productionId") REFERENCES "MA_WorkOrderProduction"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "FK_WorkOrderLineActual_Shift_DbOnly" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "FK_WorkOrderLineActual_Employee_DbOnly" FOREIGN KEY ("employeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "CK_WorkOrderLineActual_values" CHECK ("rejectedQty" >= 0 AND "reworkQty" >= 0 AND "downtimeMinutes" >= 0 AND "downtimeMinutes" <= 1440 AND ("deletedAt" IS NULL OR "deleteReason" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkOrderLineHandover" ADD CONSTRAINT "FK_WorkOrderLineHandover_WorkOrder_DbOnly" FOREIGN KEY ("workOrderId") REFERENCES "MA_WorkOrder"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineHandover" ADD CONSTRAINT "FK_WorkOrderLineHandover_From_DbOnly" FOREIGN KEY ("fromLineProcessId") REFERENCES "WorkOrderLineProcess"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineHandover" ADD CONSTRAINT "FK_WorkOrderLineHandover_To_DbOnly" FOREIGN KEY ("toLineProcessId") REFERENCES "WorkOrderLineProcess"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineHandover" ADD CONSTRAINT "CK_WorkOrderLineHandover_values" CHECK (
  "qty" > 0 AND "fromLineProcessId" <> "toLineProcessId" AND "status" IN ('issued', 'received', 'cancelled')
  AND ("status" <> 'received' OR ("receivedQty" > 0 AND "acceptedQty" >= 0 AND "rejectedQty" >= 0 AND "receivedQty" = "acceptedQty" + "rejectedQty" AND "receivedQty" <= "qty" AND "receivedDate" IS NOT NULL AND "receivedBy" IS NOT NULL))
  AND ("status" <> 'cancelled' OR ("cancelledBy" IS NOT NULL AND "cancelReason" IS NOT NULL))); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkOrderLineReallocation" ADD CONSTRAINT "FK_WorkOrderLineReallocation_WorkOrder_DbOnly" FOREIGN KEY ("workOrderId") REFERENCES "MA_WorkOrder"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineReallocation" ADD CONSTRAINT "FK_WorkOrderLineReallocation_From_DbOnly" FOREIGN KEY ("fromAllocationId") REFERENCES "WorkOrderLineAllocation"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineReallocation" ADD CONSTRAINT "FK_WorkOrderLineReallocation_To_DbOnly" FOREIGN KEY ("toAllocationId") REFERENCES "WorkOrderLineAllocation"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineReallocation" ADD CONSTRAINT "FK_WorkOrderLineReallocation_Line_DbOnly" FOREIGN KEY ("toLineId") REFERENCES "MA_Line"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineReallocation" ADD CONSTRAINT "CK_WorkOrderLineReallocation_values" CHECK ("quantity" > 0 AND "startedQty" >= 0 AND "fromAllocationId" IS DISTINCT FROM "toAllocationId"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
