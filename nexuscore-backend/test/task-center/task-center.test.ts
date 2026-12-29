// Production TNA → Task Center — the REAL services over the throwaway test database: tasks are the Order TNA processes
// and approved Line-wise processes (no task table); My = the user's Employee Card is the supervisor / in the team /
// the resource's employee; Department = the Employee Card's department; Company = all; scope rights; status from
// production entries + On Hold; Employee Card "Login User" validation; permissions metadata; company isolation.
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
import { TaskCenterController } from '../../src/modules/legacy-erp/task-center.controller';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PERMISSIONS_KEY } from '../../src/common/decorators/permissions.decorator';
import { invalidateAccessCache } from '../../src/common/security/user-permissions';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';
import { compareTasks, countTasks, inScope, lineTaskStatus, orderTaskStatus } from '../../src/modules/legacy-erp/task-center.calc';

let prisma: PrismaService;
let tna: ProductionTnaService;
let lt: LineTnaService;
let tc: TaskCenterService;
let defs: PlmDefinitionsService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
let companyId: string;
let branchId: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);
const START = '2027-01-04';

// People: a cutting supervisor, a stitching supervisor + a team member, a resource's employee, and a manager.
const U: Record<string, string> = {};
const E: Record<string, string> = {};
let cutDep: string, sewDep: string;
let cut: number, sew: number, pack: number, resourceId: number;
let wo: { id: number; no: string; entry: (processId: number, m: number, date: string) => Promise<void> };

async function role(name: string, perms: [string, string][]) {
  const ids: string[] = [];
  for (const [module, action] of perms) {
    ids.push((await prisma.permission.upsert({ where: { module_action: { module, action } }, create: { module, action }, update: {}, select: { id: true } })).id);
  }
  return (await prisma.role.create({ data: { name: `${name} ${RUN}`, permissions: { create: ids.map((permissionId) => ({ permissionId })) } } })).id;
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
  lt = new LineTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  tc = new TaskCenterService(prisma, tna, lt);
  defs = new PlmDefinitionsService(prisma);

  const company = await prisma.company.create({ data: { name: `Task Center Co ${RUN}` } });
  companyId = company.id;
  branchId = (await prisma.branch.create({ data: { companyId, name: 'Main' } })).id;
  await calendar.setWorkingDays(companyId, [0, 1, 2, 3, 4, 5, 6]);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${companyId}-b`, legacyCompanyId: bId, workplaceId: bWp };

  const reader = await role('Task reader', [['task-center', 'read']]);
  const deptLead = await role('Task dept', [['task-center', 'read'], ['task-center', 'department']]);
  const manager = await role('Task manager', [['task-center', 'read'], ['task-center', 'department'], ['task-center', 'company']]);
  const enterer = await role('Task enterer', [['task-center', 'read'], ['order-manufacturing', 'create']]);
  for (const [k, r] of [['cutter', reader], ['sewer', deptLead], ['member', reader], ['operator', enterer], ['manager', manager], ['nobody', null], ['unlinked', reader]] as const) {
    U[k] = (await prisma.user.create({ data: { companyId, name: `${k} ${RUN}`, email: `tc-${k}-${RUN}@test.invalid`, password: 'x' } })).id;
    if (r) await prisma.userRole.create({ data: { userId: U[k], roleId: r } });
  }
  invalidateAccessCache();
  cutDep = (await prisma.departmentCard.create({ data: { name: 'Cutting', code: uniq('DC'), branchId } })).id;
  sewDep = (await prisma.departmentCard.create({ data: { name: 'Stitching', code: uniq('DS'), branchId } })).id;
  const emp = async (k: string, dep: string) => { E[k] = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: `Emp ${k}`, departmentId: dep, branchId, userId: U[k] ?? null } })).id; };
  await emp('cutter', cutDep); await emp('sewer', sewDep); await emp('member', sewDep); await emp('operator', cutDep); await emp('manager', sewDep);
  const proc = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  cut = await proc('Cutting'); sew = await proc('Sewing'); pack = await proc('Packing');
  // The resource's employee is the operator (Resource Cards "Employee").
  resourceId = await one(Prisma.sql`INSERT INTO "MA_Resource" ("CompanyId", "ResourceCode", "Explanation", "ResourceType", "IsDeleted", "InUse", "EmployeeCardId")
    VALUES (1, ${uniq('R').slice(0, 20)}, 'Cutting Table 1', 3, 0, 1, ${E.operator}) RETURNING "RecId" AS id`);
  const customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "IsDeleted") VALUES (1, ${uniq('C')}, 'Buyer TC', 1, 0) RETURNING "RecId" as id`);

  const no = uniq('SO');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "CurrentAccountId", "IsDeleted")
    VALUES (1, ${no}, ${START}::date, '2027-01-28'::date, ${customer}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const variant = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, 'NAVY‖M', 1000, 1, 0) RETURNING "RecId" as id`);
  const factory = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory', 0) RETURNING "RecId" as id`);
  wo = {
    id, no,
    entry: async (processId: number, m: number, date: string) => {
      const pid = await one(Prisma.sql`
        INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
        VALUES (${itemId}, ${processId}, ${factory}, 1, 0, 1, ${date}::date, 0) RETURNING "RecId" as id`);
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant}, ${m}, 0)`;
    },
  };
});
after(async () => { await prisma.$disconnect(); });

const mine = (r: { tasks: any[] }) => r.tasks.filter((t) => t.workOrderId === wo.id);
const names = (r: { tasks: any[] }) => mine(r).map((t) => `${t.kind}:${t.processName.replace(` ${RUN}`, '')}`).sort();

describe('Task Center (test database)', () => {
  let teamId: number;

  test('1. pure rules: status mapping, scope, counts, urgency order', () => {
    assert.equal(orderTaskStatus('delayed'), 'overdue');
    assert.equal(orderTaskStatus('on-hold'), 'on-hold');
    assert.equal(lineTaskStatus('due'), 'not-started');
    assert.equal(lineTaskStatus('planned'), 'not-started');
    assert.equal(lineTaskStatus('delayed'), 'overdue');
    const t = { employeeIds: ['e1'], employeeDepartmentIds: ['d2'], department: { id: 'd1', name: 'D1' } };
    assert.equal(inScope(t, 'my', { employeeId: 'e1', departmentId: null }), true);
    assert.equal(inScope(t, 'my', { employeeId: 'e2', departmentId: 'd1' }), false);
    assert.equal(inScope(t, 'department', { employeeId: 'e2', departmentId: 'd1' }), true, 'the task\'s own department');
    assert.equal(inScope(t, 'department', { employeeId: 'e2', departmentId: 'd2' }), true, 'one of its people works there');
    assert.equal(inScope(t, 'department', { employeeId: 'e2', departmentId: 'd3' }), false);
    assert.equal(inScope(t, 'my', null), false, 'no linked employee → no My tasks');
    assert.equal(inScope(t, 'company', null), true);
    const c = countTasks([{ status: 'completed', actualEnd: '2027-01-05' }, { status: 'completed', actualEnd: '2027-01-04' }, { status: 'overdue', actualEnd: null }], '2027-01-05');
    assert.deepEqual([c.total, c.completed, c.completedToday, c.overdue], [3, 2, 1, 1]);
    const sorted = [
      { status: 'completed', plannedEnd: '2027-01-01', workOrderNo: 'A', itemNo: 1 },
      { status: 'not-started', plannedEnd: '2027-01-09', workOrderNo: 'A', itemNo: 2 },
      { status: 'overdue', plannedEnd: '2027-01-08', workOrderNo: 'A', itemNo: 3 },
      { status: 'not-started', plannedEnd: '2027-01-03', workOrderNo: 'A', itemNo: 4 },
    ].sort(compareTasks as any).map((x) => x.itemNo);
    assert.deepEqual(sorted, [3, 4, 2, 1]);
  });

  test('2. Employee Card Login User: same company only, one login = one employee, list shows the login', async () => {
    const other = await prisma.company.create({ data: { name: `Other TC ${RUN}` } });
    const stranger = (await prisma.user.create({ data: { companyId: other.id, name: 'stranger', email: `tc-x-${RUN}@test.invalid`, password: 'x' } })).id;
    const me = { companyId, branchId };
    await assert.rejects(defs.masterUpdateData('employeeCard', E.manager, { userId: stranger }, me), /not a user of this company/);
    await assert.rejects(defs.masterUpdateData('employeeCard', E.manager, { userId: U.cutter }, me), /already linked to employee/);
    await assert.rejects(defs.masterCreateData('employeeCard', { name: 'x', employeeNumber: uniq('E'), departmentId: cutDep, userId: U.sewer }, me), /already linked/);
    // Saving the same card with its own login, or clearing it, is fine; a blank value clears.
    assert.equal((await defs.masterUpdateData('employeeCard', E.cutter, { userId: U.cutter }, me)).userId, U.cutter);
    assert.equal((await defs.masterUpdateData('employeeCard', E.cutter, { userId: '' }, me)).userId, null);
    const list = await defs.listEmployees(undefined, undefined, { branchId });
    assert.equal(list.find((e: any) => e.id === E.cutter)!.loginUser!.id, U.cutter);
    const logins = await defs.loginUsers(me);
    assert.equal(logins.find((u) => u.id === U.unlinked)!.employee, null);
    assert.equal(logins.find((u) => u.id === U.sewer)!.employee!.id, E.sewer);
    assert.ok(!logins.some((u) => u.id === stranger), 'another company\'s logins are not offered');
  });

  test('3. Order TNA processes are tasks: supervisor / resource employee / department decide My and Department', async () => {
    const t = await asA(() => tna.create({
      explanation: `TC ${RUN}`, lines: [
        { processId: cut, activityExplanation: 'Lay & Cut', durationDays: 2, supervisorEmployeeId: E.cutter, resourceId },
        { processId: sew, activityExplanation: 'Stitching', durationDays: 3, previousOrderNo: '1', departmentCardId: sewDep },
        { processId: pack, activityExplanation: 'Packing', durationDays: 1, previousOrderNo: '2' },
      ],
    }, U.manager));
    await asA(() => tna.assign(t.id, { workOrderId: wo.id, startDate: START }, U.manager));

    const cutter = await asA(() => tc.tasks('my', U.cutter));
    assert.equal(cutter.employee!.id, E.cutter);
    assert.deepEqual(names(cutter), ['order:Cutting']);
    const task = mine(cutter)[0];
    assert.equal(task.activity, 'Lay & Cut');
    assert.equal(task.department!.name, 'Cutting', "the supervisor's department when the process names none");
    assert.deepEqual(task.assignees.map((a: any) => `${a.kind}:${a.name}`), ['supervisor:Emp cutter', 'resource:Cutting Table 1']);
    assert.equal(task.mine, true);
    assert.equal(task.plannedStart, START);
    assert.equal(task.status, 'not-started');
    assert.equal(task.tnaNo, t.tnaNo);
    // The resource's employee has it too.
    assert.deepEqual(names(await asA(() => tc.tasks('my', U.operator))), ['order:Cutting']);
    // The stitching lead has no task of their own yet, but Stitching's process is their department's.
    assert.deepEqual(names(await asA(() => tc.tasks('my', U.sewer))), []);
    const dept = await asA(() => tc.tasks('department', U.sewer));
    assert.deepEqual(names(dept), ['order:Sewing']);
    assert.ok(dept.counts.department && !dept.counts.company, 'counts only for the scopes the user holds');
    // Company: every process of the order, including the one nobody is named on.
    const all = await asA(() => tc.tasks('company', U.manager));
    assert.deepEqual(names(all), ['order:Cutting', 'order:Packing', 'order:Sewing']);
    assert.equal(mine(all).find((x) => x.processName.startsWith('Packing'))!.department, null);
  });

  test('4. rights: Department / Company refused without their right; a login without an Employee Card has no My tasks', async () => {
    await assert.rejects(asA(() => tc.tasks('department', U.cutter)), (e: any) => e.status === 403 && /Department tasks/.test(e.message));
    await assert.rejects(asA(() => tc.tasks('company', U.sewer)), (e: any) => e.status === 403 && /Company tasks/.test(e.message));
    const none = await asA(() => tc.tasks('my', U.unlinked));
    assert.equal(none.employee, null);
    assert.equal(none.tasks.length, 0);
    const acc = await asA(() => tc.access(U.nobody));
    assert.deepEqual([acc.read, acc.department, acc.company, acc.employee], [false, false, false, null]);
    const m = await asA(() => tc.access(U.manager));
    assert.deepEqual([m.read, m.department, m.company], [true, true, true]);
    // "Production Entry" (Order Manufacturing Entry) needs an order-manufacturing write right.
    assert.equal(m.productionEntry, false);
    assert.equal((await asA(() => tc.access(U.operator))).productionEntry, true);
    // The guard metadata: each scope route needs its own right.
    const meta = (h: string) => Reflect.getMetadata(PERMISSIONS_KEY, (TaskCenterController.prototype as any)[h]).map((p: any) => `${p.module}:${p.action}`);
    assert.deepEqual(meta('my'), ['task-center:read']);
    assert.deepEqual(meta('department'), ['task-center:read', 'task-center:department']);
    assert.deepEqual(meta('company'), ['task-center:read', 'task-center:company']);
  });

  test('5. status follows production entries and On Hold (nothing of its own); counts + completed today', async () => {
    await wo.entry(cut, 1000, START);
    const rows = mine(await asA(() => tc.tasks('company', U.manager)));
    const cutting = rows.find((x) => x.processName.startsWith('Cutting'))!;
    assert.equal(cutting.status, 'completed');
    assert.equal(cutting.progress, 100);
    assert.equal(cutting.actualEnd, START);
    assert.equal(cutting.hasProduction, true);
    const sewing = rows.find((x) => x.processName.startsWith('Sewing'))!;
    await asA(() => tna.setHold(sewing.id, { onHold: true, reason: 'Waiting for trims' }, U.manager));
    const after = mine(await asA(() => tc.tasks('department', U.sewer)))[0];
    assert.equal(after.status, 'on-hold');
    assert.equal(after.holdReason, 'Waiting for trims');
    const c = (await asA(() => tc.tasks('company', U.manager))).counts.company!;
    assert.ok(c.onHold >= 1 && c.completed >= 1);
  });

  test('6. Line-wise processes are tasks too: line supervisor + team members; company isolation', async () => {
    teamId = Number((await asA(() => lt.saveTeam(null, { code: uniq('T').slice(0, 20), name: 'Stitch Team', supervisorEmployeeId: E.sewer, memberIds: [E.member] }, U.manager))).id);
    const line = await asA(() => lt.saveLine(null, { code: uniq('L').slice(0, 25), name: 'Line 03', dailyCapacity: 500, departmentCardId: sewDep }, U.manager));
    await asA(() => lt.saveDrafts(wo.id, { allocations: [{ lineId: Number(line.id), quantity: 1000, plannedStart: START, teamId, skipItemNos: [1, 3] }] }, U.manager));
    await asA(() => lt.approve(wo.id, { confirm: true }, U.manager));
    const member = await asA(() => tc.tasks('my', U.member));
    assert.deepEqual(names(member), ['line:Sewing'], 'a team member sees the line process of their team');
    const lineTask = mine(member)[0];
    assert.equal(lineTask.line.name, 'Line 03');
    assert.equal(lineTask.department!.name, 'Stitching');
    assert.equal(lineTask.tnaNo != null, true, "the order's TNA is shown on a line task");
    assert.ok(lineTask.assignees.some((a: any) => a.kind === 'team' && a.name === 'Stitch Team'));
    // The team supervisor has it as theirs; the department sees the order process and the line process.
    assert.deepEqual(names(await asA(() => tc.tasks('my', U.sewer))), ['line:Sewing']);
    assert.deepEqual(names(await asA(() => tc.tasks('department', U.sewer))), ['line:Sewing', 'order:Sewing']);
    // Company B sees none of company A's tasks.
    assert.equal(mine(await asB(() => tc.tasks('company', U.manager))).length, 0);
  });
});
