// Order Summary — the REAL WorkOrderSummaryService (and every service it reuses) on the throwaway test
// database, run through the standard "Order Summary" report exactly as the report view runs it
// (ReportBuilderService.create → run). Seeds one Work Order with real transactions of every kind the
// summary reads — Manufacturing Quantities (with decimals), Extra Cutting %, a Trim BOM line, a shipped
// and an unshipped Packing List, Order Manufacturing OUT / IN entries, Outside Process sent / received /
// return receipts — and checks the figures, that opening it writes nothing, and company isolation.
// Run: npm run test:order-summary (prepares the throwaway database first).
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
import { FabricPlanningService } from '../../src/modules/legacy-erp/fabric-planning.service';
import { YarnRequirementReportService } from '../../src/modules/legacy-erp/yarn-requirement-report.service';
import { ProcessFollowUpService } from '../../src/modules/legacy-erp/process-follow-up.service';
import { DyeingFollowUpService } from '../../src/modules/legacy-erp/dyeing-follow-up.service';
import { WorkOrderSummaryService } from '../../src/modules/legacy-erp/work-order-summary.service';
import { ReportBuilderService } from '../../src/modules/reports/report-builder.service';
import { standardLegacyReportInputs } from '../../src/modules/reports/standard-legacy-reports';
import { ORDER_SUMMARY_REPORT_NAME, ORDER_SUMMARY_SECTION_COLUMNS } from '../../src/modules/reports/work-order-summary.report';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let summary: WorkOrderSummaryService;
let workOrders: WorkOrderService;
let packing: PackingListService;
let reports: ReportBuilderService;
let companyId: string;
let reportId: string;
let filterId: string;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const user = () => ({ id: 'order-summary-test', companyId });

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, null as any, audit);
  const cutting = new CuttingCardService(prisma, workOrders, requirements, null as any, audit);
  packing = new PackingListService(prisma, cutting, workOrders);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  summary = new WorkOrderSummaryService(
    workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), planning, requirements,
    new LegacyMasterLookupService(prisma, null as any),
  );
  // ReportBuilderService's optional builders, in order: orderForm, gatePass, yarnReport, dyeing,
  // processFollowUp, orderManufacturing, costing, packingListReport, orderSummary.
  reports = new ReportBuilderService(prisma, { recordSafe: async () => undefined } as any, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, summary);
  const company = await prisma.company.create({ data: { name: `Order Summary Co ${RUN}` } });
  companyId = company.id;
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${companyId}-b`, legacyCompanyId: bId, workplaceId: bWp };
  // The standard report, created exactly as the installer / Manage Reports creates it.
  const input = standardLegacyReportInputs().find((r) => r.name === ORDER_SUMMARY_REPORT_NAME)!;
  const created: any = await reports.create('legacy-erp', input, user());
  reportId = created.id;
  filterId = (created.filters as any[])[0].id;
});
after(async () => { await prisma.$disconnect(); });

const COLOR = 'MIXED GRAY 1';
/** One Work Order (company 1) with real transactions of every kind the summary reads. */
async function world() {
  const customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('C')}, 'Summary Customer', 0) RETURNING "RecId" as id`);
  const factoryA = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory A', 0) RETURNING "RecId" as id`);
  const factoryB = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory B', 0) RETURNING "RecId" as id`);
  const no = uniq('W/O');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "CurrentAccountId", "Quantity2", "IsDeleted")
    VALUES (1, ${no}, ${customer}, 5, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const variant: Record<string, number> = {};
  for (const [i, [size, qty]] of ([['M', 1000], ['L', 1000.5]] as const).entries()) {
    variant[size] = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`${COLOR}‖${size}`}, ${qty}, ${i + 1}, 0) RETURNING "RecId" as id`);
  }
  // Trim BOM (the Work Order's own; no colour = applies to every production colour).
  const thread = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('TRM')}, 'SEWING THREAD', 'TRIM', 0) RETURNING "RecId" as id`);
  await workOrders.upsertBom(id, 'trim', [{ inventoryId: thread, variant1: 'THREAD', quantity: 0.1, wastage: 10 }], USER);
  // Packing: one SHIPPED list (linked to an Inventory Receipt) and one not shipped.
  const shipRc = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "IsDeleted") VALUES (1, ${uniq('R')}, 120, 0) RETURNING "RecId" as id`);
  const shippedPl: any = await packing.create({ workOrderId: id, inventoryReceiptId: shipRc }, USER);
  await packing.saveLines(shippedPl.id, [{ startBox: 1, endBox: 10, color: COLOR, quantities: { M: 100, L: 109 } } as any], USER); // 10 × 209 = 2090
  const openPl: any = await packing.create({ workOrderId: id }, USER);
  await packing.saveLines(openPl.id, [{ startBox: 1, endBox: 1, color: COLOR, quantities: { M: 50 } } as any], USER);
  // Order Manufacturing Entry: Sewing out/in at two factories, Finishing out/in.
  const process = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  const sewing = await process('Sewing');
  const finishing = await process('Finishing');
  const entry = async (processId: number, factory: number, inOut: number, qtyM: number, qtyL: number) => {
    const pid = await one(Prisma.sql`
      INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
      VALUES (${itemId}, ${processId}, ${factory}, ${inOut}, 0, 1, now(), 0) RETURNING "RecId" as id`);
    for (const [size, q] of [['M', qtyM], ['L', qtyL]] as const) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant[size]}, ${q}, 0)`;
    }
  };
  await entry(sewing, factoryA, 2, 500, 500); await entry(sewing, factoryA, 1, 500, 500);
  await entry(sewing, factoryB, 2, 560, 560); await entry(sewing, factoryB, 1, 560, 560);
  await entry(finishing, factoryA, 2, 1060, 1060); await entry(finishing, factoryA, 1, 1045, 1045);
  // Outside Process: Knitting sent 1069.57 / received 5321; Dyeing received 993.30 and a 10.5 return.
  const subType = async (name: string) => one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  const knitting = await subType('Knitting');
  const dyeing = await subType('Dyeing');
  const yarn = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('YRN')}, '30/1 MELLANGE', 'YARN', 0) RETURNING "RecId" as id`);
  const subReceipt = async (type: number, typeId: number, qty: number) => {
    const rid = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "SubcontractTypeId", "CurrentAccountId", "ReceiptDate", "IsDeleted") VALUES (1, ${uniq('OP')}, ${type}, ${typeId}, ${factoryA}, now(), 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "InventoryId", "Quantity", "WorkOrderReceiptItemId", "IsDeleted") VALUES (${rid}, ${yarn}, ${qty}, ${itemId}, 0)`;
  };
  await subReceipt(134, knitting, 1069.57);
  await subReceipt(11, knitting, 5321);
  await subReceipt(11, dyeing, 993.3);
  await subReceipt(133, dyeing, 10.5);
  return { id, no, knitting: `Knitting ${RUN}`, dyeing: `Dyeing ${RUN}`, sewing: `Sewing ${RUN}`, finishing: `Finishing ${RUN}` };
}

/** Everything a summary could conceivably write to, as a content fingerprint. */
const TABLES = ['MA_WorkOrder', 'MA_WorkOrderItem', 'MA_WorkOrderItemVariant', 'MA_Recipe', 'MA_RecipeItem', 'MA_Requirement',
  'IM_PackagingList', 'IM_PackagingListItem', 'PackingListItemSize', 'IM_Receipt', 'IM_ReceiptItem',
  'MA_WorkOrderProduction', 'MA_WorkOrderProductionVariant', 'WorkOrderBomBaseline', 'AuditLog', 'ReportDefinition'];
const fingerprint = async () => {
  const out: Record<string, string> = {};
  for (const t of TABLES) out[t] = (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::text || ':' || COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS f FROM "${t}" x`))[0].f;
  return out;
};
const section = (r: any, key: string) => r.sections.find((s: any) => s.key === key);

describe('Order Summary on real data (test database)', () => {
  test('the standard report run for one Work Order: every figure from its real transactions', async () => {
    const w = await asA(() => world());
    const r: any = await asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: String(w.id) } }, user()));
    assert.deepEqual(r.appliedFilters, [`Work Order ${w.no}`], 'the exact Work Order asked for');

    const header = section(r, 'section.header');
    const field = (k: string) => header.rows.find((x: any) => x.key === k)?.value;
    assert.equal(field('workOrderNo'), w.no);
    assert.equal(field('customer'), 'Summary Customer');
    assert.equal(field('extraCuttingPercent'), 5);

    // Production: Order 2000.5 (decimal), Will be Cut = Order + 5% per size rounded up (1050 + 1051), Cut 0.
    const prod = section(r, 'section.production');
    assert.deepEqual(prod.rows.map((x: any) => [x.color, x.orderQty, x.willBeCutQty, x.cutQty, x.balance]), [[COLOR, 2000.5, 2101, 0, 2101]]);

    // Manufacturing: Sewing at two factories added together (2120 / 2120 → 0); Finishing 2120 / 2090 → 30.
    const mfg = section(r, 'section.manufacturing');
    const lines = mfg.rows.map((x: any) => [x.process, x.color, x.sent, x.received, x.returned, x.balance]);
    assert.deepEqual(lines, [
      [w.finishing, COLOR, 2120, 2090, 0, 30], ['', 'Total', 2120, 2090, 0, 30],
      [w.sewing, COLOR, 2120, 2120, 0, 0], ['', 'Total', 2120, 2120, 0, 0],
    ]);

    // Shipment: only the SHIPPED packing list counts (2090, not 2140); % = 2090 ÷ 2000.5.
    const ship = section(r, 'section.shipment');
    assert.deepEqual(ship.rows.map((x: any) => [x.color, x.orderQty, x.shippedQty, x.balance, x.shipmentPct]), [[COLOR, 2000.5, 2090, -89.5, 104.47]]);
    assert.deepEqual((ship.rows[0] as any).__cellFills, { balance: '#FDE2E2' }, 'negative balance tinted, value unchanged');

    // Trim: the Work Order's own BOM, calculated (not saved): 0.1 × 1.10 × 2101 = 231.11 required, nothing ordered/received.
    const trim = section(r, 'section.trim');
    assert.equal(trim.rows.length, 1);
    assert.deepEqual([trim.rows[0].name, trim.rows[0].ordered, trim.rows[0].received], ['SEWING THREAD', 0, 0]);
    assert.equal(trim.rows[0].balance, trim.rows[0].required);
    assert.ok(trim.rows[0].required > 0);
    assert.match(trim.note, /not saved on the Requirements screen yet/);
    assert.deepEqual(section(r, 'section.fabric').rows, [], 'no Fabric BOM → empty (no Style Card linked)');
    assert.ok(section(r, 'section.fabric').emptyText);

    // Subcontracting: Knitting 1069.57 / 5321 → −4251.43; Dyeing 0 / 993.30 / return 10.5 → −1003.8.
    const sub = section(r, 'section.subcontracting');
    const byProcess = Object.fromEntries(sub.rows.map((x: any) => [x.process, [x.sent, x.received, x.returned, x.balance]]));
    assert.deepEqual(byProcess[w.knitting], [1069.57, 5321, 0, -4251.43]);
    assert.deepEqual(byProcess[w.dyeing], [0, 993.3, 10.5, -1003.8]);
  });

  test('opening (and re-opening) the summary writes nothing', async () => {
    const w = await asA(() => world());
    const before = await fingerprint();
    await asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: String(w.id) } }, user()));
    await asA(() => summary.build(w.id));
    assert.deepEqual(await fingerprint(), before);
  });

  test('another company\'s user cannot open it (company isolation), and an unknown / invalid id is refused', async () => {
    const w = await asA(() => world());
    await assert.rejects(runAsLegacyCompany(B, () => summary.build(w.id)), (e: any) => e.getStatus?.() === 404);
    await assert.rejects(runAsLegacyCompany(B, () => reports.run('legacy-erp', reportId, { [filterId]: { value: String(w.id) } }, user())), /not found/);
    await assert.rejects(asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: '0' } }, user())), /valid Work Order/);
  });

  test('a Work Order with no transactions: empty sections, no invented figures', async () => {
    const id = await asA(() => one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "IsDeleted") VALUES (1, ${uniq('W/O')}, 0) RETURNING "RecId" as id`));
    const d = await asA(() => summary.build(id));
    assert.deepEqual([d.production.colors, d.manufacturing.processes, d.shipment.colors, d.yarn.rows, d.fabric.rows, d.trim.rows], [[], [], [], [], [], []]);
    // Subcontracting: only the ACTIVE master processes, every figure 0 — nothing invented.
    const active = ((await asA(() => new LegacyMasterLookupService(prisma, null as any).listManaged('subcontract-type'))) as any[])
      .filter((m) => Number(m.active) === 1).map((m) => String(m.name).trim()).filter(Boolean);
    assert.deepEqual(d.subcontracting.processes.map((p) => [p.process, p.unit, p.sent, p.received, p.netReceived, p.returned, p.balance]),
      active.map((n) => [n, null, 0, 0, 0, 0, 0]));
  });
});

// ── Subcontracting: EVERY process with Outside Process receipts for the Work Order — nothing hardcoded ──
describe('Order Summary — subcontracting covers every process (test database)', () => {
  test('Printing, Washing, Embroidery, General and an untyped line all appear with their own figures; other Work Orders and companies never do', async () => {
    const w = await asA(() => world()); // already has Knitting and Dyeing receipts
    const other = await asA(() => world()); // another Work Order: its receipts must not appear here
    const itemOf = async (woId: number) => Number((await prisma.$queryRaw<any[]>`SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${woId} AND "IsDeleted" = 0 ORDER BY "RecId" LIMIT 1`)[0].RecId);
    const item = await itemOf(w.id);
    const otherItem = await itemOf(other.id);
    const fabric = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('FAB')}, 'L.S FLEECE', 'FABRIC', 0) RETURNING "RecId" as id`);
    const pcs = await one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "IsDeleted") VALUES (${uniq('PCS').slice(0, 20)}, 0) RETURNING "RecId" as id`).catch(() => null);
    const type = (name: string) => one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
    const receipt = async (company: number, rtype: number, typeId: number | null, workOrderItem: number, qty: number, gross: number | null = null, unitId: number | null = null) => {
      const rid = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "SubcontractTypeId", "ReceiptDate", "IsDeleted") VALUES (${company}, ${uniq('OP')}, ${rtype}, ${typeId}, now(), 0) RETURNING "RecId" as id`);
      await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "InventoryId", "Quantity", "GrossQuantity", "UnitId", "WorkOrderReceiptItemId", "IsDeleted") VALUES (${rid}, ${fabric}, ${qty}, ${gross}, ${unitId}, ${workOrderItem}, 0)`;
    };
    const printing = await type('Printing'), washing = await type('Washing'), embroidery = await type('Embroidery'), general = await type('General');
    await receipt(1, 134, printing, item, 2000);            // Printing: sent 2000
    await receipt(1, 11, printing, item, 1980, 1990);       // received net 1980 / gross 1990 (Received = gross, as Dyeing Follow-up)
    await receipt(1, 133, printing, item, 5);               // sent return 5
    await receipt(1, 134, washing, item, 1500.25);          // Washing: sent only, decimals
    await receipt(1, 11, embroidery, item, 300, null, pcs); // Embroidery: received only, in its own unit
    await receipt(1, 134, general, item, 10);
    await receipt(1, 11, general, item, 10);                // General: fully received → 0
    await receipt(1, 134, null, item, 7);                   // no process on the receipt
    await receipt(1, 134, printing, otherItem, 999);        // ANOTHER Work Order's Printing — must not appear
    await receipt(B.legacyCompanyId, 134, washing, item, 888); // ANOTHER company's receipt on this item — must not appear

    const before = await fingerprint();
    const r: any = await asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: String(w.id) } }, user()));
    assert.deepEqual(await fingerprint(), before, 'opening it writes nothing');

    const rows = section(r, 'section.subcontracting').rows.map((x: any) => [x.process, x.sent, x.received, x.returned, x.balance]);
    const by = Object.fromEntries(rows.map((x: any[]) => [x[0], x.slice(1)]));
    assert.deepEqual(by[`Printing ${RUN}`], [2000, 1990, 5, 5], 'Balance = Sent − Received − Return');
    assert.deepEqual(by[`Washing ${RUN}`], [1500.25, 0, 0, 1500.25]);
    assert.deepEqual(by[`Embroidery ${RUN}`], [0, 300, 0, -300]);
    assert.deepEqual(by[`General ${RUN}`], [10, 10, 0, 0]);
    assert.deepEqual(by['No process'], [7, 0, 0, 7], 'a receipt without a process is shown, not dropped');
    assert.deepEqual(by[w.knitting], [1069.57, 5321, 0, -4251.43], 'existing processes unchanged');
    assert.deepEqual(by[w.dyeing], [0, 993.3, 10.5, -1003.8]);
    // Besides this Work Order's processes, only ACTIVE master processes it has no receipts for — as zeros.
    const active = new Set(((await asA(() => new LegacyMasterLookupService(prisma, null as any).listManaged('subcontract-type'))) as any[]).filter((m) => Number(m.active) === 1).map((m) => String(m.name).trim().toLowerCase()));
    const own = [`Printing ${RUN}`, `Washing ${RUN}`, `Embroidery ${RUN}`, `General ${RUN}`, 'No process', w.knitting, w.dyeing];
    for (const x of rows) if (!own.includes(x[0])) assert.ok(active.has(String(x[0]).toLowerCase()) && x.slice(1).every((v: number) => v === 0), `unexpected row ${JSON.stringify(x)}`);
    assert.equal(rows.filter((x: any[]) => own.includes(x[0])).length, 7, 'every process of this Work Order, once each — no other order or company');
    assert.ok(!JSON.stringify(rows).includes('999') && !JSON.stringify(rows).includes('888'));

    // The other sections are exactly what they were.
    assert.deepEqual(section(r, 'section.shipment').rows.map((x: any) => [x.color, x.shippedQty]), [[COLOR, 2090]]);
    assert.equal(section(r, 'section.manufacturing').rows.length, 4);
    assert.deepEqual(section(r, 'section.production').rows.map((x: any) => x.orderQty), [2000.5]);
  });

  test('all five ACTIVE master processes are listed — zeros where this Work Order has no receipts; an inactive one is not; real figures unchanged', async () => {
    const w = await asA(() => world());
    const other = await asA(() => world());
    const itemOf = async (woId: number) => Number((await prisma.$queryRaw<any[]>`SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${woId} AND "IsDeleted" = 0 ORDER BY "RecId" LIMIT 1`)[0].RecId);
    const item = await itemOf(w.id);
    const otherItem = await itemOf(other.id);
    const fabric = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('FAB')}, 'L.S FLEECE', 'FABRIC', 0) RETURNING "RecId" as id`);
    // The dev master's five active processes (same names, this run's suffix so they are unique here).
    const names = ['Dyeing', 'General', 'knitting', 'printing', 'washing'].map((n) => `${n} ${RUN} active`);
    const activeType = (name: string, inUse: number) => one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "InUse", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);
    const ids: number[] = [];
    for (const n of names) ids.push(await activeType(n, 1));
    const inactive = await activeType(`Retired ${RUN} inactive`, 0);
    ids.push(inactive);
    const receipt = async (company: number, rtype: number, typeId: number, workOrderItem: number, qty: number) => {
      const rid = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "SubcontractTypeId", "ReceiptDate", "IsDeleted") VALUES (${company}, ${uniq('OP')}, ${rtype}, ${typeId}, now(), 0) RETURNING "RecId" as id`);
      await prisma.$executeRaw`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "InventoryId", "Quantity", "WorkOrderReceiptItemId", "IsDeleted") VALUES (${rid}, ${fabric}, ${qty}, ${workOrderItem}, 0)`;
    };
    try {
      await receipt(1, 134, ids[0], item, 14);                    // Dyeing: sent 14 (as W/O-000211)
      await receipt(1, 11, ids[2], item, 94.11);                  // knitting: received 94.11
      await receipt(1, 134, ids[3], otherItem, 50);               // ANOTHER Work Order's printing — must stay 0 here
      await receipt(B.legacyCompanyId, 134, ids[4], item, 777);   // ANOTHER company's washing on this item — must stay 0
      await receipt(1, 134, inactive, otherItem, 5);              // inactive type, other order: not listed at all

      const before = await fingerprint();
      const d = await asA(() => summary.build(w.id));
      const r: any = await asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: String(w.id) } }, user()));
      assert.deepEqual(await fingerprint(), before, 'opening it writes nothing');

      const pick = (rows: any[]) => rows.filter((x) => names.includes(x.process)).map((x) => [x.process, x.unit ?? null, x.sent, x.received, x.returned, x.balance]);
      const expected = [
        [names[0], null, 14, 0, 0, 14],
        [names[1], null, 0, 0, 0, 0],
        [names[2], null, 0, 94.11, 0, -94.11],
        [names[3], null, 0, 0, 0, 0],
        [names[4], null, 0, 0, 0, 0],
      ];
      assert.deepEqual(pick(d.subcontracting.processes), expected, 'the service: all five, in master order, zeros where none');
      assert.deepEqual(pick(section(r, 'section.subcontracting').rows), expected, 'the report shows the same rows');
      for (const p of d.subcontracting.processes) assert.equal(p.balance, +(p.sent - p.received - p.returned).toFixed(2), p.process);
      assert.ok(!d.subcontracting.processes.some((p) => p.process === `Retired ${RUN} inactive`), 'an inactive master entry is not listed');
      // The Work Order's own processes are still exactly what they were.
      const by = Object.fromEntries(d.subcontracting.processes.map((p) => [p.process, [p.sent, p.received, p.returned, p.balance]]));
      assert.deepEqual(by[w.knitting], [1069.57, 5321, 0, -4251.43]);
      assert.deepEqual(by[w.dyeing], [0, 993.3, 10.5, -1003.8]);
      // The report keeps 2 decimals on every figure column, so a zero row prints 0.00.
      for (const k of ['sent', 'received', 'returned', 'balance']) assert.equal(ORDER_SUMMARY_SECTION_COLUMNS['section.subcontracting'].find((c) => c.key === k)?.defaultDecimals, 2, k);
    } finally {
      // Retire this test's master rows so later runs of the throwaway DB don't accumulate active processes.
      await prisma.$executeRaw`UPDATE "MD_SubcontractType" SET "InUse" = 0 WHERE "RecId" = ANY(${ids})`;
    }
  });
});
