// Work Order General → Style rows: each MA_WorkOrderItem row's OWN Style Card link
// (staged migration 20261127000000_work_order_item_style_card, applied to the throwaway test database by
// prepare-test-db). The REAL WorkOrderService on the test database (`npm run test:bom-transfer`).
// Each test seeds its own Work Order + Style Cards; nothing outside them is touched or deleted.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;

let prisma: PrismaService;
let svc: WorkOrderService;
let ctx: { companyId: string; legacyCompanyId: number; workplaceId: number };
let branchId = '';
let foreignBranchId = '';

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  const co = await prisma.company.create({ data: { name: uniq('SR'), slug: uniq('sr').toLowerCase() } });
  const other = await prisma.company.create({ data: { name: uniq('SRX'), slug: uniq('srx').toLowerCase() } });
  branchId = (await prisma.branch.create({ data: { companyId: co.id, name: 'SR HQ' } })).id;
  foreignBranchId = (await prisma.branch.create({ data: { companyId: other.id, name: 'SRX HQ' } })).id;
  ctx = { companyId: co.id, legacyCompanyId: 1, workplaceId: 1 };
});
after(async () => { await prisma?.$disconnect(); });

const as = <T>(fn: () => Promise<T>) => runAsLegacyCompany(ctx, fn);
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const styleCard = async (title: string, branch = branchId) =>
  prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title, branchId: branch, createdBy: 'u1' } });

/** W/O-000217's shape: header linked to the first Style Card. */
async function world() {
  const sc1 = await styleCard('test2');
  const sc2 = await styleCard('gulraiz');
  const woId = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${sc1.id}, 0) RETURNING "RecId" as id`);
  return { sc1, sc2, woId };
}
const rows = (sc1: any, sc2: any) => [
  { styleCardId: sc1.id, explanation: 'test2', specialCode: 'SC-2026-8605' },
  { styleCardId: sc2.id, explanation: 'gulraiz', specialCode: 'SC-2026-8609' },
];
const shape = (items: any[]) => items.map((r) => [r.styleCardId ?? null, r.explanation, r.specialCode]);

describe('MA_WorkOrderItem.StyleCardId — each Style row its own Style Card', () => {
  test('the staged column exists on the test database', async () => {
    assert.equal(await svc.hasItemStyleCardColumn(), true);
  });

  test('two rows save and list back with their own links; saving again replaces (no duplicate rows); the header link is untouched', async () => {
    const { sc1, sc2, woId } = await world();
    const saved = await as(() => svc.upsertItems(woId, rows(sc1, sc2), 1));
    assert.deepEqual(shape(saved as any[]), [[sc1.id, 'test2', 'SC-2026-8605'], [sc2.id, 'gulraiz', 'SC-2026-8609']]);
    await as(() => svc.upsertItems(woId, rows(sc1, sc2), 1));
    const listed = await as(() => svc.listItems(woId));
    assert.deepEqual(shape(listed), [[sc1.id, 'test2', 'SC-2026-8605'], [sc2.id, 'gulraiz', 'SC-2026-8609']], 'still exactly two rows');
    const [{ styleCardId }] = await prisma.$queryRaw<any[]>`SELECT "StyleCardId" as "styleCardId" FROM "MA_WorkOrder" WHERE "RecId" = ${woId}`;
    assert.equal(styleCardId, sc1.id, 'the header (BOM / C/S Details source) stays row 1\'s');
  });

  test('an unlinked row stays unlinked (null) — never inferred from its Explanation / Special Code text', async () => {
    const { sc1, sc2, woId } = await world();
    await as(() => svc.upsertItems(woId, [rows(sc1, sc2)[0], { explanation: 'gulraiz', specialCode: 'SC-2026-8609' }], 1));
    assert.deepEqual(shape(await as(() => svc.listItems(woId))), [[sc1.id, 'test2', 'SC-2026-8605'], [null, 'gulraiz', 'SC-2026-8609']]);
  });

  test("another company's Style Card is refused before anything is written; the saved rows stay", async () => {
    const { sc1, sc2, woId } = await world();
    await as(() => svc.upsertItems(woId, rows(sc1, sc2), 1));
    const foreign = await styleCard('not ours', foreignBranchId);
    await assert.rejects(as(() => svc.upsertItems(woId, [rows(sc1, sc2)[0], { styleCardId: foreign.id, explanation: 'x' }], 1)),
      /Style row 2: the Style Card is not one of your company's Style Cards/);
    assert.deepEqual(shape(await as(() => svc.listItems(woId))), [[sc1.id, 'test2', 'SC-2026-8605'], [sc2.id, 'gulraiz', 'SC-2026-8609']]);
  });

  test('deleting a Style Card unlinks its row (ON DELETE SET NULL); the row and its text stay', async () => {
    const { sc1, woId } = await world();
    const doomed = await styleCard('to delete');
    await as(() => svc.upsertItems(woId, [rows(sc1, doomed)[0], { styleCardId: doomed.id, explanation: 'gone', specialCode: 'X' }], 1));
    await prisma.styleCard.delete({ where: { id: doomed.id } });
    assert.deepEqual(shape(await as(() => svc.listItems(woId))), [[sc1.id, 'test2', 'SC-2026-8605'], [null, 'gone', 'X']]);
  });
});
