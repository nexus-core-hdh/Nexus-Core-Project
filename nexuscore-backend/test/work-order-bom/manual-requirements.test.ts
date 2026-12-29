// Manual requirement rows (user decisions 2026-12-29) — the REAL FabricYarnRequirementsService on the throwaway test
// database: any item can be added by hand on any Requirements tab, with direct per-size quantities (row = their sum);
// Calculate / Save never remove it; it shows in the grid (isManual), the Total and the Order Form detail; lock and
// validation apply; Delete removes it; the Work Order can't be deleted while it exists.
// Run: npm run test:bom-transfer (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME, legacyCompanyOneBranchId } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { StyleExtrasService } from '../../src/modules/style-extras/style-extras.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
let prisma: PrismaService;
let svc: WorkOrderService;
let req: FabricYarnRequirementsService;
let extras: StyleExtrasService;
let A: any;
const asA = (fn: () => Promise<void>) => () => runAsLegacyCompany(A, fn);
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  req = new FabricYarnRequirementsService(prisma, svc, null as any, new AuditService(prisma));
  extras = new StyleExtrasService(prisma, { listItemUnits: async () => [] } as any);
  // The company Color Cards / Style Cards belong to (legacy company 1's branch).
  const branch = await prisma.branch.findUnique({ where: { id: await legacyCompanyOneBranchId(prisma) }, select: { companyId: true } });
  A = { companyId: branch!.companyId, legacyCompanyId: 1, workplaceId: 1 };
});
after(async () => { await prisma?.$disconnect(); });

/** A Style Card (S, M, L) with one Trim line (Label, 1 per piece) and a Work Order: 100 pcs of each size. */
async function world() {
  const item = async (name: string) => one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('I')}, ${name}, 'TRIM', 0) RETURNING "RecId" as id`);
  const label = await item('Size label');
  const button = await item('Button');
  const pcs = await one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "UnitName", "IsDeleted") VALUES (${uniq('PCS').slice(0, 20)}, 'Pieces', 0) RETURNING "RecId" AS id`);
  await prisma.$executeRaw`INSERT INTO "IM_ItemUnitItemSize" ("InventoryId", "UnitItemId", "UnitFactor", "UnitDivisor", "IsMainUnit", "IsDeleted") VALUES (${button}, ${pcs}, 1, 1, 1, 0)`;
  const branchId = await legacyCompanyOneBranchId(prisma);
  const sc = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'POLO', branchId, createdBy: 'u1', sizes: ['S', 'M', 'L'] } as any });
  await extras.upsertBomLines(sc.id, [{ lineType: 'trim', fabricInventoryId: label, variant: 'LBL', quantity: 1 }]);
  const no = uniq('W/O');
  const wo = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${no}, ${sc.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${wo}, 1, 0) RETURNING "RecId" as id`);
  for (const [i, size] of ['S', 'M', 'L'].entries()) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "SubNo", "Explanation", "Quantity", "IsDeleted") VALUES (${itemId}, ${i + 1}, ${'Navy‖' + size}, 100, 0)`;
  }
  const color = (await prisma.colorCard.create({ data: { code: uniq('C'), name: 'Black', color: '#000000', branchId } })).id;
  return { wo, no, label, button, color, pcsCode: (await prisma.$queryRaw<any[]>`SELECT "UnitCode"::text AS c FROM "MD_UnitSetItem" WHERE "RecId" = ${pcs}`)[0].c };
}
const manualOf = async (wo: number, tab: any = 'trim') => (await req.getSavedRequirements(wo, tab)).filter((r: any) => r.isManual);

describe('Manual requirement rows (test database)', () => {
  test('1. add with sizes (= their sum) or a plain quantity; Calculate / Save keep them; totals add them', asA(async () => {
    const w = await world();
    const sized = await req.addManualRequirement(w.wo, 'trim', { inventoryId: w.button, colorCardId: w.color, sizes: [{ size: 's', quantity: 120 }, { size: 'M', quantity: 200 }, { size: 'L', quantity: 0 }] }, 1, 'u1');
    assert.equal(sized.quantity, 320);
    assert.deepEqual(sized.manualSizes, [{ size: 'S', quantity: 120 }, { size: 'M', quantity: 200 }], 'labelled as on the Work Order; zero sizes dropped');
    assert.deepEqual([sized.isManual, sized.isSaved, sized.colorName, sized.requirementUnit?.code], [true, true, 'Black', w.pcsCode], 'no Requirement Calculation unit → Base Unit');
    const plain = await req.addManualRequirement(w.wo, 'trim', { inventoryId: w.label, quantity: 15 }, 1, 'u1');
    assert.deepEqual([plain.quantity, plain.manualSizes], [15, null]);

    // Calculate + Save (BOM: Label 1 × 300 = 300) never remove the manual rows.
    await req.save(w.wo, 'trim', 1, 'u1');
    await req.save(w.wo, 'trim', 1, 'u1');
    const saved = await req.getSavedRequirements(w.wo, 'trim');
    assert.deepEqual(saved.map((r: any) => [r.isManual ? 'manual' : 'bom', r.quantity]).sort(), [['bom', 300], ['manual', 15], ['manual', 320]]);
    const total = await req.getTotalRequirements(w.wo, 'trim');
    assert.deepEqual(total.map((r: any) => [r.inventoryId, r.quantity]).sort(), [[w.label, 315], [w.button, 320]].sort(), 'a manual row of a BOM item adds to its total');
    // The Order Form detail lists them as saved rows, not stale.
    const detail = await req.getRequirementDetail(w.wo, 'trim');
    assert.equal(detail.staleCount, 0);
    assert.equal(detail.rows.length, 3);
    // Other tabs are separate.
    assert.deepEqual(await manualOf(w.wo, 'fabric'), []);
  }));

  test('2. only manual rows saved (never calculated): the grid shows them; the Order Form still adds the live calculation', asA(async () => {
    const w = await world();
    await req.addManualRequirement(w.wo, 'ornament', { inventoryId: w.button, quantity: 7 }, 1, 'u1');
    const rows = await req.getSavedRequirements(w.wo, 'ornament');
    assert.deepEqual(rows.filter((r: any) => r.isSaved).map((r: any) => [r.isManual, r.quantity]), [[true, 7]]);
    const detail = await req.getRequirementDetail(w.wo, 'trim');
    assert.equal(detail.source, 'calculated');
  }));

  test('3. edit, validation, delete, lock and the Work Order delete guard', asA(async () => {
    const w = await world();
    const row = await req.addManualRequirement(w.wo, 'fabric', { inventoryId: w.button, quantity: 10 }, 1, 'u1');
    const edited = await req.updateManualRequirement(w.wo, 'fabric', row.id, { inventoryId: w.button, sizes: [{ size: 'L', quantity: 4 }] }, 1, 'u1');
    assert.deepEqual([edited.quantity, edited.manualSizes], [4, [{ size: 'L', quantity: 4 }]]);
    await assert.rejects(req.addManualRequirement(w.wo, 'fabric', { quantity: 1 }, 1, 'u1'), /Choose the item/);
    await assert.rejects(req.addManualRequirement(w.wo, 'fabric', { inventoryId: w.button, quantity: 0 }, 1, 'u1'), /greater than 0/);
    await assert.rejects(req.addManualRequirement(w.wo, 'fabric', { inventoryId: w.button, sizes: [{ size: 'XXL', quantity: 3 }] }, 1, 'u1'), /Size XXL is not one of this Work Order's sizes/);
    await assert.rejects(req.addManualRequirement(w.wo, 'fabric', { inventoryId: w.button, quantity: 1, colorCardId: 'no-such-colour' }, 1, 'u1'), /not one of your company's Color Cards/);
    // A calculated row is not editable as manual.
    await req.save(w.wo, 'trim', 1, 'u1');
    const bom = (await req.getSavedRequirements(w.wo, 'trim')).find((r: any) => r.isSaved && !r.isManual)!;
    await assert.rejects(req.updateManualRequirement(w.wo, 'trim', Number(bom.savedRecordId), { inventoryId: w.button, quantity: 1 }, 1, 'u1'), /no longer exists/);
    // The Work Order can't be deleted while it has requirements (manual included).
    await req.deleteAllRequirements(w.wo, 'trim', 'u1');
    await assert.rejects(svc.remove(w.wo, 1), /saved requirements \(Fabric 1\)/);
    // Locked → no add / edit.
    await prisma.$executeRaw`UPDATE "MA_WorkOrder" SET "IsRequirementLocked" = 1 WHERE "RecId" = ${w.wo}`;
    await assert.rejects(req.addManualRequirement(w.wo, 'fabric', { inventoryId: w.button, quantity: 1 }, 1, 'u1'), /locked/);
    await assert.rejects(req.updateManualRequirement(w.wo, 'fabric', row.id, { inventoryId: w.button, quantity: 1 }, 1, 'u1'), /locked/);
    await prisma.$executeRaw`UPDATE "MA_WorkOrder" SET "IsRequirementLocked" = 0 WHERE "RecId" = ${w.wo}`;
    await req.deleteRequirement(w.wo, 'fabric', row.id, 'u1');
    assert.deepEqual(await manualOf(w.wo, 'fabric'), []);
    await svc.remove(w.wo, 1);
  }));
});
