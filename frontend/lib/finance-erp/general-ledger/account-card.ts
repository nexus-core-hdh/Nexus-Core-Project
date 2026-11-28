// Account Card (Chart of Accounts › New / Edit) — shared form rules for the legacy GL_Account master
// (legacyErpApi.glAccounts / gl-account.service.ts). Nothing here holds data.

export const CHART_OF_ACCOUNTS_PATH = "/finance-erp/general-ledger/chart-of-accounts";
export const ACCOUNT_CARD_PATH = "/finance-erp/general-ledger/account-card";

// GL_Account.AccountType / CDType are plain smallints (no lookup table, FK or CHECK). A label is listed
// ONLY where it is verified from real legacy data; any other stored number is shown as "Type N
// (unverified)" and nothing new is offered under a guessed number.
// Verified source: the legacy export CreativeApparel_20260203_Export_Data_tier_applicaiton.bacpac,
// Data/dbo.GL_Account (decoded read-only): account 01-01-01-01 "Paid up Share Capital" — the account in
// the legacy Account Card screenshot showing Account Type "Financial" and "Debit+Credit" — is stored with
// AccountType = 1 and CDType = 3. All 932 legacy accounts carry exactly 1 / 3, so no other value can be
// tied to a label.
export const ACCOUNT_TYPE_LABELS: Record<number, string> = { 1: "Financial" };
export const CD_TYPE_LABELS: Record<number, string> = { 3: "Debit+Credit" };

/** Dropdown options: blank, the verified labels, and the stored value when it has no verified label. */
export function typeOptions(labels: Record<number, string>, stored: string): Array<{ value: string; label: string }> {
  const opts = [{ value: "", label: "" }, ...Object.entries(labels).map(([v, label]) => ({ value: v, label }))];
  if (stored !== "" && !(Number(stored) in labels)) opts.push({ value: stored, label: `Type ${stored} (unverified)` });
  return opts;
}

export type AccountForm = {
  accountCode: string; accountName: string; explanation: string; accountType: string; cdType: string;
  specialCode: string; accessCode: string; inUse: boolean; forexId: number | null;
};

export const EMPTY_ACCOUNT_FORM: AccountForm = {
  accountCode: "", accountName: "", explanation: "", accountType: "", cdType: "", specialCode: "", accessCode: "", inUse: true, forexId: null,
};

const s = (v: unknown) => (v == null ? "" : String(v));
export const accountFormOf = (a: any): AccountForm => ({
  accountCode: s(a.accountCode), accountName: s(a.accountName), explanation: s(a.explanation),
  accountType: s(a.accountType), cdType: s(a.cdType), specialCode: s(a.specialCode), accessCode: s(a.accessCode),
  inUse: !!a.inUse, forexId: a.forexId ?? null,
});

// GL_Account column limits (varchar lengths / smallint range) — same limits the API validates.
const MAX_LEN: Partial<Record<keyof AccountForm, [number, string]>> = {
  accountCode: [25, "Account Code"], accountName: [250, "Account Name"], explanation: [100, "Explanation"],
  specialCode: [15, "Special Code"], accessCode: [15, "Access Code"],
};

export function validateAccount(form: AccountForm): string | null {
  if (!form.accountCode.trim()) return "Account Code is required";
  if (!form.accountName.trim()) return "Account Name is required";
  for (const [key, [max, label]] of Object.entries(MAX_LEN) as [keyof AccountForm, [number, string]][]) {
    if (String(form[key]).trim().length > max) return `${label} must be at most ${max} characters`;
  }
  for (const [key, label] of [["accountType", "Account Type"], ["cdType", "C/D Type"]] as const) {
    const v = form[key].trim();
    if (v && !(Number.isInteger(Number(v)) && Number(v) >= -32768 && Number(v) <= 32767)) return `${label} must be a whole number`;
  }
  return null;
}

export const accountPayload = (form: AccountForm) => ({
  accountCode: form.accountCode.trim(),
  accountName: form.accountName.trim(),
  explanation: form.explanation.trim(),
  accountType: form.accountType.trim() === "" ? null : Number(form.accountType),
  cdType: form.cdType.trim() === "" ? null : Number(form.cdType),
  specialCode: form.specialCode.trim(),
  accessCode: form.accessCode.trim(),
  inUse: form.inUse,
  forexId: form.forexId,
});
