// Counting Stockovers Receipt (ReceiptType 101) and Stock on Hand (2026-11-28). User requirement: an
// approved 101 DECREASES stock by the entered quantity (receipt-types.config.ts DIRECTION_CLASS 101 =
// 'OUT'), gated on approval like 2 / 122 / 16 (inventory-card.service.ts STOCK_APPROVAL_GATED_TYPES).
// Stock is calculated live from receipts (no posting table), so a decrease can never be applied twice.
// Drives the REAL InventoryReceiptService + ApprovalService and reads Stock on Hand through the real
// Inventory Card list and the shared valuation. Throwaway test database only (`npm run
// test:stock-value`); the type 101 Approval Configuration is put back exactly as found.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ApprovalService } from '../../src/modules/approval/approval.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { ReceiptTraceabilityService } from '../../src/modules/legacy-erp/receipt-traceability.service';
import { InventoryReceiptService, screenKeyFor } from '../../src/modules/legacy-erp/inventory-receipt.service';
import { InventoryCardService, loadStockValuations } from '../../src/modules/legacy-erp/inventory-card.service';
import { directionClassOf } from '../../src/modules/legacy-erp/receipt-types.config';
import { ItemStatementService } from '../../src/modules/legacy-erp/item-statement.service';

let prisma: PrismaService;
let svc: InventoryReceiptService;
let cards: InventoryCardService;
let statement: ItemStatementService;
let companyId: string;
let ALICE = '';
let BOB = '';
let warehouse = 0;
let saved: any[] = [];
const CSO = 101;
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: string, ...params: unknown[]) => Number((await prisma.$queryRawUnsafe<any[]>(sql, ...params))[0].id);
const KEYS = [screenKeyFor(CSO), screenKeyFor(16)];

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  svc = new InventoryReceiptService(prisma, new ApprovalService(prisma, audit), new LegacyMasterLookupService(prisma, null as any),
    new DeleteDependencyService(prisma), new ReceiptTraceabilityService(prisma), audit);
  cards = new InventoryCardService(prisma);
  statement = new ItemStatementService(prisma, cards);
  companyId = (await prisma.company.create({ data: { name: `Counting Stockovers ${RUN}` } })).id;
  const newUser = async (n: string) => (await prisma.user.create({ data: { companyId, name: n, email: `${n}-${RUN}@test.invalid`.toLowerCase(), password: 'x' } })).id;
  ALICE = await newUser('cso-alice');
  BOB = await newUser('cso-bob');
  warehouse = await one(`INSERT INTO "IM_Warehouse" ("CompanyId","WarehouseCode","WarehouseName","IsDeleted") VALUES (1,$1,'acro store',0) RETURNING "RecId" AS id`, uniq('W'));
  saved = await prisma.approvalConfiguration.findMany({ where: { screenKey: { in: KEYS } } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: KEYS } } });
  for (const screenKey of KEYS) await prisma.approvalConfiguration.create({ data: { screenKey, approvalRequired: true, selfApprovalAllowed: false } });
});
after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: KEYS } } });
  for (const c of saved) await prisma.approvalConfiguration.create({ data: c });
  await prisma.$disconnect();
});

async function fabric() {
  const kg = await one(`INSERT INTO "MD_UnitSetItem" ("UnitCode","UnitName","IsDeleted") VALUES ($1,'KG',0) RETURNING "RecId" AS id`, uniq('KG').slice(0, 20));
  const code = uniq('FABRIC');
  const id = await one(`INSERT INTO "IM_Item" ("CompanyId","InventoryCode","InventoryName","AccessCode","IsDeleted") VALUES (1,$1,'flece 320 GSM','FABRIC',0) RETURNING "RecId" AS id`, code);
  await prisma.$executeRawUnsafe(`INSERT INTO "IM_ItemUnitItemSize" ("InventoryId","UnitItemId","UnitFactor","UnitDivisor","IsMainUnit","IsDeleted") VALUES ($1,$2,1,1,1,0)`, id, kg);
  return { id, kg, code };
}
const stock = async (itemId: number) => (await loadStockValuations(prisma, [itemId])).get(itemId)!.stockOnHand;
const listStock = async (code: string) => {
  const r: any = await cards.list({ search: code });
  const rows = Array.isArray(r) ? r : r.data;
  return Number(rows.find((x: any) => x.inventoryCode === code)?.stockOnHand);
};
/** An approved Purchase Receipt of `qty` (no approval configuration on type 2 here → it counts). */
async function stockIn(itemId: number, unitId: number, qty: number) {
  const pr: any = await svc.create({ receiptDate: '2026-11-20', inWarehouseId: warehouse }, USER, 2, 'IR', ALICE, companyId);
  await svc.createItem(Number(pr.id), { inventoryId: itemId, unitId, quantity: qty }, USER, 2, ALICE, companyId);
}
/** Saved as the Counting Stockovers Receipt screen saves it, then submitted (Save → Pending Approval). */
async function stockovers(itemId: number, unitId: number, qty: number, type = CSO) {
  const created: any = await svc.create({ receiptDate: '2026-11-28', inWarehouseId: warehouse }, USER, type, type === CSO ? 'CSO' : 'CS', ALICE, companyId);
  const id = Number(created.id);
  const line: any = await svc.createItem(id, { inventoryId: itemId, unitId, quantity: qty }, USER, type, ALICE, companyId);
  await svc.submitForApproval(id, ALICE, type, companyId);
  return { id, lineId: Number(line.id) };
}
const lineCount = async (itemId: number) =>
  (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int n FROM "IM_ReceiptItem" WHERE "InventoryId" = $1 AND "IsDeleted" = 0`, itemId))[0].n;
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: any) => e?.getStatus?.() ?? e?.message);

describe('Counting Stockovers Receipt (101) decreases Stock on Hand once approved', () => {
  test('101 is a stock-OUT type; 16 stays the separate stock-IN type', () => {
    assert.equal(directionClassOf(CSO), 'OUT');
    assert.equal(directionClassOf(16), 'IN');
  });

  test('quantity 5: pending changes nothing; approved by another user → 10 − 5 = 5, in the Inventory Card List too; other items untouched', async () => {
    const it = await fabric();
    const other = await fabric();
    await stockIn(it.id, it.kg, 10);
    await stockIn(other.id, other.kg, 7);
    const { id } = await stockovers(it.id, it.kg, 5);
    assert.equal(await stock(it.id), 10, 'pending: no decrease yet');
    await svc.approve(id, BOB, undefined, CSO, companyId);
    assert.equal(await stock(it.id), 5);
    assert.equal(await listStock(it.code), 5, 'Inventory Card List shows the authoritative figure');
    assert.equal(await stock(other.id), 7, 'only the receipt\'s item changes');
  });

  test('rejected 101 never decreases stock', async () => {
    const it = await fabric();
    await stockIn(it.id, it.kg, 10);
    const { id } = await stockovers(it.id, it.kg, 4);
    await svc.reject(id, BOB, 'Wrong item', CSO, companyId);
    assert.equal(await stock(it.id), 10);
  });

  test('exactly once: approving again, reopening and refreshing never subtract again; no extra movement rows', async () => {
    const it = await fabric();
    await stockIn(it.id, it.kg, 10);
    const { id } = await stockovers(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CSO, companyId);
    const rows = await lineCount(it.id);
    await svc.approve(id, BOB, undefined, CSO, companyId); // already approved: returned as is
    await svc.get(id, CSO); // reopen
    await stock(it.id); await listStock(it.code); // refresh
    assert.equal(await stock(it.id), 5);
    assert.equal(await lineCount(it.id), rows, 'stock is calculated, never posted: no new rows');
  });

  test('an approved receipt is locked (saves refused, stock unchanged); Unapprove reverses the decrease until approved again; unrelated saves add nothing', async () => {
    const it = await fabric();
    await stockIn(it.id, it.kg, 10);
    const { id, lineId } = await stockovers(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CSO, companyId);
    assert.equal(await status(svc.update(id, { documentNo: 'X' }, USER, CSO, ALICE, companyId)), 409, 'approved: locked');
    assert.equal(await stock(it.id), 5);
    await svc.unapprove(id, BOB, CSO, companyId); // back to Pending Approval (existing rule) → decrease reversed
    assert.equal(await stock(it.id), 10);
    await svc.update(id, { documentNo: 'COUNT-NOV' }, USER, CSO, ALICE, companyId);
    await svc.updateItem(lineId, { explanation: 'bin 4' }, USER, id, CSO);
    assert.equal(await stock(it.id), 10, 'unrelated saves while pending: nothing');
    await svc.approve(id, ALICE, undefined, CSO, companyId); // BOB re-submitted it via Unapprove, so ALICE may approve
    assert.equal(await stock(it.id), 5, 'decreased once more → 5, not 0');
  });

  test('existing negative-stock policy is unchanged (no block): 3 out of 0 → −3', async () => {
    const it = await fabric();
    const { id } = await stockovers(it.id, it.kg, 3);
    await svc.approve(id, BOB, undefined, CSO, companyId);
    assert.equal(await stock(it.id), -3);
  });

  test('alongside the others: + Purchase Receipt 10, + Counting Stock 5 (16), − Purchase Return 2, − Counting Stockovers 4 = 9', async () => {
    const it = await fabric();
    await stockIn(it.id, it.kg, 10);
    const count = await stockovers(it.id, it.kg, 5, 16);
    await svc.approve(count.id, BOB, undefined, 16, companyId);
    const ret: any = await svc.create({ receiptDate: '2026-11-27', inWarehouseId: warehouse }, USER, 122, 'PRN', ALICE, companyId);
    await svc.createItem(Number(ret.id), { inventoryId: it.id, unitId: it.kg, quantity: 2 }, USER, 122, ALICE, companyId);
    const over = await stockovers(it.id, it.kg, 4);
    await svc.approve(over.id, BOB, undefined, CSO, companyId);
    assert.equal(await stock(it.id), 9);
  });
});

// Warehouse attribution (Item Statement — the per-warehouse stock view). The receipt screen saves its one
// Warehouse on the receipt HEADER; a 101 decrease is attributed to that warehouse (item-statement.service.ts
// fetchMovementRows); the company-wide total is unchanged.
describe("Counting Stockovers (101): the decrease is attributed to the receipt's warehouse", () => {
  const newWarehouse = (name: string) => one(`INSERT INTO "IM_Warehouse" ("CompanyId","WarehouseCode","WarehouseName","IsDeleted") VALUES (1,$1,$2,0) RETURNING "RecId" AS id`, uniq('W'), name);
  /** Stock put into a warehouse on the LINE (as migrated / line-level receipts store it). */
  const stockInto = async (itemId: number, unitId: number, warehouseId: number, qty: number) => {
    const rid = await one(`INSERT INTO "IM_Receipt" ("ReceiptType","ReceiptNo","ReceiptDate","CompanyId","WorkplaceId","IsDeleted") VALUES (2,$1,'2026-11-01'::date,1,1,0) RETURNING "RecId" AS id`, uniq('R'));
    await one(`INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId","ReceiptType","InventoryId","UnitId","Quantity","InWarehouseId","IsDeleted") VALUES ($1,2,$2,$3,$4,$5,0) RETURNING "RecId" AS id`, rid, itemId, unitId, qty, warehouseId);
  };
  /** A 101 saved from the screen with `warehouseId` as its Warehouse (header), submitted, approved by BOB. */
  const approvedStockovers = async (itemId: number, unitId: number, qty: number, warehouseId: number | null) => {
    const created: any = await svc.create({ receiptDate: '2026-11-28', ...(warehouseId ? { inWarehouseId: warehouseId } : {}) }, USER, CSO, 'CSO', ALICE, companyId);
    const id = Number(created.id);
    await svc.createItem(id, { inventoryId: itemId, unitId, quantity: qty }, USER, CSO, ALICE, companyId);
    await svc.submitForApproval(id, ALICE, CSO, companyId);
    await svc.approve(id, BOB, undefined, CSO, companyId);
    return id;
  };
  /** Item Statement → Detailed View by warehouse: { warehouse: [in, out, closing] }. */
  const byWarehouse = async (itemId: number) =>
    Object.fromEntries((await statement.getDetailedStatement(itemId, {}, { warehouse: true })).map((b: any) => [b.warehouseName, [b.in, b.out, b.closing]]));
  const listed101 = async (itemId: number, warehouseId: number) =>
    ((await statement.getStatement(itemId, { warehouseId })) as any).transactions.filter((t: any) => t.receiptType === CSO).length;

  test('the decrease lands in the warehouse chosen on the receipt only; the other warehouse and the company total are right', async () => {
    const it = await fabric();
    const acro = await newWarehouse('acro store');
    const main = await newWarehouse('main store');
    await stockInto(it.id, it.kg, acro, 10);
    await stockInto(it.id, it.kg, main, 7);
    await approvedStockovers(it.id, it.kg, 5, acro);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 5, 5], 'main store': [7, 0, 7] });
    assert.equal(await stock(it.id), 12, 'company-wide: 17 − 5, counted once');
    assert.equal(((await statement.getStatement(it.id, {})) as any).currentStockOnHand, 12);
  });

  test('the warehouse filter lists the decrease under its warehouse, never under another', async () => {
    const it = await fabric();
    const acro = await newWarehouse('acro store');
    const main = await newWarehouse('main store');
    await stockInto(it.id, it.kg, acro, 10);
    await approvedStockovers(it.id, it.kg, 5, acro);
    assert.equal(await listed101(it.id, acro), 1);
    assert.equal(await listed101(it.id, main), 0);
  });

  test('pending or rejected: in no warehouse; Unapprove takes it back out of the warehouse', async () => {
    const it = await fabric();
    const acro = await newWarehouse('acro store');
    await stockInto(it.id, it.kg, acro, 10);
    const created: any = await svc.create({ receiptDate: '2026-11-28', inWarehouseId: acro }, USER, CSO, 'CSO', ALICE, companyId);
    const id = Number(created.id);
    await svc.createItem(id, { inventoryId: it.id, unitId: it.kg, quantity: 5 }, USER, CSO, ALICE, companyId);
    await svc.submitForApproval(id, ALICE, CSO, companyId);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10] }, 'pending');
    await svc.approve(id, BOB, undefined, CSO, companyId);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 5, 5] }, 'approved');
    await svc.unapprove(id, BOB, CSO, companyId);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10] }, 'unapproved: reversed');
    const rejected = await stockovers(it.id, it.kg, 3);
    await svc.reject(rejected.id, BOB, 'No', CSO, companyId);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10] }, 'rejected: nothing');
  });

  test('no warehouse on the receipt: none is invented, nothing is taken from any warehouse; the company-wide decrease still applies once', async () => {
    const it = await fabric();
    const acro = await newWarehouse('acro store');
    await stockInto(it.id, it.kg, acro, 10);
    await approvedStockovers(it.id, it.kg, 4, null);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10] });
    assert.equal(await stock(it.id), 6);
  });

  test('a legacy 101 with an OUT warehouse on its header keeps it; other types keep their line-level warehouse (unchanged)', async () => {
    const it = await fabric();
    const acro = await newWarehouse('acro store');
    const back = await newWarehouse('back store');
    await stockInto(it.id, it.kg, acro, 10);
    await stockInto(it.id, it.kg, back, 10);
    const id = await approvedStockovers(it.id, it.kg, 2, acro);
    await prisma.$executeRawUnsafe(`UPDATE "IM_Receipt" SET "OutWarehouseId" = $1 WHERE "RecId" = $2`, back, id);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10], 'back store': [10, 2, 8] });
    // A Purchase Return saved from the screen (header warehouse only) is unchanged: still in no warehouse.
    const ret: any = await svc.create({ receiptDate: '2026-11-27', inWarehouseId: acro }, USER, 122, 'PRN', ALICE, companyId);
    await svc.createItem(Number(ret.id), { inventoryId: it.id, unitId: it.kg, quantity: 1 }, USER, 122, ALICE, companyId);
    assert.deepEqual(await byWarehouse(it.id), { 'acro store': [10, 0, 10], 'back store': [10, 2, 8] });
    assert.equal(await stock(it.id), 17, '20 − 2 − 1');
  });
});
