-- Production TNA — merchandising milestones (TNA Sheet), user decision 2026-12-12 (memory: production-tna-decisions).
-- Milestones such as Lab Dip, Size Set, PPS approval, Testing or Photo Shoot have no Order Manufacturing Entry: the
-- merchandiser records them by hand on the order's TNA process, as on the "TNA SHEET MERCH" workbook (status with
-- its round V-1 / V-2 …, Submit date, Approved / Received date, remarks). A process that HAS production entries keeps
-- its actuals from Production Tracking and refuses this entry (the service checks), so there are never two actuals.
-- Adds nullable columns to the two Production TNA order tables only (migration 20261212000000_production_tna);
-- NO other table is altered. Idempotent.

ALTER TABLE "WorkOrderTnaLine"
  ADD COLUMN IF NOT EXISTS "milestoneStatus"  VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "milestoneRound"   SMALLINT,
  ADD COLUMN IF NOT EXISTS "submittedAt"      DATE,
  ADD COLUMN IF NOT EXISTS "doneAt"           DATE,
  ADD COLUMN IF NOT EXISTS "milestoneRemarks" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "milestoneBy"      TEXT,
  ADD COLUMN IF NOT EXISTS "milestoneAt"      TIMESTAMPTZ;

ALTER TABLE "WorkOrderTna"
  ADD COLUMN IF NOT EXISTS "remarks"   VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "remarksBy" TEXT,
  ADD COLUMN IF NOT EXISTS "remarksAt" TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE "WorkOrderTnaLine" ADD CONSTRAINT "CK_WorkOrderTnaLine_milestone" CHECK (
    ("milestoneStatus" IS NULL OR "milestoneStatus" IN ('pending', 'wip', 'submitted', 'approved', 'rejected', 'repeat', 'not-required', 'in-transit', 'fabric-so', 'received', 'dispatched'))
    AND ("milestoneRound" IS NULL OR "milestoneRound" BETWEEN 1 AND 20)
    AND ("submittedAt" IS NULL OR "doneAt" IS NULL OR "doneAt" >= "submittedAt"));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
