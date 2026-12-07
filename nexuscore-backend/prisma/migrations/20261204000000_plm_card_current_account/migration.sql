-- PLM Style Card / Sample Card → General → Customer = a Current Account (legacy FI_Account, user-approved 2026-12-04).
-- The cards' existing "customerId" points at the CRM "Customer" table (empty on every database seen), which
-- can't hold an FI_Account id (integer). This adds the Current Account link next to it; nothing is moved or
-- removed (no card had a customer when this was written). FI_Account is a legacy table (not a Prisma model):
-- the column is read / written with raw SQL (src/modules/plm/plm-customer-account.ts), like "legacyCompanyId".
-- FI_Account rows are soft-deleted (IsDeleted = 1); a hard delete clears the link (ON DELETE SET NULL).

ALTER TABLE "StyleCard" ADD COLUMN IF NOT EXISTS "CurrentAccountId" BIGINT;
ALTER TABLE "SampleCard" ADD COLUMN IF NOT EXISTS "CurrentAccountId" BIGINT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_StyleCard_FI_Account_DbOnly') THEN
    ALTER TABLE "StyleCard" ADD CONSTRAINT "FK_StyleCard_FI_Account_DbOnly" FOREIGN KEY ("CurrentAccountId") REFERENCES "FI_Account"("RecId") ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_SampleCard_FI_Account_DbOnly') THEN
    ALTER TABLE "SampleCard" ADD CONSTRAINT "FK_SampleCard_FI_Account_DbOnly" FOREIGN KEY ("CurrentAccountId") REFERENCES "FI_Account"("RecId") ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "IX_StyleCard_CurrentAccountId" ON "StyleCard" ("CurrentAccountId");
CREATE INDEX IF NOT EXISTS "IX_SampleCard_CurrentAccountId" ON "SampleCard" ("CurrentAccountId");
