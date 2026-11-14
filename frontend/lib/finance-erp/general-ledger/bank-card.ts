// Shared bits of the Bank Card / Bank Account Card screens (legacyErpApi.bankCards / bankAccountCards —
// legacy FI_Bank / FI_BankAccount masters). Nothing here holds data.

export const BANK_CARDS_LIST_PATH = "/finance-erp/general-ledger/bank-cards-list";
export const BANK_CARD_PATH = "/finance-erp/general-ledger/bank-cards";
export const BANK_ACCOUNT_CARDS_LIST_PATH = "/finance-erp/general-ledger/bank-account-cards-list";
export const BANK_ACCOUNT_CARD_PATH = "/finance-erp/general-ledger/bank-account-cards";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (m: number | null | undefined) => (m && m >= 1 && m <= 12 ? MONTHS[m - 1] : m == null ? "" : String(m));

/** The legacy account-type number (FI_BankAccountIA.TypeNo / FI_BankAccountTotal.TotalType). Its label
 *  (CHS-Current Account, THS-Collection Bonds, …) is not verified against the data, so the number is shown. */
export const typeNoLabel = (n: number | null | undefined) => (n == null ? "" : `Type ${n}`);

export const codeName = (code?: string | null, name?: string | null) =>
  code && name ? `${code} — ${name}` : code || name || "";

export const amount = (v: unknown) =>
  v == null || v === "" ? "" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
