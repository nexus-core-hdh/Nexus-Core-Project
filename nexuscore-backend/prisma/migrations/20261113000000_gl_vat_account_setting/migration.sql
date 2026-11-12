-- VAT accounts for invoice Journal Vouchers (gl-vat-account.service.ts, invoice-journal.service.ts).
-- Additive only: one new table, its unique index and two NOT VALID references. No DROP, no TRUNCATE,
-- no DELETE, no UPDATE, no ALTER of any existing table, no row written — no account is assigned.
--
-- Why a table: Nexus Core had no place to say which GL account receives input VAT (purchases) and
-- output VAT (sales). The legacy FI_Tax / FI_TaxIA / GL_Integration tables are empty, unused by any
-- screen, and their type codes (input vs output) are undocumented; the only settings store
-- (ScreenParameter) is global, while GL accounts belong to a company. One row per legacy company
-- (MD_Company.RecId), set by an accountant on the Chart of Accounts screen ("VAT Accounts"). Until
-- the account a JV needs is set, a VAT invoice's JV is refused (unchanged behaviour).

CREATE TABLE IF NOT EXISTS "GL_VatAccountSetting" (
  "id" BIGSERIAL PRIMARY KEY,
  "companyId" INTEGER NOT NULL,
  "inputVatAccountId" INTEGER,
  "outputVatAccountId" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" INTEGER,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedBy" INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS "GL_VatAccountSetting_companyId_key" ON "GL_VatAccountSetting"("companyId");

DO $gl_vat_account_setting_fk$
BEGIN
  IF to_regclass('"GL_Account"') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_VatAccountSetting_inputVatAccountId_fkey') THEN
      ALTER TABLE "GL_VatAccountSetting" ADD CONSTRAINT "GL_VatAccountSetting_inputVatAccountId_fkey"
        FOREIGN KEY ("inputVatAccountId") REFERENCES "GL_Account"("RecId") NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_VatAccountSetting_outputVatAccountId_fkey') THEN
      ALTER TABLE "GL_VatAccountSetting" ADD CONSTRAINT "GL_VatAccountSetting_outputVatAccountId_fkey"
        FOREIGN KEY ("outputVatAccountId") REFERENCES "GL_Account"("RecId") NOT VALID;
    END IF;
  END IF;
END
$gl_vat_account_setting_fk$;
