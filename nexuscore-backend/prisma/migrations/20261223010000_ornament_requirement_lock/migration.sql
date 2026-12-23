-- Ornament Requirements (RequirementType 4 on MA_Requirement — no schema change there) need their
-- own lock, alongside the existing per-type lock triples on "MA_WorkOrder"
-- (Fabric: IsRequirementLocked/..., Trim: IsTRequirementLocked/..., Yarn: IsYRequirementLocked/...).
-- Additive only: three nullable columns, same domain types as the Trim triple. Existing rows read as unlocked.
ALTER TABLE "MA_WorkOrder" ADD COLUMN IF NOT EXISTS "IsORequirementLocked" "UdtBool";
ALTER TABLE "MA_WorkOrder" ADD COLUMN IF NOT EXISTS "ORequirementLockedAt" "UdtDateTime";
ALTER TABLE "MA_WorkOrder" ADD COLUMN IF NOT EXISTS "ORequirementLockedBy" TEXT;
