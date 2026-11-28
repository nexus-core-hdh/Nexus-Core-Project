// Counting Stock Receipt (ReceiptType 16) and Stock on Hand (CS-2, 2026-11-28). User decision: an
// APPROVED count ADDS its quantity to stock, like a stock-in receipt (receipt-types.config.ts
// DIRECTION_CLASS 16 = 'IN'), gated on approval like Purchase Receipt / Return (inventory-card.service.ts
// STOCK_APPROVAL_GATED_TYPES). Stock is calculated live from receipts (no posting table), so a movement
// can never be posted twice. Drives the REAL InventoryReceiptService + ApprovalService (create, submit,
// approve, reject, unapprove, save) and reads Stock on Hand through the real Inventory Card list and the
// shared valuation. Throwaway test database only (`npm run test:stock-value`); the Counting Stock
// Approval Configuration is put back exactly as found.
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

let prisma: PrismaService;
let svc: InventoryReceiptService;
let cards: InventoryCardService;
let companyId: string;
let ALICE = '';
let BOB = '';
let warehouse = 0;
let saved: any[] = [];
const CS = 16;
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: string, ...params: unknown[]) => Number((await prisma.$queryRawUnsafe<any[]>(sql, ...params))[0].id);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  svc = new InventoryReceiptService(prisma, new ApprovalService(prisma, audit), new LegacyMasterLookupService(prisma, null as any),
    new DeleteDependencyService(prisma), new ReceiptTraceabilityService(prisma), audit);
  cards = new InventoryCardService(prisma);
  companyId = (await prisma.company.create({ data: { name: `Counting Stock ${RUN}` } })).id;
  const newUser = async (n: string) => (await prisma.user.create({ data: { companyId, name: n, email: `${n}-${RUN}@test.invalid`.toLowerCase(), password: 'x' } })).id;
  ALICE = await newUser('cs-alice');
  BOB = await newUser('cs-bob');
  warehouse = await one(`INSERT INTO "IM_Warehouse" ("CompanyId","WarehouseCode","WarehouseName","IsDeleted") VALUES (1,$1,'acro store',0) RETURNING "RecId" AS id`, uniq('W'));
  saved = await prisma.approvalConfiguration.findMany({ where: { screenKey: screenKeyFor(CS) } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: screenKeyFor(CS) } });
  await prisma.approvalConfiguration.create({ data: { screenKey: screenKeyFor(CS), approvalRequired: true, selfApprovalAllowed: false } });
});
after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: screenKeyFor(CS) } });
  for (const c of saved) await prisma.approvalConfiguration.create({ data: c });
  await prisma.$disconnect();
});

/** A FABRIC item with a KG base unit (as FABRIC-00001). */
async function fabric() {
  const kg = await one(`INSERT INTO "MD_UnitSetItem" ("UnitCode","UnitName","IsDeleted") VALUES ($1,'KG',0) RETURNING "RecId" AS id`, uniq('KG').slice(0, 20));
  const code = uniq('FABRIC');
  const id = await one(`INSERT INTO "IM_Item" ("CompanyId","InventoryCode","InventoryName","AccessCode","IsDeleted") VALUES (1,$1,'flece 320 GSM','FABRIC',0) RETURNING "RecId" AS id`, code);
  await prisma.$executeRawUnsafe(`INSERT INTO "IM_ItemUnitItemSize" ("InventoryId","UnitItemId","UnitFactor","UnitDivisor","IsMainUnit","IsDeleted") VALUES ($1,$2,1,1,1,0)`, id, kg);
  return { id, kg, code };
}
const stock = async (itemId: number) => (await loadStockValuations(prisma, [itemId])).get(itemId)!.stockOnHand;
/** Stock on Hand exactly as the Inventory Card List screen shows it. */
const listStock = async (code: string) => {
  const r: any = await cards.list({ search: code });
  const rows = Array.isArray(r) ? r : r.data;
  return Number(rows.find((x: any) => x.inventoryCode === code)?.stockOnHand);
};
/** Saved as the Counting Stock Receipt screen saves it, then submitted (Save → Pending Approval). */
async function countReceipt(itemId: number, unitId: number, qty: number) {
  const created: any = await svc.create({ receiptDate: '2026-11-26', inWarehouseId: warehouse }, USER, CS, 'CS', ALICE, companyId);
  const id = Number(created.id);
  const line: any = await svc.createItem(id, { inventoryId: itemId, unitId, quantity: qty }, USER, CS, ALICE, companyId);
  await svc.submitForApproval(id, ALICE, CS, companyId);
  return { id, lineId: Number(line.id) };
}
const otherItemMovements = async (itemId: number) =>
  (await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int n FROM "IM_ReceiptItem" WHERE "InventoryId" = $1 AND "IsDeleted" = 0`, itemId))[0].n;

describe('Counting Stock Receipt adds its approved quantity to Stock on Hand', () => {
  test('type 16 is a stock-IN type (the one central direction map)', () => {
    assert.equal(directionClassOf(16), 'IN');
    assert.equal(directionClassOf(101), 'OUT', 'Counting Stockovers is the separate stock-OUT type (counting-stockovers.test.ts)');
  });

  test('CS-2 shape: pending adds nothing; approved by another user → 5 KG on the item, in the Inventory Card List too', async () => {
    const it = await fabric();
    const { id } = await countReceipt(it.id, it.kg, 5);
    assert.equal(await stock(it.id), 0, 'pending approval: no stock yet');
    await svc.approve(id, BOB, undefined, CS, companyId);
    assert.equal(await stock(it.id), 5);
    assert.equal(await listStock(it.code), 5, 'Inventory Card List shows the same authoritative figure');
  });

  test('only the counted item is affected; other items keep their stock', async () => {
    const a = await fabric();
    const b = await fabric();
    const { id } = await countReceipt(a.id, a.kg, 5);
    await svc.approve(id, BOB, undefined, CS, companyId);
    assert.deepEqual([await stock(a.id), await stock(b.id)], [5, 0]);
  });

  test('adds to existing stock (not replaces): an approved Purchase Receipt of 10 + a count of 5 = 15', async () => {
    const it = await fabric();
    // An approved Purchase Receipt without an approval request counts (the established rule).
    const pr: any = await svc.create({ receiptDate: '2026-11-20', inWarehouseId: warehouse }, USER, 2, 'IR', ALICE, companyId);
    await svc.createItem(Number(pr.id), { inventoryId: it.id, unitId: it.kg, quantity: 10 }, USER, 2, ALICE, companyId);
    assert.equal(await stock(it.id), 10);
    const { id } = await countReceipt(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CS, companyId);
    assert.equal(await stock(it.id), 15);
  });

  test('rejected counts never affect stock; a still-pending duplicate count (CS-1) adds nothing until approved', async () => {
    const it = await fabric();
    const rejected = await countReceipt(it.id, it.kg, 7);
    await svc.reject(rejected.id, BOB, 'Recount', CS, companyId);
    const pending = await countReceipt(it.id, it.kg, 5);
    assert.equal(await stock(it.id), 0);
    assert.equal(((await svc.getApprovalStatus(pending.id, CS)) as any).status, 'pending_approval');
  });

  test('never counted twice: a second Approve, reopening and re-reading change nothing; no extra movement rows', async () => {
    const it = await fabric();
    const { id } = await countReceipt(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CS, companyId);
    const rows = await otherItemMovements(it.id);
    await svc.approve(id, BOB, undefined, CS, companyId); // already approved: returns as is
    await svc.get(id, CS); // reopen
    await stock(it.id); await listStock(it.code); // refresh
    assert.equal(await stock(it.id), 5);
    assert.equal(await otherItemMovements(it.id), rows, 'stock is calculated, never posted: no new rows');
  });

  test('saving unrelated fields does not add stock again; Unapprove takes it back out until approved again', async () => {
    const it = await fabric();
    const { id, lineId } = await countReceipt(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CS, companyId);
    await svc.unapprove(id, BOB, CS, companyId); // reopens it for editing → back to Pending Approval
    assert.equal(await stock(it.id), 0, 'pending again: out of stock');
    await svc.update(id, { documentNo: 'COUNT-NOV' }, USER, CS, ALICE, companyId);
    await svc.updateItem(lineId, { explanation: 'bin 4' }, USER, id, CS);
    assert.equal(await stock(it.id), 0, 'unrelated saves add nothing');
    await svc.approve(id, ALICE, undefined, CS, companyId); // BOB re-submitted it via Unapprove, so ALICE may approve
    assert.equal(await stock(it.id), 5, 'approved again: exactly 5, not 10');
  });

  test('other receipt types are unchanged: Purchase Return still reduces, an unmapped type (132) is still excluded', async () => {
    const it = await fabric();
    const { id } = await countReceipt(it.id, it.kg, 5);
    await svc.approve(id, BOB, undefined, CS, companyId);
    const ret: any = await svc.create({ receiptDate: '2026-11-27', inWarehouseId: warehouse }, USER, 122, 'PRN', ALICE, companyId);
    await svc.createItem(Number(ret.id), { inventoryId: it.id, unitId: it.kg, quantity: 2 }, USER, 122, ALICE, companyId);
    const other: any = await svc.create({ receiptDate: '2026-11-27', inWarehouseId: warehouse }, USER, 132, 'SPO', ALICE, companyId);
    await svc.createItem(Number(other.id), { inventoryId: it.id, unitId: it.kg, quantity: 100 }, USER, 132, ALICE, companyId);
    assert.equal(await stock(it.id), 3, '5 counted − 2 returned; type 132 (no confirmed direction) ignored');
  });
});
