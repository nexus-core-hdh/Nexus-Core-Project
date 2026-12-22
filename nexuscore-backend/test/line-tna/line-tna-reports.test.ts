// Line-wise Production TNA, Phase C — the line-wise reports and the TNA dashboard over the REAL services and the
// throwaway test database: C line-wise tracking (+ order and line totals), D process-wise detail, E planned vs actual,
// G delays and bottlenecks, H line efficiency, I employee and team performance, the line figures of the order reports
// (A / B / F), the dashboard, one source of truth (a posted actual shows at once), permissions and company isolation.
// Run: npm run test:line-tna (prepares the throwaway database first).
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
import { OrderManufacturingService } from '../../src/modules/legacy-erp/order-manufacturing.service';
import { LineTnaService } from '../../src/modules/legacy-erp/line-tna.service';
import { LineTnaDailyService } from '../../src/modules/legacy-erp/line-tna-daily.service';
import { LineTnaReportsService } from '../../src/modules/legacy-erp/line-tna-reports.service';
import { LineTnaReportsController } from '../../src/modules/legacy-erp/line-tna-reports.controller';
import { PERMISSIONS_KEY } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let tna: ProductionTnaService;
let lt: LineTnaService;
let daily: LineTnaDailyService;
let rep: LineTnaReportsService;
let TEAM: number;
let ome: OrderManufacturingService;
let tracking: ProductionTrackingService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
let USER: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);
// In the past: a daily actual can't be dated in the future.
const START = '2026-11-02';
let cut: number, sew: number, fin: number;
let customer: number, operator: string, resource: number;
const lines: Record<string, number> = {};
let wo: { id: number; no: string };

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
  tracking = new ProductionTrackingService(prisma, workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), plans);
  const calendar = new CompanyCalendarService(prisma);
  tna = new ProductionTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  lt = new LineTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  ome = new OrderManufacturingService(prisma, audit, workOrders, cutting, requirements);
  daily = new LineTnaDailyService(prisma, audit, calendar, ome, lt);
  rep = new LineTnaReportsService(prisma, calendar);

  const company = await prisma.company.create({ data: { name: `Line Reports Co ${RUN}` } });
  USER = (await prisma.user.create({ data: { companyId: company.id, name: 'line reports tester', email: `lreports-${RUN}@test.invalid`, password: 'x' } })).id;
  const branchId = (await prisma.branch.create({ data: { companyId: company.id, name: 'Main' } })).id;
  await calendar.setWorkingDays(company.id, [0, 1, 2, 3, 4, 5, 6]);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId: company.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${company.id}-b`, legacyCompanyId: bId, workplaceId: bWp };
  const process = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  cut = await process('Cutting'); sew = await process('Sewing'); fin = await process('Finishing');
  customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "IsDeleted") VALUES (1, ${uniq('C')}, 'Reports Customer', 1, 0) RETURNING "RecId" as id`);
  const dep = await prisma.departmentCard.create({ data: { name: 'Stitching', code: uniq('DEP'), branchId } });
  operator = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Operator', departmentId: dep.id, branchId } })).id;
  resource = await one(Prisma.sql`INSERT INTO "MA_Resource" ("CompanyId", "ResourceCode", "Explanation", "InUse", "IsDeleted") VALUES (1, ${uniq('R').slice(0, 20)}, 'Machine 1', 1, 0) RETURNING "RecId" as id`);

  // Template: Cutting (1 day) → Sewing (line capacity) → Finishing (2000 a day, FF + 1 after Sewing).
  const t = await asA(() => tna.create({
    explanation: `Reports ${RUN}`, customerAccountId: customer, lines: [
      { processId: cut, activityExplanation: 'Cutting', durationDays: 1 },
      { processId: sew, activityExplanation: 'Sewing', durationDays: 5, previousOrderNo: '1', durationRule: 'line' },
      { processId: fin, activityExplanation: 'Finishing', durationDays: 2, previousOrderNo: '2', durationRule: 'quantity', dailyCapacity: 2000 },
    ],
  }, USER));
  for (const [code, cap] of [['L1', 1000], ['L2', 1000], ['L3', 1000]] as const) {
    lines[code] = Number((await asA(() => lt.saveLine(null, { code: `${code}-${RUN}`.slice(0, 25), name: `Line ${code}`, dailyCapacity: cap }, USER))).id);
  }
  TEAM = Number((await asA(() => lt.saveTeam(null, { code: uniq('T').slice(0, 20), name: `Team A ${RUN}`, memberIds: [operator] }, USER))).id);
  // Order: NAVY, M / L = 10,000 each.
  const no = uniq('SO');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "CurrentAccountId", "IsDeleted")
    VALUES (1, ${no}, ${START}::date, '2026-12-31'::date, ${customer}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  for (const [i, size] of (['M', 'L'] as const).entries()) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`NAVY‖${size}`}, 10000, ${i + 1}, 0)`;
  }
  wo = { id, no };
  await asA(() => tna.assign(t.id, { workOrderId: id, startDate: START }, USER));
  await asA(() => lt.saveDrafts(id, { allocations: [
    { lineId: lines.L1, quantity: 12000, plannedStart: START, teamId: TEAM },
    { lineId: lines.L2, quantity: 8000, plannedStart: START },
  ] }, USER));
  await asA(() => lt.approve(id, { confirm: true }, USER));
});
after(async () => { await prisma.$disconnect(); });

const lpOf = async (line: string, processId: number) => Number((await prisma.$queryRaw<any[]>`
  SELECT lp.id FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
  WHERE a."workOrderId" = ${wo.id} AND a."lineId" = ${lines[line]} AND a.status = 'approved' AND lp."processId" = ${processId}`)[0].id);
const lpRow = async (id: number) => (await prisma.$queryRaw<any[]>`
  SELECT to_char("plannedStart", 'YYYY-MM-DD') AS s, to_char("plannedEnd", 'YYYY-MM-DD') AS e, "plannedQty"::float AS q, "teamId" FROM "WorkOrderLineProcess" WHERE id = ${id}`)[0];
const ORDER = () => ({ workOrderIds: [wo.id] });
const NOV = () => ({ ...ORDER(), from: '2026-11-01', to: '2026-11-30' });

describe('Line-wise reports and TNA dashboard (test database)', () => {
  let sewL1: number, sewL2: number, finL1: number, cutL1: number, deleted: number;

  before(async () => {
    sewL1 = await lpOf('L1', sew); sewL2 = await lpOf('L2', sew); finL1 = await lpOf('L1', fin); cutL1 = await lpOf('L1', cut);
    // L1 Sewing has generated daily plans (1,000 a day); L2 Sewing has none (its schedule is spread instead).
    await asA(() => daily.generatePlans({ lineProcessIds: [sewL1] }, USER));
    const post = (dto: any) => asA(() => daily.postActual({ color: 'NAVY', ...dto }, USER));
    await post({ lineProcessId: cutL1, actualDate: '2026-11-02', sizes: { M: 6000, L: 6000 } });
    await post({ lineProcessId: sewL1, actualDate: '2026-11-04', sizes: { M: 300, L: 200 }, rejectedQty: 20, reworkQty: 15, employeeId: operator, downtimeMinutes: 45, delayReason: 'Machine breakdown' });
    await post({ lineProcessId: sewL1, actualDate: '2026-11-05', sizes: { M: 400 }, employeeId: operator, delayReason: 'Machine breakdown' });
    await post({ lineProcessId: sewL2, actualDate: '2026-11-05', sizes: { L: 300 }, rejectedQty: 10 });
    await post({ lineProcessId: finL1, actualDate: '2026-11-06', sizes: { M: 100 } });
    // A deleted actual counts nowhere.
    deleted = (await post({ lineProcessId: sewL2, actualDate: '2026-11-06', sizes: { L: 999 } })).id;
    await asA(() => daily.deleteActual(deleted, { reason: 'Wrong line' }, USER));
    await asA(() => daily.issueHandover({ fromLineProcessId: sewL1, toLineProcessId: finL1, qty: 200, handoverDate: '2026-11-06' }, USER));
  });

  test('C. line-wise tracking: every approved line process with plan, good, balance, efficiency, handover; order and line totals', async () => {
    const r = await asA(() => rep.lineTracking(ORDER()));
    assert.equal(r.rows.length, 6, '2 lines × 3 processes');
    const s1 = r.rows.find((x: any) => x.id === sewL1)!;
    assert.deepEqual([s1.good, s1.rejected, s1.rework, s1.balance, s1.handedOver], [900, 20, 15, 11100, 200]);
    assert.equal(s1.status, 'delayed', 'its window ended in November');
    assert.equal(s1.plannedToDate, 12000, 'the daily plans up to today');
    assert.equal(s1.efficiency, 7.5);
    assert.equal(s1.actualStart, '2026-11-04');
    assert.equal(s1.lastEntry, '2026-11-05');
    assert.equal(s1.teamName, (await lpRow(sewL1)).teamId ? `Team A ${RUN}` : null);
    const f1 = r.rows.find((x: any) => x.id === finL1)!;
    assert.equal(f1.awaitingReceipt, 200);
    const sewTotal = r.orderTotals.find((x: any) => x.processId === sew)!;
    assert.deepEqual([sewTotal.lines, sewTotal.plannedQty, sewTotal.good, sewTotal.balance, sewTotal.percent], [2, 20000, 1200, 18800, 6]);
    assert.equal(sewTotal.delayed, 2);
    const l1 = r.lineTotals.find((x: any) => x.lineId === lines.L1)!;
    assert.equal(l1.good, 12000 + 900 + 100);
    assert.equal(r.summary.orders, 1);
    // Status and date filters work on the server.
    assert.equal((await asA(() => rep.lineTracking({ ...ORDER(), status: 'completed' }))).rows.every((x: any) => x.status === 'completed'), true);
    assert.equal((await asA(() => rep.lineTracking({ ...ORDER(), status: 'completed' }))).rows.some((x: any) => x.id === cutL1), true, 'L1 Cutting made its 12,000');
    assert.equal((await asA(() => rep.lineTracking({ ...ORDER(), from: '2027-06-01', to: '2027-06-30' }))).rows.length, 0);
    await assert.rejects(asA(() => rep.lineTracking({ ...ORDER(), status: 'nope' })), /Status is not valid/);
  });

  test('D. process-wise detail: every live entry with sizes, employee, downtime and reason; deleted ones left out', async () => {
    const r = await asA(() => rep.processDetail(NOV()));
    assert.equal(r.rows.length, 5);
    assert.equal(r.rows.some((x: any) => x.id === deleted), false);
    const e = r.rows.find((x: any) => x.actualDate === '2026-11-04')!;
    assert.deepEqual(e.sizes, { M: 300, L: 200 });
    assert.deepEqual([e.good, e.rejected, e.employeeName, e.downtimeMinutes, e.delayReason, e.color], [500, 20, 'Operator', 45, 'Machine breakdown', 'NAVY']);
    const ps = r.processes.find((x: any) => x.processId === sew)!;
    assert.deepEqual([ps.entries, ps.lines, ps.good, ps.rejected, ps.rework], [3, 2, 1200, 30, 15]);
    assert.equal(ps.quality, 97.6);
    assert.equal((await asA(() => rep.processDetail({ ...NOV(), lineIds: [lines.L2] }))).rows.length, 1);
    assert.equal((await asA(() => rep.processDetail({ ...NOV(), employeeId: operator }))).rows.length, 2);
    await assert.rejects(asA(() => rep.processDetail({ ...ORDER(), from: '2026-11-30', to: '2026-11-01' })), /on or before/);
    await assert.rejects(asA(() => rep.processDetail({ ...ORDER(), from: '2020-01-01', to: '2026-11-01' })), /at most 366 days/);
  });

  test('E. planned vs actual: daily plans where they exist, the schedule spread otherwise; good per day', async () => {
    const r = await asA(() => rep.planVsActual({ ...ORDER(), processIds: [sew], from: '2026-11-04', to: '2026-11-06' }));
    const a = r.rows.find((x: any) => x.id === sewL1)!;
    assert.equal(a.planSource, 'daily plan');
    assert.deepEqual([a.plan, a.good, a.variance], [3000, 900, -2100]);
    const b = r.rows.find((x: any) => x.id === sewL2)!;
    assert.equal(b.planSource, 'schedule');
    const w = await lpRow(sewL2);
    const windowDays = (Date.parse(w.e) - Date.parse(w.s)) / 86400000 + 1; // every day is a working day here
    assert.equal(b.plan, Math.round((8000 * 3 / windowDays) * 10000) / 10000);
    assert.equal(b.good, 300, 'the deleted 999 is not counted');
    const p = r.processes.find((x: any) => x.processId === sew)!;
    assert.deepEqual(p.series.map((x: any) => x.good), [500, 700, 0]);
    assert.equal(p.series[2].cumGood, 1200);
    await assert.rejects(asA(() => rep.planVsActual({ ...ORDER(), from: '2026-01-01', to: '2026-11-06' })), /at most 92 days/);
  });

  test('G. delays and bottlenecks: delayed line processes with delay days and reasons, grouped by process', async () => {
    const r = await asA(() => rep.delays(ORDER()));
    const s1 = r.rows.find((x: any) => x.id === sewL1)!;
    assert.equal(s1.kind, 'delayed');
    assert.ok(s1.delayDays > 0);
    assert.deepEqual(s1.reasons, [{ reason: 'Machine breakdown', count: 2 }]);
    assert.equal(s1.downtimeMinutes, 45);
    assert.equal(r.rows.some((x: any) => x.id === cutL1), false, 'a completed process is not late');
    const b = r.bottlenecks.find((x: any) => x.processId === sew)!;
    assert.deepEqual([b.delayed, b.balance, b.topReasons[0].reason], [2, 18800, 'Machine breakdown']);
    assert.ok(r.rows[0].delayDays >= r.rows[r.rows.length - 1].delayDays, 'longest delay first');
  });

  test('H. line efficiency: planned in range vs good in range, quality, rework, downtime, utilisation', async () => {
    const r = await asA(() => rep.lineEfficiency(NOV()));
    const l1 = r.lines.find((x: any) => x.lineId === lines.L1)!;
    assert.equal(l1.good, 13000);
    assert.equal(l1.rejected, 20);
    assert.equal(l1.downtimeMinutes, 45);
    assert.equal(l1.activeDays, 4, '2, 4, 5 and 6 Nov');
    const sewing = l1.processes.find((x: any) => x.processId === sew)!;
    assert.deepEqual([sewing.planned, sewing.good, sewing.efficiency, sewing.activeDays, sewing.perDay], [12000, 900, 7.5, 2, 450]);
    assert.equal(sewing.utilization, 45, '450 a day against the line capacity of 1,000');
    const l2 = r.lines.find((x: any) => x.lineId === lines.L2)!;
    assert.equal(l2.good, 300);
    assert.equal(l2.quality, Math.round((300 / 310) * 1000) / 10);
    // A range with no plan and no entry has nothing.
    assert.equal((await asA(() => rep.lineEfficiency({ ...ORDER(), from: '2027-03-01', to: '2027-03-31' }))).lines.length, 0);
  });

  test('I. employee and team performance', async () => {
    const r = await asA(() => rep.people(NOV()));
    const op = r.employees.find((x: any) => x.id === operator)!;
    assert.deepEqual([op.entries, op.days, op.good, op.rejected, op.rework, op.perDay], [2, 2, 900, 20, 15, 450]);
    const none = r.employees.find((x: any) => x.id == null)!;
    assert.equal(none.good, 12000 + 300 + 100, 'entries without an employee are listed as such');
    if ((await lpRow(sewL1)).teamId) {
      const t = r.teams.find((x: any) => Number(x.id) === TEAM)!;
      assert.equal(t.good, 13000);
      assert.equal(t.lines, 1);
    }
  });

  test('A / B / F. order line figures: lines, allocated, finished (last process), planned finish, last entry', async () => {
    const r: any = await asA(() => rep.orderLines([wo.id]));
    const o = r[wo.id];
    assert.deepEqual([o.lines, o.allocated, o.finished, o.lastEntry, o.completed], [2, 20000, 100, '2026-11-06', false]);
    assert.equal(o.percent, 0.5);
    assert.equal(o.handedOver, 200);
    assert.ok(o.plannedFinish >= '2026-11-06');
    await assert.rejects(asA(() => rep.orderLines(Array.from({ length: 501 }, (_, i) => i + 1))), /At most 500/);
  });

  test('Dashboard: KPIs, 14-day trend, line efficiency, bottlenecks, orders at risk, waiting handovers', async () => {
    const r = await asA(() => rep.dashboard(ORDER()));
    assert.equal(r.kpis.processes, 6);
    assert.equal(r.kpis.waitingHandovers, 1);
    assert.equal(r.kpis.waitingQty, 200);
    assert.equal(r.kpis.completed, 1);
    assert.equal(r.trend.length, 14);
    assert.equal(r.trend[13].date, r.today);
    assert.equal(r.atRisk[0]?.workOrderId, wo.id);
    assert.ok(r.bottlenecks.some((b: any) => b.processId === sew));
    assert.equal(r.statusCounts.reduce((t: number, s: any) => t + s.count, 0), 6);
  });

  test('a daily actual shows in the reports at once (one source of truth)', async () => {
    const before0 = (await asA(() => rep.lineTracking(ORDER()))).rows.find((x: any) => x.id === sewL2)!.good;
    const res = await asA(() => daily.postActual({ lineProcessId: sewL2, actualDate: '2026-11-07', color: 'NAVY', sizes: { M: 50 } }, USER));
    assert.equal((await asA(() => rep.lineTracking(ORDER()))).rows.find((x: any) => x.id === sewL2)!.good, before0 + 50);
    await asA(() => daily.deleteActual(res.id, { reason: 'test' }, USER));
    assert.equal((await asA(() => rep.lineTracking(ORDER()))).rows.find((x: any) => x.id === sewL2)!.good, before0);
  });

  test('Order Manufacturing Entry: the Line column books the SAME entry to a line (link, unlink, relink); handed-over output protected', async () => {
    const good = async (lp: number) => (await asA(() => rep.lineTracking(ORDER()))).rows.find((x: any) => x.id === lp)!.good;
    const rows = async () => (await asA(() => ome.getEntries(wo.id, sew, 'NAVY', 'in'))) as any;
    const r0 = await rows();
    assert.deepEqual(r0.lineOptions.filter((o: any) => o.planned).map((o: any) => o.lineProcessId).sort(), [sewL1, sewL2].sort(), 'the approved lines of this order / process');
    const byQty = (n: number) => r0.entries.find((e: any) => e.total === n);
    assert.equal(byQty(500).lineProcessId, sewL1, 'an entry posted in Line Daily Production shows its line here');
    assert.equal(((await asA(() => ome.getEntries(wo.id, sew, 'NAVY', 'out'))) as any).lineOptions, null, 'only Manufacturing IN has a line');
    const prodRows = async () => Number((await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "MA_WorkOrderProduction" p JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId" WHERE it."WorkOrderId" = ${wo.id} AND p."IsDeleted" = 0`)[0].n);
    const n0 = await prodRows();
    const g2 = await good(sewL2);
    const save = (rowsIn: any[], deletedIds: number[] = [], mode = 'in') =>
      asA(() => ome.saveEntries({ workOrderId: wo.id, processId: sew, color: 'NAVY', mode: mode as any, rows: rowsIn, deletedIds }, USER, A.companyId)) as Promise<any>;
    // 1. A new entry typed here with a line: one production row, counted on that line at once.
    let res = await save([{ date: '2026-11-08', sizes: { M: 70 }, lineProcessId: sewL2 }]);
    assert.equal(await prodRows(), n0 + 1, 'one entry, not two');
    assert.equal(await good(sewL2), g2 + 70);
    const e70 = res.entries.find((e: any) => e.total === 70);
    assert.equal(e70.lineProcessId, sewL2);
    // 2. Unlink (null): the line no longer counts it; the entry itself stays.
    res = await save([{ ...e70, lineProcessId: null }]);
    assert.equal(await good(sewL2), g2);
    assert.equal(res.entries.find((e: any) => e.id === e70.id).lineProcessId, null);
    assert.equal(await prodRows(), n0 + 1);
    const [gone] = await prisma.$queryRaw<any[]>`SELECT "deletedAt" IS NOT NULL AS d, "deleteReason" FROM "WorkOrderLineActual" WHERE "productionId" = ${e70.id}`;
    assert.deepEqual([gone.d, gone.deleteReason], [true, 'Line removed in Order Manufacturing Entry']);
    // 3. Relink to another line: the same link row comes back (one per entry), now on L1.
    await save([{ ...e70, lineProcessId: sewL1 }]);
    const links = await prisma.$queryRaw<any[]>`SELECT "lineProcessId", "deletedAt" FROM "WorkOrderLineActual" WHERE "productionId" = ${e70.id}`;
    assert.deepEqual(links.map((l) => [Number(l.lineProcessId), l.deletedAt]), [[sewL1, null]]);
    const audit = await prisma.auditLog.findFirst({ where: { entityType: 'MA_WorkOrderProduction', entityId: String(e70.id) }, orderBy: { createdAt: 'desc' } });
    assert.equal((audit?.newValues as any)?.['Manufacturing Entry']?.Line, r0.lineOptions.find((o: any) => o.lineProcessId === sewL1).label, 'the line is in the audit trail');
    // 4. Leaving lineProcessId out keeps the line.
    await save([{ id: e70.id, sizes: { M: 70 }, date: '2026-11-09' }]);
    assert.equal((await rows()).entries.find((e: any) => e.id === e70.id).lineProcessId, sewL1);
    // 5. Refusals: a line of another process; a line on Manufacturing OUT.
    await assert.rejects(save([{ ...e70, lineProcessId: finL1 }]), /not an approved line of this order, process and colour/);
    await assert.rejects(save([{ date: '2026-11-08', sizes: { M: 1 }, lineProcessId: sewL1 }], [], 'out'), /only be chosen on a Manufacturing IN/);
    // 6. Handed-over output can't be taken back: L1 Sewing handed over 200.
    const now = (await rows()).entries;
    const e400 = now.find((e: any) => e.total === 400 && e.lineProcessId === sewL1);
    const e500 = now.find((e: any) => e.total === 500 && e.lineProcessId === sewL1);
    await save([{ ...e500, lineProcessId: null }, { id: e70.id, sizes: { M: 70 }, date: '2026-11-09', lineProcessId: null }]);
    assert.equal(await good(sewL1), 400);
    await assert.rejects(save([{ ...e400, sizes: { M: 100 } }]), /already handed over 200/);
    await assert.rejects(save([], [e400.id]), /already handed over 200/);
    await assert.rejects(save([{ ...e400, lineProcessId: sewL2 }]), /already handed over 200/);
    assert.equal(await good(sewL1), 400, 'nothing was written by the refused saves');
  });

  test('Order Manufacturing Entry: a line WITHOUT a TNA plan, and the price per piece (expense) — same entry, no plan figures', async () => {
    const rows = async (mode = 'in') => (await asA(() => ome.getEntries(wo.id, sew, 'NAVY', mode))) as any;
    const save = (rowsIn: any[], deletedIds: number[] = [], mode = 'in') =>
      asA(() => ome.saveEntries({ workOrderId: wo.id, processId: sew, color: 'NAVY', mode: mode as any, rows: rowsIn, deletedIds }, USER, A.companyId)) as Promise<any>;
    const link = async (pid: number) => (await prisma.$queryRaw<any[]>`SELECT id, "lineProcessId", "lineId", "deletedAt" FROM "WorkOrderLineActual" WHERE "productionId" = ${pid}`);
    const r0 = await rows();
    // L3 has no allocation for this order: offered without a plan. L1 / L2 are planned for every size: offered only as planned lines.
    const direct = r0.lineOptions.filter((o: any) => !o.planned);
    assert.ok(direct.some((o: any) => o.lineId === lines.L3 && o.key === `line:${lines.L3}` && o.selectable && o.lineProcessId == null && /without plan/.test(o.label)));
    assert.equal(direct.some((o: any) => o.lineId === lines.L1 || o.lineId === lines.L2), false);
    const l3Before = (await asA(() => rep.lineTracking(ORDER()))).rows.length;

    // 1. A new entry on L3 without a plan, priced 12.5 a piece: one production row, one link row naming the line.
    let res = await save([{ date: '2026-11-10', sizes: { M: 40 }, lineId: lines.L3, unitPrice: 12.5 }]);
    const e40 = res.entries.find((e: any) => e.total === 40 && e.lineId === lines.L3);
    assert.ok(e40, 'the entry shows its line');
    assert.deepEqual([e40.lineProcessId, e40.unitPrice, e40.amount], [null, 12.5, 500]);
    const [l40] = await link(e40.id);
    assert.deepEqual([l40.lineProcessId, Number(l40.lineId), l40.deletedAt], [null, lines.L3, null]);
    const [p40] = await prisma.$queryRaw<any[]>`SELECT "UnitPrice"::float AS p FROM "MA_WorkOrderProduction" WHERE "RecId" = ${e40.id}`;
    assert.equal(p40.p, 12.5, 'the price is the entry\'s own legacy UnitPrice');
    assert.equal(res.defaultUnitPrice, 12.5, 'offered for the next row');
    // No plan: no line process, no plan / efficiency row for it.
    assert.equal((await asA(() => rep.lineTracking(ORDER()))).rows.length, l3Before);
    // D: listed, marked without plan, with price and amount.
    const d = await asA(() => rep.processDetail({ ...NOV(), lineIds: [lines.L3] }));
    assert.equal(d.rows.length, 1);
    assert.deepEqual([d.rows[0].planned, d.rows[0].good, d.rows[0].unitPrice, d.rows[0].amount, d.rows[0].processId], [false, 40, 12.5, 500, sew]);
    // H: the line's production and expense; no plan, no efficiency.
    const h = (await asA(() => rep.lineEfficiency(NOV()))).lines.find((x: any) => x.lineId === lines.L3)!;
    assert.deepEqual([h.good, h.withoutPlan, h.planned, h.efficiency, h.amount, h.costPerPiece, h.activeDays], [40, 40, 0, null, 500, 12.5, 1]);
    // 2. An entry with no line and a price; one with neither.
    res = await save([{ date: '2026-11-11', sizes: { L: 10 }, unitPrice: 2 }, { date: '2026-11-11', sizes: { L: 3 } }]);
    // Expense: every Manufacturing IN entry, by line / order / process.
    const x = await asA(() => rep.expense(NOV()));
    const mine = x.rows.find((r: any) => r.id === e40.id)!;
    assert.deepEqual([mine.lineKind, mine.qty, mine.unitPrice, mine.amount], ['without-plan', 40, 12.5, 500]);
    const loose = x.rows.find((r: any) => r.qty === 10 && r.unitPrice === 2)!;
    assert.deepEqual([loose.lineKind, loose.lineId, loose.amount], ['none', null, 20]);
    assert.equal(x.rows.find((r: any) => r.qty === 3)!.amount, null, 'no price, no expense');
    const byL3 = x.byLine.find((r: any) => r.lineId === lines.L3)!;
    assert.deepEqual([byL3.qty, byL3.amount, byL3.avgPrice, byL3.withoutPlanQty], [40, 500, 12.5, 40]);
    assert.equal(x.byLine.find((r: any) => r.lineId == null)!.amount, 20);
    assert.ok(x.totals.unpriced >= 1);
    assert.equal(x.totals.amount, Math.round(x.rows.reduce((t: number, r: any) => t + (r.amount ?? 0), 0) * 100) / 100);
    assert.equal(x.byOrder.find((r: any) => r.workOrderId === wo.id)!.amount, x.totals.amount);
    assert.equal((await asA(() => rep.expense({ ...NOV(), lineIds: [lines.L3] }))).rows.length, 1);
    // 3. Move it to a planned line and back: the same link row each time.
    await save([{ ...e40, lineProcessId: sewL2, lineId: null }]);
    let ls = await link(e40.id);
    assert.deepEqual(ls.map((l) => [Number(l.lineProcessId), l.lineId]), [[sewL2, null]]);
    await save([{ ...e40, lineProcessId: null, lineId: lines.L3 }]);
    ls = await link(e40.id);
    assert.deepEqual(ls.map((l) => [l.lineProcessId, Number(l.lineId), l.id]), [[null, lines.L3, l40.id]]);
    // 4. A price change alone is saved and audited (with the amount); leaving the price out keeps it.
    await save([{ ...e40, unitPrice: 15 }]);
    const audit = await prisma.auditLog.findFirst({ where: { entityType: 'MA_WorkOrderProduction', entityId: String(e40.id) }, orderBy: { createdAt: 'desc' } });
    assert.deepEqual([(audit?.oldValues as any)?.['Manufacturing Entry']?.Amount, (audit?.newValues as any)?.['Manufacturing Entry']?.Amount], [500, 600]);
    await save([{ id: e40.id, date: '2026-11-10', sizes: { M: 40 } }]);
    const now = (await rows()).entries.find((e: any) => e.id === e40.id);
    assert.deepEqual([now.unitPrice, now.lineId, now.amount], [15, lines.L3, 600]);
    // 5. Refusals: a planned line chosen without its plan, an unknown line, a negative price, a line on OUT.
    await assert.rejects(save([{ ...now, lineId: lines.L1 }]), /choose the planned line/);
    await assert.rejects(save([{ ...now, lineId: 99999999 }]), /not a production line of this company/);
    await assert.rejects(save([{ ...now, unitPrice: -1 }]), /Unit Price/);
    await assert.rejects(save([{ date: '2026-11-12', sizes: { M: 1 }, lineId: lines.L3 }], [], 'out'), /only be chosen on a Manufacturing IN/);
    // OUT and Repair take a price too (each kind offers its own last price); the Expense report shows them by transaction.
    const out = await save([{ date: '2026-11-12', sizes: { M: 2 }, unitPrice: 9 }], [], 'out');
    const e2 = out.entries.find((e: any) => e.total === 2);
    assert.deepEqual([e2.unitPrice, e2.amount, out.defaultUnitPrice], [9, 18, 9]);
    assert.equal(e2.lineProcessId, undefined, 'still no line on OUT');
    const rs = await save([{ date: '2026-11-12', sizes: { L: 4 }, unitPrice: 3 }], [], 'repair-sent');
    assert.equal(rs.entries.find((e: any) => e.total === 4).amount, 12);
    assert.equal((await rows('repair-received')).defaultUnitPrice, null, 'no price yet for that kind');
    const ex = await asA(() => rep.expense(NOV()));
    assert.deepEqual([ex.rows.find((r: any) => r.id === e2.id)!.mode, ex.rows.find((r: any) => r.id === e2.id)!.amount], ['out', 18]);
    assert.equal(ex.byMode.find((m: any) => m.mode === 'out')!.amount, 18);
    assert.equal(ex.byMode.find((m: any) => m.mode === 'repair-sent')!.amount, 12);
    assert.equal(ex.totals.amount, Math.round(ex.byMode.reduce((t: number, m: any) => t + m.amount, 0) * 100) / 100);
    // Leaving the price out of an OUT save keeps it.
    await save([{ id: e2.id, date: '2026-11-12', sizes: { M: 2 } }], [], 'out');
    assert.equal((await rows('out')).entries.find((e: any) => e.id === e2.id).unitPrice, 9);
    // 6. A blank trailing row that carries only the offered price is not saved.
    const before = (await rows()).entries.length;
    await save([{ unitPrice: 15, sizes: {} }]);
    assert.equal((await rows()).entries.length, before);
    // 7. Deleting the entry removes its line link with a reason.
    await save([], [e40.id]);
    const [del] = await link(e40.id);
    assert.equal(del.deletedAt != null, true);
    assert.equal((await asA(() => rep.lineEfficiency(NOV()))).lines.some((x: any) => x.lineId === lines.L3), false);
  });

  test('permissions metadata (line-tna:read everywhere) and company isolation', async () => {
    const proto = LineTnaReportsController.prototype as any;
    for (const m of ['dashboard', 'orderLines', 'export', 'get']) {
      assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto[m]), [{ module: 'line-tna', action: 'read' }], m);
    }
    assert.equal((await asB(() => rep.lineTracking(ORDER()))).rows.length, 0);
    assert.deepEqual(await asB(() => rep.orderLines([wo.id])), {});
    assert.equal((await asB(() => rep.processDetail(NOV()))).rows.length, 0);
    assert.equal((await asB(() => rep.people(NOV()))).employees.length, 0);
    assert.equal((await asB(() => rep.dashboard(ORDER()))).kpis.processes, 0);
    assert.equal((await asB(() => rep.expense(NOV()))).rows.length, 0);
    assert.equal((await asB(() => rep.lineEfficiency(NOV()))).lines.length, 0);
  });
});
