// Bank Account Card account types — the meaning of FI_BankAccountIA.TypeNo (Integration tab) and
// FI_BankAccountTotal.TotalType (Status / Monthly tabs). Both are plain small integers: no lookup table,
// FK or CHECK in the schema, and the legacy ERP's binaries keep their texts packed (not readable).
//
// Labels and order: exactly as the legacy Bank Account Card shows them (Integration: 13 rows; Status: the
// first eight). typeNo is set ONLY where it is verified from real legacy data; null = not verified, and
// such a type is not offered (no row is written under a guessed number).
//
// Verified source: the legacy database export
//   \\192.168.0.198\Extreme\DataBackup\CreativeApparel_20260203_Export_Data_tier_applicaiton.bacpac
// (table data decoded read-only from Data/dbo.FI_BankAccountIA, FI_BankAccount, GL_Account, FI_BankAccountTotal):
//  - TypeNo 1 = CHS-Current Account: bank account 001 "Soneri Bank A/C#1021638061 New Pls Mall" has one
//    integration row, TypeNo 1 → GL account 02-02-01-02-00001 "Soneri Bank A/C#1021638061 New Pls Mall",
//    which is the CHS-Current Account row of the legacy Integration screenshot. All 19 stored rows (one per
//    bank account) are TypeNo 1; no other TypeNo is stored, so the other twelve types are unverified.
//  - FI_BankAccountTotal holds TotalType 1 and 7 only, all with zero amounts — not enough to tie any
//    TotalType to a Status label, so every Status label stays unverified.
export interface BankAccountTypeConfig {
  /** Stored number, or null while it is not verified. */
  typeNo: number | null;
  label: string;
}

/** FI_BankAccountIA.TypeNo → Integration account type, in legacy display order. */
export const BANK_ACCOUNT_IA_TYPES: BankAccountTypeConfig[] = [
  { typeNo: 1, label: 'CHS-Current Account' },
  { typeNo: null, label: 'THS-Collection Bonds' },
  { typeNo: null, label: 'TMS-Guarantee Bonds' },
  { typeNo: null, label: 'TMC-Guarantee Cheques' },
  { typeNo: null, label: 'SKK-Bonds Response Credit' },
  { typeNo: null, label: 'CKK-Cheque Response Credit' },
  { typeNo: null, label: 'TKS-Clearing Cheques' },
  { typeNo: null, label: 'CEK-Settled Cheques' },
  { typeNo: null, label: 'Credit Card Account' },
  { typeNo: null, label: 'Exchange Profit' },
  { typeNo: null, label: 'Exchange Loss' },
  { typeNo: null, label: 'Bank Credits Account' },
  { typeNo: null, label: 'Long Term Bank Credits Account' },
];

/** FI_BankAccountTotal.TotalType → Status type, in legacy display order. None verified yet. */
export const BANK_ACCOUNT_TOTAL_TYPES: BankAccountTypeConfig[] = [
  { typeNo: null, label: 'CHS-Current Account' },
  { typeNo: null, label: 'THS-Collection Bonds' },
  { typeNo: null, label: 'TMS-Guarantee Bonds' },
  { typeNo: null, label: 'TMC-Guarantee Cheques' },
  { typeNo: null, label: 'SKK-Bonds Response Credit' },
  { typeNo: null, label: 'CKK-Cheque Response Credit' },
  { typeNo: null, label: 'TKS-Clearing Cheques' },
  { typeNo: null, label: 'CEK-Settled Cheques' },
];

/** The verified entries only. */
export const verifiedTypes = (types: BankAccountTypeConfig[]) =>
  types.filter((t): t is { typeNo: number; label: string } => t.typeNo != null);
