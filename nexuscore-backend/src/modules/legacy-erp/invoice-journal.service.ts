import { BadRequestException, ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { currentLegacyCompany } from './legacy-company-scope';
import { getReceiptTypeConfig } from './receipt-types.config';
import { GlReceiptService, type ItemSourceSnapshot } from './gl-receipt.service';
import { InvoiceService, invoiceScreenKey } from './invoice.service';

// Invoice Journal Voucher (JV): the double-entry accounting record of an APPROVED Receipt Invoice,
// created by an explicit server action (never on save, never as a side effect of approval) into the
// existing GL_Receipt / GL_ReceiptItem tables and linked back through the existing FK
// IM_Invoice.GLReceiptId -> GL_Receipt. Each item line also gets, in the same transaction, a copy of
// its invoice line's item details AS POSTED (GL_ReceiptItemSourceSnapshot, migration 20261111000000;
// the receipt line's id also goes to the legacy column GL_ReceiptItem.SourceId); a reversal copies the
// original's. The GL Receipt screen's invoice item columns show only that copy, so a voucher never
// changes when its invoice is later reversed and edited. Display only: it plays no part in the
// amounts or accounts posted.
//
// Everything below is computed on the server from the invoice's receipt lines (IM_ReceiptItem of
// every receipt the invoice covers): browser-submitted totals are never posted.
//
// ACCOUNT SOURCES — the only mappings that exist in Nexus Core (nothing is guessed or defaulted):
//  - line account: IM_ReceiptItem.GLAccountId (the receipt line's GL Account, picked on the receipt
//    grid) — the inventory / expense account on a purchase, the revenue account on a sale.
//  - party (control) account: the invoice Current Account's FI_Account.SupplierGLAccountId
//    (purchase side) or CustomerGLAccountId (sales side), set on the Current Account card.
//  - VAT: NO VAT account mapping exists anywhere (FI_TaxIA / GL_Integration are empty and their
//    TypeNo / ModuleNo codes are undocumented; IM_ReceiptItem.TaxId is never written). An invoice
//    with any VAT is therefore refused with an explicit message until an accountant-approved VAT
//    account source is added — the VAT amounts are still computed (computeInvoiceLine) so that only
//    the account lookup is missing.
//  - Discount / expense / withholding / excise amounts, and foreign-currency lines, are never
//    calculated by this system's receipt lines; a line carrying any of them is refused (unsupported),
//    never posted at a guessed value.
// Every account must be an ACTIVE, non-deleted GL_Account of the caller's company; a missing or
// invalid one refuses the whole JV (all problems listed at once) — no partial JV is ever created.

/** Which invoice types post, and how (see JOURNAL_RULE_NOTES for the reasoning behind each). */
export interface InvoiceJournalRule {
  /** Control account side: supplier payable (purchases) or customer receivable (sales). */
  party: 'supplier' | 'customer';
  /** A return document: every entry of the normal document, debits and credits swapped. */
  isReturn: boolean;
}
export const INVOICE_JOURNAL_RULES: Readonly<Record<number, InvoiceJournalRule>> = {
  2: { party: 'supplier', isReturn: false }, // Purchase Receipt
  22: { party: 'supplier', isReturn: false }, // Service Purchase Receipt
  11: { party: 'supplier', isReturn: false }, // Outside Process Receive Receipt (subcontractor charge)
  122: { party: 'supplier', isReturn: true }, // Purchase Return
  139: { party: 'supplier', isReturn: true }, // Service Purchase Return Receipt
  120: { party: 'customer', isReturn: false }, // Wholesale Receipt (sale)
  3: { party: 'customer', isReturn: true }, // Return Wholesale Receipt (sales return)
};
// Every other receipt type (counting, stockovers, warehouse transfer, outside-process sent / sent
// return / return, manufacture send / return / outside manufacture, special purpose in/out) is an
// internal stock movement with no party and no defined accounting treatment: its invoices are refused.

/**
 * Normal document (purchase / sale) — line side and party side:
 *   purchase:  Dr line account (net of VAT) · Dr input VAT · Cr supplier (gross)
 *   sale:      Dr customer (gross) · Cr line account (net of VAT) · Cr output VAT
 * A return swaps every debit and credit of its normal document.
 */
export const lineSide = (rule: InvoiceJournalRule): 'debit' | 'credit' =>
  (rule.party === 'supplier') !== rule.isReturn ? 'debit' : 'credit';

const DEFAULT_AMOUNT_DECIMALS = 4; // the system's own default Amount precision (Decimal Parameters)

/** Amount precision for posting: General Settings › Decimal Parameters "amount" when configured, else 4. */
export async function amountDecimals(prisma: PrismaService): Promise<number> {
  const row = await prisma.screenParameter.findFirst({ where: { screenKey: 'system:decimal-parameters', paramKey: 'amount' } });
  const n = Number(row?.value);
  return row && Number.isInteger(n) && n >= 0 && n <= 6 ? n : DEFAULT_AMOUNT_DECIMALS;
}

export interface InvoiceLineInput {
  quantity: unknown; grossQuantity: unknown; unitPrice: unknown; vatRate: unknown; vatIncluded: unknown;
}
export interface InvoiceLineAmounts {
  /** As the receipt grid computes them (inventory-receipt-line-grid.tsx recalc): compared with the stored ItemTotal / NetItemTotal. */
  itemTotal: number; netItemTotal: number;
  /** Posting amounts in units of 10^-decimals (integers): base (net of VAT) + vat = gross, exactly. */
  base: number; vat: number; gross: number;
}
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const toUnits = (v: number, decimals: number) => Math.round((v + Math.sign(v) * Number.EPSILON) * 10 ** decimals);
export const unitsToText = (u: number, decimals: number) => (u / 10 ** decimals).toFixed(decimals);

/**
 * Server-side line amounts. Quantity basis = Gross Quantity when > 0, else Quantity (the receipt
 * grid's own rule); item total = quantity × unit price. VAT Exclusive: VAT = item total × rate%,
 * gross = item total + VAT. VAT Inclusive: the price already contains VAT — gross = item total,
 * base = gross × 100 / (100 + rate), VAT = gross − base (the receipt grid stores no VAT for an
 * inclusive line; for posting it is split out). Rounded per line to `decimals` (standard rounding),
 * VAT taken as gross − base on inclusive lines so base + VAT always equals gross.
 */
export function computeInvoiceLine(l: InvoiceLineInput, decimals: number): InvoiceLineAmounts {
  const qty = num(l.grossQuantity) > 0 ? num(l.grossQuantity) : num(l.quantity);
  const itemTotal = qty * num(l.unitPrice);
  const rate = num(l.vatRate);
  const inclusive = Number(l.vatIncluded) === 1;
  const netItemTotal = inclusive ? itemTotal : itemTotal + itemTotal * (rate / 100);
  if (inclusive) {
    const gross = toUnits(itemTotal, decimals);
    const base = rate ? toUnits((itemTotal * 100) / (100 + rate), decimals) : gross;
    return { itemTotal, netItemTotal, base, vat: gross - base, gross };
  }
  const base = toUnits(itemTotal, decimals);
  const vat = toUnits(itemTotal * (rate / 100), decimals);
  return { itemTotal, netItemTotal, base, vat, gross: base + vat };
}

/** Stored (browser-computed) vs server-recomputed amount: equal within rounding noise. */
const sameAmount = (stored: unknown, computed: number, decimals: number) =>
  Math.abs(num(stored) - computed) <= Math.max(10 ** -decimals, Math.abs(computed) * 1e-9);

export interface JournalActor { userId: number; auditUserId?: string; auditCompanyId?: string }

interface JournalLine {
  accountId: number; costCenterId: number | null; explanation: string | null; manufacturingOrderNo: string | null; documentNo: string | null; debit: string; credit: string;
  /** The item line's source invoice line as posted (GL_ReceiptItemSourceSnapshot; its id also on GL_ReceiptItem.SourceId) — display only; null on the party line. */
  snapshot: ItemSourceSnapshot | null;
}

const textOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));
/** A receipt line (as read by buildLines, inside the JV transaction) → its posted item details. */
const snapshotOf = (l: any): ItemSourceSnapshot => ({
  sourceReceiptItemId: Number(l.id), sourceReceiptNo: textOrNull(l.receiptNo),
  itemCode: textOrNull(l.itemCode), itemName: textOrNull(l.itemName), colorCode: textOrNull(l.colorCode), colorName: textOrNull(l.colorName),
  variant1Name: textOrNull(l.variant1Name), unitCode: textOrNull(l.unitCode),
  grossQuantity: textOrNull(l.grossQuantity), quantity: textOrNull(l.quantity), unitPrice: textOrNull(l.unitPrice),
  vatIncluded: l.vatIncluded === null || l.vatIncluded === undefined ? null : Number(l.vatIncluded) === 1,
  vatRate: textOrNull(l.vatRate), itemTotal: textOrNull(l.itemTotal), discountRate: textOrNull(l.discountRate), discountAmount: textOrNull(l.discountAmount),
  vatAmount: textOrNull(l.vatAmount), vatBaseAmount: textOrNull(l.vatBaseAmount), netItemTotal: textOrNull(l.netItemTotal),
});

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

@Injectable()
export class InvoiceJournalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: InvoiceService,
    private readonly glReceipts: GlReceiptService,
    private readonly audit: AuditService,
  ) {}

  private rule(receiptType: number): InvoiceJournalRule {
    const cfg = getReceiptTypeConfig(Number(receiptType));
    if (!cfg) throw new BadRequestException(`Unknown receipt type "${receiptType}"`);
    const rule = INVOICE_JOURNAL_RULES[cfg.receiptType];
    if (!rule) {
      throw new UnprocessableEntityException(`${cfg.receiptType}-${cfg.label} invoices have no accounting treatment defined, so no journal voucher can be created for them.`);
    }
    return rule;
  }

  /**
   * The JV lines of an invoice, built and validated inside `tx` (the invoice row is already locked
   * and approved, so its receipts' lines are locked too — inventory-receipt.service.ts
   * assertUnlocked). Every problem is collected and reported at once; nothing is returned unless the
   * whole voucher is valid and balanced.
   */
  private async buildLines(tx: Prisma.TransactionClient, invoiceId: number, receiptType: number, rule: InvoiceJournalRule, cid: number) {
    const decimals = await amountDecimals(this.prisma);
    const [inv] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT v."ReceiptNo" as "receiptNo", v."ReceiptDate" as "receiptDateRaw", v."GrandTotal"::text as "grandTotal",
        v."CurrentAccountId" as "currentAccountId", a."CurrentAccountCode" as "accountCode", a."CurrentAccountName" as "accountName",
        a."CompanyId" as "accountCompanyId", COALESCE(a."IsDeleted", 0) as "accountDeleted",
        a."SupplierGLAccountId" as "supplierGl", a."CustomerGLAccountId" as "customerGl"
      FROM "IM_Invoice" v LEFT JOIN "FI_Account" a ON a."RecId" = v."CurrentAccountId"
      WHERE v."RecId" = ${invoiceId}`);
    const lines = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT x."ReceiptNo" as "receiptNo", i."RecId"::int as id, i."ItemOrderNo" as "itemOrderNo",
        i."Quantity"::text as quantity, i."GrossQuantity"::text as "grossQuantity", i."UnitPrice"::text as "unitPrice",
        i."VatRate"::text as "vatRate", i."VatIncluded" as "vatIncluded", i."ItemTotal"::text as "itemTotal", i."NetItemTotal"::text as "netItemTotal",
        i."GLAccountId" as "glAccountId", i."CostCenterId" as "costCenterId", i."ManufacturingOrderNo" as "manufacturingOrderNo",
        i."Explanation" as explanation, i."ForexId" as "forexId", i."WithholdingTypeId" as "withholdingTypeId",
        (COALESCE(i."DiscountAmount", 0) <> 0 OR COALESCE(i."DiscountsTotal", 0) <> 0 OR COALESCE(i."DistributedDiscount", 0) <> 0) as "hasDiscount",
        (COALESCE(i."ExpenseAmount", 0) <> 0) as "hasExpense",
        (COALESCE(i."WithholdingAmount1", 0) <> 0 OR COALESCE(i."WithholdingAmount2", 0) <> 0) as "hasWithholding",
        (COALESCE(i."ExciseTaxAmount", 0) <> 0 OR COALESCE(i."ExciseTaxRate", 0) <> 0) as "hasExcise",
        it."InventoryCode" as "itemCode", it."InventoryName" as "itemName",
        -- Item details captured as posted (GL_ReceiptItemSourceSnapshot), the same values the invoice
        -- grid shows: color (ColorCard), Variant1 ('Multiple' when several), unit, quantities, prices,
        -- VAT and amounts as exact decimal text.
        sc."code" as "colorCode", sc."name" as "colorName", su."UnitCode" as "unitCode",
        CASE WHEN (SELECT count(*) FROM "IM_ReceiptItemVariant" sv WHERE sv."InventoryReceiptItemId" = i."RecId" AND COALESCE(sv."IsDeleted", 0) = 0) > 1 THEN 'Multiple'
             ELSE (SELECT vi."ItemName" FROM "IM_ReceiptItemVariant" sv
                     JOIN "IM_ItemVariant" iv ON iv."RecId" = sv."InventoryVariantId"
                     JOIN "IM_VariantItem" vi ON vi."RecId" = iv."Variant1Id"
                   WHERE sv."InventoryReceiptItemId" = i."RecId" AND COALESCE(sv."IsDeleted", 0) = 0 LIMIT 1) END as "variant1Name",
        i."DiscountRate"::text as "discountRate", i."DiscountAmount"::text as "discountAmount",
        i."VatAmount"::text as "vatAmount", i."VatBaseAmount"::text as "vatBaseAmount"
      FROM "IM_Invoice" v
      JOIN "IM_Receipt" x ON COALESCE(x."IsDeleted", 0) = 0 AND (x."InvoiceId" = v."RecId" OR x."RecId" = v."InventoryReceiptId")
      JOIN "IM_ReceiptItem" i ON i."InventoryReceiptId" = x."RecId" AND COALESCE(i."IsDeleted", 0) = 0
      LEFT JOIN "IM_Item" it ON it."RecId" = i."InventoryId"
      LEFT JOIN "MD_UnitSetItem" su ON su."RecId" = i."UnitId"
      LEFT JOIN "ColorCard" sc ON sc."id" = i."ColorCardId"
      WHERE v."RecId" = ${invoiceId}
      ORDER BY (x."RecId" = v."InventoryReceiptId") DESC, x."RecId", i."ItemOrderNo", i."RecId"`);

    const errors: string[] = [];
    // The JV date is the invoice date exactly as the invoice screen shows it: the screen displays
    // the API's JSON date sliced to YYYY-MM-DD (receipt-invoices/page.tsx dateOnly), so the same
    // value is taken here — the legacy timestamp columns' time-zone handling (pre-existing, see
    // legacy-db-types.util.ts) can therefore never make the JV date differ from the invoice's.
    inv.receiptDate = inv.receiptDateRaw ? new Date(inv.receiptDateRaw).toISOString().slice(0, 10) : null;
    if (!inv.receiptDate) errors.push('The invoice has no date.');
    // Party (control) account.
    const partyLabel = rule.party === 'supplier' ? 'Supplier GL Account' : 'Customer GL Account';
    let partyAccountId: number | null = null;
    if (!inv.currentAccountId || Number(inv.accountDeleted) || (inv.accountCompanyId != null && Number(inv.accountCompanyId) !== cid)) {
      errors.push('The invoice has no Current Account of this company — set its Current Account (unapprove, edit, approve again).');
    } else {
      partyAccountId = Number(rule.party === 'supplier' ? inv.supplierGl : inv.customerGl) || null;
      if (!partyAccountId) errors.push(`Current Account ${inv.accountCode} — ${inv.accountName} has no ${partyLabel}. Set it on the Current Account card.`);
    }
    if (!lines.length) errors.push('The invoice has no receipt lines.');

    // "Receipt IR-9 line 2 (FAB-01)": the line's position on its receipt, as the receipt grid lists it.
    const position = new Map<number, number>();
    const perReceipt = new Map<string, number>();
    for (const l of lines) { const n = (perReceipt.get(l.receiptNo) ?? 0) + 1; perReceipt.set(l.receiptNo, n); position.set(l.id, n); }
    const where = (l: any) => `Receipt ${l.receiptNo} line ${position.get(l.id)}${l.itemCode ? ` (${l.itemCode})` : ''}`;
    const computed = lines.map((l) => ({ l, a: computeInvoiceLine(l, decimals) }));
    let vatLines = 0;
    for (const { l, a } of computed) {
      if (!l.glAccountId) errors.push(`${where(l)} has no GL Account. Set it on the receipt line.`);
      if (l.forexId != null) errors.push(`${where(l)} is in a foreign currency — foreign-currency invoices can't be posted (no conversion rule is defined).`);
      if (l.hasDiscount) errors.push(`${where(l)} carries a discount — discounts aren't calculated by Nexus Core, so they can't be posted.`);
      if (l.hasExpense) errors.push(`${where(l)} carries an expense amount — not supported for posting.`);
      if (l.hasWithholding || l.withholdingTypeId != null) errors.push(`${where(l)} carries withholding tax — withholding isn't calculated by Nexus Core, so it can't be posted.`);
      if (l.hasExcise) errors.push(`${where(l)} carries excise tax — not supported for posting.`);
      if (num(l.quantity) < 0 || num(l.grossQuantity) < 0 || num(l.unitPrice) < 0 || num(l.vatRate) < 0) errors.push(`${where(l)} has a negative quantity, price or VAT rate.`);
      // Browser-computed amounts must match the server's recomputation (else something wrote them
      // inconsistently): the stored figures are what the invoice shows, the recomputed ones post.
      if (!sameAmount(l.itemTotal, a.itemTotal, decimals) || !sameAmount(l.netItemTotal, a.netItemTotal, decimals)) {
        errors.push(`${where(l)}: stored amount ${num(l.netItemTotal)} doesn't match quantity × price (${a.netItemTotal.toFixed(decimals)}). Unapprove the invoice, re-save the receipt line, approve again.`);
      }
      if (a.vat !== 0) vatLines++;
    }
    if (vatLines) {
      errors.push(`${vatLines} line(s) carry VAT, but Nexus Core has no ${rule.party === 'supplier' ? 'input' : 'output'} VAT account mapping yet — VAT invoices can't be posted until an accountant-approved VAT account is configured.`);
    }
    const grossUnits = computed.reduce((s, c) => s + c.a.gross, 0);
    // The invoice's stored Grand Total (Σ NetItemTotal at approval) must still match the lines.
    const computedGrand = computed.reduce((s, c) => s + c.a.netItemTotal, 0);
    if (lines.length && Math.abs(num(inv.grandTotal) - computedGrand) > Math.max(lines.length * 10 ** -decimals, Math.abs(computedGrand) * 1e-9)) {
      errors.push(`The invoice total (${num(inv.grandTotal)}) no longer matches its receipt lines (${computedGrand.toFixed(decimals)}). Unapprove and approve the invoice again to refresh it.`);
    }
    if (lines.length && grossUnits === 0) errors.push('The invoice total is zero — there is nothing to post.');

    // Every account: an ACTIVE, non-deleted GL_Account of this company.
    const accountIds = [...new Set([partyAccountId, ...lines.map((l) => Number(l.glAccountId) || null)].filter((x): x is number => !!x))];
    if (accountIds.length) {
      const found = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int as id, "AccountCode" as code, "AccountName" as name, COALESCE("InUse", 0) = 1 as active
        FROM "GL_Account" WHERE "RecId" IN (${Prisma.join(accountIds)}) AND "CompanyId" = ${cid} AND COALESCE("IsDeleted", 0) = 0`);
      const byId = new Map(found.map((r) => [Number(r.id), r]));
      for (const id of accountIds) {
        const acc = byId.get(id);
        const role = id === partyAccountId ? `the ${partyLabel}` : 'a line GL Account';
        if (!acc) errors.push(`GL account #${id} (${role}) doesn't exist in this company's Chart of Accounts.`);
        else if (!acc.active) errors.push(`GL account ${acc.code} — ${acc.name} (${role}) is inactive. Activate it in the Chart of Accounts or choose another account.`);
      }
    }
    // Cost centers carried over from the receipt lines: the company's, not deleted, active.
    const ccIds = [...new Set(lines.map((l) => Number(l.costCenterId) || null).filter((x): x is number => !!x))];
    if (ccIds.length) {
      const ok = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int as id FROM "FI_CostCenter" WHERE "RecId" IN (${Prisma.join(ccIds)})
          AND ("CompanyId" = ${cid} OR "CompanyId" IS NULL) AND COALESCE("IsDeleted", 0) = 0 AND COALESCE("InUse", 0) = 1`);
      const okIds = new Set(ok.map((r) => Number(r.id)));
      for (const id of ccIds) if (!okIds.has(id)) errors.push(`Cost center #${id} on a receipt line is not an active cost center of this company.`);
    }
    if (errors.length) {
      throw new UnprocessableEntityException({ message: `Journal voucher not created for invoice ${inv.receiptNo}:\n- ${errors.join('\n- ')}`, errors });
    }

    // Build: one line per receipt line (its account / cost center / work order), one party line.
    const side = lineSide(rule);
    const text = (u: number) => unitsToText(u, decimals);
    const zero = text(0);
    const out: JournalLine[] = [];
    for (const { l, a } of computed) {
      if (a.base === 0) continue;
      const amount = text(a.base);
      out.push({
        accountId: Number(l.glAccountId), costCenterId: Number(l.costCenterId) || null,
        explanation: [l.itemCode && l.itemName ? `${l.itemCode} - ${l.itemName}` : l.itemCode ?? l.itemName, l.explanation].filter(Boolean).join(' · ') || null,
        manufacturingOrderNo: l.manufacturingOrderNo ?? null, documentNo: l.receiptNo, snapshot: snapshotOf(l),
        debit: side === 'debit' ? amount : zero, credit: side === 'credit' ? amount : zero,
      });
    }
    const party = text(grossUnits);
    out.push({
      accountId: partyAccountId!, costCenterId: null, explanation: `${inv.accountCode} - ${inv.accountName}`,
      manufacturingOrderNo: null, documentNo: inv.receiptNo, snapshot: null,
      debit: side === 'credit' ? party : zero, credit: side === 'debit' ? party : zero,
    });
    return { lines: out, receiptNo: inv.receiptNo as string, receiptDate: inv.receiptDate as string, total: party };
  }

  /**
   * JV action. Idempotent and concurrency-safe: the invoice row is locked FOR UPDATE for the whole
   * transaction, so a second / parallel request waits and then finds the JV the first one linked
   * (returned with created: false) — there is never a second live JV for one invoice. The GL receipt,
   * its lines and the IM_Invoice.GLReceiptId link commit together or not at all.
   */
  async createJournal(receiptType: number, invoiceId: number, actor: JournalActor) {
    const rule = this.rule(receiptType);
    const cid = (await currentLegacyCompany(this.prisma)).legacyCompanyId;
    const result = await this.prisma.$transaction(async (tx) => {
      const inv = await this.invoices.lockInvoice(tx, invoiceId, receiptType);
      if (inv.glReceiptId) return { created: false as const, glReceiptId: inv.glReceiptId, glReceiptNo: inv.glReceiptNo };
      if (!inv.isApproved) throw new ConflictException(`Invoice ${inv.receiptNo} is not approved — approve it before creating its journal voucher.`);
      const built = await this.buildLines(tx, invoiceId, receiptType, rule, cid);
      const cfg = getReceiptTypeConfig(receiptType)!;
      const jv = await this.glReceipts.insertGenerated(tx, {
        receiptDate: built.receiptDate, documentNo: built.receiptNo,
        explanation: `JV of Invoice [${cfg.receiptType}-${cfg.label}] ${built.receiptNo}`,
      }, built.lines, actor.userId);
      await tx.$executeRaw(Prisma.sql`UPDATE "IM_Invoice" SET "GLReceiptId" = ${jv.id} WHERE "RecId" = ${invoiceId}`);
      return { created: true as const, glReceiptId: jv.id, glReceiptNo: jv.receiptNo, lines: built.lines, total: built.total, invoiceNo: built.receiptNo };
    }, { timeout: 20000 });
    if (result.created) {
      this.record(actor, receiptType, invoiceId, result.invoiceNo, AUDIT_ACTIONS.POST, {
        'Journal Voucher': { glReceiptNo: result.glReceiptNo, debit: result.total, credit: result.total, lines: result.lines },
      }, result.glReceiptId);
    }
    return { created: result.created, glReceiptId: result.glReceiptId, glReceiptNo: result.glReceiptNo, invoice: await this.invoices.get(invoiceId, receiptType) };
  }

  /**
   * Reverse JV (correction): accounting history is never deleted. A REVERSING voucher is created —
   * every line of the invoice's JV with debit and credit swapped, dated today, locked like the
   * original — so the two net to zero in the ledger while both stay on record; the original JV stays
   * locked and unchanged. The invoice is then unlinked (GLReceiptId = NULL), so it can be unapproved,
   * corrected, approved and journalled again. Both vouchers carry the invoice number (DocumentNo) and
   * the reversal names the voucher it reverses (Explanation); both events are audited.
   */
  async reverseJournal(receiptType: number, invoiceId: number, actor: JournalActor) {
    this.rule(receiptType);
    const result = await this.prisma.$transaction(async (tx) => {
      const inv = await this.invoices.lockInvoice(tx, invoiceId, receiptType);
      if (!inv.glReceiptId) throw new ConflictException(`Invoice ${inv.receiptNo} has no journal voucher to reverse.`);
      const original = await this.glReceipts.linesForReversal(tx, inv.glReceiptId);
      if (!original.length) throw new ConflictException(`Journal voucher ${inv.glReceiptNo} has no lines to reverse.`);
      const lines: JournalLine[] = original.map((l: any) => ({
        accountId: Number(l.accountId), costCenterId: Number(l.costCenterId) || null, explanation: l.explanation ?? null,
        manufacturingOrderNo: l.manufacturingOrderNo ?? null, documentNo: l.documentNo ?? null, snapshot: l.snapshot ?? null,
        debit: String(l.credit), credit: String(l.debit),
      }));
      const reversal = await this.glReceipts.insertGenerated(tx, {
        receiptDate: today(), documentNo: inv.receiptNo,
        explanation: `Reversal of JV ${inv.glReceiptNo} (Invoice ${inv.receiptNo})`,
      }, lines, actor.userId);
      await tx.$executeRaw(Prisma.sql`UPDATE "IM_Invoice" SET "GLReceiptId" = NULL WHERE "RecId" = ${invoiceId}`);
      return { invoiceNo: inv.receiptNo, reversed: { id: inv.glReceiptId, receiptNo: inv.glReceiptNo }, reversal };
    }, { timeout: 20000 });
    this.record(actor, receiptType, invoiceId, result.invoiceNo, AUDIT_ACTIONS.CANCEL, {
      'Journal Voucher reversed': { reversedJV: result.reversed.receiptNo, reversingJV: result.reversal.receiptNo },
    }, result.reversal.id);
    return { reversedGlReceiptId: result.reversed.id, reversedGlReceiptNo: result.reversed.receiptNo, reversalGlReceiptId: result.reversal.id, reversalGlReceiptNo: result.reversal.receiptNo, invoice: await this.invoices.get(invoiceId, receiptType) };
  }

  private record(actor: JournalActor, receiptType: number, invoiceId: number, invoiceNo: string, action: string, after: Record<string, unknown>, glReceiptId: number) {
    if (!actor.auditUserId || !actor.auditCompanyId) return;
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: invoiceScreenKey(receiptType),
      entityType: 'IM_Invoice', entityId: String(invoiceId), action, documentNo: invoiceNo, after,
    });
    void this.audit.recordSafe({
      userId: actor.auditUserId, companyId: actor.auditCompanyId, screenKey: '/finance-erp/general-ledger/gl-receipts',
      entityType: 'GLReceipt', entityId: String(glReceiptId), action: AUDIT_ACTIONS.CREATE, documentNo: null,
      after: { source: `Invoice ${invoiceNo}`, ...after },
    });
  }
}
