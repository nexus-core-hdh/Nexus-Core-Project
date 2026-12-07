// Style Card / Sample Card → Customer = a Current Account (FI_Account), through the REAL PlmCardsService on the
// throwaway test database (migration 20261204000000_plm_card_current_account applied by prepare-test-db):
// the eligible list (Customer / Customer + Supplier, in use, this legacy company; search by code / name), save →
// reopen, unrelated edits keep it, clearing, refusals (supplier-only, out of use, deleted, another company's,
// unknown, not a number) that write nothing, a saved link that later becomes ineligible, company isolation.
// Run: npm run test:plm-cards
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: PlmCardsService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 30);
let L1: number; let L2: number; // legacy companies (MD_Company)
let ctx1: any; let ctx2: any;
let user: { id: string; branchId: string };
let sampleTypeId: string;
const A: Record<string, number> = {};

const one = async (q: Prisma.Sql) => Number((await prisma.$queryRaw<{ id: bigint }[]>(q))[0].id);
const account = (company: number, name: string, type: number | null, inUse: number | null = 1, deleted = 0) =>
  one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "InUse", "IsDeleted")
    VALUES (${company}, ${uniq('CA-')}, ${name}, ${type}, ${inUse}, ${deleted}) RETURNING "RecId" AS id`);
const as1 = <T>(fn: () => Promise<T>) => runAsLegacyCompany(ctx1, fn);
const as2 = <T>(fn: () => Promise<T>) => runAsLegacyCompany(ctx2, fn);
const linkOf = async (table: 'StyleCard' | 'SampleCard', id: string) =>
  (await prisma.$queryRaw<{ v: number | null }[]>(Prisma.sql`SELECT "CurrentAccountId"::int AS v FROM ${Prisma.raw(`"${table}"`)} WHERE id = ${id}`))[0].v;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new PlmCardsService(prisma, null as any, { assertDeletable: async () => {} } as any, null as any);
  const mdCompany = () => one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C')}, 'PLM customer test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  L1 = await mdCompany(); L2 = await mdCompany();
  const companyId = (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  user = { id: (await prisma.user.create({ data: { companyId, branchId, name: 'u', email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, branchId };
  ctx1 = { companyId, legacyCompanyId: L1, workplaceId: null };
  ctx2 = { companyId: 'other', legacyCompanyId: L2, workplaceId: null };
  sampleTypeId = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  A.customer = await account(L1, 'Acme Customer Ltd', 1);
  A.both = await account(L1, 'Both Ways Traders', 0);
  A.blank = await account(L1, 'Blank Type Co', null, null);
  A.supplier = await account(L1, 'Yarn Supplier Only', 2);
  A.outOfUse = await account(L1, 'Retired Customer', 1, 0);
  A.deleted = await account(L1, 'Deleted Customer', 1, 1, 1);
  A.other = await account(L2, 'Other Company Customer', 1);
});
after(async () => { await prisma.$disconnect(); });

describe('Customer lookup (Current Accounts)', () => {
  test('lists the company\'s Customer / Customer + Supplier accounts in use (blank type counts) — not supplier-only, out-of-use, deleted or another company\'s', async () => {
    const ids = (await as1(() => svc.customerAccounts())).map((a: any) => a.id);
    for (const k of ['customer', 'both', 'blank']) assert.ok(ids.includes(A[k]), k);
    for (const k of ['supplier', 'outOfUse', 'deleted', 'other']) assert.ok(!ids.includes(A[k]), k);
    const other = (await as2(() => svc.customerAccounts())).map((a: any) => a.id);
    assert.ok(other.includes(A.other) && !other.includes(A.customer), 'each company sees only its own');
  });

  test('search by Account Code or Name (case-insensitive); results carry code and name', async () => {
    const code = (await prisma.$queryRaw<{ c: string }[]>(Prisma.sql`SELECT "CurrentAccountCode" c FROM "FI_Account" WHERE "RecId" = ${A.both}`))[0].c;
    const byCode = await as1(() => svc.customerAccounts(code));
    assert.deepEqual(byCode.map((a: any) => [a.id, a.code, a.name]), [[A.both, code, 'Both Ways Traders']]);
    assert.deepEqual((await as1(() => svc.customerAccounts('acme customer'))).map((a: any) => a.id), [A.customer]);
    assert.deepEqual(await as1(() => svc.customerAccounts('yarn supplier')), [], 'supplier-only never found');
  });
});

for (const table of ['StyleCard', 'SampleCard'] as const) {
  const create = (dto: any) => as1(() => (table === 'StyleCard'
    ? svc.createStyleCard({ title: 'Jogger', ...dto }, user.branchId, user.id)
    : svc.createSampleCard({ title: 'Jogger sample', sampleTypeId, ...dto }, user.branchId, user.id)) as Promise<any>);
  const update = (id: string, dto: any, as = as1) => as(() => (table === 'StyleCard' ? svc.updateStyleCard(id, dto) : svc.updateSampleCard(id, dto)) as Promise<any>);
  const get = (id: string, as = as1) => as(() => (table === 'StyleCard' ? svc.getStyleCard(id) : svc.getSampleCard(id)) as Promise<any>);

  describe(`${table} → Customer`, () => {
    test('saved on create, shown on reopen; an unrelated edit (Customer Style No, Contact Person) keeps it; clearing removes it', async () => {
      const c = await create({ currentAccountId: A.customer, customerStyleNo: 'PTL JOGG PANT', contactPerson: 'Ali' });
      assert.deepEqual([c.currentAccount?.id, c.currentAccount?.name, c.currentAccount?.eligible], [A.customer, 'Acme Customer Ltd', true]);
      assert.equal(await linkOf(table, c.id), A.customer);
      const reopened = await get(c.id);
      assert.deepEqual([reopened.currentAccount.id, reopened.customerStyleNo, reopened.contactPerson], [A.customer, 'PTL JOGG PANT', 'Ali']);
      await update(c.id, { customerStyleNo: 'PTL JOGG PANT 2' });
      assert.equal(await linkOf(table, c.id), A.customer, 'not sent = unchanged');
      const changed = await update(c.id, { currentAccountId: String(A.both), contactPerson: 'Sara' });
      assert.deepEqual([changed.currentAccount.id, changed.customerStyleNo, changed.contactPerson], [A.both, 'PTL JOGG PANT 2', 'Sara'], 'only the customer and the sent field change');
      const cleared = await update(c.id, { currentAccountId: null });
      assert.equal(cleared.currentAccount, null);
      assert.equal(await linkOf(table, c.id), null);
      assert.equal((await get(c.id)).customerStyleNo, 'PTL JOGG PANT 2');
    });

    test('refused with a clear message and NOTHING written: supplier-only, out-of-use, deleted, another company\'s, unknown, not a number', async () => {
      const c = await create({ currentAccountId: A.customer, customerStyleNo: 'KEEP' });
      for (const bad of [A.supplier, A.outOfUse, A.deleted, A.other, 999999999, 'abc', -5]) {
        await assert.rejects(update(c.id, { currentAccountId: bad, customerStyleNo: 'CHANGED' }), (e: any) => e?.getStatus?.() === 400 && /Customer/.test(e.message), String(bad));
      }
      const after = await get(c.id);
      assert.deepEqual([after.currentAccount.id, after.customerStyleNo], [A.customer, 'KEEP'], 'the failed saves changed nothing');
      const before = await prisma.styleCard.count() + await prisma.sampleCard.count();
      await assert.rejects(create({ currentAccountId: A.supplier }), /Customer/);
      assert.equal(await prisma.styleCard.count() + await prisma.sampleCard.count(), before, 'a refused create creates nothing');
    });

    test('a saved customer that later goes out of use stays linked (shown as not eligible) through unrelated saves; choosing it anew is refused elsewhere', async () => {
      const acct = await account(L1, 'Soon Retired', 1);
      const c = await create({ currentAccountId: acct });
      await prisma.$executeRaw(Prisma.sql`UPDATE "FI_Account" SET "InUse" = 0 WHERE "RecId" = ${acct}`);
      const kept = await update(c.id, { currentAccountId: acct, customerStyleNo: 'still here' });
      assert.deepEqual([kept.currentAccount.id, kept.currentAccount.eligible], [acct, false]);
      const other = await create({});
      await assert.rejects(update(other.id, { currentAccountId: acct }), /Customer/, 'not a valid NEW choice');
    });

    test('another company never sees this company\'s account on the card', async () => {
      const c = await create({ currentAccountId: A.customer });
      assert.equal((await get(c.id, as2)).currentAccount, null);
    });
  });
}
