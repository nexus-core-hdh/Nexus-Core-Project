// Bank Cards / Bank Account Cards (FI_Bank / FI_BankAccount / FI_BankAccountIA / FI_BankAccountTotal) —
// on the throwaway test database only (`npm run test:bank-card`). Every row is created here.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { BankCardService } from '../../src/modules/legacy-erp/bank-card.service';
import { GlBalanceService } from '../../src/modules/legacy-erp/gl-balance.service';
import { BankAccountCardController, BankCardController } from '../../src/modules/legacy-erp/bank-card.controller';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: BankCardService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 25);
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const rowsOf = (r: any) => (Array.isArray(r) ? r : r.rows);
let forex = 0;
let metaBank = 0;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace', 'MD_Forex', 'MD_Bank', 'FI_Bank', 'FI_BankAccount']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B')}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB')}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };
  forex = await one(Prisma.sql`INSERT INTO "MD_Forex" ("ForexCode", "ForexName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('F')}, 'Test forex', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
  metaBank = await one(Prisma.sql`INSERT INTO "MD_Bank" ("BankCode", "BankName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('MB')}, 'Soneri Bank Limited', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
  svc = new BankCardService(prisma);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

const newBank = (ctx: LegacyCompanyContext, extra: Record<string, any> = {}) =>
  as(ctx, () => svc.createBank({ bankCode: uniq('0'), bankName: 'Soneri Bank Limited', ...extra }, 7));
const newAccount = (ctx: LegacyCompanyContext, bankId: number, extra: Record<string, any> = {}) =>
  as(ctx, () => svc.createAccount({ bankId, accountCode: uniq('0'), accountName: 'Soneri Bank A/C#1021638061 New Pls Mall', ...extra }, 7));

describe('Bank Card', () => {
  test('General / Address / Transfers fields save and load; company stamped; In Use defaults on; password never exposed', async () => {
    const b = await newBank(A, {
      metaBankId: metaBank, branchCode: 'BR1', branchName: 'Mall Branch', swiftCode: 'SONEPKKA', contactPerson: 'Manager',
      accessCode: 'AC', specialCode: 'SP', isIssuing: true, isAdvising: true, line1: 'Mall Road', postalCode: '54000', phone: '042', email: 'b@x.pk',
      isBankTransfer: true, bankTransferFolder: 'C:\\out', bankTransferAddress: 'sftp://bank', bankTransferUserName: 'user',
      bankTransferPassword: 'secret',
    });
    assert.equal(b.metaBankName, 'Soneri Bank Limited');
    assert.deepEqual([b.isIssuing, b.isBeneficiary, b.isAdvising, b.isCorresponding, b.isBankTransfer, b.inUse], [true, false, true, false, true, true]);
    assert.equal(b.bankTransferUserName, 'user');
    assert.ok(!('bankTransferPassword' in b), 'password not returned');
    const raw = (await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "CompanyId", "BankTransferPassword" as p, "InsertedBy" FROM "FI_Bank" WHERE "RecId" = ${b.id}`))[0];
    assert.deepEqual(raw, { CompanyId: 1, p: null, InsertedBy: 7 }, 'password not written');
    const u = await as(A, () => svc.updateBank(b.id, { bankName: 'Soneri Bank Ltd', inUse: false, branchName: '' }, 7));
    assert.deepEqual([u.bankName, u.inUse, u.branchName], ['Soneri Bank Ltd', false, null]);
    assert.equal((await as(A, () => svc.getBankByCode(b.bankCode.toLowerCase()))).id, b.id);
  });

  test('validation: code + name required, code unique per company, lengths, references', async () => {
    await assert.rejects(as(A, () => svc.createBank({ bankName: 'x' }, 7)), /Code is required/);
    await assert.rejects(as(A, () => svc.createBank({ bankCode: uniq('C') }, 7)), /Name is required/);
    const b = await newBank(A);
    await assert.rejects(newBank(A, { bankCode: b.bankCode.toLowerCase() }), /already exists/);
    await newBank(B, { bankCode: b.bankCode }); // another company may reuse the code
    await assert.rejects(newBank(A, { swiftCode: 'X'.repeat(26) }), /SWIFT Code is 26 characters/);
    await assert.rejects(newBank(A, { cityId: 999999999 }), /City not found/);
  });

  test('company isolation: another company neither lists, reads nor changes a bank; shared legacy rows are read-only', async () => {
    const b = await newBank(A);
    assert.ok(!rowsOf(await as(B, () => svc.listBanks(b.bankCode, null))).some((r: any) => r.id === b.id));
    await assert.rejects(as(B, () => svc.getBank(b.id)), /not found/);
    await assert.rejects(as(B, () => svc.updateBank(b.id, { bankName: 'x' }, 7)), /not found/);
    await assert.rejects(as(B, () => newAccount(B, b.id)), /not found/);
    const shared = await one(Prisma.sql`INSERT INTO "FI_Bank" ("CompanyId", "BankCode", "BankName", "InUse", "IsDeleted", "UUID") VALUES (NULL, ${uniq('S')}, 'Shared', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
    const s = await as(A, () => svc.getBank(shared));
    assert.equal(s.readOnly, true);
    await assert.rejects(as(A, () => svc.updateBank(shared, { bankName: 'x' }, 7)), /shared legacy data/);
  });
});

describe('Bank Account Card', () => {
  test('General / Credit Info fields save and load; list per bank; code unique per company', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id, {
      forexId: forex, forCreditCard: true, interestRate: 1.5, withholdingRate: 0, fundRate: 2, accountNo: '1021638061', ibanNo: 'PK00SONE0001021638061',
      isCreditAccount: true, creditLimit: 500000, chequeCreditLimit: 100, guaranteeLetterLimit: 50,
    });
    assert.deepEqual([a.bankId, a.bankCode, a.forCreditCard, a.isCreditAccount, a.interestRate, a.withholdingRate, a.creditLimit, a.inUse, a.workplaceId],
      [b.id, b.bankCode, true, true, 1.5, 0, 500000, true, 1]);
    assert.equal((await as(A, () => svc.getBank(b.id))).accountCount, 1);
    const list = rowsOf(await as(A, () => svc.listAccounts(undefined, b.id, null)));
    assert.deepEqual(list.map((r: any) => r.id), [a.id]);
    await assert.rejects(newAccount(A, b.id, { accountCode: a.accountCode }), /already exists/);
    await assert.rejects(newAccount(A, b.id, { interestRate: -1 }), /cannot be negative/);
    await assert.rejects(newAccount(A, b.id, { forexId: 999999999 }), /Forex not found/);
    const u = await as(A, () => svc.updateAccount(a.id, { accountName: 'Renamed', forCreditCard: false, creditLimit: '' }, 7));
    assert.deepEqual([u.accountName, u.forCreditCard, u.creditLimit], ['Renamed', false, null]);
    await assert.rejects(as(B, () => svc.getAccount(a.id)), /not found/);
    await assert.rejects(as(B, () => svc.updateAccount(a.id, { accountName: 'x' }, 7)), /not found/);
  });

  test('Status and Forex Balance Breakdowns: totals from FI_BankAccountTotal, filters and calculations', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id);
    const usd = await one(Prisma.sql`INSERT INTO "MD_Forex" ("ForexCode", "ForexName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('U')}, 'US Dollar', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
    const ins = (y: number, m: number, type: number, d: number, c: number, fx = forex) => prisma.$executeRaw(Prisma.sql`
      INSERT INTO "FI_BankAccountTotal" ("BankAccountId", "TotalYear", "TotalMonth", "ForexId", "TotalType", "Debit", "Credit", "UUID")
      VALUES (${a.id}, ${y}, ${m}, ${fx}, ${type}, ${d}, ${c}, gen_random_uuid())`);
    await ins(2026, 3, 1, 1000, 1000);
    await ins(2026, 4, 1, 100, 0);
    await ins(2026, 4, 1, 20, 5, usd);
    await ins(2025, 3, 2, 50, 0);
    // Status: per type + forex, all years by default; year and forex filters.
    const st = await as(A, () => svc.status(a.id, {}));
    assert.deepEqual(st.map((r: any) => [r.totalType, r.forexId, r.debit, r.credit, r.typeLabel]).sort(),
      [[1, forex, 1100, 1000, null], [1, usd, 20, 5, null], [2, forex, 50, 0, null]].sort());
    assert.deepEqual((await as(A, () => svc.status(a.id, { year: '2026' }))).map((r: any) => r.totalType), [1, 1]);
    assert.deepEqual((await as(A, () => svc.status(a.id, { forexId: String(usd) }))).map((r: any) => [r.totalType, r.debit]), [[1, 20]]);
    // Monthly no longer reads FI_BankAccountTotal (see the Monthly test below): these legacy rows add nothing.
    assert.deepEqual(await as(A, () => svc.monthly(a.id, { year: '2026' })), []);
    await assert.rejects(as(A, () => svc.monthly(a.id, {})), /Year is required/);
    // Forex Balance Breakdowns (account and bank).
    const fbYears = await as(A, () => svc.forexBreakdown({ accountId: a.id }, { yearBased: '1' }));
    assert.deepEqual(fbYears.map((r: any) => [r.year, r.month]), [[2025, 3], [2026, 3], [2026, 4], [2026, 4]]);
    const bankFb = await as(A, () => svc.forexBreakdown({ bankId: b.id }, {}));
    assert.equal(bankFb.reduce((t: number, r: any) => t + r.debit, 0), 1170);
    assert.deepEqual(await as(A, () => svc.totalsMeta(a.id)), { years: [2025, 2026], types: [1, 2], typeLabels: { 1: null, 2: null } });
    await assert.rejects(as(B, () => svc.status(a.id, {})), /not found/);
    await assert.rejects(as(B, () => svc.monthly(a.id, { year: '2026' })), /not found/);
    // With confirmed TotalType labels (bank-account-types.config.ts), Status names the types.
    const labelled = new BankCardService(prisma);
    labelled.totalTypes = [{ typeNo: 1, label: 'Label one' }];
    assert.equal((await as(A, () => labelled.status(a.id, { forexId: String(usd) })))[0].typeLabel, 'Label one');
  });

  test('Monthly = posted General Ledger of the Integration-mapped GL account(s) — the Account Card\'s own calculation', async () => {
    const glAccount = (cid: number, name: string) => one(Prisma.sql`
      INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${cid}, ${uniq('GL-')}, ${name}, 1, 0) RETURNING "RecId"::int as id`);
    const ia = (accountId: number, typeNo: number, glAccountId: number, inUse = 1, deleted = 0) => prisma.$executeRaw(Prisma.sql`
      INSERT INTO "FI_BankAccountIA" ("BankAccountId", "TypeNo", "GLAccountId", "InUse", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${accountId}, ${typeNo}, ${glAccountId}, ${inUse}, now(), 7, ${deleted}, gen_random_uuid())`);
    /** A GL voucher of company `cid` with [account, debit, credit] lines; locked = posted when balanced. */
    const voucher = async (cid: number, date: string, lines: Array<[number, string, string]>, locked = 1) => {
      const h = await one(Prisma.sql`
        INSERT INTO "GL_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", "ReceiptDate", "IsLocked", "IsDeleted")
        VALUES (${cid}, 1, 1, ${uniq('V')}, ${date}::timestamp, ${locked}, 0) RETURNING "RecId"::int as id`);
      let n = 0;
      for (const [acc, d, c] of lines) {
        await prisma.$executeRaw(Prisma.sql`
          INSERT INTO "GL_ReceiptItem" ("GLReceiptId", "ReceiptType", "ReceiptDate", "ItemOrderNo", "AccountId", "Debit", "Credit", "IsDeleted")
          VALUES (${h}, 1, ${date}::timestamp, ${++n}, ${acc}, ${d}::numeric, ${c}::numeric, 0)`);
      }
    };
    const b = await newBank(A);
    const a = await newAccount(A, b.id); // the bank account under test
    const other = await newAccount(A, b.id); // another bank account with its own GL account
    const sharer = await newAccount(A, b.id); // a bank account mapped to the SAME GL account as `a`
    const glBank = await glAccount(1, 'Meezan current Account'); // type 1 (CHS-Current Account)
    const glType7 = await glAccount(1, 'Clearing cheques'); // type 7
    const glNotInUse = await glAccount(1, 'Not in use mapping');
    const glDeleted = await glAccount(1, 'Deleted mapping');
    const glOtherBank = await glAccount(1, 'Other bank');
    const glContra = await glAccount(1, 'Supplier');
    const glB = await glAccount(B.legacyCompanyId, 'Company B account');
    await ia(a.id, 1, glBank);
    await ia(a.id, 7, glType7);
    await ia(a.id, 9, glNotInUse, 0);
    await ia(a.id, 10, glDeleted, 1, 1);
    await ia(a.id, 11, glB); // another company's GL account: never used
    await ia(other.id, 1, glOtherBank);
    await ia(sharer.id, 1, glBank);
    // Posted, balanced vouchers (company A = legacy 1).
    await voucher(1, '2026-11-18', [[glContra, '15096', '0'], [glBank, '0', '15096']]); // the Bank Payment: Cr bank 15,096
    await voucher(1, '2026-03-05', [[glBank, '1000.10', '0'], [glContra, '0', '1000.10']]);
    await voucher(1, '2026-03-20', [[glType7, '0.20', '0'], [glContra, '0', '0.20']]); // 1000.10 + 0.20 = 1000.30 exactly
    await voucher(1, '2025-11-10', [[glBank, '50', '0'], [glContra, '0', '50']]); // another year
    await voucher(1, '2026-11-02', [[glNotInUse, '7', '0'], [glDeleted, '0', '7']]); // only unmapped / deleted mappings
    await voucher(1, '2026-11-03', [[glOtherBank, '333', '0'], [glContra, '0', '333']]); // the other bank account
    // Never counted: a draft (not locked) and a locked but unbalanced voucher.
    await voucher(1, '2026-11-01', [[glBank, '999', '0'], [glContra, '0', '999']], 0);
    await voucher(1, '2026-11-04', [[glBank, '888', '0'], [glContra, '0', '1']]);
    await voucher(B.legacyCompanyId, '2026-11-05', [[glB, '444', '0'], [glB, '0', '444']]);

    const rows = (r: any[]) => r.map((x) => [x.month, x.debit, x.credit, x.balance]);
    // All types: each DISTINCT mapped GL account once; months with movements only; balance = debit − credit.
    assert.deepEqual(rows(await as(A, () => svc.monthly(a.id, { year: '2026' }))), [[3, 1000.3, 0, 1000.3], [11, 0, 15096, -15096]]);
    // Type = Integration Account Type.
    assert.deepEqual(rows(await as(A, () => svc.monthly(a.id, { year: '2026', type: '1' }))), [[3, 1000.1, 0, 1000.1], [11, 0, 15096, -15096]]);
    assert.deepEqual(rows(await as(A, () => svc.monthly(a.id, { year: '2026', type: '7' }))), [[3, 0.2, 0, 0.2]]);
    assert.deepEqual(await as(A, () => svc.monthly(a.id, { year: '2026', type: '9' })), [], 'a mapping that is not In Use shows nothing');
    assert.deepEqual(rows(await as(A, () => svc.monthly(a.id, { year: '2025' }))), [[11, 50, 0, 50]]);
    // The other bank account sees only its own GL account.
    assert.deepEqual(rows(await as(A, () => svc.monthly(other.id, { year: '2026' }))), [[11, 333, 0, 333]]);
    // Identical to the Chart of Accounts Account Card › Monthly for the mapped GL account.
    const card = await as(A, () => new GlBalanceService(prisma).monthly(glBank, { year: 2026 }));
    assert.deepEqual(card.rows.filter((m: any) => Number(m.debit) || Number(m.credit)).map((m: any) => [m.month, Number(m.debit), Number(m.credit), Number(m.balance)]),
      rows(await as(A, () => svc.monthly(a.id, { year: '2026', type: '1' }))));
    // Filter metadata: years with posted lines, mapped In Use types, the GL accounts and who else shares one.
    const meta: any = await as(A, () => svc.monthlyMeta(a.id));
    assert.deepEqual([meta.years, meta.types], [[2025, 2026], [1, 7]]);
    assert.equal(meta.typeLabels[1], 'CHS-Current Account');
    assert.deepEqual(meta.accounts.map((x: any) => [x.typeNo, x.glAccountId, x.sharedWith]), [[1, glBank, [sharer.accountCode]], [7, glType7, []]]);
    // Company isolation.
    await assert.rejects(as(B, () => svc.monthly(a.id, { year: '2026' })), /not found/);
    await assert.rejects(as(B, () => svc.monthlyMeta(a.id)), /not found/);
    await assert.rejects(as(A, () => svc.monthly(a.id, { year: '26' })), /4-digit year/);
  });

  test('Integration (shipped config): all 13 legacy labels in order; only CHS (TypeNo 1) editable and savable; unknown stored TypeNo kept, unlabelled and editable', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id);
    const gl = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq('02-02-')}, 'Soneri Bank GL', 1, 0) RETURNING "RecId" as id`);
    const fresh = await as(A, () => svc.integration(a.id));
    assert.equal(fresh.typesConfirmed, false);
    // All 13 labels, exact legacy order, unique keys.
    assert.deepEqual(fresh.rows.map((r: any) => r.typeLabel), ['CHS-Current Account', 'THS-Collection Bonds', 'TMS-Guarantee Bonds', 'TMC-Guarantee Cheques', 'SKK-Bonds Response Credit',
      'CKK-Cheque Response Credit', 'TKS-Clearing Cheques', 'CEK-Settled Cheques', 'Credit Card Account', 'Exchange Profit', 'Exchange Loss',
      'Bank Credits Account', 'Long Term Bank Credits Account']);
    assert.equal(new Set(fresh.rows.map((r: any) => r.key)).size, 13);
    // Only CHS carries a (verified) number and is editable; the 12 others are locked placeholders with NO id.
    assert.deepEqual(fresh.rows[0], { ...fresh.rows[0], id: null, typeNo: 1, editable: true, inUse: true });
    assert.ok(fresh.rows.slice(1).every((r: any) => r.typeNo === null && r.id === null && r.editable === false && r.glAccountId === null));
    assert.deepEqual(fresh.unconfirmedLabels, ['CHS-Current Account', 'THS-Collection Bonds', 'TMS-Guarantee Bonds', 'TMC-Guarantee Cheques', 'SKK-Bonds Response Credit',
      'CKK-Cheque Response Credit', 'TKS-Clearing Cheques', 'CEK-Settled Cheques', 'Credit Card Account', 'Exchange Profit', 'Exchange Loss',
      'Bank Credits Account', 'Long Term Bank Credits Account'].slice(1));
    // Reading never writes anything.
    assert.equal((await prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int n FROM "FI_BankAccountIA" WHERE "BankAccountId" = ${a.id}`))[0].n, 0);
    // CHS saves under the verified TypeNo 1 (inserted), exactly like the legacy rows.
    const saved = await as(A, () => svc.updateIntegration(a.id, 1, { glAccountId: gl }, 7));
    assert.deepEqual([saved.rows[0].typeNo, saved.rows[0].glAccountName, typeof saved.rows[0].id], [1, 'Soneri Bank GL', 'number']);
    assert.deepEqual(await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "TypeNo"::int t, "GLAccountId" g, "InUse" u FROM "FI_BankAccountIA" WHERE "BankAccountId" = ${a.id}`), [{ t: 1, g: gl, u: 1 }]);
    // No unverified number can be saved (any of the numbers the 12 locked types might have).
    for (const guess of [0, 2, 3, 8, 13, 255]) {
      await assert.rejects(as(A, () => svc.updateIntegration(a.id, guess, { glAccountId: gl }, 7)), /not a confirmed bank account integration type/, String(guess));
    }
    assert.deepEqual(await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "TypeNo"::int t FROM "FI_BankAccountIA" WHERE "BankAccountId" = ${a.id}`), [{ t: 1 }], 'nothing written for a guessed number');
    // A stored row of an unverified type is listed as "Type N" and stays editable.
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "FI_BankAccountIA" ("BankAccountId", "TypeNo", "GLAccountId", "InUse", "IsDeleted", "UUID") VALUES (${a.id}, 7, ${gl}, 1, 0, gen_random_uuid())`);
    const ia = await as(A, () => svc.integration(a.id));
    assert.equal(ia.rows.length, 14, '13 legacy rows + the unknown stored one');
    assert.deepEqual([ia.rows[0].typeNo, ia.rows[0].typeLabel, ia.rows[0].glAccountName], [1, 'CHS-Current Account', 'Soneri Bank GL']);
    const unknown = ia.rows[13];
    assert.deepEqual([unknown.typeNo, unknown.typeLabel, unknown.glAccountName, unknown.editable], [7, null, 'Soneri Bank GL', true], 'kept, not given a label');
    const after = await as(A, () => svc.updateIntegration(a.id, 7, { inUse: false, glAccountId: null }, 7));
    assert.deepEqual([after.rows[0].glAccountId, after.rows[13].typeNo, after.rows[13].glAccountId, after.rows[13].inUse], [gl, 7, null, false]);
    assert.deepEqual(await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "TypeNo"::int t FROM "FI_BankAccountIA" WHERE "BankAccountId" = ${a.id} ORDER BY 1`), [{ t: 1 }, { t: 7 }], 'stored number unchanged');
  });

  test('Integration: with confirmed types — one row per type in order, saving inserts then updates, references validated', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id);
    const cfg = new BankCardService(prisma);
    cfg.iaTypes = [{ typeNo: 10, label: 'First type' }, { typeNo: 11, label: 'Second type' }];
    const gl = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq('02-02-')}, 'Bank GL', 1, 0) RETURNING "RecId" as id`);
    const glOff = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq('09-')}, 'Closed', 0, 0) RETURNING "RecId" as id`);
    const glB = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${B.legacyCompanyId}, ${uniq('02-')}, 'Other company', 1, 0) RETURNING "RecId" as id`);
    const cc = await one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted") VALUES (1, ${uniq('CC')}, 'Main', 1, 0) RETURNING "RecId" as id`);
    let ia = await as(A, () => cfg.integration(a.id));
    assert.equal(ia.typesConfirmed, true);
    assert.deepEqual(ia.unconfirmedLabels, []);
    assert.deepEqual(ia.rows.map((r: any) => [r.id, r.typeNo, r.typeLabel, r.glAccountId, r.inUse]), [[null, 10, 'First type', null, true], [null, 11, 'Second type', null, true]]);
    ia = await as(A, () => cfg.updateIntegration(a.id, 10, { glAccountId: gl, costCenterId: cc }, 7));
    const first = ia.rows[0];
    assert.deepEqual([first.typeNo, first.glAccountName, first.costCenterName, first.inUse, typeof first.id], [10, 'Bank GL', 'Main', true, 'number']);
    ia = await as(A, () => cfg.updateIntegration(a.id, 10, { inUse: false }, 7));
    assert.deepEqual([ia.rows[0].id, ia.rows[0].inUse, ia.rows[0].glAccountName], [first.id, false, 'Bank GL'], 'second save updates the same row');
    assert.equal((await prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int n FROM "FI_BankAccountIA" WHERE "BankAccountId" = ${a.id}`))[0].n, 1);
    await assert.rejects(as(A, () => cfg.updateIntegration(a.id, 11, { glAccountId: glOff }, 7)), /inactive/);
    await assert.rejects(as(A, () => cfg.updateIntegration(a.id, 11, { glAccountId: glB }, 7)), /Account not found/);
    await assert.rejects(as(A, () => cfg.updateIntegration(a.id, 12, { glAccountId: gl }, 7)), /not a confirmed/);
    await assert.rejects(as(B, () => cfg.updateIntegration(a.id, 11, { glAccountId: gl }, 7)), /not found/);
  });

  test('delete is refused while referenced; otherwise soft delete', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id);
    await assert.rejects(as(A, () => svc.removeBank(b.id, 7)), /related Bank Account records exist/);
    const r = await one(Prisma.sql`INSERT INTO "FI_BankReceipt" ("CompanyId", "ReceiptType", "ReceiptNo", "IsDeleted", "UUID") VALUES (1, 1, ${uniq('R')}, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "FI_BankReceiptItem" ("BankReceiptId", "BankAccountId", "IsDeleted", "UUID") VALUES (${r}, ${a.id}, 0, gen_random_uuid())`);
    await assert.rejects(as(A, () => svc.removeAccount(a.id, 7)), /Bank Receipt line/);
    const free = await newAccount(A, b.id);
    await as(A, () => svc.removeAccount(free.id, 7));
    await assert.rejects(as(A, () => svc.getAccount(free.id)), /not found/);
  });

  test('reference pickers (main bank) and routes: writes need master-data, reads open, no approval routes', async () => {
    assert.ok((await svc.refs('main-bank', 'Soneri')).some((r: any) => r.id === metaBank));
    await assert.rejects(svc.refs('nope'), /Unknown lookup/);
    const reflector = new Reflector();
    const ia = (BankAccountCardController.prototype as any).updateIntegration;
    assert.deepEqual(resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [ia, BankAccountCardController]), 'PUT'),
      { kind: 'permissions', permissions: [{ module: 'master-data', action: 'update' }], source: 'module' });
    for (const ctrl of [BankCardController, BankAccountCardController]) {
      const proto = ctrl.prototype as any;
      const resolve = (m: string, http: string) => resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [proto[m], ctrl]), http);
      assert.deepEqual(resolve('create', 'POST'), { kind: 'permissions', permissions: [{ module: 'master-data', action: 'create' }], source: 'module' });
      assert.deepEqual(resolve('update', 'PUT'), { kind: 'permissions', permissions: [{ module: 'master-data', action: 'update' }], source: 'module' });
      assert.deepEqual(resolve('list', 'GET'), { kind: 'authenticated' });
      for (const name of Object.getOwnPropertyNames(proto)) assert.doesNotMatch(name, /approv|post/i);
    }
  });
});
