// Production Tracking — the REAL ProductionTrackingService / ProductionPlanService / export on the
// throwaway test database, over real transactions (Manufacturing Quantities, Order Manufacturing
// Entry incl. repair, Outside Process receipts, shipped / unshipped Packing Lists, Production Plan).
// Checks every figure against those transactions, partial and multiple dispatches, delays, an order
// with nothing booked, company isolation, that reading writes nothing, plan validation and the exports.
// Run: npm run test:production-tracking (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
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
import { ProductionTrackingExportService } from '../../src/modules/legacy-erp/production-tracking-export.service';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let workOrders: WorkOrderService;
let packing: PackingListService;
let plans: ProductionPlanService;
let tracking: ProductionTrackingService;
let exporter: ProductionTrackingExportService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const pad = (n: number) => String(n).padStart(2, '0');
const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const COLOR = 'NAVY';
let sewing: number;
let finishing: number;
let customerName: string;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, new FabricYarnRecipeService(prisma, null as any, null as any), audit);
  const cutting = new CuttingCardService(prisma, workOrders, requirements, null as any, audit);
  packing = new PackingListService(prisma, cutting, workOrders);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  plans = new ProductionPlanService(prisma, workOrders);
  tracking = new ProductionTrackingService(prisma, workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), plans);
  exporter = new ProductionTrackingExportService(prisma, tracking);
  const company = await prisma.company.create({ data: { name: `Tracking Co ${RUN}` } });
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId: company.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${company.id}-b`, legacyCompanyId: bId, workplaceId: bWp };
  const process = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  sewing = await process('Sewing');
  finishing = await process('Finishing');
  customerName = `Tracking Customer ${RUN}`;
});
after(async () => { await prisma.$disconnect(); });

/** A Work Order (company 1) with Manufacturing Quantities M / L for one color. */
async function order(qty: { M: number; L: number } | null, deliveryDate: string | null = null) {
  const customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('C')}, ${customerName}, 0) RETURNING "RecId" as id`);
  const no = uniq('W/O');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "CurrentAccountId", "IsDeleted")
    VALUES (1, ${no}, ${day(-20)}::date, ${deliveryDate}::date, ${customer}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const variant: Record<string, number> = {};
  if (qty) {
    for (const [i, size] of (['M', 'L'] as const).entries()) {
      variant[size] = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`${COLOR}‖${size}`}, ${qty[size]}, ${i + 1}, 0) RETURNING "RecId" as id`);
    }
  }
  const factory = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory', 0) RETURNING "RecId" as id`);
  const entry = async (processId: number, inOut: 1 | 2, m: number, l: number, opts: { repair?: boolean; date?: string } = {}) => {
    const pid = await one(Prisma.sql`
      INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
      VALUES (${itemId}, ${processId}, ${factory}, ${inOut}, ${opts.repair ? 1 : 0}, 1, ${opts.date ?? day(-5)}::date, 0) RETURNING "RecId" as id`);
    for (const [size, q] of [['M', m], ['L', l]] as const) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant[size]}, ${q}, 0)`;
    }
  };
  const packed = async (m: number, l: number, boxes: number, shipped: boolean) => {
    const rc = shipped ? await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "IsDeleted") VALUES (1, ${uniq('DSP')}, 120, ${day(-1)}::date, 0) RETURNING "RecId" as id`) : null;
    const pl: any = await packing.create({ workOrderId: id, ...(rc ? { inventoryReceiptId: rc } : {}) }, USER);
    await packing.saveLines(pl.id, [{ startBox: 1, endBox: boxes, color: COLOR, quantities: { M: m, L: l } } as any], USER);
  };
  const outside = async (type: 134 | 11 | 133, qty: number, name: string) => {
    const typeId = await one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${name}, 0) RETURNING "RecId" as id`);
    const kg = await prisma.$queryRaw<any[]>`SELECT "RecId" as id FROM "MD_Unit" WHERE "UnitCode" = 'KG' LIMIT 1`.catch(() => []);
    const yarn = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "IsDeleted") VALUES (1, ${uniq('YRN')}, 'YARN', 0) RETURNING "RecId" as id`);
    const rid = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "SubcontractTypeId", "CurrentAccountId", "ReceiptDate", "IsDeleted") VALUES (1, ${uniq('OP')}, ${type}, ${typeId}, ${factory}, now(), 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "InventoryId", "Quantity", "WorkOrderReceiptItemId", "UnitId", "IsDeleted") VALUES (${rid}, ${yarn}, ${qty}, ${itemId}, ${kg[0]?.id ?? null}, 0)`;
  };
  return { id, no, entry, packed, outside };
}

const stageOf = (snap: any, key: string) => snap.stages.find((s: any) => s.key === key);
const TABLES = ['MA_WorkOrder', 'MA_WorkOrderItem', 'MA_WorkOrderItemVariant', 'MA_WorkOrderPlan', 'IM_PackagingList', 'IM_PackagingListItem', 'PackingListItemSize',
  'IM_Receipt', 'IM_ReceiptItem', 'MA_WorkOrderProduction', 'MA_WorkOrderProductionVariant', 'MA_Requirement', 'AuditLog'];
const fingerprint = async () => {
  const out: Record<string, string> = {};
  for (const t of TABLES) out[t] = (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::text || ':' || COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS f FROM "${t}" x`))[0].f;
  return out;
};

describe('Production Tracking on real transactions (test database)', () => {
  test('one complete order: every stage from its own transactions, each in its own unit; dispatch completed → order completed', async () => {
    const o = await asA(() => order({ M: 500, L: 500 }, day(10)));
    await asA(async () => {
      await o.entry(sewing, 2, 500, 500); await o.entry(sewing, 1, 500, 500, { date: day(-3) });
      await o.entry(finishing, 2, 500, 500); await o.entry(finishing, 1, 480, 500, { date: day(-2) });
      await o.packed(50, 50, 10, true); // 10 boxes × 100 = 1000 shipped
      await o.outside(134, 1100.5, `Knitting ${RUN}`); await o.outside(11, 1050, `Knitting ${RUN}`);
    });
    const s = await asA(() => tracking.detail(o.id));
    assert.equal(s.orderQty, 1000);
    assert.equal(s.orderQtySource, 'manufacturing');
    const sew = stageOf(s, `process:${sewing}`);
    assert.deepEqual([sew.planned, sew.completed, sew.remaining, sew.percent, sew.status, sew.unit, sew.plannedSource], [1000, 1000, 0, 100, 'completed', 'Pcs', 'order']);
    assert.equal(sew.actualEnd, day(-3), 'actual end = last receipt date');
    const fin = stageOf(s, `process:${finishing}`);
    assert.deepEqual([fin.completed, fin.remaining, fin.percent, fin.status], [980, 20, 98, 'in-progress']);
    const cut = stageOf(s, 'cutting');
    assert.deepEqual([cut.planned, cut.completed, cut.status], [cut.planned, 0, 'pending']);
    assert.ok(cut.planned >= 1000, 'Will Be Cut = order + Extra Cutting %');
    const knit = s.stages.find((x: any) => x.group === 'outside')!;
    assert.deepEqual([knit.planned, knit.completed, knit.plannedSource], [1100.5, 1050, 'sent']);
    assert.notEqual(knit.unit, 'Pcs', 'an outside process keeps its receipt unit, never Pcs');
    const disp = stageOf(s, 'dispatch');
    assert.deepEqual([disp.planned, disp.completed, disp.status, disp.extra.dispatches], [1000, 1000, 'completed', 1]);
    assert.equal(s.status, 'completed');
    assert.deepEqual(s.warnings, []);
  });

  test('partial production with a Production Plan past its end → delayed (days counted), the rest pending; partial and multiple dispatches; repair', async () => {
    const o = await asA(() => order({ M: 5000, L: 5000 }, day(30)));
    await asA(async () => {
      await o.entry(sewing, 2, 2500, 2500); await o.entry(sewing, 1, 2250, 2250); // 4500 received
      await o.entry(sewing, 2, 50, 50, { repair: true }); // 100 sent back for repair → not done
      await o.packed(100, 100, 15, true); // 3000 shipped
      await o.packed(100, 100, 20, true); // 4000 shipped — a second dispatch
      await o.packed(10, 10, 5, false); // 100 packed, not shipped
      await plans.save(o.id, [{ processId: sewing, start: day(-15), end: day(-4), quantity: 10000 }, { processId: finishing, start: day(1), end: day(8) }], String(USER));
    });
    const s = await asA(() => tracking.detail(o.id));
    const sew = stageOf(s, `process:${sewing}`);
    assert.deepEqual([sew.planned, sew.completed, sew.remaining, sew.percent, sew.status, sew.delayDays, sew.plannedSource], [10000, 4400, 5600, 44, 'delayed', 4, 'plan']);
    assert.deepEqual([sew.extra.received, sew.extra.returned], [4500, 100]);
    assert.deepEqual(sew.plan, { start: day(-15), end: day(-4), quantity: 10000 });
    const fin = stageOf(s, `process:${finishing}`);
    assert.deepEqual([fin.status, fin.plannedSource, fin.planned], ['pending', 'order', 10000], 'a future plan is not late; no plan quantity → the order quantity');
    const pack = stageOf(s, 'packing');
    assert.equal(pack.completed, 7100, 'all packing lists');
    const disp = stageOf(s, 'dispatch');
    assert.deepEqual([disp.completed, disp.remaining, disp.percent, disp.status, disp.extra.dispatches], [7000, 3000, 70, 'in-progress', 2], 'two dispatches, not the whole order');
    assert.equal(s.status, 'delayed');
    const tx: any = await asA(() => tracking.stageTransactions(o.id, `process:${sewing}`));
    assert.deepEqual(tx.rows.map((r: any) => [r.movement, r.quantity]), [['Sent', 5000], ['Received', 4500], ['Sent (Repair)', 100]]);
    const d: any = await asA(() => tracking.dispatch({ orderNo: o.no }));
    assert.equal(d.rows.length, 1);
    assert.deepEqual(d.rows[0].dispatches.map((x: any) => x.quantity), [3000, 4000]);
    assert.deepEqual([d.rows[0].dispatchedQty, d.rows[0].remainingQty, d.rows[0].packedQty], [7000, 3000, 7100]);
  });

  test('dispatch target passed and not fully shipped → delayed; a future target never delays', async () => {
    const late = await asA(() => order({ M: 50, L: 50 }, day(-2)));
    const early = await asA(() => order({ M: 50, L: 50 }, day(2)));
    await asA(() => late.packed(10, 10, 2, true));
    const [l, e] = await asA(() => Promise.all([tracking.detail(late.id), tracking.detail(early.id)]));
    assert.deepEqual([stageOf(l, 'dispatch').status, stageOf(l, 'dispatch').delayDays, l.status], ['delayed', 2, 'delayed']);
    assert.deepEqual([stageOf(e, 'dispatch').status, e.status], ['pending', 'pending']);
  });

  test('an order with nothing booked and no quantities: nothing invented — no data, pending, no division by zero', async () => {
    const o = await asA(() => order(null));
    const s = await asA(() => tracking.detail(o.id));
    assert.deepEqual([s.orderQty, s.orderQtySource, s.status, s.completion], [0, 'none', 'pending', null]);
    for (const st of s.stages) assert.deepEqual([st.status, st.completed, st.percent], ['no-data', 0, null], st.name);
  });

  test('list: filters, search, status, sorting and paging agree with the orders; units never mixed in the overview', async () => {
    const o1 = await asA(() => order({ M: 10, L: 10 }, day(5)));
    const o2 = await asA(() => order({ M: 20, L: 20 }, day(6)));
    await asA(() => o2.entry(sewing, 1, 5, 5));
    const page: any = await asA(() => tracking.list({ search: RUN }, { pageSize: 2, page: 1, sort: 'quantity', dir: 'desc' }));
    assert.ok(page.total >= 2);
    assert.equal(page.rows.length, 2);
    assert.ok(page.rows[0].orderQty >= page.rows[1].orderQty, 'sorted by quantity');
    const exact: any = await asA(() => tracking.list({ orderNo: o2.no }));
    assert.deepEqual(exact.rows.map((r: any) => r.id), [o2.id]);
    const inProgress: any = await asA(() => tracking.list({ search: RUN, status: 'in-progress' }));
    assert.ok(inProgress.rows.every((r: any) => r.status === 'in-progress'));
    assert.ok(inProgress.rows.some((r: any) => r.id === o2.id));
    assert.ok(!inProgress.rows.some((r: any) => r.id === o1.id));
    const byStage: any = await asA(() => tracking.list({ search: RUN, stage: `process:${sewing}` }));
    assert.ok(byStage.rows.every((r: any) => stageOf(r, `process:${sewing}`).status !== 'no-data'));
    const dates: any = await asA(() => tracking.list({ search: RUN, deliveryDateFrom: day(6), deliveryDateTo: day(6) }));
    assert.ok(dates.rows.every((r: any) => r.deliveryDate === day(6)));
    await assert.rejects(asA(() => tracking.list({ orderDateFrom: '2026-13-40' })), /not a valid date/);
    const ov: any = await asA(() => tracking.overview({ search: RUN }));
    assert.equal(ov.kpis.totalOrders, page.total);
    assert.equal(ov.kpis.completed + ov.kpis.inProgress + ov.kpis.pending + ov.kpis.delayed, ov.kpis.totalOrders);
    for (const dpt of ov.departments) assert.ok(dpt.unit === null || typeof dpt.unit === 'string');
    assert.ok(ov.departments.filter((d: any) => d.group === 'outside').every((d: any) => d.unit !== 'Pcs'));
  });

  test('reading the tracking writes nothing', async () => {
    const o = await asA(() => order({ M: 5, L: 5 }, day(3)));
    await asA(() => o.entry(sewing, 1, 1, 1));
    const before = await fingerprint();
    await asA(async () => {
      await tracking.list({ search: RUN });
      await tracking.overview({ search: RUN });
      await tracking.detail(o.id);
      await tracking.stageTransactions(o.id, `process:${sewing}`);
      await tracking.dispatch({ search: RUN });
      await exporter.export({ search: RUN }, 'xlsx');
    });
    assert.deepEqual(await fingerprint(), before);
  });

  test('company isolation: another company sees none of these orders and gets 404 for one', async () => {
    const o = await asA(() => order({ M: 5, L: 5 }));
    const list: any = await runAsLegacyCompany(B, () => tracking.list({ search: RUN }));
    assert.equal(list.total, 0);
    await assert.rejects(runAsLegacyCompany(B, () => tracking.detail(o.id)), (e: any) => e.getStatus?.() === 404);
    await assert.rejects(runAsLegacyCompany(B, () => tracking.stageTransactions(o.id, 'dispatch')), (e: any) => e.getStatus?.() === 404);
    await assert.rejects(runAsLegacyCompany(B, () => plans.save(o.id, [{ processId: sewing, quantity: 1 }], '7')), (e: any) => e.getStatus?.() === 404);
  });

  test('Production Plan: validation, one row per process, removed rows soft-deleted', async () => {
    const o = await asA(() => order({ M: 5, L: 5 }));
    await assert.rejects(asA(() => plans.save(o.id, [{ processId: sewing, start: day(5), end: day(1) }], '7')), /on or before/);
    await assert.rejects(asA(() => plans.save(o.id, [{ processId: sewing, quantity: 1 }, { processId: sewing, quantity: 2 }], '7')), /planned twice/);
    await assert.rejects(asA(() => plans.save(o.id, [{ processId: 987654321, quantity: 1 }], '7')), /does not exist/);
    await assert.rejects(asA(() => plans.save(o.id, [{ processId: sewing, quantity: -1 }], '7')), /0 or more/);
    await assert.rejects(asA(() => plans.save(o.id, [{ processId: sewing }], '7')), /Planned Quantity or a date/);
    const saved = await asA(() => plans.save(o.id, [{ processId: sewing, start: day(1), end: day(4), quantity: 10 }, { processId: finishing, quantity: 10 }], '7'));
    assert.deepEqual(saved.rows.map((r) => [r.processId, r.start, r.end, r.quantity]).sort(), [[sewing, day(1), day(4), 10], [finishing, null, null, 10]].sort());
    const again = await asA(() => plans.save(o.id, [{ processId: sewing, start: day(2), end: day(4), quantity: 12 }], '7'));
    assert.deepEqual(again.rows.map((r) => [r.processId, r.start, r.quantity]), [[sewing, day(2), 12]]);
    const raw = await prisma.$queryRaw<any[]>`SELECT pl."ProcessId" as p, pl."IsDeleted" as d FROM "MA_WorkOrderPlan" pl JOIN "MA_WorkOrderItem" wi ON wi."RecId" = pl."WorkOrderItemId" WHERE wi."WorkOrderId" = ${o.id} ORDER BY pl."RecId"`;
    assert.deepEqual(raw.map((r) => [Number(r.p), Number(r.d)]), [[sewing, 0], [finishing, 1]], 'updated in place; the removed process soft-deleted');
  });

  test('exports: a real Excel workbook and PDF of the filtered orders', async () => {
    const o = await asA(() => order({ M: 5, L: 5 }, day(3)));
    const x = await asA(() => exporter.export({ orderNo: o.no }, 'xlsx'));
    assert.equal(x.buffer.subarray(0, 2).toString(), 'PK');
    const ExcelJS = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buffer as any);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Orders', 'Stage Details']);
    const orders = wb.getWorksheet('Orders')!;
    const rows: string[] = [];
    orders.eachRow((r) => rows.push(String(r.getCell(2).value ?? '')));
    assert.ok(rows.includes(o.no), 'the order is in the Orders sheet');
    const p = await asA(() => exporter.export({ orderNo: o.no }, 'pdf'));
    assert.equal(p.buffer.subarray(0, 4).toString(), '%PDF');
  });
});
