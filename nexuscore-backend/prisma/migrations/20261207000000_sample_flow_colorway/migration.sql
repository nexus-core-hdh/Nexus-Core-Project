-- Colorway-wise Sampling Flows: every Sampling Flow of a Sample Card belongs to ONE of the card's Colorways,
-- and each Colorway gets its own independent flow (its own Start, Delivery, tasks and progress).
--
-- A Colorway is an entry of "SampleCard"."colorways" (JSON array of { swatchCardId, colorName, pantoneCode });
-- its identity is the swatchCardId. This adds two nullable columns to "SampleFlow":
--   "colorwayId"   — the Colorway's swatchCardId (the identity used for validation and uniqueness)
--   "colorwayName" — the Colorway's name as it was when the flow was started (a display snapshot)
-- and replaces the "one active flow per Sample Card" index with "one active flow per Sample Card + Colorway".
-- Flows created before this migration have no Colorway (both columns NULL); at most one such active flow per
-- card is still allowed (the second partial index), alongside the Colorway flows. Nothing is reassigned,
-- moved or rewritten: existing rows keep every value they have.
--
-- Approved by the user 2026-12-07; staged and tested on the isolated test database first, then moved here and
-- applied to the development database on 2026-12-07 at the user's request. On a database without it the
-- Sampling Flow screens keep the single flow per card and say Colorway flows need it (sample-flow-colorway.ts).
-- Idempotent (IF NOT EXISTS guards). Not declared in schema.prisma until applied.
ALTER TABLE "SampleFlow" ADD COLUMN IF NOT EXISTS "colorwayId" TEXT;
ALTER TABLE "SampleFlow" ADD COLUMN IF NOT EXISTS "colorwayName" TEXT;

DROP INDEX IF EXISTS "SampleFlow_one_active_per_card";
CREATE UNIQUE INDEX IF NOT EXISTS "SampleFlow_one_active_per_card_colorway"
  ON "SampleFlow"("sampleCardId", "colorwayId") WHERE "status" = 'active' AND "colorwayId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "SampleFlow_one_active_per_card_no_colorway"
  ON "SampleFlow"("sampleCardId") WHERE "status" = 'active' AND "colorwayId" IS NULL;
CREATE INDEX IF NOT EXISTS "SampleFlow_sampleCardId_colorwayId_idx" ON "SampleFlow"("sampleCardId", "colorwayId");
