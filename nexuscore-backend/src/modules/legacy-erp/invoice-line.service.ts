import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';
import { InventoryReceiptService } from './inventory-receipt.service';
import { assertValidItemUnit } from './unit-conversion.util';
import { computeInvoiceLine } from './invoice-journal.service';
import { InvoiceService, invoiceScreenKey } from './invoice.service';

// Invoice lines edited ON THE INVOICE, never on the receipt (migration 20261112000000_im_invoice_line).
//
// An invoice has no lines of its own: its grid shows its receipts' IM_ReceiptItem rows. An unapproved
// invoice may still change a line's pricing / info values — even when the receipt is approved and its
// lines are locked — because the change is stored as the INVOICE's own values in IM_InvoiceLine (one
// row per invoice + receipt line, a full copy of the editable values, created on the first edit). The
// receipt line is never written here, so the approved receipt, its stock and every other invoice keep
// their values. The invoice's grid, totals (invoice.service.ts totalsFor) and Journal Voucher
// (invoice-journal.service.ts) read the invoice's own row when present, else the receipt line.
//
// Editable: Quantity, Gross Quantity, Unit, Price, VAT (I/E), VAT %, Color, GL Account, Explanation.
// Item Total / Item Net Total are recomputed here from them (the receipt grid's own rule, the same
// computeInvoiceLine the JV uses) — never taken from the client. Item, Variant1, Work Order, Forex,
// Special Code and the order / related-receipt links stay the receipt's: a request changing any of
// them is refused (the grid sends the whole line, so an unchanged value is accepted).
// Rules: the invoice must be the caller company's, unapproved and without a live JV (row-locked, so
// approve / JV can't interleave); the line must belong to a receipt the invoice covers.

/** API field → [IM_InvoiceLine column, IM_ReceiptItem column], for the editable values. */
const EDITABLE = {
  quantity: ['quantity', 'Quantity'],
  grossQuantity: ['grossQuantity', 'GrossQuantity'],
  unitId: ['unitId', 'UnitId'],
  unitPrice: ['unitPrice', 'UnitPrice'],
  vatIncluded: ['vatIncluded', 'VatIncluded'],
  vatRate: ['vatRate', 'VatRate'],
  colorCardId: ['colorCardId', 'ColorCardId'],
  glAccountId: ['glAccountId', 'GLAccountId'],
  explanation: ['explanation', 'Explanation'],
} as const;
type EditableKey = keyof typeof EDITABLE;
const EDITABLE_KEYS = Object.keys(EDITABLE) as EditableKey[];
/** Line fields that stay the receipt's: refused when a request would change them. */
const RECEIPT_ONLY: Array<[apiKey: string, column: string, label: string]> = [
  ['inventoryId', 'InventoryId', 'Item'], ['forexId', 'ForexId', 'Forex'], ['specialCode', 'SpecialCode', 'Special Code'],
  ['workOrderReceiptItemId', 'WorkOrderReceiptItemId', 'Work Order'], ['orderReceiptItemId', 'OrderReceiptItemId', 'Purchase Order line'],
  ['purchaseReceiptItemId', 'PurchaseReceiptItemId', 'Related receipt line'],
];
const SERVER_ONLY = ['itemTotal', 'netItemTotal']; // recomputed; a client value is ignored

const sameValue = (a: unknown, b: unknown) =>
  (a === null || a === undefined || a === '' ? null : String(typeof a === 'number' || typeof b === 'number' ? Number(a) : a))
  === (b === null || b === undefined || b === '' ? null : String(typeof a === 'number' || typeof b === 'number' ? Number(b) : b));

export interface InvoiceLineActor { userId: number; auditUserId?: string; auditCompanyId?: string }

@Injectable()
export class InvoiceLineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoiceService,
    private readonly receipts: InventoryReceiptService,
    private readonly lookup: LegacyMasterLookupService,
    private readonly audit: AuditService,
  ) {}

  /**
   * One receipt's lines as invoice `invoiceId` shows them: the receipt's own line rows (same shape as
   * the receipt grid's listItems) with the invoice's own values laid over them where it has some
   * (`invoiceLine: true`). 404 unless the invoice is the caller company's and covers the receipt.
   */
  async listLines(receiptType: number, invoiceId: number, receiptId: number) {
    const inv = await this.invoices.get(invoiceId, receiptType);
    if (!(inv.inventoryReceiptIds as number[]).includes(Number(receiptId))) throw new NotFoundException('This receipt is not on the invoice');
    const rows: any[] = await this.receipts.listItems(receiptId);
    return this.overlay(invoiceId, rows);
  }

  private async overlay(invoiceId: number, rows: any[]) {
    const ids = rows.map((r) => Number(r.id)).filter(Boolean);
    if (!ids.length) return rows;
    const ctx = await currentLegacyCompany(this.prisma);
    const own = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT il."receiptItemId"::int as "receiptItemId", il."quantity"::float8 as quantity, il."grossQuantity"::float8 as "grossQuantity",
        il."unitId", il."unitPrice"::float8 as "unitPrice", il."vatIncluded"::int as "vatIncluded", il."vatRate"::float8 as "vatRate",
        il."colorCardId", il."glAccountId", g."AccountCode" as "glAccountCode", g."AccountName" as "glAccountName",
        il."explanation", il."itemTotal"::float8 as "itemTotal", il."netItemTotal"::float8 as "netItemTotal"
      FROM "IM_InvoiceLine" il
      LEFT JOIN "GL_Account" g ON g."RecId" = il."glAccountId" AND g."CompanyId" = ${ctx.legacyCompanyId}
      WHERE il."invoiceId" = ${invoiceId} AND il."companyId" = ${ctx.legacyCompanyId} AND il."receiptItemId" IN (${Prisma.join(ids)})`);
    const byLine = new Map(own.map((o) => [Number(o.receiptItemId), o]));
    return rows.map((r) => {
      const o = byLine.get(Number(r.id));
      if (!o) return { ...r, invoiceLine: false };
      const { receiptItemId: _ignored, ...values } = o;
      return { ...r, ...values, gLAccountId: values.glAccountId, invoiceLine: true };
    });
  }

  /**
   * Saves the invoice's own values for one receipt line (creates its IM_InvoiceLine row from the
   * receipt line on the first edit). Only EDITABLE fields are applied; amounts are recomputed; the
   * invoice header totals are refreshed in the same transaction. The receipt line is never written.
   */
  async updateLine(receiptType: number, invoiceId: number, receiptItemId: number, dto: Record<string, any>, actor: InvoiceLineActor) {
    dto = dto ?? {};
    const ctx = await currentLegacyCompany(this.prisma);
    const result = await this.prisma.$transaction(async (tx) => {
      const inv = await this.invoices.lockInvoice(tx, invoiceId, receiptType);
      if (inv.glReceiptId) throw new ConflictException(`Invoice ${inv.receiptNo} has journal voucher ${inv.glReceiptNo} — reverse the JV before changing the invoice.`);
      if (inv.isApproved) throw new ConflictException(`Invoice ${inv.receiptNo} is approved — unapprove it before changing its lines.`);
      // The line: live, on one of this invoice's receipts, of the caller's company.
      const [line] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT i."RecId"::int as id, i."InventoryId"::int as "InventoryId", i."ForexId", i."SpecialCode", i."WorkOrderReceiptItemId", i."OrderReceiptItemId", i."PurchaseReceiptItemId",
          i."Quantity"::text as "Quantity", i."GrossQuantity"::text as "GrossQuantity", i."UnitId", i."UnitPrice"::text as "UnitPrice",
          i."VatIncluded"::int as "VatIncluded", i."VatRate"::text as "VatRate", i."ColorCardId", i."GLAccountId", i."Explanation",
          x."RecId"::int as "receiptId"
        FROM "IM_ReceiptItem" i
        JOIN "IM_Receipt" x ON x."RecId" = i."InventoryReceiptId" AND COALESCE(x."IsDeleted", 0) = 0 AND x."CompanyId" = ${ctx.legacyCompanyId}
        JOIN "IM_Invoice" v ON v."RecId" = ${invoiceId} AND (x."InvoiceId" = v."RecId" OR x."RecId" = v."InventoryReceiptId")
        WHERE i."RecId" = ${receiptItemId} AND COALESCE(i."IsDeleted", 0) = 0`);
      if (!line) throw new NotFoundException('Line not found on this invoice');
      for (const [key, column, label] of RECEIPT_ONLY) {
        if (dto[key] !== undefined && !sameValue(dto[key], line[column])) {
          throw new BadRequestException(`${label} can't be changed on the invoice — it is the receipt's. Change it on the receipt.`);
        }
      }
      const unknown = Object.keys(dto).filter((k) => !EDITABLE_KEYS.includes(k as EditableKey) && !SERVER_ONLY.includes(k) && !RECEIPT_ONLY.some(([a]) => a === k));
      if (unknown.length) throw new BadRequestException(`Not an invoice line field: ${unknown.join(', ')}`);

      // Current effective values: the invoice's own row, else the receipt line.
      const [existing] = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "id", "quantity"::text as quantity, "grossQuantity"::text as "grossQuantity", "unitId", "unitPrice"::text as "unitPrice",
          "vatIncluded"::int as "vatIncluded", "vatRate"::text as "vatRate", "colorCardId", "glAccountId", "explanation"
        FROM "IM_InvoiceLine" WHERE "invoiceId" = ${invoiceId} AND "receiptItemId" = ${receiptItemId} FOR UPDATE`);
      const before: Record<EditableKey, any> = Object.fromEntries(EDITABLE_KEYS.map((k) => [k, existing ? existing[EDITABLE[k][0]] : line[EDITABLE[k][1]]])) as any;
      const next: Record<EditableKey, any> = { ...before };
      for (const k of EDITABLE_KEYS) if (dto[k] !== undefined) next[k] = await this.validate(k, dto[k], before[k], line.InventoryId);
      const a = computeInvoiceLine({ quantity: next.quantity, grossQuantity: next.grossQuantity, unitPrice: next.unitPrice, vatRate: next.vatRate, vatIncluded: next.vatIncluded }, 8);
      const itemTotal = a.itemTotal.toFixed(8);
      const netItemTotal = a.netItemTotal.toFixed(8);
      const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "IM_InvoiceLine" ("invoiceId", "receiptItemId", "companyId", "quantity", "grossQuantity", "unitId", "unitPrice", "vatIncluded", "vatRate",
          "colorCardId", "glAccountId", "explanation", "itemTotal", "netItemTotal", "createdBy", "updatedBy")
        VALUES (${invoiceId}, ${receiptItemId}, ${ctx.legacyCompanyId}, ${num(next.quantity)}::numeric, ${num(next.grossQuantity)}::numeric, ${next.unitId == null ? null : Number(next.unitId)}::int,
          ${num(next.unitPrice)}::numeric, ${next.vatIncluded == null ? null : Number(next.vatIncluded) ? 1 : 0}::smallint, ${num(next.vatRate)}::numeric,
          ${next.colorCardId == null ? null : String(next.colorCardId)}, ${next.glAccountId == null ? null : Number(next.glAccountId)}::int, ${next.explanation ?? null},
          ${itemTotal}::numeric, ${netItemTotal}::numeric, ${actor.userId}, ${actor.userId})
        ON CONFLICT ("invoiceId", "receiptItemId") DO UPDATE SET
          "quantity" = EXCLUDED."quantity", "grossQuantity" = EXCLUDED."grossQuantity", "unitId" = EXCLUDED."unitId", "unitPrice" = EXCLUDED."unitPrice",
          "vatIncluded" = EXCLUDED."vatIncluded", "vatRate" = EXCLUDED."vatRate", "colorCardId" = EXCLUDED."colorCardId", "glAccountId" = EXCLUDED."glAccountId",
          "explanation" = EXCLUDED."explanation", "itemTotal" = EXCLUDED."itemTotal", "netItemTotal" = EXCLUDED."netItemTotal",
          "updatedAt" = now(), "updatedBy" = EXCLUDED."updatedBy"`);
      // Header totals follow the invoice's own values (as on every save / approve).
      const ids = (await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT x."RecId"::int as id FROM "IM_Receipt" x JOIN "IM_Invoice" v ON v."RecId" = ${invoiceId}
        WHERE COALESCE(x."IsDeleted", 0) = 0 AND (x."InvoiceId" = v."RecId" OR x."RecId" = v."InventoryReceiptId")`)).map((r) => r.id);
      const t = await this.invoices.totalsFor(ids, tx, invoiceId);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "IM_Invoice" SET "SubTotal" = ${t.subTotal}, "VatAmount" = ${t.vatAmount}, "GrandTotal" = ${t.grandTotal}, "UpdatedAt" = now(), "UpdatedBy" = ${actor.userId}
        WHERE "RecId" = ${invoiceId}`);
      return { receiptNo: inv.receiptNo, receiptId: Number(line.receiptId), before, after: { ...next, itemTotal, netItemTotal } };
    });
    if (actor.auditUserId && actor.auditCompanyId) {
      void this.audit.recordSafe({
        userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: invoiceScreenKey(receiptType),
        entityType: 'IM_Invoice', entityId: String(invoiceId), action: AUDIT_ACTIONS.UPDATE, documentNo: result.receiptNo,
        before: { [`Invoice line (receipt line ${receiptItemId})`]: result.before },
        after: { [`Invoice line (receipt line ${receiptItemId})`]: result.after },
      });
    }
    const rows = await this.listLines(receiptType, invoiceId, result.receiptId);
    return rows.find((r: any) => Number(r.id) === Number(receiptItemId));
  }

  /** One editable value, validated (the receipt line's own rules); returns the value to store. */
  private async validate(key: EditableKey, value: unknown, current: unknown, inventoryId: number | null): Promise<unknown> {
    const empty = value === null || value === '';
    switch (key) {
      case 'quantity': case 'grossQuantity': case 'unitPrice': case 'vatRate': {
        if (empty) return null;
        const n = Number(value);
        const label = { quantity: 'Quantity', grossQuantity: 'Gross Quantity', unitPrice: 'Price', vatRate: 'VAT %' }[key];
        if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${label} must be a number of 0 or more`);
        if (key === 'vatRate' && n > 100) throw new BadRequestException('VAT % must be between 0 and 100');
        return String(n);
      }
      case 'vatIncluded':
        if (empty) return 0;
        if (![0, 1, true, false, '0', '1'].includes(value as any)) throw new BadRequestException('VAT (I/E) must be Inclusive or Exclusive');
        return Number(value === true || value === '1' || value === 1);
      case 'unitId': {
        if (empty) return null;
        const id = Number(value);
        if (!Number.isInteger(id) || !(await this.lookup.getById('unit', id, { includeInactive: true }))) throw new BadRequestException(`Unit ${value} does not exist`);
        await assertValidItemUnit(this.prisma, inventoryId, id);
        return id;
      }
      case 'colorCardId': {
        if (empty) return null;
        if (!(await this.prisma.colorCard.findUnique({ where: { id: String(value) }, select: { id: true } }))) throw new BadRequestException('Color does not exist');
        return String(value);
      }
      case 'glAccountId': {
        if (empty) return null;
        const id = Number(value);
        // A newly picked account: an active GL account of the company (an unchanged one is kept as is).
        if (current != null && Number(current) === id) return id;
        if (!Number.isInteger(id) || !(await this.lookup.getById('gl-account', id))) throw new BadRequestException('GL Account is not an active account in the Chart of Accounts');
        return id;
      }
      case 'explanation': {
        if (empty) return null;
        const s = String(value);
        if (s.length > 100) throw new BadRequestException('Explanation can be at most 100 characters');
        return s;
      }
    }
  }
}
