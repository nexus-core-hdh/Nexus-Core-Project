-- Trim BOM "Select Size": per-line sizes and per-size quantity.
-- Additive only: three new nullable columns, no data changed. NULL = the line applies to every
-- size at its own Quantity, which is exactly how every existing line already behaves.
ALTER TABLE "StyleBomLine" ADD COLUMN IF NOT EXISTS "sizeQuantities" JSONB;
ALTER TABLE "SampleBomLine" ADD COLUMN IF NOT EXISTS "sizeQuantities" JSONB;
-- Work Order BOM (legacy MA_RecipeItem). TEXT holding the same JSON, because the raw-SQL BOM writer
-- (work-order.service.ts upsertBom) binds plain values. The legacy MA_RecipeItemSizeQuantity table
-- identifies sizes only by an integer SizeItemNo, while this app's sizes are text labels.
ALTER TABLE "MA_RecipeItem" ADD COLUMN IF NOT EXISTS "SizeQuantities" TEXT;
