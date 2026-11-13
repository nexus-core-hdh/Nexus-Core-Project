// VAT accounts setting (GL_VatAccountSetting, gl-vat-account.service.ts): per legacy company; only an
// ACTIVE GL account of the caller's company can be chosen; null clears; unknown keys refused; another
// company sees / changes only its own; a GL account set as a VAT account can't be deleted from the
// Chart of Accounts; permissions (read: sign-in, write: master-data:update). Throwaway test database
// only (`npm run test:invoice-journal`); company 1's existing setting is saved and put back.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { GlVatAccountController, GlVatAccountService, resetVatDefaultsCache } from '../../src/modules/legacy-erp/gl-vat-account.service';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let vat: GlVatAccountService;
let guard: DeleteDependencyService;
let saved: any[] = [];
let B: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const message = (p: Promise<unknown>) => p.then(() => '', (e: any) => String(e?.message ?? e));
const actor = { userId: 7 };
const glAccount = (name: string, inUse = 1, companyId = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${companyId}, ${uniq('V-')}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  guard = new DeleteDependencyService(prisma);
  vat = new GlVatAccountService(prisma, new LegacyMasterLookupService(prisma, guard), new AuditService(prisma));
  saved = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "inputVatAccountId" i, "outputVatAccountId" o FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
  await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };
});
after(async () => {
  await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" IN (1, ${B.legacyCompanyId})`);
  if (saved.length) {
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "GL_VatAccountSetting" ("companyId", "inputVatAccountId", "outputVatAccountId") VALUES (1, ${saved[0].i}::int, ${saved[0].o}::int)`);
  }
  await prisma.$disconnect();
});

describe('VAT accounts setting', () => {
  test('not set → nulls; set, partial update, clear; only active accounts of the company; unknown keys refused', async () => {
    assert.deepEqual([(await vat.get()).inputVatAccountId, (await vat.get()).outputVatAccountId], [null, null]);
    const input = await glAccount('Input VAT');
    const output = await glAccount('Output VAT');
    const inactive = await glAccount('Old VAT', 0);
    const foreign = await glAccount('B VAT', 1, B.legacyCompanyId);
    const r = await vat.update({ inputVatAccountId: input, outputVatAccountId: output }, actor);
    assert.deepEqual([r.inputVatAccountId, r.inputVatAccountName, r.outputVatAccountId, r.outputVatAccountName], [input, 'Input VAT', output, 'Output VAT']);
    // Only the keys sent change.
    assert.equal((await vat.update({ outputVatAccountId: null }, actor)).inputVatAccountId, input);
    assert.equal((await vat.get()).outputVatAccountId, null);
    assert.match(await message(vat.update({ inputVatAccountId: inactive }, actor)), /Input VAT Account must be an active account in this company's Chart of Accounts/);
    assert.match(await message(vat.update({ outputVatAccountId: foreign }, actor)), /Output VAT Account must be an active account/);
    assert.match(await message(vat.update({ vatRate: 18 }, actor)), /Not a VAT account setting: vatRate/);
    assert.equal((await vat.get()).inputVatAccountId, input, 'refusals change nothing');
    // An account deactivated after it was set can still be kept (unchanged value isn't re-checked) —
    // the JV refuses an inactive account when it posts (invoice-journal.test.ts).
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Account" SET "InUse" = 0 WHERE "RecId" = ${input}`);
    assert.equal((await vat.update({ inputVatAccountId: input }, actor)).inputVatAccountId, input);
  });

  test('company isolation: company B has its own (empty) setting and can\'t pick company 1\'s account', async () => {
    const a1 = await glAccount('Company 1 VAT');
    await vat.update({ inputVatAccountId: a1 }, actor);
    await runAsLegacyCompany(B, async () => {
      assert.equal((await vat.get()).inputVatAccountId, null);
      assert.match(await message(vat.update({ inputVatAccountId: a1 }, actor)), /must be an active account/);
      const bAcc = await glAccount('B input VAT', 1, B.legacyCompanyId);
      assert.equal((await vat.update({ inputVatAccountId: bAcc }, actor)).inputVatAccountId, bAcc);
    });
    assert.equal((await vat.get()).inputVatAccountId, a1, 'company 1 unchanged');
  });

  test('a GL account set as a VAT account can\'t be deleted from the Chart of Accounts; free once cleared', async () => {
    const a = await glAccount('VAT to protect');
    await vat.update({ outputVatAccountId: a }, actor);
    assert.match(await message(guard.assertDeletable('GL_Account', a)), /VAT account setting/);
    await vat.update({ outputVatAccountId: null }, actor);
    assert.equal(await message(guard.assertDeletable('GL_Account', a)), '');
  });

  test('company default VAT %: null by default (today\'s behaviour); set / partial / clear; validated; accounts untouched', async () => {
    resetVatDefaultsCache();
    const start = await vat.get();
    assert.equal(start.defaultsAvailable, true, 'staged migration 20261115000000 applied to the test database');
    const accounts = { i: start.inputVatAccountId, o: start.outputVatAccountId };
    await vat.update({ defaultVatRate: null, defaultVatMode: null }, actor);
    assert.deepEqual([(await vat.get()).defaultVatRate, (await vat.get()).defaultVatMode], [null, null], 'nothing imposed');
    const r = await vat.update({ defaultVatRate: '18', defaultVatMode: 1 }, actor);
    assert.deepEqual([r.defaultVatRate, r.defaultVatMode, r.inputVatAccountId, r.outputVatAccountId], ['18', 1, accounts.i, accounts.o], 'account mapping unchanged');
    assert.deepEqual([(await vat.update({ defaultVatMode: 0 }, actor)).defaultVatRate, (await vat.get()).defaultVatMode], ['18', 0], 'only the keys sent change');
    assert.equal((await vat.update({ defaultVatRate: '5.125' }, actor)).defaultVatRate, '5.125');
    for (const bad of ['-1', '101', 'abc', '1.123456789', '12%']) {
      assert.match(await message(vat.update({ defaultVatRate: bad }, actor)), /Default VAT % must be a number from 0 to 100/, bad);
    }
    assert.match(await message(vat.update({ defaultVatMode: 2 }, actor)), /Exclusive \(0\) or Inclusive \(1\)/);
    assert.equal((await vat.get()).defaultVatRate, '5.125', 'refusals change nothing');
    // Setting an account keeps the defaults, and vice versa.
    const acc = await glAccount('Input VAT (defaults test)');
    assert.equal((await vat.update({ inputVatAccountId: acc }, actor)).defaultVatRate, '5.125');
    assert.equal((await vat.update({ defaultVatRate: null }, actor)).inputVatAccountId, acc);
    assert.equal((await vat.get()).defaultVatRate, null);
  });

  test('company default VAT: company B has its own; neither sees or changes the other\'s', async () => {
    await vat.update({ defaultVatRate: '17', defaultVatMode: 0 }, actor);
    await runAsLegacyCompany(B, async () => {
      assert.deepEqual([(await vat.get()).defaultVatRate, (await vat.get()).defaultVatMode], [null, null]);
      await vat.update({ defaultVatRate: '5', defaultVatMode: 1 }, actor);
      assert.equal((await vat.get()).defaultVatRate, '5');
    });
    assert.deepEqual([(await vat.get()).defaultVatRate, (await vat.get()).defaultVatMode], ['17', 0], 'company 1 unchanged');
  });

  test('without the staged columns the defaults read as unavailable (no error) and the accounts still work', async () => {
    resetVatDefaultsCache();
    const missingColumns = {
      $queryRaw: (q: any) => (String(q?.sql ?? q?.strings?.join('?') ?? '').includes('information_schema') ? Promise.resolve([{ n: 0 }]) : prisma.$queryRaw(q)),
    } as any;
    const r = await vat.get(missingColumns);
    assert.deepEqual([r.defaultsAvailable, r.defaultVatRate, r.defaultVatMode], [false, null, null]);
    assert.ok('inputVatAccountId' in r);
    resetVatDefaultsCache();
  });

  test('permissions: reading needs sign-in; changing needs master-data:update (same as the Chart of Accounts)', () => {
    const reflector = new Reflector();
    const resolve = (handler: keyof GlVatAccountController, method: string) =>
      resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [GlVatAccountController.prototype[handler] as any, GlVatAccountController]), method);
    assert.deepEqual((resolve('update', 'PUT') as any).permissions, [{ module: 'master-data', action: 'update' }]);
    assert.equal(resolve('get', 'GET').kind, 'authenticated');
  });
});
