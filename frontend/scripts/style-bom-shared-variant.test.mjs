// Explicit Material Color → Production Color mapping (Option A, Stage 1), driven through the REAL
// frontend helpers and backend service methods with in-memory stand-ins for the database.
// Fixture = SC-2026-8606 as saved today (10 StyleBomLine rows = 3 BOM rows: F1 with 5 colours, F3 with
// PTA only, F2 with 4 colours) and W/O-000211's real Manufacturing Quantities (4 colours, 5% extra
// cutting). Rule: a coloured line applies ONLY to the Production Color it is explicitly mapped to
// (Variant-2); unmapped, invalid or extra colours produce no requirement; no cycling, wrapping or
// broadcast; a no-colour material keeps the common rule.
//   frontend lib/plm/style-bom-rows.ts            — BOM rows; C/S Details fallback lines and cells
//   frontend lib/plm/production-colour-mapping.ts — C/S Select / Clear / "Map matching colours"
//   backend FabricYarnRequirementsService / WorkOrderService / CuttingCardService / OrderManufacturingService
//   Run: node --test scripts/style-bom-shared-variant.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import { describe, it } from "node:test";

register("./workspace-test-loader.mjs", import.meta.url);
const FE = await import("../lib/plm/style-bom-rows.ts");
const MAP = await import("../lib/plm/production-colour-mapping.ts");
const BE = await import("../../nexuscore-backend/src/modules/legacy-erp/style-bom-rows.util.ts");
const { FabricYarnRequirementsService } = await import("../../nexuscore-backend/src/modules/legacy-erp/fabric-yarn-requirements.service.ts");
const { WorkOrderService, calculatedBomConsumption } = await import("../../nexuscore-backend/src/modules/legacy-erp/work-order.service.ts");
const { CuttingCardService } = await import("../../nexuscore-backend/src/modules/legacy-erp/cutting-card.service.ts");
const { OrderManufacturingService } = await import("../../nexuscore-backend/src/modules/legacy-erp/order-manufacturing.service.ts");
const { runAsLegacyCompany } = await import("../../nexuscore-backend/src/modules/legacy-erp/legacy-company-scope.ts");
const { savedRecordIdOf } = await import("../lib/legacy-erp/requirement-record.ts");

// A Prisma Decimal stand-in (the backend reads numeric columns as objects).
class Dec { constructor(v) { this.v = v; } toString() { return String(this.v); } valueOf() { return Number(this.v); } }

const DD = "DARK DENIM", DLG = "DEEP LICHEN GREEN 18-0312", NB = "NAVY BLUE", OT = "OXFORD TAN 15-1306 TCX";
const PRODUCTION = [DD, DLG, NB, OT];
// W/O-000211's MA_WorkOrderItemVariant rows (Color‖Size, entered quantity) and 5% extra cutting.
const MFG = [
  [DD, "8Y", 78], [DD, "10Y", 85], [DLG, "8Y", 96], [DLG, "XXS", 85], [DLG, "xs", 56], [DLG, "s", 65],
  [NB, "10Y", 456], [NB, "XXS", 37], [NB, "s", 62], [OT, "10Y", 74], [OT, "xs", 87],
].map(([c, s, q]) => ({ explanation: `${c}‖${s}`, quantity: q }));
// Material Color cards (id → name) as saved on SC-2026-8606. Note NAVY's name is not "NAVY BLUE".
const COLOR_NAME = {
  "dark-denim": DD, "deep-lichen": DLG, navy: "NAVY BLUE TCX 041621", "oxford-tan": OT, pta: "PTA NI KI NAME",
  "total-eclipse": "TOTAL ECLIPSE 19-4010 TCX", "snow-white": "SNOW WHITE 11-0602 TCX", "june-bug": "JUNE BUG 19-5414 TCX",
};

const line = (sortOrder, fabric, variant, colorCardId) => ({
  id: `L${sortOrder}`, styleCardId: "sc", sortOrder, lineType: "fabric",
  fabricInventoryId: fabric === "FABRIC-00007" ? 24 : 22, fabricCode: fabric, variant, colorCardId,
  quantity: fabric === "FABRIC-00007" ? "94.9050" : "275.1840", mainFabric: fabric === "FABRIC-00007", willBeCut: false,
  unitId: 10, unit: "GRM", unitPrice: "0", wastePct: "0", dyeWastagePct: "0", otherWastagePct: "0", printWastagePct: "0",
  explanation: null, process: null, notForRequirement: false, useFixQuantity: false,
});
// SC-2026-8606 as saved: F1 (5 colours), F3 (PTA only — its own material, NOT a second F1 row), F2 (4 colours).
const SC_8606 = [
  line(0, "FABRIC-00007", "F1", "dark-denim"), line(1, "FABRIC-00007", "F1", "deep-lichen"), line(2, "FABRIC-00007", "F1", "navy"),
  line(3, "FABRIC-00007", "F1", "oxford-tan"), line(4, "FABRIC-00007", "F1", "pta"),
  line(5, "FABRIC-00007", "F3", "pta"),
  line(6, "FABRIC-00006", "F2", "total-eclipse"), line(7, "FABRIC-00006", "F2", "snow-white"), line(8, "FABRIC-00006", "F2", "june-bug"),
  line(9, "FABRIC-00006", "F2", "pta"),
];
const asPrisma = (l) => ({ ...l, quantity: new Dec(l.quantity), unitPrice: new Dec(l.unitPrice), wastePct: new Dec(0), dyeWastagePct: new Dec(0), otherWastagePct: new Dec(0), printWastagePct: new Dec(0) });
const styleBomLineStub = (lines) => ({
  findMany: async ({ where }) => lines.filter((l) => !where?.lineType || (typeof where.lineType === "string" ? l.lineType === where.lineType : where.lineType.in.includes(l.lineType))).map(asPrisma),
});

// The real Requirements service, `this` = in-memory stand-ins for Prisma / WorkOrderService.
const R = FabricYarnRequirementsService.prototype;
const requirementsSvc = (styleLines = SC_8606) => {
  const svc = Object.create(R);
  Object.assign(svc, {
    prisma: { styleBomLine: styleBomLineStub(styleLines), $queryRaw: async () => [{ quantity2: 5 }] },
    workOrderSvc: { listItems: async () => [{ id: 1 }], listItemVariants: async () => MFG },
    resolveColorCards: async (ids) => new Map(ids.filter(Boolean).map((id) => [id, { code: id, name: COLOR_NAME[id] ?? id }])),
    resolveInventoryNames: async (ids) => new Map(ids.filter((id) => id != null).map((id) => [Number(id), { code: `FABRIC-${id}`, name: `Fabric ${id}` }])),
  });
  return svc;
};
const mfgTotals = (svc = requirementsSvc()) => svc.getManufacturingQuantityTotals(238);
// Exactly getMaterialRequirements' per-line step: consumption × each applicable quantity scope.
const requirementsOf = async (lines, mfg) => {
  const svc = requirementsSvc();
  const m = mfg ?? await mfgTotals(svc);
  return lines.flatMap((l) => svc.resolveApplicableQuantityScopes(l.variant2, l.colorCardId, m)
    .map((s) => ({ id: l.id, inventoryId: l.inventoryId, variant1: l.variant1, colorCardId: l.colorCardId, productionColor: s.matchedColor, pieces: s.quantity,
      requirement: Math.round(calculatedBomConsumption(l) * s.quantity * 1000) / 1000 })));
};
// The Style Card fallback (W/O-000211 owns no BOM) — the real method.
const fallbackLines = () => requirementsSvc().getStyleCardBomLinesAsWorkOrderShape(238, "sc", "fabric");
// SC-2026-8606 after promotion into the Work Order's own BOM, with the given explicit mappings (id → Production Color).
const ownLines = (mapping = {}) => SC_8606.map((l) => ({
  id: l.id, inventoryId: l.fabricInventoryId, variant1: l.variant, variant2: mapping[l.id] ?? null, colorCardId: l.colorCardId,
  quantity: Number(l.quantity), wastage: 0, unitId: 10,
}));
// F1 → DD/DLG/NB/OT by explicit choice, F3 PTA → OXFORD TAN, F2 → DD/DLG/NB, F2 PTA → "OXFORD TAN" (no such colour: invalid). F1's 5th colour (PTA) left unmapped.
const MAPPED = { L0: DD, L1: DLG, L2: NB, L3: OT, L5: OT, L6: DD, L7: DLG, L8: NB, L9: "OXFORD TAN" };

describe("W/O-000211 production quantities (Will-Be-Cut, 5% extra cutting, rounded up per size)", () => {
  it("DARK DENIM 172 · DEEP LICHEN GREEN 319 · NAVY BLUE 584 · OXFORD TAN 170 · total 1,245 (entered 1,181)", async () => {
    const { byColor, total } = await mfgTotals();
    assert.deepEqual(Object.fromEntries(byColor), { "dark denim": 172, "deep lichen green 18-0312": 319, "navy blue": 584, "oxford tan 15-1306 tcx": 170 });
    assert.equal(total, 1245);
    assert.equal(MFG.reduce((s, v) => s + v.quantity, 0), 1181);
  });
});

describe("BOM rows (frontend and backend agree): F1, F3 and F2 are separate", () => {
  it("SC-2026-8606's 10 saved lines are 3 BOM rows", () => {
    assert.deepEqual(FE.groupStyleBomRows(SC_8606).map((r) => r.map((l) => l.sortOrder)), [[0, 1, 2, 3, 4], [5], [6, 7, 8, 9]]);
    assert.deepEqual(BE.styleBomRowIndexes(SC_8606.map(asPrisma)), [0, 0, 0, 0, 0, 1, 2, 2, 2, 2]);
  });
  it("the position-based assignment is gone from both sides", () => {
    assert.equal(FE.cycleProductionColors, undefined);
    assert.equal(BE.cycleProductionColors, undefined);
    assert.equal(WorkOrderService.prototype.assignProductionColorCycle, undefined);
  });
});

describe("No mapping yet (W/O-000211 still on the Style Card): nothing is cycled, wrapped or broadcast", () => {
  it("the fallback is one line per Style line, in sortOrder, every one unmapped", async () => {
    const lines = await fallbackLines();
    assert.deepEqual(lines.map((l) => [l.id, l.variant1, l.colorCardId, l.variant2]), SC_8606.map((l) => [l.id, l.variant, l.colorCardId, null]));
  });
  it("no coloured line produces a requirement — never a production colour, never the whole order", async () => {
    assert.deepEqual(await requirementsOf(await fallbackLines()), []);
  });
  it("C/S Details: every F1, F3 and F2 cell is empty — PTA is not repeated across rows", () => {
    const lines = FE.styleBomFallbackLines(SC_8606);
    assert.equal(lines.length, 10, "one line per Style line");
    for (const v1 of ["F1", "F3", "F2"]) {
      const material = lines.filter((l) => l.variant1 === v1);
      for (const c of PRODUCTION) assert.deepEqual(FE.linesForProductionColor(material, c), [], `${v1} × ${c}`);
    }
  });
  it("every unmapped coloured line is warned about (single-colour Work Orders too)", async () => {
    const svc = requirementsSvc();
    const warnings = await svc.buildMappingWarnings(await fallbackLines(), await mfgTotals(svc));
    assert.equal(warnings.length, 10);
    assert.ok(warnings.every((w) => /not mapped to a Production Color — no requirement/.test(w)));
    assert.match(warnings[5], /FABRIC-24 \(F3\) Material Color "PTA NI KI NAME"/);
    const single = await svc.buildMappingWarnings([{ id: 1, inventoryId: 24, variant1: "F1", colorCardId: "dark-denim", variant2: null }],
      { byColor: new Map([["dark denim", 172]]), colorLabels: new Map([["dark denim", DD]]) });
    assert.equal(single.length, 1, "a one-colour Work Order is not exempt");
  });
});

describe("Explicit mappings: each mapped combination is charged its own colour's quantity, nothing else", () => {
  it("mapped lines keep exactly their colour's quantity (unchanged figures)", async () => {
    const rows = await requirementsOf(ownLines(MAPPED));
    assert.deepEqual(rows.map((r) => [r.id, r.productionColor, r.pieces, r.requirement]), [
      ["L0", DD, 172, 16323.66], ["L1", DLG, 319, 30274.695], ["L2", NB, 584, 55424.52], ["L3", OT, 170, 16133.85],
      ["L5", OT, 170, 16133.85],
      ["L6", DD, 172, 47331.648], ["L7", DLG, 319, 87783.696], ["L8", NB, 584, 160707.456],
    ]);
  });
  it("extra colour (F1's 5th, PTA) and invalid mapping (F2 PTA → \"OXFORD TAN\") produce nothing; nothing is charged the whole order", async () => {
    const rows = await requirementsOf(ownLines(MAPPED));
    assert.ok(!rows.some((r) => r.id === "L4" || r.id === "L9"));
    assert.ok(!rows.some((r) => r.pieces === 1245 || r.productionColor === null));
  });
  it("warnings name exactly the unmapped and the invalid line", async () => {
    const svc = requirementsSvc();
    const warnings = await svc.buildMappingWarnings(ownLines(MAPPED), await mfgTotals(svc));
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /FABRIC-24 \(F1\) Material Color "PTA NI KI NAME": not mapped/);
    assert.match(warnings[1], /FABRIC-22 \(F2\) Material Color "PTA NI KI NAME": mapped to "OXFORD TAN", which does not match this Work Order's Production Colors \(DARK DENIM, DEEP LICHEN GREEN 18-0312, NAVY BLUE, OXFORD TAN 15-1306 TCX\)/);
  });
  it("C/S Details shows exactly what Requirements charges, per production colour and material", async () => {
    const lines = ownLines(MAPPED);
    const req = await requirementsOf(lines);
    for (const c of PRODUCTION) {
      const shown = ["F1", "F3", "F2"].flatMap((v1) => FE.linesForProductionColor(lines.filter((l) => l.variant1 === v1), c)).map((l) => l.id).sort();
      const charged = req.filter((r) => r.productionColor === c).map((r) => r.id).sort();
      assert.deepEqual(shown, charged, c);
    }
  });
  it("Fabric → Yarn follows the same scopes (one scope per mapped line, none for unmapped)", async () => {
    const svc = requirementsSvc();
    const m = await mfgTotals(svc);
    const lines = ownLines(MAPPED);
    const scopes = Object.fromEntries(lines.map((l) => [l.id, svc.resolveApplicableQuantityScopes(l.variant2, l.colorCardId, m).map((s) => s.matchedColor)]));
    assert.deepEqual(scopes, { L0: [DD], L1: [DLG], L2: [NB], L3: [OT], L4: [], L5: [OT], L6: [DD], L7: [DLG], L8: [NB], L9: [] });
  });
});

describe("Single-colour, no-colour and no-production-colour cases", () => {
  it("single-colour material (F3 PTA): unmapped → nothing; mapped to two rows → exactly those two colours", async () => {
    const f3 = ownLines().filter((l) => l.id === "L5");
    assert.deepEqual(await requirementsOf(f3), []);
    const twoRows = [{ ...f3[0], variant2: DD }, { ...f3[0], id: "L5b", variant2: NB }];
    assert.deepEqual((await requirementsOf(twoRows)).map((r) => [r.productionColor, r.pieces]), [[DD, 172], [NB, 584]]);
  });
  it("no-colour material: one scope per production colour (unchanged)", async () => {
    const rows = await requirementsOf([{ id: "N", inventoryId: 9, variant1: "F5", variant2: null, colorCardId: null, quantity: 1, wastage: 0 }]);
    assert.deepEqual(rows.map((r) => [r.productionColor, r.pieces]), [[DD, 172], [DLG, 319], [NB, 584], [OT, 170]]);
  });
  it("no production colours entered: a no-colour line takes the whole order (unchanged); a coloured or mapped line takes nothing", async () => {
    const svc = requirementsSvc();
    const empty = { byColor: new Map(), colorLabels: new Map(), total: 500 };
    assert.deepEqual(svc.resolveApplicableQuantityScopes(null, null, empty), [{ quantity: 500, matchedColor: null }]);
    assert.deepEqual(svc.resolveApplicableQuantityScopes(null, "pta", empty), []);
    assert.deepEqual(svc.resolveApplicableQuantityScopes(DD, "dark-denim", empty), []);
    const w = await svc.buildMappingWarnings([{ id: 1, inventoryId: 24, variant1: "F1", colorCardId: "dark-denim", variant2: DD }], { byColor: new Map() });
    assert.match(w[0], /none is entered on this Work Order/);
  });
  it("W/O-000155 shape (every line explicitly mapped to a valid colour): identical to the previous rule", async () => {
    // The previous rule for a line WITH a valid Variant-2 — the branch every W/O-000155 line takes.
    const previous = (v2, m) => [{ quantity: m.byColor.get(v2.trim().toLowerCase()), matchedColor: v2.trim() }];
    const pcs = [DD, DLG, NB, "PTA NI KI NAME"];
    const m = { byColor: new Map(pcs.map((c, i) => [c.toLowerCase(), 100 * (i + 1)])), colorLabels: new Map(pcs.map((c) => [c.toLowerCase(), c])), total: 1000 };
    const wo155 = [
      ["Rib", DD, "dark-denim"], ["Rib", DLG, "deep-lichen"], ["Rib", NB, "navy"], ["Rib", "PTA NI KI NAME", "pta"],
      ["Terry", DD, "total-eclipse"], ["Terry", DLG, "snow-white"], ["Terry", NB, "pta"], ["Terry", "PTA NI KI NAME", "navy"],
    ];
    const svc = requirementsSvc();
    for (const [v1, v2, cc] of wo155) assert.deepEqual(svc.resolveApplicableQuantityScopes(v2, cc, m), previous(v2, m), `${v1} ${v2}`);
    assert.deepEqual(await svc.buildMappingWarnings(wo155.map(([v1, v2, cc], i) => ({ id: i, inventoryId: 24, variant1: v1, variant2: v2, colorCardId: cc })), m), [], "no warnings for W/O-000155");
  });
});

describe("Transfer, Reset, promotion and later Style Card additions: same lines, same order, nothing mapped", () => {
  const W = WorkOrderService.prototype;
  const woThis = (captured) => ({
    get: async () => ({ workOrderNo: "W/O-000211", styleCardId: "sc" }),
    prisma: { styleBomLine: styleBomLineStub(SC_8606) },
    styleLineToRecipeLine: W.styleLineToRecipeLine,
    upsertBom: async (_wo, _lt, lines) => { captured?.push(lines); return lines; },
  });
  it("Transfer preview: 10 fabric lines in sortOrder, colours as on the Style Card, no Production Color", async () => {
    const r = await W.previewBomTransferFromStyleCard.call(woThis(), 238, "sc", "fabric");
    assert.deepEqual(r.lines.fabric.map((l) => [l.variant1, l.colorCardId, l.variant2]), SC_8606.map((l) => [l.variant, l.colorCardId, undefined]));
  });
  it("Reset to Style Card (transferBomFromStyleCardForType) saves the same 10 lines, in order, unmapped", async () => {
    const saved = [];
    await W.transferBomFromStyleCardForType.call(woThis(saved), 238, "sc", "fabric", 1);
    assert.deepEqual(saved[0].map((l) => [l.variant1, l.colorCardId, l.variant2]), SC_8606.map((l) => [l.variant, l.colorCardId, undefined]));
  });
  // Work Order BOM independence (2026-11-22): a Requirements edit never copies the Style Card BOM in.
  it("a Requirements edit on a never-initialized BOM is refused (Transfer first) — nothing is transferred or written", async () => {
    const saved = [];
    const wo = woThis(saved);
    const svc = Object.create(R);
    let transferred = 0;
    Object.assign(svc, {
      prisma: { styleBomLine: styleBomLineStub(SC_8606) },
      assertMutationAllowed: async () => {},
      workOrderSvc: {
        listBom: async () => [], get: wo.get, isBomInitialized: async () => false,
        transferBomFromStyleCardForType: async () => { transferred += 1; return []; },
        upsertBom: wo.upsertBom,
      },
    });
    await assert.rejects(svc.updateRequirementLine(238, "fabric", "L5::line", { colorCardId: "snow-white" }, 1, "1"), /Transfer from Style Card/);
    assert.equal(transferred, 0);
    assert.deepEqual(saved, []);
    svc.workOrderSvc.isBomInitialized = async () => true; // initialized but emptied: the line is simply gone
    await assert.rejects(svc.updateRequirementLine(238, "fabric", "L5::line", { colorCardId: "snow-white" }, 1, "1"), /no longer exists/);
  });
  // Approved 2026-11-22: after its initial transfer a Work Order's BOM is independent — Style Card
  // changes never flow into it (only an explicit Transfer from Style Card copies them).
  it("a line added to the Style Card after the Work Order's copy does NOT arrive; Style Card changes are only reported", async () => {
    const recipe = (l, v2) => ({ ...W.styleLineToRecipeLine(asPrisma(l)), id: l.id, variant2: v2 });
    const stored = [recipe(SC_8606[0], DD)];
    const added = { ...line(10, "FABRIC-00006", "F9", "pta"), fabricInventoryId: 31 };
    const changed = { ...SC_8606[0], quantity: "99" }; // the Style Card's quantity changed meanwhile
    const self = { listStoredBom: async () => stored, styleCardIdOf: async () => "sc", styleLinesAsRecipe: async () => [recipe(changed), recipe(added)] };
    const r = await W.resolveEffectiveBom.call(self, 238, "fabric");
    assert.equal(r.lines.length, 1, "only the Work Order's own line");
    assert.ok(!r.lines.some((l) => l.newOnStyleCard));
    assert.equal(r.lines[0].variant2, DD, "the Work Order's explicit mapping is kept");
    assert.equal(Number(r.lines[0].quantity), 94.905, "its own quantity — not the Style Card's new 99");
    assert.equal(Number(r.lines[0].styleCardValues.quantity), 99, "the Style Card's value is only reported (Use Fix Quantity / Requirements notice)");
    assert.deepEqual(r.lines[0].overriddenFields, ["quantity", "wastage"], "reported as a difference");
    assert.deepEqual(r.removedOnWorkOrder.map((l) => l.variant1), ["F9"], "the new Style Card material is listed as not on this Work Order");
  });
});

describe("C/S Details mapping edits (production-colour-mapping.ts): never another line's colour, never drop/reorder", () => {
  const promoted = () => ownLines();
  const F1 = [0, 1, 2, 3, 4];
  const colours = (ls) => ls.map((l) => l.colorCardId);
  const v2s = (ls) => ls.map((l) => l.variant2 || "");
  it("Select maps the unmapped line that has the chosen colour", () => {
    const out = MAP.setCellMapping(promoted(), F1, DD, "dark-denim");
    assert.deepEqual(colours(out), colours(promoted()));
    assert.deepEqual(v2s(out), [DD, "", "", "", "", "", "", "", "", ""]);
  });
  it("Select on an already-mapped cell ADDS: the existing mapping is never silently removed", () => {
    const once = MAP.setCellMapping(promoted(), F1, DD, "dark-denim");
    assert.deepEqual(MAP.otherMappingsInCell(once, F1, DD, "pta"), [0], "the page asks for confirmation: DARK DENIM is already mapped here");
    assert.deepEqual(MAP.otherMappingsInCell(once, F1, DD, "dark-denim"), [], "same colour: nothing to confirm");
    assert.deepEqual(MAP.otherMappingsInCell(promoted(), F1, DD, "pta"), [], "empty cell: nothing to confirm");
    const out = MAP.setCellMapping(once, F1, DD, "pta");
    assert.deepEqual(colours(out), colours(promoted()), "no colour changed");
    assert.deepEqual(v2s(out).slice(0, 5), [DD, "", "", "", DD], "DARK DENIM stays mapped; PTA added");
    assert.deepEqual(FE.linesForProductionColor(out.slice(0, 5), DD).map((l) => l.colorCardId), ["dark-denim", "pta"]);
  });
  it("only Clear removes mappings — and only for its own cell", () => {
    const mapped = MAP.setCellMapping(MAP.setCellMapping(MAP.setCellMapping(promoted(), F1, DD, "dark-denim"), F1, DD, "pta"), F1, NB, "navy");
    const out = MAP.clearCellMapping(mapped, F1, DD);
    assert.deepEqual(v2s(out).slice(0, 5), ["", "", NB, "", ""]);
    assert.deepEqual(colours(out), colours(promoted()));
  });
  it("Select is idempotent when the cell already has that colour", () => {
    const once = MAP.setCellMapping(promoted(), F1, DD, "dark-denim");
    assert.deepEqual(MAP.setCellMapping(once, F1, DD, "dark-denim"), once);
  });
  it("a colour the material has no free line for is appended as its own line; existing lines untouched", () => {
    const mapped = MAP.setCellMapping(promoted(), F1, DD, "pta");          // L4 → DD
    const out = MAP.setCellMapping(mapped, F1, DLG, "pta");                 // PTA also for DLG: L4 is taken
    assert.equal(out.length, 11);
    assert.deepEqual(out.slice(0, 10), mapped, "first 10 lines unchanged, same order");
    assert.deepEqual([out[10].id, out[10].variant1, out[10].colorCardId, out[10].variant2, out[10].quantity], [undefined, "F1", "pta", DLG, 94.905]);
    const other = MAP.setCellMapping(promoted(), F1, NB, "snow-white");     // not an F1 colour at all
    assert.deepEqual([other.length, other[10].variant1, other[10].colorCardId, other[10].variant2], [11, "F1", "snow-white", NB]);
  });
  it("Clear unmaps the cell only; lines and colours stay", () => {
    const mapped = MAP.setCellMapping(MAP.setCellMapping(promoted(), F1, DD, "dark-denim"), F1, DLG, "deep-lichen");
    const out = MAP.clearCellMapping(mapped, F1, DD);
    assert.deepEqual(colours(out), colours(promoted()));
    assert.deepEqual(v2s(out).slice(0, 5), ["", DLG, "", "", ""]);
  });
  it("Select needs a production colour and a material colour", () => {
    assert.throws(() => MAP.setCellMapping(promoted(), F1, " ", "pta"), /Production Color is required/);
    assert.throws(() => MAP.setCellMapping(promoted(), F1, DD, ""), /Material Color is required/);
  });
});

describe("C/S Details save: applied to the LATEST BOM, checked per cell (never a stale whole-list comparison)", () => {
  const previewOf = (lines = SC_8606) => lines.map((l) => ({ ...WorkOrderService.prototype.styleLineToRecipeLine(asPrisma(l)) }));
  const F1_KEY = "fabric:variant:f1";
  const select = (latest, seenCell, colorCardId = "dark-denim", productionColor = DD, materialKey = F1_KEY) =>
    MAP.rebaseCellEdit({ latest, lineType: "fabric", materialKey, productionColor, seenCell, apply: (lines, idx) => MAP.setCellMapping(lines, idx, productionColor, colorCardId) });

  it("latest lines: ONLY the Work Order's own BOM — saved lines; initialized-but-empty → []; never initialized → refused (no Style Card copy)", async () => {
    const own = await MAP.latestBomTypeLines({ listOwn: async () => ownLines({ L0: DD }), isInitialized: async () => { throw new Error("not asked when lines exist"); } });
    assert.equal(own.ok && own.source, "own");
    assert.deepEqual(await MAP.latestBomTypeLines({ listOwn: async () => [], isInitialized: async () => true }), { ok: true, lines: [], source: "own" });
    assert.deepEqual(await MAP.latestBomTypeLines({ listOwn: async () => [], isInitialized: async () => false }), { ok: false, reason: "uninitialized" });
    assert.deepEqual(await MAP.latestBomTypeLines({ listOwn: async () => [], isInitialized: async () => null }), { ok: false, reason: "unavailable" });
  });

  it("screenshot regression (W/O-000216 / SC-2026-8611: F1, F2 both DARK DENIM): Select F1 → DARK DENIM saves, even when the screen's copy is stale", () => {
    const sc8611 = [
      { ...line(0, "FABRIC-00007", "F1", "dark-denim"), fabricInventoryId: 35 },
      { ...line(1, "FABRIC-00006", "F2", "dark-denim"), fabricInventoryId: 36 },
    ];
    const latest = previewOf(sc8611);
    // Previously refused with "The BOM changed since C/S Details was loaded" whenever the loaded copy
    // did not line up position by position (e.g. an out-of-order reload left it empty).
    for (const loadedCopy of [FE.styleBomFallbackLines(sc8611), []]) {
      const seen = MAP.cellSignature(loadedCopy, loadedCopy.length ? [0] : [], DD);
      const r = select(latest, seen);
      assert.equal(r.ok, true);
      assert.deepEqual(r.lines.map((l) => [l.variant1, l.variant2 || ""]), [["F1", DD], ["F2", ""]], "only F1's cell; F2 untouched");
    }
  });

  it("an unrelated change elsewhere (other material re-mapped, line appended, order changed) does not block the edit, and it lands on the right lines", () => {
    const latest = [...ownLines({ L6: DLG }), { id: "L10", inventoryId: 22, variant1: "F4", variant2: null, colorCardId: "pta" }].reverse();
    const r = select(latest, "");
    assert.equal(r.ok, true);
    const f1 = r.lines.filter((l) => l.variant1 === "F1");
    assert.deepEqual(f1.filter((l) => l.variant2).map((l) => [l.colorCardId, l.variant2]), [["dark-denim", DD]]);
    assert.equal(r.lines.find((l) => l.id === "L6").variant2, DLG, "the other change is kept");
    assert.equal(r.lines.length, latest.length, "nothing added: the unmapped DARK DENIM line took the mapping");
  });

  it("the SAME cell changed elsewhere → refused (nothing applied), with the cell's current content to re-offer", () => {
    const latest = ownLines({ L1: DD }); // someone mapped F1 · DEEP LICHEN → DARK DENIM meanwhile
    const r = select(latest, "");
    assert.equal(r.ok, false);
    assert.equal(r.reason, "cell-changed");
    assert.equal(r.latestCell, "deep-lichen");
  });

  it("the material is gone from the BOM → refused as material-removed", () => {
    const r = select(ownLines().filter((l) => l.variant1 !== "F1"), "");
    assert.deepEqual(r, { ok: false, reason: "material-removed" });
  });

  it("own BOM created meanwhile: the edit is applied to the own lines (never the Style fallback), if the cell is as seen", async () => {
    const latest = await MAP.latestBomTypeLines({ listOwn: async () => ownLines({ L6: DD }), isInitialized: async () => true });
    const r = select(latest.lines, "");
    assert.equal(r.ok, true);
    assert.equal(r.lines.find((l) => l.id === "L6").variant2, DD, "the own BOM's mapping is preserved");
    assert.ok(r.lines.every((l) => "id" in l), "own lines (with ids), not Transfer preview lines");
  });

  it("Clear: applied when the cell still holds what was seen, refused when it changed", () => {
    const clear = (latest, seen) => MAP.rebaseCellEdit({ latest, lineType: "fabric", materialKey: F1_KEY, productionColor: DD, seenCell: seen, apply: (lines, idx) => MAP.clearCellMapping(lines, idx, DD) });
    const ok = clear(ownLines({ L0: DD }), "dark-denim");
    assert.equal(ok.ok, true);
    assert.equal(ok.lines.find((l) => l.id === "L0").variant2, "");
    assert.equal(clear(ownLines({ L0: DD, L1: DD }), "dark-denim").reason, "cell-changed");
  });
});

describe("Automatic colour mapping — position, no wrap (approved rule; pending, saved with the Work Order's Save)", () => {
  const nameOf = (id) => COLOR_NAME[id];
  const previewOf = (lines = SC_8606) => lines.map((l) => ({ ...WorkOrderService.prototype.styleLineToRecipeLine(asPrisma(l)) }));
  const byIndex = (p) => p.map((x) => [x.index, x.materialKey.replace("fabric:variant:", ""), x.colorCardId, x.productionColor]);
  // W/O-000211 on SC-2026-8606: Production rows DD, DLG, NAVY BLUE, OT.
  const EXPECTED_8606 = [
    [0, "f1", "dark-denim", DD], [1, "f1", "deep-lichen", DLG], [2, "f1", "navy", NB], [3, "f1", "oxford-tan", OT],
    [5, "f3", "pta", DD],
    [6, "f2", "total-eclipse", DD], [7, "f2", "snow-white", DLG], [8, "f2", "june-bug", NB], [9, "f2", "pta", OT],
  ];
  const keyOf = (l) => `fabric:variant:${String(l.variant1).toLowerCase()}|${l.colorCardId}`;

  it("covers Fabric and Trim only — never Ornament or Process", () => {
    assert.deepEqual([...MAP.MATCHING_COLOUR_LINE_TYPES], ["fabric", "trim"]);
  });

  it("A — several colours on one variant: F1's colours go to the rows in BOM order; the 5th (no row) is reported, not dropped", () => {
    const p = MAP.positionalColourProposals(ownLines(), "fabric", PRODUCTION, nameOf);
    assert.deepEqual(byIndex(p).filter((x) => x[1] === "f1"), EXPECTED_8606.filter((x) => x[1] === "f1"));
    assert.deepEqual(MAP.unplacedColours(ownLines(), "fabric", PRODUCTION), [{ materialKey: "fabric:variant:f1", colorCardId: "pta" }]);
  });

  it("B — F1, F3 and F2: each variant gets only its own colours, with its own count; no wrap (F3's one colour fills row 1 only)", () => {
    const p = MAP.positionalColourProposals(ownLines(), "fabric", PRODUCTION, nameOf);
    assert.deepEqual(byIndex(p), EXPECTED_8606);
    for (const x of p) assert.equal(x.materialKey, `fabric:variant:${SC_8606[x.index].variant.toLowerCase()}`, "a colour never leaves its own variant");
    assert.deepEqual(p.filter((x) => x.materialKey === "fabric:variant:f3").map((x) => x.productionColor), [DD], "never broadcast/wrapped");
  });

  it("every configured colour is either mapped or reported — none is silently omitted", () => {
    const lines = ownLines();
    const proposed = new Set(MAP.positionalColourProposals(lines, "fabric", PRODUCTION, nameOf).map((x) => `${x.materialKey}|${x.colorCardId}`));
    const reported = new Set(MAP.unplacedColours(lines, "fabric", PRODUCTION).map((x) => `${x.materialKey}|${x.colorCardId}`));
    for (const l of lines) assert.ok(proposed.has(keyOf(l)) || reported.has(keyOf(l)), keyOf(l));
  });

  it("what C/S Details shows pending (Style Card fallback) is exactly what Save writes (Transfer preview of the same Style Card)", () => {
    assert.deepEqual(byIndex(MAP.positionalColourProposals(FE.styleBomFallbackLines(SC_8606), "fabric", PRODUCTION, nameOf)), EXPECTED_8606);
    assert.deepEqual(byIndex(MAP.positionalColourProposals(previewOf(), "fabric", PRODUCTION, nameOf)), EXPECTED_8606);
  });

  it("D — applying changes only Production Color (Variant-2): material, Fabric, colour, quantity, waste, price, unit, flags, line count and order unchanged", () => {
    const latest = previewOf();
    const out = MAP.applyMatchingColourProposals(latest, MAP.positionalColourProposals(latest, "fabric", PRODUCTION, nameOf));
    assert.equal(out.length, latest.length);
    out.forEach((l, i) => {
      const { variant2: _a, ...rest } = l;
      const { variant2: _b, ...before } = latest[i];
      assert.deepEqual(rest, before);
    });
    assert.deepEqual(out.map((l) => l.variant2 || ""), [DD, DLG, NB, OT, "", DD, DD, DLG, NB, OT]);
  });

  it("idempotent: once saved nothing is pending, nothing new is reported, and repeating adds no line", () => {
    const latest = previewOf();
    const saved = MAP.applyMatchingColourProposals(latest, MAP.positionalColourProposals(latest, "fabric", PRODUCTION, nameOf));
    assert.deepEqual(MAP.positionalColourProposals(saved, "fabric", PRODUCTION, nameOf), []);
    assert.deepEqual(MAP.unplacedColours(saved, "fabric", PRODUCTION), [{ materialKey: "fabric:variant:f1", colorCardId: "pta" }]);
    const again = MAP.rebaseMatchingProposals(saved, "fabric", [{ materialKey: "fabric:variant:f1", colorCardId: "dark-denim", productionColor: DD }], PRODUCTION, nameOf);
    assert.equal(again.applied.length, 0);
    assert.deepEqual(again.lines, saved);
  });

  it("E — manual mappings are kept: a cell mapped by hand is not touched, a colour mapped by hand is not moved, positions are not shifted", () => {
    // By hand: F1 · DEEP LICHEN → OXFORD TAN row; F2 · PTA → DARK DENIM row.
    const lines = ownLines({ L1: OT, L9: DD });
    const p = MAP.positionalColourProposals(lines, "fabric", PRODUCTION, nameOf);
    assert.deepEqual(byIndex(p), [
      [0, "f1", "dark-denim", DD], [2, "f1", "navy", NB], // F1: DLG colour already used by hand; the OXFORD TAN cell is taken
      [5, "f3", "pta", DD],
      [7, "f2", "snow-white", DLG], [8, "f2", "june-bug", NB], // F2 row 1 holds the user's PTA; TOTAL ECLIPSE is not pushed elsewhere
    ]);
    const out = MAP.applyMatchingColourProposals(lines, p);
    assert.equal(out[1].variant2, OT);
    assert.equal(out[9].variant2, DD);
    assert.deepEqual(MAP.unplacedColours(lines, "fabric", PRODUCTION).map((u) => `${u.materialKey}|${u.colorCardId}`).sort(),
      ["fabric:variant:f1|oxford-tan", "fabric:variant:f1|pta", "fabric:variant:f2|total-eclipse"], "what the manual choice leaves out is reported");
  });

  it("E — fewer Production rows than colours / more rows than colours / no rows / duplicate rows", () => {
    // ONE Production Color takes every colour of every material (user decision 2026-11-26).
    const one = MAP.positionalColourProposals(ownLines(), "fabric", [DD], nameOf);
    assert.deepEqual(one.map((x) => x.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.ok(one.every((x) => x.productionColor === DD));
    assert.deepEqual(MAP.unplacedColours(ownLines(), "fabric", [DD]), [], "one row: nothing left over");
    assert.deepEqual(MAP.positionalColourProposals(ownLines(), "fabric", [...PRODUCTION, "ECRU", "BLACK"], nameOf)
      .filter((x) => x.materialKey === "fabric:variant:f1").map((x) => x.productionColor), [DD, DLG, NB, OT, "ECRU"]);
    assert.deepEqual(MAP.positionalColourProposals(ownLines(), "fabric", [], nameOf), []);
    assert.deepEqual(MAP.unplacedColours(ownLines(), "fabric", []), [], "no Production Colors yet: nothing to report");
    assert.deepEqual(MAP.positionalColourProposals(ownLines(), "fabric", [DD, " dark denim ", "", DLG], nameOf)
      .filter((x) => x.materialKey === "fabric:variant:f1").map((x) => x.productionColor), [DD, DLG], "duplicate/blank rows count once");
  });

  it("no-colour lines and lines without a material are never touched", () => {
    const lines = [...ownLines(), { id: "N", inventoryId: 9, variant1: "F5", variant2: null, colorCardId: null }, { id: "X", variant1: "", inventoryId: null, colorCardId: "pta" }];
    assert.ok(!MAP.positionalColourProposals(lines, "fabric", PRODUCTION, nameOf).some((x) => x.index >= 10));
  });

  it("W/O-000216 / SC-2026-8611: F1 and F2 (each DARK DENIM) both map to the DARK DENIM row", () => {
    const latest = [{ inventoryId: 35, variant1: "F1", colorCardId: "dark-denim", isMaster: 0 }, { inventoryId: 36, variant1: "F2", colorCardId: "dark-denim", isMaster: 0 }];
    const p = MAP.positionalColourProposals(latest, "fabric", [DD], nameOf);
    assert.deepEqual(p.map((x) => [x.materialKey, x.productionColor]), [["fabric:variant:f1", DD], ["fabric:variant:f2", DD]]);
    assert.deepEqual(MAP.applyMatchingColourProposals(latest, p).map((l) => l.variant2), [DD, DD]);
  });

  it("E — confirmed proposals are re-derived on the latest lines: an unrelated change does not block them; a changed material is skipped, never forced", () => {
    const wanted = MAP.positionalColourProposals(previewOf(), "fabric", PRODUCTION, nameOf);
    // F2 · JUNE BUG mapped by hand meanwhile → F1/F3/other F2 still apply; only that changed proposal is skipped.
    const latest = previewOf();
    latest[8] = { ...latest[8], variant2: NB };
    const r = MAP.rebaseMatchingProposals(latest, "fabric", wanted, PRODUCTION, nameOf);
    assert.equal(r.skipped, 1);
    assert.deepEqual(r.lines.map((l) => l.variant2 || ""), [DD, DLG, NB, OT, "", DD, DD, DLG, NB, OT]);
    // Genuine change: F1's first two colours swapped on the Style Card → those two positions changed → skipped, not forced.
    const reordered = previewOf();
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    const r2 = MAP.rebaseMatchingProposals(reordered, "fabric", wanted, PRODUCTION, nameOf);
    assert.equal(r2.skipped, 2);
    assert.deepEqual(r2.lines.filter((l) => l.variant1 === "F1" && l.variant2).map((l) => [l.colorCardId, l.variant2]), [["navy", NB], ["oxford-tan", OT]]);
  });

  it("refuses to apply when the BOM changed since the preview", () => {
    const lines = ownLines();
    const p = MAP.positionalColourProposals(lines, "fabric", PRODUCTION, nameOf);
    assert.throws(() => MAP.applyMatchingColourProposals(lines.map((l, i) => (i === 0 ? { ...l, colorCardId: "pta" } : l)), p), /BOM changed/);
  });
});

describe("Missing Production Color rows (approved: Fabric variants only; named by colour code; unsaved until Save)", () => {
  // SC-2026-8611 as saved: F1 = DARK DENIM, 19-5414 TCX (JUNE BUG), MIXED GRAY R-5; F2 = DARK DENIM. No Main Fabric.
  const CODE = { "dark-denim": DD, "june-bug": "19-5414 TCX", "mixed-gray": "MIXED GRAY R-5", "deep-lichen": DLG, navy: "NAVY BLUE TCX 041621", "oxford-tan": OT, pta: "PTA NI KI NAME", "total-eclipse": "19-4010 TCX", "snow-white": "11-0602 TCX", x1: "X1", x2: "X2", y1: "Y1" };
  const labelOf = (id) => CODE[id] ?? null;
  const nameOf = (id) => COLOR_NAME[id] ?? CODE[id];
  const fab = (variant1, colorCardId, extra = {}) => ({ inventoryId: variant1 === "F2" ? 36 : 35, variant1, colorCardId, variant2: null, ...extra });
  // W/O-000216 after the earlier Save: F1 · DARK DENIM and F2 · DARK DENIM already mapped to its one row.
  const wo216 = () => [fab("F1", "dark-denim", { variant2: DD }), fab("F1", "june-bug"), fab("F1", "mixed-gray"), fab("F2", "dark-denim", { variant2: DD })];
  const fill = (lines, rows) => MAP.applyMatchingColourProposals(lines, MAP.positionalColourProposals(lines, "fabric", rows, nameOf));
  const cells = (lines) => lines.map((l) => [l.variant1, labelOf(l.colorCardId), l.variant2 || ""]);

  it("A — ONE Production Color (2026-11-26): F1's other colours are shades of that garment colour — no rows added, every F1 colour maps to DARK DENIM; nothing left over", () => {
    assert.deepEqual(MAP.productionRowsToAdd(wo216(), [DD], labelOf), [], "no extra garment colourway");
    const saved = fill(wo216(), [DD]);
    assert.deepEqual(cells(saved), [["F1", DD, DD], ["F1", "19-5414 TCX", DD], ["F1", "MIXED GRAY R-5", DD], ["F2", DD, DD]]);
    assert.deepEqual(MAP.unplacedColours(saved, "fabric", [DD]), []);
    assert.deepEqual(MAP.productionRowsToAdd(saved, [DD], labelOf), [], "D — repeated: no rows");
    assert.deepEqual(MAP.positionalColourProposals(saved, "fabric", [DD], nameOf), [], "D — repeated: nothing pending");
  });

  it("A — two Production Colors: F1's 3rd colour still adds its row (the approved rule for 2+ rows); F1 fills them by position", () => {
    const add = MAP.productionRowsToAdd(wo216(), [DD, "19-5414 TCX"], labelOf);
    assert.deepEqual(add, ["MIXED GRAY R-5"]);
    const rows = [DD, "19-5414 TCX", ...add];
    assert.deepEqual(cells(fill(wo216(), rows)), [["F1", DD, DD], ["F1", "19-5414 TCX", "19-5414 TCX"], ["F1", "MIXED GRAY R-5", "MIXED GRAY R-5"], ["F2", DD, DD]]);
    assert.deepEqual(MAP.productionRowsToAdd(fill(wo216(), rows), rows, labelOf), [], "repeated: no further rows");
  });

  it("A — the same from the Style Card fallback (nothing mapped yet, one DARK DENIM row)", () => {
    const lines = wo216().map((l) => ({ ...l, variant2: null }));
    assert.deepEqual(MAP.productionRowsToAdd(lines, [DD], labelOf), [], "one row: no rows added");
    assert.deepEqual(MAP.positionalColourProposals(lines, "fabric", [DD], nameOf).map((x) => [labelOf(x.colorCardId), x.productionColor]),
      [[DD, DD], ["19-5414 TCX", DD], ["MIXED GRAY R-5", DD], [DD, DD]]);
  });

  it("B — F1 4 colours, F2 1, F3 2 on a 2-row Work Order: 2 rows added (named from F1); each variant keeps its own colours; no wrap", () => {
    const lines = [fab("F1", "dark-denim"), fab("F1", "deep-lichen"), fab("F1", "navy"), fab("F1", "oxford-tan"), fab("F2", "total-eclipse"), fab("F3", "x1"), fab("F3", "x2")];
    const add = MAP.productionRowsToAdd(lines, [DD, DLG], labelOf);
    assert.deepEqual(add, ["NAVY BLUE TCX 041621", OT]);
    const rows = [DD, DLG, ...add];
    assert.deepEqual(cells(fill(lines, rows)), [
      ["F1", DD, DD], ["F1", DLG, DLG], ["F1", "NAVY BLUE TCX 041621", "NAVY BLUE TCX 041621"], ["F1", OT, OT],
      ["F2", "19-4010 TCX", DD],
      ["F3", "X1", DD], ["F3", "X2", DLG],
    ]);
  });

  it("B — Main Fabric names the rows first, then BOM order", () => {
    const lines = [fab("F1", "dark-denim"), fab("F1", "deep-lichen"), fab("F1", "navy"), fab("F1", "oxford-tan"), fab("F3", "x1", { mainFabric: true }), fab("F3", "x2", { mainFabric: true }), fab("F3", "y1", { mainFabric: true })];
    assert.deepEqual(MAP.productionRowsToAdd(lines, [DD, "ECRU"], labelOf), ["Y1", OT], "row 3 from Main Fabric F3, row 4 from F1");
    const own = lines.map((l) => ({ ...l, mainFabric: undefined, isMaster: l.mainFabric ? 1 : 0 }));
    assert.deepEqual(MAP.productionRowsToAdd(own, [DD, "ECRU"], labelOf), ["Y1", OT], "own BOM lines carry it as isMaster");
  });

  it("C — existing rows are reused: W/O-000211 (4 rows) only gets one row, for F1's 5th colour", () => {
    assert.deepEqual(MAP.productionRowsToAdd(ownLines(), PRODUCTION, labelOf), ["PTA NI KI NAME"]);
  });

  it("C — a colour mapped by hand needs no new row; a deleted/blank row does not count; names already present are never added twice", () => {
    assert.deepEqual(MAP.productionRowsToAdd(ownLines({ L4: DD }), PRODUCTION, labelOf), [], "F1's 5th colour already mapped by hand");
    assert.deepEqual(MAP.productionRowsToAdd(wo216(), [DD, "", " "], labelOf), [], "blank rows do not count: still ONE row, which takes every colour");
    assert.deepEqual(MAP.productionRowsToAdd(wo216(), [DD, "19-5414 TCX", "", " "], labelOf), ["MIXED GRAY R-5"], "blank rows do not count (two real rows)");
    // A row named like F1's 3rd colour already exists (as row 2): row 3 gets no duplicate name — stops instead of shifting.
    assert.deepEqual(MAP.productionRowsToAdd(wo216(), [DD, "mixed gray r-5"], labelOf), []);
  });

  it("Trim colours never add rows (the screen passes the Fabric lines only)", async () => {
    const { readFileSync } = await import("node:fs");
    assert.match(readFileSync(new URL("../app/[company]/(auth)/legacy-erp/work-orders/page.tsx", import.meta.url), "utf8"),
      /const fabric = autoMappingSources\(effectiveLinesByType\)\.find\(\(t\) => t\.lineType === "fabric"\)\?\.lines \?\? \[\];[\s\S]{0,400}productionRowsToAdd\(fabric, productionColorsNow, labelOf\)/);
  });

  it("G — no Production Color yet, no colours, unknown colour cards: nothing is added", () => {
    assert.deepEqual(MAP.productionRowsToAdd(wo216(), [], labelOf), []);
    assert.deepEqual(MAP.productionRowsToAdd([fab("F1", null), fab("F1", "")], [DD], labelOf), []);
    assert.deepEqual(MAP.productionRowsToAdd([fab("F1", "dark-denim"), fab("F1", "unknown-card")], [DD], labelOf), [], "no usable name → not added");
  });

  it("G — a colour removed from the BOM after its row was added: the row stays (rows are never removed), nothing is forced", () => {
    const rows = [DD, "19-5414 TCX", "MIXED GRAY R-5"];
    const latest = wo216().filter((l) => l.colorCardId !== "june-bug"); // removed on the Style Card meanwhile
    const p = MAP.positionalColourProposals(latest, "fabric", rows, nameOf);
    assert.deepEqual(p.map((x) => [labelOf(x.colorCardId), x.productionColor]), [["MIXED GRAY R-5", "19-5414 TCX"]], "MIXED GRAY is now F1's 2nd colour");
    assert.deepEqual(MAP.productionRowsToAdd(latest, rows, labelOf), []);
  });
});

describe("Cleared mapping stays cleared — automatic mapping uses only the Style Card's colours per variant (W/O-000216 · F2 · NAVY BLUE)", () => {
  const CODE = { "dark-denim": DD, "june-bug": "19-5414 TCX", "mixed-gray": "MIXED GRAY R-5", navy: "NAVY BLUE" };
  const nameOf = (id) => CODE[id];
  const ROWS = [DD, "19-5414 TCX", "MIXED GRAY R-5"];
  const L = (variant1, colorCardId, variant2 = null, inventoryId = variant1 === "F2" ? 36 : 35) => ({ inventoryId, variant1, colorCardId, variant2 });
  // SC-2026-8611's Choose Color (Style Card lines in Work Order shape): F1 three colours, F2 DARK DENIM only.
  const STYLE = [L("F1", "dark-denim"), L("F1", "june-bug"), L("F1", "mixed-gray"), L("F2", "dark-denim")];
  const order = MAP.styleColourOrder(STYLE, "fabric");
  // W/O-000216's own BOM as saved at 03:57:33: F2 · NAVY BLUE is a line a manual Select appended; then Cleared.
  const afterClear = () => [L("F1", "dark-denim", DD), L("F1", "june-bug", "19-5414 TCX"), L("F1", "mixed-gray", "MIXED GRAY R-5"), L("F2", "dark-denim", DD), L("F2", "navy", "")];

  it("root cause: reading F2's colours from the Work Order's own lines makes the cleared NAVY BLUE F2's 2nd colour → re-proposed for row 2", () => {
    const p = MAP.positionalColourProposals(afterClear(), "fabric", ROWS, nameOf);
    assert.deepEqual(p.map((x) => [x.colorCardId, x.productionColor]), [["navy", "19-5414 TCX"]], "the previous rule (no Style Card order)");
  });

  it("1/2 — with the Style Card's order: nothing is proposed, nothing reported, no row added; F2 has one colour → only row 1", () => {
    assert.deepEqual(MAP.styleColourOrder(STYLE, "fabric").get("fabric:variant:f2"), ["dark-denim"]);
    assert.deepEqual(MAP.positionalColourProposals(afterClear(), "fabric", ROWS, nameOf, order), []);
    assert.deepEqual(MAP.unplacedColours(afterClear(), "fabric", ROWS, order), []);
    assert.deepEqual(MAP.productionRowsToAdd(afterClear(), ROWS, (id) => CODE[id], order), []);
  });

  it("3 — F1's three colours still map to rows 1–3 and F2's one colour to row 1 only (from the Style Card fallback)", () => {
    const p = MAP.positionalColourProposals(STYLE, "fabric", ROWS, nameOf, order);
    assert.deepEqual(p.map((x) => [x.materialKey.slice(-2), CODE[x.colorCardId], x.productionColor]), [
      ["f1", DD, DD], ["f1", "19-5414 TCX", "19-5414 TCX"], ["f1", "MIXED GRAY R-5", "MIXED GRAY R-5"], ["f2", DD, DD],
    ]);
  });

  it("4/5 — a manual NAVY BLUE mapping is kept; clearing it clears only that cell", () => {
    const manual = afterClear();
    manual[4].variant2 = "19-5414 TCX";
    assert.deepEqual(MAP.positionalColourProposals(manual, "fabric", ROWS, nameOf, order), [], "nothing proposed over it");
    const f2 = MAP.materialIndexes(manual, "fabric", "fabric:variant:f2");
    const cleared = MAP.clearCellMapping(manual, f2, "19-5414 TCX");
    assert.deepEqual(cleared.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""]), [
      ["F1", "dark-denim", DD], ["F1", "june-bug", "19-5414 TCX"], ["F1", "mixed-gray", "MIXED GRAY R-5"], ["F2", "dark-denim", DD], ["F2", "navy", ""],
    ]);
  });

  it("6 — repeated: re-applying after the clear changes nothing and adds no line", () => {
    const lines = afterClear();
    const out = MAP.applyMatchingColourProposals(lines, MAP.positionalColourProposals(lines, "fabric", ROWS, nameOf, order));
    assert.deepEqual(out, lines);
    const r = MAP.rebaseMatchingProposals(lines, "fabric", [{ materialKey: "fabric:variant:f2", colorCardId: "navy", productionColor: "19-5414 TCX" }], ROWS, nameOf, order);
    assert.equal(r.applied.length, 0, "even a stale proposal for it is not forced");
    assert.deepEqual(r.lines, lines);
  });

  it("the Style Card's order wins over the Work Order's line order; a material only the Work Order has keeps its own colours", () => {
    const own = [L("F1", "mixed-gray"), L("F1", "dark-denim"), L("F1", "june-bug"), L("F9", "navy", null, 99)];
    const p = MAP.positionalColourProposals(own, "fabric", ROWS, nameOf, order);
    assert.deepEqual(p.map((x) => [x.materialKey.slice(-2), CODE[x.colorCardId], x.productionColor]), [
      ["f1", "MIXED GRAY R-5", "MIXED GRAY R-5"], ["f1", DD, DD], ["f1", "19-5414 TCX", "19-5414 TCX"], ["f9", "NAVY BLUE", DD],
    ]);
  });
});

describe("Precedence: a saved Work Order value beats the Style Card default — a CLEARED Style Card colour stays cleared (mapping history)", () => {
  const CODE = { "dark-denim": DD, "june-bug": "19-5414 TCX", "mixed-gray": "MIXED GRAY R-5" };
  const nameOf = (id) => CODE[id];
  const ROWS = [DD, "19-5414 TCX", "MIXED GRAY R-5"];
  const L = (variant1, colorCardId, variant2 = null) => ({ inventoryId: variant1 === "F2" ? 36 : 35, variant1, colorCardId, variant2 });
  const STYLE = [L("F1", "dark-denim"), L("F1", "june-bug"), L("F1", "mixed-gray"), L("F2", "dark-denim")];
  const order = MAP.styleColourOrder(STYLE, "fabric");
  // The user cleared F1 · 19-5414 TCX (a Style Card colour) and saved: blank now, mapped in an earlier generation.
  const own = () => [L("F1", "dark-denim", DD), L("F1", "june-bug", ""), L("F1", "mixed-gray", "MIXED GRAY R-5"), L("F2", "dark-denim", DD)];
  const HISTORY = [L("F1", "dark-denim"), L("F1", "june-bug"), L("F1", "mixed-gray"), L("F2", "dark-denim")]; // every one was saved mapped once
  const eligible = MAP.neverMappedOn(HISTORY, "fabric");

  it("root cause: without the history, the cleared Style Card colour is proposed again for its row (Save would restore it)", () => {
    assert.deepEqual(MAP.positionalColourProposals(own(), "fabric", ROWS, nameOf, order).map((x) => [x.colorCardId, x.productionColor]), [["june-bug", "19-5414 TCX"]]);
  });

  it("4/5/7 — with the history: nothing is proposed for the cleared cell; nothing is re-filled on later Saves; no row is added for it", () => {
    assert.deepEqual(MAP.positionalColourProposals(own(), "fabric", ROWS, nameOf, order, eligible), []);
    assert.deepEqual(MAP.productionRowsToAdd(own(), [DD], (id) => CODE[id], order, eligible), [], "no row re-created for a cleared colour");
    assert.deepEqual(MAP.unplacedColours(own(), "fabric", ROWS, order, eligible), [{ materialKey: "fabric:variant:f1", colorCardId: "june-bug" }], "reported as not mapped (no requirement)");
    const r = MAP.rebaseMatchingProposals(own(), "fabric", [{ materialKey: "fabric:variant:f1", colorCardId: "june-bug", productionColor: "19-5414 TCX" }], ROWS, nameOf, order, eligible);
    assert.equal(r.applied.length, 0, "a stale automatic proposal is not forced either");
  });

  it("1 — Style Card defaults still fill an eligible Work Order: nothing saved yet (empty history) → every Style colour by position", () => {
    const p = MAP.positionalColourProposals(STYLE, "fabric", ROWS, nameOf, order, MAP.neverMappedOn([], "fabric"));
    assert.deepEqual(p.map((x) => [x.materialKey.slice(-2), CODE[x.colorCardId], x.productionColor]), [["f1", DD, DD], ["f1", "19-5414 TCX", "19-5414 TCX"], ["f1", "MIXED GRAY R-5", "MIXED GRAY R-5"], ["f2", DD, DD]]);
  });

  it("a colour saved but NEVER mapped (e.g. added to the Style Card later) still takes its default — rows and mapping", () => {
    const lines = [L("F1", "dark-denim", DD), L("F1", "june-bug", null), L("F1", "mixed-gray", null), L("F2", "dark-denim", DD)];
    const neverMapped = MAP.neverMappedOn([L("F1", "dark-denim"), L("F2", "dark-denim")], "fabric");
    assert.deepEqual(MAP.productionRowsToAdd(lines, [DD, "19-5414 TCX"], (id) => CODE[id], order, neverMapped), ["MIXED GRAY R-5"]);
    assert.deepEqual(MAP.productionRowsToAdd(lines, [DD], (id) => CODE[id], order, neverMapped), [], "one row: no rows added");
    assert.deepEqual(MAP.positionalColourProposals(lines, "fabric", [DD], nameOf, order, neverMapped).map((x) => [x.colorCardId, x.productionColor]), [["june-bug", DD], ["mixed-gray", DD]]);
    assert.deepEqual(MAP.positionalColourProposals(lines, "fabric", ROWS, nameOf, order, neverMapped).map((x) => x.colorCardId), ["june-bug", "mixed-gray"]);
  });

  it("history unknown (could not be read) → nothing is filled automatically", () => {
    assert.deepEqual(MAP.positionalColourProposals(STYLE, "fabric", ROWS, nameOf, order, MAP.neverMappedOn(null, "fabric")), []);
    assert.deepEqual(MAP.productionRowsToAdd(STYLE, [DD], (id) => CODE[id], order, MAP.neverMappedOn(null, "fabric")), []);
  });

  it("2/3 — a manual mapping is never replaced: the cell holds the user's colour, the default colour is not pushed in", () => {
    const manual = [L("F1", "dark-denim", DD), L("F1", "mixed-gray", "19-5414 TCX"), L("F1", "june-bug", null), L("F2", "dark-denim", DD)]; // user put MIXED GRAY in row 2
    const p = MAP.positionalColourProposals(manual, "fabric", ROWS, nameOf, order, MAP.neverMappedOn([L("F1", "dark-denim"), L("F1", "mixed-gray"), L("F2", "dark-denim")], "fabric"));
    assert.deepEqual(p, [], "row 2 is the user's MIXED GRAY; 19-5414 TCX is not forced into it, and MIXED GRAY is not moved to row 3");
  });

  it("the explicit Map matching colours action (no eligibility filter) can still re-apply a default the user asks for", () => {
    assert.deepEqual(MAP.positionalColourProposals(own(), "fabric", ROWS, nameOf, order).map((x) => x.colorCardId), ["june-bug"]);
  });
});

describe("Cutting and Order Manufacturing apply the same rule", () => {
  const bom = [
    { id: 1, inventoryId: 24, variant1: "F1", variant2: DD, colorCardId: "dark-denim", wastage: 0 },
    { id: 2, inventoryId: 24, variant1: "F1", variant2: null, colorCardId: "pta", wastage: 0 },
    { id: 3, inventoryId: 22, variant1: "F2", variant2: null, colorCardId: "snow-white", wastage: 0 },
    { id: 4, inventoryId: 9, variant1: "F5", variant2: null, colorCardId: null, wastage: 0 },
  ];
  it("Cutting offers a fabric for a colour only when mapped to it, or a no-colour common line", async () => {
    const svc = Object.create(CuttingCardService.prototype);
    Object.assign(svc, {
      workOrderSvc: { assertOwned: async () => {} },
      fabricYarnSvc: { resolveBomLines: async () => bom },
      resolveInventoryNames: async () => new Map(),
      prisma: {
        colorCard: { findMany: async () => Object.entries(COLOR_NAME).map(([id, name]) => ({ id, code: id, name })) },
        cuttingCard: { findMany: async () => [] }, // no Cutting Card recorded yet
      },
    });
    const dd = await svc.listApplicableFabrics(238, DD);
    assert.deepEqual(dd.map((f) => [f.variant1, f.colorCardId]), [["F1", "dark-denim"], ["F5", null]]);
    const dlg = await svc.listApplicableFabrics(238, DLG);
    assert.deepEqual(dlg.map((f) => [f.variant1, f.colorCardId]), [["F5", null]], "unmapped PTA / SNOW WHITE apply to no colour");
  });
  // The reported case: W/O-000211 has no mapping, but a Cutting Card with a 40-piece DARK DENIM entry
  // was recorded for F1 while F1 still applied to DARK DENIM. It must stay readable and editable.
  const cuttingSvc = ({ created = [] } = {}) => {
    const card = {
      id: "card-1", workOrderId: 238, productionColor: DD, materialKey: "fabric:variant:f1", materialLabel: "F1",
      _count: { entries: 1 }, entries: [{ id: "e1", factoryId: null, partyNo: null, document: null, explanation: null, date: null, sizes: [{ sizeCode: "8Y", quantity: 40 }], createdAt: new Date("2026-10-01") }],
    };
    const svc = Object.create(CuttingCardService.prototype);
    Object.assign(svc, {
      workOrderSvc: { assertOwned: async () => {}, get: async () => ({}) },
      fabricYarnSvc: {
        resolveBomLines: async () => [
          { id: "L0", inventoryId: 24, variant1: "F1", variant2: null, colorCardId: "dark-denim", wastage: 0 },
          { id: "L5", inventoryId: 24, variant1: "F3", variant2: null, colorCardId: "pta", wastage: 0 },
          { id: "L6", inventoryId: 22, variant1: "F2", variant2: DLG, colorCardId: "snow-white", wastage: 0 },
        ],
      },
      resolveInventoryNames: async () => new Map([[24, { code: "FABRIC-00007", name: "Fabric 7" }], [22, { code: "FABRIC-00006", name: "Fabric 6" }]]),
      prisma: {
        colorCard: { findMany: async () => Object.entries(COLOR_NAME).map(([id, name]) => ({ id, code: id, name })) },
        cuttingCard: { findMany: async () => [card] },
        cuttingCardEntry: { create: async (x) => { created.push(x); return { id: "new" }; } },
      },
      getAllVariantQuantities: async () => ({ byColorSize: new Map([[DD, new Map([["8Y", 78]])], [DLG, new Map([["8Y", 96]])]]), colorsInOrder: [DD, DLG], extraCuttingPercent: 5 }),
      resolveSizes: async () => ["8Y"],
      resolveFactoryNames: async () => new Map(),
    });
    return svc;
  };
  it("Cutting: the existing 40-piece DARK DENIM entry stays listed, flagged Not mapped, and its Complete Order view opens", async () => {
    const svc = cuttingSvc();
    const dd = await svc.listApplicableFabrics(238, DD);
    assert.deepEqual(dd.map((f) => [f.materialKey, f.notMapped ?? false]), [["fabric:variant:f1", true]]);
    assert.deepEqual([dd[0].materialLabel, dd[0].inventoryCode, dd[0].colorCardId], ["F1", "FABRIC-00007", null]);
    assert.deepEqual((await svc.listApplicableFabrics(238, DLG)).map((f) => [f.materialKey, f.notMapped ?? false]), [["fabric:variant:f2", false]], "mapped fabrics unchanged; no card → F1 not listed for DEEP LICHEN GREEN");
    const order = await svc.listOrderFabrics(238);
    assert.deepEqual(order.map((f) => [f.materialKey, f.colors, f.notMappedColors, f.notMapped]), [
      ["fabric:variant:f1", [DD], [DD], true],
      ["fabric:variant:f2", [DLG], [], false],
    ]);
    const view = await svc.getOrderCutting(238, "fabric:variant:f1");
    assert.deepEqual(view.notMappedColors, [DD]);
    assert.deepEqual(view.colors.map((c) => [c.color, c.notMapped, c.totals.cutQty]), [[DD, true, 40]]);
    assert.deepEqual(view.entries.map((e) => [e.id, e.color, e.total]), [["e1", DD, 40]], "the entry, exactly as recorded");
  });
  it("Cutting: no new entry for a not-mapped fabric/colour (the existing card does not make it eligible); mapped ones still accepted", async () => {
    const created = [];
    const svc = cuttingSvc({ created });
    await assert.rejects(svc.addCuttingEntry(238, DD, "fabric:variant:f1", "F1"), (e) => e.getStatus?.() === 400 && /not mapped to DARK DENIM/.test(e.message));
    await assert.rejects(svc.addCuttingEntry(238, DLG, "fabric:variant:f1", "F1"), (e) => e.getStatus?.() === 400);
    assert.deepEqual(created, [], "nothing created");
    let reachedCreate = false;
    Object.assign(svc, { getOrCreateCard: async () => { reachedCreate = true; throw new Error("stop after the guard"); } });
    await assert.rejects(svc.addCuttingEntry(238, DLG, "fabric:variant:f2", "F2"), /stop after the guard/);
    assert.ok(reachedCreate, "a mapped fabric/colour passes the guard");
  });
  it("Order Manufacturing shows a material colour only on the row it is mapped to", async () => {
    const svc = Object.create(OrderManufacturingService.prototype);
    Object.assign(svc, {
      fabricYarnSvc: { resolveBomLines: async (_wo, lt) => (lt === "fabric" ? bom.map((l) => ({ ...l, isMaster: 0 })) : []) },
      workOrderSvc: { listBom: async () => [] },
      prisma: { styleBomLine: { findMany: async () => [] }, $queryRaw: async () => [], colorCard: { findMany: async () => Object.entries(COLOR_NAME).map(([id, name]) => ({ id, code: id, name, color: null })) } },
    });
    const { cellsByColor } = await svc.buildMaterials(238, [DD, DLG]);
    const cell = (c, key) => cellsByColor.get(c.toLowerCase())[key]?.code ?? null;
    assert.deepEqual([cell(DD, "fabric:variant:f1"), cell(DD, "fabric:variant:f2"), cell(DD, "fabric:variant:f5")], ["dark-denim", null, null]);
    assert.deepEqual([cell(DLG, "fabric:variant:f1"), cell(DLG, "fabric:variant:f2")], [null, null]);
  });
});

// Screen wiring (source-level, like work-order-bom-lines.test.mjs) — the screens call the tested
// helpers; a real browser run of these screens is NOT part of this suite.
// ── W/O-000217 (2026-11-27): a 2nd Style Card Colorway, and the ONE → 2+ re-map ──────────────────────────
describe("Missing Colorway rows and the ONE → 2+ re-map (W/O-000217 / SC-2026-8605)", () => {
  const DD = "DARK DENIM", MG = "MIXED GRAY R-5";
  const line = (v1, cc, v2) => ({ inventoryId: 13, variant1: v1, colorCardId: cc, variant2: v2, quantity: 0 });
  // As saved: every line on the one row DARK DENIM (the one-row rule).
  const saved = () => [line("F1", "cc-dd", DD), line("F2", "cc-nb", DD), line("F2", "cc-ot", DD), line("F3", "cc-nb", DD)];

  it("missingColorwayRows: only Colorways without a row, case-insensitive, in Colorway order, once; nothing invented", () => {
    assert.deepEqual(MAP.missingColorwayRows([DD, MG], [DD]), [MG]);
    assert.deepEqual(MAP.missingColorwayRows([DD, MG], ["dark denim ", "mixed gray r-5"]), [], "already there (any case/spacing)");
    assert.deepEqual(MAP.missingColorwayRows([MG, " ", MG, DD], []), [MG, DD], "blank ignored, duplicates once");
    assert.deepEqual(MAP.missingColorwayRows([], [DD]), []);
  });

  it("remap: F2's 2nd colour (OXFORD TAN) moves off DARK DENIM; F2 NAVY BLUE, F1 and F3 (one colour each) stay — nothing is duplicated", () => {
    const lines = MAP.remapFromSingleRow(saved(), "fabric", [DD, MG], DD);
    assert.deepEqual(lines.map((l) => [l.variant1, l.colorCardId, l.variant2]), [["F1", "cc-dd", DD], ["F2", "cc-nb", DD], ["F2", "cc-ot", ""], ["F3", "cc-nb", DD]]);
    const p = MAP.positionalColourProposals(lines, "fabric", [DD, MG], () => null);
    assert.deepEqual(p.map((x) => [x.index, x.productionColor]), [[2, MG]], "OXFORD TAN → MIXED GRAY R-5 only");
    const after = MAP.applyMatchingColourProposals(lines, p);
    assert.deepEqual(after.map((l) => l.variant2), [DD, DD, MG, DD]);
    assert.deepEqual(MAP.positionalColourProposals(after, "fabric", [DD, MG], () => null), [], "idempotent");
    assert.deepEqual(MAP.unplacedColours(after, "fabric", [DD, MG]), []);
  });

  it("remap is a no-op unless the single saved colour is one of 2+ rows; lines on other rows and no-colour lines are never touched", () => {
    assert.deepEqual(MAP.remapFromSingleRow(saved(), "fabric", [DD], DD), saved(), "still one row");
    assert.deepEqual(MAP.remapFromSingleRow(saved(), "fabric", [DD, MG], null), saved(), "no single saved colour");
    assert.deepEqual(MAP.remapFromSingleRow(saved(), "fabric", ["BLACK", MG], DD), saved(), "the saved colour is no longer a row");
    const mixed = [line("F2", "cc-nb", DD), line("F2", "cc-ot", "BLACK"), line("F9", "", DD)];
    assert.deepEqual(MAP.remapFromSingleRow(mixed, "fabric", [DD, "BLACK"], DD).map((l) => l.variant2), [DD, "BLACK", DD]);
  });

  it("remap with more colours than rows: the extra colour keeps the saved row (never dropped)", () => {
    const three = [line("F2", "cc-a", DD), line("F2", "cc-b", DD), line("F2", "cc-c", DD)];
    assert.deepEqual(MAP.remapFromSingleRow(three, "trim", [DD, MG], DD).map((l) => l.variant2), [DD, "", DD]);
  });
});

describe("Screen wiring", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const wo = src("../app/[company]/(auth)/legacy-erp/work-orders/page.tsx");
  const req = src("../app/[company]/(auth)/legacy-erp/fabric-yarn-requirements/page.tsx");
  const cut = src("../components/legacy-erp/cutting-entry-screen.tsx");
  it("C/S save path applies each edit to the LATEST lines with a per-cell check; a refusal reloads and saves nothing", () => {
    assert.match(wo, /latestBomTypeLines\(\{/);
    assert.match(wo, /const result = edit\(latest\.lines\);\s*if \(!result\.ok\) \{\s*toast\.error\(result\.message\);\s*await loadBomMaterialGroups\(workOrderId\);\s*return false;/);
    assert.match(wo, /rebaseCellEdit\(\{ latest, lineType: group\.lineType, materialKey: group\.key, productionColor: rowColor, seenCell,/);
    assert.doesNotMatch(wo, /freshBomTypeLines|The BOM changed since C\/S Details was loaded/);
  });
  it("Work Order BOM independence: mapping saves use only the own BOM (never the Style Card preview); C/S Details shows initialized-empty types empty", () => {
    const latestFn = wo.slice(wo.indexOf("const latestTypeLines = "), wo.indexOf("const uninitializedMessage"));
    assert.match(latestFn, /isInitialized: async \(\) => \{\s*const s: any = await legacyErpApi\.workOrders\.bomStatus\(workOrderId\)/);
    assert.doesNotMatch(latestFn, /previewBomTransferFromStyleCard/, "a mapping save never reads (or saves) the Style Card lines");
    assert.match(wo, /toast\.error\(latest\.reason === "uninitialized" \? uninitializedMessage\(lineType\)/);
    assert.match(wo, /const initialized = ownLines\.length > 0 \|\| !!bomStatus\?\.\[lt\]\?\.initialized;\s*const lines = initialized \? ownLines : styleBomFallbackLines\(styleLinesByType\[lt\]\);/);
    // Automatic proposals: the own lines, or (never-initialized type) the Style Card's — an initialized-empty type has no lines.
    assert.match(wo, /\.filter\(\(lt\) => linesByType\[lt\]\?\.lines\.length\)/);
    assert.match(wo, /lines: linesByType\[lt\]\.source === "style" \? withRealColours\(linesByType\[lt\]\.lines\) : linesByType\[lt\]\.lines/);
  });
  it("pending cells, the Work Order's Save and Refresh → Add all use the ONE positional rule in the Work Order's own BOM order (no Style Card order, no mapping-history filter, no manual action); leftovers are listed", () => {
    assert.match(wo, /proposals: positionalColourProposals\(t\.lines, t\.lineType, productionColors, colourNameOf\)/);
    assert.match(wo, /const proposals = positionalColourProposals\(creating \? withRealColours\(base\) : base, lineType, productionColors, colourNameOf\);/);
    assert.match(wo, /const proposals = positionalColourProposals\(lines, t\.lineType, productionColorsNow, colourNameOf\);/);
    // Save on a never-initialized type: created from the Style Card's current lines (the Transfer preview) with the mapping, in one write;
    // an owned type: its latest lines, with the ONE → 2+ re-map applied first.
    assert.match(wo, /base = r\.lines\[lineType\];/);
    assert.match(wo, /base = remapFromSingleRow\(latest\.lines, lineType, productionColors, remapFromSaved\);/);
    assert.match(wo, /await legacyErpApi\.workOrders\.upsertBom\(workOrderId, lineType as any, applyMatchingColourProposals\(base, proposals\)\);/);
    assert.doesNotMatch(wo, /styleColourOrder|styleColoursFor/, "the Style Card's colour order is not used by the Work Order screen");
    assert.doesNotMatch(wo, /neverMappedOn|bomMappingHistory|mappingHistoryByType|Map matching colours|data-cleared-colours|Map again|onClearMapping|clearCellColourMapping/);
    assert.match(wo, /unplacedColours\(lines, lineType, productionColorsNow\)/);
    assert.match(wo, /data-unplaced-colours="true"/);
  });
  it("a refused Select is not discarded: it is offered again against the cell's current content", () => {
    assert.match(wo, /if \(!ok && changedCell\) \{[\s\S]{0,400}setPendingCellSelect\(\{[^}]*seenCell: cellSignature\(latest, idx, rowColor\)/);
  });
  it("only the newest material load may set state (an older overlapping load can't overwrite it)", () => {
    assert.match(wo, /const seq = \+\+bomLoadSeq\.current;/);
    assert.match(wo, /if \(seq !== bomLoadSeq\.current\) return; \/\/ superseded by a newer load\s*setBomLinesByType\(linesByType\);/);
  });
  it("C/S Details reloads when the Work Order's workspace tab becomes active again", () => {
    assert.match(wo, /if \(isActiveWorkspaceTab && !wasActiveTab\.current && woId\) loadBomMaterialGroups\(woId\);/);
  });
  it("automatic mapping: shown as pending while editing (never in view mode), saved by the Work Order's Save, counted as unsaved", () => {
    assert.match(wo, /readOnly \|\| !productionColorsNow\.length \? \[\] : proposalsByType\(effectiveLinesByType, productionColorsNow\)/);
    assert.match(wo, /const \{ mapped, created \} = await applyMatchingColoursOnSave\(id!, productionColors, remapFromSaved\);/);
    assert.match(wo, /if \(readOnly \|\| !productionColors\.length\) return done;/);
    // Missing Style Card Colorways become rows only on Refresh and Save (never on load) — appended, existing rows kept.
    assert.match(wo, /const rowsToSave = await withMissingColorwayRows\(qtyRows\);/);
    assert.match(wo, /upsertItemVariants\(primId, buildVariantRows\(rowsToSave\.rows\)\)/);
    assert.match(wo, /setQtyRows\(\(prev\) => colorwayRowsFor\(card, prev\)\.rows\);/);
    assert.match(wo, /\|\| pendingAutoMappings\.length > 0 \|\| styleRowsDirty\);/);
    assert.match(wo, /data-pending-mapping="true"/);
  });
  it("Select asks before adding to a cell that already holds another colour; nothing is removed", () => {
    assert.match(wo, /otherMappingsInCell\(loaded, group\.indexes, rowColor, colorCardId\)/);
    assert.match(wo, /if \(!others\.length\) return saveCellMapping\(group, rowColor, colorCardId\);\s*[\s\S]{0,300}setPendingCellSelect\(/);
    assert.match(wo, /Add as another mapping/);
  });
  it("automatic mapping is limited to Fabric and Trim", () => {
    assert.match(wo, /const autoMappingSources = \(linesByType: typeof bomLinesByType\) =>\s*MATCHING_COLOUR_LINE_TYPES\s*\.filter/);
    assert.match(wo, /for \(const lineType of MATCHING_COLOUR_LINE_TYPES\) \{/);
  });
  it("stale banner says Calculate and Save both replace saved records; nothing runs automatically", () => {
    assert.match(req, /Calculate and Save both replace every saved record/);
    assert.match(req, /Nothing is replaced until you choose one of these/);
  });
  it("Cutting screen flags Not mapped and offers no new entry for those colours", () => {
    assert.match(cut, /data-testid="cutting-not-mapped"/);
    assert.match(cut, /const entryColors = \(view\?\.colors \?\? \[\]\)\.filter\(\(c\) => !notMappedColors\.includes\(c\)\)/);
    assert.match(cut, /colorChoice\(newEntryColor, setNewEntryColor, "Color for new entry\.\.\.", entryColors\)/);
    assert.match(cut, /disabled=\{addingEntry \|\| \(isOrder \? !newEntryColor \|\| !entryColors\.includes\(newEntryColor\) : !entryColors\.length\)\}/);
  });
});

// ── Saved Requirements (MA_Requirement): stale records, Save, Delete — through the REAL service methods
// (save, getSavedRequirements, getTotalRequirements, getRequirementDetail, deleteRequirement). Prisma is an
// in-memory MA_Requirement table answering exactly the SQL those methods issue; the live requirement lines
// come from the real scope rule above, converted to KG (÷1000) and rounded to 4 dp per line.
describe("Saved Requirements for W/O-000211 (fabric): stale records are shown, never rewritten", () => {
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const keyOf = (l) => R.requirementGroupKey.call(null, l);
  const liveLinesFor = (mapping) => async () => (await requirementsOf(ownLines(mapping))).map((r) => ({
    id: `${r.id}::line`, inventoryId: r.inventoryId, variant1: r.variant1, variant2: r.productionColor, garmentColor: r.productionColor,
    colorCardId: r.colorCardId, quantity: r4(r.requirement / 1000),
  }));
  const textOf = (q) => (q.strings ? q.strings.join("?") : String(q.sql ?? q));
  const makeService = (table, mapping) => {
    let nextId = 900;
    const active = () => table.filter((t) => !t.deleted && t.type === 1);
    const prisma = {
      $queryRaw: async (q) => {
        const sql = textOf(q);
        if (sql.includes("pg_attribute")) return [];
        if (sql.includes("SELECT 1 FROM")) return [{ ok: 1 }];
        if (sql.includes('SELECT "RecId" as id FROM "MA_WorkOrderItem"')) return [{ id: 1 }];
        if (sql.includes('req."RequirementGroup"')) return active().map((t) => ({ id: t.id, requirementGroup: t.group, inventoryId: t.inventoryId, colorCardId: t.colorCardId, quantity: t.quantity }));
        if (sql.includes('"RequirementGroup" as "requirementGroup"')) return active().map((t) => ({ id: t.id, inventoryId: t.inventoryId, colorCardId: t.colorCardId, quantity: t.quantity, requirementGroup: t.group }));
        if (sql.includes('SELECT * FROM "MA_Requirement"')) return active().filter((t) => t.id === Number(q.values[0]));
        return [];
      },
      $executeRaw: async (q) => {
        const sql = textOf(q);
        if (sql.includes('INSERT INTO "MA_Requirement"')) {
          const [type, , inventoryId, quantity, colorCardId, group] = q.values;
          table.push({ id: nextId++, type, inventoryId, quantity, colorCardId, group, deleted: false });
          return 1;
        }
        if (sql.includes('SET "IsDeleted" = 1') && sql.includes('WHERE "RecId"')) {
          const target = active().filter((t) => t.id === Number(q.values[1]));
          target.forEach((t) => { t.deleted = true; });
          return target.length;
        }
        if (sql.includes('SET "IsDeleted" = 1')) { const all = active(); all.forEach((t) => { t.deleted = true; }); return all.length; }
        throw new Error(`unexpected SQL: ${sql}`);
      },
    };
    const svc = Object.create(R);
    Object.assign(svc, {
      prisma,
      workOrderSvc: { get: async () => ({ workOrderNo: "W/O-000211" }) },
      audit: { recordSafe: async () => {} },
      assertMutationAllowed: async () => {},
      getRequirementRows: liveLinesFor(mapping),
      resolveInventoryNames: async () => new Map([[24, { code: "FABRIC-00007", name: "Fabric 7" }], [22, { code: "FABRIC-00006", name: "Fabric 6" }]]),
      resolveColorCards: async () => new Map(),
      resolveRequirementUnits: async () => ({ units: new Map([[24, { id: 3, code: "KG", name: "Kilogram", unitItemId: 7 }]]) }),
      resolveConsumptionUnitFactors: async () => new Map(),
    });
    return svc;
  };
  const inCompany = (fn) => runAsLegacyCompany({ companyId: "c", legacyCompanyId: 1, workplaceId: 1 }, fn);
  const byItem = (rows) => Object.fromEntries([24, 22].map((inv) => [inv, r4(rows.filter((r) => Number(r.inventoryId) === inv).reduce((s, r) => s + Number(r.quantity), 0))]));

  // The 8 fabric records saved for W/O-000211 (RecIds 453–460), exactly as in the database: F1's four
  // colours and F2's four, each under the Production Color the old position-based rule gave it.
  const savedSnapshot = () => {
    const rows = [];
    const add = (inventoryId, colorCardId, v1, v2, quantity, id) => rows.push({ id, type: 1, inventoryId, colorCardId, quantity, deleted: false,
      group: keyOf({ inventoryId, colorCardId, variant1: v1, variant2: v2 }).slice(0, 100) });
    [["dark-denim", DD, 16.3237], ["deep-lichen", DLG, 30.2747], ["navy", NB, 55.4245], ["oxford-tan", OT, 16.1339]].forEach(([c, v2, q], i) => add(24, c, "F1", v2, q, 453 + i));
    [["total-eclipse", DD, 47.3316], ["snow-white", DLG, 87.7837], ["june-bug", NB, 160.7075], ["pta", OT, 46.7813]].forEach(([c, v2, q], i) => add(22, c, "F2", v2, q, 457 + i));
    return rows;
  };
  // The same Production Colors, now chosen explicitly by the user.
  const SNAPSHOT_MAPPING = { L0: DD, L1: DLG, L2: NB, L3: OT, L6: DD, L7: DLG, L8: NB, L9: OT };

  it("nothing mapped yet: all 8 saved records are shown as stale, exactly as saved (nothing rewritten)", async () => {
    const table = savedSnapshot();
    const before = JSON.stringify(table);
    const rows = await inCompany(() => makeService(table, {}).getSavedRequirements(238, "fabric"));
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r.isSaved && r.isStale && r.lineId === null));
    assert.deepEqual(rows.map((r) => [r.id, r.savedRecordId, r.quantity]), savedSnapshot().map((t) => [t.id, t.id, t.quantity]));
    assert.deepEqual([rows[0].inventoryCode, rows[0].variant1, rows[0].variant2, rows[0].requirementUnit.code], ["FABRIC-00007", "f1", "dark denim", "KG"]);
    assert.equal(JSON.stringify(table), before, "reading never changes a saved record");
  });
  it("Requirement Detail prints the saved records, each flagged stale (staleCount 8)", async () => {
    const detail = await inCompany(() => makeService(savedSnapshot(), {}).getRequirementDetail(238, "fabric"));
    assert.equal(detail.source, "saved");
    assert.equal(detail.staleCount, 8);
    assert.ok(detail.rows.every((r) => r.stale));
    assert.deepEqual(byItem(detail.rows), { 24: 118.1568, 22: 342.6041 }, "460.7609 in all — the saved figure, unchanged");
  });
  it("Delete on a stale record deletes that record only", async () => {
    const table = savedSnapshot();
    const svc = makeService(table, {});
    const rows = await inCompany(() => svc.getSavedRequirements(238, "fabric"));
    await inCompany(() => svc.deleteRequirement(238, "fabric", savedRecordIdOf(rows[7]), "1"));
    assert.deepEqual(table.filter((t) => t.deleted).map((t) => t.id), [460]);
    assert.equal((await inCompany(() => svc.getSavedRequirements(238, "fabric"))).length, 7);
  });
  it("mapped explicitly to the same colours: all 8 match again, nothing stale; F1's 5th colour and F3 add nothing", async () => {
    const rows = await inCompany(() => makeService(savedSnapshot(), SNAPSHOT_MAPPING).getSavedRequirements(238, "fabric"));
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r.isSaved && !r.isStale));
    assert.deepEqual(rows.map((r) => r.savedRecordId), [453, 454, 455, 456, 457, 458, 459, 460]);
    const detail = await inCompany(() => makeService(savedSnapshot(), SNAPSHOT_MAPPING).getRequirementDetail(238, "fabric"));
    assert.equal(detail.staleCount, 0);
  });
  it("an explicit Save replaces stale records with the current calculation (soft delete, no duplicates)", async () => {
    const table = savedSnapshot();
    const svc = makeService(table, { L0: DD, L6: DD });
    const totals = await inCompany(() => svc.save(238, "fabric", 1, "1"));
    const live = table.filter((t) => !t.deleted);
    assert.equal(table.filter((t) => t.deleted).length, 8, "the 8 previous records are soft-deleted, not removed");
    assert.deepEqual(live.map((t) => [t.inventoryId, t.colorCardId, t.quantity]), [[24, "dark-denim", 16.3237], [22, "total-eclipse", 47.3316]]);
    assert.deepEqual(Object.fromEntries(totals.map((t) => [t.inventoryId, r4(t.quantity)])), { 24: 16.3237, 22: 47.3316 }, "Total Requirements");
    const rows = await inCompany(() => svc.getSavedRequirements(238, "fabric"));
    assert.ok(rows.every((r) => r.isSaved && !r.isStale));
  });
  it("a suffixed UI id is never sent as a record id: Delete uses the bare RecId only", () => {
    assert.equal(savedRecordIdOf({ id: "905::L5::line", savedRecordId: 905 }), 905);
    assert.equal(savedRecordIdOf({ id: "905::L5::line" }), 905, "older payload without savedRecordId: the part before ::");
    assert.equal(savedRecordIdOf({ id: "L5::line" }), null, "an unsaved live line has no record");
  });
});

// ── W/O-000217 / SC-2026-8605 (2026-11-26): ONE garment colour, several material shades ──────────
// Style Card Fabric BOM: FABRIC-00003 · F1 · DARK DENIM; FABRIC-00003 · F2 with two Choose Colors
// (NAVY BLUE, OXFORD TAN 15-1306 TCX) — stored as one line per colour, each with the row's Quantity.
// The Work Order has ONE Production Color, DARK DENIM. User decisions: that one row takes every colour;
// the row's Quantity is the consumption of EACH colour (charged once per line).
describe("ONE Production Color takes every material colour — W/O-000217 / SC-2026-8605", () => {
  const nameOf = (id) => ({ dd: "DARK DENIM", navy: "NAVY BLUE TCX 041621", ot: "OXFORD TAN 15-1306 TCX" })[id];
  const line = (id, variant1, colorCardId, quantity, variant2 = null) => ({ id, inventoryId: 13, variant1, colorCardId, variant2, quantity, wastage: 0, unitId: 10 });
  // After Refresh Style Card added F2's two lines (unmapped) next to the saved F1 · DARK DENIM → DARK DENIM.
  const own = () => [line("A", "F1", "dd", 1.2, DD), line("B", "F2", "navy", 0.8), line("C", "F2", "ot", 0.8)];
  const mfg = { byColor: new Map([["dark denim", 100]]), colorLabels: new Map([["dark denim", DD]]), total: 100 };

  it("F2's NAVY BLUE and OXFORD TAN both go to the DARK DENIM row (each keeps its own Material Color); F1 untouched; no extra row", () => {
    const p = MAP.positionalColourProposals(own(), "fabric", [DD], nameOf);
    assert.deepEqual(p.map((x) => [x.index, x.colorCardId, x.productionColor]), [[1, "navy", DD], [2, "ot", DD]]);
    const saved = MAP.applyMatchingColourProposals(own(), p);
    assert.deepEqual(saved.map((l) => [l.variant1, l.colorCardId, l.variant2]), [["F1", "dd", DD], ["F2", "navy", DD], ["F2", "ot", DD]]);
    assert.deepEqual(MAP.productionRowsToAdd(own(), [DD], (id) => nameOf(id)), [], "no NAVY BLUE / OXFORD TAN production row");
    assert.deepEqual(MAP.unplacedColours(saved, "fabric", [DD]), []);
    assert.deepEqual(MAP.positionalColourProposals(saved, "fabric", [DD], nameOf), [], "repeating proposes nothing");
  });

  it("Requirements (the real per-line step): F1 and BOTH F2 shades are charged for DARK DENIM, each once with its own consumption — nothing else, nothing invented", async () => {
    const saved = MAP.applyMatchingColourProposals(own(), MAP.positionalColourProposals(own(), "fabric", [DD], nameOf));
    const req = await requirementsOf(saved, mfg);
    assert.deepEqual(req.map((r) => [r.variant1, r.colorCardId, r.productionColor, r.pieces, r.requirement]), [
      ["F1", "dd", DD, 100, 120], ["F2", "navy", DD, 100, 80], ["F2", "ot", DD, 100, 80],
    ]);
    // Before mapping, the two unmapped coloured F2 lines produce NO requirement (never broadcast, never the whole order).
    const before = await requirementsOf(own(), mfg);
    assert.deepEqual(before.map((r) => [r.variant1, r.colorCardId]), [["F1", "dd"]]);
  });

  it("× on one sub-row clears ONE assignment: OXFORD TAN only (NAVY BLUE and F1 stay mapped); Requirements then charge F1 and NAVY BLUE only", async () => {
    const saved = MAP.applyMatchingColourProposals(own(), MAP.positionalColourProposals(own(), "fabric", [DD], nameOf));
    const f2 = MAP.materialIndexes(saved, "fabric", "fabric:variant:f2");
    const cleared = MAP.clearCellColourMapping(saved, f2, DD, "ot");
    assert.deepEqual(cleared.map((l) => [l.variant1, l.colorCardId, l.variant2 || ""]), [["F1", "dd", DD], ["F2", "navy", DD], ["F2", "ot", ""]]);
    assert.deepEqual(cleared.length, saved.length, "no line removed or added");
    const other = MAP.clearCellColourMapping(saved, f2, DD, "navy");
    assert.deepEqual(other.map((l) => l.variant2 || ""), [DD, "", DD], "the other way round: only NAVY BLUE");
    assert.deepEqual(MAP.clearCellColourMapping(saved, f2, "BLACK", "ot").map((l) => l.variant2), [DD, DD, DD], "another Production Color's cell: nothing changes");
    const req = await requirementsOf(cleared, mfg);
    assert.deepEqual(req.map((r) => [r.variant1, r.colorCardId, r.requirement]), [["F1", "dd", 120], ["F2", "navy", 80]]);
  });

  it("two Production Colors: not blindly mapped — F2's colours go by position (NAVY BLUE → row 1, OXFORD TAN → row 2); F1's single colour only to row 1", () => {
    const p = MAP.positionalColourProposals([line("A", "F1", "dd", 1.2), line("B", "F2", "navy", 0.8), line("C", "F2", "ot", 0.8)], "fabric", [DD, "BLACK"], nameOf);
    assert.deepEqual(p.map((x) => [x.variant1 ?? x.materialKey.slice(-2), x.colorCardId, x.productionColor]), [["f1", "dd", DD], ["f2", "navy", DD], ["f2", "ot", "BLACK"]]);
  });
});
