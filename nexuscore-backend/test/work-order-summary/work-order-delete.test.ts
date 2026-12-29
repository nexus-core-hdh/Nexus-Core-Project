// Work Order delete guard (user rule 2026-12-29) — the REAL WorkOrderService on the throwaway test database:
// a Work Order can't be deleted while it has saved requirements, or while a receipt / order is linked to it
// (directly, or through an order line); once those are deleted, it can be.
// Run: npm run test:order-summary (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: WorkOrderService;
let A: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
let account: number, item: number;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  const companyId = (await prisma.company.create({ data: { name: `WO delete ${RUN}` } })).id;
  A = { companyId, legacyCompanyId: 1, workplaceId: 1 };
  account = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('A')}, 'Supplier', 0) RETURNING "RecId" as id`);
  item = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('I')}, 'Button', 'TRIM', 0) RETURNING "RecId" as id`);
});
after(async () => { await prisma.$disconnect(); });

const workOrder = async () => {
  const no = uniq('WO');
  const id = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "IsDeleted") VALUES (1, ${no}, '2027-01-04'::date, 0) RETURNING "RecId" as id`);
  const line = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  return { id, no, line };
};
const isDeleted = async (id: number) => Number((await prisma.$queryRaw<any[]>`SELECT "IsDeleted"::int AS d FROM "MA_WorkOrder" WHERE "RecId" = ${id}`)[0].d) === 1;
const remove = (id: number) => asA(() => svc.remove(id, 1));

describe('Work Order delete guard (test database)', () => {
  test('1. saved requirements block the delete until every one is deleted', async () => {
    const wo = await workOrder();
    const req = async (type: number) => one(Prisma.sql`INSERT INTO "MA_Requirement" ("RequirementType", "WorkOrderItemId", "InventoryId", "Quantity", "IsDeleted", "UUID") VALUES (${type}, ${wo.line}, ${item}, 10, 0, gen_random_uuid()) RETURNING "RecId" as id`);
    const fabric = await req(1);
    const trim = await req(3);
    await assert.rejects(remove(wo.id), new RegExp(`${wo.no} can't be deleted: it has saved requirements \\(Fabric 1, Trim 1\\)`));
    // The Work Order lines are replaced on every save — the requirement still counts.
    await prisma.$executeRaw`UPDATE "MA_WorkOrderItem" SET "IsDeleted" = 1 WHERE "RecId" = ${wo.line}`;
    await assert.rejects(remove(wo.id), /saved requirements \(Fabric 1, Trim 1\)/);
    await prisma.$executeRaw`UPDATE "MA_Requirement" SET "IsDeleted" = 1 WHERE "RecId" = ${fabric}`;
    await assert.rejects(remove(wo.id), /saved requirements \(Trim 1\)/);
    assert.equal(await isDeleted(wo.id), false);
    await prisma.$executeRaw`UPDATE "MA_Requirement" SET "IsDeleted" = 1 WHERE "RecId" = ${trim}`;
    await remove(wo.id);
    assert.equal(await isDeleted(wo.id), true);
  });

  test('2. a receipt or an order linked to the Work Order blocks the delete until it is deleted', async () => {
    const wo = await workOrder();
    const receipt = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "CurrentAccountId", "IsDeleted") VALUES (1, ${uniq('IR').slice(0, 25)}, 2, '2027-01-05'::timestamp, ${account}, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "ReceiptType", "ItemOrderNo", "InventoryId", "Quantity", "WorkOrderReceiptItemId", "IsDeleted") VALUES (${receipt}, 2, 1, ${item}, 5, ${wo.line}, 0)`;
    const order = await one(Prisma.sql`INSERT INTO "IM_OrderReceipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "CurrentAccountId", "IsDeleted") VALUES (1, ${uniq('SC').slice(0, 25)}, 3, '2027-01-05'::timestamp, ${account}, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "IM_OrderReceiptItem" ("OrderReceiptId", "ItemOrderNo", "InventoryId", "Quantity", "ManufacturingOrderId", "IsDeleted") VALUES (${order}, 1, ${item}, 5, ${wo.id}, 0)`;
    const [{ rno }] = await prisma.$queryRaw<any[]>`SELECT "ReceiptNo" AS rno FROM "IM_Receipt" WHERE "RecId" = ${receipt}`;
    const [{ ono }] = await prisma.$queryRaw<any[]>`SELECT "ReceiptNo" AS ono FROM "IM_OrderReceipt" WHERE "RecId" = ${order}`;
    await assert.rejects(remove(wo.id), (e: any) => {
      assert.match(e.message, new RegExp(`^${wo.no} can't be deleted: it is used by `));
      assert.ok(e.message.includes(`Purchase Receipt ${rno}`) && e.message.includes(`Subcontract Order ${ono}`), e.message);
      return true;
    });
    await prisma.$executeRaw`UPDATE "IM_Receipt" SET "IsDeleted" = 1 WHERE "RecId" = ${receipt}`;
    await assert.rejects(remove(wo.id), (e: any) => !e.message.includes(rno) && e.message.includes(`Subcontract Order ${ono}`));
    await prisma.$executeRaw`UPDATE "IM_OrderReceipt" SET "IsDeleted" = 1 WHERE "RecId" = ${order}`;
    await remove(wo.id);
    assert.equal(await isDeleted(wo.id), true);
  });

  test('3. a Work Order with nothing on it deletes as before', async () => {
    const wo = await workOrder();
    assert.deepEqual(await remove(wo.id), { message: 'Deleted' });
    assert.equal(await isDeleted(wo.id), true);
  });
});
