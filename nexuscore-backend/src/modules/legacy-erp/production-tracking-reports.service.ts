import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeRawRow } from './raw-row.util';
import { ProcessFollowUpService, PRODUCTION_TYPE_MANUFACTURING } from './process-follow-up.service';
import { YarnRequirementReportService, RequirementMaterial } from './yarn-requirement-report.service';
import { DyeingFollowUpService } from './dyeing-follow-up.service';
import { materialRowsWithBalances } from './work-order-summary.service';
import { loadStockValuations } from './inventory-card.service';
import { applyUnitFactor } from './unit-conversion.util';
import { CHUNK, localToday, OrderSnapshot, ProductionTrackingService, TrackingFilters } from './production-tracking.service';
import { daysBetween, r4, Stage, totalsByUnit } from './production-tracking.calc';

const MATERIAL_LABEL: Record<RequirementMaterial, string> = { yarn: 'Yarn', fabric: 'Fabric', trim: 'Trim' };

// Production Tracking — Phase 2 reports (2026-12-09). READ ONLY; like Phase 1 they calculate no
// quantity of their own: every figure is an order snapshot's (ProductionTrackingService) or comes
// from the service the matching ERP screen uses. Every read is scoped to the caller's legacy company.
//
//   Department-wise   each stage (Yarn / Fabric per unit, Cutting Card, every MA_Process, outside
//                     processes, Packing List, Dispatch) summed per unit across the orders, with the
//                     orders of one department and — for a Process — its factories (Order Manufacturing
//                     Entry lines, ProcessFollowUpService) / for an outside process its subcontractors.
//   Materials         Yarn / Fabric / Trim requirement per order × material (YarnRequirementReportService, as the
//                     Order Summary): Required, Purchase Ordered, Received; To Receive = Required − Received,
//                     Not Ordered = Required − Ordered (never below 0). Availability: Received ≥ Required →
//                     Available; Ordered ≥ Required → On Order; else Short.
//   Daily             per day × Process, Order Manufacturing Entry (same entries as Process Follow-up):
//                     Sent, Received, Repair Sent; Completed = Received − Repair Sent (the stage rule).
//                     Plan side: a Production Plan quantity is DUE on its Planned End (nothing is spread
//                     over days — the plan only says what is due by when); the chart compares cumulative
//                     Completed with cumulative Due.
//   Delayed & Pending every order not completed that has an issue: a stage past its planned end, Dispatch
//                     past its target, a stage whose planned start passed with nothing done, a Dispatch
//                     Target within 7 days, nothing started at all, or no Dispatch Target.

export const DAILY_MAX_DAYS = 92;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day (2026-02-30 is not: Date would roll it into March). */
const validDay = (d: string) => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const pos = (n: number) => r4(Math.max(0, n));

export type MaterialAvailability = 'available' | 'on-order' | 'short';
export type IssueKind = 'stage-delayed' | 'dispatch-overdue' | 'not-started' | 'near-deadline' | 'nothing-started' | 'no-target';
export const ISSUE_KINDS: IssueKind[] = ['stage-delayed', 'dispatch-overdue', 'not-started', 'near-deadline', 'nothing-started', 'no-target'];

const orderInfo = (s: OrderSnapshot) => ({
  id: s.id, workOrderNo: s.workOrderNo, customer: s.customer.name, style: s.style.code ?? s.style.name,
  orderDate: s.orderDate, deliveryDate: s.deliveryDate, orderQty: s.orderQty, status: s.status, completion: s.completion,
});

@Injectable()
export class ProductionTrackingReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tracking: ProductionTrackingService,
    private readonly processFollowUp: ProcessFollowUpService,
    private readonly materialReport: YarnRequirementReportService,
    private readonly dyeing: DyeingFollowUpService,
  ) {}

  // ───────────────────────────── Department-wise ─────────────────────────────

  async departments(f: TrackingFilters, key?: string) {
    const { today, truncated, snaps } = await this.tracking.snapshotSet(f);
    const departments = this.tracking.departmentSummary(snaps);
    const selected = departments.find((d) => d.key === key) ?? departments.find((d) => d.orders > 0) ?? null;
    if (!selected) return { generatedAt: new Date().toISOString(), today, truncated, departments, selected: null };

    const orders = snaps
      .map((s) => ({ s, st: s.stages.find((x) => x.key === selected.key) }))
      .filter((x): x is { s: OrderSnapshot; st: Stage } => !!x.st && x.st.status !== 'no-data')
      .map(({ s, st }) => ({
        ...orderInfo(s), stage: {
          planned: st.planned, completed: st.completed, remaining: st.remaining, percent: st.percent, status: st.status, delayDays: st.delayDays,
          planStart: st.plan?.start ?? null, planEnd: st.plan?.end ?? null, actualStart: st.actualStart, actualEnd: st.actualEnd, extra: st.extra ?? null,
        },
      }))
      .sort((a, b) => (b.stage.delayDays ?? -1) - (a.stage.delayDays ?? -1) || (a.stage.percent ?? 0) - (b.stage.percent ?? 0));

    // Who did the work: factories of a Process (Order Manufacturing Entry), subcontractors of an outside process.
    let workers: { name: string; orders: number; sent: number; received: number; returned: number; completed: number }[] = [];
    const ids = orders.map((o) => o.id);
    if (selected.group === 'process' && ids.length) {
      const processId = Number(selected.key.split(':')[1]);
      const acc = new Map<string, { name: string; orders: Set<number>; sent: number; received: number; returned: number }>();
      for (let i = 0; i < ids.length; i += CHUNK) {
        const r = await this.processFollowUp.build({ workOrderIds: ids.slice(i, i + CHUNK), processIds: [processId] });
        for (const p of r.processes) for (const l of p.lines as any[]) {
          const name = l.factory ?? 'No factory';
          const t = acc.get(name) ?? { name, orders: new Set<number>(), sent: 0, received: 0, returned: 0 };
          t.orders.add(l.workOrderId); t.sent += Number(l.sent) || 0; t.received += Number(l.received) || 0; t.returned += Number(l.returned) || 0;
          acc.set(name, t);
        }
      }
      workers = [...acc.values()].map((t) => ({ name: t.name, orders: t.orders.size, sent: r4(t.sent), received: r4(t.received), returned: r4(t.returned), completed: pos(t.received - t.returned) }));
    } else if (selected.group === 'outside' && ids.length) {
      const [, procNorm, unit] = selected.key.split(':');
      const acc = new Map<string, { name: string; orders: Set<number>; sent: number; received: number; returned: number }>();
      for (let i = 0; i < ids.length; i += CHUNK) {
        const r = await this.dyeing.build({ workOrderIds: ids.slice(i, i + CHUNK) });
        for (const s of r.subcontractors as any[]) for (const party of s.parties) for (const l of party.lines as any[]) {
          if (String(l.process ?? '').trim().toLowerCase() !== procNorm || (l.unit ?? '') !== unit || l.workOrderId == null) continue;
          const name = l.subcontractorName ?? 'No subcontractor';
          const t = acc.get(name) ?? { name, orders: new Set<number>(), sent: 0, received: 0, returned: 0 };
          t.orders.add(l.workOrderId); t.sent += l.sent; t.received += l.grossReceived; t.returned += l.returned;
          acc.set(name, t);
        }
      }
      workers = [...acc.values()].map((t) => ({ name: t.name, orders: t.orders.size, sent: r4(t.sent), received: r4(t.received), returned: r4(t.returned), completed: r4(t.received) }));
    }
    workers.sort((a, b) => b.completed - a.completed || a.name.localeCompare(b.name));
    return {
      generatedAt: new Date().toISOString(), today, truncated, departments,
      selected: { ...selected, orders, workers, workersKind: selected.group === 'process' ? 'factory' : selected.group === 'outside' ? 'subcontractor' : null },
    };
  }

  // ───────────────────────────── Materials ─────────────────────────────

  async materials(f: TrackingFilters, kind: RequirementMaterial | 'all' = 'all') {
    // Status / Department filters are on the computed snapshot; the others are plain Work Order filters.
    const useSnaps = !!(f.status || f.stage);
    const { today, truncated, orders } = useSnaps
      ? await this.tracking.snapshotSet(f).then((r) => ({ today: r.today, truncated: r.truncated, orders: r.snaps.map(orderInfo) }))
      : await this.tracking.selectOrders(f).then((r) => ({
        today: localToday(), truncated: r.truncated,
        orders: r.rows.map((o: any) => ({ id: Number(o.id), workOrderNo: text(o.workOrderNo), customer: text(o.customerName), style: text(o.styleCode) ?? text(o.styleName), orderDate: o.orderDate ?? null, deliveryDate: o.deliveryDate ?? null })),
      }));
    const byId = new Map(orders.map((o: any) => [o.id, o]));
    const kinds: RequirementMaterial[] = kind === 'all' ? ['yarn', 'fabric', 'trim'] : [kind];
    const lines: any[] = [];
    const warnings: string[] = [];
    const ids = orders.map((o: any) => o.id as number);
    for (const material of kinds) {
      for (let i = 0; i < ids.length; i += CHUNK) {
        let report: any;
        try { report = await this.materialReport.build({ workOrderIds: ids.slice(i, i + CHUNK) }, material, { calculateFromBom: true }); }
        catch (e) { warnings.push(`${MATERIAL_LABEL[material]} requirement: ${(e as Error).message}`); continue; }
        for (const wo of report.workOrders as any[]) {
          const o = byId.get(wo.workOrderId);
          if (!o) continue;
          // One line per material item and unit of the order (its colour rows added up; procurement is on the item's first row).
          const items = new Map<string, any>();
          const rawRows: any[] = wo.rows ?? [];
          materialRowsWithBalances(rawRows).forEach((r, idx) => {
            const k = JSON.stringify([r.code ?? r.name ?? '', r.unit ?? '']);
            const t = items.get(k) ?? { inventoryId: rawRows[idx]?.inventoryId ?? null, code: r.code, name: r.name, unit: r.unit, colors: new Set<string>(), required: 0, ordered: 0, received: 0, hasProcurement: false };
            t.required += r.required;
            if (r.ordered != null) { t.ordered += r.ordered; t.hasProcurement = true; }
            if (r.received != null) { t.received += r.received; t.hasProcurement = true; }
            const color = r.materialColor ?? r.productionColor;
            if (color) t.colors.add(String(color));
            items.set(k, t);
          });
          for (const t of items.values()) {
            const required = r4(t.required), ordered = r4(t.ordered), received = r4(t.received);
            if (required <= 0 && ordered <= 0 && received <= 0) continue;
            const availability: MaterialAvailability = received >= required ? 'available' : ordered >= required ? 'on-order' : 'short';
            lines.push({
              workOrderId: o.id, workOrderNo: o.workOrderNo, customer: o.customer, style: o.style, deliveryDate: o.deliveryDate,
              material, inventoryId: t.inventoryId != null ? Number(t.inventoryId) : null, code: t.code, name: t.name, unit: t.unit, colors: [...t.colors].join(', ') || null, source: wo.source ?? null,
              required, ordered, received, toReceive: pos(required - received), notOrdered: pos(required - ordered), onOrder: pos(ordered - received),
              availability,
            });
          }
        }
      }
    }
    await this.attachStock(lines);
    // Per material item across the orders (same item and unit only).
    const byItem = new Map<string, any>();
    for (const l of lines) {
      const k = JSON.stringify([l.material, l.code ?? l.name ?? '', l.unit ?? '']);
      const t = byItem.get(k) ?? { material: l.material, code: l.code, name: l.name, unit: l.unit, stock: l.stock, stockUnit: l.stockUnit, orders: 0, required: 0, ordered: 0, received: 0, toReceive: 0, notOrdered: 0, short: 0 };
      t.orders += 1; t.required += l.required; t.ordered += l.ordered; t.received += l.received; t.toReceive += l.toReceive; t.notOrdered += l.notOrdered;
      if (l.availability === 'short') t.short += 1;
      byItem.set(k, t);
    }
    const items = [...byItem.values()].map((t) => ({ ...t, required: r4(t.required), ordered: r4(t.ordered), received: r4(t.received), toReceive: r4(t.toReceive), notOrdered: r4(t.notOrdered) }))
      .sort((a, b) => b.notOrdered - a.notOrdered || b.toReceive - a.toReceive);
    const totals = (m: RequirementMaterial) => totalsByUnit(lines.filter((l) => l.material === m).map((l) => ({ unit: l.unit, planned: l.required, completed: l.received })))
      .map((t) => ({
        unit: t.unit, required: t.planned, received: t.completed,
        ordered: r4(lines.filter((l) => l.material === m && (l.unit ?? '—') === t.unit).reduce((s, l) => s + l.ordered, 0)),
        notOrdered: r4(lines.filter((l) => l.material === m && (l.unit ?? '—') === t.unit).reduce((s, l) => s + l.notOrdered, 0)),
      }));
    const count = (a: MaterialAvailability) => lines.filter((l) => l.availability === a).length;
    lines.sort((a, b) => (a.availability === b.availability ? 0 : a.availability === 'short' ? -1 : b.availability === 'short' ? 1 : a.availability === 'on-order' ? -1 : 1)
      || String(a.deliveryDate ?? '9999').localeCompare(String(b.deliveryDate ?? '9999')) || String(a.workOrderNo).localeCompare(String(b.workOrderNo)));
    return {
      generatedAt: new Date().toISOString(), today, truncated, warnings,
      summary: { orders: new Set(lines.map((l) => l.workOrderId)).size, lines: lines.length, available: count('available'), onOrder: count('on-order'), short: count('short'), yarn: totals('yarn'), fabric: totals('fabric'), trim: totals('trim') },
      items, lines,
    };
  }

  /**
   * Available Stock per line: the item's Stock on Hand — the Inventory Card's own figure
   * (loadStockValuations: approved receipts of the current company, IN minus OUT, in the Base Unit),
   * i.e. the whole warehouse stock of the item, not reserved for the order. Shown in the line's own
   * unit through the item's unit tab (UnitFactor / UnitDivisor); a unit the item has no conversion
   * for keeps the Base Unit figure, with stockUnit naming it. No item id → null.
   */
  private async attachStock(lines: any[]) {
    const ids = [...new Set(lines.map((l) => l.inventoryId).filter((v): v is number => Number.isInteger(v) && v > 0))];
    const stock = ids.length ? await loadStockValuations(this.prisma, ids) : new Map<number, any>();
    const conv = new Map<string, { factor: number; divisor: number }>();
    if (ids.length) {
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT iuis."InventoryId" AS "id", usi."UnitName" AS "unit", iuis."UnitFactor" AS "factor", iuis."UnitDivisor" AS "divisor"
        FROM "IM_ItemUnitItemSize" iuis
        JOIN "MD_UnitSetItem" usi ON usi."RecId" = iuis."UnitItemId"
        WHERE iuis."IsDeleted" = 0 AND iuis."InventoryId" IN (${Prisma.join(ids)})`);
      for (const r of rows) {
        const key = `${Number(r.id)}:${String(r.unit ?? '').trim().toLowerCase()}`;
        if (!conv.has(key) && Number(r.factor) && Number(r.divisor)) conv.set(key, { factor: Number(r.factor), divisor: Number(r.divisor) });
      }
    }
    for (const l of lines) {
      const s = l.inventoryId != null ? stock.get(l.inventoryId) : undefined;
      if (!s) { l.stock = null; l.stockUnit = null; continue; }
      const lineUnit = String(l.unit ?? '').trim().toLowerCase();
      const baseUnit = String(s.stockUnit ?? '').trim().toLowerCase();
      const c = conv.get(`${l.inventoryId}:${lineUnit}`);
      if (lineUnit && lineUnit === baseUnit) { l.stock = r4(s.stockOnHand); l.stockUnit = l.unit; }
      else if (lineUnit && c) { l.stock = r4(applyUnitFactor(s.stockOnHand, c.factor, c.divisor)); l.stockUnit = l.unit; }
      else { l.stock = r4(s.stockOnHand); l.stockUnit = s.stockUnit ?? null; }
    }
  }

  // ───────────────────────────── Daily Plan vs Actual ─────────────────────────────

  async daily(f: TrackingFilters, range: { from?: string; to?: string; processId?: number }) {
    const { today, truncated, snaps } = await this.tracking.snapshotSet(f);
    const to = range.to ?? today;
    const from = range.from ?? addDays(to, -29);
    for (const [label, d] of [['From Date', from], ['To Date', to]] as const) {
      if (!validDay(d)) throw new BadRequestException(`${label} is not a valid date`);
    }
    if (from > to) throw new BadRequestException('From Date must be on or before To Date');
    if (daysBetween(from, to) + 1 > DAILY_MAX_DAYS) throw new BadRequestException(`Choose at most ${DAILY_MAX_DAYS} days`);
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);

    const master = await this.tracking.processMaster();
    const ids = snaps.map((s) => s.id);
    // Actual: Order Manufacturing Entries of the selected orders, per day × process (up to To Date; earlier days are the opening).
    const raw = ids.length ? await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT to_char(p."ProductionDate", 'YYYY-MM-DD') as day, p."ProcessId" as "processId", p."InOut" as "inOut", COALESCE(p."IsRepair", 0) as "isRepair", SUM(v."Quantity") as qty
      FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrderProductionVariant" v ON v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0
      WHERE it."WorkOrderId" IN (${Prisma.join(ids)}) AND p."IsDeleted" = 0 AND p."ProductionType" = ${PRODUCTION_TYPE_MANUFACTURING}
        AND to_char(p."ProductionDate", 'YYYY-MM-DD') <= ${to}
      GROUP BY 1, 2, 3, 4`).then(sanitizeRawRow) : [];

    type Cell = { sent: number; received: number; repairSent: number; completed: number; due: number };
    const empty = (): Cell => ({ sent: 0, received: 0, repairSent: 0, completed: 0, due: 0 });
    const perProcess = new Map<number, { opening: Cell; byDay: Map<string, Cell> }>();
    const slot = (pid: number) => { let p = perProcess.get(pid); if (!p) { p = { opening: empty(), byDay: new Map() }; perProcess.set(pid, p); } return p; };
    for (const r of raw as any[]) {
      if (r.processId == null || !r.day) continue;
      const p = slot(Number(r.processId));
      const c = r.day < from ? p.opening : (p.byDay.get(r.day) ?? p.byDay.set(r.day, empty()).get(r.day)!);
      const q = Number(r.qty) || 0;
      const inOut = Number(r.inOut), repair = Number(r.isRepair) === 1;
      if (inOut === 1) c.received += q;
      else if (inOut === 2 && repair) c.repairSent += q;
      else if (inOut === 2) c.sent += q;
    }
    // Plan: each order's Production Plan per Process (the snapshot's process stage) is due on its Planned End.
    const plans: any[] = [];
    for (const s of snaps) for (const st of s.stages) {
      if (st.group !== 'process' || !st.plan) continue;
      const pid = Number(st.key.split(':')[1]);
      plans.push({
        workOrderId: s.id, workOrderNo: s.workOrderNo, customer: s.customer.name, processId: pid, process: st.name,
        planStart: st.plan.start, planEnd: st.plan.end, planned: st.planned, plannedFromOrder: st.plan.quantity == null,
        completed: st.completed, remaining: st.remaining, percent: st.percent, status: st.status, delayDays: st.delayDays,
      });
      if (st.plan.end && st.planned != null) {
        const p = slot(pid);
        const c = st.plan.end < from ? p.opening : st.plan.end <= to ? (p.byDay.get(st.plan.end) ?? p.byDay.set(st.plan.end, empty()).get(st.plan.end)!) : null;
        if (c) c.due += st.planned;
      }
    }
    plans.sort((a, b) => String(a.planEnd ?? '9999').localeCompare(String(b.planEnd ?? '9999')) || String(a.workOrderNo).localeCompare(String(b.workOrderNo)));

    const processes = master
      // Every process of the master is listed (the user asked for all of them); hasEntries says whether any entry or plan exists.
      .map((m) => {
        const p = perProcess.get(m.id) ?? { opening: empty(), byDay: new Map<string, Cell>() };
        p.opening.completed = r4(p.opening.received - p.opening.repairSent);
        let cumCompleted = p.opening.completed, cumDue = r4(p.opening.due);
        const series = days.map((d) => {
          const c = p.byDay.get(d) ?? empty();
          const completed = r4(c.received - c.repairSent);
          cumCompleted = r4(cumCompleted + completed); cumDue = r4(cumDue + c.due);
          return { date: d, sent: r4(c.sent), received: r4(c.received), repairSent: r4(c.repairSent), completed, due: r4(c.due), cumCompleted, cumDue };
        });
        const sum = (k: 'sent' | 'received' | 'repairSent' | 'completed' | 'due') => r4(series.reduce((t, x) => t + x[k], 0));
        return {
          id: m.id, code: m.code, name: m.name, unit: 'Pcs', hasEntries: perProcess.has(m.id),
          opening: { completed: p.opening.completed, due: r4(p.opening.due) },
          totals: { sent: sum('sent'), received: sum('received'), repairSent: sum('repairSent'), completed: sum('completed'), due: sum('due') },
          closing: { cumCompleted, cumDue, gap: r4(cumCompleted - cumDue) },
          series,
        };
      });
    return { generatedAt: new Date().toISOString(), today, truncated, from, to, days, processes, plans, orders: snaps.length };
  }

  // ───────────────────────────── Delayed & Pending ─────────────────────────────

  async delayed(f: TrackingFilters, issue?: IssueKind) {
    const { today, truncated, snaps } = await this.tracking.snapshotSet(f);
    const in7 = addDays(today, 7);
    const rows = snaps.filter((s) => s.status !== 'completed').map((s) => {
      const issues: { kind: IssueKind; stage: string | null; stageKey: string | null; delayDays: number | null; planStart: string | null; planEnd: string | null; remaining: number | null; unit: string | null; percent: number | null }[] = [];
      const add = (kind: IssueKind, st: Stage | null) => issues.push({
        kind, stage: st?.name ?? null, stageKey: st?.key ?? null, delayDays: st?.delayDays ?? null, planStart: st?.plan?.start ?? null,
        planEnd: st?.plan?.end ?? null, remaining: st?.remaining ?? null, unit: st?.unit ?? null, percent: st?.percent ?? null,
      });
      for (const st of s.stages) {
        if (st.status === 'delayed') add(st.group === 'dispatch' ? 'dispatch-overdue' : 'stage-delayed', st);
        else if (st.status === 'attention') add('not-started', st);
      }
      const dispatch = s.stages.find((x) => x.group === 'dispatch');
      if (s.deliveryDate && s.deliveryDate >= today && s.deliveryDate <= in7 && dispatch?.status !== 'completed') add('near-deadline', dispatch ?? null);
      if (!s.stages.some((x) => x.completed > 0)) add('nothing-started', null);
      if (!s.deliveryDate) add('no-target', null);
      const worked = s.stages.filter((x) => x.completed > 0);
      return {
        ...orderInfo(s), dispatched: dispatch?.completed ?? 0,
        daysToDelivery: s.deliveryDate ? daysBetween(today, s.deliveryDate) : null,
        currentStage: worked.length ? worked[worked.length - 1].name : null,
        maxDelayDays: issues.reduce<number | null>((m, i) => (i.delayDays != null && (m == null || i.delayDays > m) ? i.delayDays : m), null),
        issues,
      };
    }).filter((r) => r.issues.length > 0);
    const counts = Object.fromEntries(ISSUE_KINDS.map((k) => [k, rows.filter((r) => r.issues.some((i) => i.kind === k)).length])) as Record<IssueKind, number>;
    const shown = (issue ? rows.filter((r) => r.issues.some((i) => i.kind === issue)) : rows)
      .sort((a, b) => (b.maxDelayDays ?? -1) - (a.maxDelayDays ?? -1) || (a.daysToDelivery ?? 1e9) - (b.daysToDelivery ?? 1e9) || String(a.workOrderNo).localeCompare(String(b.workOrderNo)));
    return { generatedAt: new Date().toISOString(), today, truncated, total: rows.length, counts, rows: shown };
  }
}
