-- Line-wise Production TNA — a line entry WITHOUT a TNA plan (user decision 2026-12-22).
--
-- An Order Manufacturing Entry (Manufacturing IN) can be booked to a production line even when the order has no
-- approved line allocation in Line-wise TNA. Such a link names the line itself (MA_Line) instead of a line process:
--   "lineProcessId" set, "lineId" NULL   → the entry belongs to a planned line process (unchanged behaviour)
--   "lineProcessId" NULL, "lineId" set   → the entry was made on that line without a plan (no plan / efficiency)
-- Exactly one of the two is set (CHECK below). Still one row per production entry (unique "productionId"), so an
-- entry is never booked to two lines and nothing is entered twice.
--
-- The entry's price uses the legacy column that already exists for it: MA_WorkOrderProduction."UnitPrice"
-- (numeric 28,8, unused until now), so no price column is added.
--
-- ADDITIVE ONLY: one nullable column, a NOT NULL relaxed on a column every existing row fills, one CHECK every
-- existing row passes, one FK and one index. No data is changed or deleted.

ALTER TABLE "WorkOrderLineActual" ADD COLUMN IF NOT EXISTS "lineId" INTEGER;
ALTER TABLE "WorkOrderLineActual" ALTER COLUMN "lineProcessId" DROP NOT NULL;

DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "FK_WorkOrderLineActual_Line_DbOnly" FOREIGN KEY ("lineId") REFERENCES "MA_Line"("RecId") ON DELETE RESTRICT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkOrderLineActual" ADD CONSTRAINT "CK_WorkOrderLineActual_one_line" CHECK (("lineProcessId" IS NULL) <> ("lineId" IS NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "WorkOrderLineActual_line_idx" ON "WorkOrderLineActual" ("lineId", "actualDate") WHERE "lineId" IS NOT NULL;
