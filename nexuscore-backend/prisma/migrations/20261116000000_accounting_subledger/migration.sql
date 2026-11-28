-- Accounting subledger. Staged as 20261114000000 (never applied under that name anywhere); promoted
-- and renamed to 20261116000000 so it sorts after 20261115000000_vat_defaults, which was applied first.
-- Idempotent (IF NOT EXISTS everywhere): databases that received the staged SQL directly (the isolated
-- test database, via test/packing-list/prepare-test-db.ts) get a no-op through migrate deploy.
-- Prisma models (schema.prisma): FI_PartyLedgerEntry, GL_ReceiptItemParty, GL_ReceiptReversal.
-- New tables only: no legacy table or existing row is changed.

-- 1. Supplier / customer subledger. One row per GL voucher line that carries a party balance (the
--    control-account line of an invoice JV, of a posted Financial Receipt, or of a posted manual GL
--    voucher line tagged with a party). Written in the SAME transaction as the posted voucher.
--    glReceiptItemId UNIQUE  -> a GL line can never be counted twice in the subledger;
--    reversesEntryId UNIQUE  -> an entry can be reversed only once.
CREATE TABLE IF NOT EXISTS "FI_PartyLedgerEntry" (
  "id"               BIGSERIAL PRIMARY KEY,
  "companyId"        INTEGER       NOT NULL,
  "currentAccountId" INTEGER       NOT NULL,
  "role"             VARCHAR(10)   NOT NULL,
  "glReceiptId"      BIGINT        NOT NULL,
  "glReceiptItemId"  BIGINT        NOT NULL,
  "glAccountId"      INTEGER       NOT NULL,
  "entryDate"        DATE          NOT NULL,
  "dueDate"          DATE,
  "debit"            NUMERIC(28,8) NOT NULL DEFAULT 0,
  "credit"           NUMERIC(28,8) NOT NULL DEFAULT 0,
  "sourceType"       VARCHAR(30)   NOT NULL,
  "sourceId"         BIGINT,
  "invoiceId"        BIGINT,
  "documentNo"       VARCHAR(50),
  "explanation"      VARCHAR(100),
  "reversesEntryId"  BIGINT,
  "createdAt"        TIMESTAMP(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy"        INTEGER,
  CONSTRAINT "FI_PartyLedgerEntry_role_check" CHECK ("role" IN ('supplier', 'customer')),
  CONSTRAINT "FI_PartyLedgerEntry_amount_check" CHECK ("debit" >= 0 AND "credit" >= 0 AND ("debit" = 0 OR "credit" = 0) AND "debit" + "credit" > 0),
  CONSTRAINT "FI_PartyLedgerEntry_source_check" CHECK ("sourceType" IN ('invoice', 'invoice-reversal', 'financial-receipt', 'financial-receipt-reversal', 'gl-voucher', 'gl-voucher-reversal'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "FI_PartyLedgerEntry_glReceiptItemId_key" ON "FI_PartyLedgerEntry" ("glReceiptItemId");
CREATE UNIQUE INDEX IF NOT EXISTS "FI_PartyLedgerEntry_reversesEntryId_key" ON "FI_PartyLedgerEntry" ("reversesEntryId");
CREATE INDEX IF NOT EXISTS "FI_PartyLedgerEntry_party_idx" ON "FI_PartyLedgerEntry" ("companyId", "currentAccountId", "entryDate");
CREATE INDEX IF NOT EXISTS "FI_PartyLedgerEntry_account_idx" ON "FI_PartyLedgerEntry" ("companyId", "glAccountId");
CREATE INDEX IF NOT EXISTS "FI_PartyLedgerEntry_receipt_idx" ON "FI_PartyLedgerEntry" ("glReceiptId");

-- 2. Party chosen on a DRAFT manual GL voucher line (copied into FI_PartyLedgerEntry when posted).
CREATE TABLE IF NOT EXISTS "GL_ReceiptItemParty" (
  "id"               BIGSERIAL PRIMARY KEY,
  "glReceiptItemId"  BIGINT       NOT NULL,
  "companyId"        INTEGER      NOT NULL,
  "currentAccountId" INTEGER      NOT NULL,
  "role"             VARCHAR(10)  NOT NULL,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy"        INTEGER,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedBy"        INTEGER,
  CONSTRAINT "GL_ReceiptItemParty_role_check" CHECK ("role" IN ('supplier', 'customer'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "GL_ReceiptItemParty_glReceiptItemId_key" ON "GL_ReceiptItemParty" ("glReceiptItemId");

-- 3. Which posted voucher reverses which (manual GL vouchers, invoice JVs, Financial Receipts).
--    Both columns UNIQUE: a voucher is reversed at most once and a reversal reverses exactly one.
CREATE TABLE IF NOT EXISTS "GL_ReceiptReversal" (
  "id"                  BIGSERIAL PRIMARY KEY,
  "companyId"           INTEGER      NOT NULL,
  "originalGlReceiptId" BIGINT       NOT NULL,
  "reversalGlReceiptId" BIGINT       NOT NULL,
  "sourceType"          VARCHAR(30)  NOT NULL,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy"           INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS "GL_ReceiptReversal_original_key" ON "GL_ReceiptReversal" ("originalGlReceiptId");
CREATE UNIQUE INDEX IF NOT EXISTS "GL_ReceiptReversal_reversal_key" ON "GL_ReceiptReversal" ("reversalGlReceiptId");

-- Links into legacy tables: NOT VALID foreign keys, the convention of the earlier migrations
-- (legacy tables aren't Prisma models). Added only when missing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_currentAccountId_fkey') THEN
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_currentAccountId_fkey" FOREIGN KEY ("currentAccountId") REFERENCES "FI_Account"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_glReceiptId_fkey') THEN
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_glReceiptId_fkey" FOREIGN KEY ("glReceiptId") REFERENCES "GL_Receipt"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_glReceiptItemId_fkey') THEN
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_glReceiptItemId_fkey" FOREIGN KEY ("glReceiptItemId") REFERENCES "GL_ReceiptItem"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_glAccountId_fkey') THEN
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_glAccountId_fkey" FOREIGN KEY ("glAccountId") REFERENCES "GL_Account"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FI_PartyLedgerEntry_reversesEntryId_fkey') THEN
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_reversesEntryId_fkey" FOREIGN KEY ("reversesEntryId") REFERENCES "FI_PartyLedgerEntry"("id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptItemParty_glReceiptItemId_fkey') THEN
    ALTER TABLE "GL_ReceiptItemParty" ADD CONSTRAINT "GL_ReceiptItemParty_glReceiptItemId_fkey" FOREIGN KEY ("glReceiptItemId") REFERENCES "GL_ReceiptItem"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptItemParty_currentAccountId_fkey') THEN
    ALTER TABLE "GL_ReceiptItemParty" ADD CONSTRAINT "GL_ReceiptItemParty_currentAccountId_fkey" FOREIGN KEY ("currentAccountId") REFERENCES "FI_Account"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptReversal_original_fkey') THEN
    ALTER TABLE "GL_ReceiptReversal" ADD CONSTRAINT "GL_ReceiptReversal_original_fkey" FOREIGN KEY ("originalGlReceiptId") REFERENCES "GL_Receipt"("RecId") NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptReversal_reversal_fkey') THEN
    ALTER TABLE "GL_ReceiptReversal" ADD CONSTRAINT "GL_ReceiptReversal_reversal_fkey" FOREIGN KEY ("reversalGlReceiptId") REFERENCES "GL_Receipt"("RecId") NOT VALID;
  END IF;
END $$;
