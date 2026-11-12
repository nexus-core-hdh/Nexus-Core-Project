-- Receipt Invoice — the invoice's own line values (invoice-line.service.ts).
-- Additive only: one new table, its indexes and three NOT VALID references. No DROP, no TRUNCATE, no
-- DELETE, no UPDATE, no ALTER of any existing table, no row written.
--
-- Why a table: an invoice (IM_Invoice) has no lines of its own — its grid, totals and Journal Voucher
-- read its receipts' IM_ReceiptItem rows, and an approved receipt's lines are locked. To let an
-- unapproved invoice change a line WITHOUT touching the receipt, the invoice keeps its own copy of
-- the line's editable values here: one row per (invoice, receipt line), written the first time the
-- line is edited on the invoice. The invoice's effective line is this row when it exists, else the
-- receipt line. Receipt lines are never written through it. (The legacy self-link
-- IM_ReceiptItem.InvoiceItemId would need a second IM_Receipt header per invoice, which receipt
-- lists, stock and reports would then count — so it is not used.)
--
-- Editable values: Quantity, Gross Quantity, Unit, Price, VAT (I/E), VAT %, Color, GL Account,
-- Explanation. ItemTotal / NetItemTotal are recomputed by the server from them (never sent by the
-- client). Column types match IM_ReceiptItem's (UdtQuantity / UdtAmount = numeric(28,8),
-- UdtPercentage = numeric(11,8), UdtBool = smallint, UdtExpLong = varchar(100)).

CREATE TABLE IF NOT EXISTS "IM_InvoiceLine" (
  "id" BIGSERIAL PRIMARY KEY,
  "invoiceId" BIGINT NOT NULL,
  "receiptItemId" BIGINT NOT NULL,
  "companyId" INTEGER NOT NULL,
  "quantity" DECIMAL(28, 8),
  "grossQuantity" DECIMAL(28, 8),
  "unitId" INTEGER,
  "unitPrice" DECIMAL(28, 8),
  "vatIncluded" SMALLINT,
  "vatRate" DECIMAL(11, 8),
  "colorCardId" TEXT,
  "glAccountId" INTEGER,
  "explanation" VARCHAR(100),
  "itemTotal" DECIMAL(28, 8),
  "netItemTotal" DECIMAL(28, 8),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" INTEGER,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedBy" INTEGER,
  CONSTRAINT "IM_InvoiceLine_amounts_check" CHECK (
    COALESCE("quantity", 0) >= 0 AND COALESCE("grossQuantity", 0) >= 0 AND COALESCE("unitPrice", 0) >= 0
    AND COALESCE("vatRate", 0) >= 0 AND COALESCE("vatRate", 0) <= 100)
);

CREATE UNIQUE INDEX IF NOT EXISTS "IM_InvoiceLine_invoiceId_receiptItemId_key"
  ON "IM_InvoiceLine"("invoiceId", "receiptItemId");

CREATE INDEX IF NOT EXISTS "IM_InvoiceLine_receiptItemId_idx"
  ON "IM_InvoiceLine"("receiptItemId");

-- References to the legacy rows — NOT VALID, the same form every legacy FK in the baseline uses.
DO $im_invoice_line_fk$
BEGIN
  IF to_regclass('"IM_Invoice"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'IM_InvoiceLine_invoiceId_fkey') THEN
    ALTER TABLE "IM_InvoiceLine" ADD CONSTRAINT "IM_InvoiceLine_invoiceId_fkey"
      FOREIGN KEY ("invoiceId") REFERENCES "IM_Invoice"("RecId") NOT VALID;
  END IF;
  IF to_regclass('"IM_ReceiptItem"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'IM_InvoiceLine_receiptItemId_fkey') THEN
    ALTER TABLE "IM_InvoiceLine" ADD CONSTRAINT "IM_InvoiceLine_receiptItemId_fkey"
      FOREIGN KEY ("receiptItemId") REFERENCES "IM_ReceiptItem"("RecId") NOT VALID;
  END IF;
  IF to_regclass('"GL_Account"') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'IM_InvoiceLine_glAccountId_fkey') THEN
    ALTER TABLE "IM_InvoiceLine" ADD CONSTRAINT "IM_InvoiceLine_glAccountId_fkey"
      FOREIGN KEY ("glAccountId") REFERENCES "GL_Account"("RecId") NOT VALID;
  END IF;
END
$im_invoice_line_fk$;
