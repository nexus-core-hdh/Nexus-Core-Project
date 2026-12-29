// Line-wise Production TNA (Phase A) — the REAL services over the throwaway test database: template dependencies
// (several predecessors, FF + lag, parallel / optional processes, circular refused), Production Lines and Teams, a
// 20,000 pcs order allocated to three lines (per-process over-allocation and duplicates refused; processes split over lines), independent
// line-wise TNAs scheduled by line capacity and by quantity ÷ daily capacity, critical path and float, the Production
// Plan spanned over the lines only after confirmation, capacity conflicts between orders, cancellation (history kept,
// refused once production started), the order's TNA locked while lines exist, the Grand Chart + exports, permissions
// metadata, company isolation, and that nothing writes a production entry.
// Run: npm run test:line-tna (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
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
import { LineTnaController } from '../../src/modules/legacy-erp/line-tna.controller';
import { LineTnaExportService } from '../../src/modules/legacy-erp/line-tna-export.service';
import { PERMISSIONS_KEY } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let plans: ProductionPlanService;
let tna: ProductionTnaService;
let lt: LineTnaService;
let exporter: LineTnaExportService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
let USER: string;
let branchId: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);
const START = '2027-01-04';
let yarn: number, knit: number, acc: number, sew: number, fin: number;
let customer: number;
let supervisor: string, member: string;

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
  plans = new ProductionPlanService(prisma, workOrders);
  const tracking = new ProductionTrackingService(prisma, workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), plans);
  const calendar = new CompanyCalendarService(prisma);
  tna = new ProductionTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  lt = new LineTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  exporter = new LineTnaExportService(lt);

  const company = await prisma.company.create({ data: { name: `Line TNA Co ${RUN}` } });
  USER = (await prisma.user.create({ data: { companyId: company.id, name: 'line tna tester', email: `ltna-${RUN}@test.invalid`, password: 'x' } })).id;
  branchId = (await prisma.branch.create({ data: { companyId: company.id, name: 'Main' } })).id;
  await calendar.setWorkingDays(company.id, [0, 1, 2, 3, 4, 5, 6]); // every day working → dates easy to read
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId: company.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${company.id}-b`, legacyCompanyId: bId, workplaceId: bWp };
  const process = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  yarn = await process('Yarn Planning'); knit = await process('Knitting'); acc = await process('Accessories'); sew = await process('Sewing'); fin = await process('Finishing');
  customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "IsDeleted") VALUES (1, ${uniq('C')}, 'H&M Test', 1, 0) RETURNING "RecId" as id`);
  const dep = await prisma.departmentCard.create({ data: { name: 'Stitching', code: uniq('DEP'), branchId } });
  supervisor = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Line Supervisor', departmentId: dep.id, branchId } })).id;
  member = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Operator One', departmentId: dep.id, branchId } })).id;
});
after(async () => { await prisma.$disconnect(); });

/** A Work Order (company 1) of 20,000 pcs (one colour, M / L = 10,000 each) with an entry() helper. */
async function order(qty = 10000) {
  const no = uniq('SO');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "CurrentAccountId", "IsDeleted")
    VALUES (1, ${no}, ${START}::date, '2027-01-28'::date, ${customer}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const variant: Record<string, number> = {};
  for (const [i, size] of (['M', 'L'] as const).entries()) {
    variant[size] = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`NAVY‖${size}`}, ${qty}, ${i + 1}, 0) RETURNING "RecId" as id`);
  }
  const factory = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory', 0) RETURNING "RecId" as id`);
  const entry = async (processId: number, m: number, date: string) => {
    const pid = await one(Prisma.sql`
      INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
      VALUES (${itemId}, ${processId}, ${factory}, 1, 0, 1, ${date}::date, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant.M}, ${m}, 0)`;
  };
  return { id, no, entry };
}

const productionCount = async () => Number((await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "MA_WorkOrderProduction"`)[0].n);
const templateLines = () => [
  { processId: yarn, activityExplanation: 'Yarn Planning', durationDays: 1 },
  { processId: knit, activityExplanation: 'Knitting', durationDays: 3, previousOrderNo: '1', parallelGroup: 'PRE' },
  { processId: acc, activityExplanation: 'Accessories', durationDays: 1, previousOrderNo: '1', parallelGroup: 'PRE', mandatory: false },
  { processId: sew, activityExplanation: 'Stitching', durationDays: 5, previousOrderNo: '2, 3', durationRule: 'line' },
  { processId: fin, activityExplanation: 'Finishing', durationDays: 2, previousOrderNo: '4', dependencies: [{ itemNo: 4, type: 'FF', lagDays: 1 }], durationRule: 'quantity', dailyCapacity: 2000 },
];

describe('Line-wise Production TNA (test database)', () => {
  let tnaId: number;
  let wo: Awaited<ReturnType<typeof order>>;
  const lines: Record<string, number> = {};
  let teamId: number;
  const before0 = { production: 0 };

  test('1. template: several predecessors, FF + lag, parallel group, optional process; bad graphs refused', async () => {
    before0.production = await productionCount();
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: yarn, previousOrderNo: '2' }, { processId: knit, previousOrderNo: '1' }] }, USER)), /Circular dependency/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: yarn }, { processId: knit, previousOrderNo: '1, 9' }] }, USER)), /9 is not a row/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: yarn }, { processId: knit, previousOrderNo: '1', parallelGroup: 'G' }, { processId: acc, previousOrderNo: '2', parallelGroup: 'G' }] }, USER)), /same parallel group/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: yarn, durationRule: 'quantity' }] }, USER)), /needs a Daily Capacity/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: yarn }, { processId: knit, previousOrderNo: '1', dependencies: [{ itemNo: 1, type: 'XY' }] }] }, USER)), /FS, SS, FF or SF/);
    const t = await asA(() => tna.create({ explanation: `Knitwear Production ${RUN}`, customerAccountId: customer, lines: templateLines() }, USER));
    tnaId = t.id;
    const l = t.lines as any[];
    assert.equal(l[3].previousOrderNo, '2, 3');
    assert.deepEqual(l[3].dependencies, [{ itemNo: 2, type: 'FS', lagDays: 0 }, { itemNo: 3, type: 'FS', lagDays: 0 }]);
    assert.deepEqual(l[4].dependencies, [{ itemNo: 4, type: 'FF', lagDays: 1 }]);
    assert.equal(l[2].mandatory, false);
    assert.equal(l[3].durationRule, 'line');
    assert.equal(l[4].dailyCapacity, 2000);
    const rows = await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "ProductionTnaDependency" d JOIN "ProductionTnaLine" l ON l.id = d."tnaLineId" WHERE l."tnaId" = ${tnaId}`;
    assert.equal(rows[0].n, 5, 'one normalized row per predecessor (never a comma string)');
  });

  test('2. production lines (MA_Line) and teams: validation, duplicates, company-owned', async () => {
    const team = await asA(() => lt.saveTeam(null, { code: uniq('T').slice(0, 20), name: 'Team A', supervisorEmployeeId: supervisor, memberIds: [member] }, USER));
    teamId = Number(team.id);
    assert.deepEqual((team.members as any[]).map((m) => m.name), ['Operator One']);
    await assert.rejects(asA(() => lt.saveTeam(null, { code: team.code, name: 'dup' }, USER)), /already used/);
    await assert.rejects(asA(() => lt.saveTeam(null, { code: 'X1', name: 'x', memberIds: ['not-an-employee'] }, USER)), /Team member not found/);
    for (const [code, cap] of [['L1', 800], ['L2', 800], ['L3', 500]] as const) {
      const line = await asA(() => lt.saveLine(null, { code: `${code}-${RUN}`.slice(0, 25), name: `Line ${code}`, dailyCapacity: cap, supervisorEmployeeId: supervisor, teamId }, USER));
      lines[code] = Number(line.id);
      assert.equal(line.dailyCapacity, cap);
    }
    await assert.rejects(asA(() => lt.saveLine(null, { code: `L1-${RUN}`.slice(0, 25), name: 'dup' }, USER)), /already used/);
    await assert.rejects(asA(() => lt.saveLine(null, { code: 'Z', name: 'z', dailyCapacity: -1 }, USER)), /0 or more/);
    // Company B sees none of company A's lines.
    assert.equal((await asB(() => lt.listLines())).filter((x: any) => Object.values(lines).includes(x.id)).length, 0);
  });

  test('3. allocation: per-process total ≤ order quantity, no line running a process twice, processes split over lines', async () => {
    wo = await order();
    await asA(() => tna.assign(tnaId, { workOrderId: wo.id, startDate: START }, USER));
    const ws = await asA(() => lt.workspace(wo.id));
    assert.equal(ws.totals.orderQty, 20000);
    assert.equal(ws.processes.length, 5);
    const alloc = (code: string, quantity: number, extra: any = {}) => ({ lineId: lines[code], quantity, plannedStart: START, ...extra });
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 8000), alloc('L2', 7000), alloc('L3', 6000)] }, USER)), /more than the order quantity 20,000 \(over by 1,000\)/);
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 8000), alloc('L1', 7000)] }, USER)), /runs the same process twice/);
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 8000, { skipItemNos: [1, 2, 3, 4, 5] })] }, USER)), /tick at least one process/);
    // Processes split over lines: L1 runs 1–2, L2 runs 3–5, each for the whole order; L1 may come back for a disjoint set.
    const split = await asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 20000, { skipItemNos: [3, 4, 5] }), alloc('L2', 20000, { skipItemNos: [1, 2] })] }, USER));
    assert.equal(split.totals.allocated, 20000);
    assert.equal(split.totals.remaining, 0);
    assert.deepEqual(split.processes.map((p: any) => p.allocated), [20000, 20000, 20000, 20000, 20000]);
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 20000, { skipItemNos: [3, 4, 5] }), alloc('L2', 20000, { skipItemNos: [1] })] }, USER)), /the lines running it total 40,000/);
    await asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 20000, { skipItemNos: [3, 4, 5] }), alloc('L1', 20000, { skipItemNos: [1, 2] })] }, USER));
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 0)] }, USER)), /more than 0/);
    // Partial allocation is allowed.
    const partial = await asA(() => lt.saveDrafts(wo.id, { allocations: [alloc('L1', 8000)] }, USER));
    assert.equal(partial.totals.remaining, 12000);
    const saved = await asA(() => lt.saveDrafts(wo.id, {
      version: partial.version,
      allocations: [
        { ...alloc('L1', 8000), id: partial.allocations[0].id },
        alloc('L2', 7000, { teamId }),
        alloc('L3', 5000, { skipItemNos: [3], targetEnd: '2027-01-15' }),
      ],
    }, USER));
    assert.equal(saved.totals.allocated, 20000);
    assert.equal(saved.totals.remaining, 0);
    assert.equal(saved.allocations.filter((a: any) => a.status === 'draft').length, 3);
    // A stale save is refused.
    await assert.rejects(asA(() => lt.saveDrafts(wo.id, { version: partial.version, allocations: [] }, USER)), /changed by someone else/);
  });

  test('4. preview: independent line schedules (line capacity, quantity ÷ capacity, FF + 1), float, critical path, delay warning', async () => {
    const pv = await asA(() => lt.preview(wo.id));
    assert.deepEqual(pv.errors, []);
    const by = (code: string) => pv.allocations.find((a: any) => a.lineId === lines[code])!;
    const p = (code: string, item: number) => by(code).processes.find((x: any) => x.itemNo === item)!;
    // L1: Yarn 04–05, Knit 06–09, Acc 06–07 (float 2), Sew 8000 ÷ 800 = 10 days 10–19, Finishing 8000 ÷ 2000 = 4 days ending a day after Sewing.
    assert.deepEqual([p('L1', 1).plannedStart, p('L1', 1).plannedEnd], ['2027-01-04', '2027-01-05']);
    assert.deepEqual([p('L1', 2).plannedStart, p('L1', 2).plannedEnd], ['2027-01-06', '2027-01-09']);
    assert.equal(p('L1', 3).floatDays, 2);
    assert.equal(p('L1', 3).critical, false);
    assert.deepEqual([p('L1', 4).plannedStart, p('L1', 4).plannedEnd, p('L1', 4).productionDays], ['2027-01-10', '2027-01-19', 10]);
    assert.deepEqual([p('L1', 5).plannedStart, p('L1', 5).plannedEnd], ['2027-01-17', '2027-01-20']);
    assert.deepEqual(by('L1').processes.filter((x: any) => x.critical).map((x: any) => x.itemNo), [1, 2, 4, 5]);
    // L2: 7000 ÷ 800 = 8.75 → 9 sewing days.
    assert.equal(p('L2', 4).productionDays, 9);
    assert.equal(p('L2', 4).plannedEnd, '2027-01-18');
    // L3 skips the optional Accessories: Sewing follows Knitting and (through it) Yarn; 5000 ÷ 500 = 10 days; target 15 Jan → delay.
    assert.equal(by('L3').processes.length, 4);
    assert.deepEqual(p('L3', 4).deps.map((d: any) => d.itemNo).sort(), [1, 2]);
    assert.equal(by('L3').finish, '2027-01-20');
    assert.ok(pv.warnings.some((w: string) => /L3.*5 working days after its target completion 2027-01-15/.test(w)), pv.warnings.join('\n'));
    assert.equal(pv.needsConfirm, true, 'the TNA assignment already planned these processes');
  });

  test('5. approve: confirm first; line-wise records with their own dependencies; Production Plan spanned, quantities kept', async () => {
    const planBefore = (await asA(() => plans.get(wo.id))).rows;
    await assert.rejects(asA(() => lt.approve(wo.id, {}, USER)), (e: any) => e.status === 409 && /confirm/.test(e.message));
    const res = await asA(() => lt.approve(wo.id, { confirm: true }, USER));
    assert.equal(res.approved, 3);
    const counts = await prisma.$queryRaw<any[]>`
      SELECT a."lineId", count(lp.id)::int AS n FROM "WorkOrderLineAllocation" a JOIN "WorkOrderLineProcess" lp ON lp."allocationId" = a.id
      WHERE a."workOrderId" = ${wo.id} GROUP BY a."lineId"`;
    const n = (code: string) => counts.find((c) => Number(c.lineId) === lines[code])?.n;
    assert.deepEqual([n('L1'), n('L2'), n('L3')], [5, 5, 4]);
    // Dependencies stay inside each line: L1's Sewing follows L1's items 2 and 3 only.
    const deps = await prisma.$queryRaw<any[]>`
      SELECT d."predecessorItemNo" AS i FROM "WorkOrderLineDependency" d JOIN "WorkOrderLineProcess" lp ON lp.id = d."lineProcessId"
      JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId" WHERE a."lineId" = ${lines.L1} AND a."workOrderId" = ${wo.id} AND lp."itemNo" = 4 ORDER BY 1`;
    assert.deepEqual(deps.map((d) => d.i), [2, 3]);
    const plan = (await asA(() => plans.get(wo.id))).rows;
    const sewPlan = plan.find((r) => r.processId === sew)!;
    assert.deepEqual([sewPlan.start, sewPlan.end], ['2027-01-10', '2027-01-19']);
    const finPlan = plan.find((r) => r.processId === fin)!;
    assert.deepEqual([finPlan.start, finPlan.end], ['2027-01-16', '2027-01-20']);
    // The workspace shows each process with its Production Plan dates (the same rows).
    const wsPlan = (await asA(() => lt.workspace(wo.id))).processes as any[];
    const sewWs = wsPlan.find((p) => p.processId === sew)!;
    assert.deepEqual([sewWs.planStart, sewWs.planEnd], ['2027-01-10', '2027-01-19']);
    assert.ok(wsPlan.every((p) => p.planStart && p.planEnd && p.planStart <= p.planEnd), JSON.stringify(wsPlan.map((p) => [p.itemNo, p.planStart, p.planEnd])));
    for (const r of plan) assert.equal(r.quantity, planBefore.find((b) => b.processId === r.processId)?.quantity ?? null, 'quantities untouched');
    // A second approve has nothing left to approve.
    await assert.rejects(asA(() => lt.approve(wo.id, { confirm: true }, USER)), /no draft line allocation/);
    // The order's TNA cannot be replaced or removed while lines exist.
    const asg = (await asA(() => lt.workspace(wo.id))).assignment;
    await assert.rejects(asA(() => tna.unassign(Number(asg.id), USER)), /line allocation/);
  });

  test('6. capacity: a second order on the same line in the same days is flagged', async () => {
    const wo2 = await order(2000);
    await asA(() => tna.assign(tnaId, { workOrderId: wo2.id, startDate: START }, USER));
    await asA(() => lt.saveDrafts(wo2.id, { allocations: [{ lineId: lines.L1, quantity: 4000, plannedStart: START }] }, USER));
    const pv = await asA(() => lt.preview(wo2.id));
    assert.ok(pv.warnings.some((w: string) => w.startsWith(`Capacity conflict on line L1-${RUN}`.slice(0, 26)) && w.includes(wo.no)), pv.warnings.join('\n'));
  });

  test('7. Grand Chart: persisted schedule, filters, critical path, order-level actuals; Excel and PDF', async () => {
    const g = await asA(() => lt.gantt({ workOrderIds: [wo.id] }));
    assert.equal(g.rows.length, 14);
    assert.equal(g.summary.lines, 3);
    assert.ok(g.rows.every((r: any) => r.plannedStart && r.plannedEnd));
    const onlyL2 = await asA(() => lt.gantt({ workOrderIds: [wo.id], lineIds: [lines.L2] }));
    assert.equal(onlyL2.rows.length, 5);
    const crit = await asA(() => lt.gantt({ workOrderIds: [wo.id], criticalOnly: true }));
    assert.ok(crit.rows.every((r: any) => r.critical) && crit.rows.length > 0);
    const ranged = await asA(() => lt.gantt({ workOrderIds: [wo.id], from: '2027-01-17', to: '2027-01-30' }));
    assert.ok(ranged.rows.every((r: any) => r.plannedEnd >= '2027-01-17'));
    assert.ok(ranged.rows.length < g.rows.length);
    const xlsx = await asA(() => exporter.xlsx({ workOrderIds: [wo.id] }));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx as any);
    assert.deepEqual(book.worksheets.map((w) => w.name), ['Line-wise TNA', 'Chart']);
    assert.equal(book.getWorksheet('Line-wise TNA')!.rowCount, 15);
    const pdf = await asA(() => exporter.pdf({ workOrderIds: [wo.id] }));
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    // Company B sees nothing.
    assert.equal((await asB(() => lt.gantt({ workOrderIds: [wo.id] }))).rows.length, 0);
  });

  test('8. cancel: reason required, history kept, plan re-spanned; refused once production started; other company 404', async () => {
    const ws = await asA(() => lt.workspace(wo.id));
    const l3 = ws.allocations.find((a: any) => a.lineId === lines.L3)!;
    await assert.rejects(asB(() => lt.cancel(Number(l3.id), { reason: 'x' }, USER)), /not found/);
    await assert.rejects(asA(() => lt.cancel(Number(l3.id), {}, USER)), /reason/);
    await asA(() => lt.cancel(Number(l3.id), { reason: 'Line 3 down for maintenance' }, USER));
    const after = await asA(() => lt.workspace(wo.id));
    assert.equal(after.allocations.find((a: any) => a.id === l3.id)!.status, 'cancelled');
    assert.equal(after.totals.allocated, 15000);
    const kept = await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "WorkOrderLineProcess" WHERE "allocationId" = ${Number(l3.id)}`;
    assert.equal(kept[0].n, 4, 'the cancelled line keeps its records as history');
    const fin2 = (await asA(() => plans.get(wo.id))).rows.find((r) => r.processId === fin)!;
    assert.equal(fin2.end, '2027-01-20', 'L1 still ends on the 20th');
    // Production started on Sewing → L1 can no longer be cancelled.
    await wo.entry(sew, 500, '2027-01-11');
    const l1 = after.allocations.find((a: any) => a.lineId === lines.L1)!;
    await assert.rejects(asA(() => lt.cancel(Number(l1.id), { reason: 'x' }, USER)), /Order Manufacturing Entries for .* not linked to a line/);
    await assert.rejects(asB(() => lt.workspace(wo.id)), /not found/i);
  });

  test('9. nothing here writes production; permissions are declared on every route', async () => {
    assert.equal(await productionCount(), before0.production + 1, 'only the test\'s own Order Manufacturing entry');
    const proto = LineTnaController.prototype as any;
    const perm = (m: string) => (Reflect.getMetadata(PERMISSIONS_KEY, proto[m]) ?? [])[0];
    assert.deepEqual(perm('approve'), { module: 'line-tna', action: 'approve' });
    assert.deepEqual(perm('saveDrafts'), { module: 'line-tna', action: 'update' });
    assert.deepEqual(perm('cancel'), { module: 'line-tna', action: 'delete' });
    assert.deepEqual(perm('gantt'), { module: 'line-tna', action: 'read' });
    assert.deepEqual(perm('createLine'), { module: 'line-tna', action: 'create' });
  });
});
