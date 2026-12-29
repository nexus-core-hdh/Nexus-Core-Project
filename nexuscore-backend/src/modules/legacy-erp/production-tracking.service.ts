import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { cardOfLegacyCompanySql } from '../plm/plm-card-scope';
import { WorkOrderService } from './work-order.service';
import { CuttingCardService } from './cutting-card.service';
import { ProcessFollowUpService, PRODUCTION_TYPE_MANUFACTURING } from './process-follow-up.service';
import { PackingListService } from './packing-list.service';
import { YarnRequirementReportService, RequirementMaterial, MATERIAL_REPORT_MAX_WORK_ORDERS } from './yarn-requirement-report.service';
import { DyeingFollowUpService } from './dyeing-follow-up.service';
import { ProductionPlanService, PlanRow } from './production-plan.service';
import { materialRowsWithBalances } from './work-order-summary.service';
import {
  OrderStatus, Stage, StageStatus, makeStage, orderCompletion, orderStatus, r4, totalsByUnit,
} from './production-tracking.calc';

// Production Tracking (top-level menu, 2026-12-09) — READ ONLY multi-order production picture of the
// Legacy ERP Work Orders. It calculates no quantity of its own: every figure comes from the service
// the matching screen / report already uses (as Work Order → Order Summary does), so the tracking
// always agrees with them. Only the stage / order status and progress rules are new
// (production-tracking.calc.ts). Every read is scoped to the caller's legacy company.
//
// One Work Order = one tracked order. Its stages, in production order, each in its own unit
// (units are never added together):
//   Yarn     (requirement unit, e.g. Kg)  Planned = Yarn requirement (saved, else the Requirements
//                                          screen's live BOM calculation); Completed = received
//                                          (YarnRequirementReportService, as the Order Summary)
//   Fabric   (requirement unit)            the same for Fabric
//   Cutting  (Pcs)                         Planned = Will Be Cut; Completed = saved Cutting Entries
//                                          (CuttingCardService.getColorMatrix)
//   each Process of the company's process master (MA_Process, by code), Pcs:
//            Planned = its Production Plan quantity, else the order quantity
//            Completed = Received − Return of Order Manufacturing Entry (ProcessFollowUpService:
//                        Received includes Received (Repair); a piece sent back for repair is not done
//                        until it is received again). Sent / Returned are shown alongside.
//            Planned Start / End = the Production Plan (production-plan.service.ts)
//            Actual Start = first entry date; Actual End = last receipt date once completed
//   each Outside Process (subcontract receipts, DyeingFollowUpService), per process and unit:
//            Planned = Sent; Completed = Gross Received (+ Return of sent goods shown alongside)
//   Packing  (Pcs)  Planned = order quantity; Completed = packed pieces of all Packing Lists
//   Dispatch (Pcs)  Planned = order quantity; Completed = packed pieces of SHIPPED Packing Lists
//                   (isShippedPackingList); its deadline is the Work Order's Delivery Date (Dispatch Target)
// Order quantity = the Work Order's Manufacturing Quantities (the Cutting Card's Order total); when
// none are entered, the Work Order header Quantity (orderQtySource says which).
//
// Not available in this ERP (reported, never invented): planned dates for Yarn, Fabric, Cutting,
// Outside Processes and Packing (the Production Plan is per Process); Wastage (no source); an
// allocation of one production batch to several orders (every entry belongs to exactly one Work
// Order item, so nothing is shared or counted twice).

export const PRODUCTION_TRACKING_MAX_ORDERS = 2000;
export const CHUNK = Math.min(100, MATERIAL_REPORT_MAX_WORK_ORDERS);
export const PER_ORDER_CONCURRENCY = 4;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface TrackingFilters {
  orderDateFrom?: string; orderDateTo?: string;
  deliveryDateFrom?: string; deliveryDateTo?: string;
  customerId?: number;
  search?: string;
  orderNo?: string;
  style?: string;
  /** Production (computed) status of the order. */
  status?: OrderStatus;
  /** Work Order open / closed. */
  orderState?: 'open' | 'closed';
  /** A stage key: only orders that use that stage (anything planned or done). */
  stage?: string;
}
export type TrackingSort = 'orderNo' | 'orderDate' | 'deliveryDate' | 'customer' | 'quantity' | 'completion' | 'status';

export interface OrderSnapshot {
  id: number;
  workOrderNo: string | null;
  orderDate: string | null;
  deliveryDate: string | null;
  customerOrderNo: string | null;
  customer: { id: number | null; code: string | null; name: string | null };
  style: { code: string | null; name: string | null };
  closed: boolean;
  orderQty: number;
  orderQtySource: 'manufacturing' | 'header' | 'none';
  stages: Stage[];
  status: OrderStatus;
  completion: number | null;
  /** Shown when some figure could not be read (the rest is still shown). */
  warnings: string[];
}

export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const dayOf = (v: unknown) => (v == null ? null : String(v).slice(0, 10));
const maxDate = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const minDate = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const STATUS_RANK: Record<OrderStatus, number> = { delayed: 0, 'in-progress': 1, pending: 2, completed: 3 };

@Injectable()
export class ProductionTrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workOrders: WorkOrderService,
    private readonly cutting: CuttingCardService,
    private readonly processFollowUp: ProcessFollowUpService,
    private readonly packingLists: PackingListService,
    private readonly materials: YarnRequirementReportService,
    private readonly dyeing: DyeingFollowUpService,
    private readonly plans: ProductionPlanService,
  ) {}

  // ───────────────────────────── selection ─────────────────────────────

  private validate(f: TrackingFilters) {
    for (const [label, d] of [['From Order Date', f.orderDateFrom], ['To Order Date', f.orderDateTo], ['From Dispatch Date', f.deliveryDateFrom], ['To Dispatch Date', f.deliveryDateTo]] as const) {
      if (d && !(DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d)) throw new BadRequestException(`${label} is not a valid date`);
    }
    if (f.orderDateFrom && f.orderDateTo && f.orderDateFrom > f.orderDateTo) throw new BadRequestException('From Order Date must be on or before To Order Date');
    if (f.deliveryDateFrom && f.deliveryDateTo && f.deliveryDateFrom > f.deliveryDateTo) throw new BadRequestException('From Dispatch Date must be on or before To Dispatch Date');
  }

  /** The Work Orders matching the header filters (database-side), newest first, capped. */
  async selectOrders(f: TrackingFilters, ids?: number[]) {
    this.validate(f);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const like = (v: string) => `%${v.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const where: Prisma.Sql[] = [Prisma.sql`wo."CompanyId" = ${cid}`, Prisma.sql`COALESCE(wo."IsDeleted", 0) = 0`];
    if (ids) where.push(ids.length ? Prisma.sql`wo."RecId" IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`);
    if (f.orderDateFrom) where.push(Prisma.sql`to_char(wo."WorkOrderDate", 'YYYY-MM-DD') >= ${f.orderDateFrom}`);
    if (f.orderDateTo) where.push(Prisma.sql`to_char(wo."WorkOrderDate", 'YYYY-MM-DD') <= ${f.orderDateTo}`);
    if (f.deliveryDateFrom) where.push(Prisma.sql`to_char(wo."DeliveryDate", 'YYYY-MM-DD') >= ${f.deliveryDateFrom}`);
    if (f.deliveryDateTo) where.push(Prisma.sql`to_char(wo."DeliveryDate", 'YYYY-MM-DD') <= ${f.deliveryDateTo}`);
    if (f.customerId) where.push(Prisma.sql`wo."CurrentAccountId" = ${f.customerId}`);
    if (f.orderNo?.trim()) where.push(Prisma.sql`wo."WorkOrderNo" ILIKE ${like(f.orderNo)}`);
    if (f.style?.trim()) where.push(Prisma.sql`(sc."styleNumber" ILIKE ${like(f.style)} OR sc."title" ILIKE ${like(f.style)})`);
    if (f.search?.trim()) {
      const s = like(f.search);
      where.push(Prisma.sql`(wo."WorkOrderNo" ILIKE ${s} OR wo."CustomerOrderNo" ILIKE ${s} OR acc."CurrentAccountName" ILIKE ${s} OR acc."CurrentAccountCode" ILIKE ${s} OR sc."styleNumber" ILIKE ${s} OR sc."title" ILIKE ${s})`);
    }
    if (f.orderState === 'closed') where.push(Prisma.sql`COALESCE(wo."IsClosed", 0) <> 0`);
    if (f.orderState === 'open') where.push(Prisma.sql`COALESCE(wo."IsClosed", 0) = 0`);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT wo."RecId" as id, wo."WorkOrderNo" as "workOrderNo", to_char(wo."WorkOrderDate", 'YYYY-MM-DD') as "orderDate",
        to_char(wo."DeliveryDate", 'YYYY-MM-DD') as "deliveryDate", wo."CustomerOrderNo" as "customerOrderNo", wo."Quantity" as quantity,
        wo."IsClosed" as "isClosed", wo."CurrentAccountId" as "customerId", acc."CurrentAccountCode" as "customerCode", acc."CurrentAccountName" as "customerName",
        sc."styleNumber" as "styleCode", sc."title" as "styleName"
      FROM "MA_WorkOrder" wo
      LEFT JOIN "FI_Account" acc ON acc."RecId" = wo."CurrentAccountId"
      LEFT JOIN "StyleCard" sc ON sc.id = wo."StyleCardId" AND ${cardOfLegacyCompanySql('sc', 'wo."CompanyId"')}
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY wo."WorkOrderDate" DESC NULLS LAST, wo."RecId" DESC
      LIMIT ${PRODUCTION_TRACKING_MAX_ORDERS + 1}
    `).then(sanitizeRawRow);
    return { rows: (rows as any[]).slice(0, PRODUCTION_TRACKING_MAX_ORDERS), truncated: rows.length > PRODUCTION_TRACKING_MAX_ORDERS };
  }

  /**
   * The company's process master (shared rows + its own) — the Process stage columns — in production
   * sequence: the Code of the PLM Process Card linked to each process (ProcessCard.legacyProcessId, the
   * user's chosen sequence, 2026-12-09), numeric codes compared as numbers (010 after 08). Processes
   * without a linked Process Card follow, in their own code order.
   */
  async processMaster() {
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT p."RecId" as id, p."ProcessCode" as code, p."ProcessName" as name, pc.code as "cardCode"
      FROM "MA_Process" p
      LEFT JOIN LATERAL (
        SELECT c.code FROM "ProcessCard" c WHERE c."legacyProcessId" = p."RecId" AND c."isActive" = true
        ORDER BY CASE WHEN c.code ~ '^[0-9]+$' THEN c.code::numeric END NULLS LAST, c.code LIMIT 1
      ) pc ON true
      WHERE COALESCE(p."IsDeleted", 0) = 0 AND (p."CompanyId" IS NULL OR p."CompanyId" = ${cid})
      ORDER BY (pc.code IS NULL), CASE WHEN pc.code ~ '^[0-9]+$' THEN pc.code::numeric END NULLS LAST, pc.code COLLATE "C",
        p."ProcessCode" COLLATE "C" NULLS LAST, p."RecId"`).then(sanitizeRawRow);
    return (rows as any[]).map((r) => ({ id: Number(r.id), code: text(r.code), name: text(r.name) ?? `Process ${r.id}`, sequenceCode: text(r.cardCode) }));
  }

  /** First entry date and last receipt date per Work Order × Process (Order Manufacturing Entry, the same entries Process Follow-up counts). */
  private async processDates(ids: number[]) {
    const out = new Map<string, { first: string | null; lastIn: string | null }>();
    if (!ids.length) return out;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT it."WorkOrderId" as "workOrderId", p."ProcessId" as "processId",
        to_char(MIN(p."ProductionDate"), 'YYYY-MM-DD') as first, to_char(MAX(p."ProductionDate") FILTER (WHERE p."InOut" = 1), 'YYYY-MM-DD') as "lastIn"
      FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      WHERE it."WorkOrderId" IN (${Prisma.join(ids)}) AND p."IsDeleted" = 0 AND p."ProductionType" = ${PRODUCTION_TYPE_MANUFACTURING}
      GROUP BY 1, 2`);
    for (const r of rows) out.set(`${r.workOrderId}:${r.processId}`, { first: r.first ?? null, lastIn: r.lastIn ?? null });
    return out;
  }

  // ───────────────────────────── snapshots ─────────────────────────────

  private async snapshots(orders: any[], today: string): Promise<OrderSnapshot[]> {
    const master = await this.processMaster();
    const out: OrderSnapshot[] = [];
    for (let i = 0; i < orders.length; i += CHUNK) {
      const chunk = orders.slice(i, i + CHUNK);
      const ids = chunk.map((o) => Number(o.id));
      const warnings = new Map<number, string[]>();
      const warn = (id: number, m: string) => warnings.set(id, [...(warnings.get(id) ?? []), m]);
      const safe = async <T>(label: string, p: Promise<T>, fallback: T): Promise<T> => {
        try { return await p; } catch (e) { ids.forEach((id) => warn(id, `${label}: ${(e as Error).message}`)); return fallback; }
      };
      const [proc, dates, dye, yarn, fabric, plans] = await Promise.all([
        safe('Order Manufacturing Entry', this.processFollowUp.build({ workOrderIds: ids }), null as any),
        safe('Order Manufacturing Entry dates', this.processDates(ids), new Map()),
        safe('Outside Process receipts', this.dyeing.build({ workOrderIds: ids }), null as any),
        safe('Yarn requirement', this.materials.build({ workOrderIds: ids }, 'yarn', { calculateFromBom: true }), null as any),
        safe('Fabric requirement', this.materials.build({ workOrderIds: ids }, 'fabric', { calculateFromBom: true }), null as any),
        safe('Production Plan', this.plans.plansFor(ids), new Map<number, PlanRow[]>()),
      ]);
      if (proc?.truncated) ids.forEach((id) => warn(id, 'Order Manufacturing Entry: too many lines — some processes may be incomplete'));
      if (dye?.truncated) ids.forEach((id) => warn(id, 'Outside Process receipts: too many lines — some may be missing'));
      const perOrder = await mapLimit(ids, PER_ORDER_CONCURRENCY, async (id) => {
        const [matrix, packing] = await Promise.all([
          this.cutting.getColorMatrix(id).catch((e) => { warn(id, `Cutting Card: ${(e as Error).message}`); return null; }),
          this.packingLists.packedByList(id).catch((e) => { warn(id, `Packing Lists: ${(e as Error).message}`); return [] as Awaited<ReturnType<PackingListService['packedByList']>>; }),
        ]);
        return { matrix, packing };
      });

      // Process Follow-up lines per Work Order × Process (factories / colors / qualities added up).
      const procByKey = new Map<string, { sent: number; received: number; returned: number }>();
      for (const p of proc?.processes ?? []) {
        for (const l of p.lines as any[]) {
          const key = `${l.workOrderId}:${p.processId}`;
          const t = procByKey.get(key) ?? { sent: 0, received: 0, returned: 0 };
          t.sent += Number(l.sent) || 0; t.received += Number(l.received) || 0; t.returned += Number(l.returned) || 0;
          procByKey.set(key, t);
        }
      }
      // Outside process lines per Work Order × process × unit.
      const dyeByOrder = new Map<number, Map<string, { process: string; unit: string | null; sent: number; received: number; returned: number; first: string | null; last: string | null }>>();
      for (const s of dye?.subcontractors ?? []) for (const party of s.parties) for (const l of party.lines as any[]) {
        if (l.workOrderId == null) continue;
        const m = dyeByOrder.get(l.workOrderId) ?? new Map();
        const key = JSON.stringify([norm(l.process), l.unit ?? '']);
        const t = m.get(key) ?? { process: l.process ?? 'No process', unit: l.unit ?? null, sent: 0, received: 0, returned: 0, first: null, last: null };
        t.sent += l.sent; t.received += l.grossReceived; t.returned += l.returned;
        t.first = minDate(t.first, dayOf(l.receiptDate));
        if (l.grossReceived) t.last = maxDate(t.last, dayOf(l.receiptDate));
        m.set(key, t);
        dyeByOrder.set(l.workOrderId, m);
      }
      const materialFor = (report: any, id: number) => materialRowsWithBalances(report?.workOrders?.find((w: any) => w.workOrderId === id)?.rows ?? []);

      chunk.forEach((o, idx) => {
        const id = Number(o.id);
        const { matrix, packing } = perOrder[idx];
        const sum = (k: 'orderQty' | 'willBeCutQty' | 'cutQty') => r4((matrix?.colors ?? []).reduce((t: number, c: any) => t + (Number(c.total[k]) || 0), 0));
        const manufacturingQty = sum('orderQty');
        const headerQty = Number(o.quantity) || 0;
        const orderQty = manufacturingQty > 0 ? manufacturingQty : headerQty;
        const orderQtySource: OrderSnapshot['orderQtySource'] = manufacturingQty > 0 ? 'manufacturing' : headerQty > 0 ? 'header' : 'none';
        const planned = orderQty > 0 ? orderQty : null;
        const stages: Stage[] = [];

        // Yarn / Fabric — one stage per unit of the requirement (units never added).
        for (const [group, report] of [['yarn', yarn], ['fabric', fabric]] as const) {
          const rows = materialFor(report, id);
          const byUnit = totalsByUnit(rows.map((r) => ({ unit: r.unit, planned: r.required, completed: r.received ?? 0 })));
          for (const u of byUnit) {
            const label = group === 'yarn' ? 'Yarn' : 'Fabric';
            stages.push(makeStage({
              key: `${group}:${u.unit}`, group, name: `${label} (${u.unit === '—' ? 'no unit' : u.unit})`, unit: u.unit === '—' ? null : u.unit,
              plannedSource: 'requirement', planned: u.planned, completed: u.completed, plan: null, actualStart: null, actualEnd: null, today,
              note: 'Required = requirement; Completed = received',
            }));
          }
        }

        // Cutting (Cutting Card).
        if (matrix && (sum('willBeCutQty') > 0 || sum('cutQty') > 0)) {
          stages.push(makeStage({
            key: 'cutting', group: 'cutting', name: 'Cutting Card', unit: 'Pcs', plannedSource: 'will-be-cut',
            planned: sum('willBeCutQty'), completed: sum('cutQty'), plan: null, actualStart: null, actualEnd: null, today,
            extra: { orderQty: manufacturingQty, extraCuttingPercent: Number(matrix.extraCuttingPercent) || 0 },
          }));
        }

        // Processes of the master (always listed, so every order has the same columns).
        const planRows = (plans as Map<number, PlanRow[]>).get(id) ?? [];
        for (const p of master) {
          const t = procByKey.get(`${id}:${p.id}`) ?? { sent: 0, received: 0, returned: 0 };
          const d = (dates as Map<string, any>).get(`${id}:${p.id}`) ?? { first: null, lastIn: null };
          const plan = planRows.find((r) => r.processId === p.id) ?? null;
          const completed = r4(Math.max(0, t.received - t.returned));
          stages.push(makeStage({
            key: `process:${p.id}`, group: 'process', name: p.name, unit: 'Pcs',
            plannedSource: plan?.quantity != null ? 'plan' : planned != null ? 'order' : null,
            planned: plan?.quantity ?? planned, completed,
            plan: plan ? { start: plan.start, end: plan.end, quantity: plan.quantity } : null,
            actualStart: d.first, actualEnd: d.lastIn, today,
            extra: { sent: r4(t.sent), received: r4(t.received), returned: r4(t.returned) },
          }));
        }

        // Outside processes (only those with receipts).
        for (const t of (dyeByOrder.get(id) ?? new Map()).values()) {
          stages.push(makeStage({
            key: `outside:${norm(t.process)}:${t.unit ?? ''}`, group: 'outside', name: `${t.process} (outside${t.unit ? `, ${t.unit}` : ''})`, unit: t.unit,
            plannedSource: 'sent', planned: r4(t.sent), completed: r4(t.received), plan: null, actualStart: t.first, actualEnd: t.last, today,
            extra: { sent: r4(t.sent), received: r4(t.received), returned: r4(t.returned) },
          }));
        }

        // Packing / Dispatch (Packing Lists).
        const packedQty = r4(packing.reduce((s, l) => s + l.packedQty, 0));
        const shippedLists = packing.filter((l) => l.shipped);
        const shippedQty = r4(shippedLists.reduce((s, l) => s + l.packedQty, 0));
        const packFirst = packing.reduce<string | null>((m, l) => minDate(m, l.packagingDate), null);
        const packLast = packing.reduce<string | null>((m, l) => maxDate(m, l.packagingDate), null);
        const shipDate = (l: (typeof packing)[number]) => l.receiptDate ?? l.shipmentDate ?? l.packagingDate;
        stages.push(makeStage({
          key: 'packing', group: 'packing', name: 'Packing List', unit: 'Pcs', plannedSource: planned != null ? 'order' : null,
          planned, completed: packedQty, plan: null, actualStart: packFirst, actualEnd: packLast, today, extra: { lists: packing.length },
        }));
        stages.push(makeStage({
          key: 'dispatch', group: 'dispatch', name: 'Dispatch', unit: 'Pcs', plannedSource: planned != null ? 'order' : null,
          planned, completed: shippedQty, plan: o.deliveryDate ? { start: null, end: o.deliveryDate, quantity: null } : null,
          deadline: o.deliveryDate ?? null,
          actualStart: shippedLists.reduce<string | null>((m, l) => minDate(m, shipDate(l)), null),
          actualEnd: shippedLists.reduce<string | null>((m, l) => maxDate(m, shipDate(l)), null),
          today, extra: { dispatches: shippedLists.length },
        }));

        out.push({
          id, workOrderNo: text(o.workOrderNo), orderDate: o.orderDate ?? null, deliveryDate: o.deliveryDate ?? null,
          customerOrderNo: text(o.customerOrderNo),
          customer: { id: o.customerId == null ? null : Number(o.customerId), code: text(o.customerCode), name: text(o.customerName) },
          style: { code: text(o.styleCode), name: text(o.styleName) },
          closed: !!Number(o.isClosed ?? 0), orderQty, orderQtySource,
          stages, status: orderStatus(stages), completion: orderCompletion(stages), warnings: warnings.get(id) ?? [],
        });
      });
    }
    return out;
  }

  private async filtered(f: TrackingFilters, today: string) {
    const { rows, truncated } = await this.selectOrders(f);
    let snaps = await this.snapshots(rows, today);
    if (f.status) snaps = snaps.filter((s) => s.status === f.status);
    if (f.stage) snaps = snaps.filter((s) => s.stages.some((st) => st.key === f.stage && st.status !== 'no-data'));
    return { snaps, truncated };
  }

  /** Every matching order's snapshot (the Phase 2 reports build on exactly these). */
  async snapshotSet(f: TrackingFilters) {
    const today = localToday();
    const { snaps, truncated } = await this.filtered(f, today);
    return { today, truncated, snaps };
  }

  /** The snapshots of exactly these Work Orders (caller's company only; others are left out) — Production TNA's
   *  TNA vs Actual reads its actuals from these, so it always agrees with every Production Tracking page. */
  async snapshotsFor(workOrderIds: number[]) {
    const today = localToday();
    if (!workOrderIds.length) return { today, snaps: [] as OrderSnapshot[] };
    const { rows } = await this.selectOrders({}, workOrderIds);
    return { today, snaps: await this.snapshots(rows, today) };
  }

  /** Department-wise totals: each stage's planned / completed summed per unit across the orders (Kg with Kg, Pcs with Pcs). */
  departmentSummary(snaps: OrderSnapshot[]) {
    return this.columns(snaps).map((c) => {
      const items = snaps.map((s) => s.stages.find((st) => st.key === c.key)).filter((st): st is Stage => !!st && st.status !== 'no-data');
      const [t] = totalsByUnit(items.map((st) => ({ unit: st.unit, planned: st.planned, completed: st.completed })));
      return {
        key: c.key, name: c.name, group: c.group, unit: c.unit, orders: items.length,
        planned: t?.planned ?? 0, completed: t?.completed ?? 0,
        pending: r4(items.reduce((x, st) => x + (st.remaining ?? 0), 0)),
        percent: t && t.planned > 0 ? Math.round((t.completed / t.planned) * 10000) / 100 : null,
        delayed: items.filter((st) => st.status === 'delayed').length,
        attention: items.filter((st) => st.status === 'attention').length,
        completedOrders: items.filter((st) => st.status === 'completed').length,
      };
    });
  }

  /** Stage columns of a set of orders: every stage that appears, in production order. */
  private columns(snaps: OrderSnapshot[]) {
    const order: Stage['group'][] = ['yarn', 'fabric', 'cutting', 'process', 'outside', 'packing', 'dispatch'];
    const seen = new Map<string, { key: string; name: string; group: Stage['group']; unit: string | null; pos: number }>();
    for (const s of snaps) s.stages.forEach((st, i) => { if (!seen.has(st.key)) seen.set(st.key, { key: st.key, name: st.name, group: st.group, unit: st.unit, pos: i }); });
    return [...seen.values()].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.pos - b.pos).map(({ pos: _p, ...c }) => c);
  }

  // ───────────────────────────── endpoints ─────────────────────────────

  async list(f: TrackingFilters, opts: { page?: number; pageSize?: number; sort?: TrackingSort; dir?: 'asc' | 'desc' } = {}) {
    const today = localToday();
    const { snaps, truncated } = await this.filtered(f, today);
    const dir = opts.dir === 'asc' ? 1 : -1;
    const sortKey = opts.sort ?? 'orderDate';
    const val = (s: OrderSnapshot): string | number => {
      switch (sortKey) {
        case 'orderNo': return s.workOrderNo ?? '';
        case 'deliveryDate': return s.deliveryDate ?? '';
        case 'customer': return (s.customer.name ?? '').toLowerCase();
        case 'quantity': return s.orderQty;
        case 'completion': return s.completion ?? -1;
        case 'status': return STATUS_RANK[s.status];
        default: return s.orderDate ?? '';
      }
    };
    const sorted = [...snaps].sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || b.id - a.id; });
    const pageSize = Math.min(200, Math.max(1, Number(opts.pageSize) || 25));
    const total = sorted.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number(opts.page) || 1));
    return {
      generatedAt: new Date().toISOString(), today, truncated, total, page, pageSize, pages,
      columns: this.columns(snaps),
      rows: sorted.slice((page - 1) * pageSize, page * pageSize),
    };
  }

  /** Every matching order (no paging) — the exports. */
  async all(f: TrackingFilters) {
    const today = localToday();
    const { snaps, truncated } = await this.filtered(f, today);
    return { today, truncated, columns: this.columns(snaps), rows: snaps };
  }

  async overview(f: TrackingFilters) {
    const today = localToday();
    const { snaps, truncated } = await this.filtered(f, today);
    const count = (st: OrderStatus) => snaps.filter((s) => s.status === st).length;
    const stageOf = (s: OrderSnapshot, g: Stage['group']) => s.stages.find((x) => x.group === g);
    const pcs = (g: Stage['group']) => r4(snaps.reduce((t, s) => t + (stageOf(s, g)?.completed ?? 0), 0));
    const orderQty = r4(snaps.reduce((t, s) => t + s.orderQty, 0));
    const dispatched = pcs('dispatch');
    const completions = snaps.map((s) => s.completion).filter((c): c is number => c != null);
    const in7 = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
    const nearDeadline = snaps.filter((s) => s.status !== 'completed' && s.deliveryDate && s.deliveryDate >= today && s.deliveryDate <= in7);

    const departments = this.departmentSummary(snaps);
    const byCustomer = new Map<string, { customer: string; orders: number; quantity: number; dispatched: number }>();
    for (const s of snaps) {
      const k = s.customer.name ?? 'No customer';
      const c = byCustomer.get(k) ?? { customer: k, orders: 0, quantity: 0, dispatched: 0 };
      c.orders += 1; c.quantity = r4(c.quantity + s.orderQty); c.dispatched = r4(c.dispatched + (stageOf(s, 'dispatch')?.completed ?? 0));
      byCustomer.set(k, c);
    }
    const delayedOrders = snaps.filter((s) => s.status === 'delayed').map((s) => {
      const late = s.stages.filter((st) => st.status === 'delayed').sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0));
      return { id: s.id, workOrderNo: s.workOrderNo, customer: s.customer.name, deliveryDate: s.deliveryDate, stages: late.map((st) => st.name), maxDelayDays: late[0]?.delayDays ?? null };
    }).sort((a, b) => (b.maxDelayDays ?? 0) - (a.maxDelayDays ?? 0));
    const withTarget = snaps.filter((s) => s.deliveryDate && s.deliveryDate < today);
    const dispatchPerformance = {
      due: withTarget.length,
      onTime: withTarget.filter((s) => { const d = stageOf(s, 'dispatch'); return d?.status === 'completed' && !(d.delayDays && d.delayDays > 0); }).length,
      late: withTarget.filter((s) => { const d = stageOf(s, 'dispatch'); return d?.status === 'completed' && !!(d.delayDays && d.delayDays > 0); }).length,
      open: withTarget.filter((s) => stageOf(s, 'dispatch')?.status !== 'completed').length,
    };
    const materialTotals = (g: 'yarn' | 'fabric') => totalsByUnit(snaps.flatMap((s) => s.stages.filter((st) => st.group === g)).map((st) => ({ unit: st.unit, planned: st.planned, completed: st.completed })));

    return {
      generatedAt: new Date().toISOString(), today, truncated,
      kpis: {
        totalOrders: snaps.length,
        activeOrders: snaps.filter((s) => !s.closed && s.status !== 'completed').length,
        orderQty, orderQtyUnit: 'Pcs',
        completed: count('completed'), inProgress: count('in-progress'), pending: count('pending'), delayed: count('delayed'),
        cutQty: pcs('cutting'), packedQty: pcs('packing'),
        dispatchedQty: dispatched, pendingDispatchQty: r4(Math.max(0, orderQty - dispatched)),
        averageCompletion: completions.length ? Math.round((completions.reduce((a, b) => a + b, 0) / completions.length) * 100) / 100 : null,
        nearDeadline: nearDeadline.length,
        yarn: materialTotals('yarn'), fabric: materialTotals('fabric'),
      },
      departments,
      statusDistribution: (['completed', 'in-progress', 'pending', 'delayed'] as OrderStatus[]).map((s) => ({ status: s, orders: count(s) })),
      customers: [...byCustomer.values()].sort((a, b) => b.quantity - a.quantity),
      delayedOrders: delayedOrders.slice(0, 20),
      nearDeadlineOrders: nearDeadline.map((s) => ({ id: s.id, workOrderNo: s.workOrderNo, customer: s.customer.name, deliveryDate: s.deliveryDate, completion: s.completion })),
      dispatchPerformance,
    };
  }

  /** One order's full lifecycle (lazy-loaded by the expandable row). 404 for another company's order. */
  async detail(workOrderId: number) {
    await this.workOrders.assertOwned(workOrderId);
    const { rows } = await this.selectOrders({}, [workOrderId]);
    if (!rows.length) throw new NotFoundException('Work order not found');
    const [snap] = await this.snapshots(rows, localToday());
    return snap;
  }

  /** The transactions behind one stage of one order. */
  async stageTransactions(workOrderId: number, stageKey: string) {
    await this.workOrders.assertOwned(workOrderId);
    const [group, rest] = [stageKey.split(':')[0], stageKey.slice(stageKey.indexOf(':') + 1)];
    if (group === 'process') {
      const processId = Number(rest);
      if (!Number.isInteger(processId)) throw new BadRequestException('Unknown stage');
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT p."RecId" as id, to_char(p."ProductionDate", 'YYYY-MM-DD') as date, p."InOut" as "inOut", COALESCE(p."IsRepair", 0) as "isRepair",
          p."DocumentNo" as "documentNo", f."CurrentAccountName" as factory, q."QualityName" as quality, pv.qty, pv.color
        FROM "MA_WorkOrderProduction" p
        JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
        LEFT JOIN "FI_Account" f ON f."RecId" = p."CurrentAccountId"
        LEFT JOIN "MA_QualityType" q ON q."RecId" = p."ProductionSubType"
        JOIN LATERAL (
          SELECT SUM(v."Quantity") as qty, MIN(trim(split_part(iv."Explanation", '‖', 1))) as color
          FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
          WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0
        ) pv ON pv.qty IS NOT NULL
        WHERE it."WorkOrderId" = ${workOrderId} AND p."ProcessId" = ${processId} AND p."IsDeleted" = 0 AND p."ProductionType" = ${PRODUCTION_TYPE_MANUFACTURING}
        ORDER BY p."ProductionDate", p."RecId"`).then(sanitizeRawRow);
      return {
        kind: 'process',
        rows: (rows as any[]).map((r) => ({
          id: Number(r.id), date: r.date ?? null, documentNo: text(r.documentNo), factory: text(r.factory), color: text(r.color), quality: text(r.quality),
          movement: Number(r.inOut) === 1 ? (Number(r.isRepair) ? 'Received (Repair)' : 'Received') : Number(r.isRepair) ? 'Sent (Repair)' : 'Sent',
          quantity: r4(Number(r.qty) || 0),
        })),
      };
    }
    if (group === 'packing' || group === 'dispatch') {
      const lists = await this.packingLists.packedByList(workOrderId);
      return { kind: group, rows: (group === 'dispatch' ? lists.filter((l) => l.shipped) : lists) };
    }
    if (group === 'cutting') {
      const m = await this.cutting.getColorMatrix(workOrderId);
      return { kind: 'cutting', rows: (m.colors as any[]).map((c) => ({ color: c.color, orderQty: r4(c.total.orderQty), willBeCutQty: r4(c.total.willBeCutQty), cutQty: r4(c.total.cutQty) })) };
    }
    if (group === 'yarn' || group === 'fabric') {
      const r = await this.materials.build({ workOrderIds: [workOrderId] }, group as RequirementMaterial, { calculateFromBom: true });
      const unit = rest === '—' ? null : rest;
      return { kind: group, source: r.workOrders[0]?.source ?? null, rows: materialRowsWithBalances(r.workOrders[0]?.rows ?? []).filter((x) => (x.unit ?? null) === unit) };
    }
    if (group === 'outside') {
      const d = await this.dyeing.build({ workOrderIds: [workOrderId] });
      const lines = (d.subcontractors as any[]).flatMap((s) => s.parties.flatMap((p: any) => p.lines))
        .filter((l: any) => `${norm(l.process)}:${l.unit ?? ''}` === rest);
      return {
        kind: 'outside',
        rows: lines.map((l: any) => ({ receiptNo: l.receiptNo, date: l.receiptDate, subcontractor: l.subcontractorName, partyNo: l.partyNo, item: l.inventoryName, unit: l.unit, sent: l.sent, received: l.grossReceived, returned: l.returned })),
      };
    }
    throw new BadRequestException('Unknown stage');
  }

  /** Dispatch Tracking: every matching order's dispatch picture, with its partial dispatches. */
  async dispatch(f: TrackingFilters) {
    const today = localToday();
    const { snaps, truncated } = await this.filtered(f, today);
    const rows = await mapLimit(snaps, PER_ORDER_CONCURRENCY, async (s) => {
      const lists = await this.packingLists.packedByList(s.id).catch(() => [] as Awaited<ReturnType<PackingListService['packedByList']>>);
      const st = (g: Stage['group']) => s.stages.find((x) => x.group === g);
      const finishing = s.stages.filter((x) => x.group === 'process' && x.completed > 0).slice(-1)[0]; // the last process (master order) with work done
      const dispatched = st('dispatch')?.completed ?? 0;
      const deliveryStatus: StageStatus = st('dispatch')?.status ?? 'no-data';
      return {
        id: s.id, workOrderNo: s.workOrderNo, customer: s.customer.name, style: s.style.code ?? s.style.name, orderQty: s.orderQty,
        lastProcess: finishing ? { name: finishing.name, completed: finishing.completed } : null,
        packedQty: st('packing')?.completed ?? 0, dispatchedQty: dispatched, remainingQty: r4(Math.max(0, s.orderQty - dispatched)),
        deliveryDate: s.deliveryDate, deliveryStatus, delayDays: st('dispatch')?.delayDays ?? null,
        dispatches: lists.filter((l) => l.shipped).map((l) => ({ packingNo: l.packagingNo, reference: l.receiptNo, date: l.receiptDate ?? l.shipmentDate ?? l.packagingDate, quantity: l.packedQty })),
      };
    });
    return { generatedAt: new Date().toISOString(), today, truncated, rows };
  }
}
