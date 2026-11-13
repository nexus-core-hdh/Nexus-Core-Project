// Invoice Journal Voucher (invoice-journal.service.ts): server-built, balanced, locked GL receipts
// linked through IM_Invoice.GLReceiptId; refusal of unsupported types / missing or inactive mappings /
// VAT / discounts / foreign currency / tampered amounts; idempotency and concurrency; the frozen
// invoice (edit / delete / unapprove / attachments) and locked JV (every manual GL route); reversal
// with audit history; company isolation; rollback; permissions; JV item columns read from the item
// snapshot (GL_ReceiptItemSourceSnapshot) — unchanged by later invoice edits. Throwaway test database only
// (`npm run test:invoice-journal`); every row used is created here.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ApprovalService } from '../../src/modules/approval/approval.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { ReceiptTraceabilityService } from '../../src/modules/legacy-erp/receipt-traceability.service';
import { InventoryReceiptService, screenKeyFor } from '../../src/modules/legacy-erp/inventory-receipt.service';
import { InvoiceService } from '../../src/modules/legacy-erp/invoice.service';
import { InvoiceController } from '../../src/modules/legacy-erp/invoice.controller';
import { GlReceiptService } from '../../src/modules/legacy-erp/gl-receipt.service';
import { computeInvoiceLine, INVOICE_JOURNAL_RULES, InvoiceJournalService } from '../../src/modules/legacy-erp/invoice-journal.service';
import { RECEIPT_TYPES } from '../../src/modules/legacy-erp/receipt-types.config';
import { documentVatTotals } from '../../src/modules/legacy-erp/vat-calc';
import { vatLine as browserVatLine } from '../../../frontend/lib/legacy-erp/vat';
import { InvoiceLineService } from '../../src/modules/legacy-erp/invoice-line.service';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let receipts: InventoryReceiptService;
let invoices: InvoiceService;
let gl: GlReceiptService;
let journals: InvoiceJournalService;
let user: { id: string; companyId: string };
let actor: { userId: number; auditUserId: string; auditCompanyId: string };
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const row = async (sql: Prisma.Sql) => (await prisma.$queryRaw<any[]>(sql))[0];
const status = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e?.getStatus?.() ?? e?.message);
const message = (p: Promise<unknown>) => p.then(() => '', (e: any) => String(e?.message ?? e));
const SCREEN_KEYS = RECEIPT_TYPES.map((t) => screenKeyFor(t.receiptType));
let savedConfigs: any[] = [];
let savedVat: any[] = [];
/** Company 1's VAT accounts in the test database (null clears one). */
const setVat = (input: number | null, output: number | null) => prisma.$executeRaw(Prisma.sql`
  INSERT INTO "GL_VatAccountSetting" ("companyId", "inputVatAccountId", "outputVatAccountId") VALUES (1, ${input}::int, ${output}::int)
  ON CONFLICT ("companyId") DO UPDATE SET "inputVatAccountId" = EXCLUDED."inputVatAccountId", "outputVatAccountId" = EXCLUDED."outputVatAccountId"`);

// GL accounts (company 1) and the two current accounts.
const acc: Record<string, number> = {};
let supplier: number; // FI_Account with Supplier + Customer GL accounts
let unmapped: number; // FI_Account with neither
let warehouse: number;
let B: LegacyCompanyContext;

const glAccount = (code: string, name: string, inUse = 1, companyId = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${companyId}, ${uniq(code)}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const guard = new DeleteDependencyService(prisma);
  receipts = new InventoryReceiptService(prisma, new ApprovalService(prisma, audit), new LegacyMasterLookupService(prisma, guard), guard, new ReceiptTraceabilityService(prisma), audit);
  invoices = new InvoiceService(prisma, audit);
  gl = new GlReceiptService(prisma, guard, audit);
  journals = new InvoiceJournalService(prisma, invoices, gl, audit);
  const company = await prisma.company.create({ data: { name: `Journals ${RUN}` } });
  const u = await prisma.user.create({ data: { companyId: company.id, name: 'accountant', email: `acct-${RUN}@test.invalid`.toLowerCase(), password: 'x' } });
  user = { id: u.id, companyId: company.id };
  actor = { userId: USER, auditUserId: u.id, auditCompanyId: company.id };

  acc.inventory = await glAccount('1301-', 'Raw Material Inventory');
  acc.expense = await glAccount('5101-', 'Processing Charges');
  acc.revenue = await glAccount('4101-', 'Sales - Local');
  acc.payable = await glAccount('2101-', 'Trade Creditors');
  acc.receivable = await glAccount('1201-', 'Trade Debtors');
  acc.closed = await glAccount('9901-', 'Closed Account', 0);
  supplier = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
    VALUES (1, ${uniq('CS-')}, 'zain industries', ${acc.payable}, ${acc.receivable}, 0) RETURNING "RecId" as id`);
  unmapped = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('CS-')}, 'No GL Ltd', 0) RETURNING "RecId" as id`);
  warehouse = await one(Prisma.sql`INSERT INTO "IM_Warehouse" ("CompanyId", "WarehouseCode", "WarehouseName", "IsDeleted") VALUES (1, ${uniq('W')}, 'cutting store', 0) RETURNING "RecId" as id`);

  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };

  savedConfigs = await prisma.approvalConfiguration.findMany({ where: { screenKey: { in: SCREEN_KEYS } } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: SCREEN_KEYS } } });
  // Company 1's VAT setting (test database): saved, cleared for the suite, put back in after().
  savedVat = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "inputVatAccountId" i, "outputVatAccountId" o FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
  await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
  acc.inputVat = await glAccount('1401-', 'Input VAT (test)');
  acc.outputVat = await glAccount('2401-', 'Output VAT (test)');
});
after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: SCREEN_KEYS } } });
  for (const c of savedConfigs) await prisma.approvalConfiguration.create({ data: c });
  await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
  if (savedVat.length) await setVat(savedVat[0].i, savedVat[0].o);
  await prisma.$disconnect();
});

const prefix = (type: number) => RECEIPT_TYPES.find((t) => t.receiptType === type)!.numberPrefix;
const item = (name = 'L.S Fleece') => one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('FAB-')}, ${name}, 'FABRIC', 0) RETURNING "RecId" as id`);
type LineSpec = { qty: number; price: number; account?: number | null; vatRate?: number; vatIncluded?: 0 | 1; gross?: number; name?: string };
/** Receipt lines saved the way the receipt grid sends them (itemTotal / netItemTotal computed client-side). */
async function receipt(type: number, lines: LineSpec[], currentAccountId = supplier) {
  const r: any = await receipts.create({ receiptDate: '2026-08-21', documentNo: 'DOC-1', currentAccountId, inWarehouseId: warehouse }, USER, type, prefix(type));
  for (const l of lines) {
    const q = l.gross && l.gross > 0 ? l.gross : l.qty;
    const itemTotal = q * l.price;
    const rate = l.vatRate ?? 0;
    const netItemTotal = l.vatIncluded ? itemTotal : itemTotal + itemTotal * (rate / 100);
    await receipts.createItem(r.id, {
      inventoryId: await item(l.name), quantity: l.qty, grossQuantity: l.gross, unitPrice: l.price, vatRate: rate, vatIncluded: l.vatIncluded ?? 0,
      itemTotal, netItemTotal, ...(l.account !== undefined ? { glAccountId: l.account } : {}),
    }, USER, type);
  }
  return Number(r.id);
}
/** An approved invoice of `type` over one receipt with `lines`. */
async function approvedInvoice(type: number, lines: LineSpec[], currentAccountId = supplier) {
  const rid = await receipt(type, lines, currentAccountId);
  const inv: any = await invoices.create(type, { inventoryReceiptId: rid, receiptDate: '2026-08-21' }, USER, user);
  await invoices.approve(Number(inv.id), type, user.id, user);
  return { id: Number(inv.id), no: inv.receiptNo as string, receiptId: rid };
}
const jvLines = (glId: number) => prisma.$queryRaw<any[]>(Prisma.sql`
  SELECT "AccountId"::int as a, "Debit"::float8 as d, "Credit"::float8 as c, "DocumentNo" as doc FROM "GL_ReceiptItem"
  WHERE "GLReceiptId" = ${glId} AND "IsDeleted" = 0 ORDER BY "ItemOrderNo"`);
const glCountFor = async (invoiceNo: string) => Number((await row(Prisma.sql`SELECT count(*)::int n FROM "GL_Receipt" WHERE "DocumentNo" = ${invoiceNo} AND "IsDeleted" = 0`)).n);
const link = async (invoiceId: number) => (await row(Prisma.sql`SELECT "GLReceiptId"::int as g FROM "IM_Invoice" WHERE "RecId" = ${invoiceId}`)).g;

describe('server-side amounts (computeInvoiceLine)', () => {
  test('exclusive VAT, inclusive VAT split, gross quantity basis, rounding to the amount precision', () => {
    assert.deepEqual(computeInvoiceLine({ quantity: 23, grossQuantity: null, unitPrice: 51000, vatRate: 18, vatIncluded: 0 }, 4),
      { itemTotal: 1173000, netItemTotal: 1384140, base: 11730000000, vat: 2111400000, gross: 13841400000 });
    // Inclusive: price already holds VAT — 118 at 18% = 100 base + 18 VAT (the grid stores no VAT for it).
    const inc = computeInvoiceLine({ quantity: 1, grossQuantity: 0, unitPrice: 118, vatRate: 18, vatIncluded: 1 }, 2);
    assert.deepEqual([inc.base, inc.vat, inc.gross, inc.netItemTotal], [10000, 1800, 11800, 118]);
    // Gross Quantity wins when > 0 (the receipt grid's rule).
    assert.equal(computeInvoiceLine({ quantity: 5, grossQuantity: 6, unitPrice: 10, vatRate: 0, vatIncluded: 0 }, 2).gross, 6000);
    // Per-line standard rounding; base + VAT = gross exactly, including inclusive lines.
    const r = computeInvoiceLine({ quantity: 3, grossQuantity: null, unitPrice: 0.33335, vatRate: 0, vatIncluded: 0 }, 4);
    assert.equal(r.base, 10001); // 1.00005 → 1.0001
    const odd = computeInvoiceLine({ quantity: 1, grossQuantity: null, unitPrice: 100, vatRate: 17, vatIncluded: 1 }, 2);
    assert.equal(odd.base + odd.vat, odd.gross);
    assert.deepEqual([odd.base, odd.vat], [8547, 1453]); // 85.47 + 14.53 = 100.00
  });
});

describe('JV entries per invoice type', () => {
  test('purchase (2): Dr each line account, Cr supplier with the gross; locked GL receipt linked to the invoice', async () => {
    const inv = await approvedInvoice(2, [{ qty: 10, price: 100, account: acc.inventory }, { qty: 2, price: 125, account: acc.expense }]);
    const res: any = await journals.createJournal(2, inv.id, actor);
    assert.equal(res.created, true);
    assert.match(res.glReceiptNo, /^\d{8}$/);
    assert.equal(await link(inv.id), res.glReceiptId, 'IM_Invoice.GLReceiptId');
    assert.deepEqual((await jvLines(res.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 1000, 0], [acc.expense, 250, 0], [acc.payable, 0, 1250]]);
    const h = await row(Prisma.sql`SELECT "ReceiptType" t, "DocumentNo" doc, to_char("ReceiptDate", 'YYYY-MM-DD') d, "Debit"::float8 dr, "Credit"::float8 cr, "IsLocked" l, "CompanyId" c FROM "GL_Receipt" WHERE "RecId" = ${res.glReceiptId}`);
    // The JV date is the invoice date exactly as the invoice screen shows it (its dateOnly of the API value).
    const shown = String(JSON.parse(JSON.stringify((await invoices.get(inv.id, 2)).receiptDate))).slice(0, 10);
    assert.deepEqual(h, { t: 1, doc: inv.no, d: shown, dr: 1250, cr: 1250, l: 1, c: 1 });
    assert.equal((await gl.get(res.glReceiptId)).receiptDate, shown, 'the GL screen shows the same date');
    // Reopened invoice: JV created; the GL receipt shows its source invoice.
    assert.deepEqual([res.invoice.journalStatus, res.invoice.glReceiptId, res.invoice.glReceiptNo], ['created', res.glReceiptId, res.glReceiptNo]);
    const g: any = await gl.get(res.glReceiptId);
    assert.deepEqual([g.readOnlyReason, g.resource?.resource, g.resource?.resourceNo, g.resource?.resourceType], ['posted', 'Invoice', inv.no, '2-Purchase Receipt']);
  });

  for (const [type, r] of Object.entries(INVOICE_JOURNAL_RULES)) {
    test(`type ${type} ${RECEIPT_TYPES.find((t) => t.receiptType === Number(type))!.label}: ${r.party} control account, ${r.isReturn ? 'return (swapped)' : 'normal'} sides`, async () => {
      const lineAccount = r.party === 'customer' ? acc.revenue : acc.inventory;
      const inv = await approvedInvoice(Number(type), [{ qty: 4, price: 25.5, account: lineAccount }]);
      const res: any = await journals.createJournal(Number(type), inv.id, actor);
      const party = r.party === 'supplier' ? acc.payable : acc.receivable;
      const lineDebit = (r.party === 'supplier') !== r.isReturn;
      assert.deepEqual((await jvLines(res.glReceiptId)).map((l) => [l.a, l.d, l.c]), [
        [lineAccount, lineDebit ? 102 : 0, lineDebit ? 0 : 102],
        [party, lineDebit ? 0 : 102, lineDebit ? 102 : 0],
      ]);
    });
  }

  test('a type with no accounting treatment (17 Warehouse Transfer) is refused; nothing is created', async () => {
    const inv = await approvedInvoice(17, [{ qty: 1, price: 10, account: acc.inventory }]);
    assert.equal(await status(journals.createJournal(17, inv.id, actor)), 422);
    assert.match(await message(journals.createJournal(17, inv.id, actor)), /no accounting treatment/);
    assert.equal(await link(inv.id), null);
    assert.equal(await glCountFor(inv.no), 0);
  });
});

describe('refusals: mappings, VAT, unsupported amounts, tampering — never a partial JV', () => {
  test('missing line account, missing supplier mapping, inactive account: every problem listed, nothing written', async () => {
    const inv = await approvedInvoice(2, [{ qty: 1, price: 50, account: null }, { qty: 1, price: 70, account: acc.inventory }], unmapped);
    const before = Number((await row(Prisma.sql`SELECT count(*)::int n FROM "GL_Receipt"`)).n);
    const msg = await message(journals.createJournal(2, inv.id, actor));
    assert.match(msg, /line 1 .*has no GL Account/);
    assert.match(msg, /No GL Ltd has no Supplier GL Account/);
    assert.equal(Number((await row(Prisma.sql`SELECT count(*)::int n FROM "GL_Receipt"`)).n), before, 'no GL receipt at all');
    assert.equal(await link(inv.id), null);

    // An account deactivated after it was picked on the line.
    const inv2 = await approvedInvoice(2, [{ qty: 1, price: 70, account: acc.inventory }]);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_ReceiptItem" SET "GLAccountId" = ${acc.closed} WHERE "InventoryReceiptId" = ${inv2.receiptId}`);
    assert.match(await message(journals.createJournal(2, inv2.id, actor)), /Closed Account .* is inactive/);
    // Another company's account on a line.
    const foreign = await glAccount('7-', 'B account', 1, B.legacyCompanyId);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_ReceiptItem" SET "GLAccountId" = ${foreign} WHERE "InventoryReceiptId" = ${inv2.receiptId}`);
    assert.match(await message(journals.createJournal(2, inv2.id, actor)), /doesn't exist in this company's Chart of Accounts/);
    assert.equal(await glCountFor(inv2.no), 0);
  });

  test('VAT (exclusive or inclusive) is refused while the company has no VAT account set; only the side the invoice needs counts', async () => {
    const ex = await approvedInvoice(2, [{ qty: 23, price: 51000, vatRate: 18, account: acc.inventory }]);
    assert.match(await message(journals.createJournal(2, ex.id, actor)),
      /1 line\(s\) carry VAT, but this company has no Input VAT Account set — an accountant must set it in Finance ERP › General Ledger › Chart of Accounts › VAT Accounts/);
    const inc = await approvedInvoice(120, [{ qty: 1, price: 118, vatRate: 18, vatIncluded: 1, account: acc.revenue }]);
    assert.match(await message(journals.createJournal(120, inc.id, actor)), /no Output VAT Account set/);
    // An Output VAT Account doesn't post a purchase's VAT (and vice versa).
    await setVat(null, acc.outputVat);
    assert.match(await message(journals.createJournal(2, ex.id, actor)), /no Input VAT Account set/);
    await setVat(acc.inputVat, null);
    assert.match(await message(journals.createJournal(120, inc.id, actor)), /no Output VAT Account set/);
    // An inactive VAT account is refused like any other account.
    await setVat(acc.closed, null);
    assert.match(await message(journals.createJournal(2, ex.id, actor)), /Closed Account \(the Input VAT Account\) is inactive/);
    await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
    assert.equal(await glCountFor(ex.no) + await glCountFor(inc.no), 0);
  });

  test('with the VAT accounts set: purchase Dr line base + Dr Input VAT, Cr supplier gross; sale Cr Output VAT; returns swap; inclusive VAT split; balanced', async () => {
    await setVat(acc.inputVat, acc.outputVat);
    try {
      // Purchase, exclusive 18%: 23 × 51,000 = 1,173,000 + 211,140 VAT = 1,384,140.
      const p = await approvedInvoice(2, [{ qty: 23, price: 51000, vatRate: 18, account: acc.inventory }, { qty: 2, price: 125, account: acc.expense }]);
      const pj: any = await journals.createJournal(2, p.id, actor);
      assert.deepEqual((await jvLines(pj.glReceiptId)).map((l) => [l.a, l.d, l.c]),
        [[acc.inventory, 1173000, 0], [acc.expense, 250, 0], [acc.inputVat, 211140, 0], [acc.payable, 0, 1384390]]);
      // Sale, VAT inclusive: 118 at 18% → 100 revenue + 18 Output VAT; customer 118.
      const s = await approvedInvoice(120, [{ qty: 1, price: 118, vatRate: 18, vatIncluded: 1, account: acc.revenue }]);
      const sj: any = await journals.createJournal(120, s.id, actor);
      assert.deepEqual((await jvLines(sj.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.revenue, 0, 100], [acc.outputVat, 0, 18], [acc.receivable, 118, 0]]);
      // Purchase return: every side swapped, VAT included.
      const r = await approvedInvoice(122, [{ qty: 1, price: 100, vatRate: 10, account: acc.inventory }]);
      const rj: any = await journals.createJournal(122, r.id, actor);
      assert.deepEqual((await jvLines(rj.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 0, 100], [acc.inputVat, 0, 10], [acc.payable, 110, 0]]);
      for (const g of [pj, sj, rj]) {
        const h = await row(Prisma.sql`SELECT "Debit"::float8 d, "Credit"::float8 c FROM "GL_Receipt" WHERE "RecId" = ${g.glReceiptId}`);
        assert.equal(h.d, h.c, 'balanced');
      }
      // Reversal swaps the VAT line too.
      const rev: any = await journals.reverseJournal(2, p.id, actor);
      assert.deepEqual((await jvLines(rev.reversalGlReceiptId)).map((l) => [l.a, l.d, l.c]),
        [[acc.inventory, 0, 1173000], [acc.expense, 0, 250], [acc.inputVat, 0, 211140], [acc.payable, 1384390, 0]]);
      // Another company never uses company 1's setting (its own is not set).
      assert.equal((await row(Prisma.sql`SELECT count(*)::int n FROM "GL_VatAccountSetting" WHERE "companyId" = ${B.legacyCompanyId}`)).n, 0);
    } finally {
      await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
    }
  });

  test('party account shared with a posted item / VAT line is refused (amounts would cancel); unconfirmed policies are not enforced', async () => {
    const shared = /line 2 \(.*\) posts to GL account .*Trade Creditors, which is also CS-.*'s Supplier GL Account on this voucher — .*supplier balance \(payable\) wouldn't be recorded\. .*Accountant decision needed: a different account for that line, or a separate Supplier GL Account/;
    // Purchase: an item line on the supplier's own payable account.
    const a = await approvedInvoice(2, [{ qty: 1, price: 100, account: acc.inventory }, { qty: 2, price: 50, account: acc.payable }]);
    const msgA = await message(journals.createJournal(2, a.id, actor));
    assert.match(msgA, shared);
    assert.doesNotMatch(msgA, /line 1 /, 'only the line that shares the account is named');
    assert.equal(await glCountFor(a.no), 0);
    assert.equal(await link(a.id), null);
    // Sale: an item line on the customer's receivable account.
    const s = await approvedInvoice(120, [{ qty: 1, price: 100, account: acc.receivable }]);
    assert.match(await message(journals.createJournal(120, s.id, actor)), /also CS-.*'s Customer GL Account on this voucher — .*customer balance \(receivable\)/);
    assert.equal(await glCountFor(s.no), 0);
    // Purchase return and sales return: the same clash, sides swapped — refused the same way.
    const pr = await approvedInvoice(122, [{ qty: 1, price: 100, account: acc.payable }]);
    assert.match(await message(journals.createJournal(122, pr.id, actor)), /Supplier GL Account on this voucher — .*supplier balance \(payable\)/);
    const sr = await approvedInvoice(3, [{ qty: 1, price: 100, account: acc.receivable }]);
    assert.match(await message(journals.createJournal(3, sr.id, actor)), /Customer GL Account on this voucher — .*customer balance \(receivable\)/);
    assert.equal(await glCountFor(pr.no) + await glCountFor(sr.no), 0);
    await setVat(acc.payable, acc.outputVat);
    try {
      // The Input VAT Account set to the supplier's payable account.
      const v = await approvedInvoice(2, [{ qty: 1, price: 100, vatRate: 18, account: acc.inventory }]);
      assert.match(await message(journals.createJournal(2, v.id, actor)), /the Input VAT Account posts to GL account .*Trade Creditors, which is also .*Supplier GL Account on this voucher/);
      assert.equal(await glCountFor(v.no), 0);
      // ...but it isn't used (no VAT on the lines) → not a conflict; a zero-amount line isn't posted either.
      const z = await approvedInvoice(2, [{ qty: 1, price: 100, account: acc.inventory }, { qty: 0, price: 0, account: acc.payable }]);
      const zj: any = await journals.createJournal(2, z.id, actor);
      assert.deepEqual((await jvLines(zj.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 100, 0], [acc.payable, 0, 100]]);
      // Not enforced (accounting policy not confirmed): one account for Input and Output VAT, and
      // several item lines on one account.
      await setVat(acc.inputVat, acc.inputVat);
      const one2 = await approvedInvoice(2, [{ qty: 1, price: 100, vatRate: 10, account: acc.inventory }, { qty: 1, price: 50, account: acc.inventory }]);
      const oj: any = await journals.createJournal(2, one2.id, actor);
      assert.deepEqual((await jvLines(oj.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 100, 0], [acc.inventory, 50, 0], [acc.inputVat, 10, 0], [acc.payable, 0, 160]]);
    } finally {
      await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
    }
  });

  test('a party that is both supplier and customer — even with ONE GL account for both roles — posts purchases, sales and both returns', async () => {
    const control = await glAccount('2001-', 'Party control (test)');
    const both = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
      VALUES (1, ${uniq('CS-')}, 'buys and sells', ${control}, ${control}, 0) RETURNING "RecId" as id`);
    const post = async (type: number, account: number) => {
      const inv = await approvedInvoice(type, [{ qty: 2, price: 50, account }], both);
      const j: any = await journals.createJournal(type, inv.id, actor);
      assert.equal(j.created, true, `type ${type} posts`);
      return (await jvLines(j.glReceiptId)).map((l) => [l.a, l.d, l.c]);
    };
    assert.deepEqual(await post(2, acc.inventory), [[acc.inventory, 100, 0], [control, 0, 100]], 'purchase: Dr inventory, Cr party');
    assert.deepEqual(await post(120, acc.revenue), [[acc.revenue, 0, 100], [control, 100, 0]], 'sale: Cr revenue, Dr party');
    assert.deepEqual(await post(122, acc.inventory), [[acc.inventory, 0, 100], [control, 100, 0]], 'purchase return: swapped');
    assert.deepEqual(await post(3, acc.revenue), [[acc.revenue, 100, 0], [control, 0, 100]], 'sales return: swapped');
    // Separate supplier / customer accounts: only THIS voucher's control account is compared — a
    // sale line on the party's Supplier GL Account isn't a cancellation inside the sale voucher.
    const split = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
      VALUES (1, ${uniq('CS-')}, 'two accounts', ${acc.payable}, ${acc.receivable}, 0) RETURNING "RecId" as id`);
    const cross = await approvedInvoice(120, [{ qty: 1, price: 10, account: acc.payable }], split);
    assert.equal(((await journals.createJournal(120, cross.id, actor)) as any).created, true);
    // ...while the party's own clash within one voucher is still refused for the dual-role party.
    const clash = await approvedInvoice(2, [{ qty: 1, price: 10, account: control }], both);
    assert.match(await message(journals.createJournal(2, clash.id, actor)), /Party control \(test\), which is also .*Supplier GL Account on this voucher.*One GL account for a party's Supplier and Customer roles is fine/);
    assert.equal(await glCountFor(clash.no), 0);
  });

  test('discount, withholding, foreign currency and browser-tampered amounts are refused', async () => {
    const inv = await approvedInvoice(2, [{ qty: 2, price: 100, account: acc.inventory }]);
    const set = (sql: string) => prisma.$executeRawUnsafe(`UPDATE "IM_ReceiptItem" SET ${sql} WHERE "InventoryReceiptId" = ${inv.receiptId}`);
    await set(`"DiscountAmount" = 5`);
    assert.match(await message(journals.createJournal(2, inv.id, actor)), /carries a discount/);
    await set(`"DiscountAmount" = 0, "WithholdingAmount1" = 3`);
    assert.match(await message(journals.createJournal(2, inv.id, actor)), /withholding/);
    await set(`"WithholdingAmount1" = 0, "ForexId" = (SELECT MIN("RecId") FROM "MD_Forex")`);
    if (Number((await row(Prisma.sql`SELECT count(*)::int n FROM "MD_Forex"`)).n)) assert.match(await message(journals.createJournal(2, inv.id, actor)), /foreign currency/);
    // Stored totals that don't match quantity × price (what a tampered request would leave).
    await set(`"ForexId" = NULL, "ItemTotal" = 999, "NetItemTotal" = 999`);
    assert.match(await message(journals.createJournal(2, inv.id, actor)), /doesn't match quantity × price/);
    assert.equal(await glCountFor(inv.no), 0);
  });

  test('an unapproved invoice is refused (409); another company cannot reach the invoice (404)', async () => {
    const rid = await receipt(2, [{ qty: 1, price: 10, account: acc.inventory }]);
    const inv: any = await invoices.create(2, { inventoryReceiptId: rid, receiptDate: '2026-08-21' }, USER, user);
    assert.equal(await status(journals.createJournal(2, Number(inv.id), actor)), 409);
    await invoices.approve(Number(inv.id), 2, user.id, user);
    assert.equal(await status(runAsLegacyCompany(B, () => journals.createJournal(2, Number(inv.id), actor))), 404);
    assert.equal(await status(runAsLegacyCompany(B, () => journals.reverseJournal(2, Number(inv.id), actor))), 404);
    assert.equal(await link(Number(inv.id)), null);
  });
});

describe('idempotency, concurrency, rollback', () => {
  test('a repeated request returns the same JV; 6 parallel requests create exactly one', async () => {
    const inv = await approvedInvoice(2, [{ qty: 3, price: 40, account: acc.inventory }]);
    const first: any = await journals.createJournal(2, inv.id, actor);
    const again: any = await journals.createJournal(2, inv.id, actor);
    assert.deepEqual([again.created, again.glReceiptId], [false, first.glReceiptId]);

    const inv2 = await approvedInvoice(2, [{ qty: 3, price: 40, account: acc.inventory }]);
    const all: any[] = await Promise.all(Array.from({ length: 6 }, () => journals.createJournal(2, inv2.id, actor)));
    assert.equal(new Set(all.map((r) => r.glReceiptId)).size, 1);
    assert.equal(all.filter((r) => r.created).length, 1);
    assert.equal(await glCountFor(inv2.no), 1);
  });

  test('a failure after the GL receipt is written rolls everything back (no orphan voucher, no link)', async () => {
    const inv = await approvedInvoice(2, [{ qty: 1, price: 80, account: acc.inventory }]);
    class FailingGl extends GlReceiptService {
      override async insertGenerated(...args: Parameters<GlReceiptService['insertGenerated']>): Promise<{ id: number; receiptNo: string; lineIds: number[] }> {
        await super.insertGenerated(...args);
        throw new Error('simulated failure after insert');
      }
    }
    const failing = new InvoiceJournalService(prisma, invoices, new FailingGl(prisma, new DeleteDependencyService(prisma), new AuditService(prisma)), new AuditService(prisma));
    const line = await row(Prisma.sql`SELECT "RecId"::int as id FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${inv.receiptId}`);
    await assert.rejects(failing.createJournal(2, inv.id, actor), /simulated failure/);
    assert.equal(await glCountFor(inv.no), 0);
    assert.equal(await link(inv.id), null);
    assert.equal((await row(Prisma.sql`SELECT count(*)::int n FROM "GL_ReceiptItemSourceSnapshot" WHERE "sourceReceiptItemId" = ${line.id}`)).n, 0, 'no orphan item snapshot');
  });
});

describe('frozen invoice and locked JV', () => {
  test('with a live JV: invoice edit / delete / unapprove / attachments refused; receipt delete and line edits refused; every manual GL route refused', async () => {
    const inv = await approvedInvoice(2, [{ qty: 2, price: 60, account: acc.inventory }]);
    const { glReceiptId } = await journals.createJournal(2, inv.id, actor);
    assert.match(await message(invoices.unapprove(inv.id, 2, user.id, user)), /has journal voucher .* reverse the JV/);
    assert.match(await message(invoices.update(inv.id, 2, { documentNo: 'X' }, USER, user)), /reverse the JV/);
    assert.match(await message(invoices.remove(inv.id, 2, USER, user)), /reverse the JV/);
    assert.equal(await status(invoices.assertAttachable(inv.id, 2, true)), 409);
    assert.equal((await invoices.get(inv.id, 2)).isApproved, 1, 'still approved');
    // Receipt side (existing guards, through the shared service every receipt endpoint uses).
    assert.equal(await status(receipts.remove(inv.receiptId, USER, 2)), 409);
    const [line] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId"::int as id FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${inv.receiptId}`);
    assert.equal(await status(receipts.updateItem(line.id, { unitPrice: 1 }, USER, inv.receiptId, 2)), 409);
    // GL side: the generated voucher is locked for every manual-entry route.
    const [gline] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId"::int as id FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${glReceiptId} LIMIT 1`);
    const glActor = { userId: USER };
    assert.deepEqual([
      await status(gl.update(glReceiptId, { explanation: 'x' }, glActor)),
      await status(gl.createItem(glReceiptId, { accountId: acc.inventory, debit: 1 }, glActor)),
      await status(gl.updateItem(glReceiptId, gline.id, { debit: 1 }, glActor)),
      await status(gl.removeItem(glReceiptId, gline.id, glActor)),
      await status(gl.remove(glReceiptId, glActor)),
    ], [409, 409, 409, 409, 409]);
    assert.equal(Number((await row(Prisma.sql`SELECT "Debit"::float8 d FROM "GL_Receipt" WHERE "RecId" = ${glReceiptId}`)).d), 120, 'unchanged');
  });

  test('the manual GL receipt workflow is unchanged (editable, deletable)', async () => {
    const r: any = await gl.create({ receiptDate: '2026-08-21' }, { userId: USER });
    const l: any = await gl.createItem(r.id, { accountId: acc.inventory, debit: 5 }, { userId: USER });
    await gl.updateItem(r.id, l.id, { debit: 6 }, { userId: USER });
    assert.equal((await gl.get(r.id)).readOnlyReason, null);
    await gl.remove(r.id, { userId: USER });
  });
});

describe('reversal and audit history', () => {
  test('reverse: a locked reversing voucher (swapped), original kept and locked, ledger nets to zero, invoice reopened and re-journalled', async () => {
    const inv = await approvedInvoice(2, [{ qty: 5, price: 20, account: acc.expense }]);
    const jv: any = await journals.createJournal(2, inv.id, actor);
    const balanceBefore = await gl.accountBalance(acc.expense);
    const rev: any = await journals.reverseJournal(2, inv.id, actor);
    assert.equal(rev.reversedGlReceiptId, jv.glReceiptId);
    assert.deepEqual((await jvLines(rev.reversalGlReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.expense, 0, 100], [acc.payable, 100, 0]]);
    const [orig, reversal] = await Promise.all([gl.get(jv.glReceiptId), gl.get(rev.reversalGlReceiptId)]);
    assert.deepEqual([orig.readOnlyReason, reversal.readOnlyReason], ['posted', 'posted']);
    assert.equal(reversal.explanation, `Reversal of JV ${jv.glReceiptNo} (Invoice ${inv.no})`);
    assert.deepEqual((await jvLines(jv.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.expense, 100, 0], [acc.payable, 0, 100]], 'original untouched');
    const balanceAfter = await gl.accountBalance(acc.expense);
    assert.equal(Number((balanceAfter.debit - balanceAfter.credit).toFixed(6)), Number((balanceBefore.debit - balanceBefore.credit - 100).toFixed(6)), 'the JV and its reversal net to zero');
    // Invoice unlinked → can be unapproved, corrected, approved and journalled again.
    assert.equal(rev.invoice.journalStatus, 'pending');
    assert.equal(await link(inv.id), null);
    assert.equal(await status(journals.reverseJournal(2, inv.id, actor)), 409, 'nothing left to reverse');
    await invoices.unapprove(inv.id, 2, user.id, user);
    await invoices.approve(inv.id, 2, user.id, user);
    const again: any = await journals.createJournal(2, inv.id, actor);
    assert.notEqual(again.glReceiptId, jv.glReceiptId);
    // Locked history cannot be deleted.
    assert.equal(await status(gl.remove(jv.glReceiptId, { userId: USER })), 409);
    assert.equal(await status(gl.remove(rev.reversalGlReceiptId, { userId: USER })), 409);
    // Audit trail: JV posted, reversed, posted again — on the invoice, and on each GL receipt.
    await new Promise((r) => setTimeout(r, 200));
    const logs = await prisma.auditLog.findMany({ where: { entityType: 'IM_Invoice', entityId: String(inv.id) }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(logs.map((l) => l.action).filter((a) => a === 'post' || a === 'cancel'), ['post', 'cancel', 'post']);
    const glLogs = await prisma.auditLog.count({ where: { entityType: 'GLReceipt', entityId: { in: [String(jv.glReceiptId), String(rev.reversalGlReceiptId), String(again.glReceiptId)] } } });
    assert.equal(glLogs, 3);
  });
});

describe('JV item columns: invoice line details as posted (GL_ReceiptItemSourceSnapshot)', () => {
  const pick = (l: any) => ({
    sourceItemId: l.sourceItemId, itemCode: l.itemCode, itemName: l.itemName, colorCode: l.colorCode, colorName: l.colorName, variant1Name: l.variant1Name,
    unitCode: l.unitCode, grossQuantity: l.grossQuantity, quantity: l.quantity, unitPrice: l.unitPrice, vatIncluded: l.vatIncluded, vatRate: l.vatRate,
    itemTotal: l.itemTotal, discountRate: l.discountRate, discountAmount: l.discountAmount, netItemTotal: l.netItemTotal,
  });
  const variantRow = (lineId: number, inventoryId: number, itemVariantId: number, qty: number) => prisma.$executeRaw(Prisma.sql`
    INSERT INTO "IM_ReceiptItemVariant" ("InventoryReceiptItemId", "InventoryId", "InventoryVariantId", "Quantity", "IsDeleted") VALUES (${lineId}, ${inventoryId}, ${itemVariantId}, ${qty}, 0)`);
  const snapshotCount = async (glId: number) => Number((await row(Prisma.sql`
    SELECT count(*)::int n FROM "GL_ReceiptItemSourceSnapshot" s JOIN "GL_ReceiptItem" i ON i."RecId" = s."glReceiptItemId" WHERE i."GLReceiptId" = ${glId}`)).n);

  test('each item line shows its own invoice line as posted; party line blank; amounts unchanged; locked; reversal copies it; later invoice edits and master renames never change old vouchers', async () => {
    const inv = await approvedInvoice(2, [{ qty: 10, price: 100, account: acc.inventory, gross: 12 }, { qty: 2, price: 125, account: acc.expense }]);
    // The two test receipt lines (created by this test), enriched the way the receipt grid stores
    // them: UnitId -> MD_UnitSetItem, ColorCardId -> ColorCard, IM_ReceiptItemVariant -> IM_ItemVariant -> IM_VariantItem.
    const src = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."RecId"::int as id, i."InventoryId"::int as inv, it."InventoryCode" as code FROM "IM_ReceiptItem" i JOIN "IM_Item" it ON it."RecId" = i."InventoryId"
      WHERE i."InventoryReceiptId" = ${inv.receiptId} AND i."IsDeleted" = 0 ORDER BY i."RecId"`);
    assert.equal(src.length, 2);
    const unit = await one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "UnitName", "IsDeleted") VALUES (${uniq('KG').slice(0, 20)}, 'Kilogram', 0) RETURNING "RecId" as id`);
    const unitCode = (await row(Prisma.sql`SELECT "UnitCode" u FROM "MD_UnitSetItem" WHERE "RecId" = ${unit}`)).u;
    const color = await prisma.colorCard.create({ data: { code: uniq('NAVY-'), name: 'Navy', color: '#000080', branchId: 'test' } });
    const medium = await one(Prisma.sql`INSERT INTO "IM_VariantItem" ("CompanyId", "ItemCode", "ItemName", "IsDeleted") VALUES (1, ${uniq('M').slice(0, 20)}, 'Medium', 0) RETURNING "RecId" as id`);
    const iv0 = await one(Prisma.sql`INSERT INTO "IM_ItemVariant" ("InventoryId", "Variant1Id", "InUse", "IsDeleted") VALUES (${src[0].inv}, ${medium}, 1, 0) RETURNING "RecId" as id`);
    const iv1 = await one(Prisma.sql`INSERT INTO "IM_ItemVariant" ("InventoryId", "Variant1Id", "InUse", "IsDeleted") VALUES (${src[1].inv}, ${medium}, 1, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_ReceiptItem" SET "UnitId" = ${unit}, "ColorCardId" = ${color.id} WHERE "RecId" = ${src[0].id}`);
    await variantRow(src[0].id, src[0].inv, iv0, 12);
    await variantRow(src[1].id, src[1].inv, iv1, 1); // two variant rows on line 2 → "Multiple" (the invoice grid's rule)
    await variantRow(src[1].id, src[1].inv, iv1, 1);

    const jv: any = await journals.createJournal(2, inv.id, actor);
    assert.equal(jv.created, true);
    // Amounts and accounts exactly as before the item columns (Gross Quantity 12 × 100 posts).
    assert.deepEqual((await jvLines(jv.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 1200, 0], [acc.expense, 250, 0], [acc.payable, 0, 1450]]);
    const stored = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."SourceId"::int as s, s."sourceReceiptItemId"::int as snap, s."companyId" as c FROM "GL_ReceiptItem" i
      LEFT JOIN "GL_ReceiptItemSourceSnapshot" s ON s."glReceiptItemId" = i."RecId" WHERE i."GLReceiptId" = ${jv.glReceiptId} AND i."IsDeleted" = 0 ORDER BY i."ItemOrderNo"`);
    assert.deepEqual(stored.map((r) => [r.s, r.snap, r.c]), [[src[0].id, src[0].id, 1], [src[1].id, src[1].id, 1], [null, null, null]],
      'one snapshot per item line, of the company, keyed to its own receipt line; none on the party line');

    const posted0 = {
      sourceItemId: src[0].id, itemCode: src[0].code, itemName: 'L.S Fleece', colorCode: color.code, colorName: 'Navy', variant1Name: 'Medium',
      unitCode, grossQuantity: 12, quantity: 10, unitPrice: 100, vatIncluded: 0, vatRate: 0, itemTotal: 1200, discountRate: null, discountAmount: null, netItemTotal: 1200,
    };
    const posted1 = {
      sourceItemId: src[1].id, itemCode: src[1].code, itemName: 'L.S Fleece', colorCode: null, colorName: null, variant1Name: 'Multiple',
      unitCode: null, grossQuantity: null, quantity: 2, unitPrice: 125, vatIncluded: 0, vatRate: 0, itemTotal: 250, discountRate: null, discountAmount: null, netItemTotal: 250,
    };
    const lines: any[] = await gl.listItems(jv.glReceiptId);
    assert.equal((await gl.get(jv.glReceiptId)).hasInvoiceLines, true);
    assert.deepEqual(pick(lines[0]), posted0);
    assert.deepEqual(pick(lines[1]), posted1);
    assert.deepEqual([lines[2].sourceItemId, lines[2].itemCode, lines[2].quantity], [null, null, null], 'party line: no item');
    assert.deepEqual(lines.map((l) => [l.debit, l.credit]), [[1200, 0], [250, 0], [0, 1450]], 'debit / credit untouched by the item columns');

    // The voucher stays locked: the item columns change nothing about what can be edited.
    assert.equal(await status(gl.updateItem(jv.glReceiptId, lines[0].id, { explanation: 'x' }, { userId: USER })), 409);
    assert.equal(await status(gl.removeItem(jv.glReceiptId, lines[0].id, { userId: USER })), 409);

    // Reversal copies each line's snapshot: the same posted details, swapped amounts.
    const rev: any = await journals.reverseJournal(2, inv.id, actor);
    const revLines: any[] = await gl.listItems(rev.reversalGlReceiptId);
    assert.deepEqual([pick(revLines[0]), pick(revLines[1])], [posted0, posted1]);
    assert.deepEqual(revLines.map((l) => [l.debit, l.credit]), [[0, 1200], [0, 250], [1450, 0]]);
    assert.equal(await snapshotCount(rev.reversalGlReceiptId), 2, 'its own rows (the original\'s are not shared)');
    assert.equal((await gl.get(rev.reversalGlReceiptId)).hasInvoiceLines, true);

    // The invoice is corrected after the reversal: price 100 → 90, item renamed, color renamed,
    // unit removed, Variant1 removed — then approved and journalled again.
    await invoices.unapprove(inv.id, 2, user.id, user);
    await receipts.updateItem(src[0].id, { unitPrice: 90, itemTotal: 1080, netItemTotal: 1080, unitId: null }, USER, inv.receiptId, 2);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_Item" SET "InventoryName" = 'Renamed Fleece' WHERE "RecId" = ${src[0].inv}`);
    await prisma.colorCard.update({ where: { id: color.id }, data: { name: 'Midnight' } });
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_ReceiptItemVariant" SET "IsDeleted" = 1 WHERE "InventoryReceiptItemId" = ${src[0].id}`);
    await invoices.approve(inv.id, 2, user.id, user);
    const again: any = await journals.createJournal(2, inv.id, actor);
    assert.deepEqual((await jvLines(again.glReceiptId)).map((l) => [l.a, l.d, l.c]), [[acc.inventory, 1080, 0], [acc.expense, 250, 0], [acc.payable, 0, 1330]]);

    // The original JV and its reversal still show exactly what they posted…
    assert.deepEqual(pick((await gl.listItems(jv.glReceiptId))[0]), posted0, 'original JV: unchanged');
    assert.deepEqual(pick((await gl.listItems(rev.reversalGlReceiptId))[0]), posted0, 'reversal: unchanged');
    // …while the new JV shows the corrected line.
    assert.deepEqual(pick((await gl.listItems(again.glReceiptId))[0]), {
      ...posted0, itemName: 'Renamed Fleece', colorName: 'Midnight', variant1Name: null, unitCode: null, unitPrice: 90, itemTotal: 1080, netItemTotal: 1080,
    });
    // Line-to-line mapping holds on every voucher: each snapshot names the receipt line its GL line came from.
    for (const g of [jv.glReceiptId, rev.reversalGlReceiptId, again.glReceiptId]) {
      assert.deepEqual((await gl.listItems(g)).map((l: any) => l.sourceItemId), [src[0].id, src[1].id, null]);
    }
  });

  test('a consolidated invoice (two receipts): every JV line maps to its own receipt and line', async () => {
    const r1 = await receipt(2, [{ qty: 1, price: 10, account: acc.inventory }, { qty: 3, price: 5, account: acc.expense }]);
    const r2 = await receipt(2, [{ qty: 2, price: 7, account: acc.inventory }]);
    const inv: any = await invoices.create(2, { receiptDate: '2026-08-21', currentAccountId: supplier, inWarehouseId: warehouse, inventoryReceiptIds: [r1, r2] }, USER, user);
    await invoices.approve(Number(inv.id), 2, user.id, user);
    const jv: any = await journals.createJournal(2, Number(inv.id), actor);
    // The receipt lines in the JV's own order (the invoice's main receipt first, then by receipt / line).
    const expected = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."RecId"::int as id, x."ReceiptNo" as no FROM "IM_Invoice" v
      JOIN "IM_Receipt" x ON COALESCE(x."IsDeleted", 0) = 0 AND (x."InvoiceId" = v."RecId" OR x."RecId" = v."InventoryReceiptId")
      JOIN "IM_ReceiptItem" i ON i."InventoryReceiptId" = x."RecId" AND COALESCE(i."IsDeleted", 0) = 0
      WHERE v."RecId" = ${Number(inv.id)} ORDER BY (x."RecId" = v."InventoryReceiptId") DESC, x."RecId", i."ItemOrderNo", i."RecId"`);
    assert.equal(expected.length, 3);
    assert.equal(new Set(expected.map((e) => e.no)).size, 2, 'two receipts');
    const lines: any[] = await gl.listItems(jv.glReceiptId);
    assert.deepEqual(lines.slice(0, -1).map((l) => [l.sourceItemId, l.sourceReceiptNo, l.documentNo]), expected.map((e) => [e.id, e.no, e.no]));
    // Each JV line carries its own receipt line's quantity / price, and posts quantity × price.
    const actual = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId"::int as id, "Quantity"::float8 as q, "UnitPrice"::float8 as p FROM "IM_ReceiptItem" WHERE "RecId" IN (${Prisma.join(expected.map((e) => e.id))})`);
    const byId = new Map(actual.map((a) => [a.id, a]));
    for (const l of lines.slice(0, -1)) {
      const a = byId.get(l.sourceItemId);
      assert.deepEqual([l.quantity, l.unitPrice, l.debit], [a.q, a.p, a.q * a.p], `line of receipt line ${l.sourceItemId}`);
    }
    assert.deepEqual(lines.slice(0, -1).map((l) => [l.quantity, l.unitPrice]).sort(), [[1, 10], [2, 7], [3, 5]], 'the three distinct lines, none duplicated');
    assert.equal(lines.at(-1).sourceItemId, null);
    assert.equal(lines.at(-1).credit, 39);
  });

  test('manual GL receipts: no snapshot, no invoice columns; SourceId alone or another company\'s snapshot is never shown', async () => {
    const r: any = await gl.create({ receiptDate: '2026-08-21' }, { userId: USER });
    // A manual line can't set SourceId (not an accepted field) and gets no snapshot.
    const l: any = await gl.createItem(r.id, { accountId: acc.inventory, debit: 5, sourceItemId: 1, SourceId: 1, snapshot: { itemCode: 'X' } } as any, { userId: USER });
    assert.equal((await row(Prisma.sql`SELECT "SourceId" s FROM "GL_ReceiptItem" WHERE "RecId" = ${l.id}`)).s, null);
    assert.deepEqual([l.sourceItemId, l.itemCode], [null, null]);
    assert.equal(await snapshotCount(r.id), 0);
    assert.equal((await gl.get(r.id)).hasInvoiceLines, false);
    // A SourceId written by some other process shows nothing: details come only from a snapshot.
    const inv = await approvedInvoice(2, [{ qty: 1, price: 1, account: acc.inventory }]);
    const other = await row(Prisma.sql`SELECT "RecId"::int as id FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${inv.receiptId}`);
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_ReceiptItem" SET "SourceId" = ${other.id} WHERE "RecId" = ${l.id}`);
    assert.deepEqual(((await gl.listItems(r.id)) as any[]).map((x) => [x.sourceItemId, x.itemCode]), [[null, null]]);
    // A snapshot row of another company is ignored (company isolation of the join).
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "GL_ReceiptItemSourceSnapshot" ("glReceiptItemId", "companyId", "sourceReceiptItemId", "itemCode") VALUES (${l.id}, ${B.legacyCompanyId}, ${other.id}, 'FOREIGN')`);
    assert.deepEqual(((await gl.listItems(r.id)) as any[]).map((x) => [x.sourceItemId, x.itemCode]), [[null, null]]);
    assert.equal((await gl.get(r.id)).hasInvoiceLines, false);
    await gl.remove(r.id, { userId: USER });
  });
});

describe('long texts: GL line Explanation is varchar(100) (legacy UdtExpLong)', () => {
  // The reported case: a 12-character code + an 88-character item name = 103 characters.
  const LONG_NAME = 'Cotton Carded Yarn 20/1 CVC 60/40 Ring Spun for Knitting Fleece and Terry, Heather Grey 01'.slice(0, 88);
  const descriptions = (glId: number) => prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT "Explanation" e, "Debit"::float8 d, "Credit"::float8 c FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${glId} AND "IsDeleted" = 0 ORDER BY "ItemOrderNo"`);

  test('a long item name: the JV is created; the line text fits 100 characters (shortened with …); the full name stays in the line\'s Item Name column', async () => {
    assert.equal(LONG_NAME.length, 88);
    const inv = await approvedInvoice(2, [{ qty: 21, price: 97, account: acc.inventory, name: LONG_NAME }]);
    const jv: any = await journals.createJournal(2, inv.id, actor);
    assert.equal(jv.created, true);
    const [itemLine, party] = await descriptions(jv.glReceiptId);
    assert.ok(itemLine.e.length <= 100, `${itemLine.e.length} characters`);
    assert.match(itemLine.e, /^FAB-\S+ - Cotton Carded Yarn .*…$/);
    assert.deepEqual([itemLine.d, party.c], [2037, 2037], 'amounts unchanged and balanced');
    const [shown]: any[] = await gl.listItems(jv.glReceiptId);
    assert.equal(shown.itemName, LONG_NAME, 'full item name kept on the JV line (item columns)');
  });

  test('an invoice line explanation is kept whole; the item name gives way; a long supplier name fits too', async () => {
    const longSupplier = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "IsDeleted")
      VALUES (1, ${uniq('CS-')}, ${'Zain Industries (Private) Limited — Spinning, Weaving, Knitting, Dyeing and Finishing Division, Faisalabad'}, ${acc.payable}, 0) RETURNING "RecId" as id`);
    const inv = await approvedInvoice(2, [{ qty: 1, price: 50, account: acc.inventory, name: LONG_NAME }], longSupplier);
    const note = 'Rate as per contract SC-2026-118 dated 2026-08-01, freight included, payment 60 days from receipt';
    const line = await row(Prisma.sql`SELECT i."RecId"::int as id FROM "IM_ReceiptItem" i WHERE i."InventoryReceiptId" = ${inv.receiptId}`);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_ReceiptItem" SET "Explanation" = ${note} WHERE "RecId" = ${line.id}`); // this test's own line
    const jv: any = await journals.createJournal(2, inv.id, actor);
    const [itemLine, party] = await descriptions(jv.glReceiptId);
    assert.ok(itemLine.e.length <= 100 && itemLine.e.endsWith(note), `explanation kept whole: "${itemLine.e}"`);
    assert.ok(party.e.length <= 100 && party.e.endsWith('…'), `supplier line: "${party.e}"`);
    assert.equal(party.c, 50);
  });

  test('a value that still doesn\'t fit its column is refused by name (no partial JV), not as a database error', async () => {
    await assert.rejects(
      prisma.$transaction((tx) => gl.insertGenerated(tx, { receiptDate: '2026-08-21', documentNo: 'X'.repeat(51), explanation: null },
        [{ accountId: acc.inventory, costCenterId: null, explanation: null, manufacturingOrderNo: null, documentNo: null, debit: '1', credit: '0' },
          { accountId: acc.payable, costCenterId: null, explanation: 'Y'.repeat(101), manufacturingOrderNo: null, documentNo: null, debit: '0', credit: '1' }], USER)),
      (e: any) => /Document No is 51 characters — at most 50/.test(e.message) && /Line 2 Explanation is 101 characters — at most 100/.test(e.message),
    );
  });
});

describe('VAT calculation (vat-calc.ts) and invoice header totals', () => {
  const line = (q: number, p: number, rate: number | null, inclusive: 0 | 1, gross: number | null = null) =>
    computeInvoiceLine({ quantity: q, grossQuantity: gross, unitPrice: p, vatRate: rate, vatIncluded: inclusive }, 4);
  const amounts = (a: { base: number; vat: number; gross: number }) => [a.base / 1e4, a.vat / 1e4, a.gross / 1e4];

  test('Exclusive and Inclusive at 18% and 5%; zero and blank rate; gross quantity; base + VAT = gross', () => {
    assert.deepEqual(amounts(line(10, 100, 18, 0)), [1000, 180, 1180], 'exclusive 18%');
    assert.deepEqual(amounts(line(10, 100, 5, 0)), [1000, 50, 1050], 'exclusive 5%');
    assert.deepEqual(amounts(line(1, 1180, 18, 1)), [1000, 180, 1180], 'inclusive 18%: VAT = gross × 18/118');
    assert.deepEqual(amounts(line(1, 105, 5, 1)), [100, 5, 105], 'inclusive 5%');
    assert.deepEqual(amounts(line(3, 33.33, 0, 0)), [99.99, 0, 99.99], 'zero rate');
    assert.deepEqual(amounts(line(3, 33.33, null, 1)), [99.99, 0, 99.99], 'blank rate, inclusive: no VAT');
    assert.deepEqual(amounts(line(2, 10, 18, 0, 3)), [30, 5.4, 35.4], 'gross quantity drives the amount');
    // Rounding: per line, half-up at the Amount precision; inclusive VAT rounded first, base = gross − VAT.
    const r = line(1, 99.99, 18, 1); // 99.99 × 18 / 118 = 15.25271…
    assert.deepEqual(amounts(r), [84.7373, 15.2527, 99.99]);
    assert.equal(r.base + r.vat, r.gross);
    const t = computeInvoiceLine({ quantity: 1, grossQuantity: null, unitPrice: 0.01, vatRate: 18, vatIncluded: 0 }, 2);
    assert.deepEqual([t.base, t.vat, t.gross], [1, 0, 1], '2 decimals: 0.0018 VAT rounds to 0.00');
  });

  test('exact-halfway rounding: half-up per line; Inclusive rounds VAT first; server = browser (lib/legacy-erp/vat.ts)', () => {
    const cases: Array<[number, number, 0 | 1, number, [number, number, number]]> = [
      [0.75, 100, 1, 2, [0.37, 0.38, 0.75]], // VAT 0.375 → 0.38
      [3, 100, 1, 0, [1, 2, 3]],               // VAT 1.5 → 2
      [0.5, 25, 0, 2, [0.5, 0.13, 0.63]],      // VAT 0.125 → 0.13
    ];
    for (const [amount, rate, inclusive, decimals, expected] of cases) {
      const s = computeInvoiceLine({ quantity: 1, grossQuantity: null, unitPrice: amount, vatRate: rate, vatIncluded: inclusive }, decimals);
      const f = 10 ** decimals;
      assert.deepEqual([s.base / f, s.vat / f, s.gross / f], expected, `server ${amount} @ ${rate}% ${inclusive ? 'I' : 'E'} / ${decimals}dp`);
      const b = browserVatLine({ quantity: 1, grossQuantity: null, unitPrice: amount, vatRate: rate, vatIncluded: inclusive }, decimals);
      assert.deepEqual([b.base, b.vat, b.gross], expected, 'browser gives the same');
    }
  });

  test('document totals = Σ per-line rounded base / VAT / gross over mixed rates and modes (never Grand − Subtotal)', () => {
    const d = documentVatTotals([
      { quantity: 1, grossQuantity: null, unitPrice: 118, vatRate: 18, vatIncluded: 1 },
      { quantity: 2, grossQuantity: null, unitPrice: 100, vatRate: 5, vatIncluded: 0 },
      { quantity: 1, grossQuantity: null, unitPrice: 50, vatRate: 0, vatIncluded: 0 },
    ], 4);
    assert.deepEqual([d.subTotal, d.vatAmount, d.grandTotal], [350, 28, 378]);
  });

  test('an Inclusive invoice\'s stored header splits base and VAT and agrees with its JV; mixed rates too', async () => {
    await setVat(acc.inputVat, acc.outputVat);
    try {
      const inv = await approvedInvoice(2, [
        { qty: 1, price: 118, vatRate: 18, vatIncluded: 1, account: acc.inventory },
        { qty: 2, price: 100, vatRate: 5, account: acc.expense },
      ]);
      const h = await row(Prisma.sql`SELECT "SubTotal"::float8 s, "VatAmount"::float8 v, "GrandTotal"::float8 g FROM "IM_Invoice" WHERE "RecId" = ${inv.id}`);
      assert.deepEqual([h.s, h.v, h.g], [300, 28, 328], 'not VAT 10 / Subtotal 318 as before');
      const j: any = await journals.createJournal(2, inv.id, actor);
      const lines = await jvLines(j.glReceiptId);
      assert.equal(lines.find((l) => l.a === acc.inputVat).d, 28, 'JV VAT = header VAT');
      assert.equal(lines.find((l) => l.a === acc.payable).c, 328, 'JV party = header grand total');
    } finally {
      await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_VatAccountSetting" WHERE "companyId" = 1`);
    }
  });

  test('invoice line override (rate / mode) recomputes the line and the header; inheritance from the receipt line otherwise', async () => {
    const lineSvc = new InvoiceLineService(prisma, invoices, receipts, new LegacyMasterLookupService(prisma, new DeleteDependencyService(prisma)), new AuditService(prisma));
    const rid = await receipt(2, [{ qty: 10, price: 100, vatRate: 18, account: acc.inventory }]);
    const created: any = await invoices.create(2, { inventoryReceiptId: rid, receiptDate: '2026-08-21' }, USER, user);
    const inv = Number(created.id);
    const lineId = (await row(Prisma.sql`SELECT "RecId"::int as id FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${rid}`)).id;
    let h = await row(Prisma.sql`SELECT "SubTotal"::float8 s, "VatAmount"::float8 v, "GrandTotal"::float8 g FROM "IM_Invoice" WHERE "RecId" = ${inv}`);
    assert.deepEqual([h.s, h.v, h.g], [1000, 180, 1180], 'inherited from the receipt line');
    await lineSvc.updateLine(2, inv, lineId, { vatRate: 5, vatIncluded: 1 }, actor);
    h = await row(Prisma.sql`SELECT "SubTotal"::float8 s, "VatAmount"::float8 v, "GrandTotal"::float8 g FROM "IM_Invoice" WHERE "RecId" = ${inv}`);
    assert.deepEqual([h.s, h.v, h.g], [952.381, 47.619, 1000], 'override: inclusive 5% on 1000');
    const rl = await row(Prisma.sql`SELECT "VatRate"::float8 r, "VatIncluded"::int i FROM "IM_ReceiptItem" WHERE "RecId" = ${lineId}`);
    assert.deepEqual([rl.r, rl.i], [18, 0], 'the receipt line keeps its own VAT');
  });

  test('a saved / approved invoice\'s stored totals are never rewritten by reading it', async () => {
    const inv = await approvedInvoice(2, [{ qty: 1, price: 118, vatRate: 18, vatIncluded: 1, account: acc.inventory }]);
    // Simulate a historical invoice stored under the old rule (VAT 0, Subtotal 118).
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_Invoice" SET "SubTotal" = 118, "VatAmount" = 0 WHERE "RecId" = ${inv.id}`);
    const got: any = await invoices.get(inv.id, 2);
    assert.deepEqual([Number(got.subTotal), Number(got.vatAmount), Number(got.grandTotal)], [118, 0, 118]);
    const stored = await row(Prisma.sql`SELECT "SubTotal"::float8 s, "VatAmount"::float8 v FROM "IM_Invoice" WHERE "RecId" = ${inv.id}`);
    assert.deepEqual([stored.s, stored.v], [118, 0], 'unchanged in the database');
  });
});

describe('supplier/customer subledger (FI_PartyLedgerEntry) written with the JV', () => {
  const ledger = (glReceiptId: number) => prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT e."currentAccountId" as p, e."role", e."glAccountId" as a, e."debit"::float8 as d, e."credit"::float8 as c, e."sourceType" as s,
      e."invoiceId"::int as inv, e."reversesEntryId" as r, i."ItemOrderNo" as n
    FROM "FI_PartyLedgerEntry" e JOIN "GL_ReceiptItem" i ON i."RecId" = e."glReceiptItemId" WHERE e."glReceiptId" = ${glReceiptId} ORDER BY e."id"`);

  test('purchase, purchase return, sale and sales return: one entry on the party (control) line, right side and role', async () => {
    const cases: Array<[number, number, 'supplier' | 'customer', 'd' | 'c']> = [
      [2, acc.inventory, 'supplier', 'c'], [122, acc.inventory, 'supplier', 'd'], [120, acc.revenue, 'customer', 'd'], [3, acc.revenue, 'customer', 'c'],
    ];
    for (const [type, lineAcc, role, side] of cases) {
      const inv = await approvedInvoice(type, [{ qty: 2, price: 50, account: lineAcc }]);
      const j: any = await journals.createJournal(type, inv.id, actor);
      const e = await ledger(j.glReceiptId);
      assert.equal(e.length, 1, `type ${type}: exactly one entry`);
      assert.deepEqual([e[0].p, e[0].role, e[0].a, e[0][side], e[0].s, e[0].inv, e[0].n], [supplier, role, role === 'supplier' ? acc.payable : acc.receivable, 100, 'invoice', inv.id, 2],
        `type ${type}`);
    }
  });

  test('a dual-role party with ONE GL account: purchase and sale both recorded, nets in one party balance', async () => {
    const control = await glAccount('2002-', 'Dual control (subledger)');
    const both = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
      VALUES (1, ${uniq('CS-')}, 'dual subledger', ${control}, ${control}, 0) RETURNING "RecId" as id`);
    const p = await approvedInvoice(2, [{ qty: 1, price: 300, account: acc.inventory }], both);
    const s = await approvedInvoice(120, [{ qty: 1, price: 100, account: acc.revenue }], both);
    const pj: any = await journals.createJournal(2, p.id, actor);
    const sj: any = await journals.createJournal(120, s.id, actor);
    const [[pe], [se]] = [await ledger(pj.glReceiptId), await ledger(sj.glReceiptId)];
    assert.deepEqual([pe.role, pe.c, se.role, se.d], ['supplier', 300, 'customer', 100]);
    const [net] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT (SUM("debit") - SUM("credit"))::float8 as n FROM "FI_PartyLedgerEntry" WHERE "currentAccountId" = ${both}`);
    assert.equal(net.n, -200, 'we owe 300, they owe 100');
  });

  test('reversal mirrors the entry (linked), repeated / parallel JV requests write one entry', async () => {
    const inv = await approvedInvoice(2, [{ qty: 1, price: 75, account: acc.inventory }]);
    const results = await Promise.all(Array.from({ length: 4 }, () => journals.createJournal(2, inv.id, actor)));
    const jvId = (results[0] as any).glReceiptId;
    assert.equal((await ledger(jvId)).length, 1);
    const rev: any = await journals.reverseJournal(2, inv.id, actor);
    const [orig] = await ledger(jvId);
    const mirror = await ledger(rev.reversalGlReceiptId);
    assert.deepEqual(mirror.map((m) => [m.p, m.d, m.c, m.s]), [[supplier, 75, 0, 'invoice-reversal']]);
    const [link] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "reversesEntryId"::int as r FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" = ${rev.reversalGlReceiptId}`);
    const [origId] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT "id"::int as id FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" = ${jvId}`);
    assert.equal(link.r, origId.id);
    assert.ok(orig);
    const [rr] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT count(*)::int as n FROM "GL_ReceiptReversal" WHERE "originalGlReceiptId" = ${jvId} AND "reversalGlReceiptId" = ${rev.reversalGlReceiptId}`);
    assert.equal(rr.n, 1);
  });
});

describe('permissions', () => {
  const reflector = new Reflector();
  const resolve = (handler: keyof InvoiceController) =>
    resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [InvoiceController.prototype[handler] as any, InvoiceController]), 'POST');
  test('JV needs invoices:update + financial-receipts:create; reverse needs approval:approve + financial-receipts:create', () => {
    assert.deepEqual((resolve('createJournal') as any).permissions, [{ module: 'invoices', action: 'update' }, { module: 'financial-receipts', action: 'create' }]);
    assert.deepEqual((resolve('reverseJournal') as any).permissions, [{ module: 'approval', action: 'approve' }, { module: 'financial-receipts', action: 'create' }]);
  });
});
