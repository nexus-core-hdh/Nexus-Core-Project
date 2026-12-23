// Trim BOM "Select Size" (user-confirmed 2026-12-23): a Trim line names the sizes it applies to,
// each with its own quantity; Requirements charge Σ size quantity (with Waste %) × that size's
// Will-Be-Cut. No sizes = every size at the line's Quantity (unchanged).
// Real HTTP routes + the real services on the throwaway test database (`npm run test:bom-transfer`).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME, legacyCompanyOneBranchId } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { WorkOrderController } from '../../src/modules/legacy-erp/work-order.controller';
import { YarnCardSatellitesService } from '../../src/modules/legacy-erp/yarn-card-satellites.service';
import { WorkOrderHistoryService } from '../../src/modules/legacy-erp/work-order-history.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { StyleExtrasService } from '../../src/modules/style-extras/style-extras.service';
import { normalizeSizeQuantities } from '../../src/modules/legacy-erp/bom-size-quantities.util';

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
let prisma: PrismaService;
let svc: WorkOrderService;
let requirements: FabricYarnRequirementsService;
let extras: StyleExtrasService;
let app: any;
let base = '';

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  requirements = new FabricYarnRequirementsService(prisma, svc, null as any, new AuditService(prisma));
  // No Fabric/Trim card on these lines → the unit lookup is never consulted.
  extras = new StyleExtrasService(prisma, { listItemUnits: async () => [] } as any);
  @Module({ controllers: [WorkOrderController], providers: [{ provide: WorkOrderService, useValue: svc }, { provide: YarnCardSatellitesService, useValue: {} }, { provide: WorkOrderHistoryService, useValue: {} }] })
  class M {}
  app = await NestFactory.create(M, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.getHttpServer().address().port}/legacy-erp/work-orders`;
});
after(async () => { await app?.close(); await prisma?.$disconnect(); });

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const http = async (method: string, path: string, body?: unknown) => {
  const r = await call(method, path, body);
  assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);

/** A Style Card with sizes 2Y–7Y and one Work Order: 100 pcs of every size (Navy), Extra Cutting 0. */
async function world() {
  const label = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('LABEL')}, 'Size label', 'TRIM', 0) RETURNING "RecId" as id`);
  const sc = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'JOGGERS PANT', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1', sizes: ['2Y', '3Y', '4Y', '5Y', '6Y', '7Y'] } as any });
  const wo = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${sc.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${wo}, 1, 0) RETURNING "RecId" as id`);
  for (const [i, size] of ['2Y', '3Y', '4Y', '5Y', '6Y', '7Y'].entries()) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "SubNo", "Explanation", "Quantity", "IsDeleted") VALUES (${itemId}, ${i + 1}, ${'Navy‖' + size}, 100, 0)`;
  }
  return { sc, wo, label };
}
const SIZES = [{ size: '3Y', quantity: 0.667 }, { size: '4Y', quantity: 0.667 }, { size: '5Y', quantity: 0.667 }, { size: '6Y', quantity: 0.667 }];
const trimRows = async (wo: number) => requirements.getMaterialRequirements(wo, 'trim', { requirements: true });

describe('Trim BOM "Select Size" — only the chosen sizes, each at its own quantity (real routes, test database)', () => {
  test('Style Card saves the sizes; the Work Order requirement counts only those sizes; no sizes = every size as before', async () => {
    const w = await world();
    const saved = await extras.upsertBomLines(w.sc.id, [
      { lineType: 'trim', fabricInventoryId: w.label, variant: 'SIZED', quantity: 1, sizeQuantities: SIZES },
      { lineType: 'trim', fabricInventoryId: w.label, variant: 'ALL', quantity: 1, sizeQuantities: [] },
    ]);
    assert.deepEqual(saved.map((l: any) => [l.variant, l.sizeQuantities]), [['SIZED', SIZES], ['ALL', null]], 'sizes stored on the Style Card line; [] = none');

    // Uninitialized Work Order Trim: the Style Card preview already applies the sizes.
    let rows = await trimRows(w.wo);
    assert.deepEqual(rows.map((r: any) => [r.variant1, r.applicableQuantity, r.quantity]), [['SIZED', 400, 266.8], ['ALL', 600, 600]]);
    assert.deepEqual(rows[0].sizeBreakdown!.map((b: any) => [b.size, b.consumption, b.willBeCut]), [['3Y', 0.667, 100], ['4Y', 0.667, 100], ['5Y', 0.667, 100], ['6Y', 0.667, 100]]);
    assert.equal(rows[0].consumption, 0.667);
    assert.equal(rows[1].sizeBreakdown, null);

    // Transfer copies them into the Work Order's own BOM (MA_RecipeItem.SizeQuantities) and back out on read.
    const lines = (await http('GET', `/${w.wo}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=trim`)).lines.trim;
    assert.deepEqual(lines.map((l: any) => l.sizeQuantities ?? null), [SIZES, null]);
    await http('PUT', `/${w.wo}/bom/trim`, lines);
    const own = await http('GET', `/${w.wo}/bom/trim`);
    assert.deepEqual(own.map((l: any) => l.sizeQuantities), [SIZES, null]);
    assert.deepEqual(own.map((l: any) => l.overriddenFields), [[], []], 'equal to the Style Card → not an override');
    rows = await trimRows(w.wo);
    assert.deepEqual(rows.map((r: any) => [r.variant1, r.applicableQuantity, r.quantity]), [['SIZED', 400, 266.8], ['ALL', 600, 600]]);

    // A normal Save of what was loaded keeps them; Manufacturing Quantity sizes are exposed for the dialog.
    await http('PUT', `/${w.wo}/bom/trim`, own);
    assert.deepEqual((await http('GET', `/${w.wo}/bom/trim`)).map((l: any) => l.sizeQuantities), [SIZES, null]);
    const summary = await requirements.getManufacturingQuantitySummary(w.wo);
    assert.deepEqual(summary.bySize, ['2Y', '3Y', '4Y', '5Y', '6Y', '7Y'].map((size) => ({ size, quantity: 100 })));
  });

  test('per-size quantities, Waste %, a size the Work Order does not have, and a Work Order override', async () => {
    const w = await world();
    await extras.upsertBomLines(w.sc.id, [
      { lineType: 'trim', fabricInventoryId: w.label, variant: 'ZIP', quantity: 1, wastePct: 10, sizeQuantities: [{ size: '2y', quantity: 0.2 }, { size: '7Y', quantity: 0.3 }, { size: '9Y', quantity: 1 }] },
    ]);
    const [row] = await trimRows(w.wo);
    // 2Y: 0.2×1.1 = 0.22 ×100 = 22; 7Y: 0.3×1.1 = 0.33 ×100 = 33; 9Y is not on the Work Order → 0.
    assert.equal(row.applicableQuantity, 200);
    assert.equal(row.quantity, 55);
    assert.equal(row.consumption, 0.275, 'average per piece over the charged sizes');
    assert.deepEqual(row.sizeBreakdown!.map((b: any) => [b.size, b.willBeCut, b.onWorkOrder]), [['2Y', 100, true], ['7Y', 100, true], ['9Y', 0, false]], 'matched case-insensitively, labelled as on the Work Order');
    const warnings = await requirements.getMappingWarnings(w.wo, 'trim');
    assert.ok(warnings.some((m) => /size 9Y selected on the BOM is not on this Work Order/.test(m)), warnings.join(' | '));

    // Work Order changes its own copy: only 3Y at 2 → 200; reported as an override of the Style Card.
    const lines = (await http('GET', `/${w.wo}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=trim`)).lines.trim;
    await http('PUT', `/${w.wo}/bom/trim`, lines.map((l: any) => ({ ...l, sizeQuantities: [{ size: '3Y', quantity: 2 }] })));
    const [own] = await http('GET', `/${w.wo}/bom/trim`);
    assert.ok(own.overriddenFields.includes('sizeQuantities'));
    const [after] = await trimRows(w.wo);
    assert.deepEqual([after.applicableQuantity, after.quantity], [100, 220]);
    // Consumption can't be typed over a per-size line on the Requirements screen.
    await assert.rejects(requirements.setConsumptionForLine(w.wo, 'trim', String(own.id), 5, 1, 'u1'), /quantity per size/);
    // Clearing the sizes on the Work Order → every size at the line's Quantity again (1 × 1.1 × 600).
    await http('PUT', `/${w.wo}/bom/trim`, [{ ...own, sizeQuantities: null }]);
    const [cleared] = await trimRows(w.wo);
    assert.deepEqual([cleared.applicableQuantity, cleared.quantity, cleared.sizeBreakdown], [600, 660, null]);
  });

  test('invalid size lists are refused before anything is written; Process lines never keep sizes', async () => {
    const w = await world();
    for (const [bad, msg] of [
      [[{ size: '3Y', quantity: -1 }], /cannot be negative/],
      [[{ size: '3Y', quantity: 1 }, { size: '3y', quantity: 2 }], /selected twice/],
      [[{ size: '', quantity: 1 }], /needs a name/],
      ['not json', /not valid/],
      [{ size: '3Y' }, /not valid/],
    ] as const) {
      await assert.rejects(extras.upsertBomLines(w.sc.id, [{ lineType: 'trim', quantity: 1, sizeQuantities: bad }]), msg);
    }
    assert.equal(await prisma.styleBomLine.count({ where: { styleCardId: w.sc.id } }), 0, 'nothing saved');

    const saved = await extras.upsertBomLines(w.sc.id, [
      { lineType: 'process', quantity: 1, sizeQuantities: SIZES },
      { lineType: 'fabric', quantity: 1, sizeQuantities: SIZES },
      { lineType: 'trim', quantity: 1, sizeQuantities: SIZES },
      { lineType: 'ornament', quantity: 1, sizeQuantities: SIZES },
    ]);
    assert.deepEqual(saved.map((l: any) => [l.lineType, l.sizeQuantities]), [['process', null], ['fabric', SIZES], ['trim', SIZES], ['ornament', SIZES]], 'a Process line drops sizes');

    // Work Order: a bad list leaves the stored BOM exactly as it was.
    await http('PUT', `/${w.wo}/bom/trim`, [{ inventoryId: w.label, variant1: 'OK', quantity: 1, sizeQuantities: SIZES }]);
    const r = await call('PUT', `/${w.wo}/bom/trim`, [{ inventoryId: w.label, variant1: 'BAD', quantity: 1, sizeQuantities: [{ size: '3Y', quantity: 'x' }] }]);
    assert.equal(r.status, 400);
    assert.deepEqual((await http('GET', `/${w.wo}/bom/trim`)).map((l: any) => [l.variant1, l.sizeQuantities]), [['OK', SIZES]]);
    await http('PUT', `/${w.wo}/bom/process`, [{ variant1: 'P', quantity: 1, sizeQuantities: SIZES }]);
    assert.deepEqual((await http('GET', `/${w.wo}/bom/process`)).map((l: any) => l.sizeQuantities), [null]);
    await http('PUT', `/${w.wo}/bom/ornament`, [{ variant1: 'O', quantity: 1, sizeQuantities: SIZES }]);
    assert.deepEqual((await http('GET', `/${w.wo}/bom/ornament`)).map((l: any) => l.sizeQuantities), [SIZES]);

    assert.deepEqual(normalizeSizeQuantities(JSON.stringify([{ size: ' 3Y ', quantity: '0.66666' }])), [{ size: '3Y', quantity: 0.6667 }], 'text form, trimmed, 4 decimals');
    assert.equal(normalizeSizeQuantities([]), null);
    assert.equal(normalizeSizeQuantities(undefined), undefined);
  });
});

describe('Fabric BOM "Select Size" — sizes within each Production Color, and Yarn through the Fabric line', () => {
  test('a common Fabric line is charged per colour for its chosen sizes only; a mapped line only its colour\'s sizes; Yarn follows', async () => {
    const fabric = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('FAB')}, 'Fleece', 'FABRIC', 0) RETURNING "RecId" as id`);
    const yarn = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('YARN')}, 'Cotton 30s', 'YARN', 0) RETURNING "RecId" as id`);
    const sc = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'HOODIE', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1', sizes: ['2Y', '3Y'] } as any });
    const wo = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${sc.id}, 0) RETURNING "RecId" as id`);
    const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${wo}, 1, 0) RETURNING "RecId" as id`);
    for (const [i, [cell, qty]] of ([['Navy‖2Y', 100], ['Navy‖3Y', 50], ['Red‖2Y', 30], ['Red‖3Y', 20]] as const).entries()) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "SubNo", "Explanation", "Quantity", "IsDeleted") VALUES (${itemId}, ${i + 1}, ${cell}, ${qty}, 0)`;
    }
    // Own Work Order Fabric BOM: a common line (no colour) for 2Y only, and a line mapped to Red for 3Y only.
    await http('PUT', `/${wo}/bom/fabric`, [
      { inventoryId: fabric, variant1: 'BODY', quantity: 9, sizeQuantities: [{ size: '2Y', quantity: 0.5 }] },
      { inventoryId: fabric, variant1: 'HOOD', variant2: 'Red', quantity: 9, wastage: 10, sizeQuantities: [{ size: '3Y', quantity: 2 }] },
    ]);
    const rows = await requirements.getMaterialRequirements(wo, 'fabric', { requirements: true });
    // BODY: Navy 2Y 100 × 0.5 = 50; Red 2Y 30 × 0.5 = 15. HOOD: Red 3Y 20 × 2.2 = 44.
    assert.deepEqual(rows.map((r: any) => [r.variant1, r.matchedColor, r.applicableQuantity, r.quantity, r.sizeBreakdown?.map((b: any) => b.size)]),
      [['BODY', 'Navy', 100, 50, ['2Y']], ['BODY', 'Red', 30, 15, ['2Y']], ['HOOD', 'Red', 20, 44, ['3Y']]]);
    // Yarn: 50 % of each Fabric row's requirement.
    const withRecipe = new FabricYarnRequirementsService(prisma, svc, { resolveEffectiveRecipe: async () => [{ yarnInventoryId: yarn, percentage: 50 }] } as any, new AuditService(prisma));
    const yarnRows = await withRecipe.getYarnRequirements(wo, { requirements: true });
    assert.deepEqual(yarnRows.map((r: any) => [r.garmentColor, r.quantity, r.sizeBreakdown?.map((b: any) => b.size)]), [['Navy', 25, ['2Y']], ['Red', 7.5, ['2Y']], ['Red', 22, ['3Y']]]);
    // Consumption can't be typed over a per-size Fabric line either.
    const own = await http('GET', `/${wo}/bom/fabric`);
    await assert.rejects(requirements.setConsumptionForLine(wo, 'fabric', String(own[0].id), 5, 1, 'u1'), /quantity per size/);
  });
});

describe('Ornament Requirements (user-confirmed 2026-12-23: calculated like Trim)', () => {
  test('one row per line against the whole order, sizes honoured, own type 4, own lock, Trim untouched', async () => {
    const { wo } = await world();
    const bead = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('BEAD')}, 'Bead', 'ORNAMENT', 0) RETURNING "RecId" as id`);
    // Variant-2 Red is NOT on the order (Navy only) — Ornament, like Trim, ignores Production Color.
    await http('PUT', `/${wo}/bom/ornament`, [
      { inventoryId: bead, variant1: 'FRONT', variant2: 'Red', quantity: 2 },
      { inventoryId: bead, variant1: 'BACK', quantity: 9, sizeQuantities: [{ size: '2Y', quantity: 1 }, { size: '9Y', quantity: 1 }] },
    ]);
    const rows = await requirements.getMaterialRequirements(wo, 'ornament', { requirements: true });
    // FRONT: 600 pcs × 2 = 1200. BACK: 2Y 100 × 1 = 100 (9Y not on the order → 0).
    assert.deepEqual(rows.map((r: any) => [r.variant1, r.applicableQuantity, r.quantity]), [['FRONT', 600, 1200], ['BACK', 100, 100]]);
    const warnings = await requirements.getMappingWarnings(wo, 'ornament');
    assert.ok(warnings.some((w) => /^Ornament .*9Y/.test(w)), JSON.stringify(warnings));
    assert.ok(!warnings.some((w) => /Red/.test(w)), 'no colour warnings for Ornament');

    await requirements.save(wo, 'ornament', 1, 'u1');
    const saved = await prisma.$queryRaw<any[]>`SELECT r."RequirementType" t, SUM(r."Quantity")::float q FROM "MA_Requirement" r JOIN "MA_WorkOrderItem" i ON i."RecId" = r."WorkOrderItemId" WHERE i."WorkOrderId" = ${wo} AND r."IsDeleted" = 0 GROUP BY 1`;
    assert.deepEqual(saved.map((s) => [Number(s.t), s.q]), [[4, 1300]]);
    assert.equal(await requirements.hasSavedHistory(wo, 'trim'), false, 'Trim keeps its own records');

    // Ornament's own lock: locking it never locks Trim.
    await requirements.lockRequirement(wo, 'ornament', 'u1');
    assert.equal((await requirements.getLockStatus(wo, 'ornament', 'u1') as any).isLocked, true);
    assert.equal((await requirements.getLockStatus(wo, 'trim', 'u1') as any).isLocked, false);
    await assert.rejects(requirements.save(wo, 'ornament', 1, 'u1'), /lock/i);
  });
});
