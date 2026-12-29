import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { assertOwnedRow, assertSameCompany, currentLegacyCompany } from './legacy-company-scope';
import { companyBranchIds } from '../plm/plm-card-scope';
import { sanitizeRawRow } from './raw-row.util';
import { getColumnTypeMap, buildDbValueCoercer } from './legacy-db-types.util';
import { WorkOrderService } from './work-order.service';
import { FabricYarnRecipeService } from './fabric-yarn-recipe.service';
import { assertNonNegative } from './numeric-guards.util';
import { toBaseAmount, applyUnitFactor } from './unit-conversion.util';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { WORK_ORDER_SCREEN_KEY, calculatedBomConsumption } from './work-order.service';
import { normalizeSizeQuantities, readSizeQuantities, takesSizes, type SizeQuantity } from './bom-size-quantities.util';
import { userGrants } from '../../common/security/user-permissions';

// Fabric/Trim/Yarn Requirements — NOT a new entity. Reuses the exact same Work Order BOM data
// (MA_Recipe/MA_RecipeItem, already served by WorkOrderService.listBom) as its Requirements
// grid source for both Fabric and Trim (MA_RecipeItem already natively distinguishes them via
// RecipeType — see work-order.service.ts's own RECIPE_TYPE_BY_LINE_TYPE), and the exact same
// Fabric Card Yarn Recipe (FabricYarnRecipeLine, already served by FabricYarnRecipeService — the
// same one bom-tab.tsx's own Yarn Recipe Detail dialog uses) to explode Fabric rows into Yarn
// rows, so this file introduces zero new BOM/recipe logic for any of the three.
//
// `MA_Requirement` (RequirementType, WorkOrderItemId, InventoryId, Variant1, Variant2, ProcessId,
// Quantity, wastage breakdown columns, RecipeItemNo — confirmed via information_schema) is a
// real, pre-existing legacy table already in this migrated schema, but has ZERO rows and is
// touched by NO other code anywhere in this codebase (confirmed via a whole-repo grep) — it is
// the correct persistence target for Calculate/Save below, not a new table. Since it has never
// held data, there is no existing RequirementType convention to reverse-engineer; the 1/2/3
// values below are a new, explicit convention this file introduces (documented, not inferred),
// matching the same 1-based-per-lineType style work-order.service.ts's own
// RECIPE_TYPE_BY_LINE_TYPE uses. Trim added as 3 (not 2, to avoid disturbing the already-shipped
// Yarn=2 meaning) rather than reassigning existing values. Ornament added as 4 (2026-12-23,
// user-confirmed: calculated like Trim — one row per line against the whole Will-Be-Cut).
export const REQUIREMENT_TYPE = { fabric: 1, yarn: 2, trim: 3, ornament: 4 } as const;
export type RequirementTab = keyof typeof REQUIREMENT_TYPE;
// The Requirements-grid tabs that map directly onto an existing Work Order BOM lineType (see
// work-order.service.ts's own BomLineType/RECIPE_TYPE_BY_LINE_TYPE) — i.e. everything except
// "yarn", which instead explodes Fabric rows through their own Yarn Recipe (see
// getYarnRequirements below).
type DirectBomTab = Extract<RequirementTab, 'fabric' | 'trim' | 'ornament'>;
// Trim and Ornament: no Production Color dependence — one row per line against the whole order.
const isWholeOrderTab = (t: string) => t === 'trim' || t === 'ornament';
const TAB_LABEL: Record<RequirementTab, string> = { fabric: 'Fabric', yarn: 'Yarn', trim: 'Trim', ornament: 'Ornament' };

const REQUIREMENT_TABLE = 'MA_Requirement';

// Matches work-orders/page.tsx's own COLOR_SIZE_SEP exactly — the existing client-side convention
// that already encodes Manufacturing Quantities' Color+Size into MA_WorkOrderItemVariant.Explanation
// (documented in work-order.service.ts's own ITEM_VARIANT_COLUMNS comment: "client-side convention
// only, no schema change"). This is the first backend reader of that convention; do not diverge
// from this separator without updating the frontend's own constant.
const COLOR_SIZE_SEP = '‖';
// Manual requirement rows (user decisions 2026-12-29): a requirement added by hand on the Requirements screen, on any tab.
// Marked by RequirementGroup = 'manual:<uuid>'; Calculate / Save never touch them (they only replace calculated rows);
// optional per-size direct quantities in "SizeQuantities" (migration 20261229100000), the row's Quantity = their sum.
// Quantity is in the item's Requirement Calculation unit, else its Base Unit — the unit the grid shows.
const MANUAL_GROUP = 'manual:';
const isManualGroup = (g: unknown) => typeof g === 'string' && g.startsWith(MANUAL_GROUP);
const NOT_MANUAL = Prisma.sql`COALESCE("RequirementGroup", '') NOT LIKE 'manual:%'`;
// One "Select Size" scope (sizeScope): pieces charged, raw requirement, average consumption, per-size detail.
type SizeBreakdown = { size: string; quantity: number; consumption: number; willBeCut: number; onWorkOrder: boolean };
type SizedScope = { quantity: number; matchedColor: string | null; raw: number; consumption: number; sizes: SizeBreakdown[] };

@Injectable()
export class FabricYarnRequirementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workOrderSvc: WorkOrderService,
    private readonly yarnRecipeSvc: FabricYarnRecipeService,
    private readonly audit: AuditService,
  ) {}

  // Extra Cutting % -> Will Be Cut — MA_WorkOrder.Quantity2 ("Cutting Extra" on the header Detail
  // tab, work-orders/page.tsx) is the Work Order's own saved Extra Cutting percentage; each
  // Manufacturing Quantity row's ORIGINAL size quantity is rounded UP independently per the task's
  // exact formula (WillBeCut = Math.ceil(OriginalSizeQuantity * (1 + ExtraCuttingPercent / 100))) —
  // never total-then-round, so summing rounded per-size values never equals rounding the sum. A
  // Work Order with no Extra Cutting set (the pre-existing default, 0) rounds every integer
  // quantity up to itself, so every Work Order created before this fix keeps its exact prior
  // requirement figures unchanged.
  // Math.max(0, ...) is a defensive floor, not the primary guard — Manufacturing Quantity and
  // Extra Cutting % are already rejected as negative at the write path (work-order.service.ts's
  // upsertItemVariants/assertHeaderQuantitiesNonNegative), so this only protects against
  // pre-existing legacy data. Will Be Cut must never surface as a negative quantity (the
  // screenshot's -1 case) regardless of how a negative value got into either input.
  private willBeCutQty(originalQty: number, extraCuttingPercent: number): number {
    return Math.max(0, Math.ceil(originalQty * (1 + extraCuttingPercent / 100)));
  }

  // ── Manufacturing Quantity totals — the Order/Production quantity side of "Required Material =
  // Applicable Production Quantity x BOM Item's Consumption". Reads the Work Order's own existing
  // Manufacturing Quantities grid (MA_WorkOrderItemVariant, entered on the Work Order's "C/S
  // Details" tab — work-order.service.ts's listItems/listItemVariants, unchanged), decoded and
  // summed per Color (case-insensitive) and overall. This was previously never read by this
  // service at all (see the module's own historical comment above) — this is the missing link the
  // task asks for, not a redefinition of how Manufacturing Quantities are entered or stored.
  // Scoped to the Work Order's own "primary" Style Info line (listItems(...)[0]), the exact same
  // convention both the Manufacturing Quantities grid itself (work-orders/page.tsx's own `primId`)
  // and this service's own save() (its `ORDER BY "ItemOrderNo","RecId" LIMIT 1`) already use.
  //
  // Each row here is already one real Color+Size combination (work-orders/page.tsx saves one
  // MA_WorkOrderItemVariant per Color x Size cell — see ITEM_VARIANT_COLUMNS's own comment), so
  // applying willBeCutQty() per row here IS applying it per size independently, exactly as
  // required — total/byColor are sums of already-rounded per-size values, never a rounded sum.
  // bySize / sizeLabels: the same Will-Be-Cut summed per Size (case-insensitive, in first-seen
  // order); byColorSize per "colour‖size" — what a "Select Size" BOM line is charged against
  // (sizeScope: the whole order per size, or one Production Color's own sizes).
  private async getManufacturingQuantityTotals(workOrderId: number): Promise<{ byColor: Map<string, number>; colorLabels: Map<string, string>; bySize: Map<string, number>; sizeLabels: Map<string, string>; byColorSize: Map<string, number>; total: number; hasAny: boolean; extraCuttingPercent: number }> {
    const [items, headerRows] = await Promise.all([
      this.workOrderSvc.listItems(workOrderId),
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "Quantity2" as "quantity2" FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} AND "IsDeleted" = 0`),
    ]);
    const extraCuttingPercent = Number(headerRows[0]?.quantity2) || 0;
    const primaryItemId = items[0]?.id;
    const byColor = new Map<string, number>();
    // Original-casing display text per lowercased color key (e.g. "CRIMSON" for "crimson") — kept
    // separate from `byColor`'s own lowercased keys (needed for case-insensitive matching) so a
    // common-material expansion (resolveApplicableQuantityScopes) can label each generated row with
    // the color exactly as the user typed it on Manufacturing Quantities, not a lowercased copy.
    const colorLabels = new Map<string, string>();
    const bySize = new Map<string, number>();
    const sizeLabels = new Map<string, string>();
    const byColorSize = new Map<string, number>();
    let total = 0;
    if (primaryItemId == null) return { byColor, colorLabels, bySize, sizeLabels, byColorSize, total, hasAny: false, extraCuttingPercent };
    const variants = await this.workOrderSvc.listItemVariants(primaryItemId);
    for (const v of variants) {
      const originalQty = Number(v.quantity) || 0;
      const qty = this.willBeCutQty(originalQty, extraCuttingPercent);
      total += qty;
      const [colorRaw, sizeRaw = ''] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      const colorTrimmed = colorRaw.trim();
      const color = colorTrimmed.toLowerCase();
      if (color) {
        byColor.set(color, (byColor.get(color) || 0) + qty);
        if (!colorLabels.has(color)) colorLabels.set(color, colorTrimmed);
      }
      const sizeTrimmed = sizeRaw.trim();
      const size = sizeTrimmed.toLowerCase();
      if (size) {
        bySize.set(size, (bySize.get(size) || 0) + qty);
        if (!sizeLabels.has(size)) sizeLabels.set(size, sizeTrimmed);
        const cs = `${color}${COLOR_SIZE_SEP}${size}`;
        byColorSize.set(cs, (byColorSize.get(cs) || 0) + qty);
      }
    }
    return { byColor, colorLabels, bySize, sizeLabels, byColorSize, total, hasAny: variants.length > 0, extraCuttingPercent };
  }

  // ── Color-Wise Requirement Calculation — explicit Production Color mapping only ─────────────
  // Which production quantity scope(s) one BOM line is charged against. The Production Color
  // mapping is `Variant2` (MA_RecipeItem's second variant column — never Variant1, which is the
  // line's own Material Variant/Type, e.g. "Fleece"), set only by an explicit user choice: C/S
  // Details, the Work Order BOM tab, or the confirmed "Map matching colours" action. Nothing ever
  // derives it — not by position, colour count, or by comparing a Material Color's name.
  //
  // - Variant-2 matches one of this Work Order's Manufacturing Quantity colors (case-insensitive,
  //   trimmed) -> exactly ONE scope: that color's own Will-Be-Cut quantity. A color-specific line
  //   never expands into other colors.
  // - Variant-2 set but matching no Manufacturing Quantity color (an INVALID mapping) -> no scope:
  //   no requirement (buildMappingWarnings says so). Never the Work Order's total.
  // - No Variant-2 but a Material Color (colorCardId) -> UNMAPPED: no scope, no requirement
  //   (buildMappingWarnings says so). Never broadcast to every color, never the whole order.
  // - Neither (a no-colour material, e.g. thread with no color selection) -> the common rule,
  //   unchanged: one scope PER Production Color entered on this Work Order (each with its own
  //   Will-Be-Cut quantity and label), or one scope against the Work Order's raw total when no
  //   Production Color is entered at all (0 when nothing is entered).
  //
  // Called by getMaterialRequirements (Fabric/Trim) and getYarnRequirements (per Fabric BOM line,
  // BEFORE exploding through the Yarn Recipe) — the ONE place this resolution happens, so Fabric,
  // Trim, Yarn and Planning can never disagree.
  private resolveApplicableQuantityScopes(
    productionColor: string | null | undefined,
    materialColorCardId: string | null | undefined,
    mfgQty: { byColor: Map<string, number>; colorLabels: Map<string, string>; total: number },
  ): { quantity: number; matchedColor: string | null }[] {
    const mapped = String(productionColor || '').trim();
    if (mapped) {
      const key = mapped.toLowerCase();
      return mfgQty.byColor.has(key) ? [{ quantity: mfgQty.byColor.get(key)!, matchedColor: mapped }] : [];
    }
    if (materialColorCardId) return [];
    if (mfgQty.byColor.size > 0) {
      return Array.from(mfgQty.byColor.entries()).map(([colorKey, quantity]) => ({
        quantity,
        matchedColor: mfgQty.colorLabels.get(colorKey) ?? colorKey,
      }));
    }
    return [{ quantity: mfgQty.total, matchedColor: null }];
  }

  // Public summary for the Requirement Planning screen's own "Production Quantities" readout —
  // same totals resolveApplicableQuantity's callers already compute, just reshaped for display
  // (Map -> array) instead of a second query.
  async getManufacturingQuantitySummary(workOrderId: number) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const { byColor, bySize, sizeLabels, total, hasAny, extraCuttingPercent } = await this.getManufacturingQuantityTotals(workOrderId);
    return {
      hasAny,
      total,
      byColor: Array.from(byColor.entries()).map(([color, quantity]) => ({ color, quantity })),
      // The Work Order's sizes (as entered) with their Will-Be-Cut — the Trim BOM "Select Size" list.
      bySize: Array.from(bySize.entries()).map(([key, quantity]) => ({ size: sizeLabels.get(key) ?? key, quantity })),
      // Both already reflect Will Be Cut (Extra Cutting % applied + rounded up per size) — see
      // getManufacturingQuantityTotals/willBeCutQty — not the raw entered Manufacturing Quantity.
      extraCuttingPercent,
    };
  }

  // Resolves InventoryId -> real Inventory Code/Name via IM_Item, batched (one query for every
  // distinct id a page of rows references) rather than N+1 — the same "InventoryId is a plain
  // IM_Item reference, resolved live" convention every other Fabric/Trim/Yarn Card lookup in this
  // app already follows (see work-order.service.ts's own comments on InventoryId).
  private async resolveInventoryNames(ids: (number | null | undefined)[]): Promise<Map<number, { code: string; name: string }>> {
    const distinct = Array.from(new Set(ids.filter((id): id is number => id != null)));
    if (!distinct.length) return new Map();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "InventoryCode" as code, "InventoryName" as name
      FROM "IM_Item" WHERE "RecId" IN (${Prisma.join(distinct)})
    `);
    return new Map(sanitizeRawRow(rows).map((r: any) => [r.id, { code: r.code, name: r.name }]));
  }

  // Material Color (bom-tab.tsx's "Choose Color" cell -> ColorCard, the same master/relation the
  // 20260909130000 migration bound StyleBomLine/SampleBomLine/MA_RecipeItem to) resolved for a
  // batch of BOM lines' colorCardId — the Multi-Color BOM feature's "which physical color this
  // material line is" identity, kept deliberately separate from `variant2`/`matchedColor` below
  // (the PRODUCTION color a line applies to, per the Manufacturing Quantities color breakdown) AND
  // from `variant1` (the line's own Material Variant/Type, e.g. "Fleece" — never a color).
  private async resolveColorCards(ids: (string | null | undefined)[]): Promise<Map<string, { code: string; name: string }>> {
    const distinct = Array.from(new Set(ids.filter((id): id is string => !!id)));
    if (!distinct.length) return new Map();
    const rows = await this.prisma.colorCard.findMany({ where: { id: { in: distinct } }, select: { id: true, code: true, name: true } });
    return new Map(rows.map((r) => [r.id, { code: r.code, name: r.name }]));
  }

  // ── Requirement Calculation Unit ────────────────────────────────────────────────────────────
  // An Inventory Item's Unit tab (Fabric/Trim/Yarn Card — "unit" satellite tab, backed by the
  // real, pre-existing IM_ItemUnitItemSize table) can carry several units at once (e.g. KG, GRM,
  // BAG), each independently a real row. That same table already carries a real, pre-existing
  // "UseForRecipe" column — surfaced in the Unit tab's own UI as the "Requirement Calculation"
  // switch (see unit-item-detail-grid.tsx) — which is the ONLY existing mechanism in this schema
  // that identifies which ONE of an item's units the Requirements Engine should use. This is NOT
  // an invented rule: confirmed via pg_catalog that this column already exists and is already
  // wired into the Unit tab's own save path (yarn-card-satellites.service.ts's SATELLITES.unit
  // config), just never previously read by anything. Deliberately NOT "first unit" / not
  // IsMainUnit ("Base Unit" — a completely different, already-established concept used for unit
  // *conversion*, not recipe/requirement calculation) / not any hardcoded code like "KG" — none
  // of those are what this flag means, and assuming so would silently mislabel a correctly
  // computed quantity for any item whose real Base Unit differs from its real Requirement
  // Calculation Unit.
  //
  // IM_ItemUnitItemSize itself stores no Code/Name of its own — only a UnitItemId reference back
  // to the Unit Set template row (MD_UnitSetItem) it was copied from (confirmed via schema
  // inspection: SATELLITES.unit's own column list has no UnitCode/UnitName) — so resolving a
  // real, displayable Code/Name requires this join.
  //
  // Resolution, per item: among this item's own In-Use (InUse=1), non-deleted units, the one(s)
  // flagged UseForRecipe=1. Exactly one -> that's the resolved unit. Zero -> `unresolvedIds`
  // (this item's real Unit configuration simply hasn't had this flag set on anything yet — a real
  // data-completeness gap, confirmed empirically: as of this feature, every existing Item in this
  // database has zero units flagged, see the final report's own note).
  //
  // More than one flagged -> `ambiguousIds`, and `units` gets NOTHING for that item — never a
  // silent pick. The Item Unit save path itself now enforces exactly-zero-or-one
  // (yarn-card-satellites.service.ts's own assertSingleRequirementUnit, unit-set.service.ts's own
  // copy) BEFORE any write commits, so this case should be unreachable for any configuration saved
  // through this app from here on; it is kept as an explicit, honest "don't guess" backstop only
  // for legacy/bad data that predates that guard (or bypassed it via a direct DB write) — an
  // earlier version of this method picked the lowest-RecId unit deterministically in this case,
  // which is exactly the silent-fallback behavior this update removes: better to show `null`
  // Requirement Unit with a loud warning than to quietly compute a real quantity against a unit
  // nobody actually confirmed. Both `unresolvedIds`/`ambiguousIds` flow into getMappingWarnings
  // (see buildUnitWarnings) as non-fatal, surfaced warnings — never blocking Calculate/Save,
  // matching this file's own established color-mapping-warning precedent (buildMappingWarnings)
  // for exactly this kind of "real but actionable gap".
  // unitFactor/unitDivisor — this exact resolved row's OWN conversion pair (relative to the item's
  // Base Unit, IsMainUnit=1 — the same "Base Unit + Unit Conversion" convention
  // unit-conversion.util.ts already documents), additive alongside id/code/name. Lets
  // getMaterialRequirements/getYarnRequirements convert the FINAL Requirement quantity into this
  // unit (via that file's own applyUnitFactor) without a second query — this row was already the
  // one being joined to find WHICH unit is flagged "Requirement Calculation" in the first place.
  // `unitItemId` (additive) — the real MD_UnitSetItem.RecId (u."UnitItemId", the same value the
  // JOIN below already matches msi."RecId" against) — deliberately NOT the same value as `id`
  // (IM_ItemUnitItemSize.RecId, this ITEM's own per-unit configuration row). Every existing
  // consumer of this method only ever reads id/code/name/unitFactor/unitDivisor, so adding this
  // one field changes nothing about current behavior; it exists so a caller that needs to set a
  // real transaction LINE's own "Unit" field (Purchase Order/Inventory Receipt line grids, both
  // of which validate/persist UnitId against MD_UnitSetItem.RecId — confirmed via
  // legacy-master-lookup.service.ts's own `listItemUnits`, the exact resolver those two grids'
  // own Unit dropdowns already call) has the correct id to use, instead of the wrong one
  // (IM_ItemUnitItemSize.RecId is a different table entirely and would silently corrupt the
  // line's Unit if used here).
  private async resolveRequirementUnits(inventoryIds: (number | null | undefined)[]): Promise<{
    units: Map<number, { id: number; code: string; name: string; unitFactor: number; unitDivisor: number; unitItemId: number }>;
    unresolvedIds: Set<number>;
    ambiguousIds: Set<number>;
  }> {
    const distinct = Array.from(new Set(inventoryIds.filter((id): id is number => id != null)));
    const units = new Map<number, { id: number; code: string; name: string; unitFactor: number; unitDivisor: number; unitItemId: number }>();
    const ambiguousIds = new Set<number>();
    if (distinct.length) {
      const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT u."InventoryId" as "inventoryId", u."RecId" as id, msi."UnitCode" as code, msi."UnitName" as name,
          u."UnitFactor" as "unitFactor", u."UnitDivisor" as "unitDivisor", u."UnitItemId" as "unitItemId"
        FROM "IM_ItemUnitItemSize" u
        JOIN "MD_UnitSetItem" msi ON msi."RecId" = u."UnitItemId"
        WHERE u."InventoryId" IN (${Prisma.join(distinct)})
          AND u."IsDeleted" = 0 AND u."InUse" = 1 AND u."UseForRecipe" = 1
        ORDER BY u."InventoryId", u."RecId"
      `);
      const byItem = new Map<number, { id: number; code: string; name: string; unitFactor: number; unitDivisor: number; unitItemId: number }[]>();
      for (const r of sanitizeRawRow(rows)) {
        const invId = Number(r.inventoryId);
        const list = byItem.get(invId) ?? [];
        list.push({ id: Number(r.id), code: r.code, name: r.name, unitFactor: Number(r.unitFactor), unitDivisor: Number(r.unitDivisor), unitItemId: Number(r.unitItemId) });
        byItem.set(invId, list);
      }
      for (const [invId, list] of byItem) {
        if (list.length > 1) ambiguousIds.add(invId);
        else units.set(invId, list[0]);
      }
    }
    const unresolvedIds = new Set(distinct.filter((id) => !units.has(id) && !ambiguousIds.has(id)));
    return { units, unresolvedIds, ambiguousIds };
  }

  // ── Unit Code resolution (portable unit identity across items) ─────────────────────────────
  // MD_UnitSetItem.RecId (a "UnitItemId") is NOT a universal unit identifier — it is a row inside
  // ONE Unit Set template (MD_UnitSetItem.UnitSetId), and different Items can be configured off
  // DIFFERENT Unit Sets (confirmed live: Fabric-00007's own "GRM" is MD_UnitSetItem RecId 10 under
  // UnitSetId 5, while Yarn-00003/00004/00008's own "grm" is a COMPLETELY DIFFERENT row, RecId 3
  // under UnitSetId 1 — same real unit, two different template rows/ids). A BOM line's own UnitId
  // (e.g. a Fabric line's Consumption Unit) is only ever meaningful as an id WITHIN that line's own
  // Item's Unit Set — reusing it as-is to look up a DIFFERENT Item's own IM_ItemUnitItemSize row
  // (as getYarnRequirements must, since a Yarn Requirement's target Item is the Yarn, not the
  // source Fabric) can silently miss entirely and leave the quantity unconverted (see
  // convertRawRequirementToUnit's own comment on the fallback this caused). UnitCode is the one
  // portable identity across Unit Sets a real user actually intends ("GRM means GRM no matter whose
  // Unit Set the row lives in") — resolved here, batched, from MD_UnitSetItem itself (no join to
  // any Item), and matched case-insensitively since real data already has both "GRM" and "grm".
  private async resolveUnitCodes(unitItemIds: (number | null | undefined)[]): Promise<Map<number, string>> {
    const distinct = Array.from(new Set(unitItemIds.filter((id): id is number => id != null).map(Number)));
    const map = new Map<number, string>();
    if (!distinct.length) return map;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "UnitCode" as code FROM "MD_UnitSetItem" WHERE "RecId" IN (${Prisma.join(distinct)})
    `);
    for (const r of sanitizeRawRow(rows)) map.set(Number(r.id), String(r.code || '').toUpperCase());
    return map;
  }

  // Display-only sibling of resolveUnitCodes above (same table, same batched-by-unitItemId shape,
  // same "MD_UnitSetItem.RecId is a real, portable id, no Item-scoping needed to resolve it"
  // reasoning) — the difference is this one keeps the human-facing {id,code,name} shape instead of
  // collapsing to a bare uppercased code, because it feeds a NEW, purely additive output field
  // (`consumptionUnit` on getMaterialRequirements below), not the internal conversion math
  // resolveUnitCodes' own callers use. Added for Trim Planning (trim-planning.service.ts): a BOM
  // line's own Consumption Unit (MA_RecipeItem.UnitId / StyleBomLine.unitId — the exact unit its
  // own real, persisted Quantity was entered in) is a real, always-present fact whenever a line
  // has a unitId at all, unlike `requirementUnit` below (null whenever the target Item's Unit tab
  // has no Unit flagged "Requirement Calculation" yet — confirmed live: TRIM-00003 has two real
  // configured units, "cone"/"yard", neither flagged for Requirement Calculation, so
  // `requirementUnit` is correctly null for it and always will be until that master-data flag is
  // set). Exposing the real Consumption Unit alongside gives a caller that wants to show SOME real
  // unit rather than a blank dash an honest, DB-backed fallback to use — this method never guesses
  // or hardcodes a unit, it only surfaces what resolveUnitCodes' own query already proves exists.
  private async resolveUnitDisplay(unitItemIds: (number | null | undefined)[]): Promise<Map<number, { id: number; code: string; name: string }>> {
    const distinct = Array.from(new Set(unitItemIds.filter((id): id is number => id != null).map(Number)));
    const map = new Map<number, { id: number; code: string; name: string }>();
    if (!distinct.length) return map;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "UnitCode" as code, "UnitName" as name FROM "MD_UnitSetItem" WHERE "RecId" IN (${Prisma.join(distinct)})
    `);
    for (const r of sanitizeRawRow(rows)) map.set(Number(r.id), { id: Number(r.id), code: r.code, name: r.name });
    return map;
  }

  // ── Final Requirement Unit Conversion ───────────────────────────────────────────────────────
  // Resolves, batched across every distinct target Item a page of BOM/recipe lines needs, that
  // Item's OWN IM_ItemUnitItemSize rows — used ONLY to convert a line's own Consumption (entered in
  // whatever Unit its own UnitId names — MA_RecipeItem.UnitId/StyleBomLine.unitId, e.g. GRM) into
  // that item's Base Unit, as the first hop of the same "Base Unit + Unit Conversion" two-hop
  // pattern unit-conversion.util.ts's own convertToBaseUnit/convertFromBaseUnit already establish
  // (Consumption's own Unit -> Base -> Requirement Calculation Unit). The second hop reuses
  // resolveRequirementUnits' own already-resolved unitFactor/unitDivisor directly (see
  // convertRawRequirementToUnit below) rather than a second query, since that row was already
  // fetched for an unrelated reason (finding which unit is flagged "Requirement Calculation"). No
  // new table, no new column — the exact same IM_ItemUnitItemSize row every other Unit-tab consumer
  // already reads. Keyed by (InventoryId, UPPER(UnitCode)) — NOT (InventoryId, UnitItemId) — per
  // resolveUnitCodes' own comment: the caller resolves whichever raw UnitItemId the source line
  // used down to its portable Code first (still correct/self-consistent for Fabric/Trim, where
  // source and target Item are the same; the fix this enables is for Yarn, where they differ).
  private async resolveConsumptionUnitFactors(inventoryIds: (number | null | undefined)[]): Promise<Map<string, { unitFactor: number; unitDivisor: number }>> {
    const distinct = Array.from(new Set(inventoryIds.filter((id): id is number => id != null).map(Number)));
    const map = new Map<string, { unitFactor: number; unitDivisor: number }>();
    if (!distinct.length) return map;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT u."InventoryId" as "inventoryId", msi."UnitCode" as "unitCode", u."UnitFactor" as "unitFactor", u."UnitDivisor" as "unitDivisor"
      FROM "IM_ItemUnitItemSize" u
      JOIN "MD_UnitSetItem" msi ON msi."RecId" = u."UnitItemId"
      WHERE u."InventoryId" IN (${Prisma.join(distinct)}) AND u."IsDeleted" = 0
    `);
    for (const r of sanitizeRawRow(rows)) {
      map.set(`${Number(r.inventoryId)}:${String(r.unitCode || '').toUpperCase()}`, { unitFactor: Number(r.unitFactor), unitDivisor: Number(r.unitDivisor) });
    }
    return map;
  }

  // Consumption × Applicable Qty (the RAW Requirement, in whatever Unit the BOM line's own
  // Consumption was entered in — e.g. GRM) is left completely untouched by this: it converts the
  // FINAL raw number, once, into the item's configured Requirement Calculation Unit — first hop
  // (Consumption's own entered Unit -> item's Base Unit) via toBaseAmount, second hop (Base Unit ->
  // Requirement Calculation Unit) via applyUnitFactor — both the exact, already-established
  // unit-conversion.util.ts formulas, never re-derived. `unitInventoryId` is the item whose
  // Requirement Unit this conversion targets — the SAME item for Fabric/Trim, but the YARN item
  // (not the source Fabric's) for getYarnRequirements, per that method's own comment on why Yarn's
  // Requirement Unit is always resolved from its own Inventory Item. `consumptionUnitCode` is the
  // source line's own Consumption Unit already resolved down to its portable Code (resolveUnitCodes)
  // — NOT the raw UnitItemId, which is only meaningful within the SOURCE item's own Unit Set (see
  // resolveConsumptionUnitFactors' own comment on why matching by raw id silently failed whenever
  // the target Item's Unit Set differs from the source line's). Falls back to the raw, unconverted
  // quantity whenever no Requirement Unit is configured (unresolvedIds/ambiguousIds — already
  // surfaced separately via getMappingWarnings/buildUnitWarnings) or the target item has no unit
  // configured under that same Code — never silently guesses a factor.
  private convertRawRequirementToUnit(
    rawQuantity: number,
    unitInventoryId: number | null | undefined,
    consumptionUnitCode: string | null | undefined,
    requirementUnit: { unitFactor: number; unitDivisor: number } | null | undefined,
    consumptionUnitFactors: Map<string, { unitFactor: number; unitDivisor: number }>,
  ): number {
    if (!requirementUnit || unitInventoryId == null) return rawQuantity;
    const consumptionFactors = consumptionUnitCode ? consumptionUnitFactors.get(`${Number(unitInventoryId)}:${consumptionUnitCode.toUpperCase()}`) : null;
    const baseQuantity = consumptionFactors ? toBaseAmount(rawQuantity, consumptionFactors.unitFactor, consumptionFactors.unitDivisor) : rawQuantity;
    return applyUnitFactor(baseQuantity, requirementUnit.unitFactor, requirementUnit.unitDivisor);
  }

  // Shared by getMappingWarnings for both the color-mapping check (buildMappingWarnings, above/
  // unchanged) and this one — `rows` is any already-computed Requirements-grid rows array
  // (getMaterialRequirements or getYarnRequirements' own output), which already carries
  // `requirementUnit`/`inventoryId`/`inventoryCode` per row, so no second resolution pass is
  // needed here beyond re-deriving the ambiguous-vs-unresolved distinction for the message text.
  private buildUnitWarnings(rows: { inventoryId: any; inventoryCode: any }[], unresolvedIds: Set<number>, ambiguousIds: Set<number>): string[] {
    const warnings: string[] = [];
    const seen = new Set<number>();
    for (const r of rows) {
      if (r.inventoryId == null) continue;
      const invId = Number(r.inventoryId);
      if (seen.has(invId)) continue;
      seen.add(invId);
      const label = r.inventoryCode || `Inventory #${invId}`;
      if (ambiguousIds.has(invId)) warnings.push(`${label}: multiple Requirement Calculation units are configured for this item — Requirement Unit is unresolved until only one Unit is flagged in its Unit tab.`);
      else if (unresolvedIds.has(invId)) warnings.push(`${label}: no Unit is flagged "Requirement Calculation" in its Unit tab — this material's Requirement Unit could not be resolved.`);
    }
    return warnings;
  }

  // ── BOM source resolution — Priority 1: the Work Order's own BOM (MA_Recipe/MA_RecipeItem via
  // WorkOrderService.listBom — exactly its saved lines; independent of the Style Card after the
  // initial transfer, see WorkOrderService.resolveEffectiveBom). Priority 2: ONLY when the Work Order has zero lines of
  // THIS specific lineType, fall back to the linked Style Card's own BOM (StyleBomLine —
  // style-extras.service.ts's real, pre-existing table; queried directly here via the same
  // Prisma model rather than injecting StyleExtrasService, which would create a circular module
  // dependency since StyleExtrasModule already imports LegacyErpModule). Decided independently
  // per lineType — a Work Order with Fabric lines but no Trim lines gets Fabric from itself and
  // Trim from the Style Card, never merged, never written back anywhere. Sample Card is NOT a
  // fallback source: MA_WorkOrder has no column or FK to SampleCard at all (verified against
  // information_schema — IsSample/UD_SampleRevision on MA_WorkOrder describe the Work Order
  // itself, not a link to a SampleCard row), so there is no Work Order to resolve a Sample BOM
  // from even though SampleBomLine itself is a real table.
  // Not private — cutting-card.service.ts's own listApplicableFabrics() reuses this exact same
  // WO-owns-else-Style-Card-fallback resolution (including raw fields like markerWidth/
  // markerLength/m2Weight that getMaterialRequirements' own mapped shape below doesn't carry) so
  // the Cutting Entry screen's Fabric list can never diverge from what Requirements itself sees.
  async resolveBomLines(workOrderId: number, lineType: DirectBomTab): Promise<any[]> {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const ownLines = await this.workOrderSvc.listBom(workOrderId, lineType);
    if (ownLines.length) return ownLines;
    // Initialized but empty (its lines were removed): intentionally empty — the Style Card never
    // refills it. Only a type the Work Order has NEVER initialized reads the Style Card BOM (a
    // read-only preview; nothing is written — Transfer from Style Card is what copies it).
    if (await this.workOrderSvc.isBomInitialized(workOrderId, lineType)) return [];
    const wo = await this.workOrderSvc.get(workOrderId).catch(() => null);
    // Only the company's own Style Card (an older link to another company's card reads as none).
    const styleCardId = await this.workOrderSvc.ownStyleCard((wo as any)?.styleCardId);
    if (!styleCardId) return [];
    return this.getStyleCardBomLinesAsWorkOrderShape(workOrderId, styleCardId, lineType);
  }

  // The BOM lines Work Order REQUIREMENTS use — resolveBomLines (the BOM every other screen uses)
  // with the two Requirements-only BOM flags applied; nothing else reads through here, so Planning,
  // Cutting, Order Manufacturing and the BOM screens keep every line exactly as resolved:
  //  - "NOT for Requirement" (notForRequirement) leaves the line out of Requirements. It wins over
  //    Use Fix Quantity.
  //  - "Use Fix Quantity" (isFixQuantity) takes the line's Quantity from the BOM itself — the Style
  //    Card line's own Quantity, with its own Waste % and Unit (what that Quantity is expressed in)
  //    — instead of a Work Order override of them. A line with no Style Card counterpart (Work
  //    Order-only line, or no Style Card linked) already is the BOM's own quantity.
  private async resolveRequirementBomLines(workOrderId: number, lineType: DirectBomTab): Promise<any[]> {
    const lines = await this.resolveBomLines(workOrderId, lineType);
    return lines
      .filter((l: any) => !Number(l.notForRequirement))
      .map((l: any) => {
        if (!Number(l.isFixQuantity) || !l.styleCardValues) return l;
        const s = l.styleCardValues;
        return { ...l, quantity: s.quantity, wastage: s.wastage, unitId: s.unitId, sizeQuantities: s.sizeQuantities ?? null };
      });
  }

  // Which BOM Calculate/Save use for this tab and how it is made up: the Style Card's live BOM
  // alone (the Work Order owns no lines of this type), the Effective BOM (Style Card + this Work
  // Order's explicit overrides — WorkOrderService.resolveEffectiveBom), or the Work Order's own BOM
  // alone (no Style Card linked). `differences` lists every explicit Work Order deviation from the
  // Style Card's current BOM, so nothing that changes the result is hidden. Yarn is exploded from
  // the Fabric BOM, so it reports Fabric's.
  async getBomSource(workOrderId: number, tab: RequirementTab) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const lineType: DirectBomTab = tab === 'yarn' ? 'fabric' : tab;
    const [effective, wo] = await Promise.all([
      this.workOrderSvc.resolveEffectiveBom(workOrderId, lineType),
      this.workOrderSvc.get(workOrderId).catch(() => null),
    ]);
    const styleCardId: string | null = await this.workOrderSvc.ownStyleCard((wo as any)?.styleCardId ?? null);
    const styleCard = styleCardId
      ? await this.prisma.styleCard.findUnique({ where: { id: styleCardId }, select: { styleNumber: true, updatedAt: true } })
      : null;
    const base = { tab, lineType, styleCardId, styleNumber: styleCard?.styleNumber ?? null, styleCardUpdatedAt: styleCard?.updatedAt ?? null };
    if (!effective.hasOwnLines) {
      // Initialized but empty: the Work Order's own (empty) BOM — not the Style Card's.
      if (await this.workOrderSvc.isBomInitialized(workOrderId, lineType)) return { ...base, source: 'work-order', inSync: true, differences: [] };
      return { ...base, source: styleCardId ? 'style-card' : 'none', inSync: true, differences: [] };
    }
    if (!styleCardId) return { ...base, source: 'work-order', inSync: true, differences: [] };

    const { lines, removedOnWorkOrder, removedFromStyleCard } = effective;
    const names = await this.resolveInventoryNames([...lines, ...removedOnWorkOrder, ...removedFromStyleCard].map((l: any) => l.inventoryId));
    const label = (l: any) => ({
      inventoryId: l.inventoryId ?? null,
      inventoryCode: l.inventoryId != null ? names.get(Number(l.inventoryId))?.code ?? null : null,
      inventoryName: l.inventoryId != null ? names.get(Number(l.inventoryId))?.name ?? null : null,
      variant: l.variant1 || null,
      productionColor: l.variant2 || null,
    });
    const differences: any[] = [];
    for (const l of lines) {
      if (l.bomSource === 'work-order' && !l.overriddenFields?.length) {
        differences.push({ ...label(l), change: 'added-on-work-order', fields: [] });
      } else if (l.overriddenFields?.length) {
        // Quantity/Wastage are reported as the one Consumption (Calculated Qty) they produce.
        // `ignoredByRequirements` (display only): on a "Use Fix Quantity" line that Requirements
        // includes, resolveRequirementBomLines takes Quantity/Waste/Unit from the Style Card, so the
        // Work Order's Consumption/Unit override stays on its BOM but Requirements don't use it.
        const fixBypass = !!Number(l.isFixQuantity) && !Number(l.notForRequirement) && !!l.styleCardValues;
        const fields = l.overriddenFields
          .filter((f: string) => f !== 'quantity' && f !== 'wastage')
          .map((f: string) => ({ field: f, workOrder: l[f] ?? null, styleCard: l.styleCardValues?.[f] ?? null, ignoredByRequirements: fixBypass && f === 'unitId' ? 'fix-quantity' : null }));
        if (l.overriddenFields.includes('quantity')) {
          fields.unshift({ field: 'consumption', workOrder: calculatedBomConsumption(l), styleCard: l.styleCardValues ? calculatedBomConsumption(l.styleCardValues) : null, ignoredByRequirements: fixBypass ? 'fix-quantity' : null });
        }
        differences.push({ ...label(l), change: l.bomSource === 'work-order' ? 'kept-after-style-card-removal' : 'override', fields });
      }
    }
    for (const l of removedOnWorkOrder) differences.push({ ...label(l), change: 'removed-on-work-order', fields: [] });
    return { ...base, source: 'effective', inSync: differences.length === 0, differences };
  }

  // Explicit, user-confirmed "Reset to Style Card" for ONE lineType — replaces the Work Order's
  // own lines of that type with the Style Card's current ones via the existing
  // transferBomFromStyleCardForType, discarding this Work Order's overrides of that type only.
  // Refused while the affected Requirement is locked, like every other edit on this screen.
  // Returns the refreshed getBomSource() so the caller can confirm it is back in sync.
  async refreshBomFromStyleCard(workOrderId: number, tab: RequirementTab, userId: number, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const lineType: DirectBomTab = tab === 'yarn' ? 'fabric' : tab;
    await this.assertMutationAllowed(workOrderId, lineType, currentUserId);
    if (tab !== lineType) await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    const wo = await this.workOrderSvc.get(workOrderId);
    const styleCardId = await this.workOrderSvc.ownStyleCard((wo as any)?.styleCardId);
    if (!styleCardId) throw new NotFoundException('This Work Order has no linked Style Card to update from.');
    await this.workOrderSvc.transferBomFromStyleCardForType(workOrderId, styleCardId, lineType, userId);
    return this.getBomSource(workOrderId, tab);
  }

  // Reads StyleBomLine (the exact table/query style-extras.service.ts's own getBomLines() uses —
  // no new query logic) and reshapes each row into the same field names
  // getMaterialRequirements()/getYarnRequirements() already read off a WorkOrderService.listBom()
  // row, so neither method needs to know which source it got. wastage sums StyleBomLine's own 4
  // percentage columns (wastePct/dyeWastagePct/otherWastagePct/printWastagePct) — the exact same
  // sum bom-tab.tsx's own applyWaste() already does for these columns, not a new formula.
  //
  // variant2 — StyleBomLine has no Production Color of its own, so every fallback line is null
  // (unmapped): a coloured fallback line produces no requirement until a user maps it explicitly on
  // the Work Order (which promotes the Style lines into the Work Order's own BOM); a no-colour line
  // keeps the common rule. See resolveApplicableQuantityScopes. One line per Style line, in order.
  private async getStyleCardBomLinesAsWorkOrderShape(_workOrderId: number, styleCardId: string, lineType: DirectBomTab) {
    // Ordered by StyleBomLine's own sortOrder — must match transferBomFromStyleCardForType's own
    // identical orderBy exactly, since setMaterialColorForLine below matches a clicked Requirements
    // row back to its newly-transferred own BOM line by POSITION in this same list.
    const rows = await this.prisma.styleBomLine.findMany({ where: { styleCardId, lineType }, orderBy: { sortOrder: 'asc' } });
    return rows.map((r: any) => ({
      id: r.id,
      inventoryId: r.fabricInventoryId,
      quantity: Number(r.quantity) || 0,
      variant1: r.variant,
      variant2: null as string | null,
      // StyleBomLine's own real colorCardId (Choose Color -> ColorCard, same relation as
      // MA_RecipeItem's) -- carried through so a Fabric/Trim type the Work Order does NOT own
      // still resolves its real Material Color from the Style Card fallback, not just its garment-
      // color match key.
      colorCardId: r.colorCardId ?? null,
      // StyleBomLine's own real unitId (Consumption's own entered Unit, e.g. "GRM") -- carried
      // through so convertRawRequirementToUnit can resolve it the exact same way as an own-BOM
      // line's MA_RecipeItem.UnitId (see RECIPE_ITEM_COLUMNS) — a Style-Card-fallback line's
      // Consumption is no less real just because the Work Order hasn't promoted it into its own BOM
      // yet.
      unitId: r.unitId ?? null,
      wastage: (Number(r.wastePct) || 0) + (Number(r.dyeWastagePct) || 0) + (Number(r.otherWastagePct) || 0) + (Number(r.printWastagePct) || 0),
      uD_Remarks: r.process,
      notForRequirement: r.notForRequirement ? 1 : 0,
      isFixQuantity: r.useFixQuantity ? 1 : 0,
      sizeQuantities: takesSizes(r.lineType) ? readSizeQuantities(r.sizeQuantities) : null,
    }));
  }

  // "Select Size" (user-confirmed 2026-12-23 — Trim, then Fabric/Yarn): a BOM line naming sizes is
  // charged only for those sizes, each at its own quantity — raw requirement = Σ (size quantity
  // with the line's Waste %) × that size's Will-Be-Cut within `base`'s scope: the whole order
  // (Trim, or a line with no Production Color), else that one Production Color's own sizes. A size
  // not on this Work Order counts 0 (getMappingWarnings lists it). Null when the line names no
  // sizes: `base` applies unchanged. `consumption` is the average per piece over the charged
  // sizes (raw ÷ pieces), so Consumption × Applicable Quantity still reads as the requirement.
  private sizeScope(
    l: any,
    base: { quantity: number; matchedColor: string | null },
    mfgQty: { bySize: Map<string, number>; sizeLabels: Map<string, string>; byColorSize: Map<string, number> },
  ): SizedScope | null {
    const sizes = readSizeQuantities(l.sizeQuantities);
    if (!sizes) return null;
    const colorKey = base.matchedColor ? base.matchedColor.trim().toLowerCase() : null;
    const breakdown = sizes.map((s) => {
      const key = s.size.toLowerCase();
      const consumption = calculatedBomConsumption({ quantity: s.quantity, wastage: l.wastage });
      const willBeCut = colorKey != null ? mfgQty.byColorSize.get(`${colorKey}${COLOR_SIZE_SEP}${key}`) ?? 0 : mfgQty.bySize.get(key) ?? 0;
      return { size: mfgQty.sizeLabels.get(key) ?? s.size, quantity: s.quantity, consumption, willBeCut, onWorkOrder: mfgQty.bySize.has(key) };
    });
    const pieces = breakdown.reduce((n, b) => n + b.willBeCut, 0);
    const raw = breakdown.reduce((n, b) => n + b.consumption * b.willBeCut, 0);
    const consumption = pieces > 0 ? Math.round((raw / pieces) * 10000) / 10000 : breakdown[0].consumption;
    return { quantity: pieces, matchedColor: base.matchedColor, raw, consumption, sizes: breakdown };
  }

  // ── Requirements grid — Fabric/Trim tabs: BOM lines resolved per the priority above. Trim
  // reuses this exact same method (lineType='trim') rather than a second, near-duplicate
  // implementation — MA_RecipeItem/listBom already natively support Trim (a real BomLineType
  // alongside Fabric/Ornament/Process, RecipeType=2, see work-order.service.ts's own
  // RECIPE_TYPE_BY_LINE_TYPE) with zero code changes needed to that layer.
  // `requirements: true` — the Work Order Requirements screen (grid, Calculate, Save, Total): BOM lines
  // come through resolveRequirementBomLines. Other callers (Fabric/Trim Planning) keep every line.
  async getMaterialRequirements(workOrderId: number, lineType: DirectBomTab, opts: { requirements?: boolean } = {}) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const [lines, mfgQty] = await Promise.all([
      opts.requirements ? this.resolveRequirementBomLines(workOrderId, lineType) : this.resolveBomLines(workOrderId, lineType),
      this.getManufacturingQuantityTotals(workOrderId),
    ]);
    const names = await this.resolveInventoryNames(lines.map((l: any) => l.inventoryId));
    const colors = await this.resolveColorCards(lines.map((l: any) => l.colorCardId));
    const { units: requirementUnits } = await this.resolveRequirementUnits(lines.map((l: any) => l.inventoryId));
    const consumptionUnitFactors = await this.resolveConsumptionUnitFactors(lines.map((l: any) => l.inventoryId));
    // Each line's own Consumption Unit resolved down to its portable Code (see resolveUnitCodes'
    // own comment) — self-referential here (source and target Item are the same for Fabric/Trim),
    // but resolved the same way convertRawRequirementToUnit now requires everywhere.
    const consumptionUnitCodes = await this.resolveUnitCodes(lines.map((l: any) => l.unitId));
    // Display-only sibling of the line above — see resolveUnitDisplay's own comment. Feeds the new
    // `consumptionUnit` output field only; never used in the quantity/conversion math.
    const consumptionUnitDisplay = await this.resolveUnitDisplay(lines.map((l: any) => l.unitId));
    // flatMap, not map — a single BOM line can now generate MULTIPLE Requirement rows. A
    // color-specific line (Variant2 set) still yields exactly one row, unchanged. A COMMON line
    // (Variant2 blank) on a Work Order with more than one Production Color expands into one row PER
    // color (resolveApplicableQuantityScopes) — this is the Color-Wise Requirement Calculation rule:
    // color identity must survive into the Requirements grid/persisted records, never collapse into
    // one row carrying the Work Order's blended total. See that method's own comment for the full
    // rule (including the single-color/no-color fallback cases, which fall out of the same loop).
    return lines.flatMap((l: any) => {
      // The BOM line's Calculated Qty (Quantity with its Waste % applied — the Style Card BOM's
      // own column), not its raw pre-waste Quantity. Yarn needs no change: getYarnRequirements
      // already applies the same Waste % to the Fabric line before its recipe split.
      const consumption = calculatedBomConsumption(l);
      const color = l.colorCardId ? colors.get(String(l.colorCardId)) : null;
      // Explicit Production Color mapping only (Variant-2) — a coloured line with no valid mapping
      // yields no scope at all; see resolveApplicableQuantityScopes.
      // TRIM (2026-12-11, user-confirmed): no Variant / Production Color dependence — every Trim line is
      // ONE row against the Work Order's whole Will-Be-Cut total, whatever its Variant-2 or Material
      // Color. Fabric (and Yarn, exploded from Fabric) keep the colour-wise scopes.
      // "Select Size": only the chosen sizes, each at its own quantity, within each scope (sizeScope).
      type Scope = { quantity: number; matchedColor: string | null; raw?: number; consumption?: number; sizes?: any[] };
      // ORNAMENT (2026-12-23, user-confirmed): the same rule as Trim.
      const baseScopes: Scope[] = isWholeOrderTab(lineType)
        ? [{ quantity: mfgQty.total, matchedColor: null }]
        : this.resolveApplicableQuantityScopes(l.variant2, l.colorCardId, mfgQty);
      const scopes: Scope[] = baseScopes.map((s) => this.sizeScope(l, s, mfgQty) ?? s);
      const requirementUnit = l.inventoryId != null ? requirementUnits.get(Number(l.inventoryId)) ?? null : null;
      return scopes.map((scope) => ({
        // A common line expanded into N rows must still edit back to the SAME one real BOM line —
        // Consumption and Material Color are properties of the BOM line itself, not of any one
        // color scope (a "common" material has ONE consumption rate applied to every color's own
        // quantity, by definition). `::` never appears in either a real MA_RecipeItem numeric id or
        // a StyleBomLine UUID, so it's a safe, unambiguous separator; updateRequirementLine strips
        // it back off before resolving which real line to patch (it strips everything from the
        // first `::` onward regardless of what follows, so the literal marker text here doesn't
        // matter to it).
        //
        // ALWAYS suffixed with `::` — even for a non-expanded line (scopes.length === 1) — not just
        // the multi-color-expanded case. This is a real bug fix, not cosmetic: getSavedRequirements
        // (below) overwrites a MATCHED row's `id` with the real MA_Requirement.RecId (a bare
        // integer), while an UNMATCHED row keeps whatever this method returns. MA_RecipeItem.RecId
        // and MA_Requirement.RecId are two completely independent auto-increment sequences on two
        // different tables — nothing stops them from coinciding on a real Work Order with enough
        // rows (confirmed live: WO 222's own Fabric grid produced two rows both id=253, one a
        // matched MA_Requirement.RecId, the other an unmatched live row's own bare MA_RecipeItem.id
        // — a real "Encountered two children with the same key" React warning, not a hypothetical
        // one). A duplicate React list key silently conflates the two rows' component instances,
        // which is what broke the right-click context menu for one of them — RowContextMenu itself
        // was correctly wired all along; the actual failure was upstream, in `id` not being unique
        // across the two different id-namespaces this method can draw from. Suffixing every
        // unmatched row's id with `::` guarantees it can never again collide with a bare-integer
        // MA_Requirement.RecId, which never contains `::`.
        id: scopes.length > 1 ? `${l.id}::${scope.matchedColor}` : `${l.id}::line`,
        inventoryId: l.inventoryId,
        inventoryCode: l.inventoryId != null ? names.get(Number(l.inventoryId))?.code ?? null : null,
        inventoryName: l.inventoryId != null ? names.get(Number(l.inventoryId))?.name ?? null : null,
        // Process has no free-text column on MA_RecipeItem — the Work Order BOM tab already
        // repurposes UD_Remarks for it (see work-order.service.ts's own RECIPE_ITEM_COLUMNS
        // comment), so this is already the same display text a user typed/saved through that tab,
        // not a second resolution path. listBom's raw row exposes this camelized as "uD_Remarks"
        // (see work-order.service.ts's own `camel()` helper — first char lowercased only).
        process: l.uD_Remarks ?? null,
        variant1: l.variant1,
        variant1Explanation: null,
        // Variant2/Production Color — the BOM line's own explicit mapping when it has one
        // (unchanged); for a common line, this is now the RESOLVED color this particular expanded
        // row is for (never left blank) — Variant2's own established identity is "which production
        // color this row is for," whether a user typed it or the system resolved it for a common
        // material, so populating it here doesn't invent a new meaning for the field.
        variant2: l.variant2 || scope.matchedColor,
        variant2Explanation: null,
        // Material Color — new, additive fields (existing consumers that don't know about them are
        // unaffected). colorCardId is the real FK; colorCode/colorName are resolved for display so
        // the frontend needs no second lookup round trip.
        colorCardId: l.colorCardId ?? null,
        colorCode: color?.code ?? null,
        colorName: color?.name ?? null,
        // Requirement Calculation Unit — resolved once per Inventory Item (resolveRequirementUnits,
        // never per color scope, since it's a property of the ITEM, not of any one color's own
        // quantity), so every color-expansion of this one line always carries the identical unit —
        // this is what keeps Total Requirements' per-item SUM always unit-safe by construction (see
        // getTotalRequirements' own comment). `null` when this item's own Unit tab has no Unit
        // flagged "Requirement Calculation" yet — see resolveRequirementUnits' own comment; never
        // guessed/defaulted to Base Unit or any hardcoded code. Response shape kept to exactly
        // {id,code,name,unitItemId} (unitItemId additive — see resolveRequirementUnits' own
        // comment: the real MD_UnitSetItem.RecId a Planning-menu-opened transaction line's own
        // "Unit" field needs, distinct from `id`) even though the resolved object also now
        // carries unitFactor/unitDivisor for the conversion below — those two stay an internal
        // calculation input, not part of this field's own public contract.
        requirementUnit: requirementUnit ? { id: requirementUnit.id, code: requirementUnit.code, name: requirementUnit.name, unitItemId: requirementUnit.unitItemId } : null,
        // Consumption Unit — NEW, purely additive field (existing consumers that don't read it are
        // byte-for-byte unaffected — see resolveUnitDisplay's own comment). This BOM line's own
        // real Consumption Unit (l.unitId — the exact unit its persisted Quantity was entered in),
        // always present whenever the line has a unitId at all, unlike requirementUnit above (only
        // set when the target Item has an explicit "Requirement Calculation" unit configured). A
        // caller that wants to show SOME real unit rather than a blank dash when requirementUnit is
        // null (e.g. trim-planning.service.ts's own Unit column) uses this as its fallback; this
        // method itself makes no choice between the two — that's the caller's own display decision.
        consumptionUnit: l.unitId != null ? consumptionUnitDisplay.get(Number(l.unitId)) ?? null : null,
        // Consumption — this BOM line's OWN existing Quantity field, unchanged (still exactly what
        // bom-tab.tsx's own "Quantity" column already saved/shows on the Work Order's BOM tab), the
        // SAME value across every color-expansion of this one line. NEVER converted — see
        // convertRawRequirementToUnit's own comment: only the FINAL Requirement below is.
        consumption: scope.consumption ?? consumption,
        // "Select Size" lines: the sizes charged, each with its quantity and Will-Be-Cut. Null = every size.
        sizeBreakdown: scope.sizes ?? null,
        // "Use Fix Quantity" line — Consumption comes from the BOM itself (resolveRequirementBomLines),
        // so the Requirements screen shows it read-only and setConsumptionForLine refuses it.
        fixQuantity: !!Number(l.isFixQuantity),
        // Applicable Quantity — THIS row's own resolved scope: one Production Color's Will-Be-Cut,
        // or the Work Order's total only for the documented unmatched/no-color-data fallback cases.
        applicableQuantity: scope.quantity,
        matchedColor: scope.matchedColor,
        // Garment Color — explicit alias of matchedColor, for a caller that doesn't already know
        // the older field's name means the same thing.
        garmentColor: scope.matchedColor,
        // Requirement = Consumption x this row's own Applicable Quantity — the task's own "Required
        // Material = Applicable Production Quantity x BOM Item's Consumption" formula, per BOM
        // line PER COLOR SCOPE, computed FIRST in whatever Unit Consumption was entered in (e.g.
        // GRM) exactly as before — then, and ONLY then, converted ONCE into the item's configured
        // Requirement Calculation Unit (convertRawRequirementToUnit — Consumption's own Unit -> item
        // Base Unit -> Requirement Calculation Unit). An item with no Requirement Unit configured
        // gets the identical raw number this method has always returned (requirementUnit is null,
        // so convertRawRequirementToUnit's own first check passes it through unconverted) — zero
        // behavior change for every item that hasn't been configured for this feature yet. This is
        // the field getTotalRequirements/save() already sum/persist, so both now reflect the real,
        // unit-converted requirement instead of a raw same-unit-as-Consumption echo.
        quantity: Math.round(this.convertRawRequirementToUnit(scope.raw ?? consumption * scope.quantity, l.inventoryId, l.unitId != null ? consumptionUnitCodes.get(Number(l.unitId)) ?? null : null, requirementUnit, consumptionUnitFactors) * 10000) / 10000,
      }));
    });
  }

  // Shared by every field this Requirements screen lets a user edit directly (Material Color,
  // Consumption — Fabric/Trim only; Yarn has neither of its own, see each wrapper's own comment).
  // `lineId` is a live-preview row's own `id` from getMaterialRequirements above, which is EITHER
  // a real MA_RecipeItem.id (the Work Order already owns this lineType's BOM) or a StyleBomLine.id
  // (still on the fallback — see resolveBomLines). Both cases are handled without disturbing the
  // other lineType's own BOM or any other line already mapped: an own-BOM edit patches just that
  // one row in place; a fallback edit promotes only THIS lineType's Style lines into the Work
  // Order's own real BOM (never the other three — see transferBomFromStyleCardForType's own
  // comment), then applies `patch` to whichever newly-created line is at the same position the
  // originally-clicked Style line was at (both queries share the identical sortOrder ordering).
  private async updateRequirementLine(workOrderId: number, lineType: DirectBomTab, lineId: string, patch: Record<string, any>, userId: number, currentUserId: string) {
    await this.assertMutationAllowed(workOrderId, lineType, currentUserId);
    // A common-material row's id may be a color-expansion composite (`${realLineId}::${color}` —
    // see getMaterialRequirements' own comment) rather than the real BOM line id itself. Every
    // color-expansion of the same common line shares one real underlying id, so stripping the
    // suffix here routes an edit made from ANY of its color rows back to that one real line —
    // exactly right, since Consumption/Material Color belong to the line, not to any one color.
    const realLineId = lineId.includes('::') ? lineId.slice(0, lineId.indexOf('::')) : lineId;
    // Effective lines — a line the Style Card added since the Work Order's copy carries its
    // StyleBomLine id, so ids are compared as text; writing the whole effective set back keeps
    // every inherited value inherited (upsertBom re-records the baseline) and makes only `patch`
    // an override.
    const ownLines = await this.workOrderSvc.listBom(workOrderId, lineType);
    if (ownLines.length) {
      if (!ownLines.some((l: any) => String(l.id) === realLineId)) {
        throw new NotFoundException('This requirement line no longer exists — reload and try again.');
      }
      const updated = ownLines.map((l: any) => (String(l.id) === realLineId ? { ...l, ...patch } : l));
      return this.workOrderSvc.upsertBom(workOrderId, lineType, updated, userId);
    }
    // No own lines: an edit here never copies the Style Card BOM into the Work Order behind the
    // user's back (it used to transfer the whole type implicitly). Initialized-but-empty → the line
    // is gone; never initialized → the user transfers explicitly first.
    if (await this.workOrderSvc.isBomInitialized(workOrderId, lineType)) {
      throw new NotFoundException('This requirement line no longer exists — reload and try again.');
    }
    throw new ConflictException(`This Work Order has no ${lineType} BOM of its own yet — use Transfer from Style Card on the Work Order's BOM tab first, then edit it here.`);
  }

  // Manual Material Color selection directly on the Requirements screen (Fabric/Trim only — Yarn
  // has no color of its own, it inherits sourceColorCardId from the Fabric line it was exploded
  // from, so editing it here would have nothing real to write to).
  async setMaterialColorForLine(workOrderId: number, lineType: DirectBomTab, lineId: string, colorCardId: string | null, userId: number, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    return this.updateRequirementLine(workOrderId, lineType, lineId, { colorCardId }, userId, currentUserId);
  }

  // Manual Consumption (this BOM line's own per-unit Quantity — the exact same field bom-tab.tsx's
  // own "Quantity" column already manages) edit directly on the Requirements screen. Fabric/Trim
  // only — Yarn's own Consumption is derived by exploding the Fabric line's own Quantity through
  // its Yarn Recipe %, not a field of its own to edit (see getYarnRequirements).
  async setConsumptionForLine(workOrderId: number, lineType: DirectBomTab, lineId: string, quantity: number, userId: number, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    assertNonNegative(quantity, 'Consumption');
    // Requirements ignores a Work Order Consumption on a "Use Fix Quantity" line, so it is never
    // written from here; that quantity is changed on the Style Card BOM.
    const realLineId = lineId.includes('::') ? lineId.slice(0, lineId.indexOf('::')) : lineId;
    const target = (await this.resolveBomLines(workOrderId, lineType)).find((l: any) => String(l.id) === realLineId);
    if (target && Number(target.isFixQuantity)) {
      throw new ConflictException('This line uses Fix Quantity — Requirements take its quantity from the Style Card BOM. Change it there.');
    }
    if (target && readSizeQuantities(target.sizeQuantities)) {
      throw new ConflictException('This line has a quantity per size (Select Size) — change the sizes and quantities on the BOM tab.');
    }
    // The grid's Consumption is the line's Calculated Qty, so the value typed is stored as the
    // final figure: Quantity = value, Waste 0 (calculatedBomConsumption then returns it exactly).
    return this.updateRequirementLine(workOrderId, lineType, lineId, { quantity, wastage: 0 }, userId, currentUserId);
  }

  // Validation — "if a mapping is required but missing, surface it instead of silently calculating
  // against the wrong color". Deliberately non-fatal: returned as warnings, never thrown, so
  // Calculate/Save keep working.
  //
  // Explicit Production Color mapping rule (resolveApplicableQuantityScopes): every coloured BOM
  // line that produces NO requirement is listed, so a missing requirement is never silent —
  //  - unmapped: it has a Material Color but no Production Color mapping (Variant-2);
  //  - invalid: its Variant-2 matches none of this Work Order's Manufacturing Quantity colors.
  // Applies to every Work Order, single-colour ones included. A no-colour line follows the common
  // rule and is never warned about here.
  private async buildMappingWarnings(lines: any[], mfgQty: { byColor: Map<string, number>; colorLabels?: Map<string, string> }): Promise<string[]> {
    const [colors, names] = await Promise.all([
      this.resolveColorCards(lines.map((l: any) => l.colorCardId)),
      this.resolveInventoryNames(lines.map((l: any) => l.inventoryId)),
    ]);
    const productionColors = Array.from(mfgQty.byColor.keys()).map((k) => mfgQty.colorLabels?.get(k) ?? k);
    const warnings: string[] = [];
    for (const l of lines) {
      const mapped = String(l.variant2 || '').trim();
      if (!mapped && !l.colorCardId) continue;
      if (mapped && mfgQty.byColor.has(mapped.toLowerCase())) continue;
      const item = l.inventoryId != null ? names.get(Number(l.inventoryId))?.code || `Inventory #${l.inventoryId}` : `BOM line ${l.id}`;
      const v1 = String(l.variant1 || '').trim();
      const color = l.colorCardId ? colors.get(String(l.colorCardId)) : null;
      const colorText = color ? ` Material Color "${color.name || color.code}"` : '';
      const label = `${item}${v1 ? ` (${v1})` : ''}${colorText}`;
      if (mapped) {
        const known = productionColors.length ? `this Work Order's Production Colors (${productionColors.join(', ')})` : 'any Production Color — none is entered on this Work Order';
        warnings.push(`${label}: mapped to "${mapped}", which does not match ${known} — no requirement is calculated for it.`);
      } else {
        warnings.push(`${label}: not mapped to a Production Color — no requirement is calculated for it. Map it on the Work Order's C/S Details.`);
      }
    }
    return warnings;
  }

  // "Yarn Recipe Not Defined" — the task's own explicit requirement: when neither a Color-Specific
  // nor a Common/Overall Yarn Recipe exists for a Fabric BOM line's item, getYarnRequirements
  // silently produces zero Yarn rows for that line (`if (!recipeLines.length) continue;`) rather
  // than guessing/blending in some other recipe — this surfaces that gap as a non-fatal warning
  // instead of a silent, easy-to-miss absence, matching the file's own established
  // buildMappingWarnings/buildUnitWarnings precedent for "real but actionable gap, never blocks
  // Calculate/Save". One warning per distinct Fabric Inventory Item (not per BOM line/color scope)
  // — every color of the same fabric with no recipe at all shares the identical root cause (no
  // Common recipe exists for that fabric), so listing it once per fabric is clearer than once per
  // color row.
  private async buildYarnRecipeWarnings(fabricLines: any[]): Promise<string[]> {
    const distinctIds = Array.from(new Set(fabricLines.map((l: any) => l.inventoryId).filter((id: any) => id != null).map(Number)));
    if (!distinctIds.length) return [];
    const names = await this.resolveInventoryNames(distinctIds);
    const warnings: string[] = [];
    for (const l of fabricLines) {
      if (l.inventoryId == null) continue;
      const invId = Number(l.inventoryId);
      const recipeLines = await this.yarnRecipeSvc.resolveEffectiveRecipe(invId, l.colorCardId ?? null);
      if (recipeLines.length) continue;
      const label = names.get(invId)?.code || `Inventory #${invId}`;
      const msg = `${label}: Yarn Recipe Not Defined — no Color-Specific or Common/Overall Yarn Recipe is configured for this Fabric, so its Yarn Requirement cannot be calculated.`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
    return warnings;
  }

  // Public — surfaced as its own endpoint (additive, does not change any existing response shape)
  // so the frontend can show a warning banner before/alongside Calculate without risking any
  // existing caller of getMaterialRequirements/getYarnRequirements/getTotalRequirements.
  private async buildSizeWarnings(lines: any[], mfgQty: { bySize: Map<string, number>; hasAny: boolean }, kind: string): Promise<string[]> {
    if (!mfgQty.hasAny) return [];
    const names = await this.resolveInventoryNames(lines.map((l: any) => l.inventoryId));
    const warnings: string[] = [];
    for (const l of lines) {
      const missing = (readSizeQuantities(l.sizeQuantities) ?? []).filter((s) => !mfgQty.bySize.has(s.size.toLowerCase())).map((s) => s.size);
      if (!missing.length) continue;
      const item = l.inventoryId != null ? names.get(Number(l.inventoryId))?.code || `Inventory #${l.inventoryId}` : `BOM line ${l.id}`;
      warnings.push(`${kind} ${item}: size${missing.length === 1 ? '' : 's'} ${missing.join(', ')} selected on the BOM ${missing.length === 1 ? 'is' : 'are'} not on this Work Order's Manufacturing Quantities — no requirement for ${missing.length === 1 ? 'it' : 'them'}.`);
    }
    return warnings;
  }

  async getMappingWarnings(workOrderId: number, tab: RequirementTab): Promise<string[]> {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const mfgQty = await this.getManufacturingQuantityTotals(workOrderId);
    if (tab === 'yarn') {
      const fabricLines = await this.resolveRequirementBomLines(workOrderId, 'fabric');
      const colorWarnings = [...(await this.buildMappingWarnings(fabricLines, mfgQty)), ...(await this.buildSizeWarnings(fabricLines, mfgQty, 'Fabric'))];
      const recipeWarnings = await this.buildYarnRecipeWarnings(fabricLines);
      // Unit warnings for Yarn are checked against the YARN item's own inventoryId (see
      // getYarnRequirements' own comment on why), not the source Fabric's — reuses its own
      // already-computed rows rather than re-deriving the recipe explosion a second time.
      const yarnRows = await this.getYarnRequirements(workOrderId, { requirements: true });
      const { unresolvedIds, ambiguousIds } = await this.resolveRequirementUnits(yarnRows.map((r: any) => r.inventoryId));
      const unitWarnings = this.buildUnitWarnings(yarnRows, unresolvedIds, ambiguousIds);
      return [...colorWarnings, ...recipeWarnings, ...unitWarnings];
    }
    const lines = await this.resolveRequirementBomLines(workOrderId, tab);
    // Trim has no Production Color mapping (one row per line against the whole order), so no colour
    // warnings — but a "Select Size" size this Work Order doesn't have is charged 0, so it is listed.
    const sizeWarnings = await this.buildSizeWarnings(lines, mfgQty, TAB_LABEL[tab]);
    const colorWarnings = isWholeOrderTab(tab) ? sizeWarnings : [...(await this.buildMappingWarnings(lines, mfgQty)), ...sizeWarnings];
    const { unresolvedIds, ambiguousIds } = await this.resolveRequirementUnits(lines.map((l: any) => l.inventoryId));
    const unitWarnings = this.buildUnitWarnings(lines.map((l: any) => ({ inventoryId: l.inventoryId, inventoryCode: null })), unresolvedIds, ambiguousIds);
    return [...colorWarnings, ...unitWarnings];
  }

  // ── Requirements grid — Yarn tab: each Fabric BOM row exploded through its OWN Fabric Card's
  // Yarn Recipe (FabricYarnRecipeLine) — the exact same data + the exact same "Calculated
  // Quantity x recipe %" formula bom-tab.tsx's yarnBreakdownFromRecipe already implements
  // client-side, ported here so this screen has one real source instead of duplicating it. Yarn
  // has no BOM of its own to resolve a source for — it is always derived FROM the Fabric source,
  // so routing through the same resolveBomLines() the Fabric tab uses is what gives Yarn the
  // correct "Work Order Fabric first, Style Card Fabric only if the Work Order has none" priority
  // automatically, with no separate Yarn-specific fallback logic needed.
  // `requirements: true` — see getMaterialRequirements. Yarn Planning keeps every Fabric line.
  async getYarnRequirements(workOrderId: number, opts: { requirements?: boolean } = {}) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const [fabricLines, mfgQty] = await Promise.all([
      opts.requirements ? this.resolveRequirementBomLines(workOrderId, 'fabric') : this.resolveBomLines(workOrderId, 'fabric'),
      this.getManufacturingQuantityTotals(workOrderId),
    ]);
    const exploded: { fabricLineId: number; yarnInventoryId: number | null; process: string | null; variant1: string | null; variant2: string | null; quantity: number; recipePercentage: number; sourceColorCardId: string | null; garmentColor: string | null; sourceConsumptionUnitId: number | null; sizeBreakdown: SizeBreakdown[] | null }[] = [];
    for (const line of fabricLines) {
      if (line.inventoryId == null) continue;
      // Color-Specific Yarn Recipe if one exists for THIS line's own Material Color, otherwise the
      // Fabric's Common/Overall recipe, otherwise neither -> [] (surfaced as a non-fatal "Yarn
      // Recipe Not Defined" warning by buildYarnRecipeWarnings below, never a silent zero/wrong
      // recipe). Keyed by the Fabric BOM line's own colorCardId — in this app's real BOM data a
      // fabric's different colors are already separate BOM lines each with their own colorCardId
      // (the same Multi-Color BOM identity resolveApplicableQuantityScopes already keys off of),
      // so resolving once per LINE here is already resolving once per COLOR for every fabric that
      // actually has distinct color-mapped BOM lines — no restructuring of the scopes loop below
      // needed. A line with no Material Color at all (genuinely common/unmapped, expanding into
      // multiple scopes below) has no per-scope color identity to look a color-specific recipe up
      // by, so it always resolves to the Common recipe for every scope — the same "common material"
      // treatment this file already gives such a line everywhere else.
      const recipeLines = await this.yarnRecipeSvc.resolveEffectiveRecipe(Number(line.inventoryId), line.colorCardId ?? null);
      if (!recipeLines.length) continue;
      // Same color-wise expansion getMaterialRequirements applies (resolveApplicableQuantityScopes
      // — see its own comment), done HERE, upstream of the Yarn Recipe math below, not downstream
      // of it: a common Fabric line must apply its OWN Yarn Recipe independently to EACH color's own
      // Fabric Requirement ("Fabric/RED -> apply Yarn Recipe independently", "Fabric/BLACK -> apply
      // the same recipe independently" — never combined-then-recipe'd, which would blend colors
      // before the recipe % even runs and lose color identity from the Yarn side entirely). The
      // recipe percentages/wastage themselves are completely unchanged — only WHICH fabric quantity
      // scope they're applied to, once per scope, changes.
      // Explicit Production Color mapping only — an unmapped/invalid coloured Fabric line produces
      // no Fabric scope, so no Yarn either (resolveApplicableQuantityScopes).
      const scopes = this.resolveApplicableQuantityScopes(line.variant2, line.colorCardId, mfgQty);
      for (const baseScope of scopes) {
        // "Select Size" on the Fabric line: only its chosen sizes, each at its own quantity (sizeScope
        // already applies the Waste %).
        const sized = this.sizeScope(line, baseScope, mfgQty);
        const scope = sized ?? baseScope;
        // Same "Applicable Quantity x Consumption" step getMaterialRequirements applies, folded in
        // before the existing Wastage/recipe-% math below so that math is completely unchanged in
        // shape — just fed the real fabric requirement instead of the raw per-unit BOM Quantity.
        const fabricRequirement = Number(line.quantity || 0) * scope.quantity;
        // Calculated Quantity = Fabric Requirement x (1 + Wastage/100) — MA_RecipeItem's single
        // combined Wastage column, the same basis BomTab's own applyWaste()/Calculated Qty column
        // uses (previously applied to the raw BOM Quantity directly; now to that same quantity once
        // it's been sized to the actual production run).
        const calculatedQty = sized ? sized.raw : fabricRequirement * (1 + Number(line.wastage || 0) / 100);
        for (const r of recipeLines) {
          const pct = Number(r.percentage);
          if (!Number.isFinite(pct) || pct <= 0) continue;
          exploded.push({
            fabricLineId: line.id,
            yarnInventoryId: r.yarnInventoryId,
            process: r.process ?? null,
            variant1: r.variant1 ?? null,
            variant2: r.variant2 ?? null,
            // RAW quantity still (in whatever Unit the source Fabric line's own Consumption was
            // entered in, e.g. GRM) — the FINAL conversion into the YARN item's own Requirement
            // Calculation Unit happens once, below, after requirementUnits is resolved against
            // e.yarnInventoryId (never here — this loop has no Yarn Requirement Unit to convert
            // into yet, and converting a per-recipe-line partial sum instead of the final quantity
            // would be the exact "convert before the calculation is complete" mistake this fix
            // exists to avoid).
            quantity: Math.round(calculatedQty * (pct / 100) * 10000) / 10000,
            // The exact resolved FabricYarnRecipeLine.percentage this row's own Requirement was
            // just computed from above — Common or Color-Specific, whichever resolveEffectiveRecipe
            // actually returned for THIS line's own colorCardId (never re-derived/guessed on the
            // frontend, never a second recipe lookup — see the DTO's own comment on why this is
            // additive/display-only and never feeds back into the Requirement math itself).
            recipePercentage: pct,
            // Yarn has no color selection of its own anywhere in this app (FabricYarnRecipeLine's
            // own variant1/variant2 are plain free text, never linked to ColorCard — confirmed
            // during the Multi-Color BOM audit) — it inherits the Fabric BOM line's REAL Material
            // Color it was exploded from ("Fabric BOM Line -> Mapped Fabric Material Color -> Fabric
            // Recipe -> Yarn Recipe -> Yarn Requirement", per the task's own flow), so a Yarn
            // requirement never loses which colored Fabric it actually came from.
            sourceColorCardId: line.colorCardId ?? null,
            garmentColor: scope.matchedColor,
            // The source Fabric line's own Consumption Unit (e.g. GRM) — carried through so the
            // final conversion below can resolve it against the YARN item's OWN per-item conversion
            // row for that same Unit (see convertRawRequirementToUnit's own comment on why the
            // target item for this lookup is always the item whose Requirement Unit is being
            // resolved into, not the source's).
            sourceConsumptionUnitId: line.unitId ?? null,
            sizeBreakdown: sized?.sizes ?? null,
          });
        }
      }
    }
    const names = await this.resolveInventoryNames(exploded.map((e) => e.yarnInventoryId));
    const colors = await this.resolveColorCards(exploded.map((e) => e.sourceColorCardId));
    // Resolved against the YARN's own inventoryId, not the source Fabric's — a Yarn requirement is
    // a quantity of yarn, so it belongs in the YARN item's own configured Requirement Calculation
    // Unit (its own Unit tab), completely independent of whatever unit the Fabric it came from uses.
    const { units: requirementUnits } = await this.resolveRequirementUnits(exploded.map((e) => e.yarnInventoryId));
    // Also resolved against the YARN's own inventoryId (paired with each row's OWN
    // sourceConsumptionUnitId — the source Fabric's Consumption Unit) — see
    // convertRawRequirementToUnit's own comment on why the item side of this lookup is always the
    // item whose Requirement Unit is being converted into.
    const consumptionUnitFactors = await this.resolveConsumptionUnitFactors(exploded.map((e) => e.yarnInventoryId));
    // Each row's OWN sourceConsumptionUnitId is a UnitItemId in the SOURCE FABRIC's own Unit Set —
    // resolved here down to its portable Code (resolveUnitCodes) BEFORE being matched against the
    // YARN item's own (different) Unit Set below. This is the actual fix for the "millions of KG/
    // BAG" bug: matching by raw UnitItemId across two different items' Unit Sets could silently miss
    // (Fabric's own "GRM" and Yarn's own "grm" are two different MD_UnitSetItem rows, confirmed live
    // — see resolveUnitCodes' own comment), leaving the raw Fabric-scale quantity unconverted and
    // then multiplied by the Yarn's own Requirement Unit factor as if it were already in the Yarn's
    // Base Unit.
    const consumptionUnitCodes = await this.resolveUnitCodes(exploded.map((e) => e.sourceConsumptionUnitId));
    return exploded.map((e, i) => {
      const color = e.sourceColorCardId ? colors.get(String(e.sourceColorCardId)) : null;
      const requirementUnit = e.yarnInventoryId != null ? requirementUnits.get(Number(e.yarnInventoryId)) ?? null : null;
      return {
        // Yarn rows are never individually edited (see the two wrapper methods' own comments), so a
        // plain positional suffix is sufficient here — unlike getMaterialRequirements' own ids,
        // nothing needs to decode this back to a real line.
        id: `${e.fabricLineId}-${i}`,
        inventoryId: e.yarnInventoryId,
        inventoryCode: e.yarnInventoryId != null ? names.get(Number(e.yarnInventoryId))?.code ?? null : null,
        inventoryName: e.yarnInventoryId != null ? names.get(Number(e.yarnInventoryId))?.name ?? null : null,
        process: e.process,
        variant1: e.variant1,
        variant1Explanation: null,
        variant2: e.variant2,
        variant2Explanation: null,
        // Material Color — inherited from the source Fabric BOM line (see comment above), same new
        // additive field shape as getMaterialRequirements.
        colorCardId: e.sourceColorCardId,
        colorCode: color?.code ?? null,
        colorName: color?.name ?? null,
        // Response shape kept to exactly {id,code,name,unitItemId} — see getMaterialRequirements'
        // own identical comment.
        requirementUnit: requirementUnit ? { id: requirementUnit.id, code: requirementUnit.code, name: requirementUnit.name, unitItemId: requirementUnit.unitItemId } : null,
        // Additive, display-only — the real FabricYarnRecipeLine.percentage this row was actually
        // computed from (see the exploded-row comment above for exactly which one/why). Never used
        // in the Requirement math itself (that already happened, above, via `e.quantity`) — a
        // frontend consumer must never recompute Requirement from this, only display it alongside.
        recipePercentage: e.recipePercentage,
        garmentColor: e.garmentColor,
        // The Fabric line's "Select Size" sizes this Yarn row was charged for (null = every size).
        sizeBreakdown: e.sizeBreakdown,
        // e.quantity is still the RAW exploded quantity (Fabric Requirement x Wastage x Recipe %,
        // in the source Fabric's own Consumption Unit) — converted here, once, into the YARN item's
        // own configured Requirement Calculation Unit, exactly the same final-step-only rule
        // getMaterialRequirements applies to Fabric/Trim (see that method's own comment).
        quantity: Math.round(this.convertRawRequirementToUnit(e.quantity, e.yarnInventoryId, e.sourceConsumptionUnitId != null ? consumptionUnitCodes.get(Number(e.sourceConsumptionUnitId)) ?? null : null, requirementUnit, consumptionUnitFactors) * 10000) / 10000,
      };
    });
  }

  private async getRequirementRows(workOrderId: number, tab: RequirementTab) {
    return tab === 'yarn'
      ? this.getYarnRequirements(workOrderId, { requirements: true })
      : this.getMaterialRequirements(workOrderId, tab, { requirements: true });
  }

  // ── Total Requirements Table — GROUP BY InventoryId SUM(Quantity) over the rows above. A pure
  // aggregation of already-real data, not an invented business formula (no calculation logic for
  // this exists anywhere in the codebase — confirmed via exhaustive grep).
  // ── Multi-Color BOM -> Color-Wise Requirement Calculation ──────────────────────────────────────
  // Total Requirements now key on (InventoryId, Material Color, Production Color) — NOT InventoryId
  // alone, and NOT Material Color alone either (see the Color-Wise Requirement Calculation global
  // rule this fix implements: "F1 + RED / F1 + BLACK / F1 + ORANGE must be independent records").
  // Material Color = colorCardId (the real ColorCard FK, "Choose Color"); Production Color =
  // Variant2, always included now whenever it's set — this is the fix for a real bug this exact
  // feature's own color-wise expansion exposed: a COMMON material (getMaterialRequirements now
  // expands it into one row per Production Color, each carrying its OWN Variant2) that ALSO happens
  // to have a real Material Color assigned used to collapse straight back into ONE grouped row here,
  // because the previous version of this key treated Material Color and Variant2 as mutually
  // exclusive alternatives (colorCardId present -> Variant2 ignored entirely) rather than both being
  // part of one row's identity — silently re-merging the exact color-split rows the expansion had
  // just produced, right at the Total Requirements/Save boundary. A Variant1-only line (no
  // colorCardId, no Variant2 — a genuinely common, ungrouped legacy line) still keys on Variant1
  // alone, unchanged. NOTE: this intentionally supersedes this method's own earlier "two colored
  // rows that legitimately share the same Material Color still consolidate into one total" rule —
  // under the Color-Wise Requirement Calculation's own explicit instruction, Production Color
  // identity must never be silently discarded by aggregation, even when two rows share one Material
  // Color. Rows saved under the PREVIOUS key format simply won't re-match until their next Save
  // (see getSavedRequirements' own comment on why that's safe, not destructive) — the same
  // documented, non-corrupting re-keying precedent this table already established once before.
  //
  // The ONE grouping key both getTotalRequirements (what gets summed into a single row) and
  // save() (what gets persisted as ONE MA_Requirement row) already agreed on — extracted here so
  // getSavedRequirements below can match a live, freshly-recomputed row back to its own
  // already-saved record using the EXACT same identity, never a second/divergent one.
  //
  // `r.id` is used as the LAST-RESORT disambiguator only — a row with no InventoryId, no Material
  // Color, and no Variant-1/Variant-2 text at all (a genuinely blank/degenerate BOM line) has
  // nothing else to key on. It must never be used when a real identity (Material Color and/or
  // Variant-1/Variant-2) IS available: `r.id` means something completely different across two
  // separate calls to this function — a live row's `id` is that BOM line's own real id (or, for a
  // color-expanded common line, a composite `${lineId}::${color}` — see getMaterialRequirements'
  // own comment), while a saved row's `id` is MA_Requirement's own freshly-generated RecId — so
  // keying on it whenever InventoryId happened to be null meant a color-specific line with no
  // linked Inventory Card could NEVER be matched back to its own saved record after a reload, which
  // is what originally caused Consumption/Applicable Qty to read as saved-but-unmatched. A fixed
  // `no-item` placeholder keeps the SAME key across both calls whenever a real identity exists.
  private requirementGroupKey(r: { inventoryId: any; id: any; variant1?: any; variant2?: any; colorCardId?: any }): string {
    const variant1Key = String(r.variant1 || '').trim().toLowerCase();
    const variant2Key = String(r.variant2 || '').trim().toLowerCase();
    const materialColorKey = r.colorCardId ? `c:${r.colorCardId}` : '';
    const identityKey = [materialColorKey, variant1Key ? `v1:${variant1Key}` : '', variant2Key ? `v2:${variant2Key}` : '']
      .filter(Boolean)
      .join('|');
    const itemKey = r.inventoryId != null ? String(r.inventoryId) : (identityKey ? 'no-item' : `unresolved-${r.id}`);
    return `${itemKey}${identityKey ? `|${identityKey}` : ''}`;
  }

  // ── Color-Wise Requirement rows — one row per (Item, Material Color, Production Color) group,
  // via requirementGroupKey. This is the PERSISTENCE-GRANULARITY view: what save() writes as
  // independent MA_Requirement records, and what a saved row is matched back to on reload (see
  // getSavedRequirements). NOT the same thing as the "Total Requirements Table" the Requirements
  // screen itself renders — see getTotalRequirements' own comment on why those are two genuinely
  // different views, matching the legacy reference screen's own two-grid structure.
  private async getColorWiseRequirements(workOrderId: number, tab: RequirementTab) {
    const rows = await this.getRequirementRows(workOrderId, tab);
    const byGroup = new Map<string, {
      id: string; inventoryId: any; inventoryCode: any; inventoryName: any; quantity: number;
      colorCardId: string | null; colorCode: string | null; colorName: string | null;
      requirementUnit: { id: number; code: string; name: string } | null;
      variant1: string | null; productionColor: string | null; consumptionUnitCode: string | null; process: string | null;
    }>();
    for (const r of rows) {
      const key = this.requirementGroupKey(r as any);
      const existing = byGroup.get(key);
      if (existing) existing.quantity += Number(r.quantity) || 0;
      else byGroup.set(key, {
        id: key, inventoryId: r.inventoryId, inventoryCode: r.inventoryCode, inventoryName: r.inventoryName, quantity: Number(r.quantity) || 0,
        colorCardId: (r as any).colorCardId ?? null, colorCode: (r as any).colorCode ?? null, colorName: (r as any).colorName ?? null,
        // Same resolved unit for every row a group ever merges — requirementUnit is a pure function
        // of inventoryId (resolveRequirementUnits), and requirementGroupKey always includes
        // inventoryId, so every row landing in this SAME group is, by construction, for the SAME
        // item and therefore already carries the SAME requirementUnit. Never mixes KG-resolved and
        // GRM-resolved quantities into one SUM — there is structurally no way for two different
        // resolved units to reach the same group key.
        requirementUnit: (r as any).requirementUnit ?? null,
        // Display-only (the Order Form report's "Variants" column); never part of the grouping.
        variant1: (r as any).variant1 ?? null,
        productionColor: (r as any).garmentColor ?? null,
        // The unit the quantity stays in when the item has no Requirement Calculation unit (Fabric/Trim).
        consumptionUnitCode: (r as any).consumptionUnit?.code ?? null,
        process: (r as any).process ?? null,
      });
    }
    return Array.from(byGroup.values());
  }

  // ── Order Form report (work-order-order-form.service.ts) — one Requirement Detail section ─────
  // The rows last SAVED for this tab (MA_Requirement) when the tab has any, else the live
  // color-wise calculation the Requirements screen shows before its first Save — `source` says
  // which. Saved quantities are printed as stored, never recomputed. Read-only. A saved row that no
  // current calculated line matches (e.g. a line no longer mapped to a Production Color) is kept,
  // flagged `stale: true` (`staleCount` totals them) — it stays until the user Saves or Deletes.
  async getRequirementDetail(workOrderId: number, tab: RequirementTab) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const requirementType = REQUIREMENT_TYPE[tab];
    const [savedRaw, live] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId" as id, "InventoryId" as "inventoryId", "ColorCardId" as "colorCardId", "Quantity" as quantity, "RequirementGroup" as "requirementGroup"
        FROM "MA_Requirement"
        WHERE "RequirementType" = ${requirementType}
          AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
          AND "IsDeleted" = 0
        ORDER BY "RecId"
      `),
      this.getColorWiseRequirements(workOrderId, tab),
    ]);
    const saved = sanitizeRawRow(savedRaw) as any[];
    // Same identity save() persisted into RequirementGroup (requirementGroupKey, sliced to 100).
    const liveByGroup = new Map(live.map((r) => [String(r.id).slice(0, 100), r]));
    // Base units: a manual row's unit when its item has no Requirement Calculation unit.
    const manualBase = await this.resolveBaseUnits(saved.filter((s) => isManualGroup(s.requirementGroup)).map((s) => (s.inventoryId != null ? Number(s.inventoryId) : null)));
    // Only manual rows saved (the calculation never run): the calculated part is still the live one.
    const onlyManual = saved.length > 0 && saved.every((s) => isManualGroup(s.requirementGroup));
    const base = saved.length && !onlyManual
      ? saved.map((s) => {
        if (isManualGroup(s.requirementGroup)) {
          const inv = s.inventoryId != null ? Number(s.inventoryId) : null;
          return { inventoryId: inv, colorCardId: s.colorCardId ?? null, quantity: Number(s.quantity) || 0, variant1: null, productionColor: null,
            consumptionUnitCode: inv != null ? manualBase.get(inv)?.code ?? null : null, process: null, stale: false };
        }
        const match = s.requirementGroup ? liveByGroup.get(String(s.requirementGroup)) : undefined;
        return {
          inventoryId: s.inventoryId != null ? Number(s.inventoryId) : null,
          colorCardId: s.colorCardId ?? null,
          quantity: Number(s.quantity) || 0,
          variant1: match?.variant1 ?? null,
          productionColor: match?.productionColor ?? null,
          consumptionUnitCode: match?.consumptionUnitCode ?? null,
          process: match?.process ?? null,
          stale: !match,
        };
      })
      : [...live.map((r) => ({
        inventoryId: r.inventoryId != null ? Number(r.inventoryId) : null,
        colorCardId: r.colorCardId,
        quantity: r.quantity,
        variant1: r.variant1,
        productionColor: r.productionColor,
        consumptionUnitCode: r.consumptionUnitCode,
        process: r.process,
        stale: false,
      })), ...saved.map((s) => {
        const inv = s.inventoryId != null ? Number(s.inventoryId) : null;
        return { inventoryId: inv, colorCardId: s.colorCardId ?? null, quantity: Number(s.quantity) || 0, variant1: null, productionColor: null,
          consumptionUnitCode: inv != null ? manualBase.get(inv)?.code ?? null : null, process: null, stale: false };
      })];

    const ids = base.map((r) => r.inventoryId);
    const [names, colors, { units }, unitFactors] = await Promise.all([
      this.resolveInventoryNames(ids),
      this.resolveColorCards(base.map((r) => r.colorCardId)),
      this.resolveRequirementUnits(ids),
      this.resolveConsumptionUnitFactors(ids),
    ]);
    // Yarn: the Knitting / Dye Waste % its Yarn Recipe lines define (the recipe each Fabric line of
    // this Work Order actually resolves to), and Bags = the quantity converted through the yarn's own
    // BAG unit (IM_ItemUnitItemSize) — blank when the yarn has no Requirement or BAG unit.
    const yarnWaste = new Map<number, { waste: Set<number>; dye: Set<number> }>();
    if (tab === 'yarn') {
      for (const line of await this.resolveRequirementBomLines(workOrderId, 'fabric')) {
        if (line.inventoryId == null) continue;
        for (const r of await this.yarnRecipeSvc.resolveEffectiveRecipe(Number(line.inventoryId), line.colorCardId ?? null)) {
          if (r.yarnInventoryId == null) continue;
          const w = yarnWaste.get(r.yarnInventoryId) ?? { waste: new Set<number>(), dye: new Set<number>() };
          w.waste.add(Number(r.wastePct) || 0);
          w.dye.add(Number(r.dyeWastagePct) || 0);
          yarnWaste.set(r.yarnInventoryId, w);
        }
      }
    }
    const rows = base.map((r) => {
      const unit = r.inventoryId != null ? units.get(r.inventoryId) ?? null : null;
      const bag = r.inventoryId != null ? unitFactors.get(`${r.inventoryId}:BAG`) : undefined;
      const waste = r.inventoryId != null ? yarnWaste.get(r.inventoryId) : undefined;
      return {
        inventoryId: r.inventoryId,
        inventoryCode: r.inventoryId != null ? names.get(r.inventoryId)?.code ?? null : null,
        inventoryName: r.inventoryId != null ? names.get(r.inventoryId)?.name ?? null : null,
        colorName: r.colorCardId ? colors.get(String(r.colorCardId))?.name ?? null : null,
        variant1: r.variant1,
        productionColor: r.productionColor,
        process: r.process,
        unit: unit?.code ?? r.consumptionUnitCode ?? null,
        quantity: Math.round(r.quantity * 10000) / 10000,
        stale: r.stale,
        ...(tab === 'yarn' ? {
          wastePct: waste ? [...waste.waste] : [],
          dyeWastagePct: waste ? [...waste.dye] : [],
          bags: unit && bag && unit.code?.toUpperCase() !== 'BAG'
            ? Math.round(applyUnitFactor(toBaseAmount(r.quantity, unit.unitFactor, unit.unitDivisor), bag.unitFactor, bag.unitDivisor) * 100) / 100
            : null,
        } : {}),
      };
    });
    return { source: saved.length && !onlyManual ? ('saved' as const) : ('calculated' as const), rows, staleCount: rows.filter((r) => r.stale).length };
  }

  // ── Total Requirements Table — matches the legacy reference screen exactly: GROUP BY Inventory
  // Code, SUM(Required), ONE row per distinct material — no Material Color/Production Color
  // breakdown in this table at all (verified against the legacy screen's own "Total Requirements
  // Table": 3 rows, one per Inventory Code, e.g. two color-specific Requirements-grid rows for the
  // same Fabric Card — 180.1033 + 2,836.4920 — summed into that ONE material's single 3,016.5953
  // total row; a material with only one Requirements-grid row shows that same figure unchanged).
  // The per-color/per-Material-Color DETAIL lives in the separate Requirements grid above this one
  // (getMaterialRequirements/getYarnRequirements — unchanged, already color-wise since the earlier
  // Color-Wise Requirement Calculation fix) and in the independently-persisted MA_Requirement
  // records (getColorWiseRequirements/save, also unchanged) — this table was previously
  // interleaving that same per-color detail (plus a separate "Cumulative Total" row) into itself,
  // which the legacy screen never does; this is the one difference this fix corrects.
  async getTotalRequirements(workOrderId: number, tab: RequirementTab) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const colorWiseRows = await this.getColorWiseRequirements(workOrderId, tab);
    const byItem = new Map<string, {
      id: string; inventoryId: any; inventoryCode: any; inventoryName: any; quantity: number;
      requirementUnit: { id: number; code: string; name: string } | null;
    }>();
    for (const r of colorWiseRows) {
      // Grouped purely by inventoryId, exactly like the legacy screen — and, exactly like the
      // grouping above, always unit-safe by construction: requirementUnit is resolved solely from
      // inventoryId, so every row this SUM ever combines for the same key already shares the same
      // resolved unit. Never silently adds a KG-resolved quantity to a GRM-resolved one — there is
      // no code path by which two different units could land in the same `key` here.
      const key = r.inventoryId != null ? String(r.inventoryId) : `unresolved:${r.id}`;
      const existing = byItem.get(key);
      if (existing) existing.quantity += r.quantity;
      else byItem.set(key, { id: key, inventoryId: r.inventoryId, inventoryCode: r.inventoryCode, inventoryName: r.inventoryName, quantity: r.quantity, requirementUnit: r.requirementUnit });
    }
    // Manual rows count in the total too (user decision 2026-12-29: a separate row, added to the item's total).
    for (const r of await this.manualRequirementRows(await this.manualRecords(workOrderId, tab))) {
      const key = r.inventoryId != null ? String(r.inventoryId) : `unresolved:${r.id}`;
      const existing = byItem.get(key);
      if (existing) existing.quantity = Math.round((existing.quantity + r.quantity) * 10000) / 10000;
      else byItem.set(key, { id: key, inventoryId: r.inventoryId, inventoryCode: r.inventoryCode, inventoryName: r.inventoryName, quantity: r.quantity, requirementUnit: r.requirementUnit });
    }
    return Array.from(byItem.values());
  }

  // ── Requirement Locking ──────────────────────────────────────────────────────────────────────
  // Reuses the 3 real, pre-existing per-type lock-flag column triples on MA_WorkOrder — NOT a new
  // lock system. save() below already WRITES IsRequirementLocked/RequirementLockedAt/
  // RequirementLockedBy (Fabric), IsTRequirementLocked/T.../T... (Trim), IsYRequirementLocked/
  // Y.../Y... (Yarn) on every successful save; this section is what finally reads them back and
  // exposes real lock/unlock actions, rather than adding a second, parallel lock mechanism. The
  // *LockedBy columns were widened from integer to text in this same change (see migration
  // 20260909120000) — the previous integer typing could never hold this app's real (UUID) user
  // id, so no lock has ever actually recorded who set it; this is a correctness fix to already-
  // existing columns, not new schema.
  private lockColumns(tab: RequirementTab) {
    return tab === 'yarn'
      ? { isLocked: Prisma.raw('"IsYRequirementLocked"'), lockedAt: Prisma.raw('"YRequirementLockedAt"'), lockedBy: Prisma.raw('"YRequirementLockedBy"') }
      : tab === 'trim'
      ? { isLocked: Prisma.raw('"IsTRequirementLocked"'), lockedAt: Prisma.raw('"TRequirementLockedAt"'), lockedBy: Prisma.raw('"TRequirementLockedBy"') }
      // Ornament's own lock (migration 20261223010000) — never shares Trim's.
      : tab === 'ornament'
      ? { isLocked: Prisma.raw('"IsORequirementLocked"'), lockedAt: Prisma.raw('"ORequirementLockedAt"'), lockedBy: Prisma.raw('"ORequirementLockedBy"') }
      : { isLocked: Prisma.raw('"IsRequirementLocked"'), lockedAt: Prisma.raw('"RequirementLockedAt"'), lockedBy: Prisma.raw('"RequirementLockedBy"') };
  }

  private tabLabel(tab: RequirementTab) {
    return TAB_LABEL[tab];
  }

  // Mirrors RolesGuard's own permission-check query (Role -> RolePermission -> Permission via
  // UserRole) — the same Role/Permission/UserRole tables and shape the rest of the app's
  // authorization already uses, not a second permission system. RolesGuard itself enforces the
  // dedicated lock/unlock ROUTES (see the controller's @Permissions decorators); this is used
  // where a MUTATING action (Calculate/Save/Delete) needs to ask "if this Requirement turns out
  // to be locked, is the CALLER unlock-authorized" from inside the service layer, and where the
  // lock-status endpoint needs to tell the frontend whether the CURRENT viewer could unlock it.
  private async userHasPermission(userId: string, module: string, action: string): Promise<boolean> {
    return (await userGrants(this.prisma, userId)).permissions.has(`${module}:${action}`);
  }

  // Real DB round trip, scoped to this exact Work Order + Requirement type — never global state.
  // lockedBy is resolved from the stored user id back to a real {id, name} via the same Prisma
  // User table auth already uses (request.user, via JwtStrategy), not a second user directory.
  async getLockStatus(workOrderId: number, tab: RequirementTab, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    await this.workOrderSvc.get(workOrderId);
    const c = this.lockColumns(tab);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ${c.isLocked} as "isLocked", ${c.lockedAt} as "lockedAt", ${c.lockedBy} as "lockedBy"
      FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId}
    `);
    const row = rows[0];
    const isLocked = !!(row?.isLocked && Number(row.isLocked) === 1);
    let lockedByUser: { id: string; name: string } | null = null;
    if (isLocked && row.lockedBy) {
      lockedByUser = await this.prisma.user.findUnique({ where: { id: row.lockedBy }, select: { id: true, name: true } });
    }
    return {
      isLocked,
      lockedAt: isLocked ? row.lockedAt : null,
      lockedBy: isLocked ? (lockedByUser ?? (row.lockedBy ? { id: row.lockedBy, name: 'Unknown user' } : null)) : null,
      canUnlock: isLocked ? await this.userHasPermission(currentUserId, 'requirements', 'unlock') : false,
      // Symmetric with canUnlock — lets the frontend show/enable "Lock Requirement" only for a
      // caller who is actually route-level authorized to reach POST .../lock (same permission
      // check RolesGuard itself enforces there), instead of letting anyone click it and only
      // finding out via a failed request.
      canLock: !isLocked ? await this.userHasPermission(currentUserId, 'requirements', 'lock') : false,
    };
  }

  // Route-level @Permissions({module:'requirements',action:'lock'}) already gates who can even
  // reach this method — see the controller. "Already locked" is checked against the DATABASE's
  // current state (not any frontend-supplied assumption), satisfying "check is not already
  // locked" and the multi-user-safety requirement in one place.
  async lockRequirement(workOrderId: number, tab: RequirementTab, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const status = await this.getLockStatus(workOrderId, tab, currentUserId);
    if (status.isLocked) {
      throw new ConflictException(`${this.tabLabel(tab)} Requirement is already locked${status.lockedBy ? ` by ${status.lockedBy.name}` : ''}.`);
    }
    const c = this.lockColumns(tab);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_WorkOrder" SET ${c.isLocked} = 1, ${c.lockedAt} = now(), ${c.lockedBy} = ${currentUserId}
      WHERE "RecId" = ${workOrderId}
    `);
    return this.getLockStatus(workOrderId, tab, currentUserId);
  }

  // Route-level @Permissions({module:'requirements',action:'unlock'}) is the primary enforcement
  // (this is "the most important rule" per the task — NOT every user can unlock). The in-method
  // check below is kept too so unlockRequirement() stays safe to call even if a future second
  // route ever reached it without going through the guard.
  async unlockRequirement(workOrderId: number, tab: RequirementTab, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const allowed = await this.userHasPermission(currentUserId, 'requirements', 'unlock');
    if (!allowed) throw new ForbiddenException('You do not have permission to unlock Requirements.');
    const status = await this.getLockStatus(workOrderId, tab, currentUserId);
    if (!status.isLocked) throw new ConflictException(`${this.tabLabel(tab)} Requirement is not locked.`);
    const c = this.lockColumns(tab);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_WorkOrder" SET ${c.isLocked} = 0, ${c.lockedAt} = NULL, ${c.lockedBy} = NULL
      WHERE "RecId" = ${workOrderId}
    `);
    return this.getLockStatus(workOrderId, tab, currentUserId);
  }

  // Called at the top of every mutating Requirement action (Calculate/Save/Delete/Delete All).
  // Re-reads the PERSISTED lock state fresh on every call — never trusts frontend/stale state, so
  // a second user's stale-open tab is rejected based on the real, current database row (Step 8 /
  // multi-user safety).
  //
  // IMPORTANT: a locked Requirement blocks EVERY mutation unconditionally, including a caller who
  // currently holds requirements:unlock permission. An earlier version of this method let an
  // unlock-authorized caller silently bypass the lock on ANY mutating call — which meant Calculate
  // (and Save/Delete) appeared to ignore the lock entirely whenever tested by an admin/manager
  // account, since that account legitimately holds unlock permission. That was a real, reported
  // defect, not a deliberate feature: the ONLY path past a lock is now to explicitly call
  // unlockRequirement() first (itself still gated by requirements:unlock — see the controller's
  // own @Permissions on POST .../unlock), which clears isLocked in the database; every mutation
  // here always re-reads that same fresh, real DB state, so once actually unlocked, all of
  // Calculate/Save/Delete/Delete All work normally again with zero special-casing.
  private async assertMutationAllowed(workOrderId: number, tab: RequirementTab, currentUserId: string) {
    const status = await this.getLockStatus(workOrderId, tab, currentUserId);
    if (!status.isLocked) return;
    throw new ForbiddenException(`${this.tabLabel(tab)} Requirement is locked${status.lockedBy ? ` by ${status.lockedBy.name}` : ''} and cannot be modified. Unlock it first.`);
  }

  // "Calculate" — a pure preview/refresh (no persistence side effect); Save below is what
  // actually writes MA_Requirement. Matches the reference screen's own two-step Calculate-then-
  // Save workflow.
  async calculate(workOrderId: number, tab: RequirementTab, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    return this.getTotalRequirements(workOrderId, tab);
  }

  // Delete ONE selected Requirement record (soft-delete, matching MA_Requirement's own existing
  // IsDeleted convention — the same one save()'s own delete-then-recreate already uses; not a new
  // deletion mechanism). `recordId` is a real MA_Requirement.RecId — see getSavedRequirements'
  // own `id` field, which is exactly this. Scoped to (RecId AND RequirementType AND this Work
  // Order's own items) so a caller can never delete a record belonging to a different Work Order
  // or a different Requirement type by guessing/reusing an id. This REPLACES a previous version of
  // this method that took no id at all and bulk-deleted every saved record of the type — which is
  // exactly the "Delete" action was wired to a misleading "delete everything, not just the
  // selected row" confirmation and endpoint; fixed by giving Delete a real target instead.
  async deleteRequirement(workOrderId: number, tab: RequirementTab, recordId: number, currentUserId: string, companyId?: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const workOrder = await this.workOrderSvc.get(workOrderId);
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    const requirementType = REQUIREMENT_TYPE[tab];
    // Last valid state before deletion (Section 3/4) — the raw persisted MA_Requirement row is
    // captured BEFORE the soft-delete below, not a live requery of it afterward.
    const beforeRows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "MA_Requirement"
      WHERE "RecId" = ${recordId} AND "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND "IsDeleted" = 0
    `);
    const affected = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_Requirement" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${Number(currentUserId) || 1}
      WHERE "RecId" = ${recordId}
        AND "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND "IsDeleted" = 0
    `);
    if (Number(affected) === 0) {
      throw new NotFoundException(`${this.tabLabel(tab)} Requirement record not found — it may already be deleted, or belong to a different Work Order/type.`);
    }
    if (companyId && beforeRows.length) {
      await this.audit.recordSafe({
        userId: currentUserId,
        companyId,
        screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_Requirement',
        entityId: String(recordId),
        parentEntityType: 'MA_WorkOrder',
        parentEntityId: String(workOrderId),
        parentDocumentNo: (workOrder as any)?.workOrderNo,
        action: AUDIT_ACTIONS.DELETE,
        documentNo: (workOrder as any)?.workOrderNo,
        before: { [`${this.tabLabel(tab)} Requirement (MA_Requirement)`]: sanitizeRawRow(beforeRows)[0] },
      });
    }
    return { message: `${this.tabLabel(tab)} Requirement record deleted.` };
  }

  // Delete All Records — scoped to exactly ONE Requirement type (whichever screen/tab the caller
  // is on), never the other two. This REPLACES a previous version of this method that deleted
  // every MA_Requirement row for the Work Order regardless of type — a real, reported bug: opening
  // Fabric Requirements and clicking "Delete All" silently wiped out that Work Order's Trim and
  // Yarn records too, even though the confirmation dialog and button both only ever talked about
  // "this screen". Fixed the exact same way deleteRequirement (single-record delete, just above)
  // already scopes its own DELETE: by real `RequirementType` on MA_Requirement — REQUIREMENT_TYPE
  // is this file's own existing fabric/yarn/trim convention, reused here, not a new field/table.
  // Lock check also narrowed to match: only THIS tab's own lock is consulted
  // (assertMutationAllowed — the same helper every other mutation on this tab already uses), so
  // Fabric Delete All is no longer blocked by Trim or Yarn being locked, and vice versa.
  async deleteAllRequirements(workOrderId: number, tab: RequirementTab, currentUserId: string, companyId?: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const workOrder = await this.workOrderSvc.get(workOrderId);
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    const requirementType = REQUIREMENT_TYPE[tab];
    const beforeRows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT * FROM "MA_Requirement"
      WHERE "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND "IsDeleted" = 0
    `);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_Requirement" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${Number(currentUserId) || 1}
      WHERE "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND "IsDeleted" = 0
    `);
    if (companyId && beforeRows.length) {
      await this.audit.recordSafe({
        userId: currentUserId,
        companyId,
        screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'MA_Requirement',
        entityId: String(workOrderId),
        parentEntityType: 'MA_WorkOrder',
        parentEntityId: String(workOrderId),
        parentDocumentNo: (workOrder as any)?.workOrderNo,
        action: AUDIT_ACTIONS.DELETE,
        documentNo: (workOrder as any)?.workOrderNo,
        before: { [`${this.tabLabel(tab)} Requirements (MA_Requirement, all)`]: sanitizeRawRow(beforeRows) },
      });
    }
    return { message: `${this.tabLabel(tab)} Requirement records deleted.` };
  }

  // ── Transaction Details ──────────────────────────────────────────────────────────────────────
  // IM_ReceiptItem.WorkOrderReceiptItemId is a real, pre-existing column on this table (confirmed
  // via information_schema — already listed in inventory-receipt.service.ts's own ITEM_COLUMNS,
  // additive/read-only there, never written by the existing receipt UI) — the most direct
  // existing link from a receipt line back to a Work Order line. A second, also-real junction
  // table, MA_WorkOrderItemReceipt (WorkOrderReceiptItemId/InventoryReceiptItemId/Quantity), also
  // exists and is currently empty with no writer anywhere either. Genuine ambiguity: neither link
  // has ever been populated by any existing code path in this codebase, so which one the legacy
  // system actually used cannot be confirmed here — this query joins through the direct
  // IM_ReceiptItem column (the simpler, one-hop reading) and is documented as such; see the final
  // report's "genuine missing DB/business logic" note.
  // `inventoryId`/`colorCardId` are optional — omitted (the default), every receipt linked to
  // this Work Order is returned exactly as before. When a caller clicks a specific item on the
  // Requirements/Total Requirements grid, both (or just inventoryId, for a Material Color-less
  // row) are passed through to scope this down to receipts for exactly that material, using
  // IM_ReceiptItem's own real InventoryId/ColorCardId columns (confirmed via information_schema
  // — the same physical columns this table already carries for every other receipt screen).
  //
  // `receiptId` (IM_Receipt.RecId, the real header primary key — additive, every existing
  // consumer that doesn't read it is unaffected) lets the frontend open the EXACT persisted
  // receipt this row came from via the existing inventory-receipts screen's own real
  // `?id=<receiptId>&mode=view|edit&receiptType=<receiptType>` convention (the same one
  // receipt-menu.ts's own openReceipt/openSubcontractReceipt already navigate to) — never a
  // second lookup by ReceiptNo/DocumentNo/date, none of which are guaranteed unique.
  //
  // `exactColor` (Fabric Planning): a row WITHOUT a Material Color lists only receipt lines without
  // one, the same (Work Order, Item, Material Color) scope its receipt columns are summed over
  // (fabric-planning.service.ts). Off by default: no Material Color means every color, as before.
  async getTransactionDetails(workOrderId: number, inventoryId?: number, colorCardId?: string, exactColor = false) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const itemIds = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId} AND "IsDeleted" = 0
    `);
    const ids = itemIds.map((r) => Number(r.id));
    if (!ids.length) return [];
    const filters = [Prisma.sql`ri."WorkOrderReceiptItemId" IN (${Prisma.join(ids)})`, Prisma.sql`ri."IsDeleted" = 0`];
    if (inventoryId != null) filters.push(Prisma.sql`ri."InventoryId" = ${inventoryId}`);
    if (colorCardId) filters.push(Prisma.sql`ri."ColorCardId" = ${colorCardId}`);
    else if (exactColor && inventoryId != null) filters.push(Prisma.sql`ri."ColorCardId" IS NULL`);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT
        ri."RecId" as id,
        ri."InventoryId" as "inventoryId",
        ri."ColorCardId" as "colorCardId",
        r."RecId" as "receiptId",
        r."ReceiptDate" as "receiptDate",
        r."ReceiptType" as "receiptType",
        st."SubcontractTypeName" as subcontractor,
        r."ReceiptNo" as "receiptNo",
        r."DocumentNo" as "documentNo",
        wh."WarehouseCode" as warehouse,
        ri."PartyNo" as "partyNo",
        ri."SpecialCode" as "specialCode",
        ri."Explanation" as explanation,
        acc."CurrentAccountCode" as "currentAccountCode",
        acc."CurrentAccountName" as "currentAccountName",
        ri."GrossQuantity" as "grossQuantity",
        ri."Quantity" as quantity,
        ri."Quantity" as "receiptQuantity"
      FROM "IM_ReceiptItem" ri
      JOIN "IM_Receipt" r ON r."RecId" = ri."InventoryReceiptId" AND r."IsDeleted" = 0
        AND r."CompanyId" = ${(await currentLegacyCompany(this.prisma)).legacyCompanyId}
      LEFT JOIN "MD_SubcontractType" st ON st."RecId" = r."SubcontractTypeId"
      LEFT JOIN "FI_Account" acc ON acc."RecId" = r."CurrentAccountId"
      LEFT JOIN "IM_Warehouse" wh ON wh."RecId" = r."InWarehouseId"
      WHERE ${Prisma.join(filters, ' AND ')}
      ORDER BY r."ReceiptDate" DESC
    `);
    return sanitizeRawRow(rows);
  }

  // ── Save — delete-then-insert into MA_Requirement for this (workOrderId, tab), matching this
  // codebase's own established BOM-line upsert idiom (StyleBomLine/SampleBomLine/MA_RecipeItem
  // above all delete-all-then-recreate) — guarantees no duplicate rows on a repeated Save by
  // construction.
  //
  // IMPORTANT correction made alongside the new Lock/Unlock feature below: this method used to
  // unconditionally SET IsRequirementLocked/IsTRequirementLocked/IsYRequirementLocked = 1 (plus
  // LockedAt/LockedBy) at the end of every single successful save, regardless of anything the
  // user asked for. Nothing in the codebase ever read those columns back (confirmed via a whole-
  // repo grep), so this was silent, inert write-only behavior — but it is exactly the wrong thing
  // to keep once these columns back a REAL, explicit Lock action: with it left in place, the very
  // next Calculate->auto-save (routine, expected behavior) would immediately re-lock a Requirement
  // the user had just explicitly unlocked, and would lock every Requirement after its first-ever
  // save, breaking normal iterative use. Locking is now ONLY ever set by lockRequirement() below,
  // triggered ONLY by an explicit user action — save() no longer touches these columns at all,
  // it only respects them via assertMutationAllowed() just below.
  async save(workOrderId: number, tab: RequirementTab, userId: number, currentUserId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    await this.workOrderSvc.get(workOrderId);
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    // Persists at Color-Wise Requirement granularity (getColorWiseRequirements — one real record
    // per Item+Material Color/Production Color group), NOT getTotalRequirements' own pure
    // per-Item aggregate (that method now matches the legacy screen's "Total Requirements Table"
    // exactly — see its own comment — and would silently combine every color into ONE persisted
    // row, undoing the Color-Wise Requirement Calculation fix and double-counting nothing but also
    // recording nothing useful once more than one color is in play).
    const totals = await this.getColorWiseRequirements(workOrderId, tab);
    const requirementType = REQUIREMENT_TYPE[tab];
    const toDb = buildDbValueCoercer(await getColumnTypeMap(this.prisma, REQUIREMENT_TABLE));

    // Manual rows stay: Save replaces only what the calculation produces.
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_Requirement" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userId}
      WHERE "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND "IsDeleted" = 0 AND ${NOT_MANUAL}
    `);

    const itemIdRows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId} AND "IsDeleted" = 0 ORDER BY "ItemOrderNo", "RecId" LIMIT 1
    `);
    const workOrderItemId = itemIdRows[0]?.id;
    if (workOrderItemId != null) {
      for (const t of totals) {
        const inventoryId = toDb('InventoryId', t.inventoryId);
        const quantity = toDb('Quantity', t.quantity);
        // ColorCardId (Material Color) — the real FK, sole source of truth for identity; a live
        // ColorCard lookup on read (getSavedRequirements) resolves its Code/Name for display, so
        // there is no need to also cram a denormalized label into Variant1 here (MA_Requirement's
        // real column is varchar(25) — a real ColorCard code/name can exceed that, which silently
        // aborted this insert loop partway through before this fix; left NULL/unused instead,
        // matching this column's own pre-existing "never written" state).
        //
        // RequirementGroup (a real, pre-existing varchar(100) column — confirmed via information_
        // schema, unused anywhere else in this codebase) stores `t.id`: getTotalRequirements' own
        // grouping key for this exact row (requirementGroupKey() — see that method), sliced
        // defensively to fit. This is what lets getSavedRequirements() below match a saved record
        // back to its own live row on reload/after a Delete with 100% precision, including the
        // case where neither InventoryId nor ColorCardId is set (nothing else reliable to key on)
        // — a plain positional/order-based fallback was tried first and rejected: it silently
        // reassigns a DIFFERENT row's saved id to the wrong live row the moment any ONE row in
        // that same ambiguous group is deleted, which is exactly wrong.
        await this.prisma.$executeRaw(Prisma.sql`
          INSERT INTO "MA_Requirement" ("RequirementType", "WorkOrderItemId", "InventoryId", "Quantity", "ColorCardId", "RequirementGroup", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
          VALUES (${requirementType}, ${workOrderItemId}, ${inventoryId}, ${quantity}, ${t.colorCardId ?? null}, ${String(t.id).slice(0, 100)}, now(), ${userId}, 0, gen_random_uuid())
        `);
      }
    }

    return this.getTotalRequirements(workOrderId, tab);
  }

  // Reads back whatever was last Saved (MA_Requirement rows for this Work Order + tab) — used on
  // reopen, so a reload confirms which records are genuinely persisted (and therefore deletable),
  // WITHOUT freezing a stale snapshot of everything else.
  //
  // BUG FIX (Consumption/Applicable Qty showing 0/blank after reload): MA_Requirement only ever
  // stored the final combined Quantity — Consumption, Applicable Quantity, Variant-1, Variant-2
  // were never columns on it at all (see save()'s own INSERT column list, unchanged). The previous
  // version of this method returned only the bare saved row, and the frontend then hardcoded
  // consumption/applicableQuantity to 0 and variant1/variant2 to null for every "saved" row — not
  // because that data was lost, but because it was never being looked up. Consumption is, and
  // always has been, the real BOM line's own MA_RecipeItem.Quantity; Applicable Quantity is
  // derived live from the Work Order's CURRENT Manufacturing Quantities. Both are already
  // recomputed correctly by getRequirementRows() (the exact same source Calculate uses) at any
  // time — this method now reuses that directly instead of re-deriving/duplicating the math.
  //
  // Matching a live row back to its own already-saved record: save() now persists
  // requirementGroupKey()'s own value into RequirementGroup (a real, pre-existing varchar(100)
  // column — see save()'s own comment on why this, not Variant1/Variant2, which are varchar(25)
  // and can't safely hold a real production color name in this app's own data). Since the SAME
  // key formula is used on both sides, a saved row's RequirementGroup and a live row's freshly-
  // computed key are directly comparable — exact, deterministic, and correct even after a Delete
  // (a plain position/order-based fallback was tried first and rejected: deleting any ONE row in
  // an ambiguous "no InventoryId, no Material Color" group silently reassigns its saved id to the
  // WRONG live row once matched by position instead of identity). A saved-before-this-fix row has
  // no RequirementGroup value yet (NULL) and simply won't match until the next Save refreshes it —
  // no migration, no schema change beyond using an already-existing, already-empty column. A live
  // row with no matching saved group at all (e.g. a BOM line added since the last Save) is still
  // shown — with `isSaved: false` — rather than silently hidden; the frontend uses that flag (not
  // a single page-level "is this whole grid saved" boolean) to decide which specific rows are
  // deletable/editable.
  async getSavedRequirements(workOrderId: number, tab: RequirementTab) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const requirementType = REQUIREMENT_TYPE[tab];
    const savedRows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT req."RecId" as id, req."RequirementGroup" as "requirementGroup", req."InventoryId" as "inventoryId",
        req."ColorCardId" as "colorCardId", req."Quantity" as quantity, req."SizeQuantities" as "sizeQuantities"
      FROM "MA_Requirement" req
      WHERE req."RequirementType" = ${requirementType}
        AND req."WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        AND req."IsDeleted" = 0
    `);
    const all = sanitizeRawRow(savedRows) as any[];
    if (!all.length) return []; // nothing saved yet — the screen shows "Not calculated yet"
    const manual = await this.manualRequirementRows(all.filter((r) => isManualGroup(r.requirementGroup)));
    const clean = all.filter((r) => !isManualGroup(r.requirementGroup));

    const savedIdByGroup = new Map<string, number>();
    for (const r of clean) {
      if (!r.requirementGroup) continue; // saved before this fix — no stored key to match against yet
      if (!savedIdByGroup.has(r.requirementGroup)) savedIdByGroup.set(r.requirementGroup, Number(r.id));
    }

    const liveRows = await this.getRequirementRows(workOrderId, tab);
    // One saved record is one group, and several live lines can belong to it (e.g. two BOM rows
    // with the same item, Material Color, Variant-1 and Production Color). Each still needs a
    // unique `id` (the grid's row key / selection): the first line gets the record's own RecId,
    // every further one `<RecId>::<its live line id>` — the existing `::` convention, so the part
    // before `::` is always the record. `savedRecordId` is that record (what Delete targets) and
    // `sharedLineCount` how many live lines it covers. No extra records are created.
    const keys = liveRows.map((r: any) => this.requirementGroupKey(r).slice(0, 100)); // must match the same slice save() persisted
    const linesPerRecord = new Map<number, number>();
    for (const key of keys) {
      const savedId = savedIdByGroup.get(key);
      if (savedId != null) linesPerRecord.set(savedId, (linesPerRecord.get(savedId) ?? 0) + 1);
    }
    const usedRecordIds = new Set<number>();
    const rows = liveRows.map((r: any, i: number) => {
      const savedId = savedIdByGroup.get(keys[i]);
      // `lineId` — the real, always-editable BOM line reference (a live row's own id from
      // getMaterialRequirements/getYarnRequirements — either a real MA_RecipeItem.id, a StyleBomLine
      // UUID, or a `::`-suffixed composite for a color-expanded common line), captured BEFORE `id`
      // gets overwritten below. setMaterialColorForLine/setConsumptionForLine both resolve their own
      // `lineId` param against this exact same live-BOM-line identity (updateRequirementLine's own
      // `ownLines.some(l => l.id === numericLineId)` check) — never against a MA_Requirement.RecId,
      // which has no relationship to any BOM line at all. Previously the ONLY id a row carried was
      // `id`, and `id` gets overwritten to the matched MA_Requirement.RecId the moment a row becomes
      // saved (`isSaved: true`) — meaning any edit attempted on an already-saved row was silently
      // sending the WRONG identifier (a MA_Requirement.RecId where a MA_RecipeItem.id was expected),
      // which is exactly why Consumption editing had to be disabled entirely once a row was saved.
      // `lineId` fixes that at the root: it always stays the real BOM line reference regardless of
      // `isSaved`, so an edit made on a saved row can still resolve correctly. Purely additive — `id`
      // when isSaved) keeps working exactly as before.
      if (savedId == null) return { ...r, lineId: r.id, id: r.id, isSaved: false, savedRecordId: null, sharedLineCount: 0 };
      const id = usedRecordIds.has(savedId) ? `${savedId}::${r.id}` : savedId;
      usedRecordIds.add(savedId);
      return { ...r, lineId: r.id, id, isSaved: true, savedRecordId: savedId, sharedLineCount: linesPerRecord.get(savedId) ?? 1 };
    });
    // Saved records no current calculated line matches (e.g. a line that is no longer mapped to a
    // Production Color, or a BOM change since the last Save) — shown, flagged `isStale`, exactly as
    // saved, never rewritten or deleted here: the user reviews them and explicitly Saves (which
    // replaces them) or Deletes them. Read-only on the grid (no BOM line behind them to edit).
    const stale = clean.filter((s) => !linesPerRecord.has(Number(s.id)));
    return [...rows, ...(stale.length ? await this.staleRequirementRows(stale) : []), ...manual];
  }

  /** The Base Unit (IsMainUnit) of each item, in the requirementUnit shape — a manual row's unit when the item has no
   *  Requirement Calculation unit. */
  private async resolveBaseUnits(inventoryIds: (number | null | undefined)[]) {
    const ids = [...new Set(inventoryIds.filter((v): v is number => v != null))];
    const out = new Map<number, { id: number; code: string; name: string; unitItemId: number }>();
    if (!ids.length) return out;
    for (const r of await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT DISTINCT ON (u."InventoryId") u."InventoryId"::int AS inv, u."RecId"::int AS id, u."UnitItemId"::int AS "unitItemId", msi."UnitCode"::text AS code, msi."UnitName"::text AS name
      FROM "IM_ItemUnitItemSize" u JOIN "MD_UnitSetItem" msi ON msi."RecId" = u."UnitItemId"
      WHERE u."InventoryId" IN (${Prisma.join(ids)}) AND u."IsDeleted" = 0 AND u."IsMainUnit" = 1
      ORDER BY u."InventoryId", u."RecId"`)) {
      out.set(Number(r.inv), { id: Number(r.id), code: r.code, name: r.name ?? r.code, unitItemId: Number(r.unitItemId) });
    }
    return out;
  }

  /** Manual requirement records, shaped like grid rows (isManual). Sizes: the quantity typed per size. */
  private async manualRequirementRows(records: any[]) {
    if (!records.length) return [];
    const invIds = records.map((s) => (s.inventoryId != null ? Number(s.inventoryId) : null));
    const [names, colors, { units }, base] = await Promise.all([
      this.resolveInventoryNames(invIds),
      this.resolveColorCards(records.map((s) => s.colorCardId)),
      this.resolveRequirementUnits(invIds),
      this.resolveBaseUnits(invIds),
    ]);
    return records.map((s) => {
      const inventoryId = s.inventoryId != null ? Number(s.inventoryId) : null;
      const color = s.colorCardId ? colors.get(String(s.colorCardId)) : null;
      const unit = inventoryId != null ? units.get(inventoryId) ?? base.get(inventoryId) ?? null : null;
      const sizes = readSizeQuantities(s.sizeQuantities);
      return {
        id: Number(s.id), lineId: null, inventoryId,
        inventoryCode: inventoryId != null ? names.get(inventoryId)?.code ?? null : null,
        inventoryName: inventoryId != null ? names.get(inventoryId)?.name ?? null : null,
        process: null, variant1: null, variant1Explanation: null, variant2: null, variant2Explanation: null,
        consumption: null, applicableQuantity: null, matchedColor: null,
        quantity: Math.round((Number(s.quantity) || 0) * 10000) / 10000,
        colorCardId: s.colorCardId ?? null, colorCode: color?.code ?? null, colorName: color?.name ?? null,
        requirementUnit: unit ? { id: unit.id, code: unit.code, name: unit.name, unitItemId: unit.unitItemId } : null,
        sizeBreakdown: sizes ? sizes.map((z) => ({ size: z.size, quantity: z.quantity, consumption: z.quantity, willBeCut: 1, onWorkOrder: true })) : null,
        manualSizes: sizes,
        isSaved: true, isStale: false, isManual: true, savedRecordId: Number(s.id), sharedLineCount: 1,
      };
    });
  }

  private async manualRecords(workOrderId: number, tab: RequirementTab, recordId?: number) {
    return sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "RequirementGroup" as "requirementGroup", "InventoryId" as "inventoryId", "ColorCardId" as "colorCardId",
        "Quantity" as quantity, "SizeQuantities" as "sizeQuantities"
      FROM "MA_Requirement"
      WHERE "RequirementType" = ${REQUIREMENT_TYPE[tab]} AND "IsDeleted" = 0 AND "RequirementGroup" LIKE 'manual:%'
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
        ${recordId != null ? Prisma.sql`AND "RecId" = ${recordId}` : Prisma.empty}
      ORDER BY "RecId"`)) as any[];
  }

  /** Validates a manual requirement: an item of this company, an optional Material Color of this company, and either
   *  sizes (each of this Work Order, quantity = their sum) or a quantity. */
  private async cleanManualRequirement(workOrderId: number, body: any) {
    const b = body ?? {};
    const inventoryId = Number(b.inventoryId);
    if (!Number.isInteger(inventoryId) || inventoryId <= 0) throw new BadRequestException('Choose the item.');
    const ctx = await currentLegacyCompany(this.prisma);
    await assertSameCompany(this.prisma, ctx, 'IM_Item', [inventoryId], 'Item', { badRequest: true });
    const colorCardId = b.colorCardId == null || String(b.colorCardId).trim() === '' ? null : String(b.colorCardId).trim();
    if (colorCardId) {
      const branches = await companyBranchIds(this.prisma, ctx.companyId);
      const ok = branches.length ? await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT 1 FROM "ColorCard" WHERE id = ${colorCardId} AND "branchId" IN (${Prisma.join(branches)})`) : [];
      if (!ok.length) throw new BadRequestException('The Material Color is not one of your company\'s Color Cards.');
    }
    let sizes: SizeQuantity[] | null = normalizeSizeQuantities(b.sizes) ?? null;
    if (sizes) sizes = sizes.filter((s) => s.quantity > 0);
    let quantity: number;
    if (sizes && sizes.length) {
      const { bySize, sizeLabels } = await this.getManufacturingQuantityTotals(workOrderId);
      sizes = sizes.map((s) => {
        const key = s.size.trim().toLowerCase();
        if (!bySize.has(key)) throw new BadRequestException(`Size ${s.size} is not one of this Work Order's sizes.`);
        return { size: sizeLabels.get(key) ?? s.size, quantity: s.quantity };
      });
      quantity = Math.round(sizes.reduce((n, s) => n + s.quantity, 0) * 10000) / 10000;
    } else {
      sizes = null;
      quantity = Number(b.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new BadRequestException('Enter a requirement quantity greater than 0 (or a quantity for at least one size).');
      if (quantity >= 1e10) throw new BadRequestException('The requirement quantity is too large.');
      quantity = Math.round(quantity * 10000) / 10000;
    }
    return { inventoryId, colorCardId, quantity, sizes };
  }

  /** Adds a manual requirement row to this Work Order + tab (lock respected). */
  async addManualRequirement(workOrderId: number, tab: RequirementTab, body: any, userId: number, currentUserId: string, companyId?: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const workOrder = await this.workOrderSvc.get(workOrderId);
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    const v = await this.cleanManualRequirement(workOrderId, body);
    const [line] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId} AND "IsDeleted" = 0 ORDER BY "ItemOrderNo", "RecId" LIMIT 1`);
    if (!line) throw new ConflictException('This Work Order has no style line yet — add one on the Work Order first.');
    const [row] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      INSERT INTO "MA_Requirement" ("RequirementType", "WorkOrderItemId", "InventoryId", "Quantity", "ColorCardId", "RequirementGroup", "SizeQuantities", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
      VALUES (${REQUIREMENT_TYPE[tab]}, ${Number(line.id)}, ${v.inventoryId}, ${v.quantity}, ${v.colorCardId}, ${MANUAL_GROUP} || gen_random_uuid()::text,
        ${v.sizes ? JSON.stringify(v.sizes) : null}, now(), ${userId}, 0, gen_random_uuid())
      RETURNING "RecId"::int AS id`);
    if (companyId) {
      await this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY, entityType: 'MA_Requirement', entityId: String(row.id),
        parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: (workOrder as any)?.workOrderNo,
        action: AUDIT_ACTIONS.CREATE, documentNo: (workOrder as any)?.workOrderNo,
        after: { [`${this.tabLabel(tab)} Requirement (manual)`]: { inventoryId: v.inventoryId, colorCardId: v.colorCardId, quantity: v.quantity, sizes: v.sizes } },
      });
    }
    return (await this.manualRequirementRows(await this.manualRecords(workOrderId, tab, Number(row.id))))[0];
  }

  /** Changes a manual requirement row (only manual rows; calculated rows come from the BOM). */
  async updateManualRequirement(workOrderId: number, tab: RequirementTab, recordId: number, body: any, userId: number, currentUserId: string, companyId?: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const workOrder = await this.workOrderSvc.get(workOrderId);
    await this.assertMutationAllowed(workOrderId, tab, currentUserId);
    const [before] = await this.manualRecords(workOrderId, tab, recordId);
    if (!before) throw new NotFoundException('This manual requirement no longer exists — reload and try again. (Calculated rows are changed on the BOM.)');
    const v = await this.cleanManualRequirement(workOrderId, body);
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "MA_Requirement" SET "InventoryId" = ${v.inventoryId}, "ColorCardId" = ${v.colorCardId}, "Quantity" = ${v.quantity},
        "SizeQuantities" = ${v.sizes ? JSON.stringify(v.sizes) : null}, "UpdatedAt" = now(), "UpdatedBy" = ${userId}
      WHERE "RecId" = ${recordId}`);
    if (companyId) {
      await this.audit.recordSafe({
        userId: currentUserId, companyId, screenKey: WORK_ORDER_SCREEN_KEY, entityType: 'MA_Requirement', entityId: String(recordId),
        parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: (workOrder as any)?.workOrderNo,
        action: AUDIT_ACTIONS.UPDATE, documentNo: (workOrder as any)?.workOrderNo,
        before: { [`${this.tabLabel(tab)} Requirement (manual)`]: { inventoryId: before.inventoryId, colorCardId: before.colorCardId, quantity: Number(before.quantity), sizes: readSizeQuantities(before.sizeQuantities) } },
        after: { [`${this.tabLabel(tab)} Requirement (manual)`]: { inventoryId: v.inventoryId, colorCardId: v.colorCardId, quantity: v.quantity, sizes: v.sizes } },
      });
    }
    return (await this.manualRequirementRows(await this.manualRecords(workOrderId, tab, recordId)))[0];
  }

  // A saved MA_Requirement record with no matching calculated line, shaped like a grid row. Its
  // Variant-1/Production Color come from the record's own RequirementGroup key (stored lowercase).
  private async staleRequirementRows(records: any[]) {
    const [names, colors, { units }] = await Promise.all([
      this.resolveInventoryNames(records.map((s) => (s.inventoryId != null ? Number(s.inventoryId) : null))),
      this.resolveColorCards(records.map((s) => s.colorCardId)),
      this.resolveRequirementUnits(records.map((s) => (s.inventoryId != null ? Number(s.inventoryId) : null))),
    ]);
    const part = (group: string, prefix: string) => group.split('|').find((p) => p.startsWith(prefix))?.slice(prefix.length) || null;
    return records.map((s) => {
      const inventoryId = s.inventoryId != null ? Number(s.inventoryId) : null;
      const group = String(s.requirementGroup || '');
      const color = s.colorCardId ? colors.get(String(s.colorCardId)) : null;
      const unit = inventoryId != null ? units.get(inventoryId) ?? null : null;
      return {
        id: Number(s.id), lineId: null, inventoryId,
        inventoryCode: inventoryId != null ? names.get(inventoryId)?.code ?? null : null,
        inventoryName: inventoryId != null ? names.get(inventoryId)?.name ?? null : null,
        process: null, variant1: part(group, 'v1:'), variant1Explanation: null, variant2: part(group, 'v2:'), variant2Explanation: null,
        consumption: null, applicableQuantity: null, matchedColor: null,
        quantity: Math.round((Number(s.quantity) || 0) * 10000) / 10000,
        colorCardId: s.colorCardId ?? null, colorCode: color?.code ?? null, colorName: color?.name ?? null,
        requirementUnit: unit ? { id: unit.id, code: unit.code, name: unit.name, unitItemId: unit.unitItemId } : null,
        isSaved: true, isStale: true, savedRecordId: Number(s.id), sharedLineCount: 1,
      };
    });
  }

  // Distinguishes two states getSavedRequirements' own "nothing currently active" case collapses
  // into one (`[]`): a Work Order/type that has NEVER been saved at all, vs one that WAS saved and
  // has since had every one of its MA_Requirement rows explicitly soft-deleted (a single Delete
  // that removed the last one, or Delete All). Deliberately ignores "IsDeleted" (checks for ANY
  // row, deleted or not) — the real, reported bug this exists to fix: the Requirements screen's own
  // reload previously had no way to tell these two apart, so after Delete All it silently fell back
  // to the SAME live BOM/Yarn-Recipe preview a never-yet-saved Work Order shows (loadGrids' own
  // "else" branch) — meaning a genuinely successful, confirmed DB deletion (see deleteRequirement/
  // deleteAllRequirements above) was immediately, invisibly overwritten by a live recalculation on
  // the very next load, which is exactly why the deleted row kept reappearing. The frontend uses
  // this flag to show genuinely empty Requirements/Total Requirements after a delete instead of
  // regenerating them — only an explicit Calculate (which also re-Saves, see this screen's own
  // calculate()) is allowed to repopulate them again.
  async hasSavedHistory(workOrderId: number, tab: RequirementTab): Promise<boolean> {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const requirementType = REQUIREMENT_TYPE[tab];
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT 1 FROM "MA_Requirement"
      WHERE "RequirementType" = ${requirementType}
        AND "WorkOrderItemId" IN (SELECT "RecId" FROM "MA_WorkOrderItem" WHERE "WorkOrderId" = ${workOrderId})
      LIMIT 1
    `);
    return rows.length > 0;
  }
}
