import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { companyBranchIds } from '../plm/plm-card-scope';
import { userGrants } from '../../common/security/user-permissions';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { ProductionTnaService } from './production-tna.service';
import { LineTnaService } from './line-tna.service';
import { localToday } from './production-tracking.service';
import {
  compareTasks, countTasks, inScope, lineTaskStatus, orderTaskStatus, taskDepartment,
  type LineProcessStatus, type Me, type ScopeCounts, type TaskAssignee, type TaskRow, type TaskScope,
} from './task-center.calc';

// Production TNA → Task Center (user decisions 2026-12-28; rules in task-center.calc.ts). Read-only: every figure comes
// from ProductionTnaService.trackingReport (TNA vs Actual) and LineTnaService.gantt (Line-wise Gantt), so the three
// screens always agree; the people / departments come from the records' own Supervisor, Team, Resource and
// Department fields. Row actions (On Hold, milestone) call the existing Production TNA routes and permissions.

export const TC_READ = { module: 'task-center', action: 'read' };
export const TC_DEPARTMENT = { module: 'task-center', action: 'department' };
export const TC_COMPANY = { module: 'task-center', action: 'company' };

const num = (v: unknown) => (v == null ? null : Number(v));

interface Assign {
  departmentCardId: string | null; supervisorEmployeeId: string | null; teamId: number | null;
  resourceId: number | null; resourceName: string | null; resourceEmployeeId: string | null; resourceDepartmentId: string | null;
  processDepartmentId: string | null; lineDepartmentId?: string | null;
}

@Injectable()
export class TaskCenterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tna: ProductionTnaService,
    private readonly lineTna: LineTnaService,
  ) {}

  /** The signed-in user's Employee Card (its "Login User"), within the company. Null = not linked. */
  async me(userId: string) {
    const ctx = await currentLegacyCompany(this.prisma);
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    if (!branches.length) return null;
    const [e] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT e.id, e.name, e."employeeNumber", e."departmentId", d.name AS "departmentName"
      FROM "EmployeeCard" e LEFT JOIN "DepartmentCard" d ON d.id = e."departmentId"
      WHERE e."userId" = ${userId} AND e."isActive" AND e."branchId" IN (${Prisma.join(branches)})
      ORDER BY e."createdAt" LIMIT 1`);
    return e ? { id: e.id as string, name: e.name as string, employeeNumber: e.employeeNumber as string, departmentId: (e.departmentId ?? null) as string | null, departmentName: (e.departmentName ?? null) as string | null } : null;
  }

  async access(userId: string) {
    const { permissions: g } = await userGrants(this.prisma, userId);
    const read = g.has('task-center:read');
    return {
      read, department: read && g.has('task-center:department'), company: read && g.has('task-center:company'),
      // The existing Production TNA rights the row actions need.
      holdAndMilestone: g.has('production-tna:update'), openTna: g.has('production-tna:read'), openLineDaily: g.has('line-tna:read'),
      // "Production Entry" (Order Manufacturing Entry): saving an IN / OUT entry needs one of these.
      productionEntry: g.has('order-manufacturing:create') || g.has('order-manufacturing:update'),
      employee: read ? await this.me(userId) : null,
    };
  }

  /** Tasks of one scope, plus the counts of every scope the user may see (the tab cards). */
  async tasks(scope: TaskScope, userId: string) {
    const acc = await this.access(userId);
    if (scope === 'department' && !acc.department) throw new ForbiddenException('Department tasks need the "Department tasks" right on Task Center');
    if (scope === 'company' && !acc.company) throw new ForbiddenException('Company tasks need the "Company tasks" right on Task Center');
    const me: Me | null = acc.employee ? { employeeId: acc.employee.id, departmentId: acc.employee.departmentId } : null;
    const { rows, today, truncated } = await this.allTasks();
    const of = (s: TaskScope) => rows.filter((r) => inScope(r, s, me));
    const counts: Partial<Record<TaskScope, ScopeCounts>> = { my: countTasks(of('my'), today) };
    if (acc.department) counts.department = countTasks(of('department'), today);
    if (acc.company) counts.company = countTasks(rows, today);
    const list = of(scope).sort(compareTasks);
    return {
      scope, today, truncated, employee: acc.employee, counts,
      tasks: list.map(({ employeeIds: _a, employeeDepartmentIds: _b, ...t }) => ({ ...t, mine: !!me && _a.includes(me.employeeId) })),
    };
  }

  /** Every task of the company (Order TNA processes + approved Line-wise processes). */
  private async allTasks(): Promise<{ rows: TaskRow[]; today: string; truncated: boolean }> {
    const [report, gantt] = await Promise.all([this.tna.trackingReport({}), this.lineTna.gantt({})]);
    const today = report.today ?? localToday();
    const orderLineIds = report.orders.flatMap((o) => o.lines.map((l) => l.id));
    const lineRows = gantt.rows;
    const lineIds = lineRows.map((r: any) => Number(r.id));

    const orderAssign = new Map<number, Assign>();
    if (orderLineIds.length) {
      for (const r of sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT l.id, l."departmentCardId", l."supervisorEmployeeId", l."teamId", l."resourceId"::int AS "resourceId", r."Explanation" AS "resourceName",
          r."EmployeeCardId" AS "resourceEmployeeId", r."DepartmentCardId" AS "resourceDepartmentId", pc."departmentId" AS "processDepartmentId"
        FROM "WorkOrderTnaLine" l
        LEFT JOIN "MA_Resource" r ON r."RecId" = l."resourceId"
        LEFT JOIN LATERAL (SELECT c."departmentId" FROM "ProcessCard" c WHERE c."legacyProcessId" = l."processId" AND c."departmentId" IS NOT NULL ORDER BY c.code LIMIT 1) pc ON true
        WHERE l.id IN (${Prisma.join(orderLineIds)})`)) as any[]) orderAssign.set(Number(r.id), { ...r, teamId: num(r.teamId), resourceId: num(r.resourceId) });
    }
    const lineAssign = new Map<number, Assign>();
    if (lineIds.length) {
      for (const r of sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT lp.id, lp."departmentCardId", lp."supervisorEmployeeId", lp."teamId", lp."resourceId"::int AS "resourceId", r."Explanation" AS "resourceName",
          r."EmployeeCardId" AS "resourceEmployeeId", r."DepartmentCardId" AS "resourceDepartmentId", pc."departmentId" AS "processDepartmentId",
          ml."DepartmentCardId" AS "lineDepartmentId"
        FROM "WorkOrderLineProcess" lp
        JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
        LEFT JOIN "MA_Line" ml ON ml."RecId" = a."lineId"
        LEFT JOIN "MA_Resource" r ON r."RecId" = lp."resourceId"
        LEFT JOIN LATERAL (SELECT c."departmentId" FROM "ProcessCard" c WHERE c."legacyProcessId" = lp."processId" AND c."departmentId" IS NOT NULL ORDER BY c.code LIMIT 1) pc ON true
        WHERE lp.id IN (${Prisma.join(lineIds)})`)) as any[]) lineAssign.set(Number(r.id), { ...r, teamId: num(r.teamId), resourceId: num(r.resourceId) });
    }

    // Teams, employees and departments named anywhere above.
    const all = [...orderAssign.values(), ...lineAssign.values()];
    const teamIds = [...new Set(all.map((a) => a.teamId).filter((x): x is number => x != null))];
    const teams = new Map<number, { name: string; employeeIds: string[] }>();
    if (teamIds.length) {
      for (const t of await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT t.id, t.name, t."supervisorEmployeeId", COALESCE(array_agg(m."employeeCardId") FILTER (WHERE m."employeeCardId" IS NOT NULL), '{}') AS members
        FROM "ProductionTeam" t LEFT JOIN "ProductionTeamMember" m ON m."teamId" = t.id
        WHERE t.id IN (${Prisma.join(teamIds)}) GROUP BY t.id`)) {
        teams.set(Number(t.id), { name: t.name, employeeIds: [...new Set([t.supervisorEmployeeId, ...(t.members ?? [])].filter(Boolean) as string[])] });
      }
    }
    const empIds = [...new Set([
      ...all.flatMap((a) => [a.supervisorEmployeeId, a.resourceEmployeeId]),
      ...[...teams.values()].flatMap((t) => t.employeeIds),
    ].filter(Boolean) as string[])];
    const people = new Map<string, { name: string; departmentId: string | null }>();
    if (empIds.length) {
      for (const e of await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT id, name, "departmentId" FROM "EmployeeCard" WHERE id IN (${Prisma.join(empIds)})`)) {
        people.set(e.id, { name: e.name, departmentId: e.departmentId ?? null });
      }
    }
    const deptOf = (a: Assign | undefined) => taskDepartment([a?.departmentCardId, a?.lineDepartmentId, a?.resourceDepartmentId, a?.processDepartmentId,
      a?.supervisorEmployeeId ? people.get(a.supervisorEmployeeId)?.departmentId : null]);
    const deptIds = [...new Set([...orderAssign.values(), ...lineAssign.values()].map(deptOf).filter(Boolean) as string[])];
    const depts = new Map<string, string>();
    if (deptIds.length) for (const d of await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT id, name FROM "DepartmentCard" WHERE id IN (${Prisma.join(deptIds)})`)) depts.set(d.id, d.name);

    const people_ = (a: Assign | undefined) => {
      const assignees: TaskAssignee[] = [];
      if (a?.supervisorEmployeeId) assignees.push({ kind: 'supervisor', id: a.supervisorEmployeeId, name: people.get(a.supervisorEmployeeId)?.name ?? 'Employee', employeeIds: [a.supervisorEmployeeId] });
      if (a?.teamId != null && teams.has(a.teamId)) assignees.push({ kind: 'team', id: String(a.teamId), name: teams.get(a.teamId)!.name, employeeIds: teams.get(a.teamId)!.employeeIds });
      if (a?.resourceId != null) assignees.push({ kind: 'resource', id: String(a.resourceId), name: a.resourceName ?? `Resource ${a.resourceId}`, employeeIds: a.resourceEmployeeId ? [a.resourceEmployeeId] : [] });
      const employeeIds = [...new Set(assignees.flatMap((x) => x.employeeIds))];
      const employeeDepartmentIds = [...new Set(employeeIds.map((id) => people.get(id)?.departmentId).filter(Boolean) as string[])];
      const d = deptOf(a);
      return { assignees, employeeIds, employeeDepartmentIds, department: d ? { id: d, name: depts.get(d) ?? 'Department' } : null };
    };

    const rows: TaskRow[] = [];
    for (const o of report.orders) for (const l of o.lines) {
      rows.push({
        key: `order:${l.id}`, kind: 'order', id: l.id, workOrderId: o.workOrderId, workOrderNo: o.workOrderNo, customer: o.customer ?? null, style: o.style,
        deliveryDate: o.deliveryDate ?? null, tnaId: o.tnaId, tnaNo: o.tnaNo, itemNo: l.itemNo, processId: l.processId, processCode: l.processCode ?? null,
        processName: l.processName, activity: l.activityExplanation ?? null, line: null,
        plannedStart: l.plannedStart, plannedEnd: l.plannedEnd, actualStart: l.actualStart, actualEnd: l.actualEnd,
        plannedQty: l.plannedQty == null ? null : Number(l.plannedQty), completedQty: l.completedQty == null ? null : Number(l.completedQty), unit: l.unit ?? null,
        progress: l.status === 'completed' ? 100 : l.completion == null ? null : Math.max(0, Math.min(100, Math.round(Number(l.completion)))),
        status: orderTaskStatus(l.status), delayDays: Number(l.delayDays ?? 0) || 0, onHold: l.onHold, holdReason: l.holdReason,
        milestone: l.milestone, hasProduction: l.hasProduction,
        ...people_(orderAssign.get(l.id)),
      });
    }
    for (const r of lineRows as any[]) {
      const status = lineTaskStatus(r.status as LineProcessStatus);
      const pct = r.lineActual?.percent ?? r.orderActual?.percent ?? null;
      rows.push({
        key: `line:${r.id}`, kind: 'line', id: Number(r.id), workOrderId: Number(r.workOrderId), workOrderNo: r.workOrderNo ?? null,
        customer: null, style: { code: null, name: null }, deliveryDate: r.deliveryDate ?? null, tnaId: null, tnaNo: null,
        itemNo: Number(r.itemNo), processId: Number(r.processId), processCode: r.processCode ?? null, processName: r.processName ?? `Process ${r.processId}`, activity: null,
        line: { id: Number(r.lineId), code: r.lineCode ?? null, name: r.lineName ?? null, quantity: r.lineQty == null ? null : Number(r.lineQty) },
        plannedStart: r.plannedStart, plannedEnd: r.plannedEnd,
        actualStart: r.lineActual?.start ?? r.orderActual?.start ?? null,
        actualEnd: status === 'completed' ? (r.lineActual?.last ?? r.orderActual?.end ?? null) : null,
        plannedQty: r.plannedQty == null ? null : Number(r.plannedQty), completedQty: r.lineActual ? Number(r.lineActual.good) : null, unit: r.unitCode ?? null,
        progress: status === 'completed' ? 100 : pct == null ? null : Math.max(0, Math.min(100, Math.round(Number(pct)))),
        status, delayDays: Number(r.delayDays ?? 0) || 0, onHold: false, holdReason: null, milestone: null, hasProduction: !!r.lineActual?.entries,
        ...people_(lineAssign.get(Number(r.id))),
      });
    }
    // A line task carries its order's customer / style (from the order's TNA, when it has one).
    const orderInfo = new Map(report.orders.map((o) => [o.workOrderId, o]));
    for (const t of rows) if (t.kind === 'line') {
      const o = orderInfo.get(t.workOrderId);
      if (o) { t.customer = o.customer ?? null; t.style = o.style; t.tnaId = o.tnaId; t.tnaNo = o.tnaNo; }
    }
    return { rows, today, truncated: !!report.truncated || !!gantt.truncated };
  }
}
