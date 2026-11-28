// Dashboard "Total Purchases" and "Inventory Value" cards (dashboard.service.ts purchaseKpi /
// inventoryValue) — on the throwaway test database only (`npm run test:stock-value`). Every row is
// seeded here in two fresh legacy companies, so the totals are exact; nothing pre-existing is touched.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DashboardService } from '../../src/modules/dashboard/dashboard.service';
import { loadStockValuations } from '../../src/modules/legacy-erp/inventory-card.service';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: DashboardService;
let C: LegacyCompanyContext;
let D: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);

const newCompany = async () => {
  const id = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('K').slice(0, 25)}, 'Dashboard KPI test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const wp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${id}, ${uniq('W').slice(0, 25)}, 'W', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const co = await prisma.company.create({ data: { name: uniq('Co'), slug: uniq('co').toLowerCase() } });
  return { companyId: co.id, legacyCompanyId: id, workplaceId: wp } as LegacyCompanyContext;
};

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  C = await newCompany();
  D = await newCompany();
  // Only the two KPI methods are exercised; they use none of the other collaborators.
  svc = new DashboardService(prisma, null as any, null as any, null as any);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

describe('Total Purchases: NET = approved + posted Purchase invoices − Purchase Return invoices in the range', () => {
  const journal = (ctx: LegacyCompanyContext) => one(Prisma.sql`
    INSERT INTO "GL_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", "ReceiptDate", "IsDeleted")
    VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, 1, ${uniq('J').slice(0, 25)}, '2026-10-05'::timestamp, 0) RETURNING "RecId"::int AS id`);
  const invoice = async (ctx: LegacyCompanyContext, date: string, grandTotal: string,
    o: { type?: number; approved?: boolean; posted?: boolean; cancelled?: boolean; deleted?: boolean } = {}) => {
    const gl = o.posted === false ? null : await journal(ctx);
    return one(Prisma.sql`
      INSERT INTO "IM_Invoice" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", "ReceiptDate", "GrandTotal", "IsApproved", "GLReceiptId", "IsCancelled", "IsDeleted")
      VALUES (${ctx.legacyCompanyId}, ${ctx.workplaceId}, ${o.type ?? 2}, ${uniq('INV').slice(0, 25)}, ${date}::timestamp, ${grandTotal}::numeric,
        ${o.approved === false ? 0 : 1}, ${gl}, ${o.cancelled ? 1 : 0}, ${o.deleted ? 1 : 0}) RETURNING "RecId"::int AS id`);
  };
  const RETURN = 122;
  // October 2026 as UTC wall-clock instants (how legacy timestamps are compared); the previous period is
  // the 31 days before it. Documents are dated at the exact edge instants to pin the boundaries.
  const FROM = new Date('2026-10-01T00:00:00.000Z');
  const TO = new Date('2026-10-31T23:59:59.999Z');
  let E: LegacyCompanyContext;

  before(async () => {
    // Company C — counted purchases (Σ 3000.60) and returns (Σ 250.20) → net 2750.40
    await invoice(C, '2026-10-01 00:00:00', '1000.10'); // the range's first instant: in
    await invoice(C, '2026-10-31 23:59:59.999', '2000.20'); // the range's last instant: in
    await invoice(C, '2026-10-15', '0.10');
    await invoice(C, '2026-10-16', '0.20'); // 0.1 + 0.2 must stay exactly 0.3
    await invoice(C, '2026-10-01 00:00:00', '250.15', { type: RETURN }); // return on the first instant: in
    await invoice(C, '2026-10-20', '0.05', { type: RETURN });
    // Company C — never counted
    for (const type of [2, RETURN]) {
      await invoice(C, '2026-10-10', '9999', { type, approved: false }); // draft
      await invoice(C, '2026-10-10', '9999', { type, posted: false }); // approved, no journal voucher yet
      await invoice(C, '2026-10-10', '9999', { type, cancelled: true });
      await invoice(C, '2026-10-10', '9999', { type, deleted: true });
      await invoice(C, '2026-11-01 00:00:00', '9999', { type }); // the first instant after the range
    }
    await invoice(C, '2026-10-10', '9999', { type: 11 }); // Outside Process invoice
    await invoice(C, '2026-10-10', '9999', { type: 22 }); // Service Purchase invoice
    await invoice(C, '2026-10-10', '9999', { type: 139 }); // Service Purchase Return invoice
    // Company C — previous period: 500.25 − 100.05 = 400.20
    await invoice(C, '2026-09-30 23:59:59.999', '500.25'); // the last instant before the range: previous, not current
    await invoice(C, '2026-09-15', '100.05', { type: RETURN });
    // Company D — its own purchase and return only
    await invoice(D, '2026-10-10', '7777');
    await invoice(D, '2026-10-11', '777.70', { type: RETURN });
    // Company E — returns larger than purchases in the period: a negative net, shown as such
    E = await newCompany();
    await invoice(E, '2026-10-05', '100');
    await invoice(E, '2026-10-06', '150.50', { type: RETURN });
  });

  test('net = booked purchases − booked returns, exact to the cent, with both parts, counts and edge instants', async () => {
    const k = await as(C, () => svc.purchaseKpi(FROM, TO));
    assert.match(k.total, /^2750\.40*$/, `exact net decimal text, got ${k.total}`);
    assert.match(k.purchasesTotal, /^3000\.60*$/, `purchases ${k.purchasesTotal}`);
    assert.match(k.returnsTotal, /^250\.20*$/, `returns ${k.returnsTotal}`);
    assert.deepEqual([k.count, k.returnCount], [4, 2]);
  });

  test('previous period nets its own returns; the sparkline is net per slice and adds up to the total', async () => {
    const k = await as(C, () => svc.purchaseKpi(FROM, TO));
    assert.match(k.previousTotal, /^400\.20*$/, `previous net ${k.previousTotal}`);
    assert.equal(k.previousCount, 2);
    assert.equal(k.spark.length, 6);
    assert.equal(k.spark.reduce((s, v) => s + Math.round(Number(v) * 100), 0), 275040);
    assert.equal(Number(k.spark[0]), 749.95, 'first slice: 1000.10 purchase − 250.15 return on the first instant');
    assert.equal(Number(k.spark[5]), 2000.2, 'the last instant falls in the last slice');
  });

  test('company isolation; a negative net is reported as negative; an empty period is an exact zero', async () => {
    const d = await as(D, () => svc.purchaseKpi(FROM, TO));
    assert.deepEqual([Number(d.total), Number(d.purchasesTotal), Number(d.returnsTotal), d.count, d.returnCount], [6999.3, 7777, 777.7, 1, 1]);
    const e = await as(E, () => svc.purchaseKpi(FROM, TO));
    assert.match(e.total, /^-50\.50*$/, `negative net ${e.total}`);
    const none = await as(C, () => svc.purchaseKpi(new Date('2025-01-01T00:00:00Z'), new Date('2025-01-31T23:59:59.999Z')));
    assert.deepEqual([Number(none.total), none.count, none.returnCount, Number(none.previousTotal)], [0, 0, 0, 0]);
  });
});

describe('Inventory Value: Σ Inventory Card Stock Value, never inventing a cost', () => {
  const unitSetItem = (name: string) => one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode","UnitName","IsDeleted") VALUES (${uniq(name).slice(0, 20)}, ${name}, 0) RETURNING "RecId" AS id`);
  const item = async (ctx: LegacyCompanyContext, deleted = false) => {
    const kg = await unitSetItem('KG');
    const bag = await unitSetItem('BAG');
    const id = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (${ctx.legacyCompanyId}, ${uniq('IT')}, 'item', 'YARN', ${deleted ? 1 : 0}) RETURNING "RecId" AS id`);
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "IM_ItemUnitItemSize" ("InventoryId","UnitItemId","UnitFactor","UnitDivisor","IsMainUnit","IsDeleted") VALUES (${id}, ${kg}, 1, 1, 1, 0), (${id}, ${bag}, 1, 50, 0, 0)`);
    return { id, kg, bag };
  };
  const receipt = (ctx: LegacyCompanyContext, type: number, date: string) => one(Prisma.sql`
    INSERT INTO "IM_Receipt" ("ReceiptType","ReceiptNo","ReceiptDate","CompanyId","WorkplaceId","IsDeleted") VALUES (${type}, ${uniq('R')}, ${date}::date, ${ctx.legacyCompanyId}, ${ctx.workplaceId}, 0) RETURNING "RecId" AS id`);
  const line = (rid: number, type: number, inventoryId: number, unitId: number, qty: number, price: number | null) => one(Prisma.sql`
    INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId","ReceiptType","InventoryId","UnitId","Quantity","UnitPrice","IsDeleted") VALUES (${rid}, ${type}, ${inventoryId}, ${unitId}, ${qty}, ${price}, 0) RETURNING "RecId" AS id`);
  const ids: number[] = [];

  before(async () => {
    const a = await item(C); // 500 KG @ 250 = 125,000.00
    await line(await receipt(C, 2, '2026-01-10'), 2, a.id, a.kg, 500, 250);
    await line(await receipt(C, 17, '2026-01-12'), 17, a.id, a.kg, 100, 250); // warehouse transfer: no double count
    const b = await item(C); // 10 BAG @ 5,000/BAG = 500 KG @ 100 = 50,000.00, then 0.5 KG @ 0.333 (latest price)
    await line(await receipt(C, 2, '2026-01-10'), 2, b.id, b.bag, 10, 5000);
    await line(await receipt(C, 2, '2026-02-10'), 2, b.id, b.kg, 0.5, 0.333); // 500.5 KG @ 0.333 = 166.6665 → 166.67
    const unpriced = await item(C); // stock but no priced receipt
    await line(await receipt(C, 2, '2026-01-10'), 2, unpriced.id, unpriced.kg, 30, null);
    const negative = await item(C); // returns exceed receipts
    await line(await receipt(C, 2, '2026-01-10'), 2, negative.id, negative.kg, 10, 99);
    await line(await receipt(C, 122, '2026-01-11'), 122, negative.id, negative.kg, 25, 99);
    const zero = await item(C);
    await line(await receipt(C, 2, '2026-01-10'), 2, zero.id, zero.kg, 10, 99);
    await line(await receipt(C, 122, '2026-01-11'), 122, zero.id, zero.kg, 10, 99);
    const deleted = await item(C, true); // deleted item card: not on the Inventory Card list, not counted
    await line(await receipt(C, 2, '2026-01-10'), 2, deleted.id, deleted.kg, 100, 1000);
    const other = await item(D); // another company's stock
    await line(await receipt(D, 2, '2026-01-10'), 2, other.id, other.kg, 100, 1000);
    ids.push(a.id, b.id, unpriced.id, negative.id, zero.id);
  });

  test('value = Σ item Stock Values to the cent; unpriced and negative items reported, not valued', async () => {
    const v = await as(C, () => svc.inventoryValue());
    assert.equal(v.value, '125166.67');
    assert.deepEqual([v.valuedItems, v.unpricedItems, v.negativeStockItems], [2, 1, 1]);
    // The same figures the Inventory Card list shows per item.
    const per = await as(C, () => loadStockValuations(prisma, ids));
    const cents = [...per.values()].reduce((s, x) => s + Math.round((x.stockValue ?? 0) * 100), 0);
    assert.equal(cents, 12516667);
  });

  test('another company sees only its own stock', async () => {
    const v = await as(D, () => svc.inventoryValue());
    assert.deepEqual([v.value, v.valuedItems, v.unpricedItems], ['100000.00', 1, 0]);
  });
});
