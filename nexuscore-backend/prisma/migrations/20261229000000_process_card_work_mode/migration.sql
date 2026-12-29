-- Process Card: how the process is done (user decision 2026-12-29, Task Center phase 2).
--   workMode           'inhouse' | 'subcontract' | 'purchase'; NULL = not set (Task Center shows every entry option)
--   subcontractTypeId  MD_SubcontractType.RecId — the Subcontract Type its Sent / Received receipts carry
--   requirementType    'fabric' | 'yarn' | 'trim' | 'ornament' — the order requirement it works on (MA_Requirement)
-- Task Center progress: subcontract = Sent (134) − Sent Return (133) vs Received (11) of the order for that
-- Subcontract Type; purchase = the order's saved requirement of that type vs Purchase Receipts (2) of those items.
--
-- ADDITIVE ONLY: three nullable columns, no existing row or value is changed.

ALTER TABLE "ProcessCard" ADD COLUMN IF NOT EXISTS "workMode" VARCHAR(12);
ALTER TABLE "ProcessCard" ADD COLUMN IF NOT EXISTS "subcontractTypeId" INTEGER;
ALTER TABLE "ProcessCard" ADD COLUMN IF NOT EXISTS "requirementType" VARCHAR(10);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProcessCard_workMode_check') THEN
    ALTER TABLE "ProcessCard" ADD CONSTRAINT "ProcessCard_workMode_check" CHECK ("workMode" IS NULL OR "workMode" IN ('inhouse', 'subcontract', 'purchase'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProcessCard_requirementType_check') THEN
    ALTER TABLE "ProcessCard" ADD CONSTRAINT "ProcessCard_requirementType_check" CHECK ("requirementType" IS NULL OR "requirementType" IN ('fabric', 'yarn', 'trim', 'ornament'));
  END IF;
END $$;
