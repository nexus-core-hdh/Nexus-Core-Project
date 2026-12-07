import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeRawRow } from './raw-row.util';
import { PackingListService } from './packing-list.service';
import { lineTotals, packingTotals } from './packing-list.calc';
import { ownStyleCardIdForRequest } from '../plm/plm-card-scope';

// Packing List printout — the data of the Report Builder's "Packing List" document source
// (reports/packing-list.report.ts lays it out). Opened from Legacy ERP → Manage Reports (Packing List
// filter) or from the Packing List screen's Print Packing List button; both run this same builder.
// Read-only, for ONE packing list (IM_PackagingList.RecId) of the caller's company — everything is
// read through PackingListService's own company-scoped get / getLines / summary, and every quantity
// and weight comes from packing-list.calc.ts (the screen's own formulas), so the print always matches
// the screen.
//
// Sources: Packing No = PackagingNo, Packing Date = PackagingDate, Shipment Date = ShipmentDate,
// Order No = WorkOrderId → MA_WorkOrder.WorkOrderNo, Customer = CurrentAccountId → FI_Account,
// Customer Order No = CustomerOrderNo, Document No = DocumentNo, Dimensions = Dimension;
// Style = MA_WorkOrder.StyleCardId → StyleCard.styleNumber / title (as the Work Order screen shows it).
// Sizes = the Work Order's own sizes in Order sequence (CuttingCardService, via PackingListService).
// Order Quantity per size = summary().rows.order; Packaged Quantity = this list's packed pieces.
// Lines (IM_PackagingListItem + PackingListItemSize): Box = StartPackaging – EndPackaging, Color and
// per-box size quantities from the variant keys, Qty Per Box / Total Qty / Net / Gross Weight from
// lineTotals(). Nothing here writes.

export interface PackingListReportData {
  company: { name: string | null; address: string | null };
  header: Record<string, unknown>;
  sizes: string[];
  order: Record<string, number>;
  orderTotal: number;
  packed: Record<string, number>;
  packedTotal: number;
  lines: Record<string, unknown>[];
  totals: { bySize: Record<string, number>; boxes: number; totalQuantity: number; netWeight: number; grossWeight: number; totalPackageWeight: number };
}

const text = (v: unknown) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

@Injectable()
export class PackingListReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly packingLists: PackingListService,
  ) {}

  async build(packingListId: number, companyId?: string | null): Promise<PackingListReportData> {
    // get() throws NotFound for a deleted list or another company's (company isolation).
    const h: any = await this.packingLists.get(packingListId);
    const [{ sizes, lines }, summary, style, company] = await Promise.all([
      this.packingLists.getLines(packingListId),
      this.packingLists.summary(packingListId),
      this.styleOf(h.workOrderId),
      companyId ? this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true, address: true } }) : null,
    ]);

    const inputs = lines.map((l) => ({ startBox: l.startBox, endBox: l.endBox, styleWeight: l.styleWeight, packageWeight: l.packageWeight, sizes: l.quantities }));
    const totals = packingTotals(inputs, sizes);
    const order = Object.fromEntries(sizes.map((s) => [s, Number(summary.rows.order[s] ?? 0)]));

    return {
      company: { name: company?.name ?? null, address: text(company?.address) },
      header: {
        packingNo: text(h.packagingNo), packingDate: h.packagingDate ?? null, shipmentDate: h.shipmentDate ?? null,
        orderNo: text(h.workOrderNo), customer: text(h.customerName), customerCode: text(h.customerCode),
        customerOrderNo: text(h.customerOrderNo), styleCode: style?.styleNumber ?? null, styleName: style?.title ?? null,
        documentNo: text(h.documentNo), dimensions: text(h.dimension),
        factory: text(h.factoryName), shipmentReceiptNo: text(h.shipmentReceiptNo), specialCode: text(h.specialCode),
        explanation: text(h.explanation), status: h.isApproved ? 'Approved' : 'Unapproved',
      },
      sizes,
      order,
      orderTotal: sizes.reduce((t, s) => t + order[s], 0),
      packed: totals.bySize,
      packedTotal: totals.totalQuantity,
      lines: lines.map((l, i) => {
        const t = lineTotals(inputs[i], sizes);
        return {
          box: `${l.startBox ?? ''} - ${l.endBox ?? ''}`, boxes: t.boxes, color: text(l.color),
          ...Object.fromEntries(sizes.map((s) => [`size:${s}`, num(l.quantities[s]) || null])),
          qtyPerBox: t.inBoxQuantity, totalQty: t.totalQuantity, netWeight: t.netWeight, grossWeight: t.grossWeight,
          styleWeight: num(l.styleWeight), packageWeight: num(l.packageWeight), totalPackageWeight: t.totalPackageWeight,
          dimension: text(l.dimension), explanation: text(l.explanation),
        };
      }),
      totals: {
        bySize: totals.bySize, boxes: totals.boxes, totalQuantity: totals.totalQuantity,
        netWeight: totals.netWeight, grossWeight: totals.grossWeight, totalPackageWeight: totals.totalPackageWeight,
      },
    };
  }

  /** The Work Order's Style Card (code = styleNumber, description = title), as the Work Order screen shows it. */
  private async styleOf(workOrderId: unknown) {
    const id = Number(workOrderId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "StyleCardId" as "styleCardId" FROM "MA_WorkOrder" WHERE "RecId" = ${id}`);
    const styleCardId = await ownStyleCardIdForRequest(this.prisma, sanitizeRawRow(rows)[0]?.styleCardId ?? null); // never another company's card
    if (!styleCardId) return null;
    return this.prisma.styleCard.findUnique({ where: { id: styleCardId }, select: { styleNumber: true, title: true } }).catch(() => null);
  }
}
