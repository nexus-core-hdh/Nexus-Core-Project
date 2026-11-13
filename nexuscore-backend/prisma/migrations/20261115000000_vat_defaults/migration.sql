-- Company default VAT rate and mode (STAGED — not in prisma/migrations, so `prisma migrate deploy`
-- and the dev server's prestart hook do NOT apply it). Promote it only with explicit approval:
--   move this folder to prisma/migrations/ and run `npx prisma migrate deploy`.
-- At promotion, add to `model GL_VatAccountSetting` in prisma/schema.prisma:
--   defaultVatRate     Decimal? @db.Decimal(11, 8)
--   defaultVatMode     Int?     @db.SmallInt
-- Additive and idempotent: two NULLable columns on the existing per-company GL_VatAccountSetting
-- (migration 20261113000000). NULL = no default = today's behaviour (a new line starts with no VAT).
-- No existing row, account mapping or document is changed.
--   defaultVatRate: percentage, 0..100 (numeric(11,8), the precision of IM_ReceiptItem.VatRate)
--   defaultVatMode: 0 = Exclusive, 1 = Inclusive

ALTER TABLE "GL_VatAccountSetting" ADD COLUMN IF NOT EXISTS "defaultVatRate" NUMERIC(11,8);
ALTER TABLE "GL_VatAccountSetting" ADD COLUMN IF NOT EXISTS "defaultVatMode" SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_VatAccountSetting_defaultVatRate_check') THEN
    ALTER TABLE "GL_VatAccountSetting" ADD CONSTRAINT "GL_VatAccountSetting_defaultVatRate_check"
      CHECK ("defaultVatRate" IS NULL OR ("defaultVatRate" >= 0 AND "defaultVatRate" <= 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_VatAccountSetting_defaultVatMode_check') THEN
    ALTER TABLE "GL_VatAccountSetting" ADD CONSTRAINT "GL_VatAccountSetting_defaultVatMode_check"
      CHECK ("defaultVatMode" IS NULL OR "defaultVatMode" IN (0, 1));
  END IF;
END $$;
