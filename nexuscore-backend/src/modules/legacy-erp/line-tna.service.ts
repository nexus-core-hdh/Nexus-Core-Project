import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { companyBranchIds } from '../plm/plm-card-scope';
import { toDayNumber } from '../plm/sample-flow-schedule';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyCompanyContext } from './legacy-company-context.service';
import { sanitizeRawRow } from './raw-row.util';
import { WorkOrderService } from './work-order.service';
import { ProductionPlanService, writePlanRows } from './production-plan.service';
import { ProductionTrackingService, localToday } from './production-tracking.service';
import { productionTnaReady } from './production-tna-schema';
import {
  WorkingCalendar, parsePredecessorList, processSpan, scheduleNetwork, skipProcesses,
  type DepCondition, type Dependency, type DurationRule, type ScheduleNode,
} from './line-tna-schedule';
import { allocationStarted, emptyProgress, lineDailyReady, lineProgress, lineStatus } from './line-tna-progress';

// Line-wise Production TNA, Phase A (user decisions 2026-12-19, memory line-wise-tna-decisions;
// docs/LINE_WISE_TNA_IMPLEMENTATION_MAP.md). Migration 20261219000000_line_wise_tna (raw SQL, like Production TNA).
//
//   Production Lines   the legacy master MA_Line (+ MA_LineItem = the machines / resources on the line), company-owned,
//                      soft-deleted like every legacy master. Daily Capacity, Department, Supervisor, Team are the new
//                      columns. A line with live allocations cannot be deleted.
//   Teams              ProductionTeam (+ members = Employee Cards of this company).
//   Allocation         an order's quantity per production line, on the order's active TNA assignment (WorkOrderTna).
//                      Drafts are edited freely; the total of drafts + approved never exceeds the order quantity
//                      (Production Tracking's order quantity). Optional processes may be skipped per line; processes
//                      whose quantity basis is "manual" take the line's planned quantity from the planner.
//   Approve            generates the line's own process records (WorkOrderLineProcess) from the order's TNA snapshot,
//                      with the dependencies of THAT line only (no cross-line links), scheduled by line-tna-schedule.ts
//                      (duration rule, capacity, working days, FS/SS/FF/SF + lag, AND/OR, critical path). The order's
//                      Production Plan (MA_WorkOrderPlan — what Production Tracking reads) gets each process's span
//                      over all approved lines (earliest start … latest end) after the user confirms. Quantities in the
//                      plan are never changed here (a TNA plans dates, the 2026-12-12 rule).
//   Cancel             a draft is removed; an approved allocation is kept as history (status cancelled) and only while
//                      nothing was produced on it: no daily actual or handover of its own (Phase B), and no Order
//                      Manufacturing Entry for its processes that no line claims (it can't be told which line made
//                      those). Started work moves with Reallocate (line-tna-daily.service.ts).
//   Gantt              approved line processes, filtered server-side. Actuals are the line's own daily actuals (Phase B);
//                      Production Tracking's ORDER-level figures are shown beside them, labelled as such.
// Every query is scoped to the caller's legacy company; another company's records answer 404.

const AUDIT_SCREEN = '/production-tna/line-wise';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
export const GANTT_MAX_ROWS = 3000;

const LINE_TNA_TABLES = ['WorkOrderLineAllocation', 'WorkOrderLineProcess', 'WorkOrderLineDependency', 'ProductionTeam', 'ProductionTeamMember'];
let lineTnaReady = false;
async function assertLineTna(db: PrismaService) {
  if (lineTnaReady) return;
  if (!(await productionTnaReady(db))) throw new ServiceUnavailableException('Line-wise TNA needs the Production TNA tables (migration 20261219000000_line_wise_tna). Ask an administrator to apply it.');
  const [{ n }] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(LINE_TNA_TABLES)})`);
  const [{ c }] = await db.$queryRaw<{ c: number }[]>(Prisma.sql`
    SELECT count(*)::int AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'MA_Line' AND column_name = 'DailyCapacity'`);
  if (Number(n) !== LINE_TNA_TABLES.length || Number(c) !== 1) {
    throw new ServiceUnavailableException('Line-wise TNA isn\'t available yet: migration 20261219000000_line_wise_tna is not applied. Ask an administrator to apply it.');
  }
  lineTnaReady = true;
}

type Db = Prisma.TransactionClient | PrismaService;

export interface LineInput {
  code?: string; name?: string; explanation?: string | null; dailyCapacity?: number | string | null;
  departmentCardId?: string | null; supervisorEmployeeId?: string | null; teamId?: number | string | null;
  inUse?: boolean; resourceIds?: (number | string)[];
}
export interface TeamInput {
  code?: string; name?: string; departmentCardId?: string | null; supervisorEmployeeId?: string | null; inUse?: boolean; memberIds?: string[];
}
export interface AllocationInput {
  id?: number | null; lineId?: number | string; quantity?: number | string; color?: string | null; size?: string | null; lotNo?: string | null;
  supervisorEmployeeId?: string | null; teamId?: number | string | null; plannedStart?: string; targetEnd?: string | null;
  skipItemNos?: (number | string)[]; manualQty?: Record<string, number | string | null>; remarks?: string | null;
}

export interface OrderProcess {
  id: number; itemNo: number; processId: number; processCode: string | null; processName: string | null; activityExplanation: string | null;
  durationDays: number; durationRule: DurationRule; quantityBasis: 'allocation' | 'manual'; unitId: number | null; unitCode: string | null;
  dailyCapacity: number | null; departmentCardId: string | null; supervisorEmployeeId: string | null; teamId: number | null; resourceId: number | null;
  mandatory: boolean; dependencyCondition: DepCondition; parallelGroup: string | null; previousOrderNo: string | null; deps: Dependency[];
}

@Injectable()
export class LineTnaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly calendar: CompanyCalendarService,
    private readonly workOrders: WorkOrderService,
    private readonly tracking: ProductionTrackingService,
    private readonly plans: ProductionPlanService,
  ) {}

  private async ctx(): Promise<LegacyCompanyContext> {
    await assertLineTna(this.prisma);
    return currentLegacyCompany(this.prisma);
  }

  // ─────────────────────────────── lookups ───────────────────────────────

  async refs(kind: string, search?: string) {
    const ctx = await this.ctx();
    const q = text(search);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    switch (kind) {
      case 'line':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT l."RecId"::int AS id, l."LineCode" AS code, l."LineName" AS name, l."DailyCapacity"::float AS "dailyCapacity",
            l."SupervisorEmployeeCardId" AS "supervisorEmployeeId", l."TeamId" AS "teamId"
          FROM "MA_Line" l WHERE l."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(l."IsDeleted", 0) = 0 AND COALESCE(l."InUse", 1) <> 0
            ${like ? Prisma.sql`AND (l."LineCode" ILIKE ${like} OR l."LineName" ILIKE ${like})` : Prisma.empty}
          ORDER BY l."LineCode" LIMIT 200`));
      case 'team':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT t.id, t.code, t.name, t."supervisorEmployeeId" FROM "ProductionTeam" t
          WHERE t."companyId" = ${ctx.legacyCompanyId} AND t."inUse"
            ${like ? Prisma.sql`AND (t.code ILIKE ${like} OR t.name ILIKE ${like})` : Prisma.empty}
          ORDER BY t.code LIMIT 200`));
      case 'employee':
        return this.prisma.employeeCard.findMany({
          where: { branchId: { in: branches }, isActive: true, ...(q ? { OR: [{ employeeNumber: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}) },
          select: { id: true, employeeNumber: true, name: true }, orderBy: { name: 'asc' }, take: 200,
        }).then((r) => r.map((e) => ({ id: e.id, code: e.employeeNumber, name: e.name })));
      case 'department':
        return this.prisma.departmentCard.findMany({
          where: { branchId: { in: branches }, isActive: true, ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}) },
          select: { id: true, code: true, name: true }, orderBy: { code: 'asc' }, take: 200,
        });
      case 'unit':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT u."RecId"::int AS id, u."UnitCode" AS code, u."UnitName" AS name FROM "MD_UnitSetItem" u
          WHERE COALESCE(u."IsDeleted", 0) = 0 ${like ? Prisma.sql`AND (u."UnitCode" ILIKE ${like} OR u."UnitName" ILIKE ${like})` : Prisma.empty}
          ORDER BY u."UnitCode" LIMIT 200`));
      case 'resource':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT r."RecId"::int AS id, r."ResourceCode" AS code, r."Explanation" AS name FROM "MA_Resource" r
          WHERE COALESCE(r."IsDeleted", 0) = 0 AND COALESCE(r."InUse", 1) = 1 AND (r."CompanyId" = ${ctx.legacyCompanyId} OR r."CompanyId" IS NULL)
            ${like ? Prisma.sql`AND (r."ResourceCode" ILIKE ${like} OR r."Explanation" ILIKE ${like})` : Prisma.empty}
          ORDER BY r."ResourceCode" NULLS LAST LIMIT 200`));
      case 'work-order':
        // Orders with an active TNA (line allocation needs one), newest first.
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT wo."RecId"::int AS id, wo."WorkOrderNo" AS no, a."CurrentAccountName" AS customer, sc."styleNumber" AS "styleCode",
            to_char(wo."DeliveryDate", 'YYYY-MM-DD') AS "deliveryDate", w."tnaNo",
            (SELECT count(*)::int FROM "WorkOrderLineAllocation" x WHERE x."workOrderId" = wo."RecId" AND x.status = 'approved') AS "approvedLines"
          FROM "WorkOrderTna" w
          JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
          LEFT JOIN "FI_Account" a ON a."RecId" = wo."CurrentAccountId"
          LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId"
          WHERE w."removedAt" IS NULL AND wo."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(wo."IsDeleted", 0) = 0
            ${like ? Prisma.sql`AND (wo."WorkOrderNo" ILIKE ${like} OR a."CurrentAccountName" ILIKE ${like} OR sc."styleNumber" ILIKE ${like})` : Prisma.empty}
          ORDER BY wo."WorkOrderDate" DESC NULLS LAST, wo."RecId" DESC LIMIT 100`));
      default:
        throw new BadRequestException(`Unknown lookup "${kind}"`);
    }
  }

  private async assertEmployees(ids: (string | null | undefined)[], ctx: LegacyCompanyContext, label: string) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return;
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    const ok = new Set((await this.prisma.employeeCard.findMany({ where: { id: { in: list }, branchId: { in: branches } }, select: { id: true } })).map((e) => e.id));
    if (list.some((id) => !ok.has(id))) throw new BadRequestException(`${label} not found`);
  }
  private async assertDepartment(id: string | null, ctx: LegacyCompanyContext) {
    if (!id) return;
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    if (!(await this.prisma.departmentCard.findFirst({ where: { id, branchId: { in: branches } }, select: { id: true } }))) throw new BadRequestException('Department not found');
  }
  private async assertTeam(id: number | null, ctx: LegacyCompanyContext, db: Db = this.prisma) {
    if (id == null) return;
    const r = await db.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "ProductionTeam" WHERE id = ${id} AND "companyId" = ${ctx.legacyCompanyId}`);
    if (!r.length) throw new BadRequestException('Team not found');
  }
  private posInt(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} is not valid`);
    return n;
  }

  // ─────────────────────────────── Production Lines (MA_Line) ───────────────────────────────

  async listLines(opts: { search?: string; inUse?: string } = {}) {
    const ctx = await this.ctx();
    const q = text(opts.search);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT l."RecId"::int AS id, l."LineCode" AS code, l."LineName" AS name, l."Explanation" AS explanation, COALESCE(l."InUse", 1) <> 0 AS "inUse",
        l."DailyCapacity"::float AS "dailyCapacity", l."DepartmentCardId" AS "departmentCardId", dc.name AS "departmentName",
        l."SupervisorEmployeeCardId" AS "supervisorEmployeeId", ec.name AS "supervisorName", l."TeamId" AS "teamId", t.name AS "teamName",
        (SELECT count(*)::int FROM "MA_LineItem" li WHERE li."LineId" = l."RecId" AND COALESCE(li."IsDeleted", 0) = 0) AS resources,
        (SELECT count(*)::int FROM "WorkOrderLineAllocation" x WHERE x."lineId" = l."RecId" AND x.status <> 'cancelled') AS allocations
      FROM "MA_Line" l
      LEFT JOIN "DepartmentCard" dc ON dc.id = l."DepartmentCardId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = l."SupervisorEmployeeCardId"
      LEFT JOIN "ProductionTeam" t ON t.id = l."TeamId"
      WHERE l."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(l."IsDeleted", 0) = 0
        ${opts.inUse === 'true' ? Prisma.sql`AND COALESCE(l."InUse", 1) <> 0` : opts.inUse === 'false' ? Prisma.sql`AND COALESCE(l."InUse", 1) = 0` : Prisma.empty}
        ${like ? Prisma.sql`AND (l."LineCode" ILIKE ${like} OR l."LineName" ILIKE ${like} OR dc.name ILIKE ${like} OR ec.name ILIKE ${like})` : Prisma.empty}
      ORDER BY l."LineCode" LIMIT 500`));
  }

  private async ownedLine(id: number, db: Db = this.prisma, lock = false) {
    const ctx = await currentLegacyCompany(this.prisma);
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "MA_Line" WHERE "RecId" = ${id} AND "CompanyId" = ${ctx.legacyCompanyId} AND COALESCE("IsDeleted", 0) = 0 ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
    if (!rows.length) throw new NotFoundException('Production line not found');
    return rows[0];
  }

  async getLine(id: number) {
    await this.ctx();
    await this.ownedLine(id);
    const [row] = (await this.listLines()).filter((l: any) => l.id === id) as any[];
    const resources = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT r."RecId"::int AS id, r."ResourceCode" AS code, r."Explanation" AS name FROM "MA_LineItem" li JOIN "MA_Resource" r ON r."RecId" = li."ResourceId"
      WHERE li."LineId" = ${id} AND COALESCE(li."IsDeleted", 0) = 0 ORDER BY r."ResourceCode"`));
    return { ...row, resources };
  }

  private async cleanLine(dto: LineInput, ctx: LegacyCompanyContext) {
    const code = text(dto.code);
    const name = text(dto.name);
    if (!code) throw new BadRequestException('Line Code is required');
    if (code.length > 25) throw new BadRequestException('Line Code is at most 25 characters');
    if (!name) throw new BadRequestException('Line Name is required');
    if (name.length > 250) throw new BadRequestException('Line Name is at most 250 characters');
    const explanation = text(dto.explanation);
    if (explanation && explanation.length > 100) throw new BadRequestException('Explanation is at most 100 characters');
    let dailyCapacity: number | null = null;
    if (dto.dailyCapacity != null && String(dto.dailyCapacity).trim() !== '') {
      dailyCapacity = Number(dto.dailyCapacity);
      if (!Number.isFinite(dailyCapacity) || dailyCapacity < 0 || dailyCapacity > 1e12) throw new BadRequestException('Daily Capacity must be 0 or more');
    }
    const departmentCardId = text(dto.departmentCardId);
    const supervisorEmployeeId = text(dto.supervisorEmployeeId);
    const teamId = this.posInt(dto.teamId, 'Team');
    await this.assertDepartment(departmentCardId, ctx);
    await this.assertEmployees([supervisorEmployeeId], ctx, 'Supervisor');
    await this.assertTeam(teamId, ctx);
    const resourceIds = [...new Set((dto.resourceIds ?? []).map((r) => this.posInt(r, 'Resource')).filter((x): x is number => x != null))];
    if (resourceIds.length) {
      const ok = new Set((await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int AS id FROM "MA_Resource" WHERE "RecId" IN (${Prisma.join(resourceIds)}) AND COALESCE("IsDeleted", 0) = 0
          AND ("CompanyId" IS NULL OR "CompanyId" = ${ctx.legacyCompanyId})`)).map((r) => Number(r.id)));
      if (resourceIds.some((r) => !ok.has(r))) throw new BadRequestException('Resource not found');
    }
    return { code, name, explanation, dailyCapacity, departmentCardId, supervisorEmployeeId, teamId, inUse: dto.inUse !== false, resourceIds };
  }

  async saveLine(id: number | null, dto: LineInput, userId: string) {
    const ctx = await this.ctx();
    const v = await this.cleanLine(dto, ctx);
    const userInt = Number(userId) || 1;
    const savedId = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`MA_Line:${ctx.legacyCompanyId}`}))`);
      const dup = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT 1 FROM "MA_Line" WHERE "CompanyId" = ${ctx.legacyCompanyId} AND COALESCE("IsDeleted", 0) = 0 AND lower("LineCode") = lower(${v.code})
          ${id ? Prisma.sql`AND "RecId" <> ${id}` : Prisma.empty}`);
      if (dup.length) throw new ConflictException(`Line Code ${v.code} is already used`);
      let before: any = null;
      let lineId: number;
      if (id) {
        before = sanitizeRawRow(await this.ownedLine(id, tx, true));
        await tx.$executeRaw(Prisma.sql`
          UPDATE "MA_Line" SET "LineCode" = ${v.code}, "LineName" = ${v.name}, "Explanation" = ${v.explanation}, "InUse" = ${v.inUse ? 1 : 0},
            "DailyCapacity" = ${v.dailyCapacity}, "DepartmentCardId" = ${v.departmentCardId}, "SupervisorEmployeeCardId" = ${v.supervisorEmployeeId},
            "TeamId" = ${v.teamId}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt}
          WHERE "RecId" = ${id}`);
        lineId = id;
      } else {
        const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
          INSERT INTO "MA_Line" ("CompanyId", "LineCode", "LineName", "Explanation", "InUse", "DailyCapacity", "DepartmentCardId", "SupervisorEmployeeCardId", "TeamId",
            "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
          VALUES (${ctx.legacyCompanyId}, ${v.code}, ${v.name}, ${v.explanation}, ${v.inUse ? 1 : 0}, ${v.dailyCapacity}, ${v.departmentCardId}, ${v.supervisorEmployeeId}, ${v.teamId},
            now(), ${userInt}, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
        lineId = Number(row.id);
      }
      // Resources on the line (MA_LineItem): removed ones are soft-deleted, new ones inserted.
      const current = await tx.$queryRaw<any[]>(Prisma.sql`SELECT "RecId" AS id, "ResourceId"::int AS "resourceId" FROM "MA_LineItem" WHERE "LineId" = ${lineId} AND COALESCE("IsDeleted", 0) = 0`);
      const have = new Set(current.map((c) => Number(c.resourceId)));
      const drop = current.filter((c) => !v.resourceIds.includes(Number(c.resourceId))).map((c) => Number(c.id));
      if (drop.length) await tx.$executeRaw(Prisma.sql`UPDATE "MA_LineItem" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" IN (${Prisma.join(drop)})`);
      for (const r of v.resourceIds.filter((r) => !have.has(r))) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "MA_LineItem" ("LineId", "ResourceId", "InsertedAt", "InsertedBy", "IsDeleted", "UUID") VALUES (${lineId}, ${r}, now(), ${userInt}, 0, gen_random_uuid())`);
      }
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: '/production-tna/lines', entityType: 'MA_Line', entityId: String(lineId),
        action: id ? AUDIT_ACTIONS.UPDATE : AUDIT_ACTIONS.CREATE, documentNo: v.code, before, after: v,
      }, tx);
      return lineId;
    });
    return this.getLine(savedId);
  }

  async deleteLine(id: number, userId: string) {
    const ctx = await this.ctx();
    const userInt = Number(userId) || 1;
    await this.prisma.$transaction(async (tx) => {
      const l = await this.ownedLine(id, tx, true);
      const [{ n }] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "WorkOrderLineAllocation" WHERE "lineId" = ${id} AND status <> 'cancelled'`);
      if (Number(n) > 0) throw new ConflictException(`Line ${l.LineCode} has ${n} order allocation${n === 1 ? '' : 's'} and can't be deleted. Untick In Use to stop using it.`);
      await tx.$executeRaw(Prisma.sql`UPDATE "MA_Line" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" = ${id}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: '/production-tna/lines', entityType: 'MA_Line', entityId: String(id),
        action: AUDIT_ACTIONS.DELETE, documentNo: l.LineCode, before: sanitizeRawRow(l),
      }, tx);
    });
    return { message: 'Deleted' };
  }

  // ─────────────────────────────── Teams ───────────────────────────────

  async listTeams(opts: { search?: string } = {}) {
    const ctx = await this.ctx();
    const q = text(opts.search);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t.id, t.code, t.name, t."inUse", t."departmentCardId", dc.name AS "departmentName", t."supervisorEmployeeId", ec.name AS "supervisorName",
        COALESCE((SELECT json_agg(json_build_object('id', m."employeeCardId", 'name', e.name, 'code', e."employeeNumber") ORDER BY e.name)
          FROM "ProductionTeamMember" m JOIN "EmployeeCard" e ON e.id = m."employeeCardId" WHERE m."teamId" = t.id), '[]'::json) AS members
      FROM "ProductionTeam" t
      LEFT JOIN "DepartmentCard" dc ON dc.id = t."departmentCardId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = t."supervisorEmployeeId"
      WHERE t."companyId" = ${ctx.legacyCompanyId}
        ${like ? Prisma.sql`AND (t.code ILIKE ${like} OR t.name ILIKE ${like} OR ec.name ILIKE ${like})` : Prisma.empty}
      ORDER BY t.code LIMIT 500`));
  }

  async saveTeam(id: number | null, dto: TeamInput, userId: string) {
    const ctx = await this.ctx();
    const code = text(dto.code);
    const name = text(dto.name);
    if (!code || code.length > 20) throw new BadRequestException('Team Code is required (at most 20 characters)');
    if (!name || name.length > 100) throw new BadRequestException('Team Name is required (at most 100 characters)');
    const departmentCardId = text(dto.departmentCardId);
    const supervisorEmployeeId = text(dto.supervisorEmployeeId);
    const memberIds = [...new Set((dto.memberIds ?? []).map((m) => String(m)).filter(Boolean))];
    if (memberIds.length > 500) throw new BadRequestException('At most 500 members');
    await this.assertDepartment(departmentCardId, ctx);
    await this.assertEmployees([supervisorEmployeeId], ctx, 'Supervisor');
    await this.assertEmployees(memberIds, ctx, 'Team member');
    const saved = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`ProductionTeam:${ctx.legacyCompanyId}`}))`);
      const dup = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT 1 FROM "ProductionTeam" WHERE "companyId" = ${ctx.legacyCompanyId} AND lower(code) = lower(${code}) ${id ? Prisma.sql`AND id <> ${id}` : Prisma.empty}`);
      if (dup.length) throw new ConflictException(`Team Code ${code} is already used`);
      let before: any = null;
      let teamId: number;
      if (id) {
        const cur = await tx.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ProductionTeam" WHERE id = ${id} AND "companyId" = ${ctx.legacyCompanyId} FOR UPDATE`);
        if (!cur.length) throw new NotFoundException('Team not found');
        before = sanitizeRawRow(cur[0]);
        await tx.$executeRaw(Prisma.sql`UPDATE "ProductionTeam" SET code = ${code}, name = ${name}, "departmentCardId" = ${departmentCardId},
          "supervisorEmployeeId" = ${supervisorEmployeeId}, "inUse" = ${dto.inUse !== false}, "updatedBy" = ${userId}, "updatedAt" = now() WHERE id = ${id}`);
        teamId = id;
      } else {
        const [row] = await tx.$queryRaw<any[]>(Prisma.sql`INSERT INTO "ProductionTeam" ("companyId", code, name, "departmentCardId", "supervisorEmployeeId", "inUse", "createdBy", "updatedBy")
          VALUES (${ctx.legacyCompanyId}, ${code}, ${name}, ${departmentCardId}, ${supervisorEmployeeId}, ${dto.inUse !== false}, ${userId}, ${userId}) RETURNING id`);
        teamId = Number(row.id);
      }
      await tx.$executeRaw(Prisma.sql`DELETE FROM "ProductionTeamMember" WHERE "teamId" = ${teamId}`);
      for (const m of memberIds) await tx.$executeRaw(Prisma.sql`INSERT INTO "ProductionTeamMember" ("teamId", "employeeCardId") VALUES (${teamId}, ${m})`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: '/production-tna/teams', entityType: 'ProductionTeam', entityId: String(teamId),
        action: id ? AUDIT_ACTIONS.UPDATE : AUDIT_ACTIONS.CREATE, documentNo: code, before, after: { code, name, departmentCardId, supervisorEmployeeId, memberIds },
      }, tx);
      return teamId;
    });
    return (await this.listTeams()).find((t: any) => Number(t.id) === saved);
  }

  async deleteTeam(id: number, userId: string) {
    const ctx = await this.ctx();
    await this.prisma.$transaction(async (tx) => {
      const cur = await tx.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ProductionTeam" WHERE id = ${id} AND "companyId" = ${ctx.legacyCompanyId} FOR UPDATE`);
      if (!cur.length) throw new NotFoundException('Team not found');
      const [u] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT
        (SELECT count(*)::int FROM "WorkOrderLineAllocation" WHERE "teamId" = ${id} AND status <> 'cancelled') +
        (SELECT count(*)::int FROM "WorkOrderLineProcess" WHERE "teamId" = ${id}) +
        (SELECT count(*)::int FROM "MA_Line" WHERE "TeamId" = ${id} AND COALESCE("IsDeleted", 0) = 0) +
        (SELECT count(*)::int FROM "ProductionTnaLine" WHERE "teamId" = ${id}) +
        (SELECT count(*)::int FROM "WorkOrderTnaLine" WHERE "teamId" = ${id}) AS n`);
      if (Number(u.n) > 0) throw new ConflictException(`Team ${cur[0].code} is used by lines, TNAs or order allocations and can't be deleted. Untick In Use instead.`);
      await tx.$executeRaw(Prisma.sql`DELETE FROM "ProductionTeam" WHERE id = ${id}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: '/production-tna/teams', entityType: 'ProductionTeam', entityId: String(id),
        action: AUDIT_ACTIONS.DELETE, documentNo: cur[0].code, before: sanitizeRawRow(cur[0]),
      }, tx);
    });
    return { message: 'Deleted' };
  }

  // ─────────────────────────────── Order workspace ───────────────────────────────

  private async activeAssignment(workOrderId: number, db: Db = this.prisma) {
    const [a] = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT id, "tnaId", "tnaNo", "tnaExplanation", to_char("startDate", 'YYYY-MM-DD') AS "startDate" FROM "WorkOrderTna"
      WHERE "workOrderId" = ${workOrderId} AND "removedAt" IS NULL`);
    return a ? (sanitizeRawRow(a) as any) : null;
  }

  /** The order's TNA processes (its snapshot) with their dependency rows. */
  private async orderProcesses(assignmentId: number, db: Db = this.prisma): Promise<OrderProcess[]> {
    const rows = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
      SELECT l.id, l."itemNo", l."processId", p."ProcessCode" AS "processCode", p."ProcessName" AS "processName", l."activityExplanation", l."durationDays",
        l."durationRule", l."quantityBasis", l."unitId", u."UnitCode" AS "unitCode", l."dailyCapacity", l."departmentCardId", l."supervisorEmployeeId", l."teamId",
        l."resourceId"::int AS "resourceId", l.mandatory, l."dependencyCondition", l."parallelGroup", l."previousOrderNo",
        COALESCE((SELECT json_agg(json_build_object('itemNo', d."predecessorItemNo", 'type', d."depType", 'lagDays', d."lagDays"))
          FROM "WorkOrderTnaDependency" d WHERE d."orderLineId" = l.id), '[]'::json) AS saved
      FROM "WorkOrderTnaLine" l
      LEFT JOIN "MA_Process" p ON p."RecId" = l."processId"
      LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = l."unitId"
      WHERE l."assignmentId" = ${assignmentId} ORDER BY l."itemNo"`)) as any[];
    return rows.map((r) => {
      let items: number[] = [];
      try { items = parsePredecessorList(r.previousOrderNo); } catch { items = []; }
      const saved = new Map((r.saved as any[]).map((d) => [Number(d.itemNo), d]));
      return {
        id: Number(r.id), itemNo: Number(r.itemNo), processId: Number(r.processId), processCode: r.processCode ?? null, processName: r.processName ?? `Process ${r.processId}`,
        activityExplanation: r.activityExplanation ?? null, durationDays: Number(r.durationDays), durationRule: r.durationRule, quantityBasis: r.quantityBasis,
        unitId: num(r.unitId), unitCode: r.unitCode ?? null, dailyCapacity: num(r.dailyCapacity), departmentCardId: r.departmentCardId ?? null,
        supervisorEmployeeId: r.supervisorEmployeeId ?? null, teamId: num(r.teamId), resourceId: num(r.resourceId), mandatory: r.mandatory !== false,
        dependencyCondition: (r.dependencyCondition ?? 'AND') as DepCondition, parallelGroup: r.parallelGroup ?? null, previousOrderNo: r.previousOrderNo ?? null,
        deps: items.map((i) => ({ itemNo: i, type: (saved.get(i)?.type ?? 'FS') as Dependency['type'], lagDays: Number(saved.get(i)?.lagDays ?? 0) })),
      };
    });
  }

  private async allocations(workOrderId: number, assignmentId: number | null, db: Db = this.prisma) {
    const rows = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
      SELECT a.id, a."assignmentId", a."lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName", l."DailyCapacity"::float AS "lineDailyCapacity",
        a.quantity::float AS quantity, a.color, a.size, a."lotNo", a."supervisorEmployeeId", ec.name AS "supervisorName", a."teamId", t.name AS "teamName",
        to_char(a."plannedStart", 'YYYY-MM-DD') AS "plannedStart", to_char(a."targetEnd", 'YYYY-MM-DD') AS "targetEnd", a."skipItemNos", a."manualQty",
        a.status, a.remarks, a."createdAt", a."updatedAt", a."approvedAt", a."approvedBy", a."cancelledAt", a."cancelReason",
        (SELECT to_char(max(lp."plannedEnd"), 'YYYY-MM-DD') FROM "WorkOrderLineProcess" lp WHERE lp."allocationId" = a.id) AS "plannedFinish"
      FROM "WorkOrderLineAllocation" a
      JOIN "MA_Line" l ON l."RecId" = a."lineId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = a."supervisorEmployeeId"
      LEFT JOIN "ProductionTeam" t ON t.id = a."teamId"
      WHERE a."workOrderId" = ${workOrderId} ${assignmentId != null ? Prisma.sql`AND a."assignmentId" = ${assignmentId}` : Prisma.empty}
      ORDER BY CASE a.status WHEN 'approved' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, l."LineCode", a.id`)) as any[];
    return rows.map((r) => ({ ...r, skipItemNos: (r.skipItemNos ?? []).map(Number), manualQty: r.manualQty ?? {} }));
  }

  async workspace(workOrderId: number) {
    await this.ctx();
    await this.workOrders.assertOwned(workOrderId);
    const assignment = await this.activeAssignment(workOrderId);
    const { snaps, today } = await this.tracking.snapshotsFor([workOrderId]);
    const snap = snaps[0];
    const processes = assignment ? await this.orderProcesses(Number(assignment.id)) : [];
    // Each process's current Production Plan dates (MA_WorkOrderPlan — the "Now" of Approve's plan changes),
    // spanning every plan row of that process; null = not planned yet. Display only.
    if (processes.length) {
      const span = new Map<number, { start: string | null; end: string | null }>();
      for (const p of (await this.plans.plansFor([workOrderId])).get(workOrderId) ?? []) {
        const cur = span.get(p.processId);
        const min = (a: string | null | undefined, b: string | null | undefined) => (!a ? b ?? null : !b ? a : a < b ? a : b);
        const max = (a: string | null | undefined, b: string | null | undefined) => (!a ? b ?? null : !b ? a : a > b ? a : b);
        span.set(p.processId, { start: min(cur?.start, p.start), end: max(cur?.end, p.end) });
      }
      for (const p of processes as (OrderProcess & { planStart?: string | null; planEnd?: string | null })[]) {
        p.planStart = span.get(p.processId)?.start ?? null;
        p.planEnd = span.get(p.processId)?.end ?? null;
      }
    }
    const allocations = await this.allocations(workOrderId, assignment ? Number(assignment.id) : null);
    const daily = await lineDailyReady(this.prisma);
    for (const a of allocations as any[]) {
      const s = a.status === 'approved' && daily ? await allocationStarted(this.prisma, Number(a.id)) : { started: 0, entries: 0, handovers: 0 };
      a.startedQty = s.started; a.actualEntries = s.entries; a.handovers = s.handovers;
    }
    const reallocations = daily ? sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT r.id, r."fromAllocationId", r."toAllocationId", fl."LineCode" AS "fromLine", tl."LineCode" AS "toLine", r.quantity::float AS quantity,
        r."fromQtyBefore"::float AS "fromQtyBefore", r."startedQty"::float AS "startedQty", r.reason, r."createdBy", r."createdAt"
      FROM "WorkOrderLineReallocation" r JOIN "WorkOrderLineAllocation" fa ON fa.id = r."fromAllocationId" JOIN "MA_Line" fl ON fl."RecId" = fa."lineId"
      JOIN "MA_Line" tl ON tl."RecId" = r."toLineId" WHERE r."workOrderId" = ${workOrderId} ORDER BY r."createdAt" DESC`)) : [];
    const live = allocations.filter((a) => a.status !== 'cancelled');
    const orderQty = snap?.orderQty ?? 0;
    // Each process's quantity on lines; the order totals follow the least-covered mandatory process (= the plain sum
    // when every line runs every process).
    const coverage = processes.map((p) => {
      const runs = live.filter((a) => !a.skipItemNos.includes(p.itemNo));
      return {
        itemNo: p.itemNo, mandatory: p.mandatory,
        allocated: runs.reduce((t, a) => t + Number(a.quantity), 0),
        approved: runs.filter((a) => a.status === 'approved').reduce((t, a) => t + Number(a.quantity), 0),
      };
    });
    const basis = coverage.some((c) => c.mandatory) ? coverage.filter((c) => c.mandatory) : coverage;
    const allocated = basis.length ? Math.min(...basis.map((c) => c.allocated)) : live.reduce((t, a) => t + Number(a.quantity), 0);
    const approved = basis.length ? Math.min(...basis.map((c) => c.approved)) : live.filter((a) => a.status === 'approved').reduce((t, a) => t + Number(a.quantity), 0);
    for (const p of processes as (OrderProcess & { allocated?: number; approvedQty?: number })[]) {
      const c = coverage.find((x) => x.itemNo === p.itemNo)!;
      p.allocated = c.allocated; p.approvedQty = c.approved;
    }
    return {
      today,
      workOrder: {
        id: workOrderId, no: snap?.workOrderNo ?? null, customer: snap?.customer?.name ?? null, style: snap?.style ?? null,
        orderDate: snap?.orderDate ?? null, deliveryDate: snap?.deliveryDate ?? null, orderQty, orderQtySource: snap?.orderQtySource ?? 'none', closed: !!snap?.closed,
      },
      assignment, processes, allocations, reallocations, dailyReady: daily,
      totals: { orderQty, allocated, approved, draft: allocated - approved, remaining: Math.max(0, Math.round((orderQty - allocated) * 10000) / 10000) },
      version: this.versionOf(allocations),
    };
  }

  private versionOf(allocations: { id: number; updatedAt: unknown; status: string }[]) {
    return allocations.map((a) => `${a.id}:${a.status}:${a.updatedAt instanceof Date ? a.updatedAt.toISOString() : String(a.updatedAt)}`).sort().join('|') || 'none';
  }

  /** Replaces the order's DRAFT allocations with `input.allocations` (approved / cancelled ones are never touched). */
  async saveDrafts(workOrderId: number, input: { allocations?: AllocationInput[]; version?: string }, userId: string) {
    const ctx = await this.ctx();
    await this.workOrders.assertOwned(workOrderId);
    if (!Array.isArray(input?.allocations)) throw new BadRequestException('allocations must be a list');
    if (input.allocations.length > 100) throw new BadRequestException('At most 100 line allocations per order');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
      const assignment = await this.activeAssignment(workOrderId, tx);
      if (!assignment) throw new BadRequestException('Assign a TNA to this Production Order first (Production TNA screen).');
      const current = await this.allocations(workOrderId, Number(assignment.id), tx);
      if (input.version && input.version !== this.versionOf(current)) {
        throw new ConflictException('The line allocation was changed by someone else after you opened it — reload it and make your changes again.');
      }
      const processes = await this.orderProcesses(Number(assignment.id), tx);
      const { snaps } = await this.tracking.snapshotsFor([workOrderId]);
      const orderQty = snaps[0]?.orderQty ?? 0;
      if (!(orderQty > 0)) throw new BadRequestException('This Production Order has no quantity yet — enter its quantities first.');
      const approved = current.filter((a) => a.status === 'approved');
      const drafts = current.filter((a) => a.status === 'draft');
      const clean = [] as any[];
      for (const [i, raw] of input.allocations!.entries()) {
        const at = `Line row ${i + 1}`;
        const id = raw.id != null && raw.id !== ('' as any) ? Number(raw.id) : null;
        if (id != null && !drafts.some((d) => Number(d.id) === id)) {
          throw new ConflictException(`${at}: only draft allocations are edited here; an approved one is changed by cancelling it.`);
        }
        const lineId = this.posInt(raw.lineId, `${at}: Line`);
        if (lineId == null) throw new BadRequestException(`${at}: choose a production line`);
        const line = (await tx.$queryRaw<any[]>(Prisma.sql`
          SELECT "RecId", "LineCode", COALESCE("InUse", 1) <> 0 AS "inUse" FROM "MA_Line" WHERE "RecId" = ${lineId} AND "CompanyId" = ${ctx.legacyCompanyId} AND COALESCE("IsDeleted", 0) = 0`))[0];
        if (!line) throw new BadRequestException(`${at}: production line not found`);
        if (!line.inUse) throw new BadRequestException(`${at}: line ${line.LineCode} is not In Use`);
        const quantity = Number(raw.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) throw new BadRequestException(`${at}: quantity must be more than 0`);
        const plannedStart = text(raw.plannedStart);
        if (!plannedStart || !DATE.test(plannedStart) || toDayNumber(plannedStart) == null) throw new BadRequestException(`${at}: enter a valid planned start`);
        const targetEnd = text(raw.targetEnd);
        if (targetEnd && (!DATE.test(targetEnd) || toDayNumber(targetEnd) == null)) throw new BadRequestException(`${at}: target completion is not a valid date`);
        if (targetEnd && targetEnd < plannedStart) throw new BadRequestException(`${at}: target completion is before the planned start`);
        const color = text(raw.color); const size = text(raw.size); const lotNo = text(raw.lotNo); const remarks = text(raw.remarks);
        if (color && color.length > 100) throw new BadRequestException(`${at}: colour is at most 100 characters`);
        if (size && size.length > 50) throw new BadRequestException(`${at}: size is at most 50 characters`);
        if (lotNo && lotNo.length > 50) throw new BadRequestException(`${at}: lot is at most 50 characters`);
        if (remarks && remarks.length > 500) throw new BadRequestException(`${at}: remarks are at most 500 characters`);
        const supervisorEmployeeId = text(raw.supervisorEmployeeId);
        const teamId = this.posInt(raw.teamId, `${at}: Team`);
        await this.assertEmployees([supervisorEmployeeId], ctx, `${at}: Supervisor`);
        await this.assertTeam(teamId, ctx, tx);
        const skip = [...new Set((raw.skipItemNos ?? []).map(Number))].sort((x, y) => x - y);
        // A line runs any subset of the processes (e.g. Knitting on one line, Dyeing on another). A mandatory process
        // may be left to another line; only an optional one may be left out by every line.
        for (const s of skip) {
          if (!processes.some((x) => x.itemNo === s)) throw new BadRequestException(`${at}: skipped process ${s} is not on this order's TNA`);
        }
        if (processes.length && processes.every((p) => skip.includes(p.itemNo))) throw new BadRequestException(`${at}: tick at least one process for line ${line.LineCode}`);
        const manualQty: Record<string, number> = {};
        for (const [k, v] of Object.entries(raw.manualQty ?? {})) {
          if (v == null || v === '') continue;
          const p = processes.find((x) => x.itemNo === Number(k));
          if (!p || p.quantityBasis !== 'manual') throw new BadRequestException(`${at}: process ${k} does not take a manual quantity`);
          const q = Number(v);
          if (!Number.isFinite(q) || q < 0) throw new BadRequestException(`${at}: ${p.processName} quantity must be 0 or more`);
          manualQty[String(Number(k))] = q;
        }
        clean.push({ id, lineId, lineCode: line.LineCode, quantity, plannedStart, targetEnd, color, size, lotNo, remarks, supervisorEmployeeId, teamId, skip, manualQty });
      }
      // No two live allocations for the same line + colour + size + lot.
      const keyOf = (a: any) => `${a.lineId}|${(a.color ?? '').toLowerCase()}|${(a.size ?? '').toLowerCase()}|${(a.lotNo ?? '').toLowerCase()}`;
      // Allowed when the two rows share no process (e.g. the line knits first and packs later).
      const seen = new Map<string, Set<number>>();
      for (const a of [...approved.map((x) => ({ ...x, skip: (x.skipItemNos ?? []).map(Number) })), ...clean]) {
        const k = keyOf(a);
        const runs = processes.filter((p) => !a.skip.includes(p.itemNo)).map((p) => p.itemNo);
        const had = seen.get(k) ?? new Set<number>();
        if (runs.some((i) => had.has(i)) || (!processes.length && seen.has(k))) {
          throw new ConflictException(`Line ${a.lineCode} runs the same process twice for the same colour / size / lot — merge the quantities into one row.`);
        }
        for (const i of runs) had.add(i);
        seen.set(k, had);
      }
      // Per process: the lines that run it never total more than the order quantity.
      const live = [...approved.map((a) => ({ quantity: Number(a.quantity), skip: (a.skipItemNos ?? []).map(Number) })), ...clean];
      for (const p of processes) {
        const total = live.filter((a) => !a.skip.includes(p.itemNo)).reduce((t, a) => t + a.quantity, 0);
        if (total - orderQty > 1e-6) {
          throw new BadRequestException(`${p.processName}: the lines running it total ${fmt(total)} — more than the order quantity ${fmt(orderQty)} (over by ${fmt(total - orderQty)}).`);
        }
      }
      const keep = new Set(clean.filter((c) => c.id != null).map((c) => c.id));
      const removed = drafts.filter((d) => !keep.has(Number(d.id)));
      if (removed.length) await tx.$executeRaw(Prisma.sql`DELETE FROM "WorkOrderLineAllocation" WHERE id IN (${Prisma.join(removed.map((d) => Number(d.id)))}) AND status = 'draft'`);
      for (const c of clean) {
        if (c.id != null) {
          await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET "lineId" = ${c.lineId}, quantity = ${c.quantity}, color = ${c.color}, size = ${c.size}, "lotNo" = ${c.lotNo},
            "supervisorEmployeeId" = ${c.supervisorEmployeeId}, "teamId" = ${c.teamId}, "plannedStart" = ${c.plannedStart}::date, "targetEnd" = ${c.targetEnd}::date,
            "skipItemNos" = ${c.skip}::int[], "manualQty" = ${JSON.stringify(c.manualQty)}::jsonb, remarks = ${c.remarks}, "updatedBy" = ${userId}, "updatedAt" = clock_timestamp()
            WHERE id = ${c.id} AND status = 'draft'`);
        } else {
          await tx.$executeRaw(Prisma.sql`INSERT INTO "WorkOrderLineAllocation" ("assignmentId", "workOrderId", "lineId", quantity, color, size, "lotNo", "supervisorEmployeeId", "teamId",
            "plannedStart", "targetEnd", "skipItemNos", "manualQty", remarks, "createdBy", "updatedBy")
            VALUES (${Number(assignment.id)}, ${workOrderId}, ${c.lineId}, ${c.quantity}, ${c.color}, ${c.size}, ${c.lotNo}, ${c.supervisorEmployeeId}, ${c.teamId},
              ${c.plannedStart}::date, ${c.targetEnd}::date, ${c.skip}::int[], ${JSON.stringify(c.manualQty)}::jsonb, ${c.remarks}, ${userId}, ${userId})`);
        }
      }
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineAllocation', entityId: String(workOrderId), action: 'allocation-save',
        documentNo: snaps[0]?.workOrderNo ?? String(workOrderId),
        before: { drafts: drafts.map((d) => ({ line: d.lineCode, quantity: d.quantity, color: d.color, size: d.size, lotNo: d.lotNo, plannedStart: d.plannedStart, targetEnd: d.targetEnd })) },
        after: { drafts: clean.map((c) => ({ line: c.lineCode, quantity: c.quantity, color: c.color, size: c.size, lotNo: c.lotNo, plannedStart: c.plannedStart, targetEnd: c.targetEnd })) },
      }, tx);
    });
    return this.workspace(workOrderId);
  }

  // ─────────────────────────────── schedule preview / approve ───────────────────────────────

  /** Schedules the given allocations (default: every draft) — nothing is written. */
  async preview(workOrderId: number, body: { allocationIds?: (number | string)[] } = {}, db: Db = this.prisma) {
    const ctx = await this.ctx();
    await this.workOrders.assertOwned(workOrderId);
    const assignment = await this.activeAssignment(workOrderId, db);
    if (!assignment) throw new BadRequestException('Assign a TNA to this Production Order first (Production TNA screen).');
    const processes = await this.orderProcesses(Number(assignment.id), db);
    const all = await this.allocations(workOrderId, Number(assignment.id), db);
    const wanted = body.allocationIds?.length ? new Set(body.allocationIds.map(Number)) : null;
    const targets = all.filter((a) => a.status === 'draft' && (!wanted || wanted.has(Number(a.id))));
    if (wanted && targets.length !== wanted.size) throw new ConflictException('Some of these allocations are no longer drafts — reload the order.');
    const workingDays = await this.calendar.workingDays(ctx.companyId);
    const { snaps } = await this.tracking.snapshotsFor([workOrderId]);
    const snap = snaps[0];
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!targets.length) errors.push('There is no draft line allocation to approve.');
    if (snap?.closed) errors.push(`Production Order ${snap.workOrderNo} is closed.`);

    const scheduled = targets.map((a) => this.scheduleAllocation(a, processes, workingDays));
    for (const s of scheduled) { errors.push(...s.errors); warnings.push(...s.warnings); }
    // Order delivery date.
    for (const s of scheduled) {
      if (s.finish && snap?.deliveryDate && s.finish > snap.deliveryDate) warnings.push(`Line ${s.lineCode} finishes on ${s.finish}, after the order's delivery date ${snap.deliveryDate}.`);
    }
    // Processes split over lines: a process whose finish-to-start predecessor runs on another line should start after
    // that line finishes it (the earliest such line — handovers can start the next line before every line is done).
    const otherFinish = new Map<string, string[]>(); // `${allocationId}|${itemNo}` → planned end
    for (const r of sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
      SELECT lp."allocationId", lp."itemNo", to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "end"
      FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" x ON x.id = lp."allocationId" AND x.status = 'approved'
      WHERE x."workOrderId" = ${workOrderId}`)) as any[]) otherFinish.set(`${r.allocationId}|${r.itemNo}`, [r.end]);
    for (const s of scheduled) for (const p of s.processes) otherFinish.set(`${s.allocationId}|${p.itemNo}`, [p.plannedEnd]);
    for (const s of scheduled) {
      const own = new Set(s.processes.map((p) => p.itemNo));
      for (const p of s.processes) {
        const orig = processes.find((x) => x.itemNo === p.itemNo);
        for (const d of orig?.deps ?? []) {
          if (own.has(d.itemNo) || d.type !== 'FS') continue;
          const ends = [...otherFinish.entries()].filter(([k]) => k.endsWith(`|${d.itemNo}`) && !k.startsWith(`${s.allocationId}|`)).map(([, v]) => v[0]).filter(Boolean).sort();
          if (ends.length && p.plannedStart <= ends[0]) {
            const pred = processes.find((x) => x.itemNo === d.itemNo);
            warnings.push(`Line ${s.lineCode}: ${p.processName} starts on ${p.plannedStart}, but ${pred?.processName ?? `process ${d.itemNo}`} on the other line${ends.length === 1 ? '' : 's'} finishes on ${ends[0]} at the earliest — move this line's planned start later.`);
          }
        }
      }
    }
    // Capacity: other approved allocations whose line-capacity processes overlap on the same line.
    for (const s of scheduled) {
      const lineRule = s.processes.filter((p) => p.durationRule === 'line');
      if (!lineRule.length) continue;
      const from = lineRule.reduce((m, p) => (p.plannedStart < m ? p.plannedStart : m), lineRule[0].plannedStart);
      const to = lineRule.reduce((m, p) => (p.plannedEnd > m ? p.plannedEnd : m), lineRule[0].plannedEnd);
      const clash = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
        SELECT wo."WorkOrderNo" AS "workOrderNo", pr."ProcessName" AS process, to_char(lp."plannedStart", 'YYYY-MM-DD') AS start, to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "end"
        FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" x ON x.id = lp."allocationId" AND x.status = 'approved'
        JOIN "MA_WorkOrder" wo ON wo."RecId" = x."workOrderId" LEFT JOIN "MA_Process" pr ON pr."RecId" = lp."processId"
        WHERE x."lineId" = ${s.lineId} AND lp."durationRule" = 'line' AND lp."plannedStart" <= ${to}::date AND lp."plannedEnd" >= ${from}::date
        ORDER BY lp."plannedStart" LIMIT 5`)) as any[];
      if (clash.length) {
        warnings.push(`Capacity conflict on line ${s.lineCode} (${from} – ${to}): it is already loaded by ${clash.map((c) => `${c.workOrderNo} ${c.process} ${c.start} – ${c.end}`).join('; ')}. The line's daily capacity is shared, so these dates are not achievable together.`);
      }
    }
    // The order's Production Plan: each process's span over every approved line + these.
    const existingPlan = (await this.plans.plansFor([workOrderId])).get(workOrderId) ?? [];
    const approvedRows = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
      SELECT lp."processId", to_char(lp."plannedStart", 'YYYY-MM-DD') AS start, to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "end"
      FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" x ON x.id = lp."allocationId" AND x.status = 'approved'
      WHERE x."workOrderId" = ${workOrderId}`)) as any[];
    const span = new Map<number, { start: string; end: string }>();
    const add = (pid: number, s: string, e: string) => {
      const cur = span.get(pid);
      span.set(pid, { start: !cur || s < cur.start ? s : cur.start, end: !cur || e > cur.end ? e : cur.end });
    };
    for (const r of approvedRows) add(Number(r.processId), r.start, r.end);
    for (const s of scheduled) for (const p of s.processes) add(p.processId, p.plannedStart, p.plannedEnd);
    const planChanges = [...span.entries()].map(([processId, d]) => {
      const before = existingPlan.find((p) => p.processId === processId) ?? null;
      const proc = processes.find((p) => p.processId === processId);
      return { processId, processName: proc?.processName ?? `Process ${processId}`, before: before ? { start: before.start, end: before.end } : null, after: d };
    }).filter((c) => !c.before || c.before.start !== c.after.start || c.before.end !== c.after.end);
    return {
      workOrder: { id: workOrderId, no: snap?.workOrderNo ?? null, deliveryDate: snap?.deliveryDate ?? null },
      workingDays, allocations: scheduled, planChanges, errors, warnings,
      needsConfirm: planChanges.length > 0,
      version: this.versionOf(all),
    };
  }

  /** One allocation's processes scheduled on its line (pure: no I/O). */
  private scheduleAllocation(a: any, processes: OrderProcess[], workingDays: readonly number[]) {
    const errors: string[] = [];
    const warnings: string[] = [];
    const skip = new Set<number>((a.skipItemNos ?? []).map(Number));
    const lineCap = a.lineDailyCapacity == null ? null : Number(a.lineDailyCapacity);
    const meta = new Map<number, { qty: number | null; days: number; dailyCapacity: number | null }>();
    const nodes: (ScheduleNode & { p: OrderProcess })[] = [];
    for (const p of processes) {
      // A skipped process stays in the list until skipProcesses() so its dependencies pass through to its successors.
      if (skip.has(p.itemNo)) { nodes.push({ key: String(p.itemNo), itemNo: p.itemNo, span: 0, deps: p.deps, condition: p.dependencyCondition, p }); continue; }
      let qty: number | null = null;
      if (p.quantityBasis === 'allocation') qty = Number(a.quantity);
      else {
        const v = a.manualQty?.[String(p.itemNo)];
        if (v == null || v === '') errors.push(`Line ${a.lineCode}: enter the planned quantity of ${p.processName}${p.unitCode ? ` (${p.unitCode})` : ''}.`);
        else qty = Number(v);
      }
      const cap = p.durationRule === 'line' ? lineCap : p.dailyCapacity;
      const sp = processSpan({ rule: p.durationRule, durationDays: p.durationDays, quantity: qty, dailyCapacity: cap });
      if (sp.error) errors.push(`Line ${a.lineCode}: ${p.processName} — ${sp.error}.`);
      meta.set(p.itemNo, { qty, days: sp.days, dailyCapacity: p.durationRule === 'fixed' ? null : cap });
      nodes.push({ key: String(p.itemNo), itemNo: p.itemNo, span: sp.span, deps: p.deps, condition: p.dependencyCondition, p });
    }
    const kept = skipProcesses(nodes, skip);
    const res = errors.length ? { nodes: [], finish: null, delayDays: 0, errors: [] as string[] } : scheduleNetwork(kept, a.plannedStart, workingDays, a.targetEnd);
    errors.push(...res.errors.map((e) => `Line ${a.lineCode}: ${e}`));
    if (res.delayDays > 0) warnings.push(`Line ${a.lineCode} finishes on ${res.finish}, ${res.delayDays} working day${res.delayDays === 1 ? '' : 's'} after its target completion ${a.targetEnd}.`);
    const byItem = new Map(res.nodes.map((n) => [n.itemNo, n]));
    const out = kept.map((n) => {
      const s = byItem.get(n.itemNo);
      const p = n.p;
      const m = meta.get(n.itemNo)!;
      return {
        itemNo: n.itemNo, orderLineId: p.id, processId: p.processId, processCode: p.processCode, processName: p.processName, activityExplanation: p.activityExplanation,
        plannedQty: m.qty, unitId: p.quantityBasis === 'allocation' ? null : p.unitId, unitCode: p.quantityBasis === 'allocation' ? null : p.unitCode,
        durationRule: p.durationRule, dailyCapacity: m.dailyCapacity, productionDays: m.days, durationDays: n.span, dependencyCondition: p.dependencyCondition,
        deps: n.deps, plannedStart: s?.earliestStart ?? '', plannedEnd: s?.earliestFinish ?? '', latestStart: s?.latestStart ?? '', latestFinish: s?.latestFinish ?? '',
        floatDays: s?.floatDays ?? 0, critical: s?.critical ?? false,
        departmentCardId: p.departmentCardId, supervisorEmployeeId: p.supervisorEmployeeId ?? a.supervisorEmployeeId ?? null, teamId: p.teamId ?? a.teamId ?? null,
        resourceId: p.resourceId,
      };
    });
    return {
      allocationId: Number(a.id), lineId: Number(a.lineId), lineCode: a.lineCode, lineName: a.lineName, quantity: Number(a.quantity),
      color: a.color, size: a.size, lotNo: a.lotNo, plannedStart: a.plannedStart, targetEnd: a.targetEnd, finish: res.finish, delayDays: res.delayDays,
      processes: errors.length ? [] : out, errors, warnings,
    };
  }

  /** Approves draft allocations: generates their line-wise process records and updates the order's plan dates. */
  async approve(workOrderId: number, body: { allocationIds?: (number | string)[]; confirm?: boolean; version?: string }, userId: string) {
    const ctx = await this.ctx();
    const userInt = Number(userId) || 1;
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
      const pv = await this.preview(workOrderId, body, tx);
      if (body.version && body.version !== pv.version) throw new ConflictException({ message: 'The line allocation changed since the preview — review it again.', preview: pv });
      if (pv.errors.length) throw new BadRequestException(pv.errors[0]);
      if (pv.needsConfirm && body.confirm !== true) throw new ConflictException({ message: 'Approving updates the Production Plan dates of these processes — confirm to continue.', preview: pv });
      for (const s of pv.allocations) {
        for (const p of s.processes) {
          const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
            INSERT INTO "WorkOrderLineProcess" ("allocationId", "orderLineId", "itemNo", "processId", "plannedQty", "unitId", "durationRule", "dailyCapacity", "durationDays",
              "dependencyCondition", "plannedStart", "plannedEnd", "latestStart", "latestFinish", "floatDays", critical, "departmentCardId", "supervisorEmployeeId", "teamId", "resourceId")
            VALUES (${s.allocationId}, ${p.orderLineId}, ${p.itemNo}, ${p.processId}, ${p.plannedQty}, ${p.unitId}, ${p.durationRule}, ${p.dailyCapacity}, ${p.durationDays},
              ${p.dependencyCondition}, ${p.plannedStart}::date, ${p.plannedEnd}::date, ${p.latestStart}::date, ${p.latestFinish}::date, ${p.floatDays}, ${p.critical},
              ${p.departmentCardId}, ${p.supervisorEmployeeId}, ${p.teamId}, ${p.resourceId})
            RETURNING id`);
          for (const d of p.deps) {
            await tx.$executeRaw(Prisma.sql`INSERT INTO "WorkOrderLineDependency" ("lineProcessId", "predecessorItemNo", "depType", "lagDays") VALUES (${Number(row.id)}, ${d.itemNo}, ${d.type}, ${d.lagDays})`);
          }
        }
        const n = await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET status = 'approved', "approvedBy" = ${userId}, "approvedAt" = now(), "updatedBy" = ${userId}, "updatedAt" = clock_timestamp()
          WHERE id = ${s.allocationId} AND status = 'draft'`);
        if (n !== 1) throw new ConflictException('An allocation changed while approving — try again.');
      }
      await this.applyPlanSpan(tx, workOrderId, pv.planChanges, userInt);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineAllocation', entityId: String(workOrderId), action: 'approve',
        documentNo: pv.workOrder.no ?? String(workOrderId),
        after: { lines: pv.allocations.map((s) => ({ line: s.lineCode, quantity: s.quantity, start: s.plannedStart, finish: s.finish, processes: s.processes.length })), planChanges: pv.planChanges, warnings: pv.warnings },
      }, tx);
      return { approved: pv.allocations.length, warnings: pv.warnings, planChanges: pv.planChanges };
    }, { timeout: 60_000 });
    return { ...result, workspace: await this.workspace(workOrderId) };
  }

  /** Writes process spans into the order's Production Plan; other processes and every quantity stay as they are. */
  private async applyPlanSpan(tx: Prisma.TransactionClient, workOrderId: number, changes: { processId: number; after: { start: string; end: string } }[], userInt: number) {
    if (!changes.length) return;
    const existing = (await this.plans.plansFor([workOrderId])).get(workOrderId) ?? [];
    const byProcess = new Map(existing.map((p) => [p.processId, p]));
    const rows = new Map<number, { processId: number; start: string | null; end: string | null; quantity: number | null; explanation: string | null }>();
    for (const p of existing) if (!rows.has(p.processId)) rows.set(p.processId, { processId: p.processId, start: p.start, end: p.end, quantity: p.quantity, explanation: p.explanation });
    for (const c of changes) {
      const cur = byProcess.get(c.processId);
      rows.set(c.processId, { processId: c.processId, start: c.after.start, end: c.after.end, quantity: cur?.quantity ?? null, explanation: cur?.explanation ?? 'Line-wise TNA' });
    }
    const ids = await writePlanRows(tx, workOrderId, [...rows.values()], userInt);
    // The order TNA's link to its plan row (a process that had none gets it now).
    for (const c of changes) {
      const planId = ids.get(c.processId);
      if (planId != null) {
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderTnaLine" l SET "planId" = ${planId} FROM "WorkOrderTna" w
          WHERE w.id = l."assignmentId" AND w."workOrderId" = ${workOrderId} AND w."removedAt" IS NULL AND l."processId" = ${c.processId}`);
      }
    }
  }

  /** Plan dates follow the lines that remain approved; with none left the plan keeps its dates. Quantities are never touched. */
  async refreshPlanSpan(tx: Prisma.TransactionClient, workOrderId: number, userInt: number) {
    const remaining = sanitizeRawRow(await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT lp."processId", to_char(min(lp."plannedStart"), 'YYYY-MM-DD') AS start, to_char(max(lp."plannedEnd"), 'YYYY-MM-DD') AS "end"
      FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" x ON x.id = lp."allocationId" AND x.status = 'approved'
      WHERE x."workOrderId" = ${workOrderId} GROUP BY lp."processId"`)) as any[];
    await this.applyPlanSpan(tx, workOrderId, remaining.map((r) => ({ processId: Number(r.processId), after: { start: r.start, end: r.end } })), userInt);
  }

  /** Removes a draft, or cancels an approved allocation (kept as history) while none of its processes has production. */
  async cancel(allocationId: number, body: { reason?: string | null }, userId: string) {
    const ctx = await this.ctx();
    const reason = text(body?.reason);
    const userInt = Number(userId) || 1;
    return this.prisma.$transaction(async (tx) => {
      const [a] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT a.*, l."LineCode" AS "lineCode", wo."WorkOrderNo" AS "workOrderNo" FROM "WorkOrderLineAllocation" a
        JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId" JOIN "MA_Line" l ON l."RecId" = a."lineId"
        WHERE a.id = ${allocationId} AND wo."CompanyId" = ${ctx.legacyCompanyId}`);
      if (!a) throw new NotFoundException('Allocation not found');
      const workOrderId = Number(a.workOrderId);
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
      if (a.status === 'cancelled') throw new ConflictException('This allocation is already cancelled');
      if (a.status === 'draft') {
        await tx.$executeRaw(Prisma.sql`DELETE FROM "WorkOrderLineAllocation" WHERE id = ${allocationId} AND status = 'draft'`);
      } else {
        if (!reason) throw new BadRequestException('Enter the reason for cancelling this approved line allocation');
        if (reason.length > 500) throw new BadRequestException('Reason is at most 500 characters');
        const daily = await lineDailyReady(tx);
        const own = await allocationStarted(tx, allocationId);
        if (own.entries > 0 || own.handovers > 0) {
          throw new ConflictException(`Line ${a.lineCode} has ${own.entries} daily actual${own.entries === 1 ? '' : 's'}${own.handovers ? ` and ${own.handovers} handover${own.handovers === 1 ? '' : 's'}` : ''} — a started line allocation is moved with Reallocate, not cancelled.`);
        }
        // Order Manufacturing Entry rows for these processes that no line's daily actual claims: which line made them is unknown.
        const started = await tx.$queryRaw<any[]>(Prisma.sql`
          SELECT DISTINCT pr."ProcessName" AS name FROM "MA_WorkOrderProduction" p
          JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId" JOIN "MA_Process" pr ON pr."RecId" = p."ProcessId"
          WHERE it."WorkOrderId" = ${workOrderId} AND p."IsDeleted" = 0
            AND p."ProcessId" IN (SELECT "processId" FROM "WorkOrderLineProcess" WHERE "allocationId" = ${allocationId})
            ${daily ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM "WorkOrderLineActual" x WHERE x."productionId" = p."RecId" AND x."deletedAt" IS NULL)` : Prisma.empty}`);
        if (started.length) {
          throw new ConflictException(`The order has Order Manufacturing Entries for ${started.map((s) => s.name).join(', ')} that are not linked to a line, so it can't be told whether line ${a.lineCode} made them — the allocation is moved with Reallocate, not cancelled.`);
        }
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET status = 'cancelled', "cancelledBy" = ${userId}, "cancelledAt" = now(), "cancelReason" = ${reason},
          "updatedBy" = ${userId}, "updatedAt" = clock_timestamp() WHERE id = ${allocationId}`);
        await this.refreshPlanSpan(tx, workOrderId, userInt);
      }
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineAllocation', entityId: String(allocationId),
        action: a.status === 'draft' ? AUDIT_ACTIONS.DELETE : 'cancel', documentNo: a.workOrderNo,
        before: { line: a.lineCode, quantity: Number(a.quantity), status: a.status }, after: a.status === 'draft' ? null : { status: 'cancelled', reason },
      }, tx);
      return { message: a.status === 'draft' ? 'Removed' : 'Cancelled', workOrderId };
    });
  }

  // ─────────────────────────────── Grand Gantt ───────────────────────────────

  async gantt(q: { workOrderIds?: number[]; lineIds?: number[]; departmentIds?: string[]; processIds?: number[]; teamIds?: number[]; employeeId?: string; from?: string; to?: string; criticalOnly?: boolean }) {
    const ctx = await this.ctx();
    for (const d of [q.from, q.to]) if (d && (!DATE.test(d) || toDayNumber(d) == null)) throw new BadRequestException('Date range is not valid');
    const where: Prisma.Sql[] = [Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`];
    if (q.workOrderIds?.length) where.push(Prisma.sql`a."workOrderId" IN (${Prisma.join(q.workOrderIds)})`);
    if (q.lineIds?.length) where.push(Prisma.sql`a."lineId" IN (${Prisma.join(q.lineIds)})`);
    if (q.processIds?.length) where.push(Prisma.sql`lp."processId" IN (${Prisma.join(q.processIds)})`);
    if (q.departmentIds?.length) where.push(Prisma.sql`lp."departmentCardId" IN (${Prisma.join(q.departmentIds)})`);
    if (q.teamIds?.length) where.push(Prisma.sql`lp."teamId" IN (${Prisma.join(q.teamIds)})`);
    if (q.employeeId) where.push(Prisma.sql`(lp."supervisorEmployeeId" = ${q.employeeId} OR EXISTS (SELECT 1 FROM "ProductionTeamMember" m WHERE m."teamId" = lp."teamId" AND m."employeeCardId" = ${q.employeeId}))`);
    if (q.from) where.push(Prisma.sql`lp."plannedEnd" >= ${q.from}::date`);
    if (q.to) where.push(Prisma.sql`lp."plannedStart" <= ${q.to}::date`);
    if (q.criticalOnly) where.push(Prisma.sql`lp.critical`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT lp.id, lp."allocationId", lp."itemNo", lp."processId", p."ProcessCode" AS "processCode", p."ProcessName" AS "processName",
        a."workOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", to_char(wo."DeliveryDate", 'YYYY-MM-DD') AS "deliveryDate",
        a."lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName", a.quantity::float AS "lineQty", a.color, a.size, a."lotNo",
        lp."plannedQty"::float AS "plannedQty", lp."unitId", u."UnitCode" AS "unitCode", lp."durationRule", lp."durationDays", lp."dailyCapacity"::float AS "dailyCapacity",
        to_char(lp."plannedStart", 'YYYY-MM-DD') AS "plannedStart", to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "plannedEnd",
        to_char(lp."latestStart", 'YYYY-MM-DD') AS "latestStart", to_char(lp."latestFinish", 'YYYY-MM-DD') AS "latestFinish", lp."floatDays", lp.critical,
        lp."departmentCardId", dc.name AS "departmentName", lp."supervisorEmployeeId", ec.name AS "supervisorName", lp."teamId", t.name AS "teamName",
        lp."dependencyCondition",
        COALESCE((SELECT json_agg(json_build_object('itemNo', d."predecessorItemNo", 'type', d."depType", 'lagDays', d."lagDays")) FROM "WorkOrderLineDependency" d WHERE d."lineProcessId" = lp.id), '[]'::json) AS deps
      FROM "WorkOrderLineProcess" lp
      JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId" AND a.status = 'approved'
      JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId"
      JOIN "MA_Line" l ON l."RecId" = a."lineId"
      LEFT JOIN "MA_Process" p ON p."RecId" = lp."processId"
      LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = lp."unitId"
      LEFT JOIN "DepartmentCard" dc ON dc.id = lp."departmentCardId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = lp."supervisorEmployeeId"
      LEFT JOIN "ProductionTeam" t ON t.id = lp."teamId"
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY wo."WorkOrderNo", l."LineCode", lp."plannedStart", lp."itemNo"
      LIMIT ${GANTT_MAX_ROWS + 1}`)) as any[];
    const truncated = rows.length > GANTT_MAX_ROWS;
    const list = rows.slice(0, GANTT_MAX_ROWS);
    const woIds = [...new Set(list.map((r) => Number(r.workOrderId)))];
    const { today, snaps } = woIds.length ? await this.tracking.snapshotsFor(woIds) : { today: localToday(), snaps: [] as any[] };
    const snapBy = new Map(snaps.map((s: any) => [s.id, s]));
    const workingDays = await this.calendar.workingDays(ctx.companyId);
    const cal = new WorkingCalendar(workingDays);
    const t0 = cal.indexOfDate(today)!;
    const progress = await lineProgress(this.prisma, list.map((r) => Number(r.id)));
    const out = list.map((r) => {
      const stage = snapBy.get(Number(r.workOrderId))?.stages.find((s: any) => s.key === `process:${r.processId}`);
      const endIdx = cal.indexOfDate(r.plannedEnd)!;
      const startIdx = cal.indexOfDate(r.plannedStart)!;
      const g = progress.get(Number(r.id)) ?? emptyProgress();
      // A line process measured in pieces is judged by its own daily actuals; one planned in its own unit (kg …) has no
      // line figure to compare, so it falls back to the order's Production Tracking stage, as before Phase B.
      const measured = r.unitId == null ? (r.plannedQty == null ? null : Number(r.plannedQty)) : null;
      const status = measured != null
        ? lineStatus({ plannedQty: measured, plannedStart: r.plannedStart, plannedEnd: r.plannedEnd }, g, today)
        : stage?.status === 'completed' ? 'completed' : today > r.plannedEnd ? 'delayed' : today >= r.plannedStart ? ((stage?.actualStart || g.entries) ? 'in-progress' : 'due') : 'planned';
      const { unitId: _u, ...row } = r;
      return {
        ...row, deps: (r.deps ?? []) as Dependency[], status,
        delayDays: status === 'delayed' ? Math.max(0, t0 - endIdx) : 0,
        lineActual: {
          good: g.good, rejected: g.rejected, rework: g.rework, entries: g.entries, start: g.firstDate, last: g.lastDate,
          percent: measured ? Math.min(100, Math.round((g.good / measured) * 1000) / 10) : null, handedOver: g.handedOver,
        },
        // Production Tracking's figures for the whole order (every line, and entries not linked to a line).
        orderActual: stage ? { start: stage.actualStart ?? null, end: stage.status === 'completed' ? stage.actualEnd ?? null : null, completed: stage.completed ?? 0, planned: stage.planned ?? null, unit: stage.unit ?? null, percent: stage.percent ?? null } : null,
        windowDays: endIdx - startIdx + 1,
      };
    });
    const orders = woIds.map((id) => {
      const rs = out.filter((r) => Number(r.workOrderId) === id);
      return { id, no: rs[0]?.workOrderNo ?? null, deliveryDate: rs[0]?.deliveryDate ?? null, finish: rs.reduce((m, r) => (r.plannedEnd > m ? r.plannedEnd : m), '') || null };
    });
    return {
      today, workingDays, truncated, rows: out, orders,
      range: out.length ? { from: out.reduce((m, r) => (r.plannedStart < m ? r.plannedStart : m), out[0].plannedStart), to: out.reduce((m, r) => (r.plannedEnd > m ? r.plannedEnd : m), out[0].plannedEnd) } : null,
      summary: {
        processes: out.length, critical: out.filter((r) => r.critical).length, delayed: out.filter((r) => r.status === 'delayed').length,
        completed: out.filter((r) => r.status === 'completed').length, lines: new Set(out.map((r) => r.lineId)).size, orders: woIds.length,
      },
    };
  }
}

const fmt = (n: number) => (Math.round(n * 10000) / 10000).toLocaleString('en-US');
