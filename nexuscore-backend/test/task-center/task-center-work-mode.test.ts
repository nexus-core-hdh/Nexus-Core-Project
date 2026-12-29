// Task Center phase 2 — Process Card "Work done by" (user decisions 2026-12-29), with the REAL services over the
// throwaway test database: Process Card validation (subcontract needs a Subcontract Type, purchase needs a requirement);
// a subcontract task's progress = Received ÷ (Sent − Sent Return) of its Work Order + Subcontract Type; a purchase
// task's = Purchase Receipts ÷ the saved requirement of those items (capped per item), both in each item's Base Unit.
// Run: npm run test:task-center (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { CuttingCardService } from '../../src/modules/legacy-erp/cutting-card.service';
import { PackingListService } from '../../src/modules/legacy-erp/packing-list.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { FabricYarnRecipeService } from '../../src/modules/legacy-erp/fabric-yarn-recipe.service';
import { FabricPlanningService } from '../../src/modules/legacy-erp/fabric-planning.service';
import { YarnRequirementReportService } from '../../src/modules/legacy-erp/yarn-requirement-report.service';
import { ProcessFollowUpService } from '../../src/modules/legacy-erp/process-follow-up.service';
import { DyeingFollowUpService } from '../../src/modules/legacy-erp/dyeing-follow-up.service';
import { ProductionPlanService } from '../../src/modules/legacy-erp/production-plan.service';
import { ProductionTrackingService } from '../../src/modules/legacy-erp/production-tracking.service';
import { ProductionTnaService } from '../../src/modules/legacy-erp/production-tna.service';
import { LineTnaService } from '../../src/modules/legacy-erp/line-tna.service';
import { TaskCenterService } from '../../src/modules/legacy-erp/task-center.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { invalidateAccessCache } from '../../src/common/security/user-permissions';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';
import { documentTaskActual } from '../../src/modules/legacy-erp/task-center.calc';

let prisma: PrismaService;
let tna: ProductionTnaService;
let tc: TaskCenterService;
let defs: PlmDefinitionsService;
let A: LegacyCompanyContext;
let manager: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const START = '2027-01-04';

let knit: number, trim: number, sew: number, knitType: number, dyeType: number;
let woId: number, otherWoId: number, itemId: number, otherItemId: number, account: number;
let yarn: number, t1: number, t2: number, pcs: number, kg: number;

async function receipt(type: number, date: string, subType: number | null, lines: { item: number; qty: number; unit: number; woItem: number }[]) {
  const id = await one(Prisma.sql`
    INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "CurrentAccountId", "SubcontractTypeId", "IsDeleted")
    VALUES (1, ${uniq('R').slice(0, 25)}, ${type}, ${date}::timestamp, ${account}, ${subType}, 0) RETURNING "RecId" as id`);
  for (const [i, l] of lines.entries()) {
    await prisma.$executeRaw`
      INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "ReceiptType", "ItemOrderNo", "InventoryId", "UnitId", "Quantity", "WorkOrderReceiptItemId", "IsDeleted")
      VALUES (${id}, ${type}, ${i + 1}, ${l.item}, ${l.unit}, ${l.qty}, ${l.woItem}, 0)`;
  }
}

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, new FabricYarnRecipeService(prisma, null as any, null as any), audit);
  const cutting = new CuttingCardService(prisma, workOrders, requirements, null as any, audit);
  const packing = new PackingListService(prisma, cutting, workOrders);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  const plans = new ProductionPlanService(prisma, workOrders);
  const tracking = new ProductionTrackingService(prisma, workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), plans);
  const calendar = new CompanyCalendarService(prisma);
  tna = new ProductionTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  tc = new TaskCenterService(prisma, tna, new LineTnaService(prisma, audit, calendar, workOrders, tracking, plans));
  defs = new PlmDefinitionsService(prisma);

  const companyId = (await prisma.company.create({ data: { name: `Task Work Mode ${RUN}` } })).id;
  await calendar.setWorkingDays(companyId, [0, 1, 2, 3, 4, 5, 6]);
  A = { companyId, legacyCompanyId: 1, workplaceId: 1 };
  const ids: string[] = [];
  for (const action of ['read', 'department', 'company']) {
    ids.push((await prisma.permission.upsert({ where: { module_action: { module: 'task-center', action } }, create: { module: 'task-center', action }, update: {}, select: { id: true } })).id);
  }
  const roleId = (await prisma.role.create({ data: { name: `TC mode ${RUN}`, permissions: { create: ids.map((permissionId) => ({ permissionId })) } } })).id;
  manager = (await prisma.user.create({ data: { companyId, name: `mgr ${RUN}`, email: `tcm-${RUN}@test.invalid`, password: 'x' } })).id;
  await prisma.userRole.create({ data: { userId: manager, roleId } });
  invalidateAccessCache();

  const proc = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  knit = await proc('Knitting'); trim = await proc('Trims'); sew = await proc('Sewing');
  const subType = (name: string) => one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "InUse", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${name}, 1, 0) RETURNING "RecId" as id`);
  knitType = await subType(`knitting ${RUN}`); dyeType = await subType(`dyeing ${RUN}`);
  account = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('A')}, 'Knitter', 0) RETURNING "RecId" as id`);

  // Units: KG (yarn's base), PCS (trims' base) and a dozen (12 PCS) — T2's Requirement Calculation unit.
  const unit = (code: string) => one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "UnitName", "IsDeleted") VALUES (${code}, ${code}, 0) RETURNING "RecId" AS id`);
  kg = await unit(uniq('KG').slice(0, 20)); pcs = await unit(uniq('PCS').slice(0, 20));
  const dzn = await unit(uniq('DZN').slice(0, 20));
  const item = (name: string) => one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('I')}, ${name}, 'TRIM', 0) RETURNING "RecId" as id`);
  yarn = await item('Yarn 30/1'); t1 = await item('Button'); t2 = await item('Label');
  const iu = (inv: number, u: number, factor: number, divisor: number, main: number, recipe: number) => prisma.$executeRaw`
    INSERT INTO "IM_ItemUnitItemSize" ("InventoryId", "UnitItemId", "UnitFactor", "UnitDivisor", "IsMainUnit", "InUse", "UseForRecipe", "IsDeleted")
    VALUES (${inv}, ${u}, ${factor}, ${divisor}, ${main}, 1, ${recipe}, 0)`;
  await iu(yarn, kg, 1, 1, 1, 0); await iu(t1, pcs, 1, 1, 1, 0); await iu(t2, pcs, 1, 1, 1, 0); await iu(t2, dzn, 1, 12, 0, 1);

  const wo = async () => {
    const id = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "IsDeleted") VALUES (1, ${uniq('SO')}, ${START}::date, '2027-02-28'::date, 0) RETURNING "RecId" as id`);
    const it = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${it}, 'NAVY‖M', 1000, 1, 0)`;
    return [id, it];
  };
  [woId, itemId] = await wo();
  [otherWoId, otherItemId] = await wo();
});
after(async () => { await prisma.$disconnect(); });

const task = async (processId: number) => {
  const r = await asA(() => tc.tasks('company', manager));
  return r.tasks.find((t: any) => t.workOrderId === woId && t.processId === processId)!;
};

describe('Task Center — Process Card "Work done by" (test database)', () => {
  test('1. pure rule: sent vs received / requirement vs receipts, status and delay', () => {
    const base = { plannedStart: '2027-01-04', plannedEnd: '2027-01-10', today: '2027-01-08', onHold: false };
    assert.deepEqual(documentTaskActual({ ...base, planned: null, actual: 0, firstDate: null, lastDate: null }),
      { status: 'not-started', progress: null, delayDays: 0, actualStart: null, actualEnd: null });
    assert.equal(documentTaskActual({ ...base, planned: 90, actual: 45, firstDate: '2027-01-05', lastDate: '2027-01-06' }).progress, 50);
    const late = documentTaskActual({ ...base, today: '2027-01-13', planned: 90, actual: 45, firstDate: '2027-01-05', lastDate: '2027-01-06' });
    assert.deepEqual([late.status, late.delayDays], ['overdue', 3]);
    const done = documentTaskActual({ ...base, planned: 90, actual: 95, firstDate: '2027-01-05', lastDate: '2027-01-12' });
    assert.deepEqual([done.status, done.progress, done.actualEnd, done.delayDays], ['completed', 100, '2027-01-12', 2]);
    // Over-receiving one item doesn't complete the others: measured (capped) decides.
    const capped = documentTaskActual({ ...base, planned: 160, actual: 160, measured: 130, firstDate: '2027-01-05', lastDate: '2027-01-06' });
    assert.deepEqual([capped.status, capped.progress], ['in-progress', 81]);
    assert.equal(documentTaskActual({ ...base, onHold: true, planned: 90, actual: 45, firstDate: '2027-01-05', lastDate: null }).status, 'on-hold');
  });

  test('2. Process Card validation: subcontract needs a Subcontract Type, purchase a requirement; in-house clears both', async () => {
    const card = (extra: any) => defs.createProcessCard({ name: uniq('PC'), code: uniq('PC').slice(0, 30), ...extra });
    await assert.rejects(card({ workMode: 'subcontract' }), /Choose the Subcontract Type/);
    await assert.rejects(card({ workMode: 'subcontract', subcontractTypeId: 99999999 }), /does not exist/);
    await assert.rejects(card({ workMode: 'purchase' }), /Choose the Requirement/);
    await assert.rejects(card({ workMode: 'robots' }), /Work done by must be/);
    await assert.rejects(card({ workMode: 'purchase', requirementType: 'paint' }), /Requirement must be/);
    const k = await card({ legacyProcessId: knit, workMode: 'subcontract', subcontractTypeId: knitType, requirementType: 'yarn' });
    assert.deepEqual([k.workMode, k.subcontractTypeId, k.requirementType], ['subcontract', knitType, 'yarn']);
    const t = await card({ legacyProcessId: trim, workMode: 'purchase', subcontractTypeId: knitType, requirementType: 'trim' });
    assert.deepEqual([t.workMode, t.subcontractTypeId, t.requirementType], ['purchase', null, 'trim'], 'a purchase process has no Subcontract Type');
    const s = await card({ legacyProcessId: sew, workMode: 'inhouse', requirementType: 'trim' });
    assert.deepEqual([s.workMode, s.subcontractTypeId, s.requirementType], ['inhouse', null, null]);
    // An update without "workMode" leaves the mode fields alone.
    const u = await defs.updateProcessCard(k.id, { name: k.name, subcontractTypeId: dyeType });
    assert.deepEqual([u.workMode, u.subcontractTypeId], ['subcontract', knitType]);
    const listed = (await defs.listProcessCards()).find((c: any) => c.id === k.id)!;
    assert.equal(listed.subcontractTypeName, `knitting ${RUN}`);
  });

  test('3. subcontract / purchase / in-house tasks take their figures from the right documents', async () => {
    const t = await asA(() => tna.create({
      explanation: `TCM ${RUN}`, lines: [
        { processId: knit, activityExplanation: 'Knitting', durationDays: 20 },
        { processId: trim, activityExplanation: 'Trims', durationDays: 20 },
        { processId: sew, activityExplanation: 'Stitching', durationDays: 5, previousOrderNo: '1' },
      ],
    }, manager));
    await asA(() => tna.assign(t.id, { workOrderId: woId, startDate: START }, manager));

    // Nothing sent / required yet: nothing to measure.
    let k = await task(knit);
    assert.deepEqual([k.workMode, k.subcontractType?.id, k.requirementType, k.plannedQty, k.progress, k.status], ['subcontract', knitType, 'yarn', null, null, 'not-started']);
    let p = await task(trim);
    assert.deepEqual([p.workMode, p.subcontractType, p.requirementType, p.plannedQty, p.status], ['purchase', null, 'trim', null, 'not-started']);
    assert.equal((await task(sew)).workMode, 'inhouse');

    // Subcontract: sent 100, returned 10 → planned 90; received 45 → 50 %. Other types / other orders don't count.
    await receipt(134, '2027-01-05', knitType, [{ item: yarn, qty: 100, unit: kg, woItem: itemId }]);
    await receipt(133, '2027-01-06', knitType, [{ item: yarn, qty: 10, unit: kg, woItem: itemId }]);
    await receipt(11, '2027-01-07', knitType, [{ item: yarn, qty: 45, unit: kg, woItem: itemId }]);
    await receipt(11, '2027-01-07', dyeType, [{ item: yarn, qty: 500, unit: kg, woItem: itemId }]);
    await receipt(11, '2027-01-07', knitType, [{ item: yarn, qty: 700, unit: kg, woItem: otherItemId }]);
    k = await task(knit);
    assert.deepEqual([k.plannedQty, k.completedQty, k.progress, k.status, k.actualStart, k.actualEnd, k.hasProduction],
      [90, 45, 50, 'in-progress', '2027-01-05', null, true]);
    assert.match(k.unit!, /^KG-/);
    await receipt(11, '2027-01-09', knitType, [{ item: yarn, qty: 45, unit: kg, woItem: itemId }]);
    k = await task(knit);
    assert.deepEqual([k.completedQty, k.progress, k.status, k.actualEnd], [90, 100, 'completed', '2027-01-09']);

    // Purchase: Button 100 PCS + Label 5 dozen (= 60 PCS) required → 160. Button 120 received (over), Label 30 → 130 / 160.
    for (const [inv, q, type] of [[t1, 100, 3], [t2, 5, 3], [t1, 999, 1]] as const) {
      await prisma.$executeRaw`INSERT INTO "MA_Requirement" ("RequirementType", "WorkOrderItemId", "InventoryId", "Quantity", "IsDeleted", "UUID") VALUES (${type}, ${itemId}, ${inv}, ${q}, 0, gen_random_uuid())`;
    }
    p = await task(trim);
    assert.deepEqual([p.plannedQty, p.completedQty, p.progress, p.status], [160, 0, 0, 'not-started'], 'only the Trim requirement counts');
    await receipt(2, '2027-01-06', null, [{ item: t1, qty: 120, unit: pcs, woItem: itemId }, { item: t2, qty: 30, unit: pcs, woItem: itemId }, { item: yarn, qty: 50, unit: kg, woItem: itemId }]);
    await receipt(2, '2027-01-06', null, [{ item: t2, qty: 80, unit: pcs, woItem: otherItemId }]);
    p = await task(trim);
    assert.deepEqual([p.plannedQty, p.completedQty, p.progress, p.status, p.actualStart], [160, 150, 81, 'in-progress', '2027-01-06']);
    assert.match(p.unit!, /^PCS-/);
    await receipt(2, '2027-01-08', null, [{ item: t2, qty: 30, unit: pcs, woItem: itemId }]);
    p = await task(trim);
    assert.deepEqual([p.progress, p.status, p.actualEnd], [100, 'completed', '2027-01-08']);
  });
});
