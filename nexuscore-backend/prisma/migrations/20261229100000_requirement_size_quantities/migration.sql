-- Manual requirement rows (user decision 2026-12-29): a requirement added by hand on the Requirements screen keeps its
-- per-size quantities here (JSON text [{"size":"M","quantity":8}], the same shape as MA_RecipeItem."SizeQuantities").
-- NULL for every calculated row and for a manual row without sizes.
ALTER TABLE "MA_Requirement" ADD COLUMN IF NOT EXISTS "SizeQuantities" TEXT;
