-- Invoice Journal Voucher — item details as posted (GL Receipt grid's invoice item columns).
-- Additive only: one new table, its indexes and two NOT VALID references. No DROP, no TRUNCATE, no
-- DELETE, no UPDATE, no ALTER of any existing table, no row written. The legacy GL_Receipt /
-- GL_ReceiptItem tables are untouched.
--
-- One row per item line of a system-generated JV (or its reversal), written in the same transaction
-- as the line by invoice-journal.service.ts: the source invoice line's item, color, variant, unit,
-- quantities, price, VAT and amounts exactly as they stood when the JV was created. The GL Receipt
-- grid shows these stored values only, so a voucher keeps showing what was posted even if the
-- invoice is later reversed, unapproved and edited, or an item / unit / color is renamed.
-- Informational only: debit / credit stay on GL_ReceiptItem and are never derived from this table.
-- Vouchers created before this table existed have no rows here; their item columns stay blank.

CREATE TABLE IF NOT EXISTS "GL_ReceiptItemSourceSnapshot" (
  "id" BIGSERIAL PRIMARY KEY,
  "glReceiptItemId" BIGINT NOT NULL,
  "companyId" INTEGER NOT NULL,
  "sourceReceiptItemId" BIGINT NOT NULL,
  "sourceReceiptNo" TEXT,
  "itemCode" TEXT,
  "itemName" TEXT,
  "colorCode" TEXT,
  "colorName" TEXT,
  "variant1Name" TEXT,
  "unitCode" TEXT,
  "grossQuantity" DECIMAL(28, 8),
  "quantity" DECIMAL(28, 8),
  "unitPrice" DECIMAL(28, 8),
  "vatIncluded" BOOLEAN,
  "vatRate" DECIMAL(11, 8),
  "itemTotal" DECIMAL(28, 8),
  "discountRate" DECIMAL(11, 8),
  "discountAmount" DECIMAL(28, 8),
  "vatAmount" DECIMAL(28, 8),
  "vatBaseAmount" DECIMAL(28, 8),
  "netItemTotal" DECIMAL(28, 8),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS "GL_ReceiptItemSourceSnapshot_glReceiptItemId_key"
  ON "GL_ReceiptItemSourceSnapshot"("glReceiptItemId");

CREATE INDEX IF NOT EXISTS "GL_ReceiptItemSourceSnapshot_sourceReceiptItemId_idx"
  ON "GL_ReceiptItemSourceSnapshot"("sourceReceiptItemId");

-- References to the legacy rows — NOT VALID, the same form every legacy FK in the baseline uses, so
-- they are enforced for new rows without scanning or touching existing data.
DO $gl_receipt_item_source_snapshot_fk$
BEGIN
  IF to_regclass('"GL_ReceiptItem"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptItemSourceSnapshot_glReceiptItemId_fkey') THEN
    ALTER TABLE "GL_ReceiptItemSourceSnapshot"
      ADD CONSTRAINT "GL_ReceiptItemSourceSnapshot_glReceiptItemId_fkey"
      FOREIGN KEY ("glReceiptItemId") REFERENCES "GL_ReceiptItem"("RecId") NOT VALID;
  END IF;
  IF to_regclass('"IM_ReceiptItem"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GL_ReceiptItemSourceSnapshot_sourceReceiptItemId_fkey') THEN
    ALTER TABLE "GL_ReceiptItemSourceSnapshot"
      ADD CONSTRAINT "GL_ReceiptItemSourceSnapshot_sourceReceiptItemId_fkey"
      FOREIGN KEY ("sourceReceiptItemId") REFERENCES "IM_ReceiptItem"("RecId") NOT VALID;
  END IF;
END
$gl_receipt_item_source_snapshot_fk$;
