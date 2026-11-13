// Current Account Receipts (Finance ERP › General Ledger) on FI_Receipt / FI_ReceiptItem — on the
// throwaway test database only (`npm run test:current-account-receipt`). Every row is created here;
// nothing is posted, approved or reversed.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { CurrentAccountReceiptService, CurrentAccountReceiptActor } from '../../src/modules/legacy-erp/current-account-receipt.service';
import { CurrentAccountReceiptController } from '../../src/modules/legacy-erp/current-account-receipt.controller';
import { CURRENT_ACCOUNT_RECEIPT_TYPES } from '../../src/modules/legacy-erp/current-account-receipt-types.config';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: CurrentAccountReceiptService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const ACTOR: CurrentAccountReceiptActor = { userId: 7 };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const dbRow = async (sql: Prisma.Sql) => (await prisma.$queryRaw<any[]>(sql))[0];
const rowsOf = (r: any) => (Array.isArray(r) ? r : r.rows);
const m = { caA: 0, caA2: 0, caB: 0, cashA: 0, cashB: 0, ccA: 0, forex: 0 };

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace', 'MD_Forex', 'FI_Cash']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };
  const ca = (cid: number, name: string) => one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (${cid}, ${uniq('S-')}, ${name}, 0) RETURNING "RecId" as id`);
  m.caA = await ca(1, 'Imprest A/C Mr Azhar Purchaser');
  m.caA2 = await ca(1, 'Dealer A');
  m.caB = await ca(bId, 'Party B');
  const cash = (cid: number) => one(Prisma.sql`INSERT INTO "FI_Cash" ("CompanyId", "CashCode", "Explanation", "InUse", "IsDeleted", "UUID") VALUES (${cid}, ${uniq('01').slice(0, 25)}, 'Cash in Hand', 1, 0, gen_random_uuid()) RETURNING "RecId" as id`);
  m.cashA = await cash(1);
  m.cashB = await cash(bId);
  m.ccA = await one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted") VALUES (1, ${uniq('CC')}, 'Main', 1, 0) RETURNING "RecId" as id`);
  m.forex = await one(Prisma.sql`INSERT INTO "MD_Forex" ("ForexCode", "ForexName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('F').slice(0, 25)}, 'Test forex', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
  svc = new CurrentAccountReceiptService(prisma, new DeleteDependencyService(prisma), { recordSafe: async () => {} } as any);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

const newReceipt = (ctx: LegacyCompanyContext, receiptType = 1, extra: Record<string, any> = {}) =>
  as(ctx, () => svc.create({ receiptType, receiptDate: '2026-05-04', ...extra }, ACTOR));

describe('Types', () => {
  test('the legacy list (id + label); 1 debit-only, 2 credit-only; unknown types refused', async () => {
    assert.deepEqual(CURRENT_ACCOUNT_RECEIPT_TYPES.map((t) => `${t.receiptType}-${t.label}`), [
      '1-Cash Payment', '2-Cash Collection', '3-Debit Note', '4-Credit Note', '5-Transfer Receipt', '6-Opening Receipt', '7-Expense Receipt',
      '12-Special Receipt', '15-Factoring Receipt', '16-Forex Rate Difference (Debit)', '17-Forex Rate Difference (Credit)',
      '18-Term Rate Difference (Debit)', '19-Term Rate Difference (Credit)', '40-Company Credit Card Receipt',
    ]);
    assert.deepEqual(CURRENT_ACCOUNT_RECEIPT_TYPES.filter((t) => t.amountSide !== 'both').map((t) => [t.receiptType, t.amountSide]), [[1, 'debit'], [2, 'credit']]);
    await assert.rejects(newReceipt(A, 8), /Unknown current account receipt type/);
  });
});

describe('Header and list', () => {
  test('numbered 8 digits per company + type; header fields incl. cash saved; other company refused', async () => {
    const r1 = await newReceipt(A, 2, { cashId: m.cashA, documentNo: 'D', accessCode: 'AC', specialCode: 'SP', controlCode: 0, costCenterId: m.ccA, forexId: m.forex, forexRate: 0, explanation: 'x' });
    const r2 = await newReceipt(A, 2);
    assert.match(r1.receiptNo, /^\d{8}$/);
    assert.equal(BigInt(r2.receiptNo), BigInt(r1.receiptNo) + 1n);
    assert.equal(r1.receiptTypeLabel, 'Cash Collection');
    assert.equal(r1.cashId, m.cashA);
    await assert.rejects(newReceipt(A, 2, { cashId: m.cashB }), /Cash not found/);
    await assert.rejects(as(B, () => svc.get(r1.id)), /not found/);
    await assert.rejects(as(B, () => svc.update(r1.id, { explanation: 'y' }, ACTOR)), /not found/);
  });

  test('list: company + configured types only; filter, search by cash code, sort', async () => {
    const tag = uniq('L');
    const a1 = await newReceipt(A, 1, { explanation: tag, receiptDate: '2026-03-26', cashId: m.cashA });
    const a2 = await newReceipt(A, 2, { explanation: tag, receiptDate: '2026-04-27' });
    const b1 = await newReceipt(B, 1, { explanation: tag });
    const listA = rowsOf(await as(A, () => svc.list(tag, {}, { page: 1, pageSize: 50 })));
    assert.deepEqual(listA.map((r: any) => r.id), [a2.id, a1.id]);
    assert.ok(!listA.some((r: any) => r.id === b1.id));
    assert.deepEqual(rowsOf(await as(A, () => svc.list(tag, { receiptType: '1' }, null))).map((r: any) => r.id), [a1.id]);
    const cashCode = (await dbRow(Prisma.sql`SELECT "CashCode" as c FROM "FI_Cash" WHERE "RecId" = ${m.cashA}`)).c;
    assert.ok(rowsOf(await as(A, () => svc.list(cashCode, {}, null))).some((r: any) => r.id === a1.id));
    const byType = rowsOf(await as(A, () => svc.list(tag, {}, { page: 1, pageSize: 50, sortBy: 'receiptType', sortDir: 'asc' })));
    assert.deepEqual(byType.map((r: any) => r.receiptType), [1, 2]);
    // An FI_Receipt of a type this screen doesn't handle is never listed.
    const other = await one(Prisma.sql`INSERT INTO "FI_Receipt" ("CompanyId", "ReceiptType", "ReceiptNo", "Explanation", "IsDeleted", "UUID") VALUES (1, 99, ${uniq('X').slice(0, 25)}, ${tag}, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
    assert.ok(!rowsOf(await as(A, () => svc.list(tag, {}, null))).some((r: any) => r.id === other));
    await assert.rejects(as(A, () => svc.get(other)), /not found/);
  });
});

describe('Lines', () => {
  test('saved with every grid column, company stamped, totals kept in step', async () => {
    const r = await newReceipt(A, 3);
    const l = await as(A, () => svc.createItem(r.id, {
      currentAccountId: m.caA, dealerId: m.caA2, controlCode: 1, specialCode: 'S', accessCode: 'AC', costCenterId: m.ccA, explanation: 'Imprest',
      termDate: '2026-06-01', documentNo: 'D1', cardNo: '4111', installmentCount: 3, debit: 5000, forexId: m.forex, forexRate: 1, forexDebit: 0,
      tranForexId: m.forex, tranForexRate: 1, tranForexDebit: 0,
    }, ACTOR));
    assert.equal(l.currentAccountName, 'Imprest A/C Mr Azhar Purchaser');
    assert.equal(l.dealerName, 'Dealer A');
    assert.equal(l.termDate, '2026-06-01');
    assert.deepEqual([l.cardNo, l.installmentCount, l.debit, l.itemOrderNo], ['4111', 3, 5000, 1]);
    assert.deepEqual(await dbRow(Prisma.sql`SELECT "CompanyId" as c, "ReceiptType" as t FROM "FI_ReceiptItem" WHERE "RecId" = ${l.id}`), { c: 1, t: 3 });
    await as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, credit: 200 }, ACTOR));
    let h = await as(A, () => svc.get(r.id));
    assert.deepEqual([h.debit, h.credit], [5000, 200]);
    await as(A, () => svc.updateItem(r.id, l.id, { debit: 4000 }, ACTOR));
    h = await as(A, () => svc.get(r.id));
    assert.equal(h.debit, 4000);
  });

  test('rules: current account of the company required; one side; type 1 debit-only, type 2 credit-only', async () => {
    const r = await newReceipt(A, 3);
    await assert.rejects(as(A, () => svc.createItem(r.id, { debit: 1 }, ACTOR)), /Current account is required/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { currentAccountId: m.caB, debit: 1 }, ACTOR)), /Current account not found/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, debit: 1, credit: 1 }, ACTOR)), /not both/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, tranForexDebit: 1, tranForexCredit: 1 }, ACTOR)), /not both/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, manufacturingOrderNo: uniq('NO-WO') }, ACTOR)), /Manufacturing order/);
    const pay = await newReceipt(A, 1);
    await assert.rejects(as(A, () => svc.createItem(pay.id, { currentAccountId: m.caA, credit: 1 }, ACTOR)), /debit-only/);
    await as(A, () => svc.createItem(pay.id, { currentAccountId: m.caA, debit: 1 }, ACTOR));
    const col = await newReceipt(A, 2);
    await assert.rejects(as(A, () => svc.createItem(col.id, { currentAccountId: m.caA, forexDebit: 1 }, ACTOR)), /credit-only/);
  });

  test('posted (GLReceiptId) / approved receipts are read-only; delete soft-deletes lines', async () => {
    for (const flag of ['IsApproved', 'GLReceiptId'] as const) {
      const r = await newReceipt(A, 3);
      const l = await as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, debit: 1 }, ACTOR));
      if (flag === 'GLReceiptId') {
        const gl = await one(Prisma.sql`INSERT INTO "GL_Receipt" ("CompanyId", "ReceiptType", "ReceiptNo", "IsDeleted", "UUID") VALUES (1, 1, ${uniq('T').slice(0, 25)}, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
        await prisma.$executeRaw(Prisma.sql`UPDATE "FI_Receipt" SET "GLReceiptId" = ${gl} WHERE "RecId" = ${r.id}`);
      } else await prisma.$executeRawUnsafe(`UPDATE "FI_Receipt" SET "${flag}" = 1 WHERE "RecId" = ${r.id}`);
      await assert.rejects(as(A, () => svc.updateItem(r.id, l.id, { debit: 2 }, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.remove(r.id, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.assertWritable(r.id)), /cannot be changed/);
    }
    const r = await newReceipt(A, 3);
    await as(A, () => svc.createItem(r.id, { currentAccountId: m.caA, debit: 1 }, ACTOR));
    await as(A, () => svc.remove(r.id, ACTOR));
    assert.deepEqual(await dbRow(Prisma.sql`SELECT h."IsDeleted" as h, i."IsDeleted" as i FROM "FI_Receipt" h JOIN "FI_ReceiptItem" i ON i."CurrentAccountReceiptId" = h."RecId" WHERE h."RecId" = ${r.id}`), { h: 1, i: 1 });
  });

  test('balance comes only from the subledger: unavailable when it is not installed', async () => {
    const b = await as(A, () => svc.accountBalance(m.caA));
    const installed = (await dbRow(Prisma.sql`SELECT to_regclass('"FI_PartyLedgerEntry"') IS NOT NULL as ok`)).ok;
    assert.equal(b.available, installed);
    if (!installed) assert.deepEqual(b, { available: false });
  });
});

describe('Routes', () => {
  test('writes need financial-receipts permissions; no post / approve route', () => {
    const reflector = new Reflector();
    const proto = CurrentAccountReceiptController.prototype as any;
    const resolve = (method: string, http: string) =>
      resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [proto[method], CurrentAccountReceiptController]), http);
    assert.deepEqual(resolve('create', 'POST'), { kind: 'permissions', permissions: [{ module: 'financial-receipts', action: 'create' }], source: 'module' });
    assert.deepEqual(resolve('removeItem', 'DELETE'), { kind: 'permissions', permissions: [{ module: 'financial-receipts', action: 'delete' }], source: 'module' });
    assert.deepEqual(resolve('list', 'GET'), { kind: 'authenticated' });
    for (const name of Object.getOwnPropertyNames(proto)) assert.doesNotMatch(name, /post|approve|reverse/i);
  });
});
