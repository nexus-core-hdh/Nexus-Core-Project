-- PLM Template detail lines and Sampling Flow tasks: their Resource is a real Resource Card.
-- Resource Cards are the legacy ERP's own resource master, MA_Resource (RecId BIGINT) — chosen by the user
-- 2026-12-01. Until now a template line / flow task could only name an Employee Card ("resourceEmployeeId"
-- → EmployeeCard), a different master. This adds ONE nullable column to each table holding the
-- MA_Resource RecId, a real foreign key (ON DELETE SET NULL), and an index. Existing "resourceEmployeeId"
-- values are left exactly as they are (still shown and kept); nothing is read, moved or converted.
--
-- STAGED — approved by the user 2026-12-01 as a staged migration; applied to the development database only
-- when the user says so. Until then the PLM Template / Sampling Flow screens keep their Employee-based
-- resource and say that Resource Card selection needs this migration (plm-resource-link.ts).
-- Idempotent (IF NOT EXISTS / duplicate_object guards). Not declared in schema.prisma until applied.
ALTER TABLE "PlmTemplateLine" ADD COLUMN IF NOT EXISTS "resourceId" BIGINT;
ALTER TABLE "SampleFlowTask" ADD COLUMN IF NOT EXISTS "resourceId" BIGINT;

DO $$ BEGIN
  ALTER TABLE "PlmTemplateLine" ADD CONSTRAINT "FK_PlmTemplateLine_MA_Resource_DbOnly"
    FOREIGN KEY ("resourceId") REFERENCES "MA_Resource"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "SampleFlowTask" ADD CONSTRAINT "FK_SampleFlowTask_MA_Resource_DbOnly"
    FOREIGN KEY ("resourceId") REFERENCES "MA_Resource"("RecId") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "IX_PlmTemplateLine_resourceId" ON "PlmTemplateLine"("resourceId");
CREATE INDEX IF NOT EXISTS "IX_SampleFlowTask_resourceId" ON "SampleFlowTask"("resourceId");
