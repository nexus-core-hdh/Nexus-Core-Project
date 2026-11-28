// Work Order — Order Summary (Work Orders list → right-click / ⋮ → Order Summary). READ ONLY: one
// Work Order's production, shipment, material and subcontracting picture, laid out by the Report
// Builder's "work-order-summary" document source (reports/work-order-summary.report.ts) like the
// reference legacy "Order Summary". It calculates nothing of its own — every figure comes from the
// service the matching screen / report already uses, so the summary always agrees with them:
//
//   Header            FabricPlanningService.resolveHeaders      (Order No, Style, Customer, Quantity, Delivery)
//   Production/color  CuttingCardService.getColorMatrix         (Order = Manufacturing Quantities, Will Be Cut
//                                                                = its Extra Cutting %, Cut = saved Cutting Entries)
//   Manufacturing     ProcessFollowUpService.build              (Order Manufacturing Entry: Sent / Received /
//                                                                Return / Balance per Process and Color, its rules)
//   Shipment          PackingListService.shippedByColor         (packed totals of the SHIPPED Packing Lists)
//   Yarn/Fabric/Trim  YarnRequirementReportService.build        (Required = saved requirements, else the
//                                                                Requirements screen's live calculation; Order =
//                                                                Purchase Order lines; Received = receipts — kept
//                                                                once per material, never repeated per row)
//   Subcontracting    DyeingFollowUpService.build + dyeingTotals (Outside Process Sent / Received / Return),
//                     listing EVERY active process of the master (LegacyMasterLookupService 'subcontract-type'),
//                     with zeros when the Work Order has no receipts for it
//
// The few figures no existing screen defines follow the reference report, and say so where shown:
//   Cutting Balance   = Will Be Cut − Cut                 (reference: 2102 − 2120 = −18)
//   Shipment Balance  = Order − Shipment                  (packing-list.calc.ts orderMinusShipment)
//   Shipment %        = Shipment ÷ Order × 100            (reference: 2090 ÷ 2000 = 104.5)
//   Order Balance     = Order − Received                  (reference: 2200 − 0 = 2200; 0 − 26.40 = −26.40)
//   Material Balance  = Required − Received               (reference: 3603.18 − 26.40 = 3576.78)
//   Subcontract Bal.  = Sent − Received − Return          (dyeingTotals' Kalan; reference: 0 − 993.30 = −993.30)
// Not available in this ERP, so not shown: the reference's "P.Required" (no production-required
// quantity is stored or calculated anywhere).
import { Injectable } from '@nestjs/common';
import { WorkOrderService } from './work-order.service';
import { CuttingCardService } from './cutting-card.service';
import { ProcessFollowUpService } from './process-follow-up.service';
import { PackingListService } from './packing-list.service';
import { YarnRequirementReportService, RequirementMaterial } from './yarn-requirement-report.service';
import { DyeingFollowUpService, dyeingTotals } from './dyeing-follow-up.service';
import { FabricPlanningService } from './fabric-planning.service';
import { FabricYarnRequirementsService } from './fabric-yarn-requirements.service';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';

const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** Shipment ÷ Order × 100 (2 decimals); null when there is no Order quantity to divide by. */
export function shipmentPercent(order: number, shipped: number): number | null {
  return order ? r2((shipped / order) * 100) : null;
}

/** The requirement rows of one material with their balances. Order / Received are the ERP's per-material
 *  figures (on the material's first row only — YarnRequirementReportService), so the balances are too:
 *  Order Balance = Order − Received; Balance = the material's total Required (all its rows) − Received. */
export function materialRowsWithBalances(rows: any[]) {
  const itemKey = (r: any) => (r.inventoryId != null ? String(r.inventoryId) : `name:${r.name}`);
  const requiredByItem = new Map<string, number>();
  for (const r of rows) requiredByItem.set(itemKey(r), r4((requiredByItem.get(itemKey(r)) ?? 0) + (Number(r.requirement) || 0)));
  return rows.map((r) => {
    const first = r.purchaseOrdered != null; // the row the material's procurement figures are printed on
    const received = first ? Number(r.received) || 0 : null;
    return {
      code: r.code ?? null, name: r.name ?? null, process: r.process ?? null, variant1: r.variant1 ?? null,
      productionColor: r.productionColor ?? null, materialColor: r.materialColor ?? null, unit: r.unit ?? null,
      required: r4(Number(r.requirement) || 0),
      ordered: first ? r4(Number(r.purchaseOrdered) || 0) : null,
      received,
      orderBalance: first ? r4((Number(r.purchaseOrdered) || 0) - (received ?? 0)) : null,
      balance: first ? r4((requiredByItem.get(itemKey(r)) ?? 0) - (received ?? 0)) : null,
    };
  });
}

@Injectable()
export class WorkOrderSummaryService {
  constructor(
    private readonly workOrders: WorkOrderService,
    private readonly cutting: CuttingCardService,
    private readonly processFollowUp: ProcessFollowUpService,
    private readonly packingLists: PackingListService,
    private readonly materials: YarnRequirementReportService,
    private readonly dyeing: DyeingFollowUpService,
    private readonly planning: FabricPlanningService,
    private readonly requirements: FabricYarnRequirementsService,
    // The subcontract process master (its 'subcontract-type' entry — the same read as the master's
    // own management grid, uncapped), so every active process is listed.
    private readonly masterLookup: LegacyMasterLookupService,
  ) {}

  async build(workOrderId: number) {
    // Company isolation: 404 for a Work Order of another company (or a deleted / unknown one).
    await this.workOrders.assertOwned(workOrderId);
    const [headers, matrix, process, shipped, subcontract, ...materials] = await Promise.all([
      this.planning.resolveHeaders([workOrderId]),
      this.cutting.getColorMatrix(workOrderId),
      this.processFollowUp.build({ workOrderIds: [workOrderId] }),
      this.packingLists.shippedByColor(workOrderId),
      this.dyeing.build({ workOrderIds: [workOrderId] }),
      ...(['yarn', 'fabric', 'trim'] as RequirementMaterial[]).map((m) => this.materialSection(workOrderId, m)),
    ]);
    const h: any = headers.get(workOrderId) ?? {};

    // ── Production per color (Cutting) ──
    const colors = (matrix.colors as any[]).map((c) => ({
      color: c.color,
      orderQty: r4(c.total.orderQty), willBeCutQty: r4(c.total.willBeCutQty), cutQty: r4(c.total.cutQty),
      balance: r4(c.total.willBeCutQty - c.total.cutQty),
    }));
    const sum = (list: any[], k: string) => r4(list.reduce((t, x) => t + (Number(x[k]) || 0), 0));
    const productionTotal = { orderQty: sum(colors, 'orderQty'), willBeCutQty: sum(colors, 'willBeCutQty'), cutQty: sum(colors, 'cutQty'), balance: sum(colors, 'balance') };

    // ── Manufacturing (Order Manufacturing Entry) — per Process, per Color (factories added together;
    //    each line's Balance is Process Follow-up's own, so the sums use the same rule line by line) ──
    const manufacturing = (process.processes as any[]).filter((p) => p.lines.length).map((p) => {
      const byColor = new Map<string, any>();
      for (const l of p.lines) {
        const key = norm(l.color);
        const g = byColor.get(key) ?? { color: l.color ?? null, sent: 0, received: 0, returned: 0, balance: 0 };
        g.sent = r4(g.sent + l.sent); g.received = r4(g.received + l.received); g.returned = r4(g.returned + l.returned); g.balance = r4(g.balance + l.balance);
        byColor.set(key, g);
      }
      return {
        process: p.name ?? p.code ?? 'Process',
        colors: [...byColor.values()],
        total: { sent: p.totals.sent ?? 0, received: p.totals.received ?? 0, returned: p.totals.returned ?? 0, balance: p.totals.balance ?? 0 },
      };
    });

    // ── Shipment (shipped Packing Lists), per the Work Order's colors; a shipped color no longer on
    //    the Work Order is still listed (never dropped) ──
    const shipmentColors = colors.map((c) => {
      const s = r4(shipped.byColor.get(norm(c.color)) ?? 0);
      return { color: c.color, orderQty: c.orderQty, shippedQty: s, balance: r4(c.orderQty - s), shipmentPct: shipmentPercent(c.orderQty, s) };
    });
    for (const [key, qty] of shipped.byColor) {
      if (!colors.some((c) => norm(c.color) === key)) shipmentColors.push({ color: shipped.labels.get(key) ?? key, orderQty: 0, shippedQty: r4(qty), balance: r4(-qty), shipmentPct: null });
    }
    const shipTotalOrder = sum(shipmentColors, 'orderQty');
    const shipTotalShipped = sum(shipmentColors, 'shippedQty');
    const shipmentTotal = { orderQty: shipTotalOrder, shippedQty: shipTotalShipped, balance: r4(shipTotalOrder - shipTotalShipped), shipmentPct: shipmentPercent(shipTotalOrder, shipTotalShipped) };

    // ── Subcontracting (Outside Process receipts) — per Process and unit (units are never added) ──
    const subLines = (subcontract.subcontractors as any[]).flatMap((s) => s.parties.flatMap((p: any) => p.lines));
    const byProcess = new Map<string, any[]>();
    for (const l of subLines) {
      const key = JSON.stringify([norm(l.process), l.unit ?? '']);
      byProcess.set(key, [...(byProcess.get(key) ?? []), l]);
    }
    const withTransactions = [...byProcess.values()].map((lines) => {
      const t = dyeingTotals(lines);
      return { process: lines[0].process ?? 'No process', unit: lines[0].unit ?? null, sent: t.sent, received: t.grossReceived, netReceived: t.netReceived, returned: t.returned, balance: t.kalan };
    });
    // Every ACTIVE subcontract process of the master (MD_SubcontractType through the ERP's own
    // master lookup — non-deleted, InUse = 1, this company, by name; uncapped, unlike the 50-row
    // picker search), in master order: its transaction
    // rows as above, or one row of zeros when this Work Order has none (no unit — no receipt says
    // one). Matched by process name, the key the rows are grouped by. Rows whose process is not an
    // active master entry (a deleted / inactive type, or none) still follow — never dropped.
    const activeProcesses = ((await this.masterLookup.listManaged('subcontract-type')) as { name: string | null; active: unknown }[])
      .filter((p) => Number(p.active) === 1);
    const used = new Set<number>();
    const subcontracting: typeof withTransactions = [];
    for (const p of activeProcesses) {
      const name = String(p.name ?? '').trim();
      if (!name) continue;
      const rows = withTransactions.filter((r, i) => !used.has(i) && norm(r.process) === norm(name));
      withTransactions.forEach((r, i) => { if (rows.includes(r)) used.add(i); });
      subcontracting.push(...(rows.length ? rows : [{ process: name, unit: null, sent: 0, received: 0, netReceived: 0, returned: 0, balance: 0 }]));
    }
    subcontracting.push(...withTransactions.filter((_, i) => !used.has(i)));

    const [yarn, fabric, trim] = materials;
    return {
      header: {
        workOrderId,
        workOrderNo: h.workOrderNo ?? null, workOrderDate: h.workOrderDate ?? null, deliveryDate: h.deliveryDate ?? null,
        customerOrderNo: h.customerOrderNo ?? null, customer: h.customerName ?? null, customerCode: h.customerCode ?? null,
        styleCode: h.styleCode ?? null, styleName: h.styleName ?? null,
        quantity: h.quantity != null ? Number(h.quantity) : null, closed: !!Number(h.isClosed ?? 0),
        extraCuttingPercent: matrix.extraCuttingPercent ?? 0,
      },
      production: { colors, total: productionTotal },
      manufacturing: { processes: manufacturing, truncated: !!process.truncated },
      shipment: { colors: shipmentColors, total: shipmentTotal },
      yarn, fabric, trim,
      subcontracting: { processes: subcontracting, truncated: !!subcontract.truncated },
    };
  }

  /** One material's requirement rows with procurement and balances, and where the Required figures come from. */
  private async materialSection(workOrderId: number, material: RequirementMaterial) {
    const [report, bomSource] = await Promise.all([
      this.materials.build({ workOrderIds: [workOrderId] }, material, { calculateFromBom: true }),
      // Yarn is exploded from the Fabric BOM — its source is Fabric's (getBomSource does that mapping).
      this.requirements.getBomSource(workOrderId, material),
    ]);
    const wo: any = report.workOrders[0];
    return {
      // 'saved' = rows saved on the Requirements screen; 'calculated' = its live calculation (not saved yet).
      requirementSource: (wo?.source ?? 'calculated') as 'saved' | 'calculated',
      // Which BOM a calculated requirement comes from: the Work Order's own, or — while the Work
      // Order has none of this type — the linked Style Card's BOM (a read-only preview).
      bomSource: (bomSource as any).source as string,
      rows: materialRowsWithBalances(wo?.rows ?? []),
    };
  }
}

export type WorkOrderSummary = Awaited<ReturnType<WorkOrderSummaryService['build']>>;
