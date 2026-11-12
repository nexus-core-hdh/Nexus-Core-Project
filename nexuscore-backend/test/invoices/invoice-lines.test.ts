// Invoice lines edited ON THE INVOICE (IM_InvoiceLine, invoice-line.service.ts): an unapproved
// invoice changes its own Quantity / Gross Quantity / Unit / Price / VAT / Color / GL Account /
// Explanation even when its receipt is APPROVED; the receipt line is never written (compared column
// by column); the invoice's grid, totals and JV use its own values; other invoices / receipts don't
// inherit them; approved invoices and invoices with a live JV stay locked; receipt-only fields,
// bad values, other companies' invoices and lines of other receipts are refused; consolidated
// invoices; relinking drops stale values; permissions. Throwaway test database only (`npm run test:invoices`).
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
import { InvoiceLineService } from '../../src/modules/legacy-erp/invoice-line.service';
import { InvoiceJournalService } from '../../src/modules/legacy-erp/invoice-journal.service';
import { GlReceiptService } from '../../src/modules/legacy-erp/gl-receipt.service';
import { InvoiceController } from '../../src/modules/legacy-erp/invoice.controller';
import { RECEIPT_TYPES } from '../../src/modules/legacy-erp/receipt-types.config';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let receipts: InventoryReceiptService;
let invoices: InvoiceService;
let lines: InvoiceLineService;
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
const acc: Record<string, number> = {};
let supplier: number;
let wh: number;
let B: LegacyCompanyContext;

const glAccount = (code: string, name: string, inUse = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (1, ${uniq(code)}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const guard = new DeleteDependencyService(prisma);
  const lookup = new LegacyMasterLookupService(prisma, guard);
  receipts = new InventoryReceiptService(prisma, new ApprovalService(prisma, audit), lookup, guard, new ReceiptTraceabilityService(prisma), audit);
  invoices = new InvoiceService(prisma, audit);
  lines = new InvoiceLineService(prisma, invoices, receipts, lookup, audit);
  journals = new InvoiceJournalService(prisma, invoices, new GlReceiptService(prisma, guard, audit), audit);
  const company = await prisma.company.create({ data: { name: `Invoice lines ${RUN}` } });
  const u = await prisma.user.create({ data: { companyId: company.id, name: 'clerk', email: `lines-${RUN}@test.invalid`.toLowerCase(), password: 'x' } });
  user = { id: u.id, companyId: company.id };
  actor = { userId: USER, auditUserId: u.id, auditCompanyId: company.id };
  acc.inventory = await glAccount('1301-', 'Raw Material Inventory');
  acc.expense = await glAccount('5101-', 'Processing Charges');
  acc.payable = await glAccount('2101-', 'Trade Creditors');
  acc.closed = await glAccount('9901-', 'Closed', 0);
  supplier = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "IsDeleted")
    VALUES (1, ${uniq('S-')}, 'Lines Supplier', ${acc.payable}, 0) RETURNING "RecId" as id`);
  wh = await one(Prisma.sql`INSERT INTO "IM_Warehouse" ("CompanyId", "WarehouseCode", "WarehouseName", "IsDeleted") VALUES (1, ${uniq('W')}, 'store', 0) RETURNING "RecId" as id`);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };
  savedConfigs = await prisma.approvalConfiguration.findMany({ where: { screenKey: { in: SCREEN_KEYS } } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: SCREEN_KEYS } } });
});
after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: SCREEN_KEYS } } });
  for (const c of savedConfigs) await prisma.approvalConfiguration.create({ data: c });
  await prisma.$disconnect();
});

const prefix = (type: number) => RECEIPT_TYPES.find((t) => t.receiptType === type)!.numberPrefix;
/** A saved Purchase Receipt with lines [qty, price] (account = acc.inventory), optionally approved. */
async function receipt(specs: Array<[number, number]>, approve = true) {
  const r: any = await receipts.create({ receiptDate: '2026-08-21', documentNo: 'DOC', currentAccountId: supplier, inWarehouseId: wh }, USER, 2, prefix(2));
  for (const [q, p] of specs) {
    const item = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('YRN-')}, 'Cotton Yarn', 'YARN', 0) RETURNING "RecId" as id`);
    await receipts.createItem(r.id, { inventoryId: item, quantity: q, unitPrice: p, vatRate: 0, vatIncluded: 0, itemTotal: q * p, netItemTotal: q * p, glAccountId: acc.inventory }, USER, 2);
  }
  if (approve) await receipts.approve(Number(r.id), user.id, undefined, 2, user.companyId);
  return Number(r.id);
}
const invoiceOf = async (receiptIds: number[]) => {
  const inv: any = await invoices.create(2, { receiptDate: '2026-08-21', currentAccountId: supplier, inWarehouseId: wh, inventoryReceiptIds: receiptIds }, USER, user);
  return { id: Number(inv.id), no: inv.receiptNo as string };
};
const receiptLineIds = async (receiptId: number) => (await prisma.$queryRaw<any[]>(Prisma.sql`
  SELECT "RecId"::int as id FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${receiptId} AND COALESCE("IsDeleted", 0) = 0 ORDER BY "RecId"`)).map((r) => r.id);
/** Every column of a receipt's lines (and the receipt header), for an exact before / after compare. */
const receiptState = async (receiptId: number) => JSON.stringify(await prisma.$queryRaw<any[]>(Prisma.sql`
  SELECT (SELECT to_jsonb(r) FROM "IM_Receipt" r WHERE r."RecId" = ${receiptId}) AS header,
    (SELECT jsonb_agg(to_jsonb(i) ORDER BY i."RecId") FROM "IM_ReceiptItem" i WHERE i."InventoryReceiptId" = ${receiptId}) AS lines`));
const pick = (l: any) => ({ quantity: l.quantity, grossQuantity: l.grossQuantity ?? null, unitPrice: l.unitPrice, vatIncluded: Number(l.vatIncluded), vatRate: l.vatRate,
  glAccountId: l.glAccountId, explanation: l.explanation ?? null, itemTotal: l.itemTotal, netItemTotal: l.netItemTotal, invoiceLine: l.invoiceLine });

describe('editing an invoice of an APPROVED receipt, on the invoice', () => {
  test('saves the invoice\'s own values; the approved receipt is byte-for-byte unchanged; totals follow; reopening shows them', async () => {
    const rid = await receipt([[10, 100], [5, 40]]);
    const [l1, l2] = await receiptLineIds(rid);
    const inv = await invoiceOf([rid]);
    assert.equal(Number((await invoices.get(inv.id, 2)).receiptApproved), 1, 'the receipt is approved');
    // The receipt's own route still refuses (unchanged rule).
    assert.equal(await status(receipts.updateItem(l1, { unitPrice: 1 }, USER, rid, 2)), 409);
    const beforeReceipt = await receiptState(rid);

    // The grid sends the whole line (as buildDto does): unchanged receipt-only fields are accepted.
    const saved: any = await lines.updateLine(2, inv.id, l1, {
      inventoryId: (await row(Prisma.sql`SELECT "InventoryId"::int as v FROM "IM_ReceiptItem" WHERE "RecId" = ${l1}`)).v,
      quantity: 12, unitPrice: 95, grossQuantity: 12.5, vatIncluded: 0, vatRate: 18, explanation: 'Invoiced at agreed rate', glAccountId: acc.expense,
      itemTotal: 999999, netItemTotal: 999999, // ignored: recomputed
    }, actor);
    // Gross Quantity wins when > 0 (the receipt grid's rule): 12.5 × 95 = 1187.5, + 18% VAT.
    assert.deepEqual(pick(saved), { quantity: 12, grossQuantity: 12.5, unitPrice: 95, vatIncluded: 0, vatRate: 18, glAccountId: acc.expense,
      explanation: 'Invoiced at agreed rate', itemTotal: 1187.5, netItemTotal: 1401.25, invoiceLine: true });
    assert.equal(saved.glAccountCode.startsWith('5101-'), true, 'account code shown for the invoice\'s own account');
    assert.equal(await receiptState(rid), beforeReceipt, 'receipt header and lines: every column unchanged');

    // Reopen: the invoice shows its own values for line 1, the receipt's for line 2.
    const shown: any[] = await lines.listLines(2, inv.id, rid);
    assert.deepEqual(shown.map((l) => [l.id, l.unitPrice, l.invoiceLine]), [[l1, 95, true], [l2, 40, false]]);
    // Header totals = Σ the invoice's effective lines (1187.5 + 200; VAT 213.75).
    const h: any = await invoices.get(inv.id, 2);
    assert.deepEqual([Number(h.subTotal), Number(h.grandTotal), Number(h.vatAmount)], [1387.5, 1601.25, 213.75]);
    assert.deepEqual([h.receipts[0].subTotal, h.receipts[0].grandTotal], [1387.5, 1601.25]);
    // A second edit updates the same row (one row per line).
    await lines.updateLine(2, inv.id, l1, { unitPrice: 90 }, actor);
    assert.equal((await row(Prisma.sql`SELECT count(*)::int n FROM "IM_InvoiceLine" WHERE "invoiceId" = ${inv.id}`)).n, 1);
    assert.deepEqual(pick((await lines.listLines(2, inv.id, rid))[0]), { ...pick(saved), unitPrice: 90, itemTotal: 1125, netItemTotal: 1327.5 });
    assert.equal(await receiptState(rid), beforeReceipt);
    // Approval stores the invoice's totals.
    await invoices.approve(inv.id, 2, user.id, user);
    assert.equal(Number((await invoices.get(inv.id, 2)).grandTotal), 1327.5 + 200);
  });

  test('approved invoice and invoice with a live JV stay locked; the receipt-only fields, bad values and foreign lines are refused', async () => {
    const rid = await receipt([[1, 10]]);
    const [l1] = await receiptLineIds(rid);
    const inv = await invoiceOf([rid]);
    const otherRid = await receipt([[1, 10]]);
    const [foreignLine] = await receiptLineIds(otherRid);
    const msg = (dto: any, line = l1) => message(lines.updateLine(2, inv.id, line, dto, actor));
    assert.match(await msg({ inventoryId: 999999 }), /Item can't be changed on the invoice/);
    assert.match(await msg({ workOrderReceiptItemId: 123 }), /Work Order can't be changed on the invoice/);
    assert.match(await msg({ specialCode: 'X' }), /Special Code can't be changed/);
    assert.match(await msg({ discountAmount: 5 }), /Not an invoice line field: discountAmount/);
    assert.match(await msg({ quantity: -1 }), /Quantity must be a number of 0 or more/);
    assert.match(await msg({ vatRate: 150 }), /VAT % must be between 0 and 100/);
    assert.match(await msg({ glAccountId: acc.closed }), /not an active account/);
    assert.match(await msg({ unitId: 987654321 }), /Unit 987654321 does not exist/);
    assert.match(await msg({ colorCardId: 'no-such-color' }), /Color does not exist/);
    assert.match(await msg({ explanation: 'x'.repeat(101) }), /at most 100 characters/);
    assert.equal(await status(lines.updateLine(2, inv.id, foreignLine, { unitPrice: 1 }, actor)), 404, 'a line of another receipt');
    assert.equal(await status(lines.listLines(2, inv.id, otherRid)), 404);
    assert.equal(await status(runAsLegacyCompany(B, () => lines.updateLine(2, inv.id, l1, { unitPrice: 1 }, actor))), 404, 'another company');
    assert.equal(await status(runAsLegacyCompany(B, () => lines.listLines(2, inv.id, rid))), 404);
    assert.equal((await row(Prisma.sql`SELECT count(*)::int n FROM "IM_InvoiceLine" WHERE "invoiceId" = ${inv.id}`)).n, 0, 'nothing stored by any refusal');

    await invoices.approve(inv.id, 2, user.id, user);
    assert.match(await msg({ unitPrice: 1 }), /is approved — unapprove it before changing its lines/);
    await invoices.unapprove(inv.id, 2, user.id, user);
    // A live JV (set up directly on this test's own invoice): locked.
    const gl = await one(Prisma.sql`INSERT INTO "GL_Receipt" ("CompanyId", "ReceiptType", "ReceiptNo", "IsDeleted") VALUES (1, 1, ${uniq('T')}, 0) RETURNING "RecId" as id`);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_Invoice" SET "GLReceiptId" = ${gl} WHERE "RecId" = ${inv.id}`);
    assert.match(await msg({ unitPrice: 1 }), /has journal voucher .* reverse the JV/);
    await prisma.$executeRaw(Prisma.sql`UPDATE "IM_Invoice" SET "GLReceiptId" = NULL WHERE "RecId" = ${inv.id}`);
  });

  test('other invoices and receipts never inherit an invoice\'s values (a new invoice after a delete starts from the receipt); relinking drops them', async () => {
    const rid = await receipt([[2, 50]]);
    const [l1] = await receiptLineIds(rid);
    const other = await receipt([[3, 30]]);
    const otherInv = await invoiceOf([other]);
    const otherBefore = await receiptState(other);
    const inv = await invoiceOf([rid]);
    await lines.updateLine(2, inv.id, l1, { unitPrice: 75 }, actor);
    assert.equal(await receiptState(other), otherBefore);
    assert.deepEqual((await lines.listLines(2, otherInv.id, other)).map((l: any) => [l.unitPrice, l.invoiceLine]), [[30, false]]);
    // Deleted invoice → a new invoice of the same receipt starts from the receipt's values.
    await invoices.remove(inv.id, 2, USER, user);
    const again = await invoiceOf([rid]);
    assert.deepEqual((await lines.listLines(2, again.id, rid)).map((l: any) => [l.unitPrice, l.invoiceLine]), [[50, false]]);
    assert.equal(Number((await invoices.get(again.id, 2)).grandTotal), 100);
    // Relinking a single-receipt invoice to another receipt drops its own values for the old lines.
    await lines.updateLine(2, again.id, l1, { unitPrice: 60 }, actor);
    const third = await receipt([[1, 1]]);
    await invoices.update(again.id, 2, { inventoryReceiptId: third }, USER, user);
    assert.equal((await row(Prisma.sql`SELECT count(*)::int n FROM "IM_InvoiceLine" WHERE "invoiceId" = ${again.id}`)).n, 0);
  });

  test('a consolidated invoice: each receipt\'s lines are edited on the invoice; totals cover both; both receipts unchanged', async () => {
    const r1 = await receipt([[1, 10]]);
    const r2 = await receipt([[2, 20], [3, 30]]);
    const inv = await invoiceOf([r1, r2]);
    const before = [await receiptState(r1), await receiptState(r2)];
    const [, b2] = await receiptLineIds(r2);
    await lines.updateLine(2, inv.id, b2, { quantity: 4, unitPrice: 25 }, actor);
    assert.deepEqual((await lines.listLines(2, inv.id, r2)).map((l: any) => [l.quantity, l.unitPrice, l.itemTotal, l.invoiceLine]), [[2, 20, 40, false], [4, 25, 100, true]]);
    assert.deepEqual((await lines.listLines(2, inv.id, r1)).map((l: any) => l.invoiceLine), [false]);
    const h: any = await invoices.get(inv.id, 2);
    assert.equal(Number(h.grandTotal), 10 + 40 + 100);
    assert.deepEqual(h.receipts.map((r: any) => r.grandTotal), [10, 140]);
    assert.deepEqual([await receiptState(r1), await receiptState(r2)], before);
  });

  test('the JV posts the invoice\'s own values (amount and GL account) and its item snapshot shows them; the receipt is unchanged', async () => {
    const rid = await receipt([[10, 100], [1, 50]]);
    const [l1, l2] = await receiptLineIds(rid);
    const inv = await invoiceOf([rid]);
    const beforeReceipt = await receiptState(rid);
    await lines.updateLine(2, inv.id, l1, { unitPrice: 80, explanation: 'Rate per contract' }, actor);
    await lines.updateLine(2, inv.id, l2, { glAccountId: acc.expense }, actor);
    await invoices.approve(inv.id, 2, user.id, user);
    const jv: any = await journals.createJournal(2, inv.id, actor);
    assert.equal(jv.created, true);
    const posted = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT i."AccountId"::int a, i."Debit"::float8 d, i."Credit"::float8 c, s."unitPrice"::float8 p, s."itemTotal"::float8 t
      FROM "GL_ReceiptItem" i LEFT JOIN "GL_ReceiptItemSourceSnapshot" s ON s."glReceiptItemId" = i."RecId"
      WHERE i."GLReceiptId" = ${jv.glReceiptId} ORDER BY i."ItemOrderNo"`);
    // 10 × 80 = 800 on the receipt's account; line 2 on the invoice's account; supplier 850.
    assert.deepEqual(posted.map((x) => [x.a, x.d, x.c, x.p, x.t]), [[acc.inventory, 800, 0, 80, 800], [acc.expense, 50, 0, 50, 50], [acc.payable, 0, 850, null, null]]);
    const jvLine = await row(Prisma.sql`SELECT "Explanation" e FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${jv.glReceiptId} ORDER BY "ItemOrderNo" LIMIT 1`);
    assert.match(jvLine.e, /Rate per contract/);
    assert.equal(await receiptState(rid), beforeReceipt, 'receipt untouched by the invoice edits, approval and JV');
    // With the JV live the invoice's lines are locked; after reversal + unapprove they can change again.
    assert.equal(await status(lines.updateLine(2, inv.id, l1, { unitPrice: 1 }, actor)), 409);
    await journals.reverseJournal(2, inv.id, actor);
    await invoices.unapprove(inv.id, 2, user.id, user);
    assert.equal(await status(lines.updateLine(2, inv.id, l1, { unitPrice: 70 }, actor)), 200);
  });

  test('a GL account used by a live invoice\'s own line can\'t be deleted (Chart of Accounts delete guard)', async () => {
    const own = await glAccount('5999-', 'Invoice-only account');
    const rid = await receipt([[1, 5]]);
    const [l1] = await receiptLineIds(rid);
    const inv = await invoiceOf([rid]);
    await lines.updateLine(2, inv.id, l1, { glAccountId: own }, actor);
    const guard = new DeleteDependencyService(prisma);
    assert.match(await message(guard.assertDeletable('GL_Account', own)), /Invoice line/);
    await invoices.remove(inv.id, 2, USER, user);
    assert.equal(await message(guard.assertDeletable('GL_Account', own)), '', 'free once the invoice is deleted');
  });

  test('permissions: reading the lines needs only sign-in; editing needs invoices:update (the PUT rule)', () => {
    const reflector = new Reflector();
    const resolve = (handler: keyof InvoiceController, method: string) =>
      resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [InvoiceController.prototype[handler] as any, InvoiceController]), method);
    assert.deepEqual((resolve('updateLine', 'PUT') as any).permissions, [{ module: 'invoices', action: 'update' }]);
    assert.equal(resolve('listLines', 'GET').kind, 'authenticated');
  });
});
