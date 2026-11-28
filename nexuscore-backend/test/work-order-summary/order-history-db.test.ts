// Order History — the REAL WorkOrderHistoryService (and the Work Order controller route that serves it)
// on the throwaway test database. Seeds one Work Order with saved receipts of every category (Purchase
// Receipt, Outside Process Sent / Receive / Return / Sent Return, Manufacture Send / Return, Warehouse
// Transfer, Purchase Return) plus Purchase and Subcontract Orders, alongside lines that must NOT show
// (another Work Order's, another company's, deleted ones), and checks: every category is listed, each
// line exactly once, nothing else, Refresh re-reads saved data, opening writes nothing, and another
// company cannot open it.
// Run: npm run test:order-summary (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { FabricPlanningService } from '../../src/modules/legacy-erp/fabric-planning.service';
import { WorkOrderHistoryService } from '../../src/modules/legacy-erp/work-order-history.service';
import { WorkOrderController } from '../../src/modules/legacy-erp/work-order.controller';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let history: WorkOrderHistoryService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, null as any, audit);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  history = new WorkOrderHistoryService(prisma, workOrders, planning);
  const company = await prisma.company.create({ data: { name: `Order History Co ${RUN}` } });
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId: company.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${company.id}-b`, legacyCompanyId: bId, workplaceId: bWp };
});
after(async () => { await prisma.$disconnect(); });

const account = (company: number, name: string) => one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (${company}, ${uniq('CA')}, ${name}, 0) RETURNING "RecId" as id`);
const item = (code: string, name: string) => one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "IsDeleted") VALUES (1, ${uniq(code)}, ${name}, 0) RETURNING "RecId" as id`);
const workOrder = async (company: number, customer: number | null) => {
  const no = uniq('W/O');
  const id = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "CurrentAccountId", "Quantity", "WorkOrderDate", "IsDeleted") VALUES (${company}, ${no}, ${customer}, 2000, now(), 0) RETURNING "RecId" as id`);
  const line1 = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const line2 = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 2, 0) RETURNING "RecId" as id`);
  return { id, no, line1, line2 };
};
/** A saved receipt with its lines: [inventoryId, qty, workOrderLine|null, deleted?][]. */
const receipt = async (company: number, type: number, opts: { account?: number | null; shipTo?: number | null; process?: number | null; deleted?: boolean }, lines: [number, number, number | null, boolean?][]) => {
  const no = uniq(`R${type}`);
  const rid = await one(Prisma.sql`INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "CurrentAccountId", "ShipToCurrentAccountId", "SubcontractTypeId", "ReceiptDate", "IsDeleted") VALUES (${company}, ${no}, ${type}, ${opts.account ?? null}, ${opts.shipTo ?? null}, ${opts.process ?? null}, now(), ${opts.deleted ? 1 : 0}) RETURNING "RecId" as id`);
  const ids: number[] = [];
  for (const [inv, qty, woLine, del] of lines) {
    ids.push(await one(Prisma.sql`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "InventoryId", "Quantity", "WorkOrderReceiptItemId", "IsDeleted") VALUES (${rid}, ${inv}, ${qty}, ${woLine}, ${del ? 1 : 0}) RETURNING "RecId" as id`));
  }
  return { rid, no, ids };
};
/** A saved order (1 Purchase / 3 Subcontract) with lines: [inventoryId, qty, manufacturingOrderId|null, workOrderLine|null, subcontractor|null][]. */
const order = async (company: number, type: number, acc: number | null, lines: [number, number, number | null, number | null, number | null][]) => {
  const no = uniq(`O${type}`);
  const oid = await one(Prisma.sql`INSERT INTO "IM_OrderReceipt" ("CompanyId", "ReceiptNo", "ReceiptType", "CurrentAccountId", "ReceiptDate", "IsDeleted") VALUES (${company}, ${no}, ${type}, ${acc}, now(), 0) RETURNING "RecId" as id`);
  const ids: number[] = [];
  for (const [inv, qty, mo, woLine, sub] of lines) {
    ids.push(await one(Prisma.sql`INSERT INTO "IM_OrderReceiptItem" ("OrderReceiptId", "InventoryId", "Quantity", "ManufacturingOrderId", "WorkOrderReceiptItemId", "SubcontractorId", "IsDeleted") VALUES (${oid}, ${inv}, ${qty}, ${mo}, ${woLine}, ${sub}, 0) RETURNING "RecId" as id`));
  }
  return { oid, no, ids };
};

/** One Work Order with every category of saved transaction, plus decoys that must never show. */
async function world() {
  const customer = await account(1, 'Tap E Oeil');
  const supplier = await account(1, 'Anum Enterprises');
  const factory = await account(1, 'Creative Apparels Knitting');
  const shipTo = await account(1, 'Ship To Party');
  const fleece = await item('K01', 'L.S FLEECE PLAIN 70% CTN');
  const cord = await item('K26', 'DRAW CORD FLAT 100% CTN');
  const yarn = await item('YRN', '30/1 MELLANG R-5');
  const knitting = await one(Prisma.sql`INSERT INTO "MD_SubcontractType" ("SubcontractTypeCode", "SubcontractTypeName", "IsDeleted") VALUES (${uniq('S').slice(0, 20)}, ${`Knitting ${RUN}`}, 0) RETURNING "RecId" as id`);
  const wo = await workOrder(1, customer);
  const other = await workOrder(1, customer);

  const seeded = {
    // One receipt, three lines: two on this Work Order (its two lines), one on ANOTHER Work Order.
    sent: await receipt(1, 134, { account: factory, process: knitting }, [[yarn, 1069.57, wo.line1], [cord, 12, wo.line2], [fleece, 999, other.line1]]),
    received: await receipt(1, 11, { account: factory, process: knitting }, [[fleece, 5321, wo.line1]]),
    processReturn: await receipt(1, 12, { account: factory, process: knitting }, [[fleece, 3, wo.line1]]),
    sentReturn: await receipt(1, 133, { account: factory, process: knitting }, [[yarn, 10.5, wo.line1]]),
    purchase: await receipt(1, 2, { account: supplier, shipTo }, [[cord, 200, wo.line1]]),
    purchaseReturn: await receipt(1, 122, { account: supplier }, [[cord, 7, wo.line1]]),
    manufactureSend: await receipt(1, 140, {}, [[fleece, 1021, wo.line1]]),
    manufactureReturn: await receipt(1, 40, {}, [[fleece, 21, wo.line1]]),
    transfer: await receipt(1, 17, {}, [[cord, 5, wo.line2]]),
    // Purchase Order: one line by Work Order (ManufacturingOrderId), one by Work Order LINE, one by BOTH
    // (must still be one row), and one line of ANOTHER Work Order.
    purchaseOrder: await order(1, 1, supplier, [[cord, 266, wo.id, null, null], [yarn, 400, null, wo.line2, null], [fleece, 50, wo.id, wo.line1, null], [cord, 1, other.id, null, null]]),
    subcontractOrder: await order(1, 3, factory, [[fleece, 1000, wo.id, null, factory]]),
  };
  // Decoys: a deleted receipt, a deleted line, another company's receipt / order pointing at this Work Order.
  const decoys = {
    deletedReceipt: await receipt(1, 2, { account: supplier, deleted: true }, [[cord, 888, wo.line1]]),
    deletedLine: await receipt(1, 2, { account: supplier }, [[cord, 777, wo.line1, true]]),
    otherCompanyReceipt: await receipt(B.legacyCompanyId, 134, {}, [[yarn, 666, wo.line1]]),
    otherCompanyOrder: await order(B.legacyCompanyId, 1, null, [[yarn, 555, wo.id, null, null]]),
  };
  return { wo, other, seeded, decoys, names: { customer: 'Tap E Oeil', factory: 'Creative Apparels Knitting', supplier: 'Anum Enterprises', shipTo: 'Ship To Party', knitting: `Knitting ${RUN}` } };
}

const TABLES = ['MA_WorkOrder', 'MA_WorkOrderItem', 'IM_Receipt', 'IM_ReceiptItem', 'IM_OrderReceipt', 'IM_OrderReceiptItem', 'IM_ItemAllocation', 'MD_SubcontractType', 'FI_Account', 'IM_Item', 'AuditLog'];
const fingerprint = async () => {
  const out: Record<string, string> = {};
  for (const t of TABLES) out[t] = (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::text || ':' || COALESCE(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS f FROM "${t}" x`))[0].f;
  return out;
};

describe('Order History (test database)', () => {
  test('every saved receipt / order line of exactly this Work Order — each once, every category, correct details', async () => {
    const w = await asA(() => world());
    const h = await asA(() => history.build(w.wo.id));

    assert.equal(h.header.id, w.wo.id);
    assert.equal(h.header.workOrderNo, w.wo.no);
    assert.equal(h.header.customerName, w.names.customer);
    assert.equal(h.header.quantity, 2000);

    const s = w.seeded;
    const expectedKeys = [
      ...s.sent.ids.slice(0, 2), ...s.received.ids, ...s.processReturn.ids, ...s.sentReturn.ids, ...s.purchase.ids,
      ...s.purchaseReturn.ids, ...s.manufactureSend.ids, ...s.manufactureReturn.ids, ...s.transfer.ids,
    ].map((id) => `receipt-${id}`).concat([...s.purchaseOrder.ids.slice(0, 3), ...s.subcontractOrder.ids].map((id) => `order-${id}`));
    const keys = h.rows.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length, 'no line appears twice (the order line linked both ways is one row)');
    assert.deepEqual([...keys].sort(), [...expectedKeys].sort(), 'exactly this Work Order\'s saved lines — no other Work Order, company or deleted line');

    // Every category, labelled "<type>-<label>" as on the original screen.
    assert.deepEqual([...new Set(h.rows.map((r) => r.receiptTypeLabel))].sort(), [
      '1-Purchase Order', '11-Outside Process Receive Receipt', '12-Outside Process Return Receipt', '122-Purchase Return',
      '133-Outside Process Sent Return Receipt', '134-Outside Process Sent Receipt', '140-Manufacture Send Receipt',
      '17-Warehouse Transfer Receipt', '2-Purchase Receipt', '3-Subcontract Order', '40-Manufacture Return Receipt',
    ].sort());

    // Line details come from the saved records.
    const sentRow = h.rows.find((r) => r.key === `receipt-${s.sent.ids[0]}`)!;
    assert.deepEqual([sentRow.source, sentRow.documentId, sentRow.receiptNo, sentRow.process, sentRow.currentAccountName, sentRow.inventoryName, sentRow.quantity],
      ['receipt', s.sent.rid, s.sent.no, w.names.knitting, w.names.factory, '30/1 MELLANG R-5', 1069.57]);
    const purchaseRow = h.rows.find((r) => r.key === `receipt-${s.purchase.ids[0]}`)!;
    assert.deepEqual([purchaseRow.currentAccountName, purchaseRow.shipToAccountName, purchaseRow.process], [w.names.supplier, w.names.shipTo, null]);
    const scRow = h.rows.find((r) => r.key === `order-${s.subcontractOrder.ids[0]}`)!;
    assert.deepEqual([scRow.source, scRow.documentId, scRow.receiptNo, scRow.partyName, scRow.quantity], ['order', s.subcontractOrder.oid, s.subcontractOrder.no, w.names.factory, 1000]);

    // Nothing of the decoys / the other Work Order slipped in.
    const quantities = h.rows.map((r) => r.quantity);
    for (const q of [999, 888, 777, 666, 555, 1]) assert.ok(!quantities.includes(q), `decoy quantity ${q} not shown`);
    // Dates sort oldest first.
    const dates = h.rows.map((r) => r.date ?? '');
    assert.deepEqual(dates, [...dates].sort());
  });

  test('opening it (and opening it again — Refresh) writes nothing and returns the same saved data', async () => {
    const w = await asA(() => world());
    const before = await fingerprint();
    const first = await asA(() => history.build(w.wo.id));
    const again = await asA(() => history.build(w.wo.id));
    assert.deepEqual(await fingerprint(), before, 'reading the history writes nothing');
    assert.deepEqual(again, first);
  });

  test('Refresh re-reads the saved transactions: a newly saved receipt appears, a deleted one disappears', async () => {
    const w = await asA(() => world());
    const n = (await asA(() => history.build(w.wo.id))).rows.length;
    const yarn = await item('YRN', 'NEW YARN');
    const added = await receipt(1, 11, {}, [[yarn, 42, w.wo.line1]]);
    let h = await asA(() => history.build(w.wo.id));
    assert.equal(h.rows.length, n + 1);
    assert.ok(h.rows.some((r) => r.key === `receipt-${added.ids[0]}` && r.quantity === 42));
    await prisma.$executeRaw`UPDATE "IM_Receipt" SET "IsDeleted" = 1 WHERE "RecId" = ${added.rid}`;
    h = await asA(() => history.build(w.wo.id));
    assert.equal(h.rows.length, n);
  });

  test('company isolation: another company\'s user cannot open this Work Order\'s history; unknown ids are refused', async () => {
    const w = await asA(() => world());
    await assert.rejects(asB(() => history.build(w.wo.id)), /not found/i);
    await assert.rejects(asA(() => history.build(2147483000)), /not found/i);
  });

  test('a Work Order with no transactions: header only, no rows', async () => {
    const wo = await asA(() => workOrder(1, null));
    const h = await asA(() => history.build(wo.id));
    assert.deepEqual(h.rows, []);
    assert.equal(h.header.workOrderNo, wo.no);
  });

  test('the Work Orders controller serves it at GET :id/history', async () => {
    const w = await asA(() => world());
    const controller = new WorkOrderController(null as any, null as any, history);
    const viaRoute = await asA(() => controller.orderHistory(w.wo.id));
    assert.deepEqual(viaRoute, await asA(() => history.build(w.wo.id)));
  });
});
