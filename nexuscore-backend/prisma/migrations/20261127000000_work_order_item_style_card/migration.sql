-- Work Order -> General -> Style rows: each row's OWN linked Style Card.
-- Until now only MA_WorkOrder."StyleCardId" (the header — migration
-- 20260908092625_add_style_card_link_to_work_order) held a Style Card link, and only the FIRST Style
-- row wrote it. MA_WorkOrderItem (one row per Style row) has no column that can hold a StyleCard's text
-- id ("InventoryId" is a bigint FK to IM_Item), so a 2nd+ Style row saved only its text (Explanation /
-- Special Code) and came back on reopen as "Select..." with that text — never really linked
-- (reported on W/O-000217). Same minimal shape as the header column: one nullable TEXT column holding
-- the StyleCard's own id, a real foreign key, ON DELETE SET NULL (deleting a Style Card unlinks the row,
-- as it does the header). The header column is unchanged and still drives BOM / C/S Details (row 1).
--
-- STAGED — approved by the user 2026-11-27 as a column, to be applied by the user. Until it is applied,
-- the backend keeps saving row 1's link on the header only and refuses to save a link on rows 2+ with a
-- clear message (work-order.service.ts hasItemStyleCardColumn). Additive and idempotent; no data is read,
-- moved or changed.
ALTER TABLE "MA_WorkOrderItem" ADD COLUMN IF NOT EXISTS "StyleCardId" TEXT;

DO $$ BEGIN
  ALTER TABLE "MA_WorkOrderItem"
    ADD CONSTRAINT "FK_MA_WorkOrderItem_StyleCard_DbOnly"
    FOREIGN KEY ("StyleCardId") REFERENCES "StyleCard"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "IX_MA_WorkOrderItem_StyleCardId" ON "MA_WorkOrderItem"("StyleCardId");
