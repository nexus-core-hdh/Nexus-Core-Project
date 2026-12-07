// Style Card / Sample Card company ownership, through the REAL PlmCardsController + PlmCardsService on the
// throwaway test database: Company A opens and saves its own cards; Company A gets the same 404 for Company B's
// card ids as for a missing card on every by-id route, and those refusals write nothing; A cannot link B's
// Current Account, department, employee, Style Card or branch to its cards (create or save), and nothing is
// written; a card already holding an older link can still be saved; B keeps full access to its own cards.
// Run: npm run test:plm-cards
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { PlmCardsController } from '../../src/modules/plm/plm-cards.controller';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let ctl: PlmCardsController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 30);
const one = async (q: Prisma.Sql) => Number((await prisma.$queryRaw<{ id: bigint }[]>(q))[0].id);

type Co = { ctx: any; user: any; account: number; dept: string; employee: string; style: string; sample: string };
let A: Co; let B: Co;
let sampleTypeId: string;

async function company(): Promise<Co> {
  const legacy = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C')}, 'PLM ownership test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const companyId = (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  const userId = (await prisma.user.create({ data: { companyId, branchId, name: 'u', email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id;
  const user = { id: userId, companyId, branchId };
  const ctx = { companyId, legacyCompanyId: legacy, workplaceId: null };
  const account = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "InUse", "IsDeleted")
    VALUES (${legacy}, ${uniq('CA-')}, 'Customer', 1, 1, 0) RETURNING "RecId" AS id`);
  const dept = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Sampling', branchId } })).id;
  const employee = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Designer', departmentId: dept, branchId } })).id;
  const co: Co = { ctx, user, account, dept, employee, style: '', sample: '' };
  co.style = (await as(co, () => ctl.createStyleCard({ title: 'Jogger', customerStyleNo: 'ORIG', currentAccountId: account, departmentId: dept }, user))).id;
  co.sample = (await as(co, () => ctl.createSampleCard({ title: 'Jogger sample', sampleTypeId, styleCardId: co.style, customerStyleNo: 'ORIG', currentAccountId: account }, user))).id;
  return co;
}
const as = <T>(co: Co, fn: () => Promise<T> | T): Promise<T> => runAsLegacyCompany(co.ctx, async () => fn());

/** Everything a cross-company request could have touched on a card, read straight from the database. */
async function snapshot(id: string) {
  const [style, sample] = await Promise.all([prisma.styleCard.findUnique({ where: { id } }), prisma.sampleCard.findUnique({ where: { id } })]);
  const [link] = await prisma.$queryRaw<{ s: number | null; m: number | null }[]>(Prisma.sql`
    SELECT (SELECT "CurrentAccountId"::int FROM "StyleCard" WHERE id = ${id}) AS s, (SELECT "CurrentAccountId"::int FROM "SampleCard" WHERE id = ${id}) AS m`);
  const counts = await Promise.all([prisma.styleCard.count(), prisma.sampleCard.count(), prisma.styleCardDetail.count(), prisma.sampleCardDetail.count(), prisma.sampleCardHistory.count()]);
  return JSON.stringify({ style, sample, link, counts });
}
const notFound = (label: string) => (e: any) => e?.getStatus?.() === 404 && /not found/.test(e.message) && (assert.ok(!/ORIG|Jogger/.test(e.message), label), true);
const badRequest = (re: RegExp) => (e: any) => e?.getStatus?.() === 400 && re.test(e.message);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const svc = new PlmCardsService(prisma, { publish: async () => {} } as any, { assertDeletable: async () => {} } as any, { recordSafe: async () => {} } as any);
  ctl = new PlmCardsController(svc);
  sampleTypeId = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  A = await company();
  B = await company();
});
after(async () => { await prisma.$disconnect(); });

describe('Company A — its own cards', () => {
  test('opens and saves its Style Card and Sample Card; the Customer and unrelated fields survive Save → Reopen', async () => {
    const s = await as(A, () => ctl.getStyleCard(A.style, A.user));
    assert.deepEqual([s.currentAccount?.id, s.customerStyleNo, s.departmentId], [A.account, 'ORIG', A.dept]);
    // The frontend sends the whole form back — unchanged links included.
    await as(A, () => ctl.updateStyleCard(A.style, { customerStyleNo: 'EDITED', departmentId: A.dept, designerId: A.employee, currentAccountId: A.account }, A.user));
    const s2 = await as(A, () => ctl.getStyleCard(A.style, A.user));
    assert.deepEqual([s2.currentAccount?.id, s2.customerStyleNo, s2.designerId, s2.title], [A.account, 'EDITED', A.employee, 'Jogger']);

    const m = await as(A, () => ctl.getSampleCard(A.sample, A.user));
    assert.deepEqual([m.currentAccount?.id, m.styleCardId], [A.account, A.style]);
    await as(A, () => ctl.updateSampleCard(A.sample, { contactPerson: 'Ali', styleCardId: A.style, departmentId: A.dept, currentAccountId: A.account }, A.user));
    const m2 = await as(A, () => ctl.getSampleCard(A.sample, A.user));
    assert.deepEqual([m2.currentAccount?.id, m2.contactPerson, m2.customerStyleNo, m2.departmentId], [A.account, 'Ali', 'ORIG', A.dept]);
    // Other by-id routes still work for the owner.
    await as(A, () => ctl.getStyleCardDetails(A.style, A.user));
    await as(A, () => ctl.getSampleCardHistory(A.sample, A.user));
    await as(A, () => ctl.getStyleCardSamples(A.style, A.user));
  });
});

describe('Company A — Company B\'s cards by id', () => {
  test('every Style Card by-id route answers 404 (like a missing card) and writes nothing', async () => {
    const before = await snapshot(B.style);
    const calls: [string, (id: string) => Promise<unknown>][] = [
      ['get', (id) => ctl.getStyleCard(id, A.user)],
      ['update', (id) => ctl.updateStyleCard(id, { customerStyleNo: 'HACKED', currentAccountId: A.account }, A.user)],
      ['delete', (id) => ctl.deleteStyleCard(id, A.user)],
      ['status', (id) => ctl.updateStyleCardStatus(id, { status: 'archived' }, A.user)],
      ['details', (id) => ctl.getStyleCardDetails(id, A.user)],
      ['add detail', (id) => ctl.addStyleCardDetail(id, { value: 'x' }, A.user)],
      ['upsert details', (id) => ctl.upsertStyleCardDetails(id, [], A.user)],
      ['samples', (id) => ctl.getStyleCardSamples(id, A.user)],
      ['products', (id) => ctl.getStyleCardProducts(id, A.user)],
      ['orders', (id) => ctl.getStyleCardOrders(id, A.user)],
      ['duplicate', (id) => ctl.duplicateStyleCard(id, A.user)],
    ];
    for (const [name, call] of calls) {
      await assert.rejects(as(A, () => call(B.style)), notFound(name), `B's card: ${name}`);
      await assert.rejects(as(A, () => call('00000000-0000-0000-0000-000000000000')), notFound(name), `missing card: ${name}`);
    }
    assert.equal(await snapshot(B.style), before, 'nothing written');
  });

  test('every Sample Card by-id route answers 404 (like a missing card) and writes nothing', async () => {
    const before = await snapshot(B.sample);
    const calls: [string, (id: string) => Promise<unknown>][] = [
      ['get', (id) => ctl.getSampleCard(id, A.user)],
      ['update', (id) => ctl.updateSampleCard(id, { customerStyleNo: 'HACKED', currentAccountId: A.account }, A.user)],
      ['delete', (id) => ctl.deleteSampleCard(id, A.user)],
      ['status', (id) => ctl.updateSampleCardStatus(id, { status: 'approved' }, A.user)],
      ['history', (id) => ctl.getSampleCardHistory(id, A.user)],
      ['duplicate', (id) => ctl.duplicateSampleCard(id, A.user)],
      ['create style card', (id) => ctl.createStyleCardFromSample(id, A.user)],
      ['details', (id) => ctl.getSampleCardDetails(id, A.user)],
      ['upsert details', (id) => ctl.upsertSampleCardDetails(id, [], A.user)],
      ['orders', (id) => ctl.getSampleCardOrders(id, A.user)],
    ];
    for (const [name, call] of calls) {
      await assert.rejects(as(A, () => call(B.sample)), notFound(name), `B's card: ${name}`);
      await assert.rejects(as(A, () => call('00000000-0000-0000-0000-000000000000')), notFound(name), `missing card: ${name}`);
    }
    assert.equal(await snapshot(B.sample), before, 'nothing written');
  });
});

describe('Company A — linking Company B\'s records', () => {
  test('B\'s Current Account is refused on both cards, on save and on create; nothing is written', async () => {
    for (const [id, update] of [[A.style, ctl.updateStyleCard], [A.sample, ctl.updateSampleCard]] as const) {
      const before = await snapshot(id);
      await assert.rejects(as(A, () => update.call(ctl, id, { currentAccountId: B.account, customerStyleNo: 'CHANGED' }, A.user)), badRequest(/^Customer/));
      assert.equal(await snapshot(id), before);
    }
    const before = await snapshot(A.style);
    await assert.rejects(as(A, () => ctl.createStyleCard({ title: 'x', currentAccountId: B.account }, A.user)), badRequest(/^Customer/));
    await assert.rejects(as(A, () => ctl.createSampleCard({ title: 'x', sampleTypeId, currentAccountId: B.account }, A.user)), badRequest(/^Customer/));
    assert.equal(await snapshot(A.style), before, 'no card created');
  });

  test('B\'s department, employee, Style Card or branch is refused (save and create); nothing is written', async () => {
    const refusals: [string, () => Promise<unknown>, RegExp][] = [
      ['style dept', () => ctl.updateStyleCard(A.style, { departmentId: B.dept, customerStyleNo: 'CHANGED' }, A.user), /^Department/],
      ['style designer', () => ctl.updateStyleCard(A.style, { designerId: B.employee }, A.user), /^Designer/],
      ['style merchandiser', () => ctl.updateStyleCard(A.style, { productionMerchandiserId: B.employee }, A.user), /^Production Merchandiser/],
      ['style branch', () => ctl.updateStyleCard(A.style, { branchId: B.user.branchId }, A.user), /^Branch/],
      ['style unknown dept', () => ctl.updateStyleCard(A.style, { departmentId: 'no-such-id' }, A.user), /^Department/],
      ['sample style card', () => ctl.updateSampleCard(A.sample, { styleCardId: B.style, contactPerson: 'X' }, A.user), /^Style Card/],
      ['sample representative', () => ctl.updateSampleCard(A.sample, { representativeId: B.employee }, A.user), /^Representative/],
      ['sample branch', () => ctl.updateSampleCard(A.sample, { branchId: B.user.branchId }, A.user), /^Branch/],
      ['create style', () => ctl.createStyleCard({ title: 'x', departmentId: B.dept }, A.user), /^Department/],
      ['create sample', () => ctl.createSampleCard({ title: 'x', sampleTypeId, styleCardId: B.style }, A.user), /^Style Card/],
    ];
    const before = [await snapshot(A.style), await snapshot(A.sample)];
    for (const [name, call, re] of refusals) await assert.rejects(as(A, call), badRequest(re), name);
    assert.deepEqual([await snapshot(A.style), await snapshot(A.sample)], before, 'nothing written');
  });

  test('a card that already holds an older cross-company link still saves while that link is unchanged; changing to it anew is refused', async () => {
    const legacy = (await as(A, () => ctl.createSampleCard({ title: 'legacy link', sampleTypeId }, A.user))).id;
    await prisma.sampleCard.update({ where: { id: legacy }, data: { departmentId: B.dept } }); // data from before the check
    const saved = await as(A, () => ctl.updateSampleCard(legacy, { departmentId: B.dept, contactPerson: 'kept' }, A.user));
    assert.deepEqual([saved.departmentId, saved.contactPerson], [B.dept, 'kept']);
    await assert.rejects(as(A, () => ctl.updateSampleCard(A.sample, { departmentId: B.dept }, A.user)), badRequest(/^Department/));
  });
});

describe('Company B — unaffected', () => {
  test('B opens and saves its own cards; A\'s refused attempts left them as they were', async () => {
    const s = await as(B, () => ctl.getStyleCard(B.style, B.user));
    assert.deepEqual([s.customerStyleNo, s.currentAccount?.id, s.status], ['ORIG', B.account, 'concept'], 'status untouched by A');
    const m = await as(B, () => ctl.updateSampleCard(B.sample, { customerStyleNo: 'B EDIT', styleCardId: B.style }, B.user));
    assert.deepEqual([m.customerStyleNo, m.currentAccount?.id, m.styleCardId], ['B EDIT', B.account, B.style]);
    await assert.rejects(as(B, () => ctl.getStyleCard(A.style, B.user)), notFound('B → A'));
  });
});
