-- Resource Cards (MA_Resource): Employee and Department come from the ERP's own Employee Cards / Department Cards.
-- MA_Resource.EmployeeId / DepartmentId are legacy foreign keys to HR_Employee / MD_Department — tables no screen
-- of this ERP maintains (both empty on the development database). Employees and departments are entered on the
-- Employee Cards / Department Cards screens (EmployeeCard / DepartmentCard, TEXT ids), which MA_Resource could not
-- reference, so a Resource Card's Employee picker showed nothing (reported 2026-12-02: Employee 14366 existed as
-- an Employee Card). Adds two nullable TEXT columns with real foreign keys (ON DELETE SET NULL) and indexes.
-- The legacy EmployeeId / DepartmentId columns and their values are left exactly as they are.
-- Approved by the user 2026-12-02 for the development database. Not in schema.prisma: MA_Resource is a legacy
-- table read with raw SQL (resource-card.service.ts), like the other *_DbOnly keys. Idempotent.
ALTER TABLE "MA_Resource" ADD COLUMN IF NOT EXISTS "EmployeeCardId" TEXT;
ALTER TABLE "MA_Resource" ADD COLUMN IF NOT EXISTS "DepartmentCardId" TEXT;

DO $$ BEGIN
  ALTER TABLE "MA_Resource" ADD CONSTRAINT "FK_MA_Resource_EmployeeCard_DbOnly"
    FOREIGN KEY ("EmployeeCardId") REFERENCES "EmployeeCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "MA_Resource" ADD CONSTRAINT "FK_MA_Resource_DepartmentCard_DbOnly"
    FOREIGN KEY ("DepartmentCardId") REFERENCES "DepartmentCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "IX_MA_Resource_EmployeeCardId" ON "MA_Resource"("EmployeeCardId");
CREATE INDEX IF NOT EXISTS "IX_MA_Resource_DepartmentCardId" ON "MA_Resource"("DepartmentCardId");
