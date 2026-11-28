// Order History — every saved transaction line of ONE Work Order, read only: the Work Order screen's
// right-click → Order History window. Nothing here writes; nothing is mocked.
//
// Two sources, each by the link the ERP's own screens write (no new relationship, no migration):
//   Inventory receipts  IM_Receipt / IM_ReceiptItem (every receipt type in receipt-types.config.ts —
//                       Purchase, Outside Process Sent / Receive / Return, Manufacture Send / Return,
//                       Warehouse Transfer, …) whose line's WorkOrderReceiptItemId is a line of this
//                       Work Order (the link the Planning / receipt Work Order picker writes, the
//                       same one Dyeing Follow-up and Fabric Planning read).
//   Orders              IM_OrderReceipt / IM_OrderReceiptItem (order-types.config.ts: Purchase Order,
//                       Subcontract Order) whose line names this Work Order — ManufacturingOrderId
//                       (the order line's Work Order) or WorkOrderReceiptItemId (one of its lines).
// One row per transaction LINE (a receipt with three items is three rows, as the original Order
// History shows it). Each line is read once by construction — a single query per source, an OR on
// the order link rather than a UNION — and keyed by source + line id, so no line repeats.
// Company isolation: the Work Order must be the caller's company's own (404 otherwise), and every
// receipt / order must be of that company too — another company's document that points at this
// Work Order's line is never shown. Deleted documents and deleted lines are left out.
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { WorkOrderService } from './work-order.service';
import { FabricPlanningService } from './fabric-planning.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { sanitizeRawRow } from './raw-row.util';
import { getReceiptTypeConfig } from './receipt-types.config';
import { getOrderTypeConfig } from './order-types.config';

export type OrderHistorySource = 'receipt' | 'order';

export interface OrderHistoryRow {
  /** Unique per line: `receipt-<IM_ReceiptItem.RecId>` / `order-<IM_OrderReceiptItem.RecId>`. */
  key: string;
  source: OrderHistorySource;
  /** The document (IM_Receipt / IM_OrderReceipt RecId) — what its own screen opens by. */
  documentId: number;
  /** The line (IM_ReceiptItem / IM_OrderReceiptItem RecId). */
  lineId: number;
  receiptType: number;
  /** "<type>-<label>", e.g. "134-Outside Process Sent Receipt" — the original screen's form. */
  receiptTypeLabel: string;
  date: string | null;
  /** The receipt's Subcontract Type (process); orders carry none. */
  process: string | null;
  receiptNo: string | null;
  documentNo: string | null;
  currentAccountCode: string | null;
  currentAccountName: string | null;
  shipToAccountCode: string | null;
  shipToAccountName: string | null;
  /** Order lines: the line's Subcontractor (Subcontract Order) / Supplier. */
  partyCode: string | null;
  partyName: string | null;
  inventoryId: number | null;
  inventoryCode: string | null;
  inventoryName: string | null;
  colorCardId: string | null;
  colorCode: string | null;
  colorName: string | null;
  quantity: number | null;
  grossQuantity: number | null;
  /** Order lines only: the quantity already received against it. */
  receivedQuantity: number | null;
  unit: string | null;
  warehouse: string | null;
  explanation: string | null;
}

export interface OrderHistory {
  header: {
    id: number; workOrderNo: string | null; workOrderDate: string | null; quantity: number | null;
    customerCode: string | null; customerName: string | null; styleCode: string | null; styleName: string | null;
  };
  rows: OrderHistoryRow[];
}

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
/** A saved date as ISO text (raw rows carry Date objects), null when none. */
const iso = (v: unknown): string | null => {
  if (v == null || v === '') return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const typeLabel = (source: OrderHistorySource, t: number) => {
  const label = source === 'order' ? getOrderTypeConfig(t)?.label : getReceiptTypeConfig(t)?.label;
  return label ? `${t}-${label}` : String(t);
};

@Injectable()
export class WorkOrderHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workOrders: WorkOrderService,
    private readonly planning: FabricPlanningService,
  ) {}

  async build(workOrderId: number): Promise<OrderHistory> {
    // Company isolation: 404 for a Work Order of another company (or a deleted / unknown one).
    await this.workOrders.assertOwned(workOrderId);
    const companyId = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const [headers, receiptRows, orderRows] = await Promise.all([
      this.planning.resolveHeaders([workOrderId]),
      this.receiptLines(workOrderId, companyId),
      this.orderLines(workOrderId, companyId),
    ]);
    const h: any = headers.get(workOrderId) ?? {};

    const rows = new Map<string, OrderHistoryRow>();
    for (const [source, list] of [['receipt', receiptRows], ['order', orderRows]] as const) {
      for (const r of list) {
        const key = `${source}-${r.lineId}`;
        if (rows.has(key)) continue;
        rows.set(key, {
          key, source,
          documentId: Number(r.documentId), lineId: Number(r.lineId),
          receiptType: Number(r.receiptType), receiptTypeLabel: typeLabel(source, Number(r.receiptType)),
          date: iso(r.date), process: r.process ?? null, receiptNo: r.receiptNo ?? null, documentNo: r.documentNo ?? null,
          currentAccountCode: r.currentAccountCode ?? null, currentAccountName: r.currentAccountName ?? null,
          shipToAccountCode: r.shipToAccountCode ?? null, shipToAccountName: r.shipToAccountName ?? null,
          partyCode: r.partyCode ?? null, partyName: r.partyName ?? null,
          inventoryId: num(r.inventoryId), inventoryCode: r.inventoryCode ?? null, inventoryName: r.inventoryName ?? null,
          colorCardId: r.colorCardId ?? null, colorCode: r.colorCode ?? null, colorName: r.colorName ?? null,
          quantity: num(r.quantity), grossQuantity: num(r.grossQuantity), receivedQuantity: num(r.receivedQuantity),
          unit: r.unit ?? null, warehouse: r.warehouse ?? null, explanation: r.explanation ?? null,
        });
      }
    }
    // Date order (oldest first), then document, then line — a stable, repeatable order.
    const sorted = [...rows.values()].sort((a, b) =>
      (a.date ?? '').localeCompare(b.date ?? '') // ISO text sorts chronologically
      || a.source.localeCompare(b.source)
      || String(a.receiptNo ?? '').localeCompare(String(b.receiptNo ?? ''), undefined, { numeric: true })
      || a.lineId - b.lineId);

    return {
      header: {
        id: workOrderId, workOrderNo: h.workOrderNo ?? null, workOrderDate: iso(h.workOrderDate), quantity: num(h.quantity),
        customerCode: h.customerCode ?? null, customerName: h.customerName ?? null, styleCode: h.styleCode ?? null, styleName: h.styleName ?? null,
      },
      rows: sorted,
    };
  }

  /** Inventory receipt lines linked to one of this Work Order's lines, of this company. */
  private async receiptLines(workOrderId: number, companyId: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT r."RecId" as "documentId", ri."RecId" as "lineId", r."ReceiptType" as "receiptType",
             r."ReceiptDate" as date, st."SubcontractTypeName" as process, r."ReceiptNo" as "receiptNo", r."DocumentNo" as "documentNo",
             acc."CurrentAccountCode" as "currentAccountCode", acc."CurrentAccountName" as "currentAccountName",
             ship."CurrentAccountCode" as "shipToAccountCode", ship."CurrentAccountName" as "shipToAccountName",
             NULL as "partyCode", NULL as "partyName",
             i."RecId" as "inventoryId", i."InventoryCode" as "inventoryCode", i."InventoryName" as "inventoryName",
             ri."ColorCardId" as "colorCardId", cc.code as "colorCode", cc.name as "colorName",
             ri."Quantity" as quantity, ri."GrossQuantity" as "grossQuantity", NULL as "receivedQuantity",
             usi."UnitCode" as unit, wh."WarehouseCode" as warehouse, ri."Explanation" as explanation
      FROM "IM_ReceiptItem" ri
      JOIN "IM_Receipt" r ON r."RecId" = ri."InventoryReceiptId" AND r."IsDeleted" = 0 AND r."CompanyId" = ${companyId}
      JOIN "MA_WorkOrderItem" wi ON wi."RecId" = ri."WorkOrderReceiptItemId" AND wi."WorkOrderId" = ${workOrderId}
      LEFT JOIN "MD_SubcontractType" st ON st."RecId" = r."SubcontractTypeId"
      LEFT JOIN "FI_Account" acc ON acc."RecId" = r."CurrentAccountId"
      LEFT JOIN "FI_Account" ship ON ship."RecId" = COALESCE(ri."ShipToCurrentAccountId", r."ShipToCurrentAccountId")
      LEFT JOIN "IM_Item" i ON i."RecId" = ri."InventoryId"
      LEFT JOIN "ColorCard" cc ON cc.id = ri."ColorCardId"
      LEFT JOIN "MD_UnitSetItem" usi ON usi."RecId" = ri."UnitId"
      LEFT JOIN "IM_Warehouse" wh ON wh."RecId" = COALESCE(ri."InWarehouseId", ri."OutWarehouseId", r."InWarehouseId", r."OutWarehouseId")
      WHERE ri."IsDeleted" = 0
    `);
    return sanitizeRawRow(rows) as any[];
  }

  /** Purchase / Subcontract Order lines naming this Work Order (or one of its lines), of this company. */
  private async orderLines(workOrderId: number, companyId: number) {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT o."RecId" as "documentId", oi."RecId" as "lineId", o."ReceiptType" as "receiptType",
             o."ReceiptDate" as date, NULL as process, o."ReceiptNo" as "receiptNo", o."DocumentNo" as "documentNo",
             acc."CurrentAccountCode" as "currentAccountCode", acc."CurrentAccountName" as "currentAccountName",
             ship."CurrentAccountCode" as "shipToAccountCode", ship."CurrentAccountName" as "shipToAccountName",
             party."CurrentAccountCode" as "partyCode", party."CurrentAccountName" as "partyName",
             i."RecId" as "inventoryId", i."InventoryCode" as "inventoryCode", i."InventoryName" as "inventoryName",
             oi."ColorCardId" as "colorCardId", cc.code as "colorCode", cc.name as "colorName",
             oi."Quantity" as quantity, oi."GrossQuantity" as "grossQuantity", oi."ReceivedQuantity" as "receivedQuantity",
             usi."UnitCode" as unit, wh."WarehouseCode" as warehouse, oi."Explanation" as explanation
      FROM "IM_OrderReceiptItem" oi
      JOIN "IM_OrderReceipt" o ON o."RecId" = oi."OrderReceiptId" AND o."IsDeleted" = 0 AND o."CompanyId" = ${companyId}
      LEFT JOIN "FI_Account" acc ON acc."RecId" = o."CurrentAccountId"
      LEFT JOIN "FI_Account" ship ON ship."RecId" = o."ShipToCurrentAccountId"
      LEFT JOIN "FI_Account" party ON party."RecId" = COALESCE(oi."SubcontractorId", oi."SupplierId")
      LEFT JOIN "IM_Item" i ON i."RecId" = oi."InventoryId"
      LEFT JOIN "ColorCard" cc ON cc.id = oi."ColorCardId"
      LEFT JOIN "MD_UnitSetItem" usi ON usi."RecId" = oi."UnitId"
      LEFT JOIN "IM_Warehouse" wh ON wh."RecId" = COALESCE(oi."WarehouseId", o."WarehouseId")
      WHERE oi."IsDeleted" = 0
        AND (oi."ManufacturingOrderId" = ${workOrderId}
             OR oi."WorkOrderReceiptItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId}))
    `);
    return sanitizeRawRow(rows) as any[];
  }
}
