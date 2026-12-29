import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { toDayNumber } from '../plm/sample-flow-schedule';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyCompanyContext } from './legacy-company-context.service';
import { sanitizeRawRow } from './raw-row.util';
import { localToday } from './production-tracking.service';
import { WorkingCalendar } from './line-tna-schedule';
import { emptyProgress, lineDailyReady, lineDirectReady, lineProgress, lineStatus, type LineProgress } from './line-tna-progress';

// Line-wise Production TNA, Phase C — the line-wise reports and the TNA dashboard. READ ONLY: no table, no migration.
// Every figure comes from the records the earlier phases write, so a saved daily actual shows here at once:
//   plan      WorkOrderLineProcess (approved allocations only) and its daily plans (WorkOrderLineDailyPlan)
//   actual    the line's Order Manufacturing Entry rows: good = their size rows, read live (line-tna-progress.ts);
//             rejected / rework / downtime / employee / shift / delay reason from WorkOrderLineActual
//   handover  WorkOrderLineHandover (cancelled ones never count)
// Reports (the brief's A–I): A Order, B Multi-Order and F Order-to-Dispatch are the existing Production Tracking pages,
// which gain the line figures through orderLines(); C, D, E, G, H and I are here.
//
// Planned to date (efficiency, behind plan): the sum of the line process's daily plans up to the date when it has any;
// otherwise its planned quantity spread evenly over the working days of its planned window. Quantities are compared
// only for processes measured in pieces (a process planned in kg / m has no line quantity to compare; it is listed
// without efficiency). Every query is scoped to the caller's legacy company.
//
// Entries WITHOUT a plan (migration 20261222000000_line_entry_direct): an Order Manufacturing Entry booked to a line that
// has no approved allocation for the order (WorkOrderLineActual."lineId", "lineProcessId" NULL). They count in the
// production and expense figures (D, H, I teams and the Expense report) but never in plan, balance, efficiency or delay.
// Expense = the entry's pieces × its price per piece (any transaction kind: IN, OUT, Repair sent / received) (MA_WorkOrderProduction."UnitPrice", entered in Order Manufacturing
// Entry, company currency); an entry without a price adds no expense and is counted as unpriced.

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
export const REPORT_MAX_ROWS = 3000;
export const DETAIL_MAX_ROWS = 5000;
export const REPORT_MAX_DAYS = 366;
const r2 = (n: number) => Math.round(n * 100) / 100;
const amountOf = (qty: number, price: number | null) => (price == null ? null : r2(qty * price));

export interface LineReportFilters {
  from?: string; to?: string;
  workOrderIds?: number[]; lineIds?: number[]; processIds?: number[]; teamIds?: number[];
  employeeId?: string; status?: string;
}
type Status = ReturnType<typeof lineStatus>;
const STATUSES: Status[] = ['completed', 'delayed', 'in-progress', 'due', 'planned'];

interface LpRow {
  id: number; allocationId: number; itemNo: number; processId: number; processCode: string | null; processName: string | null;
  workOrderId: number; workOrderNo: string | null; customer: string | null; styleCode: string | null; deliveryDate: string | null;
  lineId: number; lineCode: string; lineName: string; lineQty: number; color: string | null; size: string | null; lotNo: string | null;
  plannedQty: number | null; unitId: number | null; unitCode: string | null; dailyCapacity: number | null;
  plannedStart: string; plannedEnd: string; critical: boolean; floatDays: number;
  departmentName: string | null; supervisorEmployeeId: string | null; supervisorName: string | null; teamId: number | null; teamName: string | null;
}

interface PeriodRow {
  lp: LpRow; g: LineProgress; pieces: boolean; planned: number; days: number;
  /** false = entries booked to the line without a TNA plan (lp is a stand-in: id < 0, no plan). */
  withPlan: boolean; amount: number; unpriced: number;
}

@Injectable()
export class LineTnaReportsService {
  constructor(private readonly prisma: PrismaService, private readonly calendar: CompanyCalendarService) {}

  private async ctx(): Promise<LegacyCompanyContext> {
    if (!(await lineDailyReady(this.prisma))) {
      throw new ServiceUnavailableException('Line-wise reports aren\'t available yet: migration 20261221000000_line_tna_daily is not applied. Ask an administrator to apply it.');
    }
    return currentLegacyCompany(this.prisma);
  }

  private async cal(ctx: LegacyCompanyContext) { return new WorkingCalendar(await this.calendar.workingDays(ctx.companyId)); }

  /** A checked date range; `defaultDays` fills a missing range ending today (null = no range). */
  private range(f: LineReportFilters, defaultDays: number | null, today: string): { from: string; to: string } | null {
    for (const d of [f.from, f.to]) if (d && (!DATE.test(d) || toDayNumber(d) == null)) throw new BadRequestException('Date range is not valid');
    if (!f.from && !f.to && defaultDays == null) return null;
    const to = f.to ?? (f.from && f.from > today ? f.from : today);
    const from = f.from ?? addDays(to, -(defaultDays ?? 30) + 1);
    if (from > to) throw new BadRequestException('From Date must be on or before To Date');
    if (toDayNumber(to)! - toDayNumber(from)! + 1 > REPORT_MAX_DAYS) throw new BadRequestException(`The date range can be at most ${REPORT_MAX_DAYS} days`);
    return { from, to };
  }

  /** Approved line processes matching the filters; `overlap` keeps those whose planned window touches the range. */
  private async lineProcesses(ctx: LegacyCompanyContext, f: LineReportFilters, overlap: { from: string; to: string } | null, opts: { activeIn?: { from: string; to: string } } = {}) {
    const where: Prisma.Sql[] = [Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`];
    if (f.workOrderIds?.length) where.push(Prisma.sql`a."workOrderId" IN (${Prisma.join(f.workOrderIds)})`);
    if (f.lineIds?.length) where.push(Prisma.sql`a."lineId" IN (${Prisma.join(f.lineIds)})`);
    if (f.processIds?.length) where.push(Prisma.sql`lp."processId" IN (${Prisma.join(f.processIds)})`);
    if (f.teamIds?.length) where.push(Prisma.sql`lp."teamId" IN (${Prisma.join(f.teamIds)})`);
    if (overlap) where.push(Prisma.sql`lp."plannedEnd" >= ${overlap.from}::date AND lp."plannedStart" <= ${overlap.to}::date`);
    // Active in a period: planned in it, or with an actual in it (a late process keeps producing after its planned end).
    const act = opts.activeIn;
    if (act) where.push(Prisma.sql`((lp."plannedEnd" >= ${act.from}::date AND lp."plannedStart" <= ${act.to}::date)
      OR EXISTS (SELECT 1 FROM "WorkOrderLineActual" x WHERE x."lineProcessId" = lp.id AND x."deletedAt" IS NULL AND x."actualDate" BETWEEN ${act.from}::date AND ${act.to}::date))`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT lp.id, lp."allocationId", lp."itemNo", lp."processId", p."ProcessCode" AS "processCode", p."ProcessName" AS "processName",
        a."workOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", acc."CurrentAccountName" AS customer, sc."styleNumber" AS "styleCode",
        to_char(wo."DeliveryDate", 'YYYY-MM-DD') AS "deliveryDate",
        a."lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName", a.quantity::float AS "lineQty", a.color, a.size, a."lotNo",
        lp."plannedQty"::float AS "plannedQty", lp."unitId", u."UnitCode" AS "unitCode", lp."dailyCapacity"::float AS "dailyCapacity",
        to_char(lp."plannedStart", 'YYYY-MM-DD') AS "plannedStart", to_char(lp."plannedEnd", 'YYYY-MM-DD') AS "plannedEnd", lp.critical, lp."floatDays",
        dc.name AS "departmentName", lp."supervisorEmployeeId", ec.name AS "supervisorName", lp."teamId", t.name AS "teamName"
      FROM "WorkOrderLineProcess" lp
      JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId" AND a.status = 'approved'
      JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId"
      JOIN "MA_Line" l ON l."RecId" = a."lineId"
      LEFT JOIN "FI_Account" acc ON acc."RecId" = wo."CurrentAccountId"
      LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId"
      LEFT JOIN "MA_Process" p ON p."RecId" = lp."processId"
      LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = lp."unitId"
      LEFT JOIN "DepartmentCard" dc ON dc.id = lp."departmentCardId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = lp."supervisorEmployeeId"
      LEFT JOIN "ProductionTeam" t ON t.id = lp."teamId"
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY wo."WorkOrderNo", l."LineCode", lp."itemNo"
      LIMIT ${REPORT_MAX_ROWS + 1}`)) as any[];
    const list: LpRow[] = rows.slice(0, REPORT_MAX_ROWS).map((r) => ({
      ...r, id: Number(r.id), allocationId: Number(r.allocationId), itemNo: Number(r.itemNo), processId: Number(r.processId), lineId: Number(r.lineId),
      teamId: r.teamId == null ? null : Number(r.teamId), unitId: r.unitId == null ? null : Number(r.unitId), floatDays: Number(r.floatDays),
    }));
    return { rows: list, truncated: rows.length > REPORT_MAX_ROWS };
  }

  /** Daily plans per line process and date (summed over shifts). */
  private async dailyPlans(ids: number[], upTo?: string) {
    const out = new Map<number, Map<string, number>>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "lineProcessId" AS id, to_char("planDate", 'YYYY-MM-DD') AS d, sum("plannedQty")::float AS q
      FROM "WorkOrderLineDailyPlan" WHERE "lineProcessId" IN (${Prisma.join(ids)}) ${upTo ? Prisma.sql`AND "planDate" <= ${upTo}::date` : Prisma.empty}
      GROUP BY 1, 2`);
    for (const r of rows) {
      const m = out.get(Number(r.id)) ?? new Map<string, number>();
      m.set(r.d, Number(r.q) || 0);
      out.set(Number(r.id), m);
    }
    return out;
  }

  /** Planned quantity of a piece-based line process within [from, to] (from = null: since the start). */
  private plannedBetween(lp: LpRow, plans: Map<string, number> | undefined, from: string | null, to: string, cal: WorkingCalendar): number {
    if (lp.unitId != null || lp.plannedQty == null) return 0;
    if (plans?.size) {
      let t = 0;
      for (const [d, q] of plans) if (d <= to && (!from || d >= from)) t += q;
      return r4(t);
    }
    const s = cal.indexOfDate(lp.plannedStart)!;
    const e = cal.indexOfDate(lp.plannedEnd)!;
    const days = e - s + 1;
    if (days <= 0) return 0;
    const lo = Math.max(s, from ? cal.indexOfDate(from)! : s);
    // indexOf gives the first working day ON OR AFTER a date: `to` on a non-working day must not count that next day.
    let hiIdx = cal.indexOfDate(to)!;
    if (cal.dateOf(hiIdx) > to) hiIdx -= 1;
    const hi = Math.min(e, hiIdx);
    if (hi < lo) return 0;
    return r4((lp.plannedQty * (hi - lo + 1)) / days);
  }

  private delayDays(lp: LpRow, status: Status, today: string, cal: WorkingCalendar) {
    return status === 'delayed' ? Math.max(0, cal.indexOfDate(today)! - cal.indexOfDate(lp.plannedEnd)!) : 0;
  }

  private measured(lp: LpRow) { return lp.unitId == null ? lp.plannedQty : null; }

  /** One report row per line process: plan, progress, status, efficiency (shared by C, G and the dashboard). */
  private async enrich(ctx: LegacyCompanyContext, rows: LpRow[], today: string) {
    const cal = await this.cal(ctx);
    const ids = rows.map((r) => r.id);
    const [progress, plans] = await Promise.all([lineProgress(this.prisma, ids), this.dailyPlans(ids)]);
    return rows.map((lp) => {
      const g = progress.get(lp.id) ?? emptyProgress();
      const measured = this.measured(lp);
      const status = lineStatus({ plannedQty: measured, plannedStart: lp.plannedStart, plannedEnd: lp.plannedEnd }, g, today);
      const plannedToDate = measured != null ? this.plannedBetween(lp, plans.get(lp.id), null, today, cal) : null;
      const balance = measured != null ? r4(Math.max(0, measured - g.good)) : null;
      return {
        ...lp, progress: g, status, delayDays: this.delayDays(lp, status, today, cal),
        good: g.good, rejected: g.rejected, rework: g.rework, balance,
        percent: measured ? Math.min(100, pct(g.good, measured) ?? 0) : null,
        plannedToDate, behind: plannedToDate != null ? r4(Math.max(0, plannedToDate - g.good)) : null,
        efficiency: plannedToDate ? pct(g.good, plannedToDate) : null,
        actualStart: g.firstDate, lastEntry: g.lastDate, completedOn: status === 'completed' ? g.lastDate : null,
        hasDailyPlan: !!plans.get(lp.id)?.size, pieces: lp.unitId == null,
      };
    });
  }

  // ─────────────────────────────── C. Line-wise Production Tracking ───────────────────────────────

  async lineTracking(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, null, today);
    if (f.status && !STATUSES.includes(f.status as Status)) throw new BadRequestException('Status is not valid');
    const { rows, truncated } = await this.lineProcesses(ctx, f, range);
    let out = await this.enrich(ctx, rows, today);
    if (f.status) out = out.filter((r) => r.status === f.status);
    const strip = out.map(({ progress, unitId: _u, ...r }) => ({
      ...r, handedOver: progress.handedOver, receivedAccepted: progress.receivedAccepted, receivedRejected: progress.receivedRejected,
      awaitingReceipt: progress.awaitingReceipt, downtimeMinutes: progress.downtimeMinutes, entries: progress.entries,
    }));
    // Consolidated per order and process over every line (pieces only), and per line.
    const orderTotals = groupBy(strip, (r) => `${r.workOrderId}:${r.processId}`).map((rs) => {
      const pieces = rs.filter((r) => r.plannedQty != null && r.pieces);
      const planned = sum(pieces, (r) => r.plannedQty ?? 0);
      const good = sum(pieces, (r) => r.good);
      return {
        workOrderId: rs[0].workOrderId, workOrderNo: rs[0].workOrderNo, customer: rs[0].customer, deliveryDate: rs[0].deliveryDate,
        itemNo: Math.min(...rs.map((r) => r.itemNo)), processId: rs[0].processId, processName: rs[0].processName, lines: new Set(rs.map((r) => r.lineId)).size,
        plannedQty: pieces.length ? planned : null, good, rejected: sum(rs, (r) => r.rejected), rework: sum(rs, (r) => r.rework),
        balance: pieces.length ? r4(Math.max(0, planned - good)) : null, percent: pieces.length && planned ? Math.min(100, pct(good, planned) ?? 0) : null,
        plannedStart: min(rs.map((r) => r.plannedStart)), plannedEnd: max(rs.map((r) => r.plannedEnd)),
        actualStart: min(rs.map((r) => r.actualStart)), lastEntry: max(rs.map((r) => r.lastEntry)),
        completedOn: rs.every((r) => r.status === 'completed') ? max(rs.map((r) => r.completedOn)) : null,
        delayed: rs.filter((r) => r.status === 'delayed').length, handedOver: sum(rs, (r) => r.handedOver),
      };
    }).sort((a, b) => String(a.workOrderNo).localeCompare(String(b.workOrderNo)) || a.itemNo - b.itemNo);
    const lineTotals = groupBy(strip, (r) => String(r.lineId)).map((rs) => this.lineSummary(rs));
    return {
      today, range, truncated, rows: strip, orderTotals, lineTotals,
      summary: {
        orders: new Set(strip.map((r) => r.workOrderId)).size, lines: lineTotals.length, processes: strip.length,
        completed: strip.filter((r) => r.status === 'completed').length, delayed: strip.filter((r) => r.status === 'delayed').length,
        inProgress: strip.filter((r) => r.status === 'in-progress').length,
        good: sum(strip, (r) => r.good), rejected: sum(strip, (r) => r.rejected), rework: sum(strip, (r) => r.rework),
      },
    };
  }

  private lineSummary(rs: { lineId: number; lineCode: string; lineName: string; good: number; rejected: number; rework: number; plannedToDate: number | null; status: Status; workOrderId: number }[]) {
    const planned = sum(rs, (r) => r.plannedToDate ?? 0);
    const good = sum(rs.filter((r) => r.plannedToDate != null), (r) => r.good);
    return {
      lineId: rs[0].lineId, lineCode: rs[0].lineCode, lineName: rs[0].lineName, orders: new Set(rs.map((r) => r.workOrderId)).size, processes: rs.length,
      good: sum(rs, (r) => r.good), rejected: sum(rs, (r) => r.rejected), rework: sum(rs, (r) => r.rework),
      plannedToDate: planned, efficiency: pct(good, planned), delayed: rs.filter((r) => r.status === 'delayed').length,
      completed: rs.filter((r) => r.status === 'completed').length,
    };
  }

  // ─────────────────────────────── D. Process-wise Production Detail ───────────────────────────────

  async processDetail(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, 30, today)!;
    const j = await this.actualJoins();
    const where: Prisma.Sql[] = [
      Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`, Prisma.sql`x."deletedAt" IS NULL`, Prisma.sql`p."IsDeleted" = 0`,
      Prisma.sql`x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date`,
    ];
    if (f.workOrderIds?.length) where.push(Prisma.sql`it."WorkOrderId" IN (${Prisma.join(f.workOrderIds)})`);
    if (f.lineIds?.length) where.push(Prisma.sql`l."RecId" IN (${Prisma.join(f.lineIds)})`);
    if (f.processIds?.length) where.push(Prisma.sql`p."ProcessId" IN (${Prisma.join(f.processIds)})`);
    if (f.teamIds?.length) where.push(Prisma.sql`(CASE WHEN x."lineProcessId" IS NULL THEN l."TeamId" ELSE lp."teamId" END) IN (${Prisma.join(f.teamIds)})`);
    if (f.employeeId) where.push(Prisma.sql`x."employeeId" = ${f.employeeId}`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x.id, x."lineProcessId", x."lineProcessId" IS NOT NULL AS planned, to_char(x."actualDate", 'YYYY-MM-DD') AS "actualDate", p."DocumentNo" AS "documentNo",
        it."WorkOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", l."RecId"::int AS "lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName",
        lp."itemNo", p."ProcessId"::int AS "processId", pr."ProcessName" AS "processName", lp."unitId", u."UnitCode" AS "unitCode",
        COALESCE(pv.qty, 0)::float AS good, pv.color, pv.sizes, x."rejectedQty"::float AS rejected, x."reworkQty"::float AS rework,
        x."downtimeMinutes", x."delayReason", x.remarks, s.name AS "shiftName", x."employeeId", e.name AS "employeeName", r."ResourceCode" AS "resourceCode",
        t.name AS "teamName", q."QualityName" AS "qualityName", p."UnitPrice"::float AS "unitPrice"
      FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId"
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = it."WorkOrderId"
      LEFT JOIN "WorkOrderLineProcess" lp ON lp.id = x."lineProcessId"
      LEFT JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
      JOIN "MA_Line" l ON l."RecId" = ${j.lineExpr}
      LEFT JOIN "MA_Process" pr ON pr."RecId" = p."ProcessId"
      LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = lp."unitId"
      LEFT JOIN "ProductionTeam" t ON t.id = (CASE WHEN x."lineProcessId" IS NULL THEN l."TeamId" ELSE lp."teamId" END)
      LEFT JOIN "Shift" s ON s.id = x."shiftId" LEFT JOIN "EmployeeCard" e ON e.id = x."employeeId"
      LEFT JOIN "MA_Resource" r ON r."RecId" = x."resourceId" LEFT JOIN "MA_QualityType" q ON q."RecId" = p."ProductionSubType"
      LEFT JOIN LATERAL (
        SELECT sum(v."Quantity") AS qty, min(trim(split_part(iv."Explanation", '‖', 1))) AS color,
          json_object_agg(trim(split_part(iv."Explanation", '‖', 2)), v."Quantity") AS sizes
        FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
        WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY x."actualDate" DESC, wo."WorkOrderNo", l."LineCode", lp."itemNo" NULLS LAST, x.id
      LIMIT ${DETAIL_MAX_ROWS + 1}`)) as any[];
    const list = rows.slice(0, DETAIL_MAX_ROWS).map(({ unitId, ...r }) => ({
      ...r, planned: !!r.planned, pieces: unitId == null, sizes: Object.fromEntries(Object.entries(r.sizes ?? {}).map(([k, v]) => [k, Number(v) || 0])),
      unitPrice: r.unitPrice == null ? null : Number(r.unitPrice), amount: amountOf(Number(r.good) || 0, r.unitPrice == null ? null : Number(r.unitPrice)),
    }));
    const processes = groupBy(list, (r) => String(r.processId)).map((rs) => ({
      processId: Number(rs[0].processId), processName: rs[0].processName, unitCode: rs[0].unitCode ?? null,
      entries: rs.length, lines: new Set(rs.map((r) => r.lineId)).size, orders: new Set(rs.map((r) => r.workOrderId)).size,
      good: sum(rs, (r) => r.good), rejected: sum(rs, (r) => r.rejected), rework: sum(rs, (r) => r.rework),
      downtimeMinutes: sum(rs, (r) => r.downtimeMinutes), quality: pct(sum(rs, (r) => r.good), sum(rs, (r) => r.good + r.rejected)),
      first: min(rs.map((r) => r.actualDate)), last: max(rs.map((r) => r.actualDate)),
      withoutPlan: sum(rs.filter((r) => !r.planned), (r) => r.good), amount: r2(sum(rs, (r) => r.amount ?? 0)),
    })).sort((a, b) => String(a.processName).localeCompare(String(b.processName)));
    return { today, range, truncated: rows.length > DETAIL_MAX_ROWS, rows: list, processes, totals: { good: sum(list, (r) => r.good), amount: r2(sum(list, (r) => r.amount ?? 0)), unpriced: list.filter((r) => r.unitPrice == null).length } };
  }

  /** The line of an actual: its planned line process's line, or (an entry without a plan) the line it names. Before
   *  migration 20261222000000_line_entry_direct only planned actuals exist. */
  private async actualJoins() {
    const direct = await lineDirectReady(this.prisma);
    return {
      direct,
      lineExpr: direct ? Prisma.sql`COALESCE(x."lineId", a."lineId")` : Prisma.sql`a."lineId"`,
    };
  }

  // ─────────────────────────────── E. Planned vs Actual (line-wise, by day) ───────────────────────────────

  async planVsActual(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, 30, today)!;
    if (toDayNumber(range.to)! - toDayNumber(range.from)! + 1 > 92) throw new BadRequestException('Planned vs Actual covers at most 92 days');
    const cal = await this.cal(ctx);
    const { rows: lps, truncated } = await this.lineProcesses(ctx, f, null, { activeIn: range });
    const pieces = lps.filter((lp) => lp.unitId == null && lp.plannedQty != null);
    const ids = pieces.map((lp) => lp.id);
    const [plans, day] = await Promise.all([this.dailyPlans(ids, range.to), this.goodByDay(ids, range)]);
    const days = datesBetween(range.from, range.to);
    const rows = pieces.map((lp) => {
      const p = plans.get(lp.id);
      const series = days.map((d) => ({
        date: d,
        plan: p?.size ? (p.get(d) ?? 0) : this.plannedBetween(lp, undefined, d, d, cal),
        good: day.get(lp.id)?.get(d) ?? 0,
      }));
      const plan = r4(sum(series, (s) => s.plan));
      const good = r4(sum(series, (s) => s.good));
      return {
        id: lp.id, workOrderId: lp.workOrderId, workOrderNo: lp.workOrderNo, lineId: lp.lineId, lineCode: lp.lineCode, lineName: lp.lineName,
        itemNo: lp.itemNo, processId: lp.processId, processName: lp.processName, color: lp.color, size: lp.size,
        plannedStart: lp.plannedStart, plannedEnd: lp.plannedEnd, plannedQty: lp.plannedQty, planSource: p?.size ? 'daily plan' : 'schedule',
        plan, good, variance: r4(good - plan), achievement: pct(good, plan), series: series.filter((s) => s.plan || s.good),
      };
    }).filter((r) => r.plan || r.good);
    const processes = groupBy(rows, (r) => String(r.processId)).map((rs) => {
      const series = days.map((d) => ({ date: d, plan: 0, good: 0 }));
      const idx = new Map(days.map((d, i) => [d, i]));
      for (const r of rs) for (const s of r.series) { const i = idx.get(s.date)!; series[i].plan = r4(series[i].plan + s.plan); series[i].good = r4(series[i].good + s.good); }
      let cp = 0; let cg = 0;
      const withCum = series.map((s) => { cp = r4(cp + s.plan); cg = r4(cg + s.good); return { ...s, cumPlan: cp, cumGood: cg }; });
      return { processId: rs[0].processId, processName: rs[0].processName, plan: sum(rs, (r) => r.plan), good: sum(rs, (r) => r.good), achievement: pct(sum(rs, (r) => r.good), sum(rs, (r) => r.plan)), series: withCum };
    }).sort((a, b) => String(a.processName).localeCompare(String(b.processName)));
    return { today, range, truncated, days, rows, processes, totals: { plan: sum(rows, (r) => r.plan), good: sum(rows, (r) => r.good), achievement: pct(sum(rows, (r) => r.good), sum(rows, (r) => r.plan)) } };
  }

  /** Good per line process and actual date inside the range (live production rows only). */
  private async goodByDay(ids: number[], range: { from: string; to: string }) {
    const out = new Map<number, Map<string, number>>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineProcessId" AS id, to_char(x."actualDate", 'YYYY-MM-DD') AS d, COALESCE(sum(v."Quantity"), 0)::float AS q
      FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      LEFT JOIN "MA_WorkOrderProductionVariant" v ON v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0
      WHERE x."lineProcessId" IN (${Prisma.join(ids)}) AND x."deletedAt" IS NULL AND x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY 1, 2`);
    for (const r of rows) {
      const m = out.get(Number(r.id)) ?? new Map<string, number>();
      m.set(r.d, r4(Number(r.q) || 0));
      out.set(Number(r.id), m);
    }
    return out;
  }

  // ─────────────────────────────── G. Delay and Bottleneck ───────────────────────────────

  async delays(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const { rows: lps, truncated } = await this.lineProcesses(ctx, f, this.range(f, null, today));
    const all = await this.enrich(ctx, lps, today);
    // Delayed = past its planned end and not completed; behind plan = still in its window but short of its plan to date.
    const late = all.filter((r) => r.status === 'delayed' || (r.status !== 'completed' && (r.behind ?? 0) > 0 && today >= r.plannedStart));
    const reasons = await this.delayReasons(all.map((r) => r.id));
    const rows = late.map(({ progress, unitId: _u, ...r }) => ({
      ...r, kind: r.status === 'delayed' ? 'delayed' : 'behind-plan', downtimeMinutes: progress.downtimeMinutes,
      awaitingReceipt: progress.awaitingReceipt, reasons: reasons.get(r.id) ?? [],
      pastDelivery: !!r.deliveryDate && r.plannedEnd > r.deliveryDate,
    })).sort((a, b) => b.delayDays - a.delayDays || (b.behind ?? 0) - (a.behind ?? 0));
    const bottlenecks = groupBy(all, (r) => String(r.processId)).map((rs) => {
      const reasonCount = new Map<string, number>();
      for (const r of rs) for (const x of reasons.get(r.id) ?? []) reasonCount.set(x.reason, (reasonCount.get(x.reason) ?? 0) + x.count);
      const delayed = rs.filter((r) => r.status === 'delayed');
      return {
        processId: rs[0].processId, processName: rs[0].processName, lineProcesses: rs.length, delayed: delayed.length,
        behindPlan: rs.filter((r) => r.status !== 'completed' && r.status !== 'delayed' && (r.behind ?? 0) > 0 && today >= r.plannedStart).length,
        delayDays: sum(delayed, (r) => r.delayDays), maxDelayDays: delayed.reduce((m, r) => Math.max(m, r.delayDays), 0),
        balance: sum(rs, (r) => r.balance ?? 0), behind: sum(rs, (r) => r.behind ?? 0),
        downtimeMinutes: sum(rs, (r) => r.progress.downtimeMinutes), awaitingReceipt: sum(rs, (r) => r.progress.awaitingReceipt),
        topReasons: [...reasonCount].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, count]) => ({ reason, count })),
      };
    }).filter((b) => b.delayed || b.behindPlan || b.awaitingReceipt).sort((a, b) => b.delayDays - a.delayDays || b.behind - a.behind);
    return {
      today, truncated, rows, bottlenecks,
      summary: {
        delayed: rows.filter((r) => r.kind === 'delayed').length, behindPlan: rows.filter((r) => r.kind === 'behind-plan').length,
        pastDelivery: rows.filter((r) => r.pastDelivery).length, delayDays: sum(rows, (r) => r.delayDays),
        orders: new Set(rows.map((r) => r.workOrderId)).size, lines: new Set(rows.map((r) => r.lineId)).size,
      },
    };
  }

  private async delayReasons(ids: number[]) {
    const out = new Map<number, { reason: string; count: number }[]>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineProcessId" AS id, trim(x."delayReason") AS reason, count(*)::int AS n
      FROM "WorkOrderLineActual" x JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      WHERE x."lineProcessId" IN (${Prisma.join(ids)}) AND x."deletedAt" IS NULL AND COALESCE(trim(x."delayReason"), '') <> ''
      GROUP BY 1, 2 ORDER BY 3 DESC`);
    for (const r of rows) out.set(Number(r.id), [...(out.get(Number(r.id)) ?? []), { reason: r.reason, count: Number(r.n) }]);
    return out;
  }

  // ─────────────────────────────── H. Line Efficiency ───────────────────────────────

  /** Period figures of the line processes active in the range: planned in range vs good in range. */
  private async periodRows(ctx: LegacyCompanyContext, f: LineReportFilters, range: { from: string; to: string }) {
    const cal = await this.cal(ctx);
    const { rows: lps, truncated } = await this.lineProcesses(ctx, f, null, { activeIn: range });
    const ids = lps.map((lp) => lp.id);
    const [inRange, plans, activeDays, money, direct] = await Promise.all([
      lineProgress(this.prisma, ids, { from: range.from, upTo: range.to }), this.dailyPlans(ids, range.to), this.activeDays(ids, range),
      this.amountByLineProcess(ids, range), this.directPeriodRows(ctx, f, range),
    ]);
    const rows: PeriodRow[] = lps.map((lp) => {
      const g = inRange.get(lp.id) ?? emptyProgress();
      const pieces = lp.unitId == null && lp.plannedQty != null;
      const planned = pieces ? this.plannedBetween(lp, plans.get(lp.id), range.from, range.to, cal) : 0;
      const m = money.get(lp.id);
      return { lp, g, pieces, planned, days: activeDays.get(lp.id) ?? 0, withPlan: true, amount: m?.amount ?? 0, unpriced: m?.unpriced ?? 0 };
    }).filter((r) => r.planned > 0 || r.g.entries > 0);
    // Entries without a plan: production (and expense) of the line, never plan or efficiency (pieces false, planned 0).
    return { rows: [...rows, ...direct], truncated };
  }

  /** Expense of each line process's actuals in the range (pieces × price per piece) and its entries without a price. */
  private async amountByLineProcess(ids: number[], range: { from: string; to: string }) {
    const out = new Map<number, { amount: number; unpriced: number }>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineProcessId" AS id, COALESCE(sum(pv.qty * p."UnitPrice"), 0)::float AS amount, count(*) FILTER (WHERE p."UnitPrice" IS NULL)::int AS unpriced
      FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      LEFT JOIN LATERAL (SELECT COALESCE(sum(v."Quantity"), 0) AS qty FROM "MA_WorkOrderProductionVariant" v WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
      WHERE x."lineProcessId" IN (${Prisma.join(ids)}) AND x."deletedAt" IS NULL AND x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date
      GROUP BY 1`);
    for (const r of rows) out.set(Number(r.id), { amount: r2(Number(r.amount) || 0), unpriced: Number(r.unpriced) || 0 });
    return out;
  }

  /** Entries without a plan in the range, one period row per line × process × order (the line's own team and supervisor). */
  private async directPeriodRows(ctx: LegacyCompanyContext, f: LineReportFilters, range: { from: string; to: string }): Promise<PeriodRow[]> {
    if (!(await lineDirectReady(this.prisma))) return [];
    const where: Prisma.Sql[] = [
      Prisma.sql`x."lineProcessId" IS NULL`, Prisma.sql`x."deletedAt" IS NULL`, Prisma.sql`p."IsDeleted" = 0`,
      Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`,
      Prisma.sql`x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date`,
    ];
    if (f.workOrderIds?.length) where.push(Prisma.sql`it."WorkOrderId" IN (${Prisma.join(f.workOrderIds)})`);
    if (f.lineIds?.length) where.push(Prisma.sql`x."lineId" IN (${Prisma.join(f.lineIds)})`);
    if (f.processIds?.length) where.push(Prisma.sql`p."ProcessId" IN (${Prisma.join(f.processIds)})`);
    if (f.teamIds?.length) where.push(Prisma.sql`l."TeamId" IN (${Prisma.join(f.teamIds)})`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineId"::int AS "lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName", l."DailyCapacity"::float AS "dailyCapacity",
        l."TeamId" AS "teamId", t.name AS "teamName", l."SupervisorEmployeeCardId" AS "supervisorEmployeeId", ec.name AS "supervisorName",
        p."ProcessId"::int AS "processId", pr."ProcessCode" AS "processCode", pr."ProcessName" AS "processName",
        it."WorkOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo",
        count(*)::int AS n, count(DISTINCT x."actualDate")::int AS days, COALESCE(sum(pv.qty), 0)::float AS good,
        COALESCE(sum(pv.qty * p."UnitPrice"), 0)::float AS amount, count(*) FILTER (WHERE p."UnitPrice" IS NULL)::int AS unpriced,
        sum(x."rejectedQty")::float AS rejected, sum(x."reworkQty")::float AS rework, sum(x."downtimeMinutes")::int AS downtime,
        to_char(min(x."actualDate"), 'YYYY-MM-DD') AS first, to_char(max(x."actualDate"), 'YYYY-MM-DD') AS last
      FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId"
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = it."WorkOrderId"
      JOIN "MA_Line" l ON l."RecId" = x."lineId"
      LEFT JOIN "ProductionTeam" t ON t.id = l."TeamId"
      LEFT JOIN "EmployeeCard" ec ON ec.id = l."SupervisorEmployeeCardId"
      LEFT JOIN "MA_Process" pr ON pr."RecId" = p."ProcessId"
      LEFT JOIN LATERAL (SELECT COALESCE(sum(v."Quantity"), 0) AS qty FROM "MA_WorkOrderProductionVariant" v WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
      WHERE ${Prisma.join(where, ' AND ')}
      GROUP BY x."lineId", l."LineCode", l."LineName", l."DailyCapacity", l."TeamId", t.name, l."SupervisorEmployeeCardId", ec.name,
        p."ProcessId", pr."ProcessCode", pr."ProcessName", it."WorkOrderId", wo."WorkOrderNo"
      LIMIT ${REPORT_MAX_ROWS}`)) as any[];
    return rows.map((r, i) => ({
      lp: {
        id: -(i + 1), allocationId: 0, itemNo: 0, processId: Number(r.processId), processCode: r.processCode ?? null, processName: r.processName ?? null,
        workOrderId: Number(r.workOrderId), workOrderNo: r.workOrderNo ?? null, customer: null, styleCode: null, deliveryDate: null,
        lineId: Number(r.lineId), lineCode: r.lineCode, lineName: r.lineName, lineQty: 0, color: null, size: null, lotNo: null,
        plannedQty: null, unitId: null, unitCode: null, dailyCapacity: r.dailyCapacity == null ? null : Number(r.dailyCapacity),
        plannedStart: '', plannedEnd: '', critical: false, floatDays: 0,
        departmentName: null, supervisorEmployeeId: r.supervisorEmployeeId ?? null, supervisorName: r.supervisorName ?? null,
        teamId: r.teamId == null ? null : Number(r.teamId), teamName: r.teamName ?? null,
      },
      g: { ...emptyProgress(), good: r4(Number(r.good) || 0), rejected: r4(Number(r.rejected) || 0), rework: r4(Number(r.rework) || 0),
        downtimeMinutes: Number(r.downtime) || 0, entries: Number(r.n) || 0, firstDate: r.first ?? null, lastDate: r.last ?? null },
      pieces: false, planned: 0, days: Number(r.days) || 0, withPlan: false, amount: r2(Number(r.amount) || 0), unpriced: Number(r.unpriced) || 0,
    }));
  }

  private async activeDays(ids: number[], range: { from: string; to: string }) {
    const out = new Map<number, number>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."lineProcessId" AS id, count(DISTINCT x."actualDate")::int AS n FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      WHERE x."lineProcessId" IN (${Prisma.join(ids)}) AND x."deletedAt" IS NULL AND x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY 1`);
    for (const r of rows) out.set(Number(r.id), Number(r.n));
    return out;
  }

  async lineEfficiency(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, 30, today)!;
    const { rows, truncated } = await this.periodRows(ctx, f, range);
    const caps = await this.lineCapacities(ctx, [...new Set(rows.map((r) => r.lp.lineId))]);
    const lineDays = await this.lineActiveDays([...new Set(rows.map((r) => r.lp.lineId))], range, ctx);
    const lines = groupBy(rows, (r) => String(r.lp.lineId)).map((rs) => {
      const lp = rs[0].lp;
      const pieces = rs.filter((r) => r.pieces);
      const planned = sum(pieces, (r) => r.planned);
      const goodPieces = sum(pieces, (r) => r.g.good);
      const good = sum(rs, (r) => r.g.good);
      const rejected = sum(rs, (r) => r.g.rejected);
      const processes = groupBy(rs, (r) => String(r.lp.processId)).map((ps) => {
        const pp = ps.filter((r) => r.pieces);
        const pl = sum(pp, (r) => r.planned);
        const gd = sum(ps, (r) => r.g.good);
        const days = Math.max(0, ...ps.map((r) => r.days));
        const cap = ps.map((r) => r.lp.dailyCapacity).find((c) => c != null) ?? null;
        const perDay = days ? r4(gd / days) : null;
        return {
          withoutPlan: sum(ps.filter((r) => !r.withPlan), (r) => r.g.good), amount: r2(sum(ps, (r) => r.amount)), unpriced: sum(ps, (r) => r.unpriced),
          processId: ps[0].lp.processId, processName: ps[0].lp.processName, unitCode: ps[0].lp.unitCode, planned: pp.length ? pl : null, good: gd,
          rejected: sum(ps, (r) => r.g.rejected), rework: sum(ps, (r) => r.g.rework), efficiency: pp.length ? pct(sum(pp, (r) => r.g.good), pl) : null,
          activeDays: days, perDay, dailyCapacity: cap, utilization: perDay != null && cap ? pct(perDay, cap) : null,
        };
      }).sort((a, b) => String(a.processName).localeCompare(String(b.processName)));
      return {
        lineId: lp.lineId, lineCode: lp.lineCode, lineName: lp.lineName, dailyCapacity: caps.get(lp.lineId) ?? null,
        orders: new Set(rs.map((r) => r.lp.workOrderId)).size, planned, good, rejected, rework: sum(rs, (r) => r.g.rework),
        efficiency: pct(goodPieces, planned), quality: pct(good, good + rejected), reworkRate: pct(sum(rs, (r) => r.g.rework), good + rejected),
        downtimeMinutes: sum(rs, (r) => r.g.downtimeMinutes), entries: sum(rs, (r) => r.g.entries), activeDays: lineDays.get(lp.lineId) ?? 0,
        withoutPlan: sum(rs.filter((r) => !r.withPlan), (r) => r.g.good), amount: r2(sum(rs, (r) => r.amount)), unpriced: sum(rs, (r) => r.unpriced),
        costPerPiece: good ? r4(sum(rs, (r) => r.amount) / good) : null,
        processes,
      };
    }).sort((a, b) => a.lineCode.localeCompare(b.lineCode));
    const planned = sum(lines, (l) => l.planned);
    const goodPieces = sum(rows.filter((r) => r.pieces), (r) => r.g.good);
    return {
      today, range, truncated, lines,
      totals: { planned, good: sum(lines, (l) => l.good), rejected: sum(lines, (l) => l.rejected), rework: sum(lines, (l) => l.rework), efficiency: pct(goodPieces, planned), quality: pct(sum(lines, (l) => l.good), sum(lines, (l) => l.good + l.rejected)), downtimeMinutes: sum(lines, (l) => l.downtimeMinutes),
        withoutPlan: sum(lines, (l) => l.withoutPlan), amount: r2(sum(lines, (l) => l.amount)), unpriced: sum(lines, (l) => l.unpriced) },
    };
  }

  private async lineCapacities(ctx: LegacyCompanyContext, ids: number[]) {
    const out = new Map<number, number | null>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int AS id, "DailyCapacity"::float AS cap FROM "MA_Line" WHERE "RecId" IN (${Prisma.join(ids)}) AND "CompanyId" = ${ctx.legacyCompanyId}`);
    for (const r of rows) out.set(Number(r.id), r.cap == null ? null : Number(r.cap));
    return out;
  }

  private async lineActiveDays(lineIds: number[], range: { from: string; to: string }, ctx: LegacyCompanyContext) {
    const out = new Map<number, number>();
    if (!lineIds.length) return out;
    const j = await this.actualJoins();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${j.lineExpr} AS id, count(DISTINCT x."actualDate")::int AS n FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = it."WorkOrderId" AND wo."CompanyId" = ${ctx.legacyCompanyId}
      LEFT JOIN "WorkOrderLineProcess" lp ON lp.id = x."lineProcessId" LEFT JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
      WHERE ${j.lineExpr} IN (${Prisma.join(lineIds)}) AND x."deletedAt" IS NULL AND x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date GROUP BY 1`);
    for (const r of rows) out.set(Number(r.id), Number(r.n));
    return out;
  }

  // ─────────────────────────────── I. Employee and Team Performance ───────────────────────────────

  async people(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, 30, today)!;
    const { rows, truncated } = await this.periodRows(ctx, f, range);
    const team = (key: (r: (typeof rows)[number]) => string | null, label: (r: (typeof rows)[number]) => string | null) =>
      groupBy(rows.filter((r) => key(r) != null), (r) => key(r)!).map((rs) => {
        const pieces = rs.filter((r) => r.pieces);
        const planned = sum(pieces, (r) => r.planned);
        const good = sum(rs, (r) => r.g.good);
        const rejected = sum(rs, (r) => r.g.rejected);
        return {
          id: key(rs[0])!, name: label(rs[0]) ?? '—', lines: new Set(rs.map((r) => r.lp.lineId)).size, orders: new Set(rs.map((r) => r.lp.workOrderId)).size,
          processes: rs.length, planned, good, rejected, rework: sum(rs, (r) => r.g.rework), entries: sum(rs, (r) => r.g.entries),
          efficiency: pct(sum(pieces, (r) => r.g.good), planned), quality: pct(good, good + rejected), downtimeMinutes: sum(rs, (r) => r.g.downtimeMinutes),
          withoutPlan: sum(rs.filter((r) => !r.withPlan), (r) => r.g.good), amount: r2(sum(rs, (r) => r.amount)),
        };
      }).sort((a, b) => b.good - a.good);
    const teams = team((r) => (r.lp.teamId == null ? null : String(r.lp.teamId)), (r) => r.lp.teamName);
    const supervisors = team((r) => r.lp.supervisorEmployeeId, (r) => r.lp.supervisorName);
    const employees = await this.employeeRows(ctx, f, range);
    return {
      today, range, truncated, teams, supervisors, employees,
      unassigned: { teamless: rows.filter((r) => r.lp.teamId == null && r.withPlan).length, noEmployeeEntries: employees.find((e) => e.id == null)?.entries ?? 0 },
    };
  }

  private async employeeRows(ctx: LegacyCompanyContext, f: LineReportFilters, range: { from: string; to: string }) {
    const where: Prisma.Sql[] = [
      Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`, Prisma.sql`a.status = 'approved'`,
      Prisma.sql`x."deletedAt" IS NULL`, Prisma.sql`x."actualDate" BETWEEN ${range.from}::date AND ${range.to}::date`,
    ];
    if (f.workOrderIds?.length) where.push(Prisma.sql`a."workOrderId" IN (${Prisma.join(f.workOrderIds)})`);
    if (f.lineIds?.length) where.push(Prisma.sql`a."lineId" IN (${Prisma.join(f.lineIds)})`);
    if (f.processIds?.length) where.push(Prisma.sql`lp."processId" IN (${Prisma.join(f.processIds)})`);
    if (f.teamIds?.length) where.push(Prisma.sql`lp."teamId" IN (${Prisma.join(f.teamIds)})`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT x."employeeId" AS id, e.name, e."employeeNumber" AS code, count(*)::int AS entries, count(DISTINCT x."actualDate")::int AS days,
        COALESCE(sum(pv.qty), 0)::float AS good, sum(x."rejectedQty")::float AS rejected, sum(x."reworkQty")::float AS rework,
        sum(x."downtimeMinutes")::int AS downtime, count(DISTINCT a."lineId")::int AS lines, count(DISTINCT lp."processId")::int AS processes,
        string_agg(DISTINCT pr."ProcessName", ', ') AS "processNames"
      FROM "WorkOrderLineActual" x
      JOIN "MA_WorkOrderProduction" p ON p."RecId" = x."productionId" AND p."IsDeleted" = 0
      JOIN "WorkOrderLineProcess" lp ON lp.id = x."lineProcessId"
      JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = a."workOrderId"
      LEFT JOIN "MA_Process" pr ON pr."RecId" = lp."processId"
      LEFT JOIN "EmployeeCard" e ON e.id = x."employeeId"
      LEFT JOIN LATERAL (SELECT sum(v."Quantity") AS qty FROM "MA_WorkOrderProductionVariant" v WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
      WHERE ${Prisma.join(where, ' AND ')}
      GROUP BY x."employeeId", e.name, e."employeeNumber"
      ORDER BY good DESC
      LIMIT 1000`)) as any[];
    return rows.map((r) => {
      const good = Number(r.good) || 0;
      const rejected = Number(r.rejected) || 0;
      return {
        id: r.id ?? null, name: r.name ?? null, code: r.code ?? null, entries: Number(r.entries), days: Number(r.days), lines: Number(r.lines), processes: Number(r.processes),
        processNames: r.processNames ?? null, good: r4(good), rejected: r4(rejected), rework: r4(Number(r.rework) || 0), downtimeMinutes: Number(r.downtime) || 0,
        perDay: Number(r.days) ? r4(good / Number(r.days)) : null, quality: pct(good, good + rejected),
      };
    });
  }

  // ─────────────────────────────── Production Expense ───────────────────────────────

  /** Every Order Manufacturing Entry (IN, OUT, Repair sent / received) in the date range (production date), with its line (planned,
   *  without a plan, or none), pieces, price per piece and amount; totals per line, order and process. An entry without a
   *  price is listed and counted as unpriced — it adds no expense. */
  async expense(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const range = this.range(f, 30, today)!;
    const j = await this.actualJoins();
    const where: Prisma.Sql[] = [
      Prisma.sql`wo."CompanyId" = ${ctx.legacyCompanyId}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`, Prisma.sql`p."IsDeleted" = 0`,
      Prisma.sql`p."InOut" IN (1, 2)`,
      Prisma.sql`p."ProductionDate" >= ${range.from}::date AND p."ProductionDate" < (${range.to}::date + 1)`,
    ];
    if (f.workOrderIds?.length) where.push(Prisma.sql`it."WorkOrderId" IN (${Prisma.join(f.workOrderIds)})`);
    if (f.lineIds?.length) where.push(Prisma.sql`l."RecId" IN (${Prisma.join(f.lineIds)})`);
    if (f.processIds?.length) where.push(Prisma.sql`p."ProcessId" IN (${Prisma.join(f.processIds)})`);
    if (f.teamIds?.length) where.push(Prisma.sql`(CASE WHEN x."lineProcessId" IS NULL THEN l."TeamId" ELSE lp."teamId" END) IN (${Prisma.join(f.teamIds)})`);
    const rows = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT p."RecId"::int AS id, to_char(p."ProductionDate", 'YYYY-MM-DD') AS date, p."DocumentNo" AS "documentNo",
        it."WorkOrderId"::int AS "workOrderId", wo."WorkOrderNo" AS "workOrderNo", acc."CurrentAccountName" AS customer,
        p."ProcessId"::int AS "processId", pr."ProcessName" AS "processName", pv.color, f."CurrentAccountName" AS "factoryName",
        l."RecId"::int AS "lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName", x."lineProcessId" IS NOT NULL AS planned,
        COALESCE(pv.qty, 0)::float AS qty, p."UnitPrice"::float AS "unitPrice", p."InOut"::int AS "inOut", COALESCE(p."IsRepair", 0)::int AS "isRepair"
      FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = it."WorkOrderId"
      LEFT JOIN "FI_Account" acc ON acc."RecId" = wo."CurrentAccountId"
      LEFT JOIN "FI_Account" f ON f."RecId" = p."CurrentAccountId"
      LEFT JOIN "MA_Process" pr ON pr."RecId" = p."ProcessId"
      LEFT JOIN "WorkOrderLineActual" x ON x."productionId" = p."RecId" AND x."deletedAt" IS NULL
      LEFT JOIN "WorkOrderLineProcess" lp ON lp.id = x."lineProcessId"
      LEFT JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
      LEFT JOIN "MA_Line" l ON l."RecId" = ${j.lineExpr}
      LEFT JOIN LATERAL (
        SELECT sum(v."Quantity") AS qty, min(trim(split_part(iv."Explanation", '‖', 1))) AS color
        FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
        WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY p."ProductionDate" DESC NULLS LAST, wo."WorkOrderNo", p."RecId" DESC
      LIMIT ${DETAIL_MAX_ROWS + 1}`)) as any[];
    const list = rows.slice(0, DETAIL_MAX_ROWS).map((r) => {
      const qty = r4(Number(r.qty) || 0);
      const unitPrice = r.unitPrice == null ? null : Number(r.unitPrice);
      return {
        id: Number(r.id), date: r.date ?? null, documentNo: r.documentNo ?? null, workOrderId: Number(r.workOrderId), workOrderNo: r.workOrderNo ?? null,
        customer: r.customer ?? null, processId: r.processId == null ? null : Number(r.processId), processName: r.processName ?? null, color: r.color ?? null,
        factoryName: r.factoryName ?? null, lineId: r.lineId == null ? null : Number(r.lineId), lineCode: r.lineCode ?? null, lineName: r.lineName ?? null,
        lineKind: r.lineId == null ? 'none' : r.planned ? 'planned' : 'without-plan', qty, unitPrice, amount: amountOf(qty, unitPrice),
        mode: Number(r.inOut) === 1 ? (Number(r.isRepair) ? 'repair-received' : 'in') : (Number(r.isRepair) ? 'repair-sent' : 'out'),
      };
    });
    type E = (typeof list)[number];
    const total = (rs: E[]) => {
      const priced = rs.filter((r) => r.unitPrice != null);
      const pricedQty = sum(priced, (r) => r.qty);
      const amount = r2(sum(priced, (r) => r.amount ?? 0));
      return { entries: rs.length, qty: sum(rs, (r) => r.qty), pricedQty, amount, unpriced: rs.length - priced.length, avgPrice: pricedQty ? r4(amount / pricedQty) : null };
    };
    const byLine = groupBy(list, (r) => String(r.lineId ?? 'none')).map((rs) => ({
      lineId: rs[0].lineId, lineCode: rs[0].lineCode, lineName: rs[0].lineName, orders: new Set(rs.map((r) => r.workOrderId)).size, ...total(rs),
      withoutPlanQty: sum(rs.filter((r) => r.lineKind === 'without-plan'), (r) => r.qty),
    })).sort((a, b) => (a.lineCode == null ? 1 : b.lineCode == null ? -1 : a.lineCode.localeCompare(b.lineCode)));
    const byOrder = groupBy(list, (r) => String(r.workOrderId)).map((rs) => ({
      workOrderId: rs[0].workOrderId, workOrderNo: rs[0].workOrderNo, customer: rs[0].customer, lines: new Set(rs.filter((r) => r.lineId != null).map((r) => r.lineId)).size, ...total(rs),
    })).sort((a, b) => String(a.workOrderNo).localeCompare(String(b.workOrderNo)));
    const byProcess = groupBy(list, (r) => String(r.processId)).map((rs) => ({
      processId: rs[0].processId, processName: rs[0].processName, lines: new Set(rs.filter((r) => r.lineId != null).map((r) => r.lineId)).size, ...total(rs),
    })).sort((a, b) => String(a.processName).localeCompare(String(b.processName)));
    const MODE_ORDER = ['in', 'out', 'repair-sent', 'repair-received'];
    const MODE_LABEL: Record<string, string> = { in: 'Manufacturing IN', out: 'Manufacturing OUT', 'repair-sent': 'Sent (Repair)', 'repair-received': 'Received (Repair)' };
    const byMode = groupBy(list, (r) => r.mode).map((rs) => ({ mode: rs[0].mode, modeLabel: MODE_LABEL[rs[0].mode], ...total(rs) }))
      .sort((a, b) => MODE_ORDER.indexOf(a.mode) - MODE_ORDER.indexOf(b.mode));
    return { today, range, truncated: rows.length > DETAIL_MAX_ROWS, rows: list, byLine, byOrder, byProcess, byMode, totals: { ...total(list), orders: byOrder.length, lines: byLine.filter((l) => l.lineId != null).length } };
  }

  // ─────────────────────────────── A / B / F: line figures for the existing order reports ───────────────────────────────

  /** Per order: approved lines, allocated quantity, planned line finish, last line entry, finished (good of each line's
   *  last piece-based process ÷ its quantity), delayed line processes. Orders without approved lines are left out. */
  async orderLines(workOrderIds: number[]) {
    const ctx = await this.ctx();
    if (!workOrderIds.length) return {};
    if (workOrderIds.length > 500) throw new BadRequestException('At most 500 orders at a time');
    const today = localToday();
    const { rows } = await this.lineProcesses(ctx, { workOrderIds }, null);
    const all = await this.enrich(ctx, rows, today);
    // Lines that leave a mandatory process to another line (processes split over lines) hand their work over: they count
    // toward allocated / finished only when they also run the order's last piece-based process.
    const allocIds = [...new Set(all.map((r) => r.allocationId))];
    const handsOver = new Set<number>(allocIds.length ? (await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT a.id FROM "WorkOrderLineAllocation" a WHERE a.id IN (${Prisma.join(allocIds)})
        AND EXISTS (SELECT 1 FROM "WorkOrderTnaLine" tl WHERE tl."assignmentId" = a."assignmentId" AND tl.mandatory AND tl."itemNo" = ANY(a."skipItemNos"))`)).map((r) => Number(r.id)) : []);
    const out: Record<number, unknown> = {};
    for (const rs of groupBy(all, (r) => String(r.workOrderId))) {
      const allocs = groupBy(rs, (r) => String(r.allocationId));
      const lastItem = Math.max(-Infinity, ...rs.filter((r) => r.unitId == null && r.plannedQty != null).map((r) => r.itemNo));
      let finished = 0;
      let allocated = 0;
      for (const a of allocs) {
        if (handsOver.has(a[0].allocationId) && !a.some((r) => r.itemNo === lastItem)) continue;
        allocated += a[0].lineQty;
        const last = a.filter((r) => r.unitId == null && r.plannedQty != null).sort((x, y) => (x.plannedEnd < y.plannedEnd ? 1 : x.plannedEnd > y.plannedEnd ? -1 : y.itemNo - x.itemNo))[0];
        if (last) finished += Math.min(last.good, last.plannedQty ?? 0);
      }
      out[rs[0].workOrderId] = {
        lines: allocs.length, lineCodes: [...new Set(rs.map((r) => r.lineCode))], allocated: r4(allocated), finished: r4(finished), percent: pct(finished, allocated),
        plannedFinish: max(rs.map((r) => r.plannedEnd)), lastEntry: max(rs.map((r) => r.lastEntry)),
        delayed: rs.filter((r) => r.status === 'delayed').length, completed: rs.every((r) => r.status === 'completed'),
        handedOver: sum(rs, (r) => r.progress.handedOver),
      };
    }
    return out;
  }

  // ─────────────────────────────── TNA Dashboard ───────────────────────────────

  async dashboard(f: LineReportFilters) {
    const ctx = await this.ctx();
    const today = localToday();
    const cal = await this.cal(ctx);
    const { rows: lps, truncated } = await this.lineProcesses(ctx, { lineIds: f.lineIds, workOrderIds: f.workOrderIds }, null);
    const all = await this.enrich(ctx, lps, today);
    const open = all.filter((r) => r.status !== 'completed');
    const ids = all.map((r) => r.id);
    const from14 = addDays(today, -13);
    const pieces = lps.filter((lp) => lp.unitId == null && lp.plannedQty != null);
    const [plans, good14, waiting] = await Promise.all([
      this.dailyPlans(pieces.map((p) => p.id), today), this.goodByDay(pieces.map((p) => p.id), { from: from14, to: today }), this.waitingHandovers(ids),
    ]);
    const trend = datesBetween(from14, today).map((d) => {
      let plan = 0; let gd = 0;
      for (const lp of pieces) {
        const p = plans.get(lp.id);
        plan += p?.size ? (p.get(d) ?? 0) : this.plannedBetween(lp, undefined, d, d, cal);
        gd += good14.get(lp.id)?.get(d) ?? 0;
      }
      return { date: d, plan: r4(plan), good: r4(gd) };
    });
    const efficiency = await this.lineEfficiency({ ...f, from: addDays(today, -29), to: today });
    const delays = await this.delays({ lineIds: f.lineIds, workOrderIds: f.workOrderIds });
    // Orders whose line schedule finishes after the delivery date, or that have delayed line processes.
    const atRisk = groupBy(open, (r) => String(r.workOrderId)).map((rs) => ({
      workOrderId: rs[0].workOrderId, workOrderNo: rs[0].workOrderNo, customer: rs[0].customer, deliveryDate: rs[0].deliveryDate,
      plannedFinish: max(rs.map((r) => r.plannedEnd)), delayed: rs.filter((r) => r.status === 'delayed').length,
      maxDelayDays: rs.reduce((m, r) => Math.max(m, r.delayDays), 0), lines: new Set(rs.map((r) => r.lineId)).size,
    })).filter((o) => o.delayed || (o.deliveryDate && o.plannedFinish && o.plannedFinish > o.deliveryDate))
      .sort((a, b) => b.maxDelayDays - a.maxDelayDays || String(a.deliveryDate).localeCompare(String(b.deliveryDate))).slice(0, 10);
    const todayRow = trend[trend.length - 1];
    const week = trend.slice(-7);
    return {
      today, truncated,
      kpis: {
        orders: new Set(open.map((r) => r.workOrderId)).size, lines: new Set(open.map((r) => r.lineId)).size,
        processes: all.length, inProgress: all.filter((r) => r.status === 'in-progress').length, due: all.filter((r) => r.status === 'due').length,
        delayed: all.filter((r) => r.status === 'delayed').length, completed: all.filter((r) => r.status === 'completed').length,
        critical: open.filter((r) => r.critical).length,
        todayPlan: todayRow?.plan ?? 0, todayGood: todayRow?.good ?? 0,
        weekPlan: sum(week, (d) => d.plan), weekGood: sum(week, (d) => d.good), weekAchievement: pct(sum(week, (d) => d.good), sum(week, (d) => d.plan)),
        efficiency30: efficiency.totals.efficiency, quality30: efficiency.totals.quality,
        waitingHandovers: waiting.count, waitingQty: waiting.qty,
      },
      trend, lines: efficiency.lines.map(({ processes: _p, ...l }) => l), bottlenecks: delays.bottlenecks.slice(0, 8), atRisk,
      statusCounts: STATUSES.map((s) => ({ status: s, count: all.filter((r) => r.status === s).length })),
    };
  }

  private async waitingHandovers(ids: number[]) {
    if (!ids.length) return { count: 0, qty: 0 };
    const [r] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT count(*)::int AS n, COALESCE(sum(qty), 0)::float AS q FROM "WorkOrderLineHandover" WHERE status = 'issued' AND "toLineProcessId" IN (${Prisma.join(ids)})`);
    return { count: Number(r.n) || 0, qty: r4(Number(r.q) || 0) };
  }
}

// ─────────────────────────────── helpers ───────────────────────────────

function groupBy<T>(rows: T[], key: (r: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); const a = m.get(k); if (a) a.push(r); else m.set(k, [r]); }
  return [...m.values()];
}
const sum = <T>(rows: T[], f: (r: T) => number) => r4(rows.reduce((t, r) => t + (Number(f(r)) || 0), 0));
const min = (v: (string | null | undefined)[]) => v.filter((x): x is string => !!x).reduce<string | null>((m, x) => (!m || x < m ? x : m), null);
const max = (v: (string | null | undefined)[]) => v.filter((x): x is string => !!x).reduce<string | null>((m, x) => (!m || x > m ? x : m), null);
export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function datesBetween(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export type { LineProgress };
