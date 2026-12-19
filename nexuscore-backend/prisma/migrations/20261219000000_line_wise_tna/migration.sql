-- Line-wise Production TNA, Phase A (user decisions 2026-12-19, memory line-wise-tna-decisions;
-- docs/LINE_WISE_TNA_IMPLEMENTATION_MAP.md). ADDITIVE ONLY: new tables, new nullable / defaulted columns, and
-- Previous Order No. widened from VARCHAR(20) to VARCHAR(100) (a widening keeps every value). No row is rewritten.
--
--   ProductionTnaLine (+ the WorkOrderTnaLine snapshot) gain the template planning fields: dependency condition
--     (AND / OR), parallel group, duration rule (fixed / quantity ÷ daily capacity / line capacity), quantity basis,
--     unit, daily capacity, department, supervisor, team, mandatory.
--   ProductionTnaDependency / WorkOrderTnaDependency — Previous Order No. normalized: one row per predecessor with
--     its type (FS / SS / FF / SF) and lag. The Previous Order No. text stays as the user's field, kept in step.
--   ProductionTeam / ProductionTeamMember — the new Team master (department, supervisor, member employees).
--   MA_Line (legacy Production Line master, reused) gains Daily Capacity, Department Card, Supervisor, Team.
--   WorkOrderLineAllocation — an order's quantity per production line (draft → approved → cancelled, kept as history).
--   WorkOrderLineProcess / WorkOrderLineDependency — the line's own process records generated on approval, each with
--     its schedule (earliest / latest dates, float, critical) and the dependencies inside that line only.
-- Read / written with raw SQL (line-tna-schema.ts checks they exist); not declared in schema.prisma.
-- Rollback: DROP the seven new tables and the new columns; existing data is untouched by this migration.
-- Idempotent (IF NOT EXISTS / duplicate_object guards).

ALTER TABLE "ProductionTnaLine" ALTER COLUMN "previousOrderNo" TYPE VARCHAR(100);
ALTER TABLE "WorkOrderTnaLine" ALTER COLUMN "previousOrderNo" TYPE VARCHAR(100);

CREATE TABLE IF NOT EXISTS "ProductionTeam" (
  "id"                   SERIAL PRIMARY KEY,
  "companyId"            INTEGER NOT NULL,
  "code"                 VARCHAR(20) NOT NULL,
  "name"                 VARCHAR(100) NOT NULL,
  "departmentCardId"     TEXT,
  "supervisorEmployeeId" TEXT,
  "inUse"                BOOLEAN NOT NULL DEFAULT true,
  "createdBy"            TEXT,
  "createdAt"            TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"            TEXT,
  "updatedAt"            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductionTeam_company_code_key" ON "ProductionTeam" ("companyId", lower("code"));

CREATE TABLE IF NOT EXISTS "ProductionTeamMember" (
  "teamId"         INTEGER NOT NULL,
  "employeeCardId" TEXT NOT NULL,
  PRIMARY KEY ("teamId", "employeeCardId")
);

ALTER TABLE "ProductionTnaLine"
  ADD COLUMN IF NOT EXISTS "dependencyCondition"  VARCHAR(3) NOT NULL DEFAULT 'AND',
  ADD COLUMN IF NOT EXISTS "parallelGroup"        VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "durationRule"         VARCHAR(10) NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS "quantityBasis"        VARCHAR(12) NOT NULL DEFAULT 'allocation',
  ADD COLUMN IF NOT EXISTS "unitId"               INTEGER,
  ADD COLUMN IF NOT EXISTS "dailyCapacity"        NUMERIC(18, 4),
  ADD COLUMN IF NOT EXISTS "departmentCardId"     TEXT,
  ADD COLUMN IF NOT EXISTS "supervisorEmployeeId" TEXT,
  ADD COLUMN IF NOT EXISTS "teamId"               INTEGER,
  ADD COLUMN IF NOT EXISTS "mandatory"            BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "WorkOrderTnaLine"
  ADD COLUMN IF NOT EXISTS "dependencyCondition"  VARCHAR(3) NOT NULL DEFAULT 'AND',
  ADD COLUMN IF NOT EXISTS "parallelGroup"        VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "durationRule"         VARCHAR(10) NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS "quantityBasis"        VARCHAR(12) NOT NULL DEFAULT 'allocation',
  ADD COLUMN IF NOT EXISTS "unitId"               INTEGER,
  ADD COLUMN IF NOT EXISTS "dailyCapacity"        NUMERIC(18, 4),
  ADD COLUMN IF NOT EXISTS "departmentCardId"     TEXT,
  ADD COLUMN IF NOT EXISTS "supervisorEmployeeId" TEXT,
  ADD COLUMN IF NOT EXISTS "teamId"               INTEGER,
  ADD COLUMN IF NOT EXISTS "mandatory"            BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "ProductionTnaDependency" (
  "id"                SERIAL PRIMARY KEY,
  "tnaLineId"         INTEGER NOT NULL,
  "predecessorItemNo" INTEGER NOT NULL,
  "depType"           VARCHAR(2) NOT NULL DEFAULT 'FS',
  "lagDays"           INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductionTnaDependency_line_pred_key" ON "ProductionTnaDependency" ("tnaLineId", "predecessorItemNo");

CREATE TABLE IF NOT EXISTS "WorkOrderTnaDependency" (
  "id"                SERIAL PRIMARY KEY,
  "orderLineId"       INTEGER NOT NULL,
  "predecessorItemNo" INTEGER NOT NULL,
  "depType"           VARCHAR(2) NOT NULL DEFAULT 'FS',
  "lagDays"           INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderTnaDependency_line_pred_key" ON "WorkOrderTnaDependency" ("orderLineId", "predecessorItemNo");

ALTER TABLE "MA_Line"
  ADD COLUMN IF NOT EXISTS "DailyCapacity"            NUMERIC(18, 4),
  ADD COLUMN IF NOT EXISTS "DepartmentCardId"         TEXT,
  ADD COLUMN IF NOT EXISTS "SupervisorEmployeeCardId" TEXT,
  ADD COLUMN IF NOT EXISTS "TeamId"                   INTEGER;

CREATE TABLE IF NOT EXISTS "WorkOrderLineAllocation" (
  "id"                   SERIAL PRIMARY KEY,
  "assignmentId"         INTEGER NOT NULL,
  "workOrderId"          BIGINT NOT NULL,
  "lineId"               INTEGER NOT NULL,
  "quantity"             NUMERIC(18, 4) NOT NULL,
  "color"                VARCHAR(100),
  "size"                 VARCHAR(50),
  "lotNo"                VARCHAR(50),
  "supervisorEmployeeId" TEXT,
  "teamId"               INTEGER,
  "plannedStart"         DATE NOT NULL,
  "targetEnd"            DATE,
  "skipItemNos"          INTEGER[] NOT NULL DEFAULT '{}',
  "manualQty"            JSONB NOT NULL DEFAULT '{}',
  "status"               VARCHAR(10) NOT NULL DEFAULT 'draft',
  "remarks"              VARCHAR(500),
  "createdBy"            TEXT,
  "createdAt"            TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy"            TEXT,
  "updatedAt"            TIMESTAMPTZ NOT NULL DEFAULT now(),
  "approvedBy"           TEXT,
  "approvedAt"           TIMESTAMPTZ,
  "cancelledBy"          TEXT,
  "cancelledAt"          TIMESTAMPTZ,
  "cancelReason"         VARCHAR(500)
);
CREATE INDEX IF NOT EXISTS "WorkOrderLineAllocation_workOrder_idx" ON "WorkOrderLineAllocation" ("workOrderId", "status");
CREATE INDEX IF NOT EXISTS "WorkOrderLineAllocation_line_idx" ON "WorkOrderLineAllocation" ("lineId", "status");
CREATE INDEX IF NOT EXISTS "WorkOrderLineAllocation_assignment_idx" ON "WorkOrderLineAllocation" ("assignmentId");

CREATE TABLE IF NOT EXISTS "WorkOrderLineProcess" (
  "id"                   SERIAL PRIMARY KEY,
  "allocationId"         INTEGER NOT NULL,
  "orderLineId"          INTEGER NOT NULL,
  "itemNo"               INTEGER NOT NULL,
  "processId"            INTEGER NOT NULL,
  "plannedQty"           NUMERIC(18, 4),
  "unitId"               INTEGER,
  "durationRule"         VARCHAR(10) NOT NULL,
  "dailyCapacity"        NUMERIC(18, 4),
  "durationDays"         INTEGER NOT NULL,
  "dependencyCondition"  VARCHAR(3) NOT NULL DEFAULT 'AND',
  "plannedStart"         DATE NOT NULL,
  "plannedEnd"           DATE NOT NULL,
  "latestStart"          DATE NOT NULL,
  "latestFinish"         DATE NOT NULL,
  "floatDays"            INTEGER NOT NULL,
  "critical"             BOOLEAN NOT NULL,
  "departmentCardId"     TEXT,
  "supervisorEmployeeId" TEXT,
  "teamId"               INTEGER,
  "resourceId"           BIGINT,
  "createdAt"            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineProcess_allocation_item_key" ON "WorkOrderLineProcess" ("allocationId", "itemNo");
CREATE INDEX IF NOT EXISTS "WorkOrderLineProcess_process_idx" ON "WorkOrderLineProcess" ("processId");
CREATE INDEX IF NOT EXISTS "WorkOrderLineProcess_dates_idx" ON "WorkOrderLineProcess" ("plannedStart", "plannedEnd");

CREATE TABLE IF NOT EXISTS "WorkOrderLineDependency" (
  "id"                SERIAL PRIMARY KEY,
  "lineProcessId"     INTEGER NOT NULL,
  "predecessorItemNo" INTEGER NOT NULL,
  "depType"           VARCHAR(2) NOT NULL DEFAULT 'FS',
  "lagDays"           INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkOrderLineDependency_proc_pred_key" ON "WorkOrderLineDependency" ("lineProcessId", "predecessorItemNo");

-- ── constraints ──────────────────────────────────────────────────────────────────────────────────────────────────
DO $$ BEGIN ALTER TABLE "ProductionTeam" ADD CONSTRAINT "FK_ProductionTeam_Company_DbOnly" FOREIGN KEY ("companyId") REFERENCES "MD_Company"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTeam" ADD CONSTRAINT "FK_ProductionTeam_Department_DbOnly" FOREIGN KEY ("departmentCardId") REFERENCES "DepartmentCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTeam" ADD CONSTRAINT "FK_ProductionTeam_Supervisor_DbOnly" FOREIGN KEY ("supervisorEmployeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTeamMember" ADD CONSTRAINT "FK_ProductionTeamMember_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTeamMember" ADD CONSTRAINT "FK_ProductionTeamMember_Employee_DbOnly" FOREIGN KEY ("employeeCardId") REFERENCES "EmployeeCard"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "CK_ProductionTnaLine_lineWise" CHECK ("dependencyCondition" IN ('AND', 'OR') AND "durationRule" IN ('fixed', 'quantity', 'line') AND "quantityBasis" IN ('allocation', 'manual') AND ("dailyCapacity" IS NULL OR "dailyCapacity" >= 0)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Unit_DbOnly" FOREIGN KEY ("unitId") REFERENCES "MD_UnitSetItem"("RecId") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Department_DbOnly" FOREIGN KEY ("departmentCardId") REFERENCES "DepartmentCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Supervisor_DbOnly" FOREIGN KEY ("supervisorEmployeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTnaLine" ADD CONSTRAINT "FK_ProductionTnaLine_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "FK_WorkOrderTnaLine_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "ProductionTnaDependency" ADD CONSTRAINT "FK_ProductionTnaDependency_Line_DbOnly" FOREIGN KEY ("tnaLineId") REFERENCES "ProductionTnaLine"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "ProductionTnaDependency" ADD CONSTRAINT "CK_ProductionTnaDependency_values" CHECK ("predecessorItemNo" > 0 AND "depType" IN ('FS', 'SS', 'FF', 'SF') AND abs("lagDays") <= 365); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderTnaDependency" ADD CONSTRAINT "FK_WorkOrderTnaDependency_Line_DbOnly" FOREIGN KEY ("orderLineId") REFERENCES "WorkOrderTnaLine"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderTnaDependency" ADD CONSTRAINT "CK_WorkOrderTnaDependency_values" CHECK ("predecessorItemNo" > 0 AND "depType" IN ('FS', 'SS', 'FF', 'SF') AND abs("lagDays") <= 365); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "MA_Line" ADD CONSTRAINT "FK_MA_Line_DepartmentCard_DbOnly" FOREIGN KEY ("DepartmentCardId") REFERENCES "DepartmentCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "MA_Line" ADD CONSTRAINT "FK_MA_Line_Supervisor_DbOnly" FOREIGN KEY ("SupervisorEmployeeCardId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "MA_Line" ADD CONSTRAINT "FK_MA_Line_Team_DbOnly" FOREIGN KEY ("TeamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "MA_Line" ADD CONSTRAINT "CK_MA_Line_DailyCapacity" CHECK ("DailyCapacity" IS NULL OR "DailyCapacity" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "FK_WorkOrderLineAllocation_Assignment_DbOnly" FOREIGN KEY ("assignmentId") REFERENCES "WorkOrderTna"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "FK_WorkOrderLineAllocation_WorkOrder_DbOnly" FOREIGN KEY ("workOrderId") REFERENCES "MA_WorkOrder"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "FK_WorkOrderLineAllocation_Line_DbOnly" FOREIGN KEY ("lineId") REFERENCES "MA_Line"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "FK_WorkOrderLineAllocation_Supervisor_DbOnly" FOREIGN KEY ("supervisorEmployeeId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "FK_WorkOrderLineAllocation_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineAllocation" ADD CONSTRAINT "CK_WorkOrderLineAllocation_values" CHECK ("quantity" > 0 AND "status" IN ('draft', 'approved', 'cancelled') AND ("targetEnd" IS NULL OR "targetEnd" >= "plannedStart")); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkOrderLineProcess" ADD CONSTRAINT "FK_WorkOrderLineProcess_Allocation_DbOnly" FOREIGN KEY ("allocationId") REFERENCES "WorkOrderLineAllocation"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineProcess" ADD CONSTRAINT "FK_WorkOrderLineProcess_OrderLine_DbOnly" FOREIGN KEY ("orderLineId") REFERENCES "WorkOrderTnaLine"("id") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineProcess" ADD CONSTRAINT "FK_WorkOrderLineProcess_Process_DbOnly" FOREIGN KEY ("processId") REFERENCES "MA_Process"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineProcess" ADD CONSTRAINT "FK_WorkOrderLineProcess_Team_DbOnly" FOREIGN KEY ("teamId") REFERENCES "ProductionTeam"("id") ON DELETE SET NULL; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineProcess" ADD CONSTRAINT "CK_WorkOrderLineProcess_values" CHECK ("plannedEnd" >= "plannedStart" AND "durationDays" >= 0 AND ("plannedQty" IS NULL OR "plannedQty" >= 0)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDependency" ADD CONSTRAINT "FK_WorkOrderLineDependency_Process_DbOnly" FOREIGN KEY ("lineProcessId") REFERENCES "WorkOrderLineProcess"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineDependency" ADD CONSTRAINT "CK_WorkOrderLineDependency_values" CHECK ("predecessorItemNo" > 0 AND "depType" IN ('FS', 'SS', 'FF', 'SF') AND abs("lagDays") <= 365); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
