// Company ownership of everything that hangs off a Style / Sample Card, through the REAL controllers and services on
// the throwaway test database: BOM lines, Wash & Care, expense lines, costing sheets, Critical Path, PLM Orders and
// Tasks, Study Templates, Product Cards, the cards' nested lists, and the Work Order screens that read a Style Card
// (list filter, Transfer from Style Card, the Requirements BOM source, Fabric Planning headers, Item usage).
// Company A works normally with its own records; Company B's ids answer 404 / no rows; cross-company links are
// refused with nothing written; shared masters (Measurement Chart without a branch, items without a company) keep
// working; an older cross-company link (a Work Order of A pointing at B's Style Card) reveals nothing of B's card.
// Run: npm run test:plm-cards
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { PlmCardsController } from '../../src/modules/plm/plm-cards.controller';
import { StyleExtrasService } from '../../src/modules/style-extras/style-extras.service';
import { StyleExtrasController } from '../../src/modules/style-extras/style-extras.controller';
import { CostingService } from '../../src/modules/costing/costing.service';
import { CostingController } from '../../src/modules/costing/costing.controller';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { PlmOperationsController } from '../../src/modules/plm/plm-operations.controller';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmDefinitionsController } from '../../src/modules/plm/plm-definitions.controller';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { FabricPlanningService } from '../../src/modules/legacy-erp/fabric-planning.service';
import { RecipeUsageService } from '../../src/modules/legacy-erp/recipe-usage.service';

let prisma: PrismaService;
let cards: PlmCardsController; let extras: StyleExtrasController; let costing: CostingController;
let ops: PlmOperationsController; let defs: PlmDefinitionsController;
let wo: WorkOrderService; let reqs: FabricYarnRequirementsService; let planning: FabricPlanningService; let usage: RecipeUsageService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 30);
const one = async (q: Prisma.Sql) => Number((await prisma.$queryRaw<{ id: bigint }[]>(q))[0].id);
const NO_SUCH = '00000000-0000-0000-0000-000000000000';
let sampleTypeId: string;
let sharedChart: string;

type Co = {
  ctx: any; user: any; legacy: number; item: number; color: string; swatch: string;
  style: string; sample: string; sheet: string; cp: string; cpTask: string; order: string; task: string;
  study: string; product: string; workOrder: number;
};
let A: Co; let B: Co; let sharedItem: number;
const as = <T>(co: Co, fn: () => Promise<T> | T): Promise<T> => runAsLegacyCompany(co.ctx, async () => fn());

async function company(): Promise<Co> {
  const legacy = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C')}, 'PLM related test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const companyId = (await prisma.company.create({ data: { name: uniq('Co'), legacyCompanyId: legacy } })).id;
  const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  const user = { id: (await prisma.user.create({ data: { companyId, branchId, name: 'u', email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId };
  const co = { ctx: { companyId, legacyCompanyId: legacy, workplaceId: null }, user, legacy } as Co;
  co.item = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (${legacy}, ${uniq('FAB')}, 'Fabric', 'FABRIC', 0) RETURNING "RecId" as id`);
  co.color = (await prisma.colorCard.create({ data: { code: uniq('CL'), name: 'Navy', color: '#000080', branchId } })).id;
  co.swatch = (await prisma.swatchCard.create({ data: { swatchNumber: uniq('SW'), colorName: 'Navy', branchId } })).id;
  co.style = (await as(co, () => cards.createStyleCard({ title: 'Jogger' }, user))).id;
  co.sample = (await as(co, () => cards.createSampleCard({ title: 'Jogger sample', sampleTypeId, styleCardId: co.style }, user))).id;
  await as(co, () => extras.upsertBomLines(co.style, [{ lineType: 'fabric', fabricInventoryId: co.item, explanation: 'Body', colorCardId: co.color }], user));
  await as(co, () => extras.upsertWashCare(co.style, { washing: '30C' }, user));
  co.sheet = (await as(co, () => costing.issueForStyleCard(co.style, {}, user))).id;
  co.cp = (await as(co, () => ops.createCriticalPathFromBody({ styleCardId: co.style, name: 'CP', startDate: '2026-12-01', endDate: '2026-12-20' }, user))).id;
  co.cpTask = (await as(co, () => ops.addCPTask(co.cp, { title: 'Cut', plannedStart: '2026-12-01', plannedEnd: '2026-12-03' }, user))).id;
  co.order = (await as(co, () => ops.createOrder({ quantity: 100, styleCardId: co.style }, user))).id;
  co.task = (await as(co, () => ops.createOrderTask(co.order, { title: 'Sew', taskType: 'production', styleCardId: co.style }, user))).id;
  co.study = (await as(co, () => defs.createStudyTemplate({ name: uniq('Study'), branchId, styleCardId: co.style }, user))).id;
  co.product = (await as(co, () => cards.createProductCard({ title: 'Jogger product', styleCardId: co.style }, user))).id;
  co.workOrder = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (${legacy}, ${uniq('W/O-')}, ${co.style}, 0) RETURNING "RecId" as id`);
  return co;
}

/** Every table a refused request could have written to, counted, plus B's own rows as they are. */
async function state() {
  const t = ['StyleCard', 'SampleCard', 'StyleBomLine', 'SampleBomLine', 'StyleWashCare', 'SampleWashCare', 'StyleExpenseLine', 'CostingSheet', 'CriticalPath', 'CriticalPathTask', 'PlmOrder', 'PlmTask', 'StudyTemplateCard', 'StudyTemplateLine', 'ProductCard', 'ProductCardSwatch', 'MA_Recipe', 'MA_RecipeItem'];
  const counts = await Promise.all(t.map((x) => prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int n FROM ${Prisma.raw(`"${x}"`)}`).then((r) => r[0].n)));
  const rows = await Promise.all([
    prisma.styleCard.findUnique({ where: { id: B.style } }), prisma.styleBomLine.findMany({ where: { styleCardId: B.style } }),
    prisma.styleWashCare.findUnique({ where: { styleCardId: B.style } }), prisma.costingSheet.findUnique({ where: { id: B.sheet } }),
    prisma.criticalPathTask.findUnique({ where: { id: B.cpTask } }), prisma.plmOrder.findUnique({ where: { id: B.order } }),
    prisma.plmTask.findUnique({ where: { id: B.task } }), prisma.studyTemplateCard.findUnique({ where: { id: B.study } }),
    prisma.productCard.findUnique({ where: { id: B.product } }), prisma.sampleCard.findUnique({ where: { id: B.sample } }),
  ]);
  return JSON.stringify({ counts, rows });
}
const notFound = (e: any) => e?.getStatus?.() === 404;
const badRequest = (re: RegExp) => (e: any) => e?.getStatus?.() === 400 && re.test(e.message);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = { record: async () => {}, recordSafe: async () => {} } as any;
  const messaging = { publish: async () => {} } as any;
  const lookup = { listItemUnits: async () => [], getById: async () => null } as any;
  cards = new PlmCardsController(new PlmCardsService(prisma, messaging, { assertDeletable: async () => {} } as any, audit));
  extras = new StyleExtrasController(new StyleExtrasService(prisma, lookup));
  costing = new CostingController(new CostingService(prisma, lookup, audit));
  ops = new PlmOperationsController(new PlmOperationsService(prisma, messaging, audit), null as any);
  defs = new PlmDefinitionsController(new PlmDefinitionsService(prisma));
  wo = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  reqs = new FabricYarnRequirementsService(prisma, wo, null as any, audit);
  planning = new FabricPlanningService(prisma, wo, reqs, null as any);
  usage = new RecipeUsageService(prisma);
  sampleTypeId = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  sharedChart = (await prisma.measurementChart.create({ data: { name: uniq('Shared chart'), sizes: [] } as any })).id;
  sharedItem = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (NULL, ${uniq('SHR')}, 'Shared trim', 'TRIM', 0) RETURNING "RecId" as id`);
  A = await company();
  B = await company();
});
after(async () => { await prisma.$disconnect(); });

describe('Company A — its own related records', () => {
  test('BOM, Wash & Care, expenses, costing, Critical Path, orders, tasks, study templates, product card and the nested lists all work', async () => {
    const u = A.user;
    assert.equal((await as(A, () => extras.getBomLines(A.style, u))).length, 1);
    assert.equal((await as(A, () => extras.getWashCare(A.style, u)))?.washing, '30C');
    await as(A, () => extras.upsertExpenseLines(A.style, [{ expenseType: 'Freight', quantity: 1, unitPrice: 2 }], u));
    assert.equal((await as(A, () => extras.getExpenseLines(A.style, u))).length, 1);
    await as(A, () => extras.upsertSampleBomLines(A.sample, [{ lineType: 'trim', fabricInventoryId: sharedItem, explanation: 'Shared trim' }], u));
    assert.equal((await as(A, () => extras.getSampleBomLines(A.sample, u))).length, 1, 'a shared (no company) item is allowed');
    assert.deepEqual((await as(A, () => costing.listForStyleCard(A.style, u))).map((s: any) => s.id), [A.sheet]);
    await as(A, () => costing.update(A.sheet, { styleName: 'renamed', styleCardId: A.style }, u));
    assert.equal((await as(A, () => costing.get(A.sheet, u))).styleName, 'renamed');
    assert.equal((await as(A, () => ops.getCriticalPath(A.style, u))).id, A.cp);
    await as(A, () => ops.updateCPTask(A.cp, A.cpTask, { notes: 'ok' }, u));
    await as(A, () => ops.updateCPTaskStatus(A.cp, A.cpTask, 'in_progress', u));
    assert.equal((await as(A, () => ops.getOrder(A.order, u))).styleCard?.id, A.style);
    assert.deepEqual((await as(A, () => ops.getOrderTasks(A.order, u))).map((t: any) => t.id), [A.task]);
    await as(A, () => ops.updateTask(A.task, { title: 'Sew 2', styleCardId: A.style }, u));
    assert.equal((await as(A, () => defs.getStudyTemplate(A.study, u))).id, A.study);
    assert.deepEqual((await as(A, () => defs.listStudyTemplates(u, undefined, A.style))).map((s: any) => s.id), [A.study]);
    await as(A, () => cards.addProductSwatch(A.product, { swatchCardId: A.swatch }, u));
    assert.deepEqual((await as(A, () => cards.getProductSamples(A.product, u))).map((s: any) => s.id), [A.sample]);
    const style = await as(A, () => cards.getStyleCard(A.style, u));
    assert.deepEqual([style.sampleCards.map((s: any) => s.id), style.productCards.map((p: any) => p.id), style.studyTemplates.map((s: any) => s.id)], [[A.sample], [A.product], [A.study]]);
    assert.deepEqual((await as(A, () => cards.getStyleCardOrders(A.style, u))).map((o: any) => o.id), [A.order]);
    assert.equal((await as(A, () => cards.getSampleCard(A.sample, u))).styleCard?.id, A.style);
    // Sample Card → a shared Measurement Chart (no branch) stays allowed.
    await as(A, () => cards.updateSampleCard(A.sample, { measurementChartId: sharedChart }, u));
    // Work Orders: list by own Style Card, Transfer preview, Requirements source.
    const list: any = await as(A, () => wo.list(undefined, A.style));
    assert.deepEqual((Array.isArray(list) ? list : list.data).map((r: any) => Number(r.id ?? r.recId)), [A.workOrder]);
    assert.equal((await as(A, () => wo.previewBomTransferFromStyleCard(A.workOrder, A.style))).lines.fabric.length, 1);
    assert.equal((await as(A, () => reqs.getBomSource(A.workOrder, 'fabric'))).styleCardId, A.style);
    assert.ok((await as(A, () => planning.resolveHeaders([A.workOrder]))).get(A.workOrder)?.styleCode, 'own style shown');
  });
});

describe('Company A — Company B\'s related records by id', () => {
  test('every by-id read / write answers 404 (as for a missing id) and writes nothing', async () => {
    const u = A.user;
    const before = await state();
    const calls: [string, (b: Co | null) => Promise<unknown>][] = [
      ['bom get', (b) => extras.getBomLines(b?.style ?? NO_SUCH, u)],
      ['bom put', (b) => extras.upsertBomLines(b?.style ?? NO_SUCH, [], u)],
      ['wash get', (b) => extras.getWashCare(b?.style ?? NO_SUCH, u)],
      ['wash put', (b) => extras.upsertWashCare(b?.style ?? NO_SUCH, { washing: 'X' }, u)],
      ['expense get', (b) => extras.getExpenseLines(b?.style ?? NO_SUCH, u)],
      ['expense put', (b) => extras.upsertExpenseLines(b?.style ?? NO_SUCH, [], u)],
      ['sample bom get', (b) => extras.getSampleBomLines(b?.sample ?? NO_SUCH, u)],
      ['sample bom put', (b) => extras.upsertSampleBomLines(b?.sample ?? NO_SUCH, [], u)],
      ['sample wash get', (b) => extras.getSampleWashCare(b?.sample ?? NO_SUCH, u)],
      ['sample wash put', (b) => extras.upsertSampleWashCare(b?.sample ?? NO_SUCH, { washing: 'X' }, u)],
      ['style costing list', (b) => costing.listForStyleCard(b?.style ?? NO_SUCH, u)],
      ['style costing issue', (b) => costing.issueForStyleCard(b?.style ?? NO_SUCH, {}, u)],
      ['sample costing list', (b) => costing.listForSampleCard(b?.sample ?? NO_SUCH, u)],
      ['sample costing issue', (b) => costing.issueForSampleCard(b?.sample ?? NO_SUCH, {}, u)],
      ['sheet get', (b) => costing.get(b?.sheet ?? NO_SUCH, u)],
      ['sheet put', (b) => costing.update(b?.sheet ?? NO_SUCH, { styleName: 'X' }, u)],
      ['sheet delete', (b) => costing.remove(b?.sheet ?? NO_SUCH, u)],
      ['sheet raw lines', (b) => costing.upsertRawMaterialLines(b?.sheet ?? NO_SUCH, [], u)],
      ['sheet labor lines', (b) => costing.upsertLaborLines(b?.sheet ?? NO_SUCH, [], u)],
      ['sheet other lines', (b) => costing.upsertOtherLines(b?.sheet ?? NO_SUCH, [], u)],
      ['sheet profit', (b) => costing.getProfitBreakdown(b?.sheet ?? NO_SUCH, u)],
      ['critical path get', (b) => ops.getCriticalPath(b?.style ?? NO_SUCH, u)],
      ['critical path create', (b) => ops.createCriticalPath(b?.style ?? NO_SUCH, { name: 'X', startDate: new Date(), endDate: new Date() }, u)],
      ['cp task put', (b) => ops.updateCPTask(b?.cp ?? NO_SUCH, b?.cpTask ?? NO_SUCH, { title: 'X' }, u)],
      ['cp task status', (b) => ops.updateCPTaskStatus(b?.cp ?? NO_SUCH, b?.cpTask ?? NO_SUCH, 'completed', u)],
      ['cp task delete', (b) => ops.deleteCPTask(b?.cp ?? NO_SUCH, b?.cpTask ?? NO_SUCH, u)],
      ['cp gantt', (b) => ops.getGantt(b?.cp ?? NO_SUCH, u)],
      ['order get', (b) => ops.getOrder(b?.order ?? NO_SUCH, u)],
      ['order put', (b) => ops.updateOrder(b?.order ?? NO_SUCH, { notes: 'X' }, u)],
      ['order delete', (b) => ops.deleteOrder(b?.order ?? NO_SUCH, u)],
      ['order status', (b) => ops.updateOrderStatus(b?.order ?? NO_SUCH, { status: 'closed' }, u)],
      ['order tasks', (b) => ops.getOrderTasks(b?.order ?? NO_SUCH, u)],
      ['order task create', (b) => ops.createOrderTask(b?.order ?? NO_SUCH, { title: 'X', taskType: 'x' }, u)],
      ['task get', (b) => ops.getTask(b?.task ?? NO_SUCH, u)],
      ['task put', (b) => ops.updateTask(b?.task ?? NO_SUCH, { title: 'X' }, u)],
      ['task delete', (b) => ops.deleteTask(b?.task ?? NO_SUCH, u)],
      ['task status', (b) => ops.updateTaskStatus(b?.task ?? NO_SUCH, { status: 'completed' }, u)],
      ['study get', (b) => defs.getStudyTemplate(b?.study ?? NO_SUCH, u)],
      ['study put', (b) => defs.updateStudyTemplate(b?.study ?? NO_SUCH, { name: 'X' }, u)],
      ['study delete', (b) => defs.deleteStudyTemplate(b?.study ?? NO_SUCH, u)],
      ['study lines', (b) => defs.upsertTemplateLines(b?.study ?? NO_SUCH, [], u)],
      ['product get', (b) => cards.getProductCard(b?.product ?? NO_SUCH, u)],
      ['product put', (b) => cards.updateProductCard(b?.product ?? NO_SUCH, { title: 'X' }, u)],
      ['product delete', (b) => cards.deleteProductCard(b?.product ?? NO_SUCH, u)],
      ['product samples', (b) => cards.getProductSamples(b?.product ?? NO_SUCH, u)],
      ['product swatch add', (b) => cards.addProductSwatch(b?.product ?? NO_SUCH, { swatchCardId: A.swatch }, u)],
      ['product duplicate', (b) => cards.duplicateProductCard(b?.product ?? NO_SUCH, u)],
      ['style samples', (b) => cards.getStyleCardSamples(b?.style ?? NO_SUCH, u)],
      ['style products', (b) => cards.getStyleCardProducts(b?.style ?? NO_SUCH, u)],
      ['sample orders', (b) => cards.getSampleCardOrders(b?.sample ?? NO_SUCH, u)],
      ['work order transfer preview', (b) => wo.previewBomTransferFromStyleCard(A.workOrder, b?.style ?? NO_SUCH)],
    ];
    for (const [name, call] of calls) {
      await assert.rejects(as(A, () => call(B)), notFound, `B's record: ${name}`);
      await assert.rejects(as(A, () => call(null)), notFound, `missing record: ${name}`);
    }
    assert.equal(await state(), before, 'nothing written');
  });

  test('passing B\'s Style Card id to a list or filter returns none of B\'s data', async () => {
    const u = A.user;
    const list: any = await as(A, () => wo.list(undefined, B.style));
    assert.deepEqual(Array.isArray(list) ? list : list.data, [], 'Work Orders filtered by B\'s Style Card');
    assert.deepEqual(await as(A, () => defs.listStudyTemplates(u, undefined, B.style)), []);
    assert.deepEqual(await as(A, () => defs.listStudyTemplates(u, undefined, undefined, B.sample)), []);
    await assert.rejects(as(A, () => defs.listStudyTemplates(u, B.user.branchId)), (e: any) => e?.getStatus?.() === 403, 'another company\'s branch');
    const orders: any = await as(A, () => ops.listOrders(u, { styleCardId: B.style }));
    assert.deepEqual(orders.data, []);
    const usageRows = (await as(A, () => usage.list({ inventoryId: B.item }))).rows;
    assert.ok(!usageRows.some((r: any) => r.sourceId === B.style), 'B\'s Style Card is not listed as using an item');
  });
});

describe('Company A — linking Company B\'s records', () => {
  test('refused (400) on create and save, nothing written', async () => {
    const u = A.user;
    const before = await state();
    const refusals: [string, () => Promise<unknown>, RegExp][] = [
      ['BOM colour', () => extras.upsertBomLines(A.style, [{ lineType: 'fabric', colorCardId: B.color }], u), /^Colour/],
      ['BOM item', () => extras.upsertBomLines(A.style, [{ lineType: 'fabric', fabricInventoryId: B.item }], u), /^Fabric\/Trim Card/],
      ['sample BOM item', () => extras.upsertSampleBomLines(A.sample, [{ lineType: 'fabric', fabricInventoryId: B.item }], u), /^Fabric\/Trim Card/],
      ['costing create → B style', () => costing.create({ styleCardId: B.style }, u), /^Style Card/],
      ['costing save → B sample', () => costing.update(A.sheet, { sampleCardId: B.sample }, u), /^Sample Card/],
      ['costing issue with B sample', () => costing.issueForStyleCard(A.style, { sampleCardId: B.sample }, u), /^Sample Card/],
      ['order create → B style', () => ops.createOrder({ quantity: 1, styleCardId: B.style }, u), /^Style Card/],
      ['order save → B sample', () => ops.updateOrder(A.order, { sampleCardId: B.sample }, u), /^Sample Card/],
      ['order save → B branch', () => ops.updateOrder(A.order, { branchId: B.user.branchId }, u), /^Branch/],
      ['task create → B order', () => ops.createTask({ title: 'x', taskType: 'x', plmOrderId: B.order }, u), /^PLM Order/],
      ['task save → B style', () => ops.updateTask(A.task, { styleCardId: B.style }, u), /^Style Card/],
      ['study create → B branch', () => defs.createStudyTemplate({ name: 'x', branchId: B.user.branchId }, u), /^Branch/],
      ['study create → B sample', () => defs.createStudyTemplate({ name: 'x', branchId: u.branchId, sampleCardId: B.sample }, u), /^Sample Card/],
      ['study save → B style', () => defs.updateStudyTemplate(A.study, { styleCardId: B.style }, u), /^Style Card/],
      ['product create → B style', () => cards.createProductCard({ title: 'x', styleCardId: B.style }, u), /^Style Card/],
      ['product save → B style', () => cards.updateProductCard(A.product, { styleCardId: B.style }, u), /^Style Card/],
      ['product ← B swatch', () => cards.addProductSwatch(A.product, { swatchCardId: B.swatch }, u), /^Swatch Card/],
      ['swatch link → B product', () => cards.linkToProduct(A.swatch, { productCardId: B.product }, u), /^Product Card/],
      ['critical path task moved', () => ops.updateCPTask(B.cp, A.cpTask, { title: 'x' }, u), /./],
    ];
    for (const [name, call, re] of refusals) {
      await assert.rejects(as(A, call), (e: any) => badRequest(re)(e) || (name === 'critical path task moved' && notFound(e)), name);
    }
    assert.equal(await state(), before, 'nothing written');
  });

  test('a task id is only accepted on its own path: B\'s task through A\'s path is 404', async () => {
    await assert.rejects(as(A, () => ops.updateCPTaskStatus(A.cp, B.cpTask, 'completed', A.user)), notFound);
    await assert.rejects(as(A, () => ops.deleteCPTask(A.cp, B.cpTask, A.user)), notFound);
    assert.ok(await prisma.criticalPathTask.findUnique({ where: { id: B.cpTask } }));
  });
});

describe('Older cross-company links (from before company isolation) reveal nothing', () => {
  test('A\'s Work Order pointing at B\'s Style Card: no Style Card BOM, no Style name, Refresh refused; the link itself is left as stored', async () => {
    const legacyWo = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (${A.legacy}, ${uniq('W/O-')}, ${B.style}, 0) RETURNING "RecId" as id`);
    assert.deepEqual(await as(A, () => reqs.resolveBomLines(legacyWo, 'fabric')), [], 'B\'s BOM is not read');
    const source = await as(A, () => reqs.getBomSource(legacyWo, 'fabric'));
    assert.deepEqual([source.styleCardId, source.styleNumber], [null, null]);
    await assert.rejects(as(A, () => reqs.refreshBomFromStyleCard(legacyWo, 'fabric', 1, A.user.id)), notFound);
    await assert.rejects(as(A, () => wo.transferBomFromStyleCardForType(legacyWo, B.style, 'fabric', 1)), notFound);
    const header = (await as(A, () => planning.resolveHeaders([legacyWo]))).get(legacyWo);
    assert.deepEqual([header?.styleCode ?? null, header?.styleName ?? null], [null, null], 'B\'s style number / name never shown');
    const [{ s }] = await prisma.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT "StyleCardId" s FROM "MA_WorkOrder" WHERE "RecId" = ${legacyWo}`);
    assert.equal(s, B.style, 'not rewritten');
  });

  test('a card / order holding an older link to another company\'s card shows it as none; duplicating never copies it', async () => {
    const sample = (await as(A, () => cards.createSampleCard({ title: 'legacy', sampleTypeId }, A.user))).id;
    await prisma.sampleCard.update({ where: { id: sample }, data: { styleCardId: B.style } });
    assert.equal((await as(A, () => cards.getSampleCard(sample, A.user))).styleCard, null);
    const listed: any = await as(A, () => cards.listSampleCards(A.user, { styleCardId: B.style }));
    assert.ok(listed.data.every((r: any) => r.styleCard === null));
    const copy = await as(A, () => cards.duplicateSampleCard(sample, A.user));
    assert.equal(copy.styleCardId, null);
    // B's Style Card's nested samples never include A's sample that points at it.
    const bStyle = await as(B, () => cards.getStyleCard(B.style, B.user));
    assert.ok(!bStyle.sampleCards.some((s: any) => s.id === sample));
    const order = (await as(A, () => ops.createOrder({ quantity: 1 }, A.user))).id;
    await prisma.plmOrder.update({ where: { id: order }, data: { styleCardId: B.style } });
    assert.equal((await as(A, () => ops.getOrder(order, A.user))).styleCard, null);
    assert.deepEqual(await as(B, () => cards.getStyleCardOrders(B.style, B.user)).then((r) => r.map((o: any) => o.id)), [B.order], 'A\'s order is not listed on B\'s card');
  });

  test('a BOM already holding an older cross-company item / colour still saves while unchanged', async () => {
    await prisma.styleBomLine.create({ data: { styleCardId: A.style, lineType: 'trim', fabricInventoryId: B.item, colorCardId: B.color, sortOrder: 9 } as any });
    const current = await as(A, () => extras.getBomLines(A.style, A.user));
    const saved = await as(A, () => extras.upsertBomLines(A.style, current.map((l: any) => ({ ...l, explanation: `${l.explanation ?? ''}!` })), A.user));
    assert.equal(saved.length, current.length);
  });
});

describe('Company B — unaffected', () => {
  test('B reads and saves its own related records', async () => {
    const u = B.user;
    assert.equal((await as(B, () => extras.getBomLines(B.style, u))).length, 1);
    await as(B, () => extras.upsertWashCare(B.style, { washing: '40C' }, u));
    assert.equal((await as(B, () => costing.get(B.sheet, u))).id, B.sheet);
    assert.equal((await as(B, () => ops.getCriticalPath(B.style, u))).id, B.cp);
    assert.equal((await as(B, () => ops.getTask(B.task, u))).id, B.task);
    assert.equal((await as(B, () => defs.getStudyTemplate(B.study, u))).id, B.study);
    assert.equal((await as(B, () => cards.getProductCard(B.product, u))).styleCard?.id, B.style);
  });
});
