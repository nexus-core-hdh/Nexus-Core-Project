-- Bank Receipt → GL posting (bank-receipt-posting.service.ts): a Bank Payment line on a current account
-- writes a supplier subledger entry (FI_PartyLedgerEntry), and its reversal a mirrored one. The
-- subledger's source-type CHECK (20261116000000_accounting_subledger) lists only the sources that existed
-- then, so it is widened by exactly two values: 'bank-receipt' and 'bank-receipt-reversal'.
--
-- STAGED — awaiting approval for the development database. Until it is applied there, posting refuses a
-- current-account line with a clear message (bankReceiptLedgerReady); direct-GL-account lines still post.
-- Idempotent: re-running it leaves the same constraint. No data is read, moved or changed.
DO $$
BEGIN
  IF to_regclass('"FI_PartyLedgerEntry"') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conname = 'FI_PartyLedgerEntry_source_check' AND pg_get_constraintdef(oid) LIKE '%bank-receipt-reversal%'
     ) THEN
    ALTER TABLE "FI_PartyLedgerEntry" DROP CONSTRAINT IF EXISTS "FI_PartyLedgerEntry_source_check";
    ALTER TABLE "FI_PartyLedgerEntry" ADD CONSTRAINT "FI_PartyLedgerEntry_source_check" CHECK ("sourceType" IN (
      'invoice', 'invoice-reversal', 'financial-receipt', 'financial-receipt-reversal', 'gl-voucher', 'gl-voucher-reversal',
      'bank-receipt', 'bank-receipt-reversal'));
  END IF;
END $$;
