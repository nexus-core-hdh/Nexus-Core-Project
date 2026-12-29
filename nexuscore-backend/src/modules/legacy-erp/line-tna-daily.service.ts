import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { companyBranchIds } from '../plm/plm-card-scope';
import { toDayNumber } from '../plm/sample-flow-schedule';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyCompanyContext } from './legacy-company-context.service';
import { sanitizeRawRow } from './raw-row.util';
import { localToday } from './production-tracking.service';
import { OrderManufacturingService } from './order-manufacturing.service';
import { LineTnaService } from './line-tna.service';
import { WorkingCalendar } from './line-tna-schedule';
import { allocationStarted, emptyProgress, lineDailyReady, lineProgress, lineStatus } from './line-tna-progress';

// Line-wise Production TNA, Phase B (user decisions 2026-12-19, memory line-wise-tna-decisions;
// docs/LINE_WISE_TNA_IMPLEMENTATION_MAP.md §6). Migration 20261221000000_line_tna_daily (raw SQL).
//
//   Daily plan     the planned quantity of an approved line process per date (and optional shift). Generate fills the
//                  working days of the process's scheduled window that have no plan yet (capacity per day for the
//                  capacity rules, an even split for a fixed duration); it never overwrites a saved day.
//   Daily actual   decision 2: the normal Order Manufacturing Entry receipt (MA_WorkOrderProduction IN row + size
//                  rows, through OrderManufacturingService.writeReceipt — same rules as that screen) plus the line's
//                  detail row (rejected, rework, employee, shift, resource, downtime, delay reason). Both are written
//                  in one transaction. Good is never stored twice: it is the production row's live quantity.
//                  Posting needs line-tna:update AND order-manufacturing:update (the controller checks both).
//   Handover       good output of a line process issued to a following process of the same order (on its own line or
//                  another line): at most good − already handed over; received as accepted + rejected ≤ issued, or
//                  cancelled while still issued. Following = the receiving process lists the giving one's TNA row
//                  among its own predecessors. No cross-line DEPENDENCY is ever created by a handover.
//   Reallocation   moves the not-yet-started quantity of an approved line to another line as a new draft (approved
//                  there with the normal preview / approve). The source keeps every actual; its quantity is reduced
//                  (never below what it has produced) and its piece-based process quantities follow. History kept.
// Every query is scoped to the caller's legacy company; another company's records answer 404.

const AUDIT_SCREEN = '/production-tna/line-daily';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const EPS = 1e-6;
const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const fmt = (n: number) => r4(n).toLocaleString('en-US');

type Db = Prisma.TransactionClient | PrismaService;

export interface ActualInput {
  lineProcessId?: number | string; actualDate?: string; color?: string; sizes?: Record<string, number | string | null>;
  rejectedQty?: number | string | null; reworkQty?: number | string | null; shiftId?: string | null; employeeId?: string | null;
  resourceId?: number | string | null; factoryId?: number | string | null; documentNo?: string | null; qualityTypeId?: number | string | null;
  weight?: number | string | null; downtimeMinutes?: number | string | null; delayReason?: string | null; remarks?: string | null; requestKey?: string | null;
}
export interface PlanEntryInput { lineProcessId?: number | string; planDate?: string; shiftId?: string | null; plannedQty?: number | string | null; remarks?: string | null }
export interface HandoverInput { fromLineProcessId?: number | string; toLineProcessId?: number | string; qty?: number | string; handoverDate?: string; remarks?: string | null; requestKey?: string | null }
export interface ReceiveInput { receivedDate?: string; acceptedQty?: number | string; rejectedQty?: number | string; remarks?: string | null }
export interface ReallocateInput { toLineId?: number | string; quantity?: number | string; plannedStart?: string; reason?: string | null }

/** A line process's quantity in pieces (the allocation's unit); null for a process planned in its own unit (kg, m …). */
export const pieceQty = (lp: { unitId: number | null; plannedQty: number | null }) => (lp.unitId == null ? lp.plannedQty : null);

@Injectable()
export class LineTnaDailyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly calendar: CompanyCalendarService,
    private readonly manufacturing: OrderManufacturingService,
    private readonly lineTna: LineTnaService,
  ) {}

  private async ctx(): Promise<LegacyCompanyContext> {
    if (!(await lineDailyReady(this.prisma))) {
      throw new ServiceUnavailableException('Line-wise daily production isn\'t available yet: migration 20261221000000_line_tna_daily is not applied. Ask an administrator to apply it.');
    }
    return currentLegacyCompany(this.prisma);
  }

  // ─────────────────────────────── helpers ───────────────────────────────

  private validDate(v: unknown, label: string, opts: { notFuture?: boolean } = {}) {
    const d = text(v);
    if (!d || !DATE.test(d) || toDayNumber(d) == null) throw new BadRequestException(`${label} is not a valid date`);
    if (opts.notFuture && d > localToday()) throw new BadRequestException(`${label} can't be in the future`);
    return d;
  }
  private qty(v: unknown, label: string, opts: { positive?: boolean; optional?: boolean } = {}): number {
    if (v == null || String(v).trim() === '') {
      if (opts.optional) return 0;
      throw new BadRequestException(`${label} is required`);
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new BadRequestException(`${label} must be 0 or more`);
    if (opts.positive && n <= 0) throw new BadRequestException(`${label} must be more than 0`);
    return r4(n);
  }
  private posInt(v: unknown, label: string): number | null {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} is not valid`);
    return n;
  }
  private limit(v: string | null, max: number, label: string) {
    if (v && v.length > max) throw new BadRequestException(`${label} is at most ${max} characters`);
    return v;
  }
  private async assertEmployee(id: string | null, ctx: LegacyCompanyContext, label: string) {
    if (!id) return;
    const branches = await companyBranchIds(this.prisma, ctx.companyId);
    if (!(await this.prisma.employeeCard.findFirst({ where: { id, branchId: { in: branches } }, select: { id: true } }))) throw new BadRequestException(`${label} not found`);
  }
  private async assertShift(id: string | null, db: Db = this.prisma) {
    if (!id) return;
    const r = await db.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "Shift" WHERE id = ${id} AND "isActive"`);
    if (!r.length) throw new BadRequestException('Shift not found');
  }
  private async assertResource(id: number | null, ctx: LegacyCompanyContext) {
    if (id == null) return;
    const r = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "MA_Resource" WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0 AND ("CompanyId" IS NULL OR "CompanyId" = ${ctx.legacyCompanyId})`);
    if (!r.length) throw new BadRequestException('Resource not found');
  }

  private static readonly LP_SELECT = Prisma.sql`
    SELECT lp.id, lp."allocationId", lp."itemNo", lp."processId", pr."ProcessCode" AS "processCode", pr."ProcessName" AS "processName",
      lp."plannedQty"::float AS "plannedQty", lp."unitId", u."UnitCode" AS "unitCode", lp."durationRule", lp."dailyCapacity"::float AS "dailyCapacity",
      to_char(lp."plannedStart", 'YYYY-MM-DD') AS "plannedStart", to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "plannedEnd", lp.critical, lp."floatDays",
      a."workOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", a."lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName",
      a.quantity::float AS "lineQty", a.color, a.size, a."lotNo", a.status AS "allocationStatus",
      COALESCE(lp."supervisorEmployeeId", a."supervisorEmployeeId") AS "supervisorEmployeeId", ec.name AS "supervisorName",
      COALESCE(lp."teamId", a."teamId") AS "teamId", t.name AS "teamName",
      (COALESCE(wo."IsClosed", 0) = 1 OR COALESCE(wo."IsLocked", 0) = 1 OR COALESCE(wo."IsCancelled", 0) = 1) AS "orderLocked"
    FROM "WorkOrderLineProcess" lp
    JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
    JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId"
    JOIN "MA_Line" l ON l."RecId" = a."lineId"
    LEFT JOIN "MA_Process" pr ON pr."RecId" = lp."processId"
    LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = lp."unitId"
    LEFT JOIN "EmployeeCard" ec ON ec.id = COALESCE(lp."supervisorEmployeeId", a."supervisorEmployeeId")
    LEFT JOIN "ProductionTeam" t ON t.id = COALESCE(lp."teamId", a."teamId")`;

  private shapeLp(r: any) {
    return {
      ...r, id: Number(r.id), allocationId: Number(r.allocationId), itemNo: Number(r.itemNo), processId: Number(r.processId), lineId: Number(r.lineId),
      workOrderId: Number(r.workOrderId), unitId: r.unitId == null ? null : Number(r.unitId), plannedQty: r.plannedQty == null ? null : Number(r.plannedQty),
      teamId: r.teamId == null ? null : Number(r.teamId), orderLocked: !!r.orderLocked,
    };
  }

  /** One line process of the caller's company; `approved` refuses one whose allocation is no longer approved. */
  private async lineProcess(id: number, db: Db = this.prisma, opts: { lock?: boolean; approved?: boolean } = {}) {
    const ctx = await currentLegacyCompany(this.prisma);
    if (opts.lock) await db.$queryRaw(Prisma.sql`SELECT 1 FROM "WorkOrderLineProcess" WHERE id = ${id} FOR UPDATE`);
    const [r] = await db.$queryRaw<any[]>(Prisma.sql`${LineTnaDailyService.LP_SELECT}
      WHERE lp.id = ${id} AND wo."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(wo."IsDeleted", 0) = 0`);
    if (!r) throw new NotFoundException('Line process not found');
    const lp = this.shapeLp(sanitizeRawRow(r));
    if (opts.approved && lp.allocationStatus !== 'approved') throw new ConflictException(`Line ${lp.lineCode}'s allocation is ${lp.allocationStatus} — only an approved line takes daily plans, actuals and handovers.`);
    return lp;
  }

  // ─────────────────────────────── daily board ───────────────────────────────

  /** Every approved line process that is due on `date` (in its window, planned or reported that day, or overdue and not finished). */
  async board(q: { date?: string; lineId?: number; workOrderId?: number }) {
    const ctx = await this.ctx();
    const date = this.validDate(q.date ?? localToday(), 'Date');
    const today = localToday();
    // Overdue rows look back 90 days past their planned end (an older unfinished process belongs in the delay report).
    const back = new Date(`${date}T00:00:00Z`); back.setUTCDate(back.getUTCDate() - 90);
    const since = back.toISOString().slice(0, 10);
    const rows = (sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`${LineTnaDailyService.LP_SELECT}
      WHERE wo."CompanyId" = ${ctx.legacyCompanyId} AND COALESCE(wo."IsDeleted", 0) = 0 AND a.status = 'approved'
        ${q.lineId ? Prisma.sql`AND a."lineId" = ${q.lineId}` : Prisma.empty}
        ${q.workOrderId ? Prisma.sql`AND a."workOrderId" = ${q.workOrderId}` : Prisma.empty}
        AND ((lp."plannedStart" <= ${date}::date AND lp."plannedEnd" >= ${since}::date)
          OR EXISTS (SELECT 1 FROM "WorkOrderLineDailyPlan" dp WHERE dp."lineProcessId" = lp.id AND dp."planDate" = ${date}::date)
          OR EXISTS (SELECT 1 FROM "WorkOrderLineActual" x WHERE x."lineProcessId" = lp.id AND x."actualDate" = ${date}::date AND x."deletedAt" IS NULL))
      ORDER BY l."LineCode", wo."WorkOrderNo", lp."itemNo" LIMIT 2000`)) as any[]).map((r) => this.shapeLp(r));
    const ids = rows.map((r) => r.id);
    const [total, day, toDate] = await Promise.all([
      lineProgress(this.prisma, ids), lineProgress(this.prisma, ids, { from: date, upTo: date }), lineProgress(this.prisma, ids, { upTo: date }),
    ]);
    const plans = ids.length ? sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "lineProcessId" AS id, COALESCE(sum("plannedQty") FILTER (WHERE "planDate" = ${date}::date), 0)::float AS day,
        COALESCE(sum("plannedQty") FILTER (WHERE "planDate" <= ${date}::date), 0)::float AS "toDate", count(*)::int AS n,
        count(*) FILTER (WHERE "planDate" = ${date}::date)::int AS "dayRows", count(*) FILTER (WHERE "planDate" = ${date}::date AND "shiftId" IS NOT NULL)::int AS "dayShiftRows"
      FROM "WorkOrderLineDailyPlan" WHERE "lineProcessId" IN (${Prisma.join(ids)}) GROUP BY 1`)) as any[] : [];
    const planBy = new Map(plans.map((p) => [Number(p.id), p]));
    const out = rows.map((r) => {
      const g = total.get(r.id) ?? emptyProgress();
      const d = day.get(r.id) ?? emptyProgress();
      const p = planBy.get(r.id);
      const measured = pieceQty(r);
      const status = lineStatus({ plannedQty: measured, plannedStart: r.plannedStart, plannedEnd: r.plannedEnd }, g, today);
      return {
        ...r, status,
        dayPlan: p ? Number(p.day) : null, dayPlanRows: p ? Number(p.dayRows) : 0, dayShiftRows: p ? Number(p.dayShiftRows) : 0, planToDate: p ? Number(p.toDate) : null, hasPlan: !!p,
        day: { good: d.good, rejected: d.rejected, rework: d.rework, downtimeMinutes: d.downtimeMinutes, entries: d.entries },
        goodToDate: (toDate.get(r.id) ?? emptyProgress()).good,
        total: g, balance: measured == null ? null : r4(Math.max(0, measured - g.good)),
        percent: measured ? Math.min(100, Math.round((g.good / measured) * 1000) / 10) : null,
        handoverable: r4(g.good - g.handedOver),
        inWindow: r.plannedStart <= date && date <= r.plannedEnd,
      };
    }).filter((r) => r.inWindow || r.dayPlanRows > 0 || r.day.entries > 0 || (r.plannedEnd < date && r.status !== 'completed'));
    return {
      date, today, rows: out,
      summary: {
        processes: out.length, dayPlan: r4(out.reduce((t, r) => t + (r.dayPlan ?? 0), 0)), dayGood: r4(out.reduce((t, r) => t + r.day.good, 0)),
        dayRejected: r4(out.reduce((t, r) => t + r.day.rejected, 0)), dayRework: r4(out.reduce((t, r) => t + r.day.rework, 0)),
        delayed: out.filter((r) => r.status === 'delayed').length, lines: new Set(out.map((r) => r.lineId)).size,
      },
    };
  }

  // ─────────────────────────────── one line process ───────────────────────────────

  async processContext(id: number) {
    await this.ctx();
    const lp = await this.lineProcess(id);
    const today = localToday();
    const progress = (await lineProgress(this.prisma, [id])).get(id)!;
    const colors = (await this.manufacturing.colorSizes(lp.workOrderId))
      .filter((c) => !lp.color || c.color.toLowerCase() === String(lp.color).toLowerCase())
      .map((c) => ({ color: c.color, sizes: lp.size ? c.sizes.filter((s) => s.toLowerCase() === String(lp.size).toLowerCase()) : c.sizes }))
      .filter((c) => c.sizes.length);
    const [plans, actuals, handovers, successors, shifts] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT dp.id, to_char(dp."planDate", 'YYYY-MM-DD') AS "planDate", dp."shiftId", s.name AS "shiftName", dp."plannedQty"::float AS "plannedQty", dp.remarks, dp.source, dp."updatedAt"
        FROM "WorkOrderLineDailyPlan" dp LEFT JOIN "Shift" s ON s.id = dp."shiftId" WHERE dp."lineProcessId" = ${id} ORDER BY dp."planDate", s.name NULLS FIRST`).then(sanitizeRawRow),
      this.actualRows(id),
      this.handoverRows({ lineProcessId: id }),
      this.successors(lp),
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT id, name, "startTime", "endTime" FROM "Shift" WHERE "isActive" ORDER BY "startTime"`),
    ]);
    const measured = pieceQty(lp);
    return {
      today, process: lp, colors, shifts, plans, actuals, handovers, successors, progress,
      status: lineStatus({ plannedQty: measured, plannedStart: lp.plannedStart, plannedEnd: lp.plannedEnd }, progress, today),
      handoverable: r4(progress.good - progress.handedOver),
      planTotal: r4((plans as any[]).reduce((t, p) => t + Number(p.plannedQty), 0)),
    };
  }

  private async actualRows(lineProcessId: number) {
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT a.id, a."productionId"::int AS "productionId", to_char(a."actualDate", 'YYYY-MM-DD') AS "actualDate", a."shiftId", s.name AS "shiftName",
        a."employeeId", e.name AS "employeeName", a."resourceId"::int AS "resourceId", r."ResourceCode" AS "resourceCode",
        a."rejectedQty"::float AS "rejectedQty", a."reworkQty"::float AS "reworkQty", a."downtimeMinutes", a."delayReason", a.remarks,
        a."createdAt", a."createdBy", a."updatedAt", a."deletedAt", a."deleteReason",
        p."IsDeleted" = 1 AS "productionDeleted", p."DocumentNo" AS "documentNo", p."CurrentAccountId"::int AS "factoryId", f."CurrentAccountName" AS "factoryName",
        p."ProductionSubType"::int AS "qualityTypeId", q."QualityName" AS "qualityName", p."Weight"::float AS weight,
        COALESCE((SELECT json_object_agg(trim(split_part(iv."Explanation", '‖', 2)), v."Quantity")
          FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
          WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0), '{}'::json) AS sizes,
        (SELECT min(trim(split_part(iv."Explanation", '‖', 1))) FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
          WHERE v."WorkOrderProductionId" = p."RecId") AS color
      FROM "WorkOrderLineActual" a
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = a."productionId"
      LEFT JOIN "Shift" s ON s.id = a."shiftId" LEFT JOIN "EmployeeCard" e ON e.id = a."employeeId"
      LEFT JOIN "MA_Resource" r ON r."RecId" = a."resourceId" LEFT JOIN "FI_Account" f ON f."RecId" = p."CurrentAccountId"
      LEFT JOIN "MA_QualityType" q ON q."RecId" = p."ProductionSubType"
      WHERE a."lineProcessId" = ${lineProcessId}
      ORDER BY a."actualDate" DESC, a.id DESC`)) as any[];
    return rows.map((r) => {
      const sizes = Object.fromEntries(Object.entries(r.sizes ?? {}).map(([k, v]) => [k, Number(v) || 0]));
      const live = !r.deletedAt && !r.productionDeleted;
      return { ...r, sizes, good: live ? r4(Object.values(sizes).reduce((t: number, v) => t + Number(v), 0)) : 0, live };
    });
  }

  /** Processes (on any approved line of the same order) whose TNA predecessors include this one: where its output goes next. */
  private async successors(lp: { workOrderId: number; itemNo: number; id: number }) {
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT lp.id, lp."itemNo", pr."ProcessName" AS "processName", l."LineCode" AS "lineCode", a."lineId"
      FROM "WorkOrderLineProcess" lp JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId" AND a.status = 'approved'
      JOIN "MA_Line" l ON l."RecId" = a."lineId" LEFT JOIN "MA_Process" pr ON pr."RecId" = lp."processId"
      WHERE a."workOrderId" = ${lp.workOrderId} AND lp.id <> ${lp.id}
        AND EXISTS (SELECT 1 FROM "WorkOrderLineDependency" d WHERE d."lineProcessId" = lp.id AND d."predecessorItemNo" = ${lp.itemNo})
      ORDER BY l."LineCode", lp."itemNo"`));
  }

  // ─────────────────────────────── daily plan ───────────────────────────────

  /** Sets (number) or clears (null) the planned quantity of process × date × shift. */
  async savePlans(body: { entries?: PlanEntryInput[] }, userId: string) {
    const ctx = await this.ctx();
    if (!Array.isArray(body?.entries) || !body.entries.length) throw new BadRequestException('entries must be a non-empty list');
    if (body.entries.length > 500) throw new BadRequestException('At most 500 plan entries at once');
    const clean = [] as { lineProcessId: number; planDate: string; shiftId: string | null; plannedQty: number | null; remarks: string | null }[];
    for (const [i, e] of body.entries.entries()) {
      const at = `Plan row ${i + 1}`;
      const lineProcessId = this.posInt(e.lineProcessId, `${at}: process`);
      if (lineProcessId == null) throw new BadRequestException(`${at}: process is required`);
      const planDate = this.validDate(e.planDate, `${at}: date`);
      const shiftId = text(e.shiftId);
      const plannedQty = e.plannedQty == null || String(e.plannedQty).trim() === '' ? null : this.qty(e.plannedQty, `${at}: planned quantity`);
      clean.push({ lineProcessId, planDate, shiftId, plannedQty, remarks: this.limit(text(e.remarks), 500, `${at}: remarks`) });
    }
    const keys = new Set<string>();
    for (const c of clean) {
      const k = `${c.lineProcessId}|${c.planDate}|${c.shiftId ?? ''}`;
      if (keys.has(k)) throw new BadRequestException(`The same process, date and shift is listed twice (${c.planDate}).`);
      keys.add(k);
    }
    const changes: any[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const c of clean) {
        const lp = await this.lineProcess(c.lineProcessId, tx, { lock: true, approved: true });
        await this.assertShift(c.shiftId, tx);
        const [cur] = await tx.$queryRaw<any[]>(Prisma.sql`
          SELECT id, "plannedQty"::float AS q, remarks FROM "WorkOrderLineDailyPlan"
          WHERE "lineProcessId" = ${c.lineProcessId} AND "planDate" = ${c.planDate}::date AND COALESCE("shiftId", '') = ${c.shiftId ?? ''} FOR UPDATE`);
        if (c.plannedQty == null) {
          if (cur) { await tx.$executeRaw(Prisma.sql`DELETE FROM "WorkOrderLineDailyPlan" WHERE id = ${cur.id}`); changes.push({ lp, c, before: Number(cur.q), after: null }); }
          continue;
        }
        if (cur) {
          if (Number(cur.q) === c.plannedQty && (cur.remarks ?? null) === c.remarks) continue;
          await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineDailyPlan" SET "plannedQty" = ${c.plannedQty}, remarks = ${c.remarks}, source = 'manual', "updatedBy" = ${userId}, "updatedAt" = now() WHERE id = ${cur.id}`);
        } else {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "WorkOrderLineDailyPlan" ("lineProcessId", "planDate", "shiftId", "plannedQty", "supervisorEmployeeId", "teamId", remarks, source, "createdBy", "updatedBy")
            VALUES (${c.lineProcessId}, ${c.planDate}::date, ${c.shiftId}, ${c.plannedQty}, ${lp.supervisorEmployeeId}, ${lp.teamId}, ${c.remarks}, 'manual', ${userId}, ${userId})`);
        }
        changes.push({ lp, c, before: cur ? Number(cur.q) : null, after: c.plannedQty });
      }
      if (changes.length) {
        await this.audit.record({
          userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineDailyPlan', entityId: String(changes[0].lp.id), action: 'daily-plan-save',
          documentNo: changes[0].lp.workOrderNo,
          after: { changes: changes.map((x) => ({ order: x.lp.workOrderNo, line: x.lp.lineCode, process: x.lp.processName, date: x.c.planDate, shift: x.c.shiftId, before: x.before, after: x.after })) },
        }, tx);
      }
    });
    return { changed: changes.length };
  }

  /** Fills the empty working days of each process's scheduled window with the rest of its planned quantity. */
  async generatePlans(body: { lineProcessIds?: (number | string)[] }, userId: string) {
    const ctx = await this.ctx();
    const ids = [...new Set((body?.lineProcessIds ?? []).map((v) => this.posInt(v, 'Process')).filter((x): x is number => x != null))];
    if (!ids.length) throw new BadRequestException('Choose the processes to plan');
    if (ids.length > 300) throw new BadRequestException('At most 300 processes at once');
    const cal = new WorkingCalendar(await this.calendar.workingDays(ctx.companyId));
    const skipped: { lineProcessId: number; reason: string }[] = [];
    let created = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const id of ids) {
        const lp = await this.lineProcess(id, tx, { lock: true, approved: true });
        const label = `${lp.lineCode} ${lp.processName}`;
        if (lp.plannedQty == null || !(lp.plannedQty > 0)) { skipped.push({ lineProcessId: id, reason: `${label}: no planned quantity` }); continue; }
        const existing = await tx.$queryRaw<any[]>(Prisma.sql`SELECT to_char("planDate", 'YYYY-MM-DD') AS d, "plannedQty"::float AS q FROM "WorkOrderLineDailyPlan" WHERE "lineProcessId" = ${id}`);
        const taken = new Set(existing.map((e) => e.d));
        const left0 = r4(lp.plannedQty - existing.reduce((t, e) => t + Number(e.q), 0));
        const days: string[] = [];
        for (let i = cal.indexOfDate(lp.plannedStart)!, end = cal.indexOfDate(lp.plannedEnd)!; i <= end; i++) {
          const d = cal.dateOf(i);
          if (d >= lp.plannedStart && d <= lp.plannedEnd && !taken.has(d)) days.push(d);
        }
        if (left0 <= EPS) { skipped.push({ lineProcessId: id, reason: `${label}: already fully planned` }); continue; }
        if (!days.length) { skipped.push({ lineProcessId: id, reason: `${label}: every working day of its window already has a plan` }); continue; }
        const split = splitQuantity(left0, days.length, lp.durationRule === 'fixed' ? null : lp.dailyCapacity);
        for (const [i, q] of split.entries()) {
          if (!(q > 0)) continue;
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "WorkOrderLineDailyPlan" ("lineProcessId", "planDate", "shiftId", "plannedQty", "supervisorEmployeeId", "teamId", source, "createdBy", "updatedBy")
            VALUES (${id}, ${days[i]}::date, NULL, ${q}, ${lp.supervisorEmployeeId}, ${lp.teamId}, 'generated', ${userId}, ${userId})`);
          created++;
        }
      }
      if (created) {
        await this.audit.record({
          userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineDailyPlan', entityId: String(ids[0]), action: 'daily-plan-generate',
          after: { processes: ids, created, skipped },
        }, tx);
      }
    }, { timeout: 60_000 });
    return { created, skipped };
  }

  // ─────────────────────────────── daily actual ───────────────────────────────

  private async cleanActual(dto: ActualInput, ctx: LegacyCompanyContext, lp: Awaited<ReturnType<LineTnaDailyService['lineProcess']>>) {
    const actualDate = this.validDate(dto.actualDate, 'Production date', { notFuture: true });
    const color = text(dto.color);
    if (!color) throw new BadRequestException('Choose the Production Colour');
    if (lp.color && color.toLowerCase() !== String(lp.color).toLowerCase()) throw new BadRequestException(`Line ${lp.lineCode} is allocated colour ${lp.color} only.`);
    const sizes: Record<string, number> = {};
    for (const [s, v] of Object.entries(dto.sizes ?? {})) {
      const q = this.qty(v, `Good quantity (${s})`, { optional: true });
      if (q > 0 && lp.size && s.toLowerCase() !== String(lp.size).toLowerCase()) throw new BadRequestException(`Line ${lp.lineCode} is allocated size ${lp.size} only.`);
      sizes[s] = q;
    }
    const good = r4(Object.values(sizes).reduce((t, q) => t + q, 0));
    const rejectedQty = this.qty(dto.rejectedQty, 'Rejected quantity', { optional: true });
    const reworkQty = this.qty(dto.reworkQty, 'Rework quantity', { optional: true });
    if (good + rejectedQty + reworkQty <= 0) throw new BadRequestException('Enter the good, rejected or rework quantity');
    const downtime = dto.downtimeMinutes == null || String(dto.downtimeMinutes).trim() === '' ? 0 : Number(dto.downtimeMinutes);
    if (!Number.isInteger(downtime) || downtime < 0 || downtime > 1440) throw new BadRequestException('Downtime is whole minutes between 0 and 1440');
    const shiftId = text(dto.shiftId);
    const employeeId = text(dto.employeeId);
    const resourceId = this.posInt(dto.resourceId, 'Resource');
    const factoryId = this.posInt(dto.factoryId, 'Factory');
    const qualityTypeId = this.posInt(dto.qualityTypeId, 'Type');
    const weight = dto.weight == null || String(dto.weight).trim() === '' ? null : this.qty(dto.weight, 'Weight');
    await this.assertShift(shiftId);
    await this.assertEmployee(employeeId, ctx, 'Employee');
    await this.assertResource(resourceId, ctx);
    return {
      actualDate, color, sizes, good, rejectedQty, reworkQty, downtime, shiftId, employeeId, resourceId, factoryId, qualityTypeId, weight,
      documentNo: this.limit(text(dto.documentNo), 50, 'Document No'), delayReason: this.limit(text(dto.delayReason), 200, 'Delay reason'),
      remarks: this.limit(text(dto.remarks), 500, 'Remarks'), requestKey: this.limit(text(dto.requestKey), 80, 'Request key'),
    };
  }

  private warningsFor(lp: { plannedQty: number | null; unitId: number | null; lineCode: string; processName: string | null }, good: number, rejected: number) {
    const planned = pieceQty(lp);
    return planned != null && good + rejected > planned + EPS
      ? [`Line ${lp.lineCode} ${lp.processName}: good + rejected (${fmt(good + rejected)}) is more than its planned ${fmt(planned)}.`]
      : [];
  }

  /** Posts a daily actual: the Manufacturing IN entry + the line's detail row, in one transaction. A repeated requestKey writes nothing. */
  async postActual(dto: ActualInput, userId: string) {
    const ctx = await this.ctx();
    const id = this.posInt(dto?.lineProcessId, 'Process');
    if (id == null) throw new BadRequestException('Choose the line process');
    const lp = await this.lineProcess(id, this.prisma, { approved: true });
    const v = await this.cleanActual(dto, ctx, lp);
    const target = await this.manufacturing.receiptTarget(lp.workOrderId, lp.processId, v.color, { newEntry: true });
    const res = await this.prisma.$transaction(async (tx) => {
      await this.lineProcess(id, tx, { lock: true, approved: true });
      if (v.requestKey) {
        const [dup] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT id, "lineProcessId" FROM "WorkOrderLineActual" WHERE "requestKey" = ${v.requestKey}`);
        if (dup) {
          if (Number(dup.lineProcessId) !== id) throw new ConflictException('This request was already used for another process.');
          return { id: Number(dup.id), replayed: true };
        }
      }
      const productionId = await this.manufacturing.writeReceipt(tx, target, {
        id: null, factoryId: v.factoryId, date: v.actualDate, documentNo: v.documentNo, qualityTypeId: v.qualityTypeId, weight: v.weight,
        explanation: `Line ${lp.lineCode}${v.remarks ? ` — ${v.remarks}` : ''}`.slice(0, 250), resourceId: v.resourceId, sizes: v.sizes,
      }, { userId, companyId: ctx.companyId });
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "WorkOrderLineActual" ("lineProcessId", "productionId", "actualDate", "shiftId", "employeeId", "resourceId", "rejectedQty", "reworkQty",
          "downtimeMinutes", "delayReason", remarks, "requestKey", "createdBy", "updatedBy")
        VALUES (${id}, ${productionId}, ${v.actualDate}::date, ${v.shiftId}, ${v.employeeId}, ${v.resourceId}, ${v.rejectedQty}, ${v.reworkQty},
          ${v.downtime}, ${v.delayReason}, ${v.remarks}, ${v.requestKey}, ${userId}, ${userId})
        RETURNING id`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineActual', entityId: String(row.id), action: AUDIT_ACTIONS.CREATE,
        documentNo: lp.workOrderNo, parentEntityType: 'MA_WorkOrderProduction', parentEntityId: String(productionId),
        after: { line: lp.lineCode, process: lp.processName, date: v.actualDate, colour: target.color, good: v.good, sizes: v.sizes, rejected: v.rejectedQty, rework: v.reworkQty, downtimeMinutes: v.downtime, delayReason: v.delayReason },
      }, tx);
      return { id: Number(row.id), replayed: false };
    });
    const g = (await lineProgress(this.prisma, [id])).get(id)!;
    return { ...res, warnings: res.replayed ? [] : this.warningsFor(lp, g.good, g.rejected), context: await this.processContext(id) };
  }

  private async liveActual(actualId: number, tx: Db) {
    const ctx = await currentLegacyCompany(this.prisma);
    const [a] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT a.*, a."productionId"::int AS pid FROM "WorkOrderLineActual" a
      JOIN "WorkOrderLineProcess" lp ON lp.id = a."lineProcessId" JOIN "WorkOrderLineAllocation" x ON x.id = lp."allocationId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = x."workOrderId"
      WHERE a.id = ${actualId} AND wo."CompanyId" = ${ctx.legacyCompanyId}`);
    if (!a) throw new NotFoundException('Daily actual not found');
    if (a.deletedAt) throw new ConflictException('This daily actual was deleted');
    const [p] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT p."IsDeleted", COALESCE((SELECT sum(v."Quantity") FROM "MA_WorkOrderProductionVariant" v WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0), 0)::float AS good
      FROM "MA_WorkOrderProduction" p WHERE p."RecId" = ${a.pid}`);
    if (!p || Number(p.IsDeleted) === 1) throw new ConflictException('The manufacturing entry of this actual was deleted in Order Manufacturing Entry.');
    return { a, good: r4(Number(p.good) || 0) };
  }

  /** Corrects a daily actual (production row + detail row). Its colour stays; good can't drop below what was handed over. */
  async updateActual(actualId: number, dto: ActualInput, userId: string) {
    const ctx = await this.ctx();
    const { a: cur0 } = await this.liveActual(actualId, this.prisma);
    const id = Number(cur0.lineProcessId);
    const lp = await this.lineProcess(id, this.prisma, { approved: true });
    const v = await this.cleanActual(dto, ctx, lp);
    const curColor = (await this.actualRows(id)).find((r) => Number(r.id) === actualId)?.color ?? null;
    if (curColor && curColor.toLowerCase() !== v.color.toLowerCase()) throw new BadRequestException('The colour of a posted actual can\'t be changed — delete it and enter it again.');
    const target = await this.manufacturing.receiptTarget(lp.workOrderId, lp.processId, v.color, { newEntry: false });
    await this.prisma.$transaction(async (tx) => {
      await this.lineProcess(id, tx, { lock: true, approved: true });
      const { a, good: oldGood } = await this.liveActual(actualId, tx);
      const g = (await lineProgress(tx, [id])).get(id)!;
      if (g.good - oldGood + v.good + EPS < g.handedOver) {
        throw new ConflictException(`${fmt(g.handedOver)} of this process's good output was already handed over — good can't go below that (it would be ${fmt(g.good - oldGood + v.good)}).`);
      }
      await this.manufacturing.writeReceipt(tx, target, {
        id: Number(a.pid), factoryId: v.factoryId, date: v.actualDate, documentNo: v.documentNo, qualityTypeId: v.qualityTypeId, weight: v.weight,
        explanation: `Line ${lp.lineCode}${v.remarks ? ` — ${v.remarks}` : ''}`.slice(0, 250), resourceId: v.resourceId, sizes: v.sizes,
      }, { userId, companyId: ctx.companyId });
      await tx.$executeRaw(Prisma.sql`
        UPDATE "WorkOrderLineActual" SET "actualDate" = ${v.actualDate}::date, "shiftId" = ${v.shiftId}, "employeeId" = ${v.employeeId}, "resourceId" = ${v.resourceId},
          "rejectedQty" = ${v.rejectedQty}, "reworkQty" = ${v.reworkQty}, "downtimeMinutes" = ${v.downtime}, "delayReason" = ${v.delayReason}, remarks = ${v.remarks},
          "updatedBy" = ${userId}, "updatedAt" = now()
        WHERE id = ${actualId} AND "deletedAt" IS NULL`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineActual', entityId: String(actualId), action: AUDIT_ACTIONS.UPDATE,
        documentNo: lp.workOrderNo, parentEntityType: 'MA_WorkOrderProduction', parentEntityId: String(a.pid),
        before: { date: sanitizeRawRow(a).actualDate, good: oldGood, rejected: Number(a.rejectedQty), rework: Number(a.reworkQty), downtimeMinutes: Number(a.downtimeMinutes), delayReason: a.delayReason },
        after: { date: v.actualDate, good: v.good, sizes: v.sizes, rejected: v.rejectedQty, rework: v.reworkQty, downtimeMinutes: v.downtime, delayReason: v.delayReason },
      }, tx);
    });
    const g = (await lineProgress(this.prisma, [id])).get(id)!;
    return { id: actualId, warnings: this.warningsFor(lp, g.good, g.rejected), context: await this.processContext(id) };
  }

  /** Deletes a daily actual: its manufacturing entry is soft-deleted and the detail row kept with the reason. */
  async deleteActual(actualId: number, body: { reason?: string | null }, userId: string) {
    const ctx = await this.ctx();
    const reason = this.limit(text(body?.reason), 500, 'Reason');
    if (!reason) throw new BadRequestException('Enter the reason for deleting this daily actual');
    const { a: cur0 } = await this.liveActual(actualId, this.prisma);
    const id = Number(cur0.lineProcessId);
    const lp = await this.lineProcess(id);
    if (lp.orderLocked) throw new ForbiddenException(`Production Order ${lp.workOrderNo} is closed, locked or cancelled — manufacturing entries cannot be changed.`);
    await this.prisma.$transaction(async (tx) => {
      await this.lineProcess(id, tx, { lock: true });
      const { a, good } = await this.liveActual(actualId, tx);
      const g = (await lineProgress(tx, [id])).get(id)!;
      if (g.good - good + EPS < g.handedOver) throw new ConflictException(`${fmt(g.handedOver)} of this process's good output was already handed over — cancel those handovers first.`);
      await this.manufacturing.deleteReceipt(tx, lp.workOrderId, Number(a.pid), { userId, companyId: ctx.companyId });
      await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineActual" SET "deletedAt" = now(), "deletedBy" = ${userId}, "deleteReason" = ${reason}, "updatedBy" = ${userId}, "updatedAt" = now() WHERE id = ${actualId} AND "deletedAt" IS NULL`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineActual', entityId: String(actualId), action: AUDIT_ACTIONS.DELETE,
        documentNo: lp.workOrderNo, parentEntityType: 'MA_WorkOrderProduction', parentEntityId: String(a.pid),
        before: { line: lp.lineCode, process: lp.processName, date: sanitizeRawRow(a).actualDate, good, rejected: Number(a.rejectedQty), rework: Number(a.reworkQty) }, after: { reason },
      }, tx);
    });
    return { message: 'Deleted', context: await this.processContext(id) };
  }

  // ─────────────────────────────── handover ───────────────────────────────

  async handoverRows(q: { workOrderId?: number; lineId?: number; status?: string; lineProcessId?: number }) {
    const ctx = await this.ctx();
    if (q.status && !['issued', 'received', 'cancelled'].includes(q.status)) throw new BadRequestException('Status is not valid');
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT h.id, h."workOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", h."fromLineProcessId", h."toLineProcessId",
        fl."LineCode" AS "fromLine", fp."ProcessName" AS "fromProcess", f."itemNo" AS "fromItemNo",
        tl."LineCode" AS "toLine", tp."ProcessName" AS "toProcess", t."itemNo" AS "toItemNo",
        h.qty::float AS qty, to_char(h."handoverDate", 'YYYY-MM-DD') AS "handoverDate", h.remarks, h.status, h."issuedBy", h."issuedAt",
        to_char(h."receivedDate", 'YYYY-MM-DD') AS "receivedDate", h."receivedBy", h."receivedQty"::float AS "receivedQty", h."acceptedQty"::float AS "acceptedQty",
        h."rejectedQty"::float AS "rejectedQty", h."receiveRemarks", h."cancelledAt", h."cancelReason"
      FROM "WorkOrderLineHandover" h
      JOIN "MA_WorkOrder" wo ON wo."RecId" = h."workOrderId"
      JOIN "WorkOrderLineProcess" f ON f.id = h."fromLineProcessId" JOIN "WorkOrderLineAllocation" fa ON fa.id = f."allocationId" JOIN "MA_Line" fl ON fl."RecId" = fa."lineId"
      JOIN "WorkOrderLineProcess" t ON t.id = h."toLineProcessId" JOIN "WorkOrderLineAllocation" ta ON ta.id = t."allocationId" JOIN "MA_Line" tl ON tl."RecId" = ta."lineId"
      LEFT JOIN "MA_Process" fp ON fp."RecId" = f."processId" LEFT JOIN "MA_Process" tp ON tp."RecId" = t."processId"
      WHERE wo."CompanyId" = ${ctx.legacyCompanyId}
        ${q.workOrderId ? Prisma.sql`AND h."workOrderId" = ${q.workOrderId}` : Prisma.empty}
        ${q.lineId ? Prisma.sql`AND (fa."lineId" = ${q.lineId} OR ta."lineId" = ${q.lineId})` : Prisma.empty}
        ${q.lineProcessId ? Prisma.sql`AND (h."fromLineProcessId" = ${q.lineProcessId} OR h."toLineProcessId" = ${q.lineProcessId})` : Prisma.empty}
        ${q.status ? Prisma.sql`AND h.status = ${q.status}` : Prisma.empty}
      ORDER BY h."handoverDate" DESC, h.id DESC LIMIT 1000`));
  }

  async issueHandover(dto: HandoverInput, userId: string) {
    const ctx = await this.ctx();
    const fromId = this.posInt(dto?.fromLineProcessId, 'From process');
    const toId = this.posInt(dto?.toLineProcessId, 'To process');
    if (fromId == null || toId == null) throw new BadRequestException('Choose the giving and the receiving process');
    if (fromId === toId) throw new BadRequestException('A process can\'t hand over to itself');
    const qty = this.qty(dto.qty, 'Handover quantity', { positive: true });
    const handoverDate = this.validDate(dto.handoverDate ?? localToday(), 'Handover date', { notFuture: true });
    const remarks = this.limit(text(dto.remarks), 500, 'Remarks');
    const requestKey = this.limit(text(dto.requestKey), 80, 'Request key');
    const id = await this.prisma.$transaction(async (tx) => {
      // Lock in id order so two handovers between the same processes can't deadlock.
      for (const x of [fromId, toId].sort((a, b) => a - b)) await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "WorkOrderLineProcess" WHERE id = ${x} FOR UPDATE`);
      if (requestKey) {
        const [dup] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT id FROM "WorkOrderLineHandover" WHERE "requestKey" = ${requestKey}`);
        if (dup) return Number(dup.id);
      }
      const from = await this.lineProcess(fromId, tx, { approved: true });
      const to = await this.lineProcess(toId, tx, { approved: true });
      if (from.workOrderId !== to.workOrderId) throw new BadRequestException('Both processes must belong to the same Production Order');
      const follows = await tx.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "WorkOrderLineDependency" WHERE "lineProcessId" = ${toId} AND "predecessorItemNo" = ${from.itemNo}`);
      if (!follows.length) throw new BadRequestException(`${to.processName} (line ${to.lineCode}) does not follow ${from.processName} in the TNA — hand over only to a following process.`);
      const g = (await lineProgress(tx, [fromId])).get(fromId)!;
      const left = r4(g.good - g.handedOver);
      if (qty > left + EPS) throw new BadRequestException(`Only ${fmt(Math.max(0, left))} of ${from.processName}'s good output (line ${from.lineCode}) is left to hand over.`);
      if (g.firstDate && handoverDate < g.firstDate) throw new BadRequestException(`The handover date is before this process's first production (${g.firstDate}).`);
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "WorkOrderLineHandover" ("workOrderId", "fromLineProcessId", "toLineProcessId", qty, "handoverDate", remarks, "issuedBy", "requestKey")
        VALUES (${from.workOrderId}, ${fromId}, ${toId}, ${qty}, ${handoverDate}::date, ${remarks}, ${userId}, ${requestKey}) RETURNING id`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineHandover', entityId: String(row.id), action: 'handover-issued', documentNo: from.workOrderNo,
        after: { from: `${from.lineCode} ${from.processName}`, to: `${to.lineCode} ${to.processName}`, qty, date: handoverDate, remarks },
      }, tx);
      return Number(row.id);
    });
    return (await this.handoverRows({})).find((h: any) => Number(h.id) === id) ?? { id };
  }

  private async ownedHandover(id: number, tx: Db) {
    const ctx = await currentLegacyCompany(this.prisma);
    const [h] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT h.*, to_char(h."handoverDate", 'YYYY-MM-DD') AS "handoverDay", wo."WorkOrderNo" AS "workOrderNo" FROM "WorkOrderLineHandover" h
      JOIN "MA_WorkOrder" wo ON wo."RecId" = h."workOrderId" WHERE h.id = ${id} AND wo."CompanyId" = ${ctx.legacyCompanyId} FOR UPDATE OF h`);
    if (!h) throw new NotFoundException('Handover not found');
    return h;
  }

  async receiveHandover(id: number, dto: ReceiveInput, userId: string) {
    const ctx = await this.ctx();
    const accepted = this.qty(dto?.acceptedQty, 'Accepted quantity', { optional: true });
    const rejected = this.qty(dto?.rejectedQty, 'Rejected quantity', { optional: true });
    const received = r4(accepted + rejected);
    const receivedDate = this.validDate(dto?.receivedDate ?? localToday(), 'Receipt date', { notFuture: true });
    const remarks = this.limit(text(dto?.remarks), 500, 'Remarks');
    if (received <= 0) throw new BadRequestException('Enter the accepted and / or rejected quantity');
    await this.prisma.$transaction(async (tx) => {
      const h = await this.ownedHandover(id, tx);
      if (h.status !== 'issued') throw new ConflictException(h.status === 'received' ? 'This handover was already received.' : 'This handover was cancelled.');
      await this.lineProcess(Number(h.toLineProcessId), tx, { approved: true });
      if (received > Number(h.qty) + EPS) throw new BadRequestException(`Accepted + rejected (${fmt(received)}) is more than the ${fmt(Number(h.qty))} handed over.`);
      if (receivedDate < h.handoverDay) throw new BadRequestException('The receipt date can\'t be before the handover date.');
      await tx.$executeRaw(Prisma.sql`
        UPDATE "WorkOrderLineHandover" SET status = 'received', "receivedDate" = ${receivedDate}::date, "receivedBy" = ${userId}, "receivedAt" = now(),
          "receivedQty" = ${received}, "acceptedQty" = ${accepted}, "rejectedQty" = ${rejected}, "receiveRemarks" = ${remarks}
        WHERE id = ${id} AND status = 'issued'`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineHandover', entityId: String(id), action: 'handover-received', documentNo: h.workOrderNo,
        before: { status: 'issued', qty: Number(h.qty) }, after: { status: 'received', received, accepted, rejected, date: receivedDate, remarks },
      }, tx);
    });
    return (await this.handoverRows({})).find((h: any) => Number(h.id) === id);
  }

  async cancelHandover(id: number, body: { reason?: string | null }, userId: string) {
    const ctx = await this.ctx();
    const reason = this.limit(text(body?.reason), 500, 'Reason');
    if (!reason) throw new BadRequestException('Enter the reason for cancelling this handover');
    await this.prisma.$transaction(async (tx) => {
      const h = await this.ownedHandover(id, tx);
      if (h.status !== 'issued') throw new ConflictException(h.status === 'received' ? 'A received handover can\'t be cancelled.' : 'This handover was already cancelled.');
      await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineHandover" SET status = 'cancelled', "cancelledBy" = ${userId}, "cancelledAt" = now(), "cancelReason" = ${reason} WHERE id = ${id} AND status = 'issued'`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: AUDIT_SCREEN, entityType: 'WorkOrderLineHandover', entityId: String(id), action: 'handover-cancelled', documentNo: h.workOrderNo,
        before: { status: 'issued', qty: Number(h.qty) }, after: { status: 'cancelled', reason },
      }, tx);
    });
    return (await this.handoverRows({})).find((h: any) => Number(h.id) === id);
  }

  // ─────────────────────────────── reallocation ───────────────────────────────

  async reallocate(allocationId: number, dto: ReallocateInput, userId: string) {
    const ctx = await this.ctx();
    const toLineId = this.posInt(dto?.toLineId, 'Line');
    if (toLineId == null) throw new BadRequestException('Choose the line to move the quantity to');
    const quantity = this.qty(dto?.quantity, 'Quantity to move', { positive: true });
    const plannedStart = this.validDate(dto?.plannedStart, 'Planned start');
    const reason = this.limit(text(dto?.reason), 500, 'Reason');
    if (!reason) throw new BadRequestException('Enter the reason for the reallocation');
    const userInt = Number(userId) || 1;
    const result = await this.prisma.$transaction(async (tx) => {
      const [src] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT a.*, a.quantity::float AS qty, l."LineCode" AS "lineCode", wo."WorkOrderNo" AS "workOrderNo", to_char(a."targetEnd", 'YYYY-MM-DD') AS "targetDay"
        FROM "WorkOrderLineAllocation" a JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId" JOIN "MA_Line" l ON l."RecId" = a."lineId"
        WHERE a.id = ${allocationId} AND wo."CompanyId" = ${ctx.legacyCompanyId}`);
      if (!src) throw new NotFoundException('Allocation not found');
      const workOrderId = Number(src.workOrderId);
      await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
      const [a] = await tx.$queryRaw<any[]>(Prisma.sql`SELECT status, quantity::float AS qty FROM "WorkOrderLineAllocation" WHERE id = ${allocationId} FOR UPDATE`);
      if (a.status !== 'approved') throw new ConflictException('Only an approved line allocation is reallocated (a draft is edited directly).');
      if (Number(src.lineId) === toLineId) throw new BadRequestException('Choose a different line');
      const [line] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId", "LineCode", COALESCE("InUse", 1) <> 0 AS "inUse" FROM "MA_Line" WHERE "RecId" = ${toLineId} AND "CompanyId" = ${ctx.legacyCompanyId} AND COALESCE("IsDeleted", 0) = 0`);
      if (!line) throw new BadRequestException('Production line not found');
      if (!line.inUse) throw new BadRequestException(`Line ${line.LineCode} is not In Use`);
      for (const x of await tx.$queryRaw<any[]>(Prisma.sql`SELECT id FROM "WorkOrderLineProcess" WHERE "allocationId" = ${allocationId} ORDER BY id`)) {
        await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "WorkOrderLineProcess" WHERE id = ${Number(x.id)} FOR UPDATE`);
      }
      const { started, handovers } = await allocationStarted(tx, allocationId);
      const movable = r4(Number(a.qty) - started);
      if (quantity > movable + EPS) {
        throw new BadRequestException(`Line ${src.lineCode} has produced ${fmt(started)} of its ${fmt(Number(a.qty))} — at most ${fmt(Math.max(0, movable))} can move.`);
      }
      // The target: an existing draft of the same line / colour / size / lot / processes grows; an approved one is refused; else a new draft.
      const [same] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT id, status FROM "WorkOrderLineAllocation" WHERE "workOrderId" = ${workOrderId} AND "lineId" = ${toLineId} AND status <> 'cancelled'
          AND lower(COALESCE(color, '')) = lower(COALESCE(${src.color}::text, '')) AND lower(COALESCE(size, '')) = lower(COALESCE(${src.size}::text, ''))
          AND lower(COALESCE("lotNo", '')) = lower(COALESCE(${src.lotNo}::text, ''))
          AND "skipItemNos" = ${(src.skipItemNos ?? []).map(Number)}::int[] FOR UPDATE`);
      if (same?.status === 'approved') {
        throw new ConflictException(`Line ${line.LineCode} already has an approved allocation of this colour / size / lot — give the moved quantity its own lot, or reallocate into a new line.`);
      }
      let toAllocationId: number;
      if (same) {
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET quantity = quantity + ${quantity}, "updatedBy" = ${userId}, "updatedAt" = clock_timestamp() WHERE id = ${Number(same.id)}`);
        toAllocationId = Number(same.id);
      } else {
        const targetEnd = src.targetDay && src.targetDay >= plannedStart ? src.targetDay : null;
        const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
          INSERT INTO "WorkOrderLineAllocation" ("assignmentId", "workOrderId", "lineId", quantity, color, size, "lotNo", "plannedStart", "targetEnd", "skipItemNos", "manualQty", remarks, "createdBy", "updatedBy")
          VALUES (${Number(src.assignmentId)}, ${workOrderId}, ${toLineId}, ${quantity}, ${src.color}, ${src.size}, ${src.lotNo}, ${plannedStart}::date, ${targetEnd}::date,
            ${src.skipItemNos ?? []}::int[], ${JSON.stringify(src.manualQty ?? {})}::jsonb, ${`Reallocated from line ${src.lineCode}: ${reason}`.slice(0, 500)}, ${userId}, ${userId})
          RETURNING id`);
        toAllocationId = Number(row.id);
      }
      const left = r4(Number(a.qty) - quantity);
      if (left <= EPS && handovers > 0) throw new ConflictException(`Line ${src.lineCode} has handovers to or from its processes — move less than its whole quantity, or cancel those handovers first.`);
      if (left <= EPS) {
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET status = 'cancelled', "cancelledBy" = ${userId}, "cancelledAt" = now(),
          "cancelReason" = ${`Reallocated to line ${line.LineCode}: ${reason}`.slice(0, 500)}, "updatedBy" = ${userId}, "updatedAt" = clock_timestamp() WHERE id = ${allocationId}`);
        await this.lineTna.refreshPlanSpan(tx, workOrderId, userInt);
      } else {
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineAllocation" SET quantity = ${left}, "updatedBy" = ${userId}, "updatedAt" = clock_timestamp() WHERE id = ${allocationId}`);
        // Piece-based processes plan the line's quantity; processes in their own unit (manual quantities) keep theirs.
        await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineProcess" SET "plannedQty" = ${left} WHERE "allocationId" = ${allocationId} AND "unitId" IS NULL AND "plannedQty" IS NOT NULL`);
      }
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "WorkOrderLineReallocation" ("workOrderId", "fromAllocationId", "toAllocationId", "toLineId", quantity, "fromQtyBefore", "startedQty", reason, "createdBy")
        VALUES (${workOrderId}, ${allocationId}, ${toAllocationId}, ${toLineId}, ${quantity}, ${Number(a.qty)}, ${started}, ${reason}, ${userId})`);
      await this.audit.record({
        userId, companyId: ctx.companyId, screenKey: '/production-tna/line-wise', entityType: 'WorkOrderLineAllocation', entityId: String(allocationId), action: 'reallocate',
        documentNo: src.workOrderNo,
        before: { line: src.lineCode, quantity: Number(a.qty), started },
        after: { line: src.lineCode, quantity: left, status: left <= EPS ? 'cancelled' : 'approved', movedTo: line.LineCode, moved: quantity, toAllocationId, reason },
      }, tx);
      return { workOrderId, toAllocationId, moved: quantity, sourceLeft: left };
    }, { timeout: 60_000 });
    return {
      ...result,
      notes: [
        `The moved ${fmt(result.moved)} is a draft on the new line — preview and approve it to schedule that line.`,
        ...(result.sourceLeft > EPS ? ['The source line keeps its dates and its daily actuals; adjust its daily plan if needed.'] : []),
      ],
      workspace: await this.lineTna.workspace(result.workOrderId),
    };
  }
}

/** Splits `total` over `days` dates: at most `cap` a day (the rest on the last day) or, without a cap, evenly. Whole numbers stay whole. */
export function splitQuantity(total: number, days: number, cap: number | null): number[] {
  if (days <= 0) return [];
  const whole = Number.isInteger(total) && (cap == null || cap >= 1);
  const out: number[] = [];
  if (cap != null && cap > 0) {
    const perDay = whole ? Math.floor(cap) : cap;
    let left = total;
    for (let i = 0; i < days; i++) {
      const q = i === days - 1 ? left : Math.min(perDay, left);
      out.push(r4(q));
      left = r4(left - q);
    }
    return out;
  }
  if (whole) {
    const base = Math.floor(total / days);
    const extra = total - base * days;
    for (let i = 0; i < days; i++) out.push(base + (i < extra ? 1 : 0));
    return out;
  }
  const base = Math.floor((total / days) * 100) / 100;
  for (let i = 0; i < days; i++) out.push(i === days - 1 ? r4(total - base * (days - 1)) : base);
  return out;
}
