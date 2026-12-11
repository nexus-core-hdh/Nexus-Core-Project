// Style Card BOM vs Work Order BOM — after its initial transfer a Work Order's BOM is INDEPENDENT
// (approved 2026-11-22). The Style Card BOM is copied only by creating the Work Order / an explicit
// "Transfer from Style Card"; reads and normal Saves never merge, add or restore Style Card values.
// Real HTTP routes + the real WorkOrderService on the throwaway test database (`npm run test:bom-transfer`).
// Each test seeds its own Style Card and Work Orders; nothing outside them is touched.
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
import { CuttingCardService } from '../../src/modules/legacy-erp/cutting-card.service';
import * as MAP from '../../../frontend/lib/plm/production-colour-mapping';

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
let prisma: PrismaService;
let svc: WorkOrderService;
let requirements: FabricYarnRequirementsService;
let cutting: CuttingCardService;
let app: any;
let base = '';

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  requirements = new FabricYarnRequirementsService(prisma, svc, null as any, new AuditService(prisma));
  cutting = new CuttingCardService(prisma, svc, requirements, { getById: async () => null } as any, new AuditService(prisma));
  @Module({ controllers: [WorkOrderController], providers: [{ provide: WorkOrderService, useValue: svc }, { provide: YarnCardSatellitesService, useValue: {} }, { provide: WorkOrderHistoryService, useValue: {} }] })
  class M {}
  app = await NestFactory.create(M, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${app.getHttpServer().address().port}/legacy-erp/work-orders`;
});
after(async () => { await app?.close(); await prisma?.$disconnect(); });

const http = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  assert.equal(res.status, 200, `${method} ${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
};
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);

/** SC-2026-8611 shape: F1 = DARK DENIM, JUNE BUG, MIXED GRAY (Terry); F2 = DARK DENIM (Rib). Two Work Orders from it. */
async function world() {
  const terry = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('TERRY')}, 'Terry', 'FABRIC', 0) RETURNING "RecId" as id`);
  const rib = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('RIB')}, 'Rib', 'FABRIC', 0) RETURNING "RecId" as id`);
  const cc: Record<string, string> = {};
  for (const n of ['DARK DENIM', 'JUNE BUG', 'MIXED GRAY', 'NAVY', 'BLACK']) cc[n] = (await prisma.colorCard.create({ data: { code: uniq(n), name: n, color: '#000', branchId: 'b1' } })).id;
  const sc = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'JOGGERS PANT', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1' } });
  const styleLines: { id: string }[] = [];
  for (const [i, [v, inv, colour, qty]] of ([['F1', terry, 'DARK DENIM', 0.85], ['F1', terry, 'JUNE BUG', 0.85], ['F1', terry, 'MIXED GRAY', 0.85], ['F2', rib, 'DARK DENIM', 0.05]] as const).entries()) {
    styleLines.push(await prisma.styleBomLine.create({ data: { styleCardId: sc.id, lineType: 'fabric', sortOrder: i, fabricInventoryId: inv, variant: v, colorCardId: cc[colour], quantity: qty, unitPrice: 2, wastePct: 4 } as any }));
  }
  const workOrder = () => one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${sc.id}, 0) RETURNING "RecId" as id`);
  const name = (id: string) => Object.entries(cc).find(([, v]) => v === id)?.[0] ?? String(id);
  return { sc, styleLines, cc, name, terry, rib, woA: await workOrder(), woB: await workOrder() };
}
type W = Awaited<ReturnType<typeof world>>;
/** Initial transfer, exactly as the screen does it: read the Transfer preview, save it as the Work Order's BOM. */
const transfer = async (w: W, wo: number) => http('PUT', `/${wo}/bom/fabric`, (await http('GET', `/${wo}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=fabric`)).lines.fabric);
/** A normal Save of what the screen loaded (BomTab.save: PUT exactly the lines it read). */
const normalSave = async (wo: number) => http('PUT', `/${wo}/bom/fabric`, await http('GET', `/${wo}/bom/fabric`));
const view = (w: W, lines: any[]) => lines.map((l) => `${l.variant1}·${w.name(l.colorCardId)} q=${Number(l.quantity)} w=${Number(l.wastage)} p=${Number(l.price)} pc=${l.variant2 || ''}`);
const stored = async (wo: number) => prisma.$queryRaw<any[]>`
  SELECT ri."Variant1" v1, ri."ColorCardId" cc, ri."InventoryId" inv, ri."Quantity"::text q, ri."Wastage"::text w, ri."Price"::text p, ri."Variant2" v2
  FROM "MA_RecipeItem" ri JOIN "MA_Recipe" r ON r."RecId" = ri."RecipeId"
  WHERE r."WorkOrderId" = ${wo} AND r."RecipeType" = 1 AND ri."IsDeleted" = 0 AND r."IsDeleted" = 0 ORDER BY ri."RecId"`;
const storedView = async (w: W, wo: number) => (await stored(wo)).map((r) => `${r.v1}·${w.name(r.cc)} q=${Number(r.q)} w=${Number(r.w)} p=${Number(r.p)} pc=${r.v2 || ''}`);
/** The Style Card BOM changes after the Work Orders exist: F1·DARK DENIM qty/waste, F1·JUNE BUG → BLACK, new material F9. */
async function changeStyleCard(w: W) {
  await prisma.styleBomLine.update({ where: { id: w.styleLines[0].id }, data: { quantity: 2, wastePct: 10 } as any });
  await prisma.styleBomLine.update({ where: { id: w.styleLines[1].id }, data: { colorCardId: w.cc['BLACK'] } as any });
  await prisma.styleBomLine.create({ data: { styleCardId: w.sc.id, lineType: 'fabric', sortOrder: 9, fabricInventoryId: w.rib, variant: 'F9', colorCardId: w.cc['BLACK'], quantity: 3, unitPrice: 1, wastePct: 0 } as any });
}
const INITIAL = ['F1·DARK DENIM q=0.85 w=4 p=2 pc=', 'F1·JUNE BUG q=0.85 w=4 p=2 pc=', 'F1·MIXED GRAY q=0.85 w=4 p=2 pc=', 'F2·DARK DENIM q=0.05 w=4 p=2 pc='];

describe('Style Card BOM vs Work Order BOM — independent after the initial transfer (real routes, test database)', () => {
  test('A — creating/transferring copies the Style Card BOM into the Work Order (materials, variants, colours, qty, waste, price)', async () => {
    const w = await world();
    await transfer(w, w.woA);
    assert.deepEqual(await storedView(w, w.woA), INITIAL);
    assert.deepEqual(view(w, await http('GET', `/${w.woA}/bom/fabric`)), INITIAL);
    assert.deepEqual((await stored(w.woA)).map((r) => [r.v1, Number(r.inv)]), [['F1', w.terry], ['F1', w.terry], ['F1', w.terry], ['F2', w.rib]], 'materials and variant assignments');
  });

  test('B/D/E — Work Order edits (qty, waste, price, colour replaced, a line removed, a mapping) survive Save + reload + another Save', async () => {
    const w = await world();
    await transfer(w, w.woA);
    const lines = await http('GET', `/${w.woA}/bom/fabric`);
    const edited = lines
      .filter((l: any) => l.colorCardId !== w.cc['MIXED GRAY']) // E: remove F1·MIXED GRAY
      .map((l: any) => (l.colorCardId === w.cc['DARK DENIM'] && l.variant1 === 'F1' ? { ...l, quantity: 5, wastage: 7, price: 9, variant2: 'DARK DENIM' } // B + a mapping
        : l.colorCardId === w.cc['JUNE BUG'] ? { ...l, colorCardId: w.cc['NAVY'] } : l)); // D: colour replaced
    await http('PUT', `/${w.woA}/bom/fabric`, edited);
    const EXPECT = ['F1·DARK DENIM q=5 w=7 p=9 pc=DARK DENIM', 'F1·NAVY q=0.85 w=4 p=2 pc=', 'F2·DARK DENIM q=0.05 w=4 p=2 pc='];
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(view(w, await http('GET', `/${w.woA}/bom/fabric`)), EXPECT, `reload #${i + 1}`);
      await normalSave(w.woA);
      assert.deepEqual(await storedView(w, w.woA), EXPECT, `stored after normal Save #${i + 1}: nothing restored from the Style Card`);
    }
  });

  test('C — clear a mapping, Save, reopen, Save again: stays blank', async () => {
    const w = await world();
    await transfer(w, w.woA);
    const mapped = (await http('GET', `/${w.woA}/bom/fabric`)).map((l: any) => ({ ...l, variant2: l.variant1 === 'F1' && l.colorCardId === w.cc['JUNE BUG'] ? 'JUNE BUG' : l.variant2 }));
    await http('PUT', `/${w.woA}/bom/fabric`, mapped);
    const own = await http('GET', `/${w.woA}/bom/fabric`);
    await http('PUT', `/${w.woA}/bom/fabric`, MAP.clearCellMapping(own, MAP.materialIndexes(own, 'fabric', 'fabric:variant:f1'), 'JUNE BUG'));
    await normalSave(w.woA);
    await normalSave(w.woA);
    assert.deepEqual(await storedView(w, w.woA), INITIAL, 'blank after reload and two Saves');
  });

  test('F — the Style Card BOM changes after the Work Orders exist: reload and normal Save never sync it (edited and untouched Work Orders alike)', async () => {
    const w = await world();
    await transfer(w, w.woA);
    await transfer(w, w.woB);
    const lines = await http('GET', `/${w.woA}/bom/fabric`);
    await http('PUT', `/${w.woA}/bom/fabric`, lines.map((l: any) => (l.variant1 === 'F2' ? { ...l, quantity: 0.07 } : l))); // A edited, B untouched
    await changeStyleCard(w);

    const A = ['F1·DARK DENIM q=0.85 w=4 p=2 pc=', 'F1·JUNE BUG q=0.85 w=4 p=2 pc=', 'F1·MIXED GRAY q=0.85 w=4 p=2 pc=', 'F2·DARK DENIM q=0.07 w=4 p=2 pc='];
    assert.deepEqual(view(w, await http('GET', `/${w.woA}/bom/fabric`)), A, 'A: no new Style Card quantity/waste/colour, no F9');
    assert.deepEqual(view(w, await http('GET', `/${w.woB}/bom/fabric`)), INITIAL, 'B (never edited): its own saved BOM, not the Style Card\'s new values');
    await normalSave(w.woA);
    await normalSave(w.woB);
    assert.deepEqual(await storedView(w, w.woA), A, 'A stored after Save');
    assert.deepEqual(await storedView(w, w.woB), INITIAL, 'B stored after Save');

    // Still reported (information only): the Style Card's current values and its materials this Work Order lacks.
    const eff = await svc.resolveEffectiveBom(w.woB, 'fabric');
    assert.equal(Number(eff.lines[0].styleCardValues.quantity), 2);
    assert.deepEqual(eff.lines[0].overriddenFields, ['quantity', 'wastage']);
    assert.deepEqual(eff.removedOnWorkOrder.map((l: any) => l.variant1), ['F9']);
  });

  test('G — the explicit Transfer from Style Card still brings the Style Card\'s CURRENT BOM (the only way it reaches an existing Work Order)', async () => {
    const w = await world();
    await transfer(w, w.woA);
    await changeStyleCard(w);
    const preview = (await http('GET', `/${w.woA}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=fabric`)).lines.fabric;
    assert.deepEqual(view(w, preview), ['F1·DARK DENIM q=2 w=10 p=2 pc=', 'F1·BLACK q=0.85 w=4 p=2 pc=', 'F1·MIXED GRAY q=0.85 w=4 p=2 pc=', 'F2·DARK DENIM q=0.05 w=4 p=2 pc=', 'F9·BLACK q=3 w=0 p=1 pc=']);
    assert.deepEqual(await storedView(w, w.woA), INITIAL, 'the preview alone writes nothing');
    await http('PUT', `/${w.woA}/bom/fabric`, preview); // the user Saves the transferred lines
    assert.deepEqual(view(w, await http('GET', `/${w.woA}/bom/fabric`)), view(w, preview));
  });

  test('I — editing one Work Order changes neither the other Work Order nor the Style Card', async () => {
    const w = await world();
    await transfer(w, w.woA);
    await transfer(w, w.woB);
    const styleBefore = await prisma.styleBomLine.findMany({ where: { styleCardId: w.sc.id }, orderBy: { sortOrder: 'asc' } });
    await http('PUT', `/${w.woA}/bom/fabric`, (await http('GET', `/${w.woA}/bom/fabric`)).slice(1).map((l: any) => ({ ...l, quantity: 9 })));
    assert.deepEqual(await storedView(w, w.woB), INITIAL);
    assert.deepEqual(await prisma.styleBomLine.findMany({ where: { styleCardId: w.sc.id }, orderBy: { sortOrder: 'asc' } }), styleBefore);
  });

  test('J — repeated loads and Saves never duplicate or change lines', async () => {
    const w = await world();
    await transfer(w, w.woA);
    for (let i = 0; i < 3; i++) { await http('GET', `/${w.woA}/bom/fabric`); await normalSave(w.woA); }
    assert.deepEqual(await storedView(w, w.woA), INITIAL);
  });
});

// ── Initialized vs intentionally empty vs uninitialized (MA_Recipe header) — Requirements and Cutting too ──
const headers = async (wo: number) => (await prisma.$queryRaw<any[]>`SELECT "RecipeType"::int t FROM "MA_Recipe" WHERE "WorkOrderId" = ${wo} AND "IsDeleted" = 0 ORDER BY 1`).map((r) => r.t);
const reqMaterials = async (w: W, wo: number) => (await requirements.resolveBomLines(wo, 'fabric')).map((l: any) => `${l.variant1}·${w.name(l.colorCardId)}`);

describe('Initialized, intentionally empty and uninitialized BOM types (real routes, real Requirements/Cutting services, test database)', () => {
  test('C — an uninitialized type is never populated by reads, an empty BOM-tab Save or a mapping attempt; its header is not created', async () => {
    const w = await world();
    const status0 = await http('GET', `/${w.woA}/bom-status`);
    assert.deepEqual(status0.fabric, { initialized: false, lines: 0 });
    await http('GET', `/${w.woA}/bom/fabric`); // reads
    for (const lt of ['fabric', 'trim', 'ornament', 'process']) await http('PUT', `/${w.woA}/bom/${lt}`, []); // the BOM tab's Save of 4 empty grids
    assert.deepEqual(await headers(w.woA), [], 'saving zero lines does not initialize a type');
    assert.deepEqual(await stored(w.woA), []);
    // A C/S Details mapping attempt is refused as "uninitialized" (the screen then asks for Transfer).
    const latest = await MAP.latestBomTypeLines({ listOwn: () => http('GET', `/${w.woA}/bom/fabric`), isInitialized: async () => (await http('GET', `/${w.woA}/bom-status`)).fabric.initialized });
    assert.deepEqual(latest, { ok: false, reason: 'uninitialized' });
    // A Requirements edit on it is refused too — no implicit transfer any more.
    await assert.rejects(requirements.setMaterialColorForLine(w.woA, 'fabric', String(w.styleLines[0].id), w.cc['NAVY'], 1, '1'), (e: any) => e.getStatus?.() === 409 && /Transfer from Style Card/.test(e.message));
    assert.deepEqual(await stored(w.woA), [], 'still nothing written');
    // Read-only: Requirements/Cutting may still PREVIEW the Style Card BOM for a never-initialized type.
    assert.deepEqual(await reqMaterials(w, w.woA), ['F1·DARK DENIM', 'F1·JUNE BUG', 'F1·MIXED GRAY', 'F2·DARK DENIM']);
    assert.equal((await requirements.getBomSource(w.woA, 'fabric')).source, 'style-card');
  });

  test('B — an initialized type whose lines were all removed stays EMPTY everywhere: reads, Requirements, Cutting, Save', async () => {
    const w = await world();
    await transfer(w, w.woA);
    await http('PUT', `/${w.woA}/bom/fabric`, []); // the user removed every Fabric line and saved
    assert.deepEqual((await http('GET', `/${w.woA}/bom-status`)).fabric, { initialized: true, lines: 0 });
    assert.deepEqual(await http('GET', `/${w.woA}/bom/fabric`), []);
    assert.deepEqual(await reqMaterials(w, w.woA), [], 'Requirements: no Style Card lines');
    assert.equal((await requirements.getBomSource(w.woA, 'fabric')).source, 'work-order');
    assert.deepEqual(await cutting.listApplicableFabrics(w.woA, 'DARK DENIM'), [], 'Cutting: no Style Card fabrics');
    await normalSave(w.woA);
    assert.deepEqual(await stored(w.woA), []);
    const latest = await MAP.latestBomTypeLines({ listOwn: () => http('GET', `/${w.woA}/bom/fabric`), isInitialized: async () => (await http('GET', `/${w.woA}/bom-status`)).fabric.initialized });
    assert.deepEqual(latest, { ok: true, lines: [], source: 'own' }, 'C/S Details sees its own, empty BOM');
  });

  test('I — Requirements and Cutting use only the Work Order\'s own lines (a removed material stays out, a Style Card addition does not come in)', async () => {
    const w = await world();
    await transfer(w, w.woA);
    await http('PUT', `/${w.woA}/bom/fabric`, (await http('GET', `/${w.woA}/bom/fabric`)).filter((l: any) => l.variant1 !== 'F2')); // remove F2
    await changeStyleCard(w); // the Style Card adds F9 and changes F1 lines
    assert.deepEqual(await reqMaterials(w, w.woA), ['F1·DARK DENIM', 'F1·JUNE BUG', 'F1·MIXED GRAY']);
    const lines = await requirements.resolveBomLines(w.woA, 'fabric');
    assert.ok(lines.every((l: any) => Number(l.quantity) === 0.85), 'own quantities, not the Style Card\'s new ones');
    const mapped = (await http('GET', `/${w.woA}/bom/fabric`)).map((l: any) => ({ ...l, variant2: l.colorCardId === w.cc['DARK DENIM'] ? 'DARK DENIM' : l.variant2 }));
    await http('PUT', `/${w.woA}/bom/fabric`, mapped);
    const fabrics = await cutting.listApplicableFabrics(w.woA, 'DARK DENIM');
    assert.equal(fabrics.length, 1, 'Cutting: only its own F1 material');
    assert.ok(!JSON.stringify(fabrics).includes('F9') && !JSON.stringify(fabrics).includes('"F2"'));
  });

  test('H — Fabric, Trim, Ornament and Process are independent: one type\'s state never changes another\'s', async () => {
    const w = await world();
    await prisma.styleBomLine.create({ data: { styleCardId: w.sc.id, lineType: 'trim', sortOrder: 0, variant: 'LABEL', quantity: 1 } as any });
    await transfer(w, w.woA); // Fabric only (explicit, one type)
    assert.deepEqual(await headers(w.woA), [1], 'only Fabric initialized');
    const status = await http('GET', `/${w.woA}/bom-status`);
    assert.deepEqual([status.fabric.initialized, status.trim.initialized, status.ornament.initialized, status.process.initialized], [true, false, false, false]);
    assert.equal((await requirements.resolveBomLines(w.woA, 'trim')).length, 1, 'uninitialized Trim: read-only Style Card preview');
    assert.deepEqual(await http('GET', `/${w.woA}/bom/trim`), [], 'but the Work Order owns no Trim');
    // Trim transferred explicitly, then emptied: empty; Fabric untouched.
    await http('PUT', `/${w.woA}/bom/trim`, (await http('GET', `/${w.woA}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=trim`)).lines.trim);
    await http('PUT', `/${w.woA}/bom/trim`, []);
    assert.deepEqual(await requirements.resolveBomLines(w.woA, 'trim'), []);
    assert.deepEqual(await storedView(w, w.woA), INITIAL, 'Fabric unchanged');
  });
});

describe('Trim Requirements — follow the Fabric BOM rules except the Variant / Production Color dependence (user-confirmed 2026-12-11)', () => {
  /** Manufacturing Quantities on the Work Order's primary Style Info line: colour‖size → qty. */
  async function quantities(wo: number, cells: [string, number][]) {
    const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${wo}, 1, 0) RETURNING "RecId" as id`);
    for (const [i, [cell, qty]] of cells.entries()) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "SubNo", "Explanation", "Quantity", "IsDeleted") VALUES (${itemId}, ${i + 1}, ${cell}, ${qty}, 0)`;
    }
  }
  const emptyTrimHeader = (wo: number) => prisma.$executeRaw`INSERT INTO "MA_Recipe" ("WorkOrderId", "RecipeType", "IsDeleted") VALUES (${wo}, 2, 0)`;

  test('a Trim BOM header that never held a line (an older empty save) reads the Style Card Trim BOM; Fabric\'s empty header still does not', async () => {
    const w = await world();
    await prisma.styleBomLine.create({ data: { styleCardId: w.sc.id, lineType: 'trim', sortOrder: 0, fabricInventoryId: w.rib, variant: '', quantity: 10 } as any });
    await emptyTrimHeader(w.woA);
    await prisma.$executeRaw`INSERT INTO "MA_Recipe" ("WorkOrderId", "RecipeType", "IsDeleted") VALUES (${w.woA}, 1, 0)`; // Fabric: same old empty header
    const status = await http('GET', `/${w.woA}/bom-status`);
    assert.deepEqual([status.trim, status.fabric], [{ initialized: false, lines: 0 }, { initialized: true, lines: 0 }]);
    assert.equal((await requirements.resolveBomLines(w.woA, 'trim')).length, 1, 'Trim: the Style Card line comes through');
    assert.equal((await requirements.getBomSource(w.woA, 'trim')).source, 'style-card');
    assert.deepEqual(await requirements.resolveBomLines(w.woA, 'fabric'), [], 'Fabric unchanged: an initialized empty type stays empty');
    // A Trim BOM the user emptied (it held lines) stays empty.
    await http('PUT', `/${w.woB}/bom/trim`, (await http('GET', `/${w.woB}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=trim`)).lines.trim);
    await http('PUT', `/${w.woB}/bom/trim`, []);
    assert.deepEqual((await http('GET', `/${w.woB}/bom-status`)).trim, { initialized: true, lines: 0 });
    assert.deepEqual(await requirements.resolveBomLines(w.woB, 'trim'), []);
  });

  test('every Trim line is ONE row against the whole Will-Be-Cut total — whatever its Variant-2 or Material Color; Fabric stays colour-wise', async () => {
    const w = await world();
    for (const [i, [cc, v2]] of ([[null, null], [w.cc['NAVY'], null], [w.cc['NAVY'], 'DARK DENIM'], [null, 'NO SUCH COLOUR']] as const).entries()) {
      await prisma.styleBomLine.create({ data: { styleCardId: w.sc.id, lineType: 'trim', sortOrder: i, fabricInventoryId: w.rib, variant: `T${i}`, colorCardId: cc, quantity: 2 } as any });
    }
    await quantities(w.woA, [['DARK DENIM‖S', 100], ['DARK DENIM‖M', 50], ['JUNE BUG‖S', 30]]);
    // Own Trim lines (with the Variant-2 mappings) via an explicit transfer.
    const lines = (await http('GET', `/${w.woA}/bom/style-card-transfer?styleCardId=${w.sc.id}&lineType=trim`)).lines.trim;
    await http('PUT', `/${w.woA}/bom/trim`, lines.map((l: any, i: number) => ({ ...l, variant2: [null, null, 'DARK DENIM', 'NO SUCH COLOUR'][i] })));
    const trim = await requirements.getMaterialRequirements(w.woA, 'trim', { requirements: true });
    assert.deepEqual(trim.map((r: any) => [r.variant1, r.applicableQuantity, r.matchedColor]), [['T0', 180, null], ['T1', 180, null], ['T2', 180, null], ['T3', 180, null]]);
    assert.deepEqual((await requirements.getMappingWarnings(w.woA, 'trim')).filter((m) => /Production Color/.test(m)), [], 'no colour-mapping warnings for Trim');
    // Fabric unchanged: a coloured line without a mapping still gets no requirement, a mapped one only its colour.
    await transfer(w, w.woA);
    await http('PUT', `/${w.woA}/bom/fabric`, (await http('GET', `/${w.woA}/bom/fabric`)).map((l: any, i: number) => ({ ...l, variant2: i === 0 ? 'DARK DENIM' : null })));
    const fabric = await requirements.getMaterialRequirements(w.woA, 'fabric', { requirements: true });
    assert.deepEqual(fabric.map((r: any) => [r.variant1, r.applicableQuantity, r.matchedColor]), [['F1', 150, 'DARK DENIM']]);
    assert.ok((await requirements.getMappingWarnings(w.woA, 'fabric')).some((m) => /not mapped to a Production Color/.test(m)));
  });
});
