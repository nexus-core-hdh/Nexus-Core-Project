import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ListPaging, runLegacyList } from './list-paging.util';
import { BANK_ACCOUNT_IA_TYPES, BANK_ACCOUNT_TOTAL_TYPES, BankAccountTypeConfig, verifiedTypes } from './bank-account-types.config';
import { GlBalanceService } from './gl-balance.service';

// Bank Card / Bank Account Card — the existing legacy FI_Bank, FI_BankAccount, FI_BankAccountIA and
// FI_BankAccountTotal tables (baseline migration; no new table or column). Backs Finance ERP ›
// General Ledger › Bank Cards / Bank Account Cards. Master data — no approval workflow.
//
// Verified against the live schema (information_schema / pg_constraint, read-only):
//  - FI_Bank: CompanyId -> MD_Company; MetaBankId -> MD_Bank ("Main Bank Code"); address FKs CountryId /
//    StateId / CityId / DistrictId / TownId / StreetId -> MD_Country / MD_State / MD_City / MD_District /
//    MD_Town / MD_Street (shared reference tables, no CompanyId).
//  - FI_BankAccount: BankId -> FI_Bank (its company), ForexId -> MD_Forex, WorkplaceId -> MD_Workplace.
//  - FI_BankAccountIA (Integration): BankAccountId, TypeNo, GLAccountId -> GL_Account, CostCenterId.
//  - FI_BankAccountTotal (Status / Monthly / Forex Balance Breakdowns): BankAccountId, TotalYear,
//    TotalMonth, ForexId, TotalType, Debit, Credit — written by the legacy posting, read-only here.
// Not mapped (no verified meaning): the TypeNo / TotalType number → account-type label
// (CHS-Current Account, THS-Collection Bonds, …) and FI_Bank.BankTransferFileType. BankTransferPassword
// is never read or written by this API (a stored credential).
// Company isolation: a bank is the caller's company's own (CompanyId; legacy NULL-company rows are
// shown read-only as shared); an account belongs to its bank's company.

const has = (o: Record<string, any>, k: string) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? null : s;
};
const flag = (v: unknown) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

/** [dto key, column, label, max length] — varchar lengths from information_schema. */
type TextCol = [string, string, string, number];
const BANK_TEXT: TextCol[] = [
  ['bankName', 'BankName', 'Name', 250], ['branchCode', 'BranchCode', 'Branch Code', 25], ['branchName', 'BranchName', 'Branch Name', 250],
  ['swiftCode', 'SwiftCode', 'SWIFT Code', 25], ['contactPerson', 'ContactPerson', 'Contact Person', 250],
  ['specialCode', 'SpecialCode', 'Special Code', 15], ['accessCode', 'AccessCode', 'Access Code', 15],
  ['line1', 'Line1', 'Address Line 1', 50], ['line2', 'Line2', 'Address Line 2', 50], ['postalCode', 'PostalCode', 'Postal Code', 50],
  ['phone', 'Phone', 'Phone', 50], ['fax', 'Fax', 'Fax', 50], ['email', 'EMail', 'E-Mail', 50],
  ['bankTransferFolder', 'BankTransferFolder', 'Transfer Folder', 1000], ['bankTransferAddress', 'BankTransferAddress', 'Transfer Address', 1000],
  ['bankTransferUserName', 'BankTransferUserName', 'Transfer User Name', 250],
];
const BANK_FLAGS: Array<[string, string]> = [
  ['isIssuing', 'IsIssuing'], ['isBeneficiary', 'IsBeneficiary'], ['isAdvising', 'IsAdvising'], ['isCorresponding', 'IsCorresponding'],
  ['isBankTransfer', 'IsBankTransfer'], ['inUse', 'InUse'],
];
/** [dto key, column, reference table, label] */
const BANK_REFS: Array<[string, string, string, string]> = [
  ['metaBankId', 'MetaBankId', 'MD_Bank', 'Main bank'], ['countryId', 'CountryId', 'MD_Country', 'Country'], ['stateId', 'StateId', 'MD_State', 'State'],
  ['cityId', 'CityId', 'MD_City', 'City'], ['districtId', 'DistrictId', 'MD_District', 'District'], ['townId', 'TownId', 'MD_Town', 'Town'],
  ['streetId', 'StreetId', 'MD_Street', 'Street'],
];
const ACCOUNT_TEXT: TextCol[] = [
  ['accountName', 'AccountName', 'Name', 250], ['specialCode', 'SpecialCode', 'Special Code', 15], ['accessCode', 'AccessCode', 'Access Code', 15],
  ['accountNo', 'AccountNo', 'Account No', 50], ['ibanNo', 'IbanNo', 'IBAN', 50],
];
const ACCOUNT_FLAGS: Array<[string, string]> = [['forCreditCard', 'ForCreditCard'], ['isCreditAccount', 'IsCreditAccount'], ['inUse', 'InUse']];
const ACCOUNT_NUMBERS: Array<[string, string, string]> = [
  ['interestRate', 'InterestRate', 'Interest Rate'], ['withholdingRate', 'WithholdingRate', 'Stoppage Rate'], ['fundRate', 'FundRate', 'Fund Rate'],
  ['chequeCreditMargin', 'ChequeCreditMargin', 'Cheque Credit Margin'], ['chequeCreditInterestRate', 'ChequeCreditInterestRate', 'Cheque Credit Interest Rate'],
  ['chequeCreditLimit', 'ChequeCreditLimit', 'Cheque Credit Limit'], ['boundCreditMargin', 'BoundCreditMargin', 'Bond Credit Margin'],
  ['boundCreditInterestRate', 'BoundCreditInterestRate', 'Bond Credit Interest Rate'], ['boundCreditLimit', 'BoundCreditLimit', 'Bond Credit Limit'],
  ['creditInterestRate', 'CreditInterestRate', 'Credit Interest Rate'], ['creditLimit', 'CreditLimit', 'Credit Limit'],
  ['guaranteeLetterLimit', 'GuaranteeLetterLimit', 'Guarantee Letter Limit'],
];

// Every live FK into FI_Bank / FI_BankAccount (pg_constraint) except the bank → account link itself.
const BANK_REFERRERS: Array<[string, string, string]> = [
  ['FI_BankAccount', 'BankId', 'Bank Account'], ['FI_BankTransfer', 'BankId', 'Bank Transfer'], ['FI_EximCredit', 'BankId', 'Exim Credit'],
  ['FI_EximCredit', 'CorrespondingBankId', 'Exim Credit'], ['FI_EximExport', 'IntermediaryBankId', 'Exim Export'], ['FI_EximExport', 'NoticeBankId', 'Exim Export'],
  ['FI_EximImport', 'GuaranteeBankId', 'Exim Import'], ['FI_EximImport', 'IntermediaryBankId', 'Exim Import'], ['FI_EximImport', 'NoticeBankId', 'Exim Import'],
];
const ACCOUNT_REFERRERS: Array<[string, string, string]> = [
  ['FI_AccountBank', 'BankAccountId', 'Current Account bank'], ['FI_BankAccountIA', 'BankAccountId', 'Integration row'],
  ['FI_BankAccountTotal', 'BankAccountId', 'Account total'], ['FI_BankCredit', 'BankAccountId', 'Bank Credit'], ['FI_BankCredit', 'CreditBankAccountId', 'Bank Credit'],
  ['FI_BankPos', 'BankAccountId', 'Bank POS'], ['FI_BankReceiptItem', 'BankAccountId', 'Bank Receipt line'], ['FI_Cheque', 'OutflowBankAccountId', 'Cheque'],
  ['FI_Cheque', 'BankAccountId', 'Cheque'], ['FI_ChequeReceipt', 'BankAccountId', 'Cheque Receipt'], ['FI_ChequeReceiptItem', 'BankAccountId', 'Cheque Receipt line'],
  ['FI_EximCredit', 'BankAccountId', 'Exim Credit'], ['FI_EximExport', 'CorrespondingBankAccountId', 'Exim Export'],
  ['FI_EximImport', 'CorrespondingBankAccountId', 'Exim Import'], ['FI_PaymentCard', 'BankAccountId', 'Payment Card'],
  ['FI_PaymentCard', 'CollectionBankAccountId', 'Payment Card'], ['FI_PaymentPlanItem', 'BankAccountId', 'Payment Plan line'],
  ['FI_ReceiptItem', 'BankAccountId', 'Current Account Receipt line'], ['IM_Invoice', 'BankAccountId', 'Invoice'], ['SM_Contract', 'BankAccountId', 'Contract'],
];

const BANK_SELECT = Prisma.raw(`
  b."RecId"::int as id, b."CompanyId" as "companyId", b."BankCode" as "bankCode", b."BankName" as "bankName",
  b."MetaBankId" as "metaBankId", mb."BankCode" as "metaBankCode", mb."BankName" as "metaBankName",
  b."BranchCode" as "branchCode", b."BranchName" as "branchName", b."SwiftCode" as "swiftCode", b."ContactPerson" as "contactPerson",
  b."SpecialCode" as "specialCode", b."AccessCode" as "accessCode",
  b."Line1" as "line1", b."Line2" as "line2", b."PostalCode" as "postalCode", b."Phone" as "phone", b."Fax" as "fax", b."EMail" as "email",
  b."CountryId" as "countryId", co."CountryCode" as "countryCode", co."CountryName" as "countryName",
  b."StateId" as "stateId", st."StateCode" as "stateCode", st."StateName" as "stateName",
  b."CityId" as "cityId", ci."CityCode" as "cityCode", ci."CityName" as "cityName",
  b."DistrictId" as "districtId", di."DistrictCode" as "districtCode", di."DistrictName" as "districtName",
  b."TownId" as "townId", tw."TownCode" as "townCode", tw."TownName" as "townName",
  b."StreetId" as "streetId", sr."StreetCode" as "streetCode", sr."StreetName" as "streetName",
  COALESCE(b."IsIssuing", 0) = 1 as "isIssuing", COALESCE(b."IsBeneficiary", 0) = 1 as "isBeneficiary",
  COALESCE(b."IsAdvising", 0) = 1 as "isAdvising", COALESCE(b."IsCorresponding", 0) = 1 as "isCorresponding",
  COALESCE(b."IsBankTransfer", 0) = 1 as "isBankTransfer", b."BankTransferFolder" as "bankTransferFolder",
  b."BankTransferAddress" as "bankTransferAddress", b."BankTransferUserName" as "bankTransferUserName",
  COALESCE(b."InUse", 0) = 1 as "inUse",
  (SELECT count(*)::int FROM "FI_BankAccount" a WHERE a."BankId" = b."RecId" AND COALESCE(a."IsDeleted", 0) = 0) as "accountCount"
`);
const BANK_FROM = Prisma.raw(`
  FROM "FI_Bank" b
  LEFT JOIN "MD_Bank" mb ON mb."RecId" = b."MetaBankId"
  LEFT JOIN "MD_Country" co ON co."RecId" = b."CountryId"
  LEFT JOIN "MD_State" st ON st."RecId" = b."StateId"
  LEFT JOIN "MD_City" ci ON ci."RecId" = b."CityId"
  LEFT JOIN "MD_District" di ON di."RecId" = b."DistrictId"
  LEFT JOIN "MD_Town" tw ON tw."RecId" = b."TownId"
  LEFT JOIN "MD_Street" sr ON sr."RecId" = b."StreetId"
`);
const ACCOUNT_SELECT = Prisma.raw(`
  a."RecId"::int as id, a."BankId" as "bankId", b."BankCode" as "bankCode", b."BankName" as "bankName", b."CompanyId" as "companyId",
  a."AccountCode" as "accountCode", a."AccountName" as "accountName", a."ForexId" as "forexId", fx."ForexCode" as "forexCode",
  a."WorkplaceId" as "workplaceId", w."WorkplaceName" as "workplaceName",
  COALESCE(a."ForCreditCard", 0) = 1 as "forCreditCard", COALESCE(a."IsCreditAccount", 0) = 1 as "isCreditAccount",
  a."InterestRate"::float8 as "interestRate", a."WithholdingRate"::float8 as "withholdingRate", a."FundRate"::float8 as "fundRate",
  a."ChequeCreditMargin"::float8 as "chequeCreditMargin", a."ChequeCreditInterestRate"::float8 as "chequeCreditInterestRate",
  a."ChequeCreditLimit"::float8 as "chequeCreditLimit", a."BoundCreditMargin"::float8 as "boundCreditMargin",
  a."BoundCreditInterestRate"::float8 as "boundCreditInterestRate", a."BoundCreditLimit"::float8 as "boundCreditLimit",
  a."CreditInterestRate"::float8 as "creditInterestRate", a."CreditLimit"::float8 as "creditLimit", a."GuaranteeLetterLimit"::float8 as "guaranteeLetterLimit",
  a."SpecialCode" as "specialCode", a."AccessCode" as "accessCode", a."AccountNo" as "accountNo", a."IbanNo" as "ibanNo",
  COALESCE(a."InUse", 0) = 1 as "inUse"
`);
const ACCOUNT_FROM = Prisma.raw(`
  FROM "FI_BankAccount" a
  JOIN "FI_Bank" b ON b."RecId" = a."BankId"
  LEFT JOIN "MD_Forex" fx ON fx."RecId" = a."ForexId"
  LEFT JOIN "MD_Workplace" w ON w."RecId" = a."WorkplaceId"
`);

const REF_TABLES: Record<string, { table: string; code: string; name: string; parent?: string }> = {
  'main-bank': { table: 'MD_Bank', code: 'BankCode', name: 'BankName' },
  district: { table: 'MD_District', code: 'DistrictCode', name: 'DistrictName', parent: 'CityId' },
  town: { table: 'MD_Town', code: 'TownCode', name: 'TownName', parent: 'DistrictId' },
  street: { table: 'MD_Street', code: 'StreetCode', name: 'StreetName', parent: 'TownId' },
};

@Injectable()
export class BankCardService {
  /** Confirmed account types (bank-account-types.config.ts) — properties so a test can supply its own. */
  iaTypes: BankAccountTypeConfig[] = BANK_ACCOUNT_IA_TYPES;
  totalTypes: BankAccountTypeConfig[] = BANK_ACCOUNT_TOTAL_TYPES;

  constructor(
    private readonly prisma: PrismaService,
    // Monthly tab: the ONE general-ledger balance calculation (the Account Card's Monthly uses it too).
    private readonly glBalances: GlBalanceService = new GlBalanceService(prisma),
  ) {}

  private async cid() {
    return (await currentLegacyCompany(this.prisma)).legacyCompanyId;
  }

  // ── Value checks ────────────────────────────────────────────────────────────────────────
  private textValues(dto: Record<string, any>, cols: TextCol[], v: Record<string, unknown>) {
    for (const [key, col, label, max] of cols) {
      if (!has(dto, key)) continue;
      const s = text(dto[key]);
      if (s && s.length > max) throw new BadRequestException(`${label} is ${s.length} characters — at most ${max}`);
      v[col] = s;
    }
  }
  private id(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`Invalid ${label}`);
    return n;
  }
  private num(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new BadRequestException(`${label} must be a number`);
    if (n < 0) throw new BadRequestException(`${label} cannot be negative`);
    return n;
  }
  private async assertRef(table: string, id: number | null, label: string) {
    if (id == null) return;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
    if (!rows.length) throw new BadRequestException(`${label} not found`);
  }
  private sqlValue(col: string, value: unknown): Prisma.Sql {
    if (value == null) return Prisma.sql`NULL`;
    if (ACCOUNT_NUMBERS.some(([, c]) => c === col)) return Prisma.sql`${String(value)}::numeric`;
    return Prisma.sql`${value}`;
  }

  /** Blocking references (live rows in the FK tables), for a delete. */
  private async referrers(list: Array<[string, string, string]>, id: number) {
    const tables = [...new Set(list.map(([t]) => t))];
    const withDeleted = new Set((await this.prisma.$queryRaw<{ t: string }[]>(Prisma.sql`
      SELECT table_name as t FROM information_schema.columns WHERE column_name = 'IsDeleted' AND table_name IN (${Prisma.join(tables)})`)).map((r) => r.t));
    const found: string[] = [];
    for (const [t, col, label] of list) {
      const live = withDeleted.has(t) ? Prisma.sql`AND COALESCE("IsDeleted", 0) = 0` : Prisma.empty;
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM ${Prisma.raw(`"${t}"`)} WHERE ${Prisma.raw(`"${col}"`)} = ${id} ${live} LIMIT 1`);
      if (rows.length && !found.includes(label)) found.push(label);
    }
    return found;
  }

  // ── Bank Card ───────────────────────────────────────────────────────────────────────────
  /** A company's own banks plus legacy shared (NULL-company) ones, which are read-only here. */
  private bankScope(cid: number) {
    return Prisma.sql`COALESCE(b."IsDeleted", 0) = 0 AND (b."CompanyId" = ${cid} OR b."CompanyId" IS NULL)`;
  }
  private shapeBank(row: any, cid: number) {
    const r = sanitizeRawRow(row);
    return { ...r, readOnly: r.companyId == null || Number(r.companyId) !== cid };
  }

  async listBanks(search?: string, paging: ListPaging | null = null) {
    const cid = await this.cid();
    const term = text(search);
    const filter = term ? Prisma.sql`AND (b."BankCode" ILIKE ${`%${term}%`} OR b."BankName" ILIKE ${`%${term}%`} OR b."BranchName" ILIKE ${`%${term}%`})` : Prisma.empty;
    return runLegacyList(this.prisma, {
      select: BANK_SELECT,
      from: Prisma.sql`${BANK_FROM} WHERE ${this.bankScope(cid)} ${filter}`,
      sortable: { bankCode: Prisma.sql`b."BankCode"`, bankName: Prisma.sql`b."BankName"`, branchName: Prisma.sql`b."BranchName"`, swiftCode: Prisma.sql`b."SwiftCode"` },
      defaultSortBy: 'bankCode', defaultSortDir: 'asc', tiebreak: Prisma.sql`b."RecId"`, legacyLimit: 500,
    }, paging, (rows) => rows.map((r) => this.shapeBank(r, cid)));
  }

  private async findBank(where: Prisma.Sql) {
    const cid = await this.cid();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT ${BANK_SELECT} ${BANK_FROM} WHERE ${this.bankScope(cid)} AND ${where}`);
    if (!rows.length) throw new NotFoundException('Bank not found');
    return this.shapeBank(rows[0], cid);
  }
  getBank(id: number) { return this.findBank(Prisma.sql`b."RecId" = ${id}`); }
  getBankByCode(code: string) { return this.findBank(Prisma.sql`LOWER(b."BankCode") = LOWER(${String(code).trim()})`); }

  private async bankValues(dto: Record<string, any>, creating: boolean) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'bankCode')) {
      const code = text(dto.bankCode);
      if (!code) throw new BadRequestException('Code is required');
      if (code.length > 25) throw new BadRequestException(`Code is ${code.length} characters — at most 25`);
      v.BankCode = code;
    }
    this.textValues(dto, BANK_TEXT, v);
    if ((creating || has(dto, 'bankName')) && !v.BankName) throw new BadRequestException('Name is required');
    for (const [key, col] of BANK_FLAGS) if (has(dto, key)) v[col] = flag(dto[key]);
    if (creating && !has(dto, 'inUse')) v.InUse = 1;
    for (const [key, col, table, label] of BANK_REFS) {
      if (!has(dto, key)) continue;
      v[col] = this.id(dto[key], label);
      await this.assertRef(table, v[col] as number | null, label);
    }
    return v;
  }

  private async assertBankCodeFree(code: string, cid: number, excludeId?: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "FI_Bank" WHERE COALESCE("IsDeleted", 0) = 0 AND "CompanyId" = ${cid} AND LOWER("BankCode") = LOWER(${code})
        ${excludeId ? Prisma.sql`AND "RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A bank with code ${code} already exists`);
  }

  /** The company's own bank (shared legacy rows can't be changed here). */
  private async ownBank(id: number) {
    const b = await this.getBank(id);
    if (b.readOnly) throw new ConflictException(`Bank ${b.bankCode} is shared legacy data and can't be changed here`);
    return b;
  }

  async createBank(dto: Record<string, any>, userId: number) {
    const ctx = await currentLegacyCompany(this.prisma);
    const v = await this.bankValues(dto ?? {}, true);
    await this.assertBankCodeFree(v.BankCode as string, ctx.legacyCompanyId);
    const cols = Object.keys(v);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "FI_Bank" ("CompanyId", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))}, "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${ctx.legacyCompanyId}, ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId"::int as id`);
    return this.getBank(rows[0].id);
  }

  async updateBank(id: number, dto: Record<string, any>, userId: number) {
    await this.ownBank(id);
    const v = await this.bankValues(dto ?? {}, false);
    if (v.BankCode !== undefined) await this.assertBankCodeFree(v.BankCode as string, await this.cid(), id);
    const cols = Object.keys(v);
    if (cols.length) {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "FI_Bank" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
        WHERE "RecId" = ${id}`);
    }
    return this.getBank(id);
  }

  async removeBank(id: number, userId: number) {
    const b = await this.ownBank(id);
    const refs = await this.referrers(BANK_REFERRERS, id);
    if (refs.length) throw new ConflictException(`Bank ${b.bankCode} cannot be deleted because related ${refs.join(', ')} records exist.`);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE "FI_Bank" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${id}`);
    return { message: 'Deleted' };
  }

  // ── Bank Account Card ───────────────────────────────────────────────────────────────────
  private accountScope(cid: number) {
    return Prisma.sql`COALESCE(a."IsDeleted", 0) = 0 AND ${this.bankScope(cid)}`;
  }
  private shapeAccount(row: any, cid: number) {
    const r = sanitizeRawRow(row);
    return { ...r, readOnly: r.companyId == null || Number(r.companyId) !== cid };
  }

  async listAccounts(search?: string, bankId?: number, paging: ListPaging | null = null) {
    const cid = await this.cid();
    const term = text(search);
    const where: Prisma.Sql[] = [this.accountScope(cid)];
    if (bankId) where.push(Prisma.sql`a."BankId" = ${bankId}`);
    if (term) where.push(Prisma.sql`(a."AccountCode" ILIKE ${`%${term}%`} OR a."AccountName" ILIKE ${`%${term}%`} OR a."AccountNo" ILIKE ${`%${term}%`} OR a."IbanNo" ILIKE ${`%${term}%`})`);
    return runLegacyList(this.prisma, {
      select: ACCOUNT_SELECT,
      from: Prisma.sql`${ACCOUNT_FROM} WHERE ${Prisma.join(where, ' AND ')}`,
      sortable: { accountCode: Prisma.sql`a."AccountCode"`, accountName: Prisma.sql`a."AccountName"`, bankCode: Prisma.sql`b."BankCode"`, forexCode: Prisma.sql`fx."ForexCode"` },
      defaultSortBy: 'accountCode', defaultSortDir: 'asc', tiebreak: Prisma.sql`a."RecId"`, legacyLimit: 500,
    }, paging, (rows) => rows.map((r) => this.shapeAccount(r, cid)));
  }

  private async findAccount(where: Prisma.Sql) {
    const cid = await this.cid();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT ${ACCOUNT_SELECT} ${ACCOUNT_FROM} WHERE ${this.accountScope(cid)} AND ${where}`);
    if (!rows.length) throw new NotFoundException('Bank account not found');
    return this.shapeAccount(rows[0], cid);
  }
  getAccount(id: number) { return this.findAccount(Prisma.sql`a."RecId" = ${id}`); }
  getAccountByCode(code: string) { return this.findAccount(Prisma.sql`LOWER(a."AccountCode") = LOWER(${String(code).trim()})`); }

  private async accountValues(dto: Record<string, any>, creating: boolean) {
    const v: Record<string, unknown> = {};
    if (creating || has(dto, 'accountCode')) {
      const code = text(dto.accountCode);
      if (!code) throw new BadRequestException('Code is required');
      if (code.length > 25) throw new BadRequestException(`Code is ${code.length} characters — at most 25`);
      v.AccountCode = code;
    }
    this.textValues(dto, ACCOUNT_TEXT, v);
    if ((creating || has(dto, 'accountName')) && !v.AccountName) throw new BadRequestException('Name is required');
    for (const [key, col] of ACCOUNT_FLAGS) if (has(dto, key)) v[col] = flag(dto[key]);
    if (creating && !has(dto, 'inUse')) v.InUse = 1;
    for (const [key, col, label] of ACCOUNT_NUMBERS) if (has(dto, key)) v[col] = this.num(dto[key], label);
    if (has(dto, 'forexId')) { v.ForexId = this.id(dto.forexId, 'forex'); await this.assertRef('MD_Forex', v.ForexId as number | null, 'Forex'); }
    return v;
  }

  /** Account codes are unique within the company (across its banks). */
  private async assertAccountCodeFree(code: string, cid: number, excludeId?: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "FI_BankAccount" a JOIN "FI_Bank" b ON b."RecId" = a."BankId"
      WHERE COALESCE(a."IsDeleted", 0) = 0 AND b."CompanyId" = ${cid} AND LOWER(a."AccountCode") = LOWER(${code})
        ${excludeId ? Prisma.sql`AND a."RecId" <> ${excludeId}` : Prisma.empty}`);
    if (rows.length) throw new ConflictException(`A bank account with code ${code} already exists`);
  }

  private async ownAccount(id: number) {
    const a = await this.getAccount(id);
    if (a.readOnly) throw new ConflictException(`Bank account ${a.accountCode} is shared legacy data and can't be changed here`);
    return a;
  }

  async createAccount(dto: Record<string, any>, userId: number) {
    const ctx = await currentLegacyCompany(this.prisma);
    const bankId = this.id(dto?.bankId, 'bank');
    if (!bankId) throw new BadRequestException('Bank is required');
    await this.ownBank(bankId);
    const v = await this.accountValues(dto ?? {}, true);
    await this.assertAccountCodeFree(v.AccountCode as string, ctx.legacyCompanyId);
    const cols = Object.keys(v);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "FI_BankAccount" ("BankId", "WorkplaceId", ${Prisma.raw(cols.map((c) => `"${c}"`).join(', '))}, "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${bankId}, ${ctx.workplaceId}, ${Prisma.join(cols.map((c) => this.sqlValue(c, v[c])))}, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId"::int as id`);
    return this.getAccount(rows[0].id);
  }

  async updateAccount(id: number, dto: Record<string, any>, userId: number) {
    await this.ownAccount(id);
    if (has(dto, 'bankId')) {
      const bankId = this.id(dto.bankId, 'bank');
      if (!bankId) throw new BadRequestException('Bank is required');
      await this.ownBank(bankId);
    }
    const v = await this.accountValues(dto ?? {}, false);
    if (has(dto, 'bankId')) v.BankId = Number(dto.bankId);
    if (v.AccountCode !== undefined) await this.assertAccountCodeFree(v.AccountCode as string, await this.cid(), id);
    const cols = Object.keys(v);
    if (cols.length) {
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "FI_BankAccount" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${this.sqlValue(c, v[c])}`))}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
        WHERE "RecId" = ${id}`);
    }
    return this.getAccount(id);
  }

  async removeAccount(id: number, userId: number) {
    const a = await this.ownAccount(id);
    const refs = await this.referrers(ACCOUNT_REFERRERS, id);
    if (refs.length) throw new ConflictException(`Bank account ${a.accountCode} cannot be deleted because related ${refs.join(', ')} records exist.`);
    await this.prisma.$executeRaw(Prisma.sql`UPDATE "FI_BankAccount" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId} WHERE "RecId" = ${id}`);
    return { message: 'Deleted' };
  }

  private async storedIntegration(accountId: number) {
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ia."RecId"::int as id, ia."TypeNo"::int as "typeNo", ia."GLAccountId" as "glAccountId", g."AccountCode" as "glAccountCode", g."AccountName" as "glAccountName",
        ia."CostCenterId" as "costCenterId", c."CostCenterCode" as "costCenterCode", c."CostCenterName" as "costCenterName",
        COALESCE(ia."InUse", 0) = 1 as "inUse"
      FROM "FI_BankAccountIA" ia
      LEFT JOIN "GL_Account" g ON g."RecId" = ia."GLAccountId"
      LEFT JOIN "FI_CostCenter" c ON c."RecId" = ia."CostCenterId"
      WHERE ia."BankAccountId" = ${accountId} AND COALESCE(ia."IsDeleted", 0) = 0
      ORDER BY ia."TypeNo", ia."RecId"`)) as any[];
  }

  /**
   * Integration tab: EVERY legacy account type in legacy order (bank-account-types.config.ts). A type with a
   * verified number shows its stored mapping (or an empty row) and is editable; a type whose number is not
   * verified is a locked placeholder (typeNo null, editable false — nothing can be saved for it). Then any
   * other stored FI_BankAccountIA rows, unlabelled ("Type N"), still editable. `key` identifies each row.
   * typesConfirmed = every legacy type's number is verified; unconfirmedLabels = the locked ones.
   */
  async integration(accountId: number) {
    await this.getAccount(accountId);
    const stored = await this.storedIntegration(accountId);
    const byType = new Map<number, any>();
    for (const r of stored) if (!byType.has(r.typeNo)) byType.set(r.typeNo, r);
    const empty = { id: null, glAccountId: null, glAccountCode: null, glAccountName: null, costCenterId: null, costCenterCode: null, costCenterName: null };
    const rows: any[] = this.iaTypes.map((t, i) => (t.typeNo == null
      ? { ...empty, key: `pending-${i}`, typeNo: null, typeLabel: t.label, inUse: false, editable: false }
      : { ...(byType.get(t.typeNo) ?? { ...empty, typeNo: t.typeNo, inUse: true }), key: `type-${t.typeNo}`, typeLabel: t.label, editable: true }));
    const configured = new Set(verifiedTypes(this.iaTypes).map((t) => t.typeNo));
    for (const r of byType.values()) if (!configured.has(r.typeNo)) rows.push({ ...r, key: `type-${r.typeNo}`, typeLabel: null, editable: true });
    const unconfirmedLabels = this.iaTypes.filter((t) => t.typeNo == null).map((t) => t.label);
    return { typesConfirmed: unconfirmedLabels.length === 0, unconfirmedLabels, rows };
  }

  /**
   * Sets one account type's GL account / cost center / In Use (FI_BankAccountIA, inserted on first save).
   * Allowed for a confirmed type or a type already stored for this account — never a guessed TypeNo.
   * The GL account must be the company's own (and active when chosen); the cost center the company's own
   * or shared (active when chosen). Needs master-data:update (controller).
   */
  async updateIntegration(accountId: number, typeNoRaw: number, dto: Record<string, any>, userId: number) {
    await this.ownAccount(accountId);
    const typeNo = Number(typeNoRaw);
    if (!Number.isInteger(typeNo)) throw new BadRequestException('Invalid account type');
    const stored = (await this.storedIntegration(accountId)).find((r) => r.typeNo === typeNo) ?? null;
    if (!stored && !verifiedTypes(this.iaTypes).some((t) => t.typeNo === typeNo)) {
      throw new BadRequestException(`Account type ${typeNo} is not a confirmed bank account integration type`);
    }
    const cid = await this.cid();
    const v: Record<string, unknown> = {};
    if (has(dto, 'glAccountId')) {
      v.GLAccountId = this.id(dto.glAccountId, 'account');
      if (v.GLAccountId != null) {
        const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT "AccountCode" as code, COALESCE("InUse", 0) = 1 as active FROM "GL_Account"
          WHERE "RecId" = ${v.GLAccountId as number} AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`);
        if (!rows.length) throw new BadRequestException('Account not found');
        if (!rows[0].active && Number(stored?.glAccountId) !== v.GLAccountId) throw new BadRequestException(`Account ${rows[0].code} is inactive and cannot be selected`);
      }
    }
    if (has(dto, 'costCenterId')) {
      v.CostCenterId = this.id(dto.costCenterId, 'cost center');
      if (v.CostCenterId != null) {
        const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT "CostCenterCode" as code, COALESCE("InUse", 0) = 1 as active FROM "FI_CostCenter"
          WHERE "RecId" = ${v.CostCenterId as number} AND ("CompanyId" = ${cid} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0`);
        if (!rows.length) throw new BadRequestException('Cost center not found');
        if (!rows[0].active && Number(stored?.costCenterId) !== v.CostCenterId) throw new BadRequestException(`Cost center ${rows[0].code} is inactive and cannot be selected`);
      }
    }
    if (has(dto, 'inUse')) v.InUse = flag(dto.inUse);
    const cols = Object.keys(v);
    if (stored) {
      if (cols.length) {
        await this.prisma.$executeRaw(Prisma.sql`
          UPDATE "FI_BankAccountIA" SET ${Prisma.join(cols.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${v[c] as any}`))}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
          WHERE "RecId" = ${stored.id}`);
      }
    } else {
      if (!has(dto, 'inUse')) v.InUse = 1;
      const all = Object.keys(v);
      await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO "FI_BankAccountIA" ("BankAccountId", "TypeNo", ${Prisma.raw(all.map((c) => `"${c}"`).join(', '))}, "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
        VALUES (${accountId}, ${typeNo}, ${Prisma.join(all.map((c) => Prisma.sql`${v[c] as any}`))}, now(), ${userId}, 0, gen_random_uuid())`);
    }
    return this.integration(accountId);
  }

  // ── Totals (FI_BankAccountTotal, read-only) ─────────────────────────────────────────────
  private int(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n)) throw new BadRequestException(`${label} must be a whole number`);
    return n;
  }
  private totalsWhere(accountIds: Prisma.Sql, q: { year?: string; forexId?: string; type?: string }) {
    const w: Prisma.Sql[] = [Prisma.sql`t."BankAccountId" IN (${accountIds})`];
    const year = this.int(q.year, 'Year');
    const forexId = this.int(q.forexId, 'Forex');
    const type = this.int(q.type, 'Type');
    if (year != null) w.push(Prisma.sql`t."TotalYear" = ${year}`);
    if (forexId != null) w.push(Prisma.sql`t."ForexId" = ${forexId}`);
    if (type != null) w.push(Prisma.sql`t."TotalType" = ${type}`);
    return Prisma.join(w, ' AND ');
  }
  private accountIdsOf(scope: { accountId?: number; bankId?: number }) {
    return scope.accountId ? Prisma.sql`${scope.accountId}` : Prisma.sql`SELECT a."RecId" FROM "FI_BankAccount" a WHERE a."BankId" = ${scope.bankId} AND COALESCE(a."IsDeleted", 0) = 0`;
  }

  /** Status: Debit / Credit per TotalType (and forex), filtered by year / forex. */
  async status(accountId: number, q: { year?: string; forexId?: string } = {}) {
    await this.getAccount(accountId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t."TotalType" as "totalType", t."ForexId" as "forexId", fx."ForexCode" as "forexCode",
        COALESCE(SUM(t."Debit"), 0)::float8 as debit, COALESCE(SUM(t."Credit"), 0)::float8 as credit
      FROM "FI_BankAccountTotal" t LEFT JOIN "MD_Forex" fx ON fx."RecId" = t."ForexId"
      WHERE ${this.totalsWhere(this.accountIdsOf({ accountId }), q)}
      GROUP BY t."TotalType", t."ForexId", fx."ForexCode" ORDER BY t."TotalType", fx."ForexCode"`);
    const label = new Map(verifiedTypes(this.totalTypes).map((t) => [t.typeNo, t.label]));
    return (sanitizeRawRow(rows) as any[]).map((r) => ({ ...r, typeLabel: label.get(Number(r.totalType)) ?? null }));
  }

  // ── Monthly (posted General Ledger, through the Integration mapping) ──────────────────────
  // The bank account's own monthly figures are the POSTED General Ledger movements of the GL account(s)
  // its Integration tab maps it to (FI_BankAccountIA: live, In Use rows whose GL account is this company's
  // and not deleted), computed by GlBalanceService.monthly — the same calculation as the Chart of Accounts
  // Account Card › Monthly, so the two screens always agree. Type = the Integration Account Type
  // (TypeNo — e.g. 1 CHS-Current Account); "all types" sums each DISTINCT mapped GL account once.
  // Why not FI_BankAccountTotal: that legacy table was maintained only by the legacy ERP's database
  // trigger (FI_BankReceiptItemInsert → EditBankAccountTotal); NexusCore has no such trigger and never
  // writes it, so it stays empty while vouchers post to the mapped GL account. (Status and Forex Balance
  // Breakdowns still read it — unchanged.)
  // A GL account mapped by more than one bank account carries all of their postings: monthlyMeta lists
  // those other bank accounts (sharedWith) so the screen can say so, never silently mixing them.
  private async mappedGlAccounts(accountId: number, type: number | null) {
    const cid = await this.cid();
    return this.prisma.$queryRaw<{ typeNo: number; glAccountId: number; glAccountCode: string; glAccountName: string; sharedWith: string[] | null }[]>(Prisma.sql`
      SELECT ia."TypeNo"::int as "typeNo", g."RecId"::int as "glAccountId", g."AccountCode"::text as "glAccountCode", g."AccountName"::text as "glAccountName",
        (SELECT array_agg(DISTINCT oa."AccountCode"::text) FROM "FI_BankAccountIA" o JOIN "FI_BankAccount" oa ON oa."RecId" = o."BankAccountId" AND COALESCE(oa."IsDeleted", 0) = 0
          WHERE o."GLAccountId" = ia."GLAccountId" AND o."BankAccountId" <> ia."BankAccountId" AND COALESCE(o."IsDeleted", 0) = 0 AND COALESCE(o."InUse", 0) = 1) as "sharedWith"
      FROM "FI_BankAccountIA" ia
      JOIN "GL_Account" g ON g."RecId" = ia."GLAccountId" AND g."CompanyId" = ${cid} AND COALESCE(g."IsDeleted", 0) = 0
      WHERE ia."BankAccountId" = ${accountId} AND COALESCE(ia."IsDeleted", 0) = 0 AND COALESCE(ia."InUse", 0) = 1
        ${type == null ? Prisma.empty : Prisma.sql`AND ia."TypeNo" = ${type}`}
      ORDER BY ia."TypeNo", ia."RecId"`);
  }

  /** Monthly tab filters: years with posted lines on the mapped GL account(s), the mapped Account Types, the mapping itself. */
  async monthlyMeta(accountId: number) {
    await this.getAccount(accountId);
    const mapped = await this.mappedGlAccounts(accountId, null);
    const glIds = [...new Set(mapped.map((m) => m.glAccountId))];
    const years = new Set<number>();
    for (const glId of glIds) {
      const r = await this.glBalances.monthly(glId, { year: new Date().getFullYear() });
      for (const y of r.years) years.add(Number(y));
    }
    const label = new Map(verifiedTypes(this.iaTypes).map((t) => [t.typeNo, t.label]));
    const types = [...new Set(mapped.map((m) => m.typeNo))].sort((a, b) => a - b);
    return {
      years: [...years].sort((a, b) => a - b), types, typeLabels: Object.fromEntries(types.map((t) => [t, label.get(t) ?? null])),
      accounts: mapped.map((m) => ({ ...m, sharedWith: m.sharedWith ?? [] })),
    };
  }

  /**
   * Monthly: one year's POSTED Debit / Credit / Balance per calendar month (voucher date) of the mapped GL
   * account(s), optionally one Account Type; months with no posted movement are omitted (as before).
   * Balance = Debit − Credit of the month (the Account Card's rule). Exact decimal sums across GL accounts.
   */
  async monthly(accountId: number, q: { year?: string; forexId?: string; type?: string } = {}) {
    await this.getAccount(accountId);
    const year = this.int(q.year, 'Year');
    if (year == null) throw new BadRequestException('Year is required');
    if (year < 1900 || year > 9999) throw new BadRequestException('Year must be a 4-digit year');
    const type = this.int(q.type, 'Type');
    const forexId = this.int(q.forexId, 'Forex');
    const glIds = [...new Set((await this.mappedGlAccounts(accountId, type)).map((m) => m.glAccountId))];
    // Decimal text → integer units of 1e-8 (the amount columns' scale), so sums stay exact.
    const SCALE = 100_000_000n;
    const units = (s: string) => {
      const [i, f = ''] = String(s).replace(/^-/, '').split('.');
      const v = BigInt(i || '0') * SCALE + BigInt((f + '00000000').slice(0, 8));
      return String(s).startsWith('-') ? -v : v;
    };
    const text = (u: bigint) => {
      const a = u < 0n ? -u : u;
      return `${u < 0n ? '-' : ''}${a / SCALE}.${String(a % SCALE).padStart(8, '0')}`;
    };
    const byMonth = new Map<number, { debit: bigint; credit: bigint }>();
    for (const glId of glIds) {
      const r = await this.glBalances.monthly(glId, { year, forexId });
      for (const m of r.rows as any[]) {
        const t = byMonth.get(Number(m.month)) ?? { debit: 0n, credit: 0n };
        t.debit += units(m.debit);
        t.credit += units(m.credit);
        byMonth.set(Number(m.month), t);
      }
    }
    return [...byMonth.entries()]
      .filter(([, t]) => t.debit !== 0n || t.credit !== 0n)
      .sort(([a], [b]) => a - b)
      .map(([month, t]) => ({
        year: null, month, forexId: null, forexCode: null,
        // Same JSON number contract as before (the grid formats them); computed exactly above.
        debit: Number(text(t.debit)), credit: Number(text(t.credit)), balance: Number(text(t.debit - t.credit)),
      }));
  }

  /** Forex Balance Breakdowns: per (year when yearBased) month and forex. */
  async forexBreakdown(scope: { accountId?: number; bankId?: number }, q: { type?: string; yearBased?: string } = {}) {
    if (scope.accountId) await this.getAccount(scope.accountId);
    else await this.getBank(scope.bankId!);
    return this.periods(scope, q, q.yearBased === '1' || q.yearBased === 'true', true);
  }

  private async periods(scope: { accountId?: number; bankId?: number }, q: { year?: string; forexId?: string; type?: string }, byYear: boolean, byForex = false) {
    const yearCol = byYear ? Prisma.sql`t."TotalYear"` : Prisma.sql`NULL::int`;
    const forexCols = byForex ? Prisma.sql`, t."ForexId" as "forexId", fx."ForexCode" as "forexCode"` : Prisma.empty;
    const forexGroup = byForex ? Prisma.sql`, t."ForexId", fx."ForexCode"` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${yearCol} as "year", t."TotalMonth" as "month" ${forexCols},
        COALESCE(SUM(t."Debit"), 0)::float8 as debit, COALESCE(SUM(t."Credit"), 0)::float8 as credit,
        (COALESCE(SUM(t."Debit"), 0) - COALESCE(SUM(t."Credit"), 0))::float8 as balance
      FROM "FI_BankAccountTotal" t LEFT JOIN "MD_Forex" fx ON fx."RecId" = t."ForexId"
      WHERE ${this.totalsWhere(this.accountIdsOf(scope), q)}
      GROUP BY ${byYear ? Prisma.sql`t."TotalYear", ` : Prisma.empty} t."TotalMonth" ${forexGroup}
      ORDER BY ${byYear ? Prisma.sql`t."TotalYear", ` : Prisma.empty} t."TotalMonth" ${byForex ? Prisma.sql`, fx."ForexCode"` : Prisma.empty}`);
    return sanitizeRawRow(rows);
  }

  /** Years / TotalTypes present for an account (filter dropdowns). */
  async totalsMeta(accountId: number) {
    await this.getAccount(accountId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT array_agg(DISTINCT "TotalYear"::int) FILTER (WHERE "TotalYear" IS NOT NULL) as years,
        array_agg(DISTINCT "TotalType"::int) FILTER (WHERE "TotalType" IS NOT NULL) as types
      FROM "FI_BankAccountTotal" WHERE "BankAccountId" = ${accountId}`);
    const label = new Map(verifiedTypes(this.totalTypes).map((t) => [t.typeNo, t.label]));
    const types = (rows[0]?.types ?? []).map(Number).sort((x: number, y: number) => x - y);
    return { years: (rows[0]?.years ?? []).map(Number).sort(), types, typeLabels: Object.fromEntries(types.map((t: number) => [t, label.get(t) ?? null])) };
  }

  /** Shared reference pickers with no generic Master Lookup key: main bank, district, town, street. */
  async refs(kind: string, search?: string, parentId?: number) {
    const cfg = REF_TABLES[kind];
    if (!cfg) throw new BadRequestException(`Unknown lookup ${kind}`);
    const term = text(search);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, ${Prisma.raw(`"${cfg.code}"`)} as code, ${Prisma.raw(`"${cfg.name}"`)} as name
      FROM ${Prisma.raw(`"${cfg.table}"`)}
      WHERE COALESCE("IsDeleted", 0) = 0 AND COALESCE("InUse", 1) = 1
        ${parentId && cfg.parent ? Prisma.sql`AND ${Prisma.raw(`"${cfg.parent}"`)} = ${parentId}` : Prisma.empty}
        ${term ? Prisma.sql`AND (${Prisma.raw(`"${cfg.code}"`)} ILIKE ${`%${term}%`} OR ${Prisma.raw(`"${cfg.name}"`)} ILIKE ${`%${term}%`})` : Prisma.empty}
      ORDER BY 2 LIMIT 200`);
    return sanitizeRawRow(rows);
  }
}
