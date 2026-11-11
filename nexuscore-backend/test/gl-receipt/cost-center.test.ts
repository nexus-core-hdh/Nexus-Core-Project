// Cost Centers (Finance ERP › General Ledger › Cost Centers) on FI_CostCenter through the existing
// generic Master Lookup service ("cost-center" key), and their use on GL Receipt lines
// (GL_ReceiptItem.CostCenterId -> FI_CostCenter.RecId) — on the throwaway test database only
// (`npm run test:gl-receipt`). Every row used here is created by this file; nothing pre-existing is
// modified.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { COST_CENTER_REFERENCES, DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { GlReceiptService, GlReceiptActor } from '../../src/modules/legacy-erp/gl-receipt.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { MasterLookupController } from '../../src/modules/legacy-erp/master-lookup.controller';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let gl: GlReceiptService;
let masters: LegacyMasterLookupService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const ACTOR: GlReceiptActor = { userId: 7, auditUserId: 'user-7', auditCompanyId: 'company-a' };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const dbRow = async (sql: Prisma.Sql) => (await prisma.$queryRaw<any[]>(sql))[0];
const KEY = 'cost-center';

let accA: number;
let accB: number;
const newCostCenter = (ctx: LegacyCompanyContext, name = 'Cost center') => as(ctx, () => masters.create(KEY, { code: uniq('CC-'), name: `${name} ${uniq('')}` }, 7));
const newReceipt = (ctx: LegacyCompanyContext) => as(ctx, () => gl.create({ receiptDate: '2026-06-16' }, ACTOR));

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };

  const guard = new DeleteDependencyService(prisma);
  gl = new GlReceiptService(prisma, guard, { recordSafe: async () => {} } as any);
  masters = new LegacyMasterLookupService(prisma, guard);
  accA = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq('05-')}, 'Expense', 1, 0) RETURNING "RecId" as id`);
  accB = await one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${bId}, ${uniq('05-')}, 'B expense', 1, 0) RETURNING "RecId" as id`);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

describe('Cost Centers master (FI_CostCenter via Master Lookup "cost-center")', () => {
  test('create stamps the company, is active, and is listed/searched only in that company', async () => {
    assert.deepEqual(masters.meta(KEY), { key: KEY, label: 'Cost Center' });
    const cc = await newCostCenter(A, 'Production Floor');
    assert.equal(cc.active, 1);
    const raw = await dbRow(Prisma.sql`SELECT "CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted", "InsertedBy" FROM "FI_CostCenter" WHERE "RecId" = ${cc.id}`);
    assert.deepEqual(raw, { CompanyId: 1, CostCenterCode: cc.code, CostCenterName: cc.name, InUse: 1, IsDeleted: 0, InsertedBy: 7 });

    const listedA = await as(A, () => masters.listManaged(KEY));
    assert.ok(listedA.some((r: any) => r.id === cc.id));
    const listedB = await as(B, () => masters.listManaged(KEY));
    assert.ok(!listedB.some((r: any) => r.id === cc.id), 'another company does not see it');

    // Picker search: by code and by name, returns { id, code, name }.
    const byCode = await as(A, () => masters.search(KEY, cc.code.slice(3)));
    assert.deepEqual(byCode.find((r: any) => r.id === cc.id), { id: cc.id, code: cc.code, name: cc.name });
    const byName = await as(A, () => masters.search(KEY, cc.name.toLowerCase()));
    assert.ok(byName.some((r: any) => r.id === cc.id), 'case-insensitive name search');
    assert.ok(!(await as(B, () => masters.search(KEY, cc.code))).some((r: any) => r.id === cc.id));
  });

  test('code and name are unique within the company (case-insensitive); edit and deactivate', async () => {
    const cc = await newCostCenter(A, 'Warehouse');
    await assert.rejects(as(A, () => masters.create(KEY, { code: cc.code.toLowerCase(), name: uniq('Other') }, 7)), /Code already exists/);
    await assert.rejects(as(A, () => masters.create(KEY, { code: uniq('X'), name: cc.name.toUpperCase() }, 7)), /Name already exists/);
    await assert.rejects(as(A, () => masters.create(KEY, { code: '', name: 'x' }, 7)), /Code is required/);
    // The same code in another company is allowed (each company owns its own cost centers).
    await as(B, () => masters.create(KEY, { code: cc.code, name: cc.name }, 7));

    const renamed = await as(A, () => masters.update(KEY, cc.id, { code: cc.code, name: `${cc.name} 2`, active: false }, 7));
    assert.deepEqual({ name: renamed.name, active: renamed.active }, { name: `${cc.name} 2`, active: 0 });
    assert.ok(!(await as(A, () => masters.search(KEY, cc.code))).some((r: any) => r.id === cc.id), 'inactive: not offered by pickers');
    assert.ok((await as(A, () => masters.listManaged(KEY))).some((r: any) => r.id === cc.id && r.active === 0), 'still listed on the master screen');
    assert.deepEqual(await as(A, () => masters.getById(KEY, cc.id, { includeInactive: true })), { id: cc.id, code: cc.code, name: `${cc.name} 2` }, 'saved references still resolve');
    await assert.rejects(as(B, () => masters.update(KEY, cc.id, { code: uniq('H-'), name: uniq('hijack') }, 7)), /not found/i, 'another company cannot edit it');
    assert.equal((await dbRow(Prisma.sql`SELECT "CostCenterName" n FROM "FI_CostCenter" WHERE "RecId" = ${cc.id}`)).n, `${cc.name} 2`, 'unchanged');
  });

  test('an unused cost center soft-deletes; one used on a GL receipt line cannot be deleted', async () => {
    const unused = await newCostCenter(A);
    await assert.rejects(as(B, () => masters.remove(KEY, unused.id, 7)), /not found/i, 'another company cannot delete it');
    await as(A, () => masters.remove(KEY, unused.id, 7));
    assert.deepEqual(await dbRow(Prisma.sql`SELECT "IsDeleted", "DeletedBy" FROM "FI_CostCenter" WHERE "RecId" = ${unused.id}`), { IsDeleted: 1, DeletedBy: 7 });
    assert.ok(!(await as(A, () => masters.listManaged(KEY))).some((r: any) => r.id === unused.id));

    const used = await newCostCenter(A);
    const r = await newReceipt(A);
    const line = await as(A, () => gl.createItem(r.id, { accountId: accA, costCenterId: used.id, debit: 5 }, ACTOR));
    await assert.rejects(as(A, () => masters.remove(KEY, used.id, 7)), /Cost Center cannot be deleted because related GL Receipt line/);
    assert.equal((await dbRow(Prisma.sql`SELECT "IsDeleted" FROM "FI_CostCenter" WHERE "RecId" = ${used.id}`)).IsDeleted, 0);
    // Once the line no longer uses it, the delete goes through.
    await as(A, () => gl.updateItem(r.id, line.id, { costCenterId: null }, ACTOR));
    await as(A, () => masters.remove(KEY, used.id, 7));
  });

  test('every live FK into FI_CostCenter is covered by the delete guard', async () => {
    const fks = await prisma.$queryRaw<{ t: string }[]>`
      SELECT DISTINCT cl.relname AS t FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid
      WHERE c.contype = 'f' AND c.confrelid = '"FI_CostCenter"'::regclass`;
    const covered = new Set([...COST_CENTER_REFERENCES.map(([, t]) => t), 'FI_CostCenterTotal']);
    assert.deepEqual(fks.map((f) => f.t).filter((t) => !covered.has(t)), []);
  });

  test('screen writes need the existing master-data permissions', () => {
    const reflector = new Reflector();
    const resolve = (handler: keyof MasterLookupController, method: string) =>
      resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [MasterLookupController.prototype[handler] as any, MasterLookupController]), method);
    const perm = (action: string) => ({ kind: 'permissions', permissions: [{ module: 'master-data', action }], source: 'module' });
    assert.deepEqual(resolve('create', 'POST'), perm('create'));
    assert.deepEqual(resolve('update', 'PUT'), perm('update'));
    assert.deepEqual(resolve('remove', 'DELETE'), perm('delete'));
  });
});

describe('Cost Center on GL Receipt lines (GL_ReceiptItem.CostCenterId)', () => {
  test('saves the FI_CostCenter RecId, reloads Code/Name, clears to NULL; lines keep their own cost centers; totals unaffected', async () => {
    const prod = await newCostCenter(A, 'Production');
    const sales = await newCostCenter(A, 'Sales');
    const r = await newReceipt(A);
    const l1 = await as(A, () => gl.createItem(r.id, { accountId: accA, costCenterId: prod.id, debit: 100 }, ACTOR));
    const l2 = await as(A, () => gl.createItem(r.id, { accountId: accA, costCenterId: sales.id, credit: 60 }, ACTOR));
    const l3 = await as(A, () => gl.createItem(r.id, { accountId: accA, credit: 40 }, ACTOR));
    assert.equal((await dbRow(Prisma.sql`SELECT "CostCenterId" FROM "GL_ReceiptItem" WHERE "RecId" = ${l1.id}`)).CostCenterId, prod.id, 'the RecId is stored');

    const view = async () => Object.fromEntries((await as(A, () => gl.listItems(r.id))).map((l: any) => [l.id, [l.costCenterId, l.costCenterCode, l.costCenterName]]));
    assert.deepEqual(await view(), {
      [l1.id]: [prod.id, prod.code, prod.name], [l2.id]: [sales.id, sales.code, sales.name], [l3.id]: [null, null, null],
    });
    const before = await as(A, () => gl.get(r.id));

    // Changing one line's cost center leaves the others alone; clearing stores NULL.
    await as(A, () => gl.updateItem(r.id, l2.id, { costCenterId: prod.id }, ACTOR));
    await as(A, () => gl.updateItem(r.id, l1.id, { costCenterId: null }, ACTOR));
    assert.deepEqual(await view(), {
      [l1.id]: [null, null, null], [l2.id]: [prod.id, prod.code, prod.name], [l3.id]: [null, null, null],
    });
    const after = await as(A, () => gl.get(r.id));
    assert.deepEqual({ d: after.debit, c: after.credit }, { d: before.debit, c: before.credit }, 'debit/credit totals unchanged');
    assert.deepEqual({ d: after.debit, c: after.credit }, { d: 100, c: 100 });
  });

  test('a new choice must be an active, non-deleted cost center of the company; unknown ids are refused', async () => {
    const r = await newReceipt(A);
    const add = (costCenterId: any) => as(A, () => gl.createItem(r.id, { accountId: accA, costCenterId, debit: 1 }, ACTOR));
    const inactive = await newCostCenter(A);
    await as(A, () => masters.update(KEY, inactive.id, { code: inactive.code, name: inactive.name, active: false }, 7));
    await assert.rejects(add(inactive.id), /Cost center .* is inactive and cannot be selected/);
    const deleted = await newCostCenter(A);
    await as(A, () => masters.remove(KEY, deleted.id, 7));
    await assert.rejects(add(deleted.id), /Cost center not found/);
    const other = await newCostCenter(B);
    await assert.rejects(add(other.id), /Cost center not found/, 'another company\'s cost center');
    await assert.rejects(add(2147480000), /Cost center not found/);
    await assert.rejects(add('CC-100'), /./, 'display text is not an id');
    const ok = await newCostCenter(A);
    const line = await as(A, () => gl.createItem(r.id, { accountId: accA, debit: 1 }, ACTOR));
    await assert.rejects(as(A, () => gl.updateItem(r.id, line.id, { costCenterId: inactive.id }, ACTOR)), /inactive/, 'switching to an inactive one is refused too');
    assert.equal((await as(A, () => gl.updateItem(r.id, line.id, { costCenterId: ok.id }, ACTOR))).costCenterId, ok.id);
    assert.equal((await as(A, () => gl.get(r.id))).debit, 1, 'refused writes changed nothing');
    // Another company cannot put its line on A's cost center either.
    const rb = await newReceipt(B);
    await assert.rejects(as(B, () => gl.createItem(rb.id, { accountId: accB, costCenterId: ok.id, debit: 1 }, ACTOR)), /Cost center not found/);
  });

  test('a line whose cost center was deactivated later keeps it and stays editable', async () => {
    const cc = await newCostCenter(A);
    const r = await newReceipt(A);
    const line = await as(A, () => gl.createItem(r.id, { accountId: accA, costCenterId: cc.id, debit: 3 }, ACTOR));
    await as(A, () => masters.update(KEY, cc.id, { code: cc.code, name: cc.name, active: false }, 7));
    // The grid re-sends the whole line (same cost center) when another field changes.
    const edited = await as(A, () => gl.updateItem(r.id, line.id, { accountId: accA, costCenterId: cc.id, explanation: 'still fine', debit: 4, credit: 0 }, ACTOR));
    assert.deepEqual([edited.costCenterId, edited.costCenterCode, edited.explanation, edited.debit], [cc.id, cc.code, 'still fine', 4]);
  });
});
