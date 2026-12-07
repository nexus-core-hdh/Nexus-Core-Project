// Work Order C/S Details — automatic colour mapping ("position, no wrap"), end to end through the REAL
// HTTP routes and the REAL WorkOrderService on the throwaway test database (`npm run test:bom-transfer`).
// Each test seeds its own SC-2026-8606-shaped Style Card (F1 5 colours, F3 1, F2 4 — Choose Color saved
// as one StyleBomLine per colour, in sortOrder) and a Work Order with W/O-000211's 4 Production Colors,
// then does exactly what the Work Order screen does: load the BOM, read the Transfer preview, apply the
// frontend's own rule (frontend/lib/plm/production-colour-mapping.ts), save (PUT) and reload (GET).
// Nothing outside the seeded rows is touched; nothing is deleted.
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
// The Work Order screen's own rule — the same module the page imports.
import * as MAP from '../../../frontend/lib/plm/production-colour-mapping';

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;

let prisma: PrismaService;
let app: any;
let requirements: FabricYarnRequirementsService;
let base = '';

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const svc = new WorkOrderService(prisma, new AuditService(prisma), null as any);
  requirements = new FabricYarnRequirementsService(prisma, svc, null as any, new AuditService(prisma));
  @Module({
    controllers: [WorkOrderController],
    providers: [{ provide: WorkOrderService, useValue: svc }, { provide: YarnCardSatellitesService, useValue: {} }, { provide: WorkOrderHistoryService, useValue: {} }],
  })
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

const DD = 'DARK DENIM', DLG = 'DEEP LICHEN GREEN 18-0312', NB = 'NAVY BLUE', OT = 'OXFORD TAN 15-1306 TCX';
const PRODUCTION = [DD, DLG, NB, OT];
// SC-2026-8606's Choose Color per variant, in its saved order.
const STYLE = [
  ['F1', 'A', ['DARK DENIM', 'DEEP LICHEN GREEN 18-0312', 'NAVY BLUE TCX 041621', 'OXFORD TAN 15-1306 TCX', 'PTA NI KI NAME']],
  ['F3', 'A', ['PTA NI KI NAME']],
  ['F2', 'B', ['TOTAL ECLIPSE 19-4010 TCX', 'SNOW WHITE 11-0602 TCX', 'JUNE BUG 19-5414 TCX', 'PTA NI KI NAME']],
] as const;

async function world() {
  const fabric: Record<string, number> = {};
  for (const f of ['A', 'B']) {
    fabric[f] = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq(`FAB${f}`)}, ${`Fabric ${f}`}, 'FABRIC', 0) RETURNING "RecId" as id`);
  }
  const colourId: Record<string, string> = {};
  for (const name of new Set(STYLE.flatMap(([, , cs]) => cs))) {
    colourId[name] = (await prisma.colorCard.create({ data: { code: uniq('CC'), name, color: '#000000', branchId: 'b1' } })).id;
  }
  const style = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'new test', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1' } });
  let sortOrder = 0;
  for (const [variant, f, colours] of STYLE) {
    for (const c of colours) {
      await prisma.styleBomLine.create({ data: {
        styleCardId: style.id, lineType: 'fabric', sortOrder: sortOrder++, fabricInventoryId: fabric[f], variant, colorCardId: colourId[c],
        quantity: f === 'A' ? 94.905 : 275.184, unitPrice: 1.5, wastePct: 3, dyeWastagePct: 2, mainFabric: f === 'A', willBeCut: true, unitId: null,
      } as any });
    }
  }
  const woId = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${style.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${woId}, 1, 0) RETURNING "RecId" as id`);
  for (const [i, color] of PRODUCTION.entries()) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`${color}‖S`}, 10, ${i + 1}, 0)`;
  }
  const nameOf = (id: string) => Object.entries(colourId).find(([, v]) => v === id)?.[0] ?? null;
  return { woId, styleCardId: style.id, fabric, colourId, nameOf };
}

/** What the screen's Save does for one type: latest lines (own BOM, else the Transfer preview) → rule → PUT. */
/** The user's explicit Transfer from Style Card (Fabric), when the Work Order has no Fabric BOM of its own yet —
 *  the only way Style Card lines enter a Work Order (mapping actions never copy them in). */
/** The Work Order screen's Save for Fabric (page.tsx applyMatchingColoursOnSave, 2026-11-27): the type's own
 *  lines get the rule's mapping for every unmapped eligible colour (no mapping-history filter); a type never
 *  initialized is CREATED from the Style Card's current lines (the Transfer preview route) with the mapping,
 *  in ONE write — only when there is something to map. Each variant's colour order = the Work Order's own line
 *  order; `remapFrom` = the single Production Color saved BEFORE this Save when it now has 2+ (the ONE → 2+ re-map). */
async function screenSaveFabric(w: { woId: number; styleCardId: string }, productionColors: string[], nameOf: (id: string) => string | null, remapFrom: string | null = null) {
  const latest = await MAP.latestBomTypeLines({
    listOwn: () => http('GET', `/${w.woId}/bom/fabric`),
    isInitialized: async () => (await http('GET', `/${w.woId}/bom-status`)).fabric.initialized,
  });
  assert.ok(latest.ok || latest.reason === 'uninitialized');
  const style = (await http('GET', `/${w.woId}/bom/style-card-transfer?styleCardId=${w.styleCardId}&lineType=fabric`)).lines.fabric;
  const creating = !latest.ok;
  const base: any[] = latest.ok ? MAP.remapFromSingleRow(latest.lines, 'fabric', productionColors, remapFrom) : style;
  const proposals = MAP.positionalColourProposals(creating ? MAP.withRealColours(base) : base, 'fabric', productionColors, nameOf);
  if (proposals.length) await http('PUT', `/${w.woId}/bom/fabric`, MAP.applyMatchingColourProposals(base, proposals));
  return { latest: base, proposals, created: creating && proposals.length > 0 };
}
async function saveLikeTheScreen(w: Awaited<ReturnType<typeof world>>) {
  return screenSaveFabric(w, PRODUCTION, w.nameOf);
}
const mapping = (lines: any[], nameOf: (id: string) => string | null) => lines.map((l) => [l.variant1, nameOf(l.colorCardId), l.variant2 || '']);
const storedRows = (woId: number) => prisma.$queryRaw<any[]>`
  SELECT ri."Variant1" v1, ri."Variant2" v2, ri."ColorCardId" cc, ri."InventoryId" inv, ri."Quantity"::text qty, ri."Wastage"::text waste, ri."Price"::text price
  FROM "MA_RecipeItem" ri JOIN "MA_Recipe" r ON r."RecId" = ri."RecipeId"
  WHERE r."WorkOrderId" = ${woId} AND r."RecipeType" = 1 AND ri."IsDeleted" = 0 AND r."IsDeleted" = 0 ORDER BY ri."RecId"`;

const EXPECTED = [
  ['F1', 'DARK DENIM', DD], ['F1', 'DEEP LICHEN GREEN 18-0312', DLG], ['F1', 'NAVY BLUE TCX 041621', NB], ['F1', 'OXFORD TAN 15-1306 TCX', OT], ['F1', 'PTA NI KI NAME', ''],
  ['F3', 'PTA NI KI NAME', DD],
  ['F2', 'TOTAL ECLIPSE 19-4010 TCX', DD], ['F2', 'SNOW WHITE 11-0602 TCX', DLG], ['F2', 'JUNE BUG 19-5414 TCX', NB], ['F2', 'PTA NI KI NAME', OT],
];

// ── Missing Production Color rows (approved: Fabric variants only), SC-2026-8611 / W/O-000216 shape ──
// F1 = DARK DENIM, JUNE BUG 19-5414 TCX (code "19-5414 TCX"), MIXED GRAY R-5; F2 = DARK DENIM; no Main
// Fabric; the Work Order has one Production Color row, DARK DENIM, with real size quantities.
async function world8611({ twoRows = false }: { twoRows?: boolean } = {}) {
  const fabric: number[] = [];
  for (const f of ['TERRY', 'FLATDC']) fabric.push(await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq(f)}, ${f}, 'FABRIC', 0) RETURNING "RecId" as id`));
  const card = async (code: string, name: string) => (await prisma.colorCard.create({ data: { code: `${code} ${RUN}-${++seq}`, name, color: '#000', branchId: 'b1' } }));
  const dd = await card('DARK DENIM', 'DARK DENIM');
  const jb = await card('19-5414 TCX', 'JUNE BUG 19-5414 TCX');
  const mg = await card('MIXED GRAY R-5', 'MIXED GRAY R-5');
  const style = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'JOGGERS PANT', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1' } });
  const lines: [string, number, string][] = [['F1', fabric[0], dd.id], ['F1', fabric[0], jb.id], ['F1', fabric[0], mg.id], ['F2', fabric[1], dd.id]];
  for (const [i, [variant, inv, cc]] of lines.entries()) {
    await prisma.styleBomLine.create({ data: { styleCardId: style.id, lineType: 'fabric', sortOrder: i, fabricInventoryId: inv, variant, colorCardId: cc, quantity: variant === 'F1' ? 0.85 : 0.05, unitPrice: 2, wastePct: 4, mainFabric: false } as any });
  }
  const woId = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${style.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "Explanation", "IsDeleted") VALUES (${woId}, 1, 'JOGGERS PANT', 0) RETURNING "RecId" as id`);
  for (const [i, [size, qty]] of ([['3Y', 1033], ['4Y', 1374]] as const).entries()) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "UnitPrice", "SubNo", "IsDeleted") VALUES (${itemId}, ${`DARK DENIM‖${size}`}, ${qty}, 3.5, ${i + 1}, 0)`;
  }
  if (twoRows) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "UnitPrice", "SubNo", "IsDeleted") VALUES (${itemId}, ${`${jb.code}‖3Y`}, 50, 3.5, 3, 0)`;
  }
  const cards = [dd, jb, mg];
  return { woId, styleCardId: style.id, cards, labelOf: (id: string) => cards.find((c) => c.id === id)?.code ?? null, nameOf: (id: string) => cards.find((c) => c.id === id)?.name ?? null };
}

const SEP = '‖';
/** What the screen's load() rebuilds: Production Color rows (in saved order) with their size quantities. */
async function loadProductionRows(woId: number) {
  const items = await http('GET', `/${woId}/items`);
  const variants = await http('GET', `/items/${items[0].id}/variants`);
  const rows = new Map<string, Record<string, number>>();
  for (const v of variants) {
    const [color, size] = String(v.explanation).split(SEP);
    (rows.get(color) ?? rows.set(color, {}).get(color)!)[size] = Number(v.quantity);
  }
  return [...rows.entries()].map(([color, sizes]) => ({ color, sizes }));
}

/** The screen: add the missing rows, then Save = items → Production Color rows → BOM mapping (the real routes). */
async function openAndSave8611(w: Awaited<ReturnType<typeof world8611>>) {
  const rows = await loadProductionRows(w.woId);
  // C/S Details reads the own lines, or (never initialized) the Style Card's — missing rows from either.
  const style = (await http('GET', `/${w.woId}/bom/style-card-transfer?styleCardId=${w.styleCardId}&lineType=fabric`)).lines.fabric;
  const shown = (await http('GET', `/${w.woId}/bom-status`)).fabric.initialized ? await http('GET', `/${w.woId}/bom/fabric`) : MAP.withRealColours(style);
  const added = MAP.productionRowsToAdd(shown, rows.map((r) => r.color), w.labelOf);
  const allRows = [...rows, ...added.map((color) => ({ color, sizes: {} as Record<string, number> }))];
  const sizes = ['3Y', '4Y'];
  const saved = await http('PUT', `/${w.woId}/items`, [{ explanation: 'JOGGERS PANT' }]);
  await http('PUT', `/items/${saved[0].id}/variants`, allRows.flatMap((r) => sizes.map((s) => ({ explanation: `${r.color}${SEP}${s}`, quantity: r.sizes[s] ?? 0, unitPrice: 3.5, additionalQuantity: 0, barcode: '' }))));
  const { proposals } = await screenSaveFabric(w, allRows.map((r) => r.color), w.nameOf);
  return { added, proposals };
}

describe('Missing Production Color rows — W/O-000216 / SC-2026-8611 through the real routes, test database', () => {
  test('A+E (two Production Colors): the row for F1\'s 3rd colour is added and saved; F1 fills rows 1–3, F2 keeps DARK DENIM only; reload is complete with nothing pending', async () => {
    const w = await world8611({ twoRows: true });
    const [dd, jb, mg] = w.cards.map((c) => c.code);
    const { added, proposals } = await openAndSave8611(w);
    assert.deepEqual(added, [mg]);
    assert.equal(proposals.length, 4);

    const rows = await loadProductionRows(w.woId);
    assert.deepEqual(rows, [
      { color: 'DARK DENIM', sizes: { '3Y': 1033, '4Y': 1374 } }, // F — the existing row and its quantities are untouched
      { color: jb, sizes: { '3Y': 50, '4Y': 0 } },
      { color: mg, sizes: { '3Y': 0, '4Y': 0 } },
    ]);
    const bom = await http('GET', `/${w.woId}/bom/fabric`);
    assert.deepEqual(bom.map((l: any) => [l.variant1, w.labelOf(l.colorCardId), l.variant2]), [
      ['F1', dd, 'DARK DENIM'], ['F1', jb, jb], ['F1', mg, mg], ['F2', dd, 'DARK DENIM'],
    ]);
    const colours = rows.map((r) => r.color);
    assert.deepEqual(MAP.productionRowsToAdd(bom, colours, w.labelOf), [], 'reopen: no row to add');
    assert.deepEqual(MAP.positionalColourProposals(bom, 'fabric', colours, w.nameOf), [], 'reopen: nothing pending');
    assert.deepEqual(MAP.unplacedColours(bom, 'fabric', colours), [], 'reopen: no colour left out');
  });

  test('A (ONE Production Color, 2026-11-26): no rows are added; every F1 colour and F2 map to DARK DENIM, each line keeping its own Material Color; reload complete, nothing pending', async () => {
    const w = await world8611();
    const [dd, jb, mg] = w.cards.map((c) => c.code);
    const { added, proposals } = await openAndSave8611(w);
    assert.deepEqual(added, [], 'no 19-5414 TCX / MIXED GRAY R-5 garment rows');
    assert.equal(proposals.length, 4);
    assert.deepEqual(await loadProductionRows(w.woId), [{ color: 'DARK DENIM', sizes: { '3Y': 1033, '4Y': 1374 } }]);
    const bom = await http('GET', `/${w.woId}/bom/fabric`);
    assert.deepEqual(bom.map((l: any) => [l.variant1, w.labelOf(l.colorCardId), l.variant2]), [
      ['F1', dd, 'DARK DENIM'], ['F1', jb, 'DARK DENIM'], ['F1', mg, 'DARK DENIM'], ['F2', dd, 'DARK DENIM'],
    ]);
    assert.deepEqual(MAP.positionalColourProposals(bom, 'fabric', ['DARK DENIM'], w.nameOf), [], 'reopen: nothing pending');
    assert.deepEqual(MAP.unplacedColours(bom, 'fabric', ['DARK DENIM']), [], 'reopen: no colour left out');
  });

  test('D: opening and saving again adds no row, no mapping and no BOM line', async () => {
    const w = await world8611();
    await openAndSave8611(w);
    const rowsBefore = await loadProductionRows(w.woId);
    const bomBefore = await storedRows(w.woId);
    const again = await openAndSave8611(w);
    assert.deepEqual(again.added, []);
    assert.deepEqual(again.proposals, []);
    assert.deepEqual(await loadProductionRows(w.woId), rowsBefore);
    assert.deepEqual(await storedRows(w.woId), bomBefore);
    assert.equal(bomBefore.length, 4);
  });

  test('own-BOM order: a Work Order-only F2 · NAVY BLUE (not on the Style Card), unmapped, is mapped by Save to row 2 (F2\'s 2nd own colour); Save again changes nothing; quantities kept', async () => {
    const w = await world8611({ twoRows: true });
    const [dd, jb, mg] = w.cards.map((c) => c.code);
    await openAndSave8611(w);
    const navy = await prisma.colorCard.create({ data: { code: `NAVY BLUE ${RUN}-${++seq}`, name: 'NAVY BLUE', color: '#000', branchId: 'b1' } });
    // C/S Details F2 · row "19-5414 TCX" → Select NAVY BLUE (not on the Style Card → setCellMapping appends a line), then Clear.
    const cell = async (edit: (lines: any[], idx: number[]) => any[]) => {
      const own = await http('GET', `/${w.woId}/bom/fabric`);
      await http('PUT', `/${w.woId}/bom/fabric`, edit(own, MAP.materialIndexes(own, 'fabric', 'fabric:variant:f2')));
    };
    await cell((lines, idx) => MAP.setCellMapping(lines, idx, jb, navy.id));
    const label = (id: string) => (id === navy.id ? 'NAVY' : w.labelOf(id));
    assert.deepEqual((await storedRows(w.woId)).map((r) => [r.v1, label(r.cc), r.v2 || '']).slice(3), [['F2', dd, 'DARK DENIM'], ['F2', 'NAVY', jb]], 'manual mapping saved');
    await cell((lines, idx) => MAP.clearCellMapping(lines, idx, jb));
    const cleared = await storedRows(w.woId);
    const EXPECT = [['F1', dd, 'DARK DENIM'], ['F1', jb, jb], ['F1', mg, mg], ['F2', dd, 'DARK DENIM'], ['F2', 'NAVY', '']];
    assert.deepEqual(cleared.map((r) => [r.v1, label(r.cc), r.v2 || '']), EXPECT, 'the Clear persisted; only that cell changed');

    // Own-BOM order (2026-11-27): F2's own colours are DARK DENIM, NAVY BLUE → NAVY BLUE is F2's 2nd → row 2 again.
    const first = await openAndSave8611(w);
    assert.deepEqual(first.proposals.map((p: any) => [label(p.colorCardId), p.productionColor]), [['NAVY', jb]], 'Save #1 maps NAVY BLUE by its own-BOM position');
    assert.deepEqual(first.added, []);
    const second = await openAndSave8611(w);
    assert.deepEqual(second, { added: [], proposals: [] }, 'Save #2 changes nothing');
    const MAPPED = [['F1', dd, 'DARK DENIM'], ['F1', jb, jb], ['F1', mg, mg], ['F2', dd, 'DARK DENIM'], ['F2', 'NAVY', jb]];
    const reloaded = await http('GET', `/${w.woId}/bom/fabric`);
    assert.deepEqual(reloaded.map((l: any) => [l.variant1, label(l.colorCardId), l.variant2 || '']), MAPPED, 'reload: mapped');
    assert.equal((await storedRows(w.woId)).length, cleared.length, 'no line added');
    assert.deepEqual((await loadProductionRows(w.woId)).map((r) => r.color), ['DARK DENIM', jb, mg]);
    assert.deepEqual((await loadProductionRows(w.woId))[0].sizes, { '3Y': 1033, '4Y': 1374 }, 'quantities kept');
    assert.deepEqual((await loadProductionRows(w.woId))[1].sizes, { '3Y': 50, '4Y': 0 }, 'quantities kept');
  });

  test('fully automatic (2026-11-27): F1 · 19-5414 TCX (a Style Card colour) mapped, then unmapped → the next Save maps it again by the rule (mapping history is no obstacle); Save again → nothing more; reload complete', async () => {
    const w = await world8611({ twoRows: true });
    const [dd, jb, mg] = w.cards.map((c) => c.code);
    await openAndSave8611(w); // Style Card defaults fill the new Work Order (all never mapped)
    assert.deepEqual((await http('GET', `/${w.woId}/bom/fabric`)).map((l: any) => [l.variant1, w.labelOf(l.colorCardId), l.variant2]), [
      ['F1', dd, 'DARK DENIM'], ['F1', jb, jb], ['F1', mg, mg], ['F2', dd, 'DARK DENIM'],
    ], 'defaults applied once');
    const history = await http('GET', `/${w.woId}/bom/fabric/mapping-history`);
    assert.equal(history.length, 4, 'every (material, colour) now has a saved mapping in its history');

    const own = await http('GET', `/${w.woId}/bom/fabric`);
    await http('PUT', `/${w.woId}/bom/fabric`, MAP.clearCellMapping(own, MAP.materialIndexes(own, 'fabric', 'fabric:variant:f1'), jb));
    const cleared = await storedRows(w.woId);
    const EXPECT = [['F1', dd, 'DARK DENIM'], ['F1', jb, ''], ['F1', mg, mg], ['F2', dd, 'DARK DENIM']];
    assert.deepEqual(cleared.map((r) => [r.v1, w.labelOf(r.cc), r.v2 || '']), EXPECT);
    assert.equal((await http('GET', `/${w.woId}/bom/fabric/mapping-history`)).length, 4, 'the cleared colour stays in the history (soft-deleted generations)');

    const first = await openAndSave8611(w);
    assert.deepEqual(first.proposals.map((p: any) => [p.materialKey, w.labelOf(p.colorCardId), p.productionColor]), [['fabric:variant:f1', jb, jb]], 'Save #1 maps exactly the unmapped Style Card colour');
    assert.deepEqual(first.added, [], 'no row re-created');
    const second = await openAndSave8611(w);
    assert.deepEqual(second.proposals, [], 'Save #2: nothing left to map');
    const MAPPED = [['F1', dd, 'DARK DENIM'], ['F1', jb, jb], ['F1', mg, mg], ['F2', dd, 'DARK DENIM']];
    assert.deepEqual((await http('GET', `/${w.woId}/bom/fabric`)).map((l: any) => [l.variant1, w.labelOf(l.colorCardId), l.variant2 || '']), MAPPED, 'reload: mapped again');
    const after = await storedRows(w.woId);
    assert.deepEqual(after.map((r) => [r.v1, r.cc, Number(r.qty), Number(r.waste), Number(r.price)]), cleared.map((r) => [r.v1, r.cc, Number(r.qty), Number(r.waste), Number(r.price)]), 'no line added; quantities, waste, prices, materials unchanged');
    assert.deepEqual((await loadProductionRows(w.woId))[0], { color: 'DARK DENIM', sizes: { '3Y': 1033, '4Y': 1374 } });
  });

  test('mapping history is read only and company-scoped like every BOM read', async () => {
    const w = await world8611();
    assert.deepEqual(await http('GET', `/${w.woId}/bom/fabric/mapping-history`), [], 'nothing saved yet');
    const before = await prisma.$queryRaw<any[]>`SELECT count(*)::int n FROM "MA_RecipeItem"`;
    await http('GET', `/${w.woId}/bom/fabric/mapping-history`);
    assert.deepEqual(await prisma.$queryRaw<any[]>`SELECT count(*)::int n FROM "MA_RecipeItem"`, before);
    const res = await fetch(`${base}/999999999/bom/fabric/mapping-history`);
    assert.equal(res.status, 404, 'an unknown / other company\'s Work Order is not found');
  });

  test('F: Fabric, quantity, waste and price on the saved BOM are exactly the Style Card\'s (Transfer mapping)', async () => {
    const w = await world8611();
    await openAndSave8611(w);
    const rows = await storedRows(w.woId);
    assert.deepEqual(rows.map((r) => [r.v1, Number(r.qty), Number(r.waste), Number(r.price)]), [['F1', 0.85, 4, 2], ['F1', 0.85, 4, 2], ['F1', 0.85, 4, 2], ['F2', 0.05, 4, 2]]);
  });
});

describe('C/S Details automatic colour mapping — real routes, real service, test database', () => {
  test('A+B+C: every variant gets its own colours by position, saved, and the reload shows them with nothing pending', async () => {
    const w = await world();
    assert.deepEqual(await http('GET', `/${w.woId}/bom/fabric`), [], 'no own BOM yet — the screen shows the Style Card');
    const { latest, proposals } = await saveLikeTheScreen(w);
    assert.equal(latest.length, 10, 'the Transfer preview route returned the Style Card lines (not listBom)');
    assert.equal(proposals.length, 9);

    const reloaded = await http('GET', `/${w.woId}/bom/fabric`);
    assert.deepEqual(mapping(reloaded, w.nameOf), EXPECTED);
    assert.deepEqual(MAP.positionalColourProposals(reloaded, 'fabric', PRODUCTION, w.nameOf), [], 'nothing pending after reopening');
    assert.deepEqual(MAP.unplacedColours(reloaded, 'fabric', PRODUCTION), [{ materialKey: 'fabric:variant:f1', colorCardId: w.colourId['PTA NI KI NAME'] }], "F1's 5th colour is reported, not dropped");

    // Straight from the database: one row per Style line, mappings as expected.
    const rows = await storedRows(w.woId);
    assert.deepEqual(rows.map((r) => [r.v1, w.nameOf(r.cc), r.v2 || '']), EXPECTED);
  });

  test('D: material identity, Fabric, colour, quantity, waste and price are exactly what Transfer gives — only Production Color is added', async () => {
    const w = await world();
    const { latest } = await saveLikeTheScreen(w);
    const rows = await storedRows(w.woId);
    assert.equal(rows.length, latest.length);
    rows.forEach((r, i) => {
      assert.equal(r.v1, latest[i].variant1);
      assert.equal(Number(r.inv), latest[i].inventoryId);
      assert.equal(r.cc, latest[i].colorCardId);
      assert.equal(Number(r.qty), Number(latest[i].quantity));
      assert.equal(Number(r.waste), Number(latest[i].wastage));
      assert.equal(Number(r.price), Number(latest[i].price));
    });
    assert.deepEqual([...new Set(rows.map((r) => `${r.v1}:${r.inv}`))], [`F1:${w.fabric.A}`, `F3:${w.fabric.A}`, `F2:${w.fabric.B}`]);
  });

  test('repeat: saving again (and again) adds no line and changes nothing', async () => {
    const w = await world();
    await saveLikeTheScreen(w);
    const first = await storedRows(w.woId);
    const second = await saveLikeTheScreen(w);
    assert.equal(second.proposals.length, 0);
    await http('PUT', `/${w.woId}/bom/fabric`, await http('GET', `/${w.woId}/bom/fabric`)); // an ordinary BOM Save of the reloaded lines
    assert.deepEqual(await storedRows(w.woId), first);
  });

  test('E: a manual mapping saved earlier is kept; positions around it are not shifted; what it leaves out is reported', async () => {
    const w = await world();
    // The user mapped F1 · DEEP LICHEN GREEN to the OXFORD TAN row by hand (C/S Details cell → setCellMapping → PUT).
    const preview = (await http('GET', `/${w.woId}/bom/style-card-transfer?styleCardId=${w.styleCardId}&lineType=fabric`)).lines.fabric;
    const f1 = MAP.materialIndexes(preview, 'fabric', 'fabric:variant:f1');
    await http('PUT', `/${w.woId}/bom/fabric`, MAP.setCellMapping(preview, f1, OT, w.colourId['DEEP LICHEN GREEN 18-0312']));

    const { proposals } = await saveLikeTheScreen(w);
    assert.ok(proposals.length > 0);
    const reloaded = await http('GET', `/${w.woId}/bom/fabric`);
    assert.deepEqual(mapping(reloaded, w.nameOf).filter(([v]) => v === 'F1'), [
      ['F1', 'DARK DENIM', DD], ['F1', 'DEEP LICHEN GREEN 18-0312', OT], ['F1', 'NAVY BLUE TCX 041621', NB], ['F1', 'OXFORD TAN 15-1306 TCX', ''], ['F1', 'PTA NI KI NAME', ''],
    ]);
    assert.deepEqual(mapping(reloaded, w.nameOf).filter(([v]) => v !== 'F1'), EXPECTED.filter(([v]) => v !== 'F1'), 'F3 and F2 unaffected');
    assert.deepEqual(MAP.unplacedColours(reloaded, 'fabric', PRODUCTION).map((u) => w.nameOf(u.colorCardId)).sort(), ['OXFORD TAN 15-1306 TCX', 'PTA NI KI NAME']);
  });

  test('F: Transfer from Style Card still returns every Style line unmapped, and writes nothing', async () => {
    const w = await world();
    const r = await http('GET', `/${w.woId}/bom/style-card-transfer?styleCardId=${w.styleCardId}`);
    assert.deepEqual(r.lineTypes, ['fabric', 'trim', 'ornament', 'process']);
    assert.deepEqual(r.lines.fabric.map((l: any) => [l.variant1, w.nameOf(l.colorCardId), l.variant2 ?? '']), EXPECTED.map(([v, c]) => [v, c, '']));
    assert.equal(r.lines.fabric[0].wastage, 5, 'Waste + Dye, as Transfer has always combined them');
    assert.deepEqual(await storedRows(w.woId), []);
  });
});

// ── W/O-000217 / SC-2026-8605 (2026-11-26): ONE garment colour (DARK DENIM), F1 + F2 in two shades ──────────
// Style Card Fabric BOM: FABRIC-00003 · F1 · DARK DENIM; FABRIC-00003 · F2 · NAVY BLUE; FABRIC-00003 · F2 ·
// OXFORD TAN 15-1306 TCX (F2's two Choose Colors = two Style lines). The Work Order owns only F1 · DARK DENIM
// (mapped); F2 was added to the Style Card later. Exactly what the screen does: Refresh Style Card → the
// missing lines (MAP.missingStyleLines, the page's own function) → Add → the Work Order's Save maps them (one row takes
// every colour) → reload; Requirements read by the REAL service.
async function world8605(quantities: { f1: number; f2: number }) {
  const inv = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('FAB3')}, 'RIB | 240 GSM | WASH', 'FABRIC', 0) RETURNING "RecId" as id`);
  const card = async (code: string, name: string) => (await prisma.colorCard.create({ data: { code: `${code} ${RUN}-${++seq}`, name, color: '#000', branchId: 'b1' } }));
  const dd = await card('DARK DENIM', 'DARK DENIM');
  const nb = await card('NAVY BLUE', 'NAVY BLUE TCX 041621');
  const ot = await card('OXFORD TAN 15-1306 TCX', 'OXFORD TAN 15-1306 TCX');
  const style = await prisma.styleCard.create({ data: { styleNumber: uniq('SC'), title: 'test2', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'u1' } });
  const lines: [string, string, number][] = [['F1', dd.id, quantities.f1], ['F2', nb.id, quantities.f2], ['F2', ot.id, quantities.f2]];
  for (const [i, [variant, cc, qty]] of lines.entries()) {
    await prisma.styleBomLine.create({ data: { styleCardId: style.id, lineType: 'fabric', sortOrder: i, fabricInventoryId: inv, fabricCode: 'FABRIC-00003', variant, colorCardId: cc, quantity: qty, unitPrice: 0, wastePct: 0, mainFabric: false } as any });
  }
  const woId = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "StyleCardId", "IsDeleted") VALUES (1, ${uniq('W/O')}, ${style.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "Explanation", "IsDeleted") VALUES (${woId}, 1, 'test2', 0) RETURNING "RecId" as id`);
  await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, 'DARK DENIM‖8Y', 60, 1, 0), (${itemId}, 'DARK DENIM‖10Y', 40, 2, 0)`;
  // The Work Order's own Fabric BOM as it was: only F1 (transferred before F2 existed), mapped to DARK DENIM.
  const preview = (await http('GET', `/${woId}/bom/style-card-transfer?styleCardId=${style.id}&lineType=fabric`)).lines.fabric;
  await http('PUT', `/${woId}/bom/fabric`, [{ ...preview[0], variant2: 'DARK DENIM' }]);
  const label = (id: string) => ({ [dd.id]: 'DARK DENIM', [nb.id]: 'NAVY BLUE', [ot.id]: 'OXFORD TAN' } as Record<string, string>)[id] ?? null;
  return { woId, styleCardId: style.id, inv, label, nameOf: label };
}
type W8605 = Awaited<ReturnType<typeof world8605>>;
const ownFabric = async (w: W8605) => (await http('GET', `/${w.woId}/bom/fabric`)).map((l: any) => [l.variant1, w.label(l.colorCardId), l.variant2 || '', Number(l.quantity)]);
/** Refresh Style Card → the offered missing lines → "Add ticked lines" (all), as the page does. */
async function refreshAndAdd(w: W8605) {
  const own = await http('GET', `/${w.woId}/bom/fabric`);
  const style = (await http('GET', `/${w.woId}/bom/style-card-transfer?styleCardId=${w.styleCardId}&lineType=fabric`)).lines.fabric;
  const missing = MAP.missingStyleLines('fabric', own, style);
  if (missing.length) await http('PUT', `/${w.woId}/bom/fabric`, [...own, ...missing]);
  return missing;
}
/** The Work Order's Save → automatic mapping, as the page does (every unmapped colour by the rule). */
async function mapMatching(w: W8605) {
  const own = await http('GET', `/${w.woId}/bom/fabric`);
  const proposals = MAP.positionalColourProposals(own, 'fabric', ['DARK DENIM'], w.nameOf);
  if (proposals.length) await http('PUT', `/${w.woId}/bom/fabric`, MAP.applyMatchingColourProposals(own, proposals));
  return proposals;
}
const styleRowsOf = (styleCardId: string) => prisma.styleBomLine.findMany({ where: { styleCardId }, orderBy: { sortOrder: 'asc' }, select: { variant: true, colorCardId: true, quantity: true, fabricInventoryId: true, sortOrder: true } });

describe('W/O-000217 / SC-2026-8605 — Refresh adds F2, one Production Color takes F1 + both F2 shades, Requirements count each line once (real routes, real services, test database)', () => {
  test('Refresh offers exactly the two missing F2 lines (Fabric Code is not the identity) and adds them once; F1, its mapping and quantity stay; the Style Card is unchanged', async () => {
    const w = await world8605({ f1: 0, f2: 0 });
    const styleBefore = JSON.stringify(await styleRowsOf(w.styleCardId));
    assert.deepEqual(await ownFabric(w), [['F1', 'DARK DENIM', 'DARK DENIM', 0]]);
    const missing = await refreshAndAdd(w);
    assert.deepEqual(missing.map((l: any) => [l.variant1, w.label(l.colorCardId)]), [['F2', 'NAVY BLUE'], ['F2', 'OXFORD TAN']]);
    assert.deepEqual(await ownFabric(w), [['F1', 'DARK DENIM', 'DARK DENIM', 0], ['F2', 'NAVY BLUE', '', 0], ['F2', 'OXFORD TAN', '', 0]]);
    assert.deepEqual(await refreshAndAdd(w), [], 'refreshing again: nothing missing');
    assert.equal((await ownFabric(w)).length, 3, 'no duplicate F2 rows');
    assert.equal(JSON.stringify(await styleRowsOf(w.styleCardId)), styleBefore, 'the Style Card BOM is not changed');
  });

  test('Save maps F2 · NAVY BLUE and F2 · OXFORD TAN → DARK DENIM (F1 already is); every line keeps its own Material Color; repeating changes nothing; reload shows it saved', async () => {
    const w = await world8605({ f1: 0, f2: 0 });
    await refreshAndAdd(w);
    const p = await mapMatching(w);
    assert.deepEqual(p.map((x) => [w.label(x.colorCardId), x.productionColor]), [['NAVY BLUE', 'DARK DENIM'], ['OXFORD TAN', 'DARK DENIM']]);
    const saved = await ownFabric(w);
    assert.deepEqual(saved, [['F1', 'DARK DENIM', 'DARK DENIM', 0], ['F2', 'NAVY BLUE', 'DARK DENIM', 0], ['F2', 'OXFORD TAN', 'DARK DENIM', 0]]);
    assert.deepEqual(await mapMatching(w), [], 'repeating: nothing to map');
    assert.deepEqual(await refreshAndAdd(w), [], 'refresh after mapping: nothing missing (mapping is not part of a line\'s identity)');
    assert.deepEqual(await ownFabric(w), saved, 'reload: unchanged');
  });

  test('Requirements (the real service): all quantities 0 → every line charged 0, nothing invented; with quantities → F1 and BOTH F2 shades charged once each for DARK DENIM', async () => {
    const zero = await world8605({ f1: 0, f2: 0 });
    await refreshAndAdd(zero);
    await mapMatching(zero);
    const z = await requirements.getMaterialRequirements(zero.woId, 'fabric');
    assert.deepEqual(z.map((r: any) => [r.variant1, zero.label(r.colorCardId), r.matchedColor, r.applicableQuantity, r.quantity]), [
      ['F1', 'DARK DENIM', 'DARK DENIM', 100, 0], ['F2', 'NAVY BLUE', 'DARK DENIM', 100, 0], ['F2', 'OXFORD TAN', 'DARK DENIM', 100, 0],
    ]);

    const w = await world8605({ f1: 1.2, f2: 0.8 });
    // Before F2 is added and mapped: only F1 is charged (an unmapped coloured line produces nothing).
    assert.deepEqual((await requirements.getMaterialRequirements(w.woId, 'fabric')).map((r: any) => [r.variant1, w.label(r.colorCardId), r.quantity]), [['F1', 'DARK DENIM', 120]]);
    await refreshAndAdd(w);
    assert.deepEqual((await requirements.getMaterialRequirements(w.woId, 'fabric')).map((r: any) => [r.variant1, w.label(r.colorCardId), r.quantity]), [['F1', 'DARK DENIM', 120]], 'added but not mapped yet: still only F1');
    await mapMatching(w);
    const req = await requirements.getMaterialRequirements(w.woId, 'fabric');
    assert.deepEqual(req.map((r: any) => [r.variant1, w.label(r.colorCardId), r.matchedColor, r.applicableQuantity, r.quantity]), [
      ['F1', 'DARK DENIM', 'DARK DENIM', 100, 120], ['F2', 'NAVY BLUE', 'DARK DENIM', 100, 80], ['F2', 'OXFORD TAN', 'DARK DENIM', 100, 80],
    ], 'each line once, its own consumption x the DARK DENIM quantity');
  });

  test('Work Order-only lines and Work Order edits survive Refresh + mapping', async () => {
    const w = await world8605({ f1: 1.2, f2: 0.8 });
    const own = await http('GET', `/${w.woId}/bom/fabric`);
    // The user edited F1's quantity on the Work Order and added a Work Order-only line (no Style Card counterpart).
    await http('PUT', `/${w.woId}/bom/fabric`, [{ ...own[0], quantity: 1.5 }, { inventoryId: w.inv, variant1: 'F9', variant2: '', colorCardId: null, quantity: 2, wastage: 0, price: 0 }]);
    await refreshAndAdd(w);
    await mapMatching(w);
    assert.deepEqual(await ownFabric(w), [
      ['F1', 'DARK DENIM', 'DARK DENIM', 1.5], ['F9', null, '', 2], ['F2', 'NAVY BLUE', 'DARK DENIM', 0.8], ['F2', 'OXFORD TAN', 'DARK DENIM', 0.8],
    ]);
  });
});

// ── W/O-000217 (2026-11-27): SC-2026-8605 gains a 2nd Colorway, MIXED GRAY R-5. The Work Order was saved with ONE
//    row (DARK DENIM) and every Fabric line mapped to it; its Save now appends the missing Colorway row and re-maps by
//    position from the Work Order's own BOM order — F2 · NAVY BLUE (1st) stays DARK DENIM, F2 · OXFORD TAN (2nd) →
//    MIXED GRAY R-5. Requirements read by the REAL service. ──────────────────────────────────────────────────────
describe('W/O-000217 — a 2nd Style Card Colorway becomes a row; F2 · OXFORD TAN re-mapped to it; Requirements per colour (real routes, real services, test database)', () => {
  /** The screen's Save: missing Colorway rows appended (zero quantities) → variants → Fabric mapping with the ONE → 2+ re-map. */
  async function saveWithColorways(w: W8605, colorways: string[], quantities: Record<string, Record<string, number>> = {}) {
    const before = await loadProductionRows(w.woId);
    const savedColours = before.map((r) => r.color);
    const added = MAP.missingColorwayRows(colorways, savedColours);
    const rows = [...before, ...added.map((color) => ({ color, sizes: {} as Record<string, number> }))].map((r) => ({ ...r, sizes: { ...r.sizes, ...(quantities[r.color] ?? {}) } }));
    const items = await http('GET', `/${w.woId}/items`);
    await http('PUT', `/items/${items[0].id}/variants`, rows.flatMap((r) => ['8Y', '10Y'].map((s) => ({ explanation: `${r.color}‖${s}`, quantity: r.sizes[s] ?? 0, unitPrice: 0, additionalQuantity: 0, barcode: '' }))));
    const colours = rows.map((r) => r.color);
    const remapFrom = savedColours.length === 1 && colours.length >= 2 ? savedColours[0] : null;
    const { proposals } = await screenSaveFabric(w, colours, w.nameOf, remapFrom);
    return { added, proposals };
  }
  /** W/O-000217 as saved today: F1 + both F2 shades, all on the ONE row DARK DENIM. */
  async function liveW217(q: { f1: number; f2: number }) {
    const w = await world8605(q);
    await refreshAndAdd(w);
    await mapMatching(w);
    assert.deepEqual((await ownFabric(w)).map((r) => r[2]), ['DARK DENIM', 'DARK DENIM', 'DARK DENIM']);
    return w;
  }

  test('Save adds MIXED GRAY R-5 once, re-maps only F2 · OXFORD TAN to it; F1 is not put on the 2nd row; DARK DENIM quantities kept; saving again changes nothing', async () => {
    const w = await liveW217({ f1: 1.2, f2: 0.8 });
    const first = await saveWithColorways(w, ['DARK DENIM', 'MIXED GRAY R-5'], { 'MIXED GRAY R-5': { '8Y': 20, '10Y': 30 } });
    assert.deepEqual(first.added, ['MIXED GRAY R-5']);
    assert.deepEqual(first.proposals.map((p: any) => [w.label(p.colorCardId), p.productionColor]), [['OXFORD TAN', 'MIXED GRAY R-5']]);
    const EXPECT = [['F1', 'DARK DENIM', 'DARK DENIM', 1.2], ['F2', 'NAVY BLUE', 'DARK DENIM', 0.8], ['F2', 'OXFORD TAN', 'MIXED GRAY R-5', 0.8]];
    assert.deepEqual(await ownFabric(w), EXPECT);
    assert.deepEqual(await loadProductionRows(w.woId), [
      { color: 'DARK DENIM', sizes: { '8Y': 60, '10Y': 40 } }, { color: 'MIXED GRAY R-5', sizes: { '8Y': 20, '10Y': 30 } },
    ]);
    const again = await saveWithColorways(w, ['DARK DENIM', 'MIXED GRAY R-5']);
    assert.deepEqual(again, { added: [], proposals: [] }, 'no duplicate row, no re-map once 2 rows are saved');
    assert.deepEqual(await ownFabric(w), EXPECT);
    assert.equal((await loadProductionRows(w.woId)).length, 2);
  });

  test('Requirements (the real service): NAVY BLUE charged for DARK DENIM, OXFORD TAN for MIXED GRAY R-5 — each line once, its own consumption x its colour quantity; zero quantities give zero', async () => {
    const w = await liveW217({ f1: 1.2, f2: 0.8 });
    await saveWithColorways(w, ['DARK DENIM', 'MIXED GRAY R-5'], { 'MIXED GRAY R-5': { '8Y': 20, '10Y': 30 } });
    const req = await requirements.getMaterialRequirements(w.woId, 'fabric');
    assert.deepEqual(req.map((r: any) => [r.variant1, w.label(r.colorCardId), r.matchedColor, r.applicableQuantity, r.quantity]), [
      ['F1', 'DARK DENIM', 'DARK DENIM', 100, 120], ['F2', 'NAVY BLUE', 'DARK DENIM', 100, 80], ['F2', 'OXFORD TAN', 'MIXED GRAY R-5', 50, 40],
    ], 'no line charged twice, nothing for F1 on MIXED GRAY R-5');

    const zero = await liveW217({ f1: 0, f2: 0 });
    await saveWithColorways(zero, ['DARK DENIM', 'MIXED GRAY R-5']);
    const z = await requirements.getMaterialRequirements(zero.woId, 'fabric');
    assert.deepEqual(z.map((r: any) => [r.variant1, zero.label(r.colorCardId), r.matchedColor, r.quantity]), [
      ['F1', 'DARK DENIM', 'DARK DENIM', 0], ['F2', 'NAVY BLUE', 'DARK DENIM', 0], ['F2', 'OXFORD TAN', 'MIXED GRAY R-5', 0],
    ]);
  });
});
