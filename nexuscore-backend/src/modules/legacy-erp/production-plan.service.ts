import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { WorkOrderService } from './work-order.service';
import { sanitizeRawRow } from './raw-row.util';

// Production Plan (Production Tracking, user-confirmed 2026-12-09): a Work Order's planned quantity,
// start and end date per Process. Stored in the EXISTING legacy table MA_WorkOrderPlan (no new
// table): one active row per Work Order × Process — WorkOrderItemId = the Work Order's first live
// item, ProcessId → MA_Process, StartDate / EndDate (calendar days, written as SQL dates so they
// never shift with the server's time zone), Quantity, Explanation, IsAllWorkOrder = 1 (the plan is
// for the whole Work Order, not one item). A plan row is read for its Work Order through ANY of the
// order's items (a later-replaced item's plan still counts, like Order Manufacturing Entry).
// Removed rows are soft-deleted (IsDeleted = 1), never physically deleted. Saving changes nothing
// else: no production, stock or dispatch figure is touched.

export interface PlanRowInput { processId: number; start?: string | null; end?: string | null; quantity?: number | null; explanation?: string | null }
export interface PlanRow { id: number; processId: number; processCode: string | null; processName: string | null; start: string | null; end: string | null; quantity: number | null; explanation: string | null }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

@Injectable()
export class ProductionPlanService {
  constructor(private readonly prisma: PrismaService, private readonly workOrders: WorkOrderService) {}

  /** The live plan rows of these Work Orders (caller's company only), by Work Order. */
  async plansFor(workOrderIds: number[]): Promise<Map<number, PlanRow[]>> {
    const out = new Map<number, PlanRow[]>();
    if (!workOrderIds.length) return out;
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT pl."RecId" as id, wi."WorkOrderId" as "workOrderId", pl."ProcessId" as "processId", pr."ProcessCode" as "processCode", pr."ProcessName" as "processName",
        to_char(pl."StartDate", 'YYYY-MM-DD') as start, to_char(pl."EndDate", 'YYYY-MM-DD') as "end", pl."Quantity" as quantity, pl."Explanation" as explanation
      FROM "MA_WorkOrderPlan" pl
      JOIN "MA_WorkOrderItem" wi ON wi."RecId" = pl."WorkOrderItemId"
      JOIN "MA_WorkOrder" wo ON wo."RecId" = wi."WorkOrderId" AND wo."CompanyId" = ${cid}
      LEFT JOIN "MA_Process" pr ON pr."RecId" = pl."ProcessId"
      WHERE wi."WorkOrderId" IN (${Prisma.join(workOrderIds)}) AND COALESCE(pl."IsDeleted", 0) = 0 AND pl."ProcessId" IS NOT NULL
      ORDER BY pl."StartDate" NULLS LAST, pl."RecId"
    `).then(sanitizeRawRow);
    for (const r of rows as any[]) {
      const list = out.get(Number(r.workOrderId)) ?? [];
      list.push({
        id: Number(r.id), processId: Number(r.processId), processCode: r.processCode ?? null, processName: r.processName ?? null,
        start: r.start ?? null, end: r.end ?? null, quantity: r.quantity == null ? null : Number(r.quantity), explanation: r.explanation ?? null,
      });
      out.set(Number(r.workOrderId), list);
    }
    return out;
  }

  async get(workOrderId: number) {
    await this.workOrders.assertOwned(workOrderId);
    return { workOrderId, rows: (await this.plansFor([workOrderId])).get(workOrderId) ?? [] };
  }

  /** Replaces the Work Order's plan with `rows` (one per Process): updates a process's existing row,
   *  inserts a new one, soft-deletes the processes left out. One transaction, the Work Order locked. */
  async save(workOrderId: number, rows: PlanRowInput[], currentUserId: string) {
    await this.workOrders.assertOwned(workOrderId);
    if (!Array.isArray(rows)) throw new BadRequestException('rows must be a list');
    const seen = new Set<number>();
    const clean = rows.map((r, i) => {
      const at = `Row ${i + 1}`;
      const processId = Number(r?.processId);
      if (!Number.isInteger(processId) || processId <= 0) throw new BadRequestException(`${at}: a Process is required`);
      if (seen.has(processId)) throw new BadRequestException(`${at}: this Process is planned twice`);
      seen.add(processId);
      const start = r.start ? String(r.start) : null;
      const end = r.end ? String(r.end) : null;
      if (start && !validDate(start)) throw new BadRequestException(`${at}: Planned Start is not a valid date`);
      if (end && !validDate(end)) throw new BadRequestException(`${at}: Planned End is not a valid date`);
      if (start && end && start > end) throw new BadRequestException(`${at}: Planned Start must be on or before Planned End`);
      let quantity: number | null = null;
      if (r.quantity != null && String(r.quantity) !== '') {
        quantity = Number(r.quantity);
        if (!Number.isFinite(quantity) || quantity < 0) throw new BadRequestException(`${at}: Planned Quantity must be 0 or more`);
      }
      if (!start && !end && quantity == null) throw new BadRequestException(`${at}: enter a Planned Quantity or a date`);
      const explanation = r.explanation ? String(r.explanation).slice(0, 500) : null;
      return { processId, start, end, quantity, explanation };
    });
    const userInt = Number(currentUserId) || 1; // the legacy tables' integer user stamp (Order Manufacturing Entry's convention)

    await this.prisma.$transaction(async (tx) => { await writePlanRows(tx, workOrderId, clean, userInt); });
    return this.get(workOrderId);
  }
}

export interface CleanPlanRow { processId: number; start: string | null; end: string | null; quantity: number | null; explanation: string | null }

/**
 * Replaces a Work Order's Production Plan with `clean` (one row per Process, already validated) INSIDE the caller's
 * transaction: locks the Work Order, updates a process's existing row, inserts a new one, soft-deletes the processes
 * left out (and any duplicate row of a process). Returns the live plan row id of each process. Shared by the
 * Production Plan editor (ProductionPlanService.save) and Production TNA assignment, so both write the plan alike.
 */
export async function writePlanRows(tx: Prisma.TransactionClient, workOrderId: number, clean: CleanPlanRow[], userInt: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} FOR UPDATE`);
  if (clean.length) {
    const known = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id FROM "MA_Process" WHERE "RecId" IN (${Prisma.join(clean.map((c) => c.processId))}) AND COALESCE("IsDeleted", 0) = 0`);
    const ok = new Set(known.map((k) => Number(k.id)));
    const missing = clean.find((c) => !ok.has(c.processId));
    if (missing) throw new BadRequestException(`Process ${missing.processId} does not exist`);
  }
  const item = await tx.$queryRaw<any[]>(Prisma.sql`
    SELECT "RecId" as id FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId} AND COALESCE("IsDeleted", 0) = 0 ORDER BY "RecId" LIMIT 1`);
  if (!item.length && clean.length) throw new BadRequestException('This Work Order has no style line yet — save the Work Order first');
  const itemId = item.length ? Number(item[0].id) : null;
  const existing = await tx.$queryRaw<any[]>(Prisma.sql`
    SELECT pl."RecId" as id, pl."ProcessId" as "processId" FROM "MA_WorkOrderPlan" pl
    JOIN "MA_WorkOrderItem" wi ON wi."RecId" = pl."WorkOrderItemId"
    WHERE wi."WorkOrderId" = ${workOrderId} AND COALESCE(pl."IsDeleted", 0) = 0 ORDER BY pl."RecId"`);
  const byProcess = new Map<number, number>();
  const extra: number[] = [];
  for (const e of existing) {
    const pid = Number(e.processId);
    if (byProcess.has(pid)) extra.push(Number(e.id)); else byProcess.set(pid, Number(e.id));
  }
  for (const c of clean) {
    const id = byProcess.get(c.processId);
    if (id != null) {
      await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderPlan" SET "StartDate" = ${c.start}::date, "EndDate" = ${c.end}::date, "Quantity" = ${c.quantity},
        "Explanation" = ${c.explanation}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt} WHERE "RecId" = ${id}`);
      byProcess.delete(c.processId);
      out.set(c.processId, id);
    } else {
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`INSERT INTO "MA_WorkOrderPlan" ("WorkOrderItemId","ProcessId","StartDate","EndDate","Quantity","Explanation","IsAllWorkOrder","InsertedAt","InsertedBy","IsDeleted","UUID")
        VALUES (${itemId}, ${c.processId}, ${c.start}::date, ${c.end}::date, ${c.quantity}, ${c.explanation}, 1, now(), ${userInt}, 0, gen_random_uuid()) RETURNING "RecId" as id`);
      out.set(c.processId, Number(row.id));
    }
  }
  const remove = [...byProcess.values(), ...extra];
  if (remove.length) {
    await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderPlan" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" IN (${Prisma.join(remove)})`);
  }
  return out;
}
