-- PLM Templates → Detail → PROCESS: the process chosen on a template line, from the PLM process master
-- (ProcessCard — the same master Activity Type Cards, Route Cards and Critical Path use). Until now a
-- line had no process of its own; the grid only showed its Activity Type's process.
--
-- Approved for the development database on 2026-11-23 (staged until then). On a database where it is not
-- applied yet, the PROCESS cell is read-only with an explanation and a line process is refused with a
-- clear message (plm-template-line-process.ts); every other field saves as before.
-- Additive and idempotent: one nullable column, its foreign key (a deleted process clears the line's
-- process, never the line) and an index. No existing row is read, moved or changed.
ALTER TABLE "PlmTemplateLine" ADD COLUMN IF NOT EXISTS "processId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PlmTemplateLine_processId_fkey') THEN
    ALTER TABLE "PlmTemplateLine" ADD CONSTRAINT "PlmTemplateLine_processId_fkey"
      FOREIGN KEY ("processId") REFERENCES "ProcessCard"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "PlmTemplateLine_processId_idx" ON "PlmTemplateLine"("processId");
