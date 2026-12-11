// Production Tracking Phase 2 reports — the REAL ProductionTrackingReportsService (Department-wise,
// Material Planning & Availability, Daily Production Plan vs Actual, Delayed & Pending) and their
// Excel / PDF exports, on the throwaway test database over real Order Manufacturing Entries, Production
// Plans and Packing Lists. Material availability rules are also checked against a fixed requirement
// report (building a BOM requirement is the Requirements screen's own tested job).
// Run: npm run test:production-tracking (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as ExcelJS from 'exceljs';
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
import { ProductionTrackingReportsService } from '../../src/modules/legacy-erp/production-tracking-reports.service';
import { ProductionTrackingExportService } from '../../src/modules/legacy-erp/production-tracking-export.service';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let packing: PackingListService;
let plans: ProductionPlanService;
let tracking: ProductionTrackingService;
let reports: ProductionTrackingReportsService;
let exporter: ProductionTrackingExportService;
let deps: { pf: ProcessFollowUpService; dy: DyeingFollowUpService };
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
const MINE = { search: RUN };
let sewing: number;
let finishing: number;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, new FabricYarnRecipeService(prisma, null as any, null as any), audit);
  const cutting = new CuttingCardService(prisma, workOrders, requirements, null as any, audit);
  packing = new PackingListService(prisma, cutting, workOrders);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  plans = new ProductionPlanService(prisma, workOrders);
  deps = { pf: new ProcessFollowUpService(prisma), dy: new DyeingFollowUpService(prisma) };
  const materials = new YarnRequirementReportService(prisma, requirements, planning);
  tracking = new ProductionTrackingService(prisma, workOrders, cutting, deps.pf, packing, materials, deps.dy, plans);
  reports = new ProductionTrackingReportsService(prisma, tracking, deps.pf, materials, deps.dy);
  exporter = new ProductionTrackingExportService(prisma, tracking);
  const company = await prisma.company.create({ data: { name: `Tracking Reports Co ${RUN}` } });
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
});
after(async () => { await prisma.$disconnect(); });

/** A Work Order (company 1) with Manufacturing Quantities M / L for one colour; entries go to the named factory. */
async function order(qty: { M: number; L: number } | null, deliveryDate: string | null = null) {
  const customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('C')}, ${`Reports Customer ${RUN}`}, 0) RETURNING "RecId" as id`);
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
  const factories = new Map<string, number>();
  const factoryId = async (name: string) => {
    if (!factories.has(name)) factories.set(name, await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, ${name}, 0) RETURNING "RecId" as id`));
    return factories.get(name)!;
  };
  const entry = async (processId: number, inOut: 1 | 2, m: number, l: number, opts: { repair?: boolean; date?: string; factory?: string } = {}) => {
    const pid = await one(Prisma.sql`
      INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
      VALUES (${itemId}, ${processId}, ${await factoryId(opts.factory ?? `Line A ${RUN}`)}, ${inOut}, ${opts.repair ? 1 : 0}, 1, ${opts.date ?? day(-5)}::date, 0) RETURNING "RecId" as id`);
    for (const [size, q] of [['M', m], ['L', l]] as const) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant[size]}, ${q}, 0)`;
    }
  };
  const packed = async (m: number, l: number, boxes: number, shipped: boolean) => {
    const rc = shipped ? await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "IsDeleted") VALUES (1, ${uniq('DSP')}, 120, ${day(-1)}::date, 0) RETURNING "RecId" as id`) : null;
    const pl: any = await packing.create({ workOrderId: id, ...(rc ? { inventoryReceiptId: rc } : {}) }, USER);
    await packing.saveLines(pl.id, [{ startBox: 1, endBox: boxes, color: COLOR, quantities: { M: m, L: l } } as any], USER);
  };
  return { id, no, entry, packed };
}

const TABLES = ['MA_WorkOrder', 'MA_WorkOrderItem', 'MA_WorkOrderItemVariant', 'MA_WorkOrderPlan', 'IM_PackagingList', 'IM_PackagingListItem',
  'IM_Receipt', 'IM_ReceiptItem', 'MA_WorkOrderProduction', 'MA_WorkOrderProductionVariant', 'MA_Requirement', 'AuditLog'];
const fingerprint = async () => {
  const out: Record<string, string> = {};
  for (const t of TABLES) out[t] = (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::text || ':' || COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS f FROM "${t}" x`))[0].f;
  return out;
};

let o1: Awaited<ReturnType<typeof order>>; // in progress, Sewing on two lines, plan overdue
let o2: Awaited<ReturnType<typeof order>>; // nothing done, no dispatch target
let o3: Awaited<ReturnType<typeof order>>; // complete & shipped
let o4: Awaited<ReturnType<typeof order>>; // dispatch target passed, partly sewn
let o5: Awaited<ReturnType<typeof order>>; // dispatch within 7 days, plan start passed with nothing done

describe('Production Tracking Phase 2 reports (test database)', () => {
  before(async () => {
    await asA(async () => {
      o1 = await order({ M: 500, L: 500 }, day(30));
      await o1.entry(sewing, 2, 300, 300, { date: day(-6), factory: `Line A ${RUN}` });
      await o1.entry(sewing, 1, 200, 200, { date: day(-4), factory: `Line A ${RUN}` }); // 400 received on Line A
      await o1.entry(sewing, 2, 20, 0, { date: day(-3), repair: true, factory: `Line A ${RUN}` }); // 20 sent back for repair
      await o1.entry(sewing, 2, 100, 100, { date: day(-5), factory: `Line B ${RUN}` });
      await o1.entry(sewing, 1, 50, 50, { date: day(-2), factory: `Line B ${RUN}` }); // 100 received on Line B
      await plans.save(o1.id, [{ processId: sewing, start: day(-15), end: day(-3), quantity: 1000 }], String(USER));

      o2 = await order({ M: 100, L: 100 }, null);

      o3 = await order({ M: 100, L: 100 }, day(-1));
      await o3.entry(sewing, 2, 100, 100, { date: day(-8) }); await o3.entry(sewing, 1, 100, 100, { date: day(-7) });
      await o3.entry(finishing, 2, 100, 100, { date: day(-6) }); await o3.entry(finishing, 1, 100, 100, { date: day(-5) });
      await o3.packed(20, 20, 5, true); // 200 shipped

      o4 = await order({ M: 200, L: 200 }, day(-4));
      await o4.entry(sewing, 2, 200, 200, { date: day(-10) }); await o4.entry(sewing, 1, 50, 50, { date: day(-9) });

      o5 = await order({ M: 50, L: 50 }, day(3));
      await plans.save(o5.id, [{ processId: finishing, start: day(-2), end: day(2), quantity: 100 }], String(USER));
    });
  });

  test('Department-wise: per stage totals in its own unit; a Process lists its orders and its factories from Order Manufacturing Entry', async () => {
    const r: any = await asA(() => reports.departments(MINE, `process:${sewing}`));
    const sew = r.departments.find((d: any) => d.key === `process:${sewing}`);
    // Planned: o1 its plan 1000; the others their order quantity (200, 200, 400, 100).
    // Completed = Received − Repair Sent: o1 500 − 20, o3 200, o4 100, o2 / o5 0.
    assert.deepEqual([sew.unit, sew.orders, sew.planned, sew.completed, sew.pending, sew.delayed, sew.completedOrders], ['Pcs', 5, 1900, 780, 520 + 200 + 300 + 100, 1, 1]);
    assert.equal(r.selected.key, `process:${sewing}`);
    const byOrder = Object.fromEntries(r.selected.orders.map((x: any) => [x.id, x.stage]));
    assert.deepEqual([byOrder[o1.id].planned, byOrder[o1.id].completed, byOrder[o1.id].status, byOrder[o1.id].delayDays, byOrder[o1.id].planEnd], [1000, 480, 'delayed', 3, day(-3)]);
    assert.deepEqual([byOrder[o4.id].completed, byOrder[o4.id].status], [100, 'in-progress']);
    assert.equal(r.selected.orders[0].id, o1.id, 'the most delayed order first');
    // Factories (grouped by name): Line A = o1 (600 sent, 400 received, 20 repair) + o3 (200/200) + o4 (400/100); Line B = o1 200 / 100.
    assert.equal(r.selected.workersKind, 'factory');
    const w = Object.fromEntries(r.selected.workers.map((x: any) => [x.name, [x.orders, x.sent, x.received, x.returned, x.completed]]));
    assert.deepEqual(w[`Line A ${RUN}`], [3, 1200, 700, 20, 680]);
    assert.deepEqual(w[`Line B ${RUN}`], [1, 200, 100, 0, 100]);
    assert.equal(r.selected.workers.reduce((t: number, x: any) => t + x.completed, 0), sew.completed, 'factories add up to the department');
    // Units never mixed: every department carries exactly one unit; Dispatch counts shipped pieces only (o3's 200).
    const dispatch = r.departments.find((d: any) => d.key === 'dispatch');
    assert.deepEqual([dispatch.unit, dispatch.completed, dispatch.completedOrders], ['Pcs', 200, 1]);
    // Without a chosen department the first one with orders is shown; an unknown key falls back the same way.
    const def: any = await asA(() => reports.departments(MINE, 'nope'));
    assert.equal(def.selected.key, def.departments.find((d: any) => d.orders > 0).key);
  });

  test('Daily Plan vs Actual: per day × process, Completed = Received − Repair Sent; a plan is due on its Planned End; opening before the range', async () => {
    const r: any = await asA(() => reports.daily(MINE, { from: day(-10), to: day(3) }));
    assert.equal(r.days.length, 14);
    const sew = r.processes.find((p: any) => p.id === sewing);
    const at = (p: any, d: string) => p.series.find((x: any) => x.date === d);
    assert.deepEqual([at(sew, day(-10)).sent, at(sew, day(-10)).completed], [400, 0]);
    assert.equal(at(sew, day(-9)).completed, 100);
    assert.equal(at(sew, day(-7)).completed, 200);
    assert.deepEqual([at(sew, day(-4)).received, at(sew, day(-4)).completed], [400, 400]);
    assert.deepEqual([at(sew, day(-3)).repairSent, at(sew, day(-3)).completed, at(sew, day(-3)).due], [20, -20, 1000], 'repair sent back the day the plan was due');
    assert.equal(at(sew, day(-2)).completed, 100);
    assert.deepEqual([sew.totals.sent, sew.totals.received, sew.totals.repairSent, sew.totals.completed, sew.totals.due], [600 + 200 + 200 + 400, 800, 20, 780, 1000]);
    assert.deepEqual([sew.closing.cumCompleted, sew.closing.cumDue, sew.closing.gap], [780, 1000, -220]);
    assert.equal(at(sew, day(-4)).cumDue, 0, 'nothing due before the plan end');
    assert.equal(at(sew, day(-3)).cumDue, 1000);
    // Every process of the master is listed, those without any entry or plan flagged.
    const idle = await prisma.$queryRaw<any[]>`SELECT "RecId" as id FROM "MA_Process" WHERE COALESCE("IsDeleted", 0) = 0 AND ("CompanyId" IS NULL OR "CompanyId" = 1)`;
    assert.equal(r.processes.length, idle.length, 'all master processes');
    assert.deepEqual([sew.hasEntries, r.processes.filter((p: any) => !p.hasEntries).every((p: any) => p.totals.completed === 0 && p.closing.cumDue === 0)], [true, true]);
    const fin = r.processes.find((p: any) => p.id === finishing);
    assert.deepEqual([fin.totals.completed, at(fin, day(2)).due, fin.closing.cumDue], [200, 100, 100], "o5's Finishing plan is due on day +2");
    // The plans themselves, earliest end first.
    assert.deepEqual(r.plans.map((p: any) => [p.workOrderId, p.processId, p.planned, p.completed, p.status]), [[o1.id, sewing, 1000, 480, 'delayed'], [o5.id, finishing, 100, 0, 'attention']]);
    // Starting later: what happened before the range is the opening, so the closing is unchanged.
    const later: any = await asA(() => reports.daily(MINE, { from: day(-6), to: day(3) }));
    const sew2 = later.processes.find((p: any) => p.id === sewing);
    assert.deepEqual([sew2.opening.completed, sew2.totals.completed, sew2.closing.cumCompleted], [300, 480, 780]);
    // Range checks.
    await assert.rejects(asA(() => reports.daily(MINE, { from: day(2), to: day(1) })), /on or before/);
    await assert.rejects(asA(() => reports.daily(MINE, { from: day(-100), to: day(0) })), /at most 92 days/);
    await assert.rejects(asA(() => reports.daily(MINE, { from: '2026-02-30', to: day(0) })), /not a valid date/);
  });

  test('Delayed & Pending: every not-completed order with an issue, the most late first; a completed order never listed', async () => {
    const r: any = await asA(() => reports.delayed(MINE));
    assert.deepEqual(r.rows.map((x: any) => x.id), [o4.id, o1.id, o5.id, o2.id]);
    assert.ok(!r.rows.some((x: any) => x.id === o3.id), 'o3 is completed (dispatched)');
    const kinds = (id: number) => r.rows.find((x: any) => x.id === id).issues.map((i: any) => i.kind).sort();
    assert.deepEqual(kinds(o1.id), ['stage-delayed']);
    assert.deepEqual(kinds(o2.id), ['no-target', 'nothing-started']);
    assert.deepEqual(kinds(o4.id), ['dispatch-overdue']);
    assert.deepEqual(kinds(o5.id), ['near-deadline', 'not-started', 'nothing-started']);
    const r1 = r.rows.find((x: any) => x.id === o1.id);
    assert.deepEqual([r1.issues[0].stageKey, r1.issues[0].delayDays, r1.issues[0].planEnd, r1.maxDelayDays], [`process:${sewing}`, 3, day(-3), 3]);
    const r4 = r.rows.find((x: any) => x.id === o4.id);
    assert.deepEqual([r4.daysToDelivery, r4.maxDelayDays, r4.dispatched], [-4, 4, 0]);
    assert.equal(r.rows.find((x: any) => x.id === o5.id).daysToDelivery, 3);
    assert.deepEqual(r.counts, { 'stage-delayed': 1, 'dispatch-overdue': 1, 'not-started': 1, 'near-deadline': 1, 'nothing-started': 2, 'no-target': 1 });
    const only: any = await asA(() => reports.delayed(MINE, 'nothing-started'));
    assert.deepEqual([only.total, only.rows.map((x: any) => x.id)], [4, [o5.id, o2.id]]);
  });

  test('Material Planning & Availability: per order × material and unit; Available / On Order / Short; units never added together', async () => {
    const rows = (id: number, material: string) => (id === o1.id && material === 'yarn' ? [
      { inventoryId: 1, code: 'YA', name: 'Yarn A', unit: 'KG', requirement: 60, purchaseOrdered: 100, received: 40, materialColor: 'NAVY' },
      { inventoryId: 1, code: 'YA', name: 'Yarn A', unit: 'KG', requirement: 40, purchaseOrdered: null, received: null, materialColor: 'RED' },
      { inventoryId: 2, code: 'YB', name: 'Yarn B', unit: 'BAG', requirement: 10, purchaseOrdered: 4, received: 4 },
      { inventoryId: 3, code: 'YC', name: 'Yarn C', unit: 'KG', requirement: 5, purchaseOrdered: 5, received: 6 },
    ] : id === o2.id && material === 'fabric' ? [{ inventoryId: 9, code: 'FB', name: 'Fleece', unit: 'YARD', requirement: 30, purchaseOrdered: null, received: null }]
      : id === o2.id && material === 'trim' ? [{ inventoryId: 12, code: 'TH', name: 'Thread', unit: 'CONE', requirement: 8, purchaseOrdered: 8, received: 8 }] : []);
    const fake = { build: async (sel: { workOrderIds: number[] }, material: string) => ({ workOrders: sel.workOrderIds.map((id) => ({ workOrderId: id, source: 'saved', rows: rows(id, material) })) }) };
    const svc = new ProductionTrackingReportsService(prisma, tracking, deps.pf, fake as any, deps.dy);
    const r: any = await asA(() => svc.materials(MINE));
    const line = (code: string) => r.lines.find((l: any) => l.code === code);
    assert.deepEqual(['required', 'ordered', 'received', 'toReceive', 'notOrdered', 'onOrder', 'availability', 'colors'].map((k) => line('YA')[k]), [100, 100, 40, 60, 0, 60, 'on-order', 'NAVY, RED']);
    assert.deepEqual(['required', 'ordered', 'received', 'toReceive', 'notOrdered', 'availability'].map((k) => line('YB')[k]), [10, 4, 4, 6, 6, 'short']);
    assert.deepEqual(['toReceive', 'availability'].map((k) => line('YC')[k]), [0, 'available']);
    assert.deepEqual(['ordered', 'received', 'notOrdered', 'availability', 'workOrderId'].map((k) => line('FB')[k]), [0, 0, 30, 'short', o2.id]);
    assert.deepEqual(['material', 'required', 'received', 'availability', 'workOrderId'].map((k) => line('TH')[k]), ['trim', 8, 8, 'available', o2.id], 'Trim is part of Material Planning');
    assert.deepEqual(r.lines.map((l: any) => l.availability), ['short', 'short', 'on-order', 'available', 'available'], 'shortages first');
    assert.deepEqual(r.summary.yarn, [{ unit: "BAG", required: 10, received: 4, ordered: 4, notOrdered: 6 }, { unit: "KG", required: 105, received: 46, ordered: 105, notOrdered: 0 }]);
    assert.deepEqual(r.summary.fabric, [{ unit: 'YARD', required: 30, received: 0, ordered: 0, notOrdered: 30 }]);
    assert.deepEqual(r.summary.trim, [{ unit: 'CONE', required: 8, received: 8, ordered: 8, notOrdered: 0 }]);
    assert.deepEqual([r.summary.orders, r.summary.lines, r.summary.available, r.summary.onOrder, r.summary.short], [2, 5, 2, 1, 2]);
    assert.deepEqual((await asA(() => svc.materials(MINE, 'trim')) as any).lines.map((l: any) => l.code), ['TH']);
    assert.ok(!r.lines.some((l: any) => l.material === 'yarn' && l.unit === 'YARD'));
    const fabricOnly: any = await asA(() => svc.materials(MINE, 'fabric'));
    assert.deepEqual(fabricOnly.lines.map((l: any) => l.code), ['FB']);
    // The real requirement report on orders with no BOM: nothing invented.
    const real: any = await asA(() => reports.materials(MINE));
    assert.deepEqual([real.lines.length, real.summary.yarn, real.summary.fabric, real.summary.trim], [0, [], [], []]);
  });

  test('Material Planning: Available Stock = the item\'s Stock on Hand (Inventory Card), in the line\'s unit when the item converts it', async () => {
    const unit = (name: string) => one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode","UnitName","IsDeleted") VALUES (${`${name}-${RUN}`.slice(0, 20)}, ${name}, 0) RETURNING "RecId" AS id`);
    const kg = await unit('KG'), bag = await unit('BAG');
    const item = (code: string) => one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId","InventoryCode","InventoryName","AccessCode","IsDeleted") VALUES (1, ${`${code}-${RUN}`}, ${code}, 'YARN', 0) RETURNING "RecId" AS id`);
    const stocked = await item('STK'), empty = await item('EMP');
    for (const id of [stocked, empty]) {
      await prisma.$executeRaw`INSERT INTO "IM_ItemUnitItemSize" ("InventoryId","UnitItemId","UnitFactor","UnitDivisor","IsMainUnit","IsDeleted") VALUES (${id}, ${kg}, 1, 1, 1, 0), (${id}, ${bag}, 1, 50, 0, 0)`;
    }
    // 500 KG received (Purchase Receipt), 100 KG returned (Purchase Return) → 400 KG on hand.
    const rec = (type: number) => one(Prisma.sql`INSERT INTO "IM_Receipt" ("ReceiptType","ReceiptNo","ReceiptDate","CompanyId","WorkplaceId","IsDeleted") VALUES (${type}, ${`R-${RUN}-${type}`}, '2026-12-01'::date, 1, 1, 0) RETURNING "RecId" AS id`);
    for (const [type, qty] of [[2, 500], [122, 100]] as const) {
      await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId","ReceiptType","InventoryId","UnitId","Quantity","IsDeleted") VALUES (${await rec(type)}, ${type}, ${stocked}, ${kg}, ${qty}, 0)`;
    }
    const rows = (id: number) => (id === o1.id ? [
      { inventoryId: stocked, code: 'S-KG', name: 'Stocked', unit: 'KG', requirement: 600, purchaseOrdered: 0, received: 0 },
      { inventoryId: stocked, code: 'S-BAG', name: 'Stocked', unit: 'BAG', requirement: 20, purchaseOrdered: 0, received: 0 },
      { inventoryId: stocked, code: 'S-CONE', name: 'Stocked', unit: 'CONE', requirement: 3, purchaseOrdered: 0, received: 0 },
      { inventoryId: empty, code: 'E-KG', name: 'Empty', unit: 'KG', requirement: 5, purchaseOrdered: 0, received: 0 },
      { inventoryId: null, code: 'N', name: 'No item', unit: 'KG', requirement: 5, purchaseOrdered: 0, received: 0 },
    ] : id === o2.id ? [{ inventoryId: stocked, code: 'S-KG', name: 'Stocked', unit: 'KG', requirement: 50, purchaseOrdered: 0, received: 0 }] : []);
    const fake = { build: async (sel: { workOrderIds: number[] }) => ({ workOrders: sel.workOrderIds.map((id) => ({ workOrderId: id, source: 'saved', rows: rows(id) })) }) };
    const svc = new ProductionTrackingReportsService(prisma, tracking, deps.pf, fake as any, deps.dy);
    const r: any = await asA(() => svc.materials(MINE, 'yarn'));
    const stockOf = (code: string, wo = o1.id) => { const l = r.lines.find((x: any) => x.code === code && x.workOrderId === wo); return [l.stock, l.stockUnit]; };
    assert.deepEqual(stockOf('S-KG'), [400, 'KG'], 'Stock on Hand in the Base Unit');
    assert.deepEqual(stockOf('S-BAG'), [8, 'BAG'], '400 KG ÷ 50 = 8 BAG, through the unit tab');
    assert.deepEqual(stockOf('S-CONE'), [400, 'KG'], 'no conversion to CONE: the Base Unit figure, with its unit named');
    assert.deepEqual(stockOf('E-KG'), [0, 'KG']);
    assert.deepEqual(stockOf('N'), [null, null], 'no item id: no stock');
    assert.deepEqual(stockOf('S-KG', o2.id), [400, 'KG'], 'warehouse stock, the same figure on every order');
    const item1 = r.items.find((t: any) => t.code === 'S-KG');
    assert.deepEqual([item1.orders, item1.required, item1.stock, item1.stockUnit], [2, 650, 400, 'KG'], 'By Material: stock once, not added per order');
    // Company isolation: the stock is company A's receipts only — company B has none of it.
    const lineB = { inventoryId: stocked, unit: 'KG' } as any;
    await runAsLegacyCompany(B, () => (svc as any).attachStock([lineB]));
    assert.deepEqual([lineB.stock, lineB.stockUnit], [0, 'KG'], 'B has no stock of A\'s receipts');
  });

  test('process sequence: the linked PLM Process Card code (numbers as numbers), then processes without a card by their own code', async () => {
    const proc = async (code: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${code}, ${`Seq ${code}`}, 0) RETURNING "RecId" as id`);
    const x = await proc(`ZZ${RUN}`.slice(0, 20)), y = await proc(`AA${RUN}`.slice(0, 20)), z = await proc(`AB${RUN}`.slice(0, 20));
    const base = String(Date.now() % 1e7);
    // As text "…10" sorts before "…9"; as numbers 9 comes first — so x (card …9) must come before y (card …10).
    await prisma.processCard.create({ data: { name: `Seq X ${RUN}`, code: `${base}9`, legacyProcessId: x } });
    await prisma.processCard.create({ data: { name: `Seq Y ${RUN}`, code: `${base}10`, legacyProcessId: y } });
    await prisma.processCard.create({ data: { name: `Seq Off ${RUN}`, code: `${base}1`, legacyProcessId: z, isActive: false } }); // inactive card: ignored
    const ids = (await asA(() => tracking.processMaster())).map((p) => p.id);
    assert.ok(ids.indexOf(x) < ids.indexOf(y), 'card …9 before card …10');
    assert.ok(ids.indexOf(y) < ids.indexOf(z), 'a process without an active card comes after every carded one');
    const master = await asA(() => tracking.processMaster());
    assert.equal(master.find((p) => p.id === x)!.sequenceCode, `${base}9`);
    assert.equal(master.find((p) => p.id === z)!.sequenceCode, null);
    // The order snapshots and the reports follow the same sequence.
    const snap: any = await asA(() => tracking.detail(o1.id));
    const keys = snap.stages.filter((s: any) => s.group === 'process').map((s: any) => Number(s.key.split(':')[1]));
    assert.ok(keys.indexOf(x) < keys.indexOf(y) && keys.indexOf(y) < keys.indexOf(z));
  });

  test('company isolation: another company sees none of these orders in any report', async () => {
    const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);
    const dep: any = await asB(() => reports.departments(MINE));
    assert.deepEqual([dep.departments.length, dep.selected], [0, null]);
    assert.equal((await asB(() => reports.delayed(MINE)) as any).total, 0);
    assert.equal((await asB(() => reports.materials(MINE)) as any).lines.length, 0);
    const d: any = await asB(() => reports.daily(MINE, { from: day(-10), to: day(0) }));
    assert.deepEqual([d.orders, d.plans.length, d.processes.filter((p: any) => p.hasEntries || p.totals.completed || p.closing.cumCompleted).length], [0, 0, 0], 'processes listed, none with entries');
  });

  test('reading the reports writes nothing', async () => {
    const before = await fingerprint();
    await asA(async () => {
      await reports.departments(MINE, `process:${sewing}`); await reports.daily(MINE, { from: day(-10), to: day(3) });
      await reports.delayed(MINE); await reports.materials(MINE);
    });
    assert.deepEqual(await fingerprint(), before);
  });

  test('Excel and PDF of every report: the screen data, the expected sheets', async () => {
    const data: Record<string, any> = await asA(async () => ({
      departments: await reports.departments(MINE, `process:${sewing}`), materials: await reports.materials(MINE),
      daily: await reports.daily(MINE, { from: day(-10), to: day(3) }), delayed: await reports.delayed(MINE),
    }));
    const sheets: Record<string, string[]> = { departments: ['Departments', 'Orders', 'Factories'], materials: ['By Order', 'By Material'], daily: ['Daily', 'Totals', 'Plans'], delayed: ['Orders'] };
    for (const report of ['departments', 'materials', 'daily', 'delayed'] as const) {
      const x = await asA(() => exporter.exportReport(report, data[report], MINE, 'xlsx'));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(x.buffer as any);
      assert.deepEqual(wb.worksheets.map((w) => w.name), sheets[report], report);
      assert.match(x.fileName, new RegExp(`^production-tracking-${report}-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
      const p = await asA(() => exporter.exportReport(report, data[report], MINE, 'pdf'));
      assert.equal(p.buffer.subarray(0, 4).toString(), '%PDF', report);
    }
    // The Delayed sheet: one row per listed order, issues spelled out.
    const x = await asA(() => exporter.exportReport('delayed', data.delayed, MINE, 'xlsx'));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buffer as any);
    const ws = wb.getWorksheet('Orders')!;
    const body = ws.getRows(7, ws.rowCount - 6)!.map((row) => row.getCell(1).value);
    assert.deepEqual(body, [o4.no, o1.no, o5.no, o2.no]);
    assert.match(String(ws.getRow(7).getCell(12).value), /Dispatch target passed: Dispatch \(4 d\)/);
  });
});
