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

  test('Integration, Status, Monthly and Forex Balance Breakdowns read the legacy rows (read-only)', async () => {
    const b = await newBank(A);
    const a = await newAccount(A, b.id);
    const gl = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq('02-02-')}, 'Soneri Bank GL', 1, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "FI_BankAccountIA" ("BankAccountId", "TypeNo", "GLAccountId", "InUse", "IsDeleted", "UUID") VALUES (${a.id}, 1, ${gl}, 1, 0, gen_random_uuid())`);
    const ins = (y: number, m: number, type: number, d: number, c: number) => prisma.$executeRaw(Prisma.sql`
      INSERT INTO "FI_BankAccountTotal" ("BankAccountId", "TotalYear", "TotalMonth", "ForexId", "TotalType", "Debit", "Credit", "UUID")
      VALUES (${a.id}, ${y}, ${m}, ${forex}, ${type}, ${d}, ${c}, gen_random_uuid())`);
    await ins(2026, 3, 1, 1000, 1000);
    await ins(2026, 4, 1, 100, 0);
    await ins(2025, 3, 2, 50, 0);
    const ia = await as(A, () => svc.integration(a.id));
    assert.deepEqual(ia.map((r: any) => [r.typeNo, r.glAccountName, r.inUse]), [[1, 'Soneri Bank GL', true]]);
    const st = await as(A, () => svc.status(a.id, {}));
    assert.deepEqual(st.map((r: any) => [r.totalType, r.debit, r.credit]), [[1, 1100, 1000], [2, 50, 0]]);
    assert.deepEqual((await as(A, () => svc.status(a.id, { year: '2026' }))).map((r: any) => r.totalType), [1]);
    const mo = await as(A, () => svc.monthly(a.id, { type: '1' }));
    assert.deepEqual(mo.map((r: any) => [r.year, r.month, r.balance]), [[2026, 3, 0], [2026, 4, 100]]);
    const fb = await as(A, () => svc.forexBreakdown({ accountId: a.id }, { type: '1' }));
    assert.deepEqual(fb.map((r: any) => [r.year, r.month, r.debit, r.credit]), [[null, 3, 1000, 1000], [null, 4, 100, 0]]);
    const fbYears = await as(A, () => svc.forexBreakdown({ accountId: a.id }, { yearBased: '1' }));
    assert.deepEqual(fbYears.map((r: any) => [r.year, r.month]), [[2025, 3], [2026, 3], [2026, 4]]);
    const bankFb = await as(A, () => svc.forexBreakdown({ bankId: b.id }, {}));
    assert.equal(bankFb.reduce((s: number, r: any) => s + r.debit, 0), 1150);
    assert.deepEqual(await as(A, () => svc.totalsMeta(a.id)), { years: [2025, 2026], types: [1, 2] });
    await assert.rejects(as(B, () => svc.status(a.id, {})), /not found/);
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
