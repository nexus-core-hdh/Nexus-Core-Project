import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { searchCustomerAccounts } from '../plm/plm-customer-account';
import { cardOfLegacyCompanySql, companyBranchIds } from '../plm/plm-card-scope';
import { toDayNumber } from '../plm/sample-flow-schedule';
import { parsePredecessorList, type DepCondition, type Dependency } from './line-tna-schedule';
import { replanFollowers, replanVersion, type ReplanTask } from '../plm/replan-followers';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyCompanyContext } from './legacy-company-context.service';
import { sanitizeRawRow } from './raw-row.util';
import { WorkOrderService } from './work-order.service';
import { ProductionPlanService, writePlanRows } from './production-plan.service';
import { ProductionTrackingService, localToday } from './production-tracking.service';
import { assertProductionTna } from './production-tna-schema';
import {
  CleanTnaLine, MilestoneStatus, TnaStatus, TNA_STATUSES, average, cleanMilestone, cleanTnaLines, milestoneLabel, scheduleTna, tnaLineActual,
  tnaMilestoneActual, tnaProgress,
} from './production-tna.calc';

// Production TNA (Time & Action) — user decisions 2026-12-12 (memory production-tna-decisions); rules in
// production-tna.calc.ts. Tables: migration 20261212000000_production_tna (raw SQL, production-tna-schema.ts).
//
//   TNA template      ProductionTna + ProductionTnaLine, owned by the caller's legacy company. Masters are the ERP's
//                     own: Process = MA_Process, Resource = MA_Resource, Sample Type = StyleSampleType, Customer =
//                     Current Account (FI_Account, as on Work Orders and Style Cards), Style = Style Card, Style
//                     Department = Department Card. Nothing is copied into a master.
//   Assignment        A TNA assigned to a Production Order (MA_WorkOrder) generates the order's own process records
//                     (WorkOrderTnaLine — a snapshot of the template lines with the dates planned for that order) and
//                     writes the dates into the Work Order's Production Plan (MA_WorkOrderPlan, via writePlanRows —
//                     the same plan Production Tracking already reads). An existing plan is replaced only after the
//                     user confirms; the quantity already planned for a process is kept. Re-assigning closes the
//                     previous assignment (kept as history). Template edits never touch an assignment.
//   TNA vs Actual     Actuals come only from Production Tracking (ProductionTrackingService.snapshotsFor → Order
//                     Manufacturing Entry), so both screens always agree. Nothing here writes a production entry.
//   TNA Sheet         Merchandising milestones with no production entry (Lab Dip, Size Set, PPS approval …) are
//                     recorded by hand on the order's process (status + round, Submit / Approved date — migration
//                     20261213000000_production_tna_milestones). A process WITH production entries refuses it: its
//                     actuals stay Production Tracking's. Order remarks live on the assignment.
//   Re-plan           (user decision 2026-12-14) "Re-plan following processes": when a process runs late, the
//                     not-started processes after it (Previous Order No.) move forward in the Production Plan, keeping
//                     their working-day durations — only after the user confirms the preview (plm/replan-followers.ts).
//                     Actual dates and the TNA's own generated dates (history) are never changed.

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const num = (v: unknown) => (v == null ? null : Number(v));
export const TNA_TRACKING_MAX_ORDERS = 200;
const AUDIT_SCREEN = '/production-tracking/tna';

export interface TnaHeaderInput {
  explanation?: string | null;
  customerAccountId?: number | string | null;
  styleCardId?: string | null;
  styleGroup?: string | null;
  brand?: string | null;
  styleDepartmentId?: string | null;
  inUse?: boolean | null;
  lines?: unknown;
  /** The updatedAt the client loaded — a save over someone else's newer save is refused (409). */
  version?: string | null;
}
export interface AssignInput { workOrderId?: number | string; startDate?: string; confirm?: boolean }

@Injectable()
export class ProductionTnaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly calendar: CompanyCalendarService,
    private readonly workOrders: WorkOrderService,
    private readonly tracking: ProductionTrackingService,
    // Reads an order's current Production Plan (shown before it is replaced); writes go through writePlanRows.
    private readonly plans: ProductionPlanService,
  ) {}

  private async ctx(): Promise<LegacyCompanyContext> {
    await assertProductionTna(this.prisma);
    return currentLegacyCompany(this.prisma);
  }

  private bad(e: unknown): never {
    throw new BadRequestException((e as Error).message);
  }

  // ─────────────────────────────── lookups ───────────────────────────────

  async refs(kind: string, search?: string) {
    const ctx = await this.ctx();
    const q = text(search);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    switch (kind) {
      case 'process':
        return (await this.tracking.processMaster()).filter((p) => !q || `${p.code ?? ''} ${p.name}`.toLowerCase().includes(q.toLowerCase()));
      case 'resource':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT r."RecId"::int AS id, r."ResourceCode" AS code, r."Explanation" AS name FROM "MA_Resource" r
          WHERE COALESCE(r."IsDeleted", 0) = 0 AND COALESCE(r."InUse", 1) = 1 AND (r."CompanyId" = ${ctx.legacyCompanyId} OR r."CompanyId" IS NULL)
            ${like ? Prisma.sql`AND (r."ResourceCode" ILIKE ${like} OR r."Explanation" ILIKE ${like})` : Prisma.empty}
          ORDER BY r."ResourceCode" NULLS LAST, r."RecId" LIMIT 200`));
      case 'customer':
        return searchCustomerAccounts(this.prisma, q ?? undefined, 100);
      case 'sample-type':
        return this.prisma.styleSampleType.findMany({
          where: { isActive: true, ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}) },
          select: { id: true, code: true, name: true }, orderBy: [{ sequence: 'asc' }, { code: 'asc' }], take: 200,
        });
      case 'department': {
        const branches = await companyBranchIds(this.prisma, ctx.companyId);
        return this.prisma.departmentCard.findMany({
          where: { branchId: { in: branches }, isActive: true, ...(q ? { OR: [{ code: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }] } : {}) },
          select: { id: true, code: true, name: true }, orderBy: { code: 'asc' }, take: 200,
        });
      }
      case 'style':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT sc.id, sc."styleNumber" AS code, sc.title AS name, sc."groupCode", sc."groupName", sc.brand,
            sc."departmentId", dc.code AS "departmentCode", dc.name AS "departmentName",
            a."RecId"::int AS "customerAccountId", a."CurrentAccountCode" AS "customerCode", a."CurrentAccountName" AS "customerName"
          FROM "StyleCard" sc
          LEFT JOIN "DepartmentCard" dc ON dc.id = sc."departmentId"
          LEFT JOIN "FI_Account" a ON a."RecId" = sc."CurrentAccountId" AND a."CompanyId" = ${ctx.legacyCompanyId}
          WHERE ${cardOfLegacyCompanySql('sc', ctx.legacyCompanyId)}
            ${like ? Prisma.sql`AND (sc."styleNumber" ILIKE ${like} OR sc.title ILIKE ${like})` : Prisma.empty}
          ORDER BY sc."styleNumber" LIMIT 100`));
      case 'work-order':
        return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT wo."RecId"::int AS id, wo."WorkOrderNo" AS no, to_char(wo."WorkOrderDate", 'YYYY-MM-DD') AS "orderDate",
            to_char(wo."DeliveryDate", 'YYYY-MM-DD') AS "deliveryDate", COALESCE(wo."IsClosed", 0) <> 0 AS closed,
            a."RecId"::int AS "customerAccountId", a."CurrentAccountName" AS customer, sc.id AS "styleCardId", sc."styleNumber" AS "styleCode", sc.title AS "styleName",
            t."tnaNo" AS "currentTnaNo"
          FROM "MA_WorkOrder" wo
          LEFT JOIN "FI_Account" a ON a."RecId" = wo."CurrentAccountId"
          LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId" AND ${cardOfLegacyCompanySql('sc', 'wo."CompanyId"')}
          LEFT JOIN "WorkOrderTna" t ON t."workOrderId" = wo."RecId" AND t."removedAt" IS NULL
          WHERE wo."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(wo."IsDeleted", 0) = 0
            ${like ? Prisma.sql`AND (wo."WorkOrderNo" ILIKE ${like} OR wo."CustomerOrderNo" ILIKE ${like} OR a."CurrentAccountName" ILIKE ${like} OR sc."styleNumber" ILIKE ${like})` : Prisma.empty}
          ORDER BY wo."WorkOrderDate" DESC NULLS LAST, wo."RecId" DESC LIMIT 100`));
      default:
        throw new BadRequestException(`Unknown lookup "${kind}"`);
    }
  }

  // ─────────────────────────────── templates ───────────────────────────────

  async list(opts: { search?: string; inUse?: string; page?: number; pageSize?: number } = {}) {
    const ctx = await this.ctx();
    const q = text(opts.search);
    const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where: Prisma.Sql[] = [Prisma.sql`t."companyId" = ${ctx.legacyCompanyId}`];
    if (like) where.push(Prisma.sql`(t."tnaNo" ILIKE ${like} OR t.explanation ILIKE ${like} OR a."CurrentAccountName" ILIKE ${like} OR sc."styleNumber" ILIKE ${like} OR t."styleGroup" ILIKE ${like} OR t.brand ILIKE ${like})`);
    if (opts.inUse === 'true') where.push(Prisma.sql`t."inUse" = true`);
    if (opts.inUse === 'false') where.push(Prisma.sql`t."inUse" = false`);
    const pageSize = Math.min(100, Math.max(1, Number(opts.pageSize) || 25));
    const page = Math.max(1, Number(opts.page) || 1);
    const from = Prisma.sql`FROM "ProductionTna" t
      LEFT JOIN "FI_Account" a ON a."RecId" = t."customerAccountId" AND a."CompanyId" = t."companyId"
      LEFT JOIN "StyleCard" sc ON sc.id = t."styleCardId" AND ${cardOfLegacyCompanySql('sc', 't."companyId"')}
      WHERE ${Prisma.join(where, ' AND ')}`;
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::int AS total ${from}`);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t.id, t."tnaNo", t.explanation, t."inUse", t."styleGroup", t.brand, a."CurrentAccountName" AS customer, sc."styleNumber" AS "styleCode",
        (SELECT count(*)::int FROM "ProductionTnaLine" l WHERE l."tnaId" = t.id) AS lines,
        (SELECT count(*)::int FROM "WorkOrderTna" w WHERE w."tnaId" = t.id AND w."removedAt" IS NULL) AS orders,
        t."updatedAt"
      ${from}
      ORDER BY t."tnaNo" DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
    return { total, page, pageSize, rows: sanitizeRawRow(rows) };
  }

  private async owned(id: number, db: Prisma.TransactionClient | PrismaService = this.prisma, lock = false) {
    const ctx = await currentLegacyCompany(this.prisma);
    const rows = await db.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "ProductionTna" WHERE id = ${id} AND "companyId" = ${ctx.legacyCompanyId} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
    if (!rows.length) throw new NotFoundException('TNA not found');
    return rows[0];
  }

  async get(id: number) {
    const ctx = await this.ctx();
    await this.owned(id);
    const [header] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT t.id, t."tnaNo", t.explanation, t."customerAccountId"::int AS "customerAccountId", a."CurrentAccountCode" AS "customerCode", a."CurrentAccountName" AS "customerName",
        t."styleCardId", sc."styleNumber" AS "styleCode", sc.title AS "styleName", t."styleGroup", t.brand,
        t."styleDepartmentId", dc.code AS "styleDepartmentCode", dc.name AS "styleDepartmentName", t."inUse",
        t."createdBy", t."createdAt", t."updatedBy", t."updatedAt"
      FROM "ProductionTna" t
      LEFT JOIN "FI_Account" a ON a."RecId" = t."customerAccountId" AND a."CompanyId" = ${ctx.legacyCompanyId}
      LEFT JOIN "StyleCard" sc ON sc.id = t."styleCardId" AND ${cardOfLegacyCompanySql('sc', ctx.legacyCompanyId)}
      LEFT JOIN "DepartmentCard" dc ON dc.id = t."styleDepartmentId"
      WHERE t.id = ${id}`);
    const lines = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT l.id, l."itemNo", l."previousOrderNo", l."sampleTypeId", st.code AS "sampleTypeCode", st.name AS "sampleTypeName",
        l."processId", p."ProcessCode" AS "processCode", p."ProcessName" AS "processName", l."activityExplanation", l."durationDays",
        l."resourceId"::int AS "resourceId", r."ResourceCode" AS "resourceCode", r."Explanation" AS "resourceName",
        l.capacity, l.explanation, l."specialCode", l."inUse",
        l."dependencyCondition", l."parallelGroup", l."durationRule", l."quantityBasis", l."unitId", u."UnitCode" AS "unitCode", u."UnitName" AS "unitName",
        l."dailyCapacity", l."departmentCardId", dc.code AS "departmentCode", dc.name AS "departmentName",
        l."supervisorEmployeeId", ec."employeeNumber" AS "supervisorCode", ec.name AS "supervisorName",
        l."teamId", tm.code AS "teamCode", tm.name AS "teamName", l.mandatory,
        COALESCE((SELECT json_agg(json_build_object('itemNo', d."predecessorItemNo", 'type', d."depType", 'lagDays', d."lagDays") ORDER BY d."predecessorItemNo")
          FROM "ProductionTnaDependency" d WHERE d."tnaLineId" = l.id), '[]'::json) AS dependencies
      FROM "ProductionTnaLine" l
      LEFT JOIN "MA_Process" p ON p."RecId" = l."processId"
      LEFT JOIN "MA_Resource" r ON r."RecId" = l."resourceId"
      LEFT JOIN "StyleSampleType" st ON st.id = l."sampleTypeId"
      LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = l."unitId"
      LEFT JOIN "DepartmentCard" dc ON dc.id = l."departmentCardId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = l."supervisorEmployeeId"
      LEFT JOIN "ProductionTeam" tm ON tm.id = l."teamId"
      WHERE l."tnaId" = ${id} ORDER BY l."itemNo"`);
    const [{ orders, history }] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT count(*) FILTER (WHERE "removedAt" IS NULL)::int AS orders, count(*)::int AS history FROM "WorkOrderTna" WHERE "tnaId" = ${id}`);
    const h = sanitizeRawRow(header);
    return {
      ...h,
      version: header.updatedAt instanceof Date ? header.updatedAt.toISOString() : String(header.updatedAt),
      assignedOrders: orders, assignmentHistory: history,
      lines: (sanitizeRawRow(lines) as any[]).map((l) => {
        // The dependency rows, in Previous Order No.'s own order (a row saved before 2026-12-19 has none: FS + 0).
        const saved = new Map(((l.dependencies ?? []) as Dependency[]).map((d) => [Number(d.itemNo), d]));
        let items: number[] = [];
        try { items = parsePredecessorList(l.previousOrderNo); } catch { items = []; }
        const deps: Dependency[] = items.map((i) => ({ itemNo: i, type: (saved.get(i)?.type ?? 'FS') as Dependency['type'], lagDays: Number(saved.get(i)?.lagDays ?? 0) }));
        return { ...l, capacity: num(l.capacity), dailyCapacity: num(l.dailyCapacity), unitId: num(l.unitId), teamId: num(l.teamId), dependencies: deps, deps };
      }),
    };
  }

  private async validateHeader(dto: TnaHeaderInput, ctx: LegacyCompanyContext, current: any | null) {
    const explanation = text(dto.explanation);
    if (!explanation) throw new BadRequestException('Explanation is required');
    if (explanation.length > 200) throw new BadRequestException(`Explanation is ${explanation.length} characters — at most 200`);
    const styleGroup = text(dto.styleGroup);
    const brand = text(dto.brand);
    if (styleGroup && styleGroup.length > 100) throw new BadRequestException('Style Group is at most 100 characters');
    if (brand && brand.length > 100) throw new BadRequestException('Brand is at most 100 characters');

    let customerAccountId: number | null = null;
    if (dto.customerAccountId != null && dto.customerAccountId !== '') {
      customerAccountId = Number(dto.customerAccountId);
      if (!Number.isInteger(customerAccountId) || customerAccountId <= 0) throw new BadRequestException('Customer is not valid');
      // A new choice must be an eligible Current Account of this company; the saved one stays valid as it is.
      if (Number(current?.customerAccountId) !== customerAccountId) {
        const ok = await this.prisma.$queryRaw<any[]>(Prisma.sql`
          SELECT 1 FROM "FI_Account" a WHERE a."RecId" = ${customerAccountId} AND a."CompanyId" = ${ctx.legacyCompanyId}
            AND a."IsDeleted" = 0 AND COALESCE(a."CurrentAccountType", 1) IN (0, 1) AND COALESCE(a."InUse", 1) <> 0`);
        if (!ok.length) throw new BadRequestException('Customer not found');
      }
    }
    const styleCardId = text(dto.styleCardId);
    if (styleCardId && styleCardId !== current?.styleCardId) {
      const ok = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "StyleCard" sc WHERE sc.id = ${styleCardId} AND ${cardOfLegacyCompanySql('sc', ctx.legacyCompanyId)}`);
      if (!ok.length) throw new BadRequestException('Style not found');
    }
    const styleDepartmentId = text(dto.styleDepartmentId);
    if (styleDepartmentId && styleDepartmentId !== current?.styleDepartmentId) {
      const branches = await companyBranchIds(this.prisma, ctx.companyId);
      const dep = await this.prisma.departmentCard.findFirst({ where: { id: styleDepartmentId, branchId: { in: branches } }, select: { id: true } });
      if (!dep) throw new BadRequestException('Style Department not found');
    }
    return { explanation, customerAccountId, styleCardId, styleGroup, brand, styleDepartmentId, inUse: dto.inUse !== false };
  }

  private async validateLines(raw: unknown, ctx: LegacyCompanyContext): Promise<CleanTnaLine[]> {
    let lines: CleanTnaLine[];
    try { lines = cleanTnaLines(raw); } catch (e) { this.bad(e); }
    const processIds = [...new Set(lines.map((l) => l.processId))];
    const known = new Set((await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int AS id FROM "MA_Process" WHERE "RecId" IN (${Prisma.join(processIds)}) AND COALESCE("IsDeleted", 0) = 0
        AND ("CompanyId" IS NULL OR "CompanyId" = ${ctx.legacyCompanyId})`)).map((r) => Number(r.id)));
    const badProcess = lines.find((l) => !known.has(l.processId));
    if (badProcess) throw new BadRequestException(`Row ${badProcess.itemNo}: Process not found`);
    const resourceIds = [...new Set(lines.map((l) => l.resourceId).filter((x): x is number => x != null))];
    if (resourceIds.length) {
      const okR = new Set((await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int AS id FROM "MA_Resource" WHERE "RecId" IN (${Prisma.join(resourceIds)}) AND COALESCE("IsDeleted", 0) = 0
          AND ("CompanyId" IS NULL OR "CompanyId" = ${ctx.legacyCompanyId})`)).map((r) => Number(r.id)));
      const badR = lines.find((l) => l.resourceId != null && !okR.has(l.resourceId));
      if (badR) throw new BadRequestException(`Row ${badR.itemNo}: Resource not found`);
    }
    const sampleIds = [...new Set(lines.map((l) => l.sampleTypeId).filter((x): x is string => !!x))];
    if (sampleIds.length) {
      const okS = new Set((await this.prisma.styleSampleType.findMany({ where: { id: { in: sampleIds } }, select: { id: true } })).map((s) => s.id));
      const badS = lines.find((l) => l.sampleTypeId && !okS.has(l.sampleTypeId));
      if (badS) throw new BadRequestException(`Row ${badS.itemNo}: Sample Type not found`);
    }
    // Line-wise fields: Unit (MD_UnitSetItem), Department / Supervisor (this company's Department / Employee Cards),
    // Team (this company's Production Team).
    const unitIds = [...new Set(lines.map((l) => l.unitId).filter((x): x is number => x != null))];
    if (unitIds.length) {
      const ok = new Set((await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int AS id FROM "MD_UnitSetItem" WHERE "RecId" IN (${Prisma.join(unitIds)}) AND COALESCE("IsDeleted", 0) = 0`)).map((r) => Number(r.id)));
      const bad = lines.find((l) => l.unitId != null && !ok.has(l.unitId));
      if (bad) throw new BadRequestException(`Row ${bad.itemNo}: Unit not found`);
    }
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    const depIds = [...new Set(lines.map((l) => l.departmentCardId).filter((x): x is string => !!x))];
    if (depIds.length) {
      const ok = new Set((await this.prisma.departmentCard.findMany({ where: { id: { in: depIds }, branchId: { in: branches } }, select: { id: true } })).map((d) => d.id));
      const bad = lines.find((l) => l.departmentCardId && !ok.has(l.departmentCardId));
      if (bad) throw new BadRequestException(`Row ${bad.itemNo}: Department not found`);
    }
    const empIds = [...new Set(lines.map((l) => l.supervisorEmployeeId).filter((x): x is string => !!x))];
    if (empIds.length) {
      const ok = new Set((await this.prisma.employeeCard.findMany({ where: { id: { in: empIds }, branchId: { in: branches } }, select: { id: true } })).map((d) => d.id));
      const bad = lines.find((l) => l.supervisorEmployeeId && !ok.has(l.supervisorEmployeeId));
      if (bad) throw new BadRequestException(`Row ${bad.itemNo}: Supervisor not found`);
    }
    const teamIds = [...new Set(lines.map((l) => l.teamId).filter((x): x is number => x != null))];
    if (teamIds.length) {
      const ok = new Set((await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT id FROM "ProductionTeam" WHERE id IN (${Prisma.join(teamIds)}) AND "companyId" = ${ctx.legacyCompanyId}`)).map((r) => Number(r.id)));
      const bad = lines.find((l) => l.teamId != null && !ok.has(l.teamId));
      if (bad) throw new BadRequestException(`Row ${bad.itemNo}: Team not found`);
    }
    return lines;
  }

  private async writeLines(tx: Prisma.TransactionClient, tnaId: number, lines: CleanTnaLine[]) {
    const existing = new Set((await tx.$queryRaw<any[]>(Prisma.sql`SELECT id FROM "ProductionTnaLine" WHERE "tnaId" = ${tnaId}`)).map((r) => Number(r.id)));
    // Item Nos move when rows are reordered: park the kept rows out of the way of the unique (tnaId, itemNo) first.
    await tx.$executeRaw(Prisma.sql`UPDATE "ProductionTnaLine" SET "itemNo" = "itemNo" + 100000 WHERE "tnaId" = ${tnaId}`);
    const kept = new Set<number>();
    const COLS = Prisma.raw(`"itemNo", "previousOrderNo", "sampleTypeId", "processId", "activityExplanation", "durationDays",
          "resourceId", capacity, explanation, "specialCode", "inUse", "dependencyCondition", "parallelGroup", "durationRule", "quantityBasis",
          "unitId", "dailyCapacity", "departmentCardId", "supervisorEmployeeId", "teamId", mandatory`);
    for (const l of lines) {
      const values = Prisma.sql`${l.itemNo}, ${l.previousOrderNo}, ${l.sampleTypeId}, ${l.processId}, ${l.activityExplanation}, ${l.durationDays},
        ${l.resourceId}, ${l.capacity}, ${l.explanation}, ${l.specialCode}, ${l.inUse}, ${l.dependencyCondition}, ${l.parallelGroup}, ${l.durationRule},
        ${l.quantityBasis}, ${l.unitId}, ${l.dailyCapacity}, ${l.departmentCardId}, ${l.supervisorEmployeeId}, ${l.teamId}, ${l.mandatory}`;
      let lineId: number;
      if (l.id != null && existing.has(l.id) && !kept.has(l.id)) {
        kept.add(l.id);
        lineId = l.id;
        await tx.$executeRaw(Prisma.sql`UPDATE "ProductionTnaLine" SET (${COLS}) = (${values}) WHERE id = ${l.id}`);
      } else {
        const [row] = await tx.$queryRaw<any[]>(Prisma.sql`INSERT INTO "ProductionTnaLine" ("tnaId", ${COLS}) VALUES (${tnaId}, ${values}) RETURNING id`);
        lineId = Number(row.id);
      }
      // Previous Order No. normalized: one row per predecessor (type + lag), replaced with the row.
      await tx.$executeRaw(Prisma.sql`DELETE FROM "ProductionTnaDependency" WHERE "tnaLineId" = ${lineId}`);
      for (const d of l.deps) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "ProductionTnaDependency" ("tnaLineId", "predecessorItemNo", "depType", "lagDays")
          VALUES (${lineId}, ${d.itemNo}, ${d.type}, ${d.lagDays})`);
      }
    }
    const removed = [...existing].filter((id) => !kept.has(id));
    // A removed template row's order snapshots stay (their tnaLineId becomes NULL) — history is never rewritten.
    if (removed.length) await tx.$executeRaw(Prisma.sql`DELETE FROM "ProductionTnaLine" WHERE id IN (${Prisma.join(removed)})`);
  }

  private async snapshot(tx: Prisma.TransactionClient | PrismaService, id: number) {
    const [h] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ProductionTna" WHERE id = ${id}`);
    const lines = await tx.$queryRaw<any[]>(Prisma.sql`SELECT * FROM "ProductionTnaLine" WHERE "tnaId" = ${id} ORDER BY "itemNo"`);
    const deps = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT d.* FROM "ProductionTnaDependency" d JOIN "ProductionTnaLine" l ON l.id = d."tnaLineId" WHERE l."tnaId" = ${id} ORDER BY l."itemNo", d."predecessorItemNo"`);
    return { ProductionTna: sanitizeRawRow(h), ProductionTnaLine: sanitizeRawRow(lines), ProductionTnaDependency: sanitizeRawRow(deps) };
  }

  async create(dto: TnaHeaderInput, userId: string) {
    const ctx = await this.ctx();
    const h = await this.validateHeader(dto, ctx, null);
    const lines = await this.validateLines(dto.lines, ctx);
    const id = await this.prisma.$transaction(async (tx) => {
      // TNA No.: the company's next number (8 digits), serialized per company so two saves never share one.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`ProductionTna:${ctx.legacyCompanyId}`}))`);
      const [{ last }] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT COALESCE(MAX("tnaNo"::bigint), 0)::bigint AS last FROM "ProductionTna" WHERE "companyId" = ${ctx.legacyCompanyId} AND "tnaNo" ~ '^[0-9]{1,18}$'`);
      const tnaNo = String(Number(last) + 1).padStart(8, '0');
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "ProductionTna" ("companyId", "tnaNo", explanation, "customerAccountId", "styleCardId", "styleGroup", brand, "styleDepartmentId", "inUse", "createdBy", "updatedBy")
        VALUES (${ctx.legacyCompanyId}, ${tnaNo}, ${h.explanation}, ${h.customerAccountId}, ${h.styleCardId}, ${h.styleGroup}, ${h.brand}, ${h.styleDepartmentId}, ${h.inUse}, ${userId}, ${userId})
        RETURNING id`);
      const newId = Number(row.id);
      await this.writeLines(tx, newId, lines.map((l) => ({ ...l, id: null })));
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'ProductionTna', entityId: String(newId),
        action: AUDIT_ACTIONS.CREATE, documentNo: tnaNo, after: await this.snapshot(tx, newId),
      }, tx);
      return newId;
    });
    return this.get(id);
  }

  async update(id: number, dto: TnaHeaderInput, userId: string) {
    const ctx = await this.ctx();
    const current = await this.owned(id);
    const h = await this.validateHeader(dto, ctx, current);
    const lines = await this.validateLines(dto.lines, ctx);
    await this.prisma.$transaction(async (tx) => {
      const locked = await this.owned(id, tx, true);
      const version = locked.updatedAt instanceof Date ? locked.updatedAt.toISOString() : String(locked.updatedAt);
      if (dto.version && dto.version !== version) throw new ConflictException('This TNA was changed by someone else after you opened it — reload it and make your changes again.');
      const before = await this.snapshot(tx, id);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ProductionTna" SET explanation = ${h.explanation}, "customerAccountId" = ${h.customerAccountId}, "styleCardId" = ${h.styleCardId},
          "styleGroup" = ${h.styleGroup}, brand = ${h.brand}, "styleDepartmentId" = ${h.styleDepartmentId}, "inUse" = ${h.inUse},
          "updatedBy" = ${userId}, "updatedAt" = clock_timestamp()
        WHERE id = ${id}`);
      await this.writeLines(tx, id, lines);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'ProductionTna', entityId: String(id),
        action: AUDIT_ACTIONS.UPDATE, documentNo: locked.tnaNo, before, after: await this.snapshot(tx, id),
      }, tx);
    });
    return this.get(id);
  }

  /** Delete — refused while any Production Order uses (or used) this TNA: its history must stay. */
  async remove(id: number, userId: string) {
    const ctx = await this.ctx();
    await this.prisma.$transaction(async (tx) => {
      const t = await this.owned(id, tx, true);
      const [{ active, all }] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT count(*) FILTER (WHERE "removedAt" IS NULL)::int AS active, count(*)::int AS all FROM "WorkOrderTna" WHERE "tnaId" = ${id}`);
      if (all > 0) {
        throw new ConflictException(active > 0
          ? `TNA ${t.tnaNo} is assigned to ${active} Production Order${active === 1 ? '' : 's'} and can't be deleted. Untick In Use to stop using it.`
          : `TNA ${t.tnaNo} was used by Production Orders before; their history refers to it, so it can't be deleted. Untick In Use instead.`);
      }
      const before = await this.snapshot(tx, id);
      await tx.$executeRaw(Prisma.sql`DELETE FROM "ProductionTna" WHERE id = ${id}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'ProductionTna', entityId: String(id),
        action: AUDIT_ACTIONS.DELETE, documentNo: t.tnaNo, before,
      }, tx);
    });
    return { message: 'Deleted' };
  }

  // ─────────────────────────────── assignment ───────────────────────────────

  private async workOrderInfo(workOrderId: number) {
    const ctx = await currentLegacyCompany(this.prisma);
    const [wo] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT wo."RecId"::int AS id, wo."WorkOrderNo" AS no, to_char(wo."WorkOrderDate", 'YYYY-MM-DD') AS "orderDate", COALESCE(wo."IsClosed", 0) <> 0 AS closed,
        wo."CurrentAccountId"::int AS "customerAccountId", a."CurrentAccountName" AS customer, sc.id AS "styleCardId", sc."styleNumber" AS "styleCode", sc.title AS "styleName"
      FROM "MA_WorkOrder" wo
      LEFT JOIN "FI_Account" a ON a."RecId" = wo."CurrentAccountId"
      LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId" AND ${cardOfLegacyCompanySql('sc', 'wo."CompanyId"')}
      WHERE wo."RecId" = ${workOrderId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(wo."IsDeleted", 0) = 0`);
    if (!wo) throw new NotFoundException('Work order not found');
    return sanitizeRawRow(wo);
  }

  /** What assigning would do — shown to the user before anything is written. */
  async previewAssignment(tnaId: number, input: AssignInput) {
    const ctx = await this.ctx();
    const workOrderId = Number(input.workOrderId);
    if (!Number.isInteger(workOrderId) || workOrderId <= 0) throw new BadRequestException('Choose a Production Order');
    const tna = await this.get(tnaId);
    const wo = await this.workOrderInfo(workOrderId);
    const startDate = text(input.startDate) ?? wo.orderDate ?? null;
    if (!startDate || !DATE.test(startDate) || toDayNumber(startDate) == null) throw new BadRequestException('Enter a valid Start Date');
    const workingDays = await this.calendar.workingDays(ctx.companyId);
    const used = (tna.lines as any[]).filter((l) => l.inUse);
    const sched = scheduleTna(used, startDate, workingDays);
    const errors = [...sched.errors];
    if (!tna.inUse) errors.push(`TNA ${tna.tnaNo} is not In Use.`);
    if (wo.closed) errors.push(`Production Order ${wo.no} is closed.`);
    if (!used.length) errors.push('This TNA has no process row In Use.');
    const warnings: string[] = [];
    if (tna.customerAccountId && wo.customerAccountId !== tna.customerAccountId) warnings.push(`The TNA's Customer (${tna.customerName ?? '—'}) differs from the Production Order's (${wo.customer ?? 'none'}).`);
    if (tna.styleCardId && wo.styleCardId !== tna.styleCardId) warnings.push(`The TNA's Style (${tna.styleCode ?? '—'}) differs from the Production Order's (${wo.styleCode ?? 'none'}).`);

    const existingPlan = (await this.plans.plansFor([workOrderId])).get(workOrderId) ?? [];
    const [current] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT id, "tnaNo", to_char("startDate", 'YYYY-MM-DD') AS "startDate", "assignedAt" FROM "WorkOrderTna" WHERE "workOrderId" = ${workOrderId} AND "removedAt" IS NULL`);
    const started = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT DISTINCT pr."ProcessName" AS name FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId" JOIN "MA_Process" pr ON pr."RecId" = p."ProcessId"
      WHERE it."WorkOrderId" = ${workOrderId} AND p."IsDeleted" = 0 ORDER BY 1`);
    return {
      tna: { id: tna.id, tnaNo: tna.tnaNo, explanation: tna.explanation },
      workOrder: wo, startDate, finishDate: sched.finishDate, workingDays,
      lines: used.map((l) => ({
        itemNo: l.itemNo, processId: l.processId, processCode: l.processCode, processName: l.processName, activityExplanation: l.activityExplanation,
        durationDays: l.durationDays, previousOrderNo: l.previousOrderNo, ...(sched.dates.get(l.itemNo) ?? { start: null, end: null }),
      })),
      existingPlan, currentAssignment: current ? sanitizeRawRow(current) : null,
      processesWithProduction: started.map((s) => s.name as string),
      errors, warnings,
      needsConfirm: existingPlan.length > 0 || !!current,
    };
  }

  /** Assigns the TNA to a Production Order: snapshot + Production Plan, one transaction. */
  async assign(tnaId: number, input: AssignInput, userId: string) {
    const ctx = await this.ctx();
    const preview = await this.previewAssignment(tnaId, input);
    if (preview.errors.length) throw new BadRequestException(preview.errors[0]);
    if (preview.needsConfirm && input.confirm !== true) {
      throw new ConflictException({ message: 'This Production Order already has a Production Plan or a TNA — confirm to replace it.', preview });
    }
    const workOrderId = preview.workOrder.id as number;
    const tna = await this.get(tnaId);
    const used = (tna.lines as any[]).filter((l) => l.inUse);
    const userInt = Number(userId) || 1; // the legacy tables' integer user stamp (Production Plan's convention)
    const assignmentId = await this.prisma.$transaction(async (tx) => {
      // Lock the TNA (no edit can slip between preview and write) and the Work Order (writePlanRows also does).
      const locked = await this.owned(tnaId, tx, true);
      const version = locked.updatedAt instanceof Date ? locked.updatedAt.toISOString() : String(locked.updatedAt);
      if (version !== tna.version) throw new ConflictException('The TNA changed while assigning — try again.');
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
      const prev = await tx.$queryRaw<any[]>(Prisma.sql`SELECT id FROM "WorkOrderTna" WHERE "workOrderId" = ${workOrderId} AND "removedAt" IS NULL`);
      if (prev.length && !(preview.currentAssignment && Number(prev[0].id) === Number(preview.currentAssignment.id))) {
        throw new ConflictException('Someone else changed this Production Order\'s TNA meanwhile — reopen and try again.');
      }
      if (prev.length) {
        await this.assertNoLineAllocations(tx, Number(prev[0].id), preview.workOrder.no);
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderTna" SET "removedAt" = now(), "removedBy" = ${userId} WHERE id = ${Number(prev[0].id)}`);
      }
      // The quantity already planned for a process is kept (a TNA plans dates, not quantities).
      const keptQty = new Map<number, number | null>();
      for (const r of await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT pl."ProcessId"::int AS "processId", pl."Quantity" AS quantity FROM "MA_WorkOrderPlan" pl JOIN "MA_WorkOrderItem" wi ON wi."RecId" = pl."WorkOrderItemId"
        WHERE wi."WorkOrderId" = ${workOrderId} AND COALESCE(pl."IsDeleted", 0) = 0 ORDER BY pl."RecId"`)) {
        if (!keptQty.has(Number(r.processId))) keptQty.set(Number(r.processId), r.quantity == null ? null : Number(r.quantity));
      }
      const dates = new Map(preview.lines.map((l) => [l.itemNo, l]));
      const planIds = await writePlanRows(tx, workOrderId, used.map((l) => ({
        processId: l.processId,
        start: dates.get(l.itemNo)?.start ?? null,
        end: dates.get(l.itemNo)?.end ?? null,
        quantity: keptQty.get(l.processId) ?? null,
        explanation: `TNA ${tna.tnaNo}${l.activityExplanation ? ` · ${l.activityExplanation}` : ''}`.slice(0, 500),
      })), userInt);
      const [a] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "WorkOrderTna" ("workOrderId", "tnaId", "tnaNo", "tnaExplanation", "styleCardId", "startDate", "assignedBy")
        VALUES (${workOrderId}, ${tnaId}, ${tna.tnaNo}, ${tna.explanation}, ${preview.workOrder.styleCardId ?? null}, ${preview.startDate}::date, ${userId}) RETURNING id`);
      const aid = Number(a.id);
      for (const l of used) {
        const d = dates.get(l.itemNo);
        const [ol] = await tx.$queryRaw<any[]>(Prisma.sql`
          INSERT INTO "WorkOrderTnaLine" ("assignmentId", "tnaLineId", "itemNo", "previousOrderNo", "sampleTypeId", "processId", "activityExplanation", "durationDays",
            "resourceId", capacity, explanation, "specialCode", "plannedStart", "plannedEnd", "planId",
            "dependencyCondition", "parallelGroup", "durationRule", "quantityBasis", "unitId", "dailyCapacity", "departmentCardId", "supervisorEmployeeId", "teamId", mandatory)
          VALUES (${aid}, ${l.id}, ${l.itemNo}, ${l.previousOrderNo}, ${l.sampleTypeId}, ${l.processId}, ${l.activityExplanation}, ${l.durationDays},
            ${l.resourceId}, ${l.capacity}, ${l.explanation}, ${l.specialCode}, ${d?.start ?? null}::date, ${d?.end ?? null}::date, ${planIds.get(l.processId) ?? null},
            ${l.dependencyCondition ?? 'AND'}, ${l.parallelGroup ?? null}, ${l.durationRule ?? 'fixed'}, ${l.quantityBasis ?? 'allocation'}, ${l.unitId ?? null},
            ${l.dailyCapacity ?? null}, ${l.departmentCardId ?? null}, ${l.supervisorEmployeeId ?? null}, ${l.teamId ?? null}, ${l.mandatory !== false})
          RETURNING id`);
        // The order keeps its own copy of the dependencies (template edits never change an order's history).
        for (const dep of (l.deps ?? []) as Dependency[]) {
          await tx.$executeRaw(Prisma.sql`INSERT INTO "WorkOrderTnaDependency" ("orderLineId", "predecessorItemNo", "depType", "lagDays")
            VALUES (${Number(ol.id)}, ${dep.itemNo}, ${dep.type}, ${dep.lagDays})`);
        }
      }
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTna', entityId: String(aid), action: 'assign',
        documentNo: preview.workOrder.no, parentEntityType: 'ProductionTna', parentEntityId: String(tnaId), parentDocumentNo: tna.tnaNo,
        before: { existingPlan: preview.existingPlan, previousAssignment: preview.currentAssignment },
        after: { startDate: preview.startDate, lines: preview.lines },
      }, tx);
      return aid;
    });
    return { assignmentId, ...(await this.tracking_({ workOrderId })) };
  }

  /** Line-wise TNA: the order's line allocations are built on this assignment, so it may not be replaced or removed
   *  while any is live (draft or approved). Cancelled ones are history and don't block. */
  private async assertNoLineAllocations(tx: Prisma.TransactionClient, assignmentId: number, workOrderNo: string | null) {
    const exists = await tx.$queryRaw<any[]>(Prisma.sql`SELECT to_regclass('"WorkOrderLineAllocation"') IS NOT NULL AS ok`);
    if (!exists[0]?.ok) return;
    const [{ n }] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int AS n FROM "WorkOrderLineAllocation" WHERE "assignmentId" = ${assignmentId} AND status <> 'cancelled'`);
    if (Number(n) > 0) {
      throw new ConflictException(`Production Order ${workOrderNo ?? ''} has ${n} line allocation${Number(n) === 1 ? '' : 's'} on this TNA (Line-wise TNA). Cancel them there before changing or removing the TNA.`);
    }
  }

  /** Ends an order's TNA assignment (kept as history). Its Production Plan stays as it is. */
  async unassign(assignmentId: number, userId: string) {
    const ctx = await this.ctx();
    await this.prisma.$transaction(async (tx) => {
      const [a] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT w.id, w."tnaId", w."tnaNo", wo."WorkOrderNo" AS "workOrderNo" FROM "WorkOrderTna" w JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
        WHERE w.id = ${assignmentId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL FOR UPDATE OF w`);
      if (!a) throw new NotFoundException('Assignment not found');
      await this.assertNoLineAllocations(tx, assignmentId, a.workOrderNo);
      await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderTna" SET "removedAt" = now(), "removedBy" = ${userId} WHERE id = ${assignmentId}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTna', entityId: String(assignmentId), action: 'unassign',
        documentNo: a.workOrderNo, parentEntityType: 'ProductionTna', parentEntityId: String(a.tnaId), parentDocumentNo: a.tnaNo,
      }, tx);
    });
    return { message: 'Removed' };
  }

  /** Puts an order's TNA process on hold (a reason is required) or releases it. */
  async setHold(lineId: number, body: { onHold?: boolean; reason?: string | null }, userId: string) {
    const ctx = await this.ctx();
    const onHold = body.onHold === true;
    const reason = text(body.reason);
    if (onHold && !reason) throw new BadRequestException('Enter the reason for putting this process on hold');
    if (reason && reason.length > 500) throw new BadRequestException('Reason is at most 500 characters');
    await this.prisma.$transaction(async (tx) => {
      const [l] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT l.id, l."onHold", l."holdReason", l."itemNo", w.id AS "assignmentId", wo."WorkOrderNo" AS "workOrderNo"
        FROM "WorkOrderTnaLine" l JOIN "WorkOrderTna" w ON w.id = l."assignmentId" JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
        WHERE l.id = ${lineId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL FOR UPDATE OF l`);
      if (!l) throw new NotFoundException('TNA process not found');
      await tx.$executeRaw(Prisma.sql`
        UPDATE "WorkOrderTnaLine" SET "onHold" = ${onHold}, "holdReason" = ${onHold ? reason : null}, "holdBy" = ${onHold ? userId : null}, "holdAt" = ${onHold ? new Date() : null}
        WHERE id = ${lineId}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTnaLine', entityId: String(lineId), action: onHold ? 'hold' : 'release',
        documentNo: l.workOrderNo, parentEntityType: 'WorkOrderTna', parentEntityId: String(l.assignmentId),
        before: { onHold: l.onHold, holdReason: l.holdReason }, after: { onHold, holdReason: onHold ? reason : null },
      }, tx);
    });
    return { message: onHold ? 'On hold' : 'Released' };
  }

  /** Records a merchandising milestone on an order's TNA process (status null clears it). Refused once the process has
   *  production entries: its actuals then come from Production Tracking only. */
  async setMilestone(lineId: number, body: unknown, userId: string) {
    const ctx = await this.ctx();
    let m: ReturnType<typeof cleanMilestone>;
    try { m = cleanMilestone(body, localToday()); } catch (e: any) { throw new BadRequestException(e.message); }
    const [found] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT l."processId", w."workOrderId"::int AS "workOrderId" FROM "WorkOrderTnaLine" l JOIN "WorkOrderTna" w ON w.id = l."assignmentId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
      WHERE l.id = ${lineId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL`);
    if (!found) throw new NotFoundException('TNA process not found');
    const { snaps } = await this.tracking.snapshotsFor([found.workOrderId]);
    const stage = snaps[0]?.stages.find((st) => st.key === `process:${found.processId}`);
    if (m.status && stage && (stage.completed > 0 || stage.actualStart)) {
      throw new ConflictException('This process has production entries: its actual dates come from Production Tracking (Order Manufacturing Entry), not from a milestone entry.');
    }
    await this.prisma.$transaction(async (tx) => {
      const [l] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT l.id, l."milestoneStatus", l."milestoneRound", to_char(l."submittedAt", 'YYYY-MM-DD') AS "submittedAt", to_char(l."doneAt", 'YYYY-MM-DD') AS "doneAt",
          l."milestoneRemarks", w.id AS "assignmentId", wo."WorkOrderNo" AS "workOrderNo"
        FROM "WorkOrderTnaLine" l JOIN "WorkOrderTna" w ON w.id = l."assignmentId" JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
        WHERE l.id = ${lineId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL FOR UPDATE OF l`);
      if (!l) throw new NotFoundException('TNA process not found');
      await tx.$executeRaw(Prisma.sql`
        UPDATE "WorkOrderTnaLine" SET "milestoneStatus" = ${m.status}, "milestoneRound" = ${m.round}, "submittedAt" = ${m.submittedAt}::date,
          "doneAt" = ${m.doneAt}::date, "milestoneRemarks" = ${m.remarks}, "milestoneBy" = ${userId}, "milestoneAt" = ${new Date()}
        WHERE id = ${lineId}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTnaLine', entityId: String(lineId), action: 'milestone',
        documentNo: l.workOrderNo, parentEntityType: 'WorkOrderTna', parentEntityId: String(l.assignmentId),
        before: { status: l.milestoneStatus, round: l.milestoneRound, submittedAt: l.submittedAt, doneAt: l.doneAt, remarks: l.milestoneRemarks },
        after: m,
      }, tx);
    });
    return { message: m.status ? 'Milestone saved' : 'Milestone cleared' };
  }

  /** The order's TNA remarks (TNA Sheet "Remarks" column). */
  async setRemarks(assignmentId: number, body: { remarks?: string | null }, userId: string) {
    const ctx = await this.ctx();
    const remarks = text(body?.remarks);
    if (remarks && remarks.length > 500) throw new BadRequestException('Remarks are at most 500 characters');
    await this.prisma.$transaction(async (tx) => {
      const [w] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT w.id, w.remarks, wo."WorkOrderNo" AS "workOrderNo" FROM "WorkOrderTna" w JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
        WHERE w.id = ${assignmentId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL FOR UPDATE OF w`);
      if (!w) throw new NotFoundException('TNA assignment not found');
      await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderTna" SET remarks = ${remarks}, "remarksBy" = ${userId}, "remarksAt" = ${new Date()} WHERE id = ${assignmentId}`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTna', entityId: String(assignmentId), action: AUDIT_ACTIONS.UPDATE,
        documentNo: w.workOrderNo, before: { remarks: w.remarks }, after: { remarks },
      }, tx);
    });
    return { message: 'Remarks saved' };
  }

  // ─────────────────────────────── Re-plan following processes ───────────────────────────────

  /** The order's processes as the re-plan rule sees them (live Production Plan dates, actuals, plan row link). */
  private async replanState(assignmentId: number) {
    const ctx = await this.ctx();
    const [a] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT w.id, w."workOrderId"::int AS "workOrderId" FROM "WorkOrderTna" w JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
      WHERE w.id = ${assignmentId} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND w."removedAt" IS NULL`);
    if (!a) throw new NotFoundException('TNA assignment not found');
    const report = await this.tracking_({ workOrderId: a.workOrderId });
    const order = report.orders.find((o) => o.assignmentId === assignmentId);
    if (!order) throw new NotFoundException('TNA assignment not found');
    const plans = await this.prisma.$queryRaw<{ id: number; planId: number | null }[]>(Prisma.sql`
      SELECT l.id, l."planId"::int AS "planId" FROM "WorkOrderTnaLine" l
      JOIN "MA_WorkOrderPlan" pl ON pl."RecId" = l."planId" AND COALESCE(pl."IsDeleted", 0) = 0
      WHERE l."assignmentId" = ${assignmentId}`);
    const planOf = new Map(plans.map((p) => [Number(p.id), p.planId == null ? null : Number(p.planId)]));
    const depsOf = await this.orderLineDeps(order.lines.map((l) => ({ id: l.id, previousOrderNo: l.previousOrderNo })));
    const condOf = new Map((await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT id, "dependencyCondition" AS c FROM "WorkOrderTnaLine" WHERE "assignmentId" = ${assignmentId}`)).map((r) => [Number(r.id), r.c as DepCondition]));
    const tasks: (ReplanTask & { planId: number | null; name: string })[] = order.lines.map((l) => ({
      key: String(l.id), itemNo: l.itemNo, previousItemNo: null, deps: depsOf.get(l.id) ?? [], condition: condOf.get(l.id) ?? 'AND',
      plannedStart: l.plannedStart, plannedEnd: l.plannedEnd, actualStart: l.actualStart, actualEnd: l.actualEnd, completed: l.status === 'completed',
      editable: l.inPlan && planOf.get(l.id) != null, planId: planOf.get(l.id) ?? null, name: l.processName,
    }));
    const workingDays = await this.calendar.workingDays(ctx.companyId);
    return { ctx, order, tasks, today: report.today, workingDays };
  }

  /** An order's process dependencies: its saved rows (type / lag), FS + 0 for a predecessor saved before 2026-12-19. */
  private async orderLineDeps(lines: { id: number; previousOrderNo: string | null }[]): Promise<Map<number, Dependency[]>> {
    const out = new Map<number, Dependency[]>();
    if (!lines.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "orderLineId" AS id, "predecessorItemNo" AS "itemNo", "depType" AS type, "lagDays" FROM "WorkOrderTnaDependency"
      WHERE "orderLineId" IN (${Prisma.join(lines.map((l) => l.id))})`);
    for (const l of lines) {
      let items: number[] = [];
      try { items = parsePredecessorList(l.previousOrderNo); } catch { items = []; }
      const saved = new Map(rows.filter((r) => Number(r.id) === l.id).map((r) => [Number(r.itemNo), r]));
      out.set(l.id, items.map((i) => ({ itemNo: i, type: (saved.get(i)?.type ?? 'FS') as Dependency['type'], lagDays: Number(saved.get(i)?.lagDays ?? 0) })));
    }
    return out;
  }

  private replanResult(st: Awaited<ReturnType<ProductionTnaService['replanState']>>) {
    const { changes, projectedFinish } = replanFollowers(st.tasks, st.today, st.workingDays);
    const name = new Map(st.tasks.map((t) => [t.itemNo, t.name]));
    return {
      assignmentId: st.order.assignmentId, workOrderNo: st.order.workOrderNo, tnaNo: st.order.tnaNo, today: st.today, deliveryDate: st.order.deliveryDate,
      version: replanVersion(st.tasks), projectedFinish,
      lateForDelivery: !!st.order.deliveryDate && !!projectedFinish && projectedFinish > st.order.deliveryDate,
      changes: changes.map((c) => ({ ...c, lineId: Number(c.key), processName: name.get(c.itemNo) ?? null, afterName: name.get(c.after) ?? null })),
    };
  }

  /** What "Re-plan following processes" would move (nothing is written). */
  async previewReplan(assignmentId: number) {
    return this.replanResult(await this.replanState(assignmentId));
  }

  /** Writes the previewed dates into the Work Order's Production Plan. Refused (409) when the dates changed since. */
  async applyReplan(assignmentId: number, body: { version?: unknown }, userId: string) {
    const version = text(body?.version);
    if (!version) throw new BadRequestException('Preview the re-plan first');
    const userInt = Number(userId) || 1; // the legacy tables' integer user stamp (Production Plan's convention)
    return this.prisma.$transaction(async (tx) => {
      const before = await this.replanState(assignmentId);
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${before.order.workOrderId} FOR UPDATE`);
      const st = await this.replanState(assignmentId);
      const result = this.replanResult(st);
      if (result.version !== version) throw new ConflictException({ message: 'The dates changed since the preview. Review the re-plan again.', preview: result });
      if (!result.changes.length) return { ...result, applied: 0 };
      const planOf = new Map(st.tasks.map((t) => [t.key, t.planId]));
      for (const c of result.changes) {
        const planId = planOf.get(c.key);
        if (planId == null) continue;
        await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderPlan" SET "StartDate" = ${c.to.start}::date, "EndDate" = ${c.to.end}::date, "UpdatedAt" = now(), "UpdatedBy" = ${userInt}
          WHERE "RecId" = ${planId}`);
      }
      await this.audit.record({
        userId, companyId: st.ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderTna', entityId: String(assignmentId), action: 'replan',
        documentNo: st.order.workOrderNo, before: { plan: result.changes.map((c) => ({ process: c.processName, ...c.from })) },
        after: { plan: result.changes.map((c) => ({ process: c.processName, ...c.to })) },
      }, tx);
      return { ...result, applied: result.changes.length };
    });
  }

  // ─────────────────────────────── TNA vs Actual ───────────────────────────────

  async trackingReport(q: { tnaId?: number; workOrderId?: number; status?: string; search?: string }) {
    await this.ctx();
    if (q.status && !TNA_STATUSES.includes(q.status as TnaStatus)) throw new BadRequestException('Status is not valid');
    if (q.tnaId) await this.owned(q.tnaId);
    if (q.workOrderId) await this.workOrders.assertOwned(q.workOrderId);
    return this.tracking_(q);
  }

  private async tracking_(q: { tnaId?: number; workOrderId?: number; status?: string; search?: string }) {
    const ctx = await currentLegacyCompany(this.prisma);
    const where: Prisma.Sql[] = [Prisma.sql`w."removedAt" IS NULL`, Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`];
    if (q.tnaId) where.push(Prisma.sql`w."tnaId" = ${q.tnaId}`);
    if (q.workOrderId) where.push(Prisma.sql`w."workOrderId" = ${q.workOrderId}`);
    const s = text(q.search);
    if (s) {
      const like = `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(Prisma.sql`(wo."WorkOrderNo" ILIKE ${like} OR w."tnaNo" ILIKE ${like} OR a."CurrentAccountName" ILIKE ${like} OR sc."styleNumber" ILIKE ${like} OR sc.title ILIKE ${like})`);
    }
    const assignments = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT w.id, w."workOrderId"::int AS "workOrderId", w."tnaId", w."tnaNo", w."tnaExplanation", to_char(w."startDate", 'YYYY-MM-DD') AS "startDate", w."assignedAt", w.remarks,
        wo."WorkOrderNo" AS "workOrderNo", to_char(wo."DeliveryDate", 'YYYY-MM-DD') AS "deliveryDate", a."CurrentAccountName" AS customer,
        COALESCE(sc."styleNumber", sw."styleNumber") AS "styleCode", COALESCE(sc.title, sw.title) AS "styleName"
      FROM "WorkOrderTna" w
      JOIN "MA_WorkOrder" wo ON wo."RecId" = w."workOrderId"
      LEFT JOIN "FI_Account" a ON a."RecId" = wo."CurrentAccountId"
      LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId" AND ${cardOfLegacyCompanySql('sc', 'wo."CompanyId"')}
      LEFT JOIN "StyleCard" sw ON sw.id = w."styleCardId" AND ${cardOfLegacyCompanySql('sw', 'wo."CompanyId"')}
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY w."assignedAt" DESC, w.id DESC LIMIT ${TNA_TRACKING_MAX_ORDERS + 1}`)) as any[];
    const truncated = assignments.length > TNA_TRACKING_MAX_ORDERS;
    const list = assignments.slice(0, TNA_TRACKING_MAX_ORDERS);
    const ids = list.map((x) => Number(x.id));
    const lines = ids.length ? sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT l.id, l."assignmentId", l."tnaLineId", l."itemNo", l."previousOrderNo", l."processId", p."ProcessCode" AS "processCode", p."ProcessName" AS "processName",
        l."activityExplanation", l."durationDays", st.name AS "sampleTypeName", r."ResourceCode" AS "resourceCode", r."Explanation" AS "resourceName",
        to_char(l."plannedStart", 'YYYY-MM-DD') AS "tnaStart", to_char(l."plannedEnd", 'YYYY-MM-DD') AS "tnaEnd",
        l."onHold", l."holdReason", l."holdAt",
        l."milestoneStatus", l."milestoneRound", to_char(l."submittedAt", 'YYYY-MM-DD') AS "submittedAt", to_char(l."doneAt", 'YYYY-MM-DD') AS "doneAt", l."milestoneRemarks"
      FROM "WorkOrderTnaLine" l
      LEFT JOIN "MA_Process" p ON p."RecId" = l."processId"
      LEFT JOIN "MA_Resource" r ON r."RecId" = l."resourceId"
      LEFT JOIN "StyleSampleType" st ON st.id = l."sampleTypeId"
      WHERE l."assignmentId" IN (${Prisma.join(ids)}) ORDER BY l."assignmentId", l."itemNo"`)) as any[] : [];
    const { today, snaps } = await this.tracking.snapshotsFor([...new Set(list.map((x) => x.workOrderId as number))]);
    const snapById = new Map(snaps.map((x) => [x.id, x]));
    const workingDays = await this.calendar.workingDays(ctx.companyId);

    const orders = list.map((asg) => {
      const snap = snapById.get(asg.workOrderId);
      const rows = lines.filter((l) => Number(l.assignmentId) === Number(asg.id)).map((l) => {
        const stage = snap?.stages.find((st) => st.key === `process:${l.processId}`);
        // Planned dates: the Work Order's live Production Plan (the user may have moved them there);
        // without a plan row for the process any more, the dates this TNA generated are shown, marked.
        const inPlan = !!stage?.plan;
        const plannedStart: string | null = inPlan ? stage!.plan!.start : l.tnaStart;
        const plannedEnd: string | null = inPlan ? stage!.plan!.end : l.tnaEnd;
        // Actual source: production entries when there are any; else the hand-recorded milestone; else nothing yet.
        const hasProduction = !!stage && (stage.completed > 0 || !!stage.actualStart);
        const mStatus = (l.milestoneStatus ?? null) as MilestoneStatus | null;
        const source: 'production' | 'milestone' | null = hasProduction ? 'production' : mStatus ? 'milestone' : null;
        const act = source === 'milestone'
          ? tnaMilestoneActual({ status: mStatus!, submittedAt: l.submittedAt ?? null, doneAt: l.doneAt ?? null }, { start: plannedStart, end: plannedEnd }, today, !!l.onHold, workingDays)
          : tnaLineActual(stage, !!l.onHold, workingDays);
        const milestone = {
          status: mStatus, round: l.milestoneRound == null ? null : Number(l.milestoneRound), label: milestoneLabel(mStatus, l.milestoneRound == null ? null : Number(l.milestoneRound)),
          submittedAt: l.submittedAt ?? null, doneAt: l.doneAt ?? null, remarks: l.milestoneRemarks ?? null,
        };
        return {
          id: Number(l.id), tnaLineId: l.tnaLineId == null ? null : Number(l.tnaLineId), itemNo: l.itemNo, previousOrderNo: l.previousOrderNo,
          processId: l.processId, processCode: l.processCode, processName: l.processName ?? `Process ${l.processId}`,
          activityExplanation: l.activityExplanation, sampleTypeName: l.sampleTypeName, resourceCode: l.resourceCode, resourceName: l.resourceName,
          plannedStart, plannedEnd, inPlan,
          tnaStart: l.tnaStart, tnaEnd: l.tnaEnd, plannedDuration: l.durationDays,
          plannedQty: stage?.planned ?? null, completedQty: stage?.completed ?? 0, unit: stage?.unit ?? null,
          ...act, onHold: !!l.onHold, holdReason: l.holdReason ?? null,
          source, hasProduction, milestone,
        };
      });
      const count = (s: TnaStatus) => rows.filter((r) => r.status === s).length;
      return {
        assignmentId: Number(asg.id), workOrderId: asg.workOrderId, workOrderNo: asg.workOrderNo, customer: asg.customer,
        style: { code: asg.styleCode ?? null, name: asg.styleName ?? null }, deliveryDate: asg.deliveryDate,
        orderDate: snap?.orderDate ?? null, customerOrderNo: snap?.customerOrderNo ?? null, orderQty: snap ? snap.orderQty : null, remarks: asg.remarks ?? null,
        tnaId: asg.tnaId, tnaNo: asg.tnaNo, tnaExplanation: asg.tnaExplanation, startDate: asg.startDate, assignedAt: asg.assignedAt,
        progress: tnaProgress(rows),
        counts: { total: rows.length, notStarted: count('not-started'), inProgress: count('in-progress'), completed: count('completed'), delayed: count('delayed'), onHold: count('on-hold') },
        warnings: snap?.warnings ?? (snap ? [] : ['Production Tracking figures could not be read for this order.']),
        lines: q.status ? rows.filter((r) => r.status === q.status) : rows,
      };
    }).filter((o) => !q.status || o.lines.length);

    // Template grid "Actual Duration": average over the orders using the TNA where the process is completed.
    const perLine = new Map<number, (number | null)[]>();
    for (const o of orders) for (const l of o.lines) {
      if (l.tnaLineId == null || l.status !== 'completed') continue;
      perLine.set(l.tnaLineId, [...(perLine.get(l.tnaLineId) ?? []), l.actualDuration]);
    }
    const all = orders.flatMap((o) => o.lines);
    return {
      today, truncated, generatedAt: new Date().toISOString(),
      // The company's working weekdays (0 = Sunday), so the Gantt chart can shade the days off.
      workingDays,
      summary: {
        orders: orders.length, processes: all.length,
        completed: all.filter((l) => l.status === 'completed').length, inProgress: all.filter((l) => l.status === 'in-progress').length,
        notStarted: all.filter((l) => l.status === 'not-started').length, delayed: all.filter((l) => l.status === 'delayed').length,
        onHold: all.filter((l) => l.status === 'on-hold').length, averageProgress: average(orders.map((o) => o.progress)),
      },
      lineAverages: Object.fromEntries([...perLine].map(([k, v]) => [k, average(v)])),
      orders,
    };
  }
}
