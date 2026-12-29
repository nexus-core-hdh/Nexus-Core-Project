import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { companyBranchIds } from '../plm/plm-card-scope';
import { userGrants } from '../../common/security/user-permissions';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { baseQuantityJoinSql, baseQuantitySql, toBaseAmount } from './unit-conversion.util';
import { REQUIREMENT_TYPE } from './fabric-yarn-requirements.service';
import { ProductionTnaService } from './production-tna.service';
import { LineTnaService } from './line-tna.service';
import { localToday } from './production-tracking.service';
import {
  compareTasks, countTasks, documentTaskActual, inScope, lineTaskStatus, orderTaskStatus, taskDepartment,
  type LineProcessStatus, type Me, type ScopeCounts, type TaskAssignee, type TaskRow, type TaskScope, type WorkMode,
} from './task-center.calc';

// Production TNA → Task Center (user decisions 2026-12-28; rules in task-center.calc.ts). Read-only: every figure comes
// from ProductionTnaService.trackingReport (TNA vs Actual) and LineTnaService.gantt (Line-wise Gantt), so the three
// screens always agree; the people / departments come from the records' own Supervisor, Team, Resource and
// Department fields. Row actions (On Hold, milestone) call the existing Production TNA routes and permissions.

export const TC_READ = { module: 'task-center', action: 'read' };
export const TC_DEPARTMENT = { module: 'task-center', action: 'department' };
export const TC_COMPANY = { module: 'task-center', action: 'company' };

const num = (v: unknown) => (v == null ? null : Number(v));
const round4 = (n: number) => Math.round(n * 10000) / 10000;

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
        milestone: l.milestone, hasProduction: l.hasProduction, workMode: null, subcontractType: null, requirementType: null,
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
        // A line task is the line's own production (Line Daily), whatever the process card says.
        workMode: 'inhouse', subcontractType: null, requirementType: null,
        ...people_(lineAssign.get(Number(r.id))),
      });
    }
    // A line task carries its order's customer / style (from the order's TNA, when it has one).
    const orderInfo = new Map(report.orders.map((o) => [o.workOrderId, o]));
    for (const t of rows) if (t.kind === 'line') {
      const o = orderInfo.get(t.workOrderId);
      if (o) { t.customer = o.customer ?? null; t.style = o.style; t.tnaId = o.tnaId; t.tnaNo = o.tnaNo; }
    }
    await this.applyWorkModes(rows.filter((t) => t.kind === 'order'), today);
    return { rows, today, truncated: !!report.truncated || !!gantt.truncated };
  }

  /**
   * Phase 2 (user decisions 2026-12-29): the Process Card's "Work done by" decides where an order task's progress comes
   * from. In-house keeps TNA vs Actual's production figures. Subcontract = that Work Order's receipts of the card's
   * Subcontract Type: planned = Sent (134) − Sent Return (133), actual = Received (11). Purchase = the Work Order's
   * saved requirement of the card's type (MA_Requirement) vs its Purchase Receipts (2) of those same items.
   * Quantities are compared in each item's Base Unit (the unit shown only when every item shares one).
   */
  private async applyWorkModes(tasks: TaskRow[], today: string) {
    const processIds = [...new Set(tasks.map((t) => t.processId))];
    if (!processIds.length) return;
    const cards = new Map<number, { workMode: WorkMode | null; subcontractTypeId: number | null; subcontractTypeName: string | null; requirementType: string | null }>();
    for (const c of await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT c."legacyProcessId"::int AS pid, c."workMode", c."subcontractTypeId"::int AS "subcontractTypeId", c."requirementType", st."SubcontractTypeName" AS "subcontractTypeName"
      FROM "ProcessCard" c LEFT JOIN "MD_SubcontractType" st ON st."RecId" = c."subcontractTypeId"
      WHERE c."legacyProcessId" IN (${Prisma.join(processIds)})`)) {
      cards.set(Number(c.pid), { workMode: c.workMode ?? null, subcontractTypeId: num(c.subcontractTypeId), subcontractTypeName: c.subcontractTypeName ?? null, requirementType: c.requirementType ?? null });
    }
    for (const t of tasks) {
      const c = cards.get(t.processId);
      if (!c) continue;
      t.workMode = c.workMode;
      t.subcontractType = c.workMode === 'subcontract' && c.subcontractTypeId != null ? { id: c.subcontractTypeId, name: c.subcontractTypeName } : null;
      t.requirementType = c.workMode === 'inhouse' ? null : c.requirementType;
    }
    const sub = tasks.filter((t) => t.workMode === 'subcontract' && t.subcontractType);
    const pur = tasks.filter((t) => t.workMode === 'purchase' && t.requirementType && t.requirementType in REQUIREMENT_TYPE);
    if (!sub.length && !pur.length) return;
    const ctx = await currentLegacyCompany(this.prisma);
    // The Work Order of a receipt line: its own Work Order line, else its order line's Work Order.
    const lineWo = Prisma.sql`COALESCE(wwi."WorkOrderId", woi."ManufacturingOrderId", owi."WorkOrderId")`;
    const lineJoins = Prisma.sql`
      LEFT JOIN "MA_WorkOrderItem" wwi ON wwi."RecId" = ri."WorkOrderReceiptItemId"
      LEFT JOIN "IM_OrderReceiptItem" woi ON woi."RecId" = ri."OrderReceiptItemId"
      LEFT JOIN "MA_WorkOrderItem" owi ON owi."RecId" = woi."WorkOrderReceiptItemId"
      ${baseQuantityJoinSql(Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'ri')}
      LEFT JOIN LATERAL (
        SELECT usi."UnitCode"::text AS code FROM "IM_ItemUnitItemSize" iu JOIN "MD_UnitSetItem" usi ON usi."RecId" = iu."UnitItemId"
        WHERE iu."InventoryId" = ri."InventoryId" AND iu."IsDeleted" = 0 AND iu."IsMainUnit" = 1 LIMIT 1
      ) bu ON true`;
    const baseQty = baseQuantitySql(Prisma.sql`ri."Quantity"`, Prisma.sql`ri."InventoryId"`, Prisma.sql`ri."UnitId"`, 'ri');
    const unitOf = (codes: (string | null)[]) => { const u = [...new Set(codes)]; return u.length === 1 ? u[0] : null; };

    if (sub.length) {
      const woIds = [...new Set(sub.map((t) => t.workOrderId))];
      const typeIds = [...new Set(sub.map((t) => t.subcontractType!.id))];
      const sums = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT ${lineWo}::int AS wo, r."SubcontractTypeId"::int AS st, r."ReceiptType"::int AS rt, SUM(${baseQty})::float8 AS qty,
          to_char(MIN(r."ReceiptDate"), 'YYYY-MM-DD') AS first, to_char(MAX(r."ReceiptDate"), 'YYYY-MM-DD') AS last,
          array_agg(DISTINCT bu.code) AS units
        FROM "IM_Receipt" r JOIN "IM_ReceiptItem" ri ON ri."InventoryReceiptId" = r."RecId" AND COALESCE(ri."IsDeleted", 0) = 0
        ${lineJoins}
        WHERE r."IsDeleted" = 0 AND r."CompanyId" = ${ctx.legacyCompanyId} AND r."ReceiptType" IN (11, 133, 134)
          AND r."SubcontractTypeId" IN (${Prisma.join(typeIds)}) AND ${lineWo} IN (${Prisma.join(woIds)})
        GROUP BY 1, 2, 3`);
      for (const t of sub) {
        const of = (rt: number) => sums.find((s) => s.wo === t.workOrderId && s.st === t.subcontractType!.id && s.rt === rt);
        const sent = of(134), back = of(133), recv = of(11);
        const docs = [sent, back, recv].filter(Boolean);
        const planned = sent ? Number(sent.qty) - Number(back?.qty ?? 0) : null;
        const actual = Number(recv?.qty ?? 0);
        const dates = docs.flatMap((d) => [d.first, d.last]).filter(Boolean).sort();
        Object.assign(t, documentTaskActual({ planned, actual, firstDate: dates[0] ?? null, lastDate: recv?.last ?? null, plannedStart: t.plannedStart, plannedEnd: t.plannedEnd, today, onHold: t.onHold }));
        t.plannedQty = planned == null ? null : round4(planned);
        t.completedQty = round4(actual);
        t.unit = unitOf(docs.flatMap((d) => d.units ?? []));
        t.hasProduction = docs.length > 0;
      }
    }

    if (pur.length) {
      const woIds = [...new Set(pur.map((t) => t.workOrderId))];
      const types = [...new Set(pur.map((t) => REQUIREMENT_TYPE[t.requirementType as keyof typeof REQUIREMENT_TYPE]))];
      // The saved requirement is in the item's Requirement Calculation unit (UseForRecipe) → to its Base Unit.
      const req = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT wi."WorkOrderId"::int AS wo, q."RequirementType"::int AS rt, q."InventoryId"::int AS inv, SUM(q."Quantity")::float8 AS qty,
          ru."UnitFactor"::float8 AS f, ru."UnitDivisor"::float8 AS d, bu.code AS unit
        FROM "MA_Requirement" q JOIN "MA_WorkOrderItem" wi ON wi."RecId" = q."WorkOrderItemId"
        JOIN "MA_WorkOrder" w ON w."RecId" = wi."WorkOrderId" AND w."CompanyId" = ${ctx.legacyCompanyId}
        LEFT JOIN LATERAL (SELECT u."UnitFactor", u."UnitDivisor" FROM "IM_ItemUnitItemSize" u
          WHERE u."InventoryId" = q."InventoryId" AND u."IsDeleted" = 0 AND u."InUse" = 1 AND u."UseForRecipe" = 1 LIMIT 1) ru ON true
        LEFT JOIN LATERAL (SELECT usi."UnitCode"::text AS code FROM "IM_ItemUnitItemSize" iu JOIN "MD_UnitSetItem" usi ON usi."RecId" = iu."UnitItemId"
          WHERE iu."InventoryId" = q."InventoryId" AND iu."IsDeleted" = 0 AND iu."IsMainUnit" = 1 LIMIT 1) bu ON true
        WHERE q."IsDeleted" = 0 AND q."InventoryId" IS NOT NULL AND q."RequirementType" IN (${Prisma.join(types)}) AND wi."WorkOrderId" IN (${Prisma.join(woIds)})
        GROUP BY 1, 2, 3, 5, 6, 7`);
      const invIds = [...new Set(req.map((r) => r.inv))];
      const recv = invIds.length ? await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT ${lineWo}::int AS wo, ri."InventoryId"::int AS inv, SUM(${baseQty})::float8 AS qty,
          to_char(MIN(r."ReceiptDate"), 'YYYY-MM-DD') AS first, to_char(MAX(r."ReceiptDate"), 'YYYY-MM-DD') AS last
        FROM "IM_Receipt" r JOIN "IM_ReceiptItem" ri ON ri."InventoryReceiptId" = r."RecId" AND COALESCE(ri."IsDeleted", 0) = 0
        ${lineJoins}
        WHERE r."IsDeleted" = 0 AND r."CompanyId" = ${ctx.legacyCompanyId} AND r."ReceiptType" = 2
          AND ri."InventoryId" IN (${Prisma.join(invIds)}) AND ${lineWo} IN (${Prisma.join(woIds)})
        GROUP BY 1, 2`) : [];
      for (const t of pur) {
        const rt = REQUIREMENT_TYPE[t.requirementType as keyof typeof REQUIREMENT_TYPE];
        const items = new Map<number, { req: number; unit: string | null }>();
        for (const r of req) if (r.wo === t.workOrderId && r.rt === rt) {
          const q = toBaseAmount(Number(r.qty), r.f, r.d);
          const cur = items.get(r.inv);
          items.set(r.inv, { req: (cur?.req ?? 0) + q, unit: r.unit ?? null });
        }
        let planned = 0, actual = 0, measured = 0, first: string | null = null, last: string | null = null;
        for (const [inv, it] of items) {
          const got = recv.find((x) => x.wo === t.workOrderId && x.inv === inv);
          const q = Number(got?.qty ?? 0);
          planned += it.req; actual += q; measured += Math.min(q, it.req);
          if (got?.first && (!first || got.first < first)) first = got.first;
          if (got?.last && (!last || got.last > last)) last = got.last;
        }
        Object.assign(t, documentTaskActual({ planned: items.size ? planned : null, actual, measured, firstDate: first, lastDate: last, plannedStart: t.plannedStart, plannedEnd: t.plannedEnd, today, onHold: t.onHold }));
        t.plannedQty = items.size ? round4(planned) : null;
        t.completedQty = round4(actual);
        t.unit = unitOf([...items.values()].map((i) => i.unit));
        t.hasProduction = actual > 0;
      }
    }
  }
}
