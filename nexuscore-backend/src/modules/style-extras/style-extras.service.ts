import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LegacyMasterLookupService } from '../legacy-erp/legacy-master-lookup.service';
import { resolveLineUnitId, assertValidItemUnit } from '../legacy-erp/unit-conversion.util';
import { assertAllNonNegative } from '../legacy-erp/numeric-guards.util';
import { normalizeSizeQuantities, takesSizes } from '../legacy-erp/bom-size-quantities.util';
import { assertBomRefsInCompany, assertCardInCompany, type CardModel, type ScopeUser } from '../plm/plm-card-scope';

const BOM_LINE_FIELDS = [
  'lineType', 'fabricInventoryId', 'fabricCode', 'fabricName', 'unitId', 'explanation', 'placement', 'process', 'variant',
  'rowColumn', 'colorCardId', 'willBeCut', 'mainFabric', 'unit', 'quantity', 'wastePct',
  'dyeWastagePct', 'otherWastagePct', 'unitPrice', 'component', 'dia', 'gauge',
  'finishWidth', 'finishRoute', 'revision',
  // Real StyleBomLine columns (added — see the model's own comment). Previously absent from this
  // whitelist, which is the actual root cause of the reported bug: bom-tab.tsx's save() already
  // sent these 3 values in every row's payload, but pickBomLine() below silently drops any key
  // not listed here before the row ever reaches Prisma, so they were never persisted regardless
  // of what the frontend sent — always reloading back as 0.
  'marketLength', 'marketWidth', 'marketWeight',
  // Legacy BOM column-set extension — see StyleBomLine's own schema comment for why these are
  // plain new columns (no master/relation/calculation backs any of them).
  'notForRequirement', 'useFixQuantity', 'printWastagePct', 'forex', 'manProductCode',
  'orderCondition', 'condition', 'reasonRevision', 'dyeingInstruction', 'remarks', 'category',
  'bodyColor', 'printColor', 'dyeingProcess',
  // "Select Size" — [{ size, quantity }] (bom-size-quantities.util.ts). Fabric / Trim / Ornament lines.
  'sizeQuantities',
];

function pickBomLine(l: any) {
  const out: any = {};
  for (const f of BOM_LINE_FIELDS) if (l[f] !== undefined) out[f] = l[f];
  // colorCardId is a real FK to ColorCard (nullable) — the BOM grid's "Choose Color" cell can
  // send "" when no color is picked/resolved. "" isn't a valid ColorCard.id, so Postgres rejects
  // it as a foreign key violation on insert; only an actual NULL satisfies "no color selected".
  if (out.colorCardId === '') out.colorCardId = null;
  // Select Size: Fabric / Trim / Ornament lines (takesSizes); a Process line never keeps one.
  if (out.sizeQuantities !== undefined) {
    const sizes = takesSizes(out.lineType) ? normalizeSizeQuantities(out.sizeQuantities) : null;
    out.sizeQuantities = sizes ?? Prisma.DbNull;
  }
  // Normal business quantities/values — none of these has a legitimate signed meaning on a BOM
  // line (no discount/reversal/adjustment concept exists here); Consumption, Wastage %s, Market
  // dimensions and Unit Price are always magnitudes.
  // Quantity is a user-entered value on every line type (Fabric included) — reject what the
  // StyleBomLine/SampleBomLine Decimal(14,4) column cannot hold with a clear 400 instead of a
  // database error.
  if (out.quantity !== undefined && out.quantity !== null && out.quantity !== '') {
    const q = Number(out.quantity);
    if (!Number.isFinite(q)) throw new BadRequestException('Quantity must be a number.');
    if (Math.abs(q) >= 1e10) throw new BadRequestException('Quantity is too large.');
  }
  assertAllNonNegative({
    Quantity: out.quantity, 'Waste %': out.wastePct, 'Dye Wastage %': out.dyeWastagePct,
    'Other Wastage %': out.otherWastagePct, 'Print Wastage %': out.printWastagePct,
    'Unit Price': out.unitPrice, 'Market Length': out.marketLength, 'Market Width': out.marketWidth,
    'Market Weight': out.marketWeight,
  });
  return out;
}

/**
 * BOM row identity across the replace-all saves below: a line naming an id the card already has
 * keeps that id (first occurrence only); every other line gets a new one. That id is the row key
 * grid-level User Defined Fields attach to (entities/custom-field-grids.ts, "BomLine"), so it must
 * survive an ordinary Save — ids are checked against the card's own rows, never trusted as sent.
 */
function keepRowIds(sent: any[], picked: any[], existingIds: Set<string>) {
  const used = new Set<string>();
  return picked.map((line, i) => {
    const id = sent[i]?.id;
    if (typeof id !== 'string' || !existingIds.has(id) || used.has(id)) return line;
    used.add(id);
    return { ...line, id };
  });
}

const WASH_CARE_FIELDS = [
  'washing', 'bleaching', 'tumbleDrying', 'naturalDrying', 'ironing', 'chemicalCleaning', 'wetCleaning',
];

function pickWashCare(dto: any) {
  const out: any = {};
  for (const f of WASH_CARE_FIELDS) if (dto[f] !== undefined) out[f] = dto[f];
  return out;
}

@Injectable()
export class StyleExtrasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly masterLookupSvc: LegacyMasterLookupService,
  ) {}

  /** 404 unless the card is the user's company's (plm-card-scope.ts) — the controller calls it on every route. */
  assertCardInCompany(model: CardModel, id: string, user: ScopeUser) { return assertCardInCompany(this.prisma, model, id, user); }

  private async findStyleCardOrThrow(styleCardId: string) {
    const style = await this.prisma.styleCard.findUnique({ where: { id: styleCardId } });
    if (!style) throw new NotFoundException('Style card not found');
    return style;
  }

  private async findSampleCardOrThrow(sampleCardId: string) {
    const sample = await this.prisma.sampleCard.findUnique({ where: { id: sampleCardId } });
    if (!sample) throw new NotFoundException('Sample card not found');
    return sample;
  }

  // ── BOM Lines ────────────────────────────────────────────────────────────────

  async getBomLines(styleCardId: string) {
    return this.prisma.styleBomLine.findMany({
      where: { styleCardId },
      include: { colorCard: { select: { id: true, code: true, name: true, color: true } } },
      orderBy: { sortOrder: 'asc' },
    });
  }

  /** `user` (always passed by the controller): colours / Fabric-Trim Cards must be its company's (plm-card-scope.ts). */
  async upsertBomLines(styleCardId: string, lines: any[], user?: ScopeUser) {
    await this.findStyleCardOrThrow(styleCardId);
    // Fabric/Trim Card = IM_Item (fabricInventoryId is that Item's RecId — see bom-tab.tsx's
    // own comment) so the exact same Item -> Unit resolution/validation Purchase Order and
    // Purchase Receipt already enforce (unit-conversion.util.ts, reused as-is) applies here:
    // a stale/foreign/hand-crafted unitId from the client is normalized to one of the card's
    // own configured units rather than trusted outright. Lines with no fabricInventoryId
    // (Ornament/Process, or a Fabric/Trim line with no card selected) pass through untouched —
    // resolveLineUnitId/assertValidItemUnit are both no-ops when inventoryId is null.
    // Every line is validated BEFORE the existing lines are replaced, and the replace is one
    // transaction — a rejected save leaves the card's BOM exactly as it was. Row ids the card
    // already has are kept through the replace (keepRowIds).
    const picked = await Promise.all((lines || []).map(async (l) => {
      const line = pickBomLine(l);
      line.unitId = await resolveLineUnitId(this.masterLookupSvc, line.fabricInventoryId, line.unitId);
      await assertValidItemUnit(this.prisma, line.fabricInventoryId, line.unitId);
      return line;
    }));
    const existing = await this.prisma.styleBomLine.findMany({ where: { styleCardId }, select: { id: true, colorCardId: true, fabricInventoryId: true } });
    if (user) await assertBomRefsInCompany(this.prisma, picked, user, existing);
    const existingIds = new Set(existing.map((r) => r.id));
    const kept = keepRowIds(lines || [], picked, existingIds);
    await this.prisma.$transaction([
      this.prisma.styleBomLine.deleteMany({ where: { styleCardId } }),
      this.prisma.styleBomLine.createMany({ data: kept.map((line, i) => ({ ...line, sortOrder: i, styleCardId })) }),
    ]);
    return this.getBomLines(styleCardId);
  }

  // ── Sample Card BOM Lines — exact mirror of Style Card's above, own SampleBomLine table ─────

  async getSampleBomLines(sampleCardId: string) {
    return this.prisma.sampleBomLine.findMany({
      where: { sampleCardId },
      include: { colorCard: { select: { id: true, code: true, name: true, color: true } } },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async upsertSampleBomLines(sampleCardId: string, lines: any[], user?: ScopeUser) {
    await this.findSampleCardOrThrow(sampleCardId);
    // Validate first, then replace in one transaction — same as upsertBomLines above.
    const picked = await Promise.all((lines || []).map(async (l) => {
      const line = pickBomLine(l);
      line.unitId = await resolveLineUnitId(this.masterLookupSvc, line.fabricInventoryId, line.unitId);
      await assertValidItemUnit(this.prisma, line.fabricInventoryId, line.unitId);
      return line;
    }));
    const existing = await this.prisma.sampleBomLine.findMany({ where: { sampleCardId }, select: { id: true, colorCardId: true, fabricInventoryId: true } });
    if (user) await assertBomRefsInCompany(this.prisma, picked, user, existing);
    const existingIds = new Set(existing.map((r) => r.id));
    const kept = keepRowIds(lines || [], picked, existingIds);
    await this.prisma.$transaction([
      this.prisma.sampleBomLine.deleteMany({ where: { sampleCardId } }),
      this.prisma.sampleBomLine.createMany({ data: kept.map((line, i) => ({ ...line, sortOrder: i, sampleCardId })) }),
    ]);
    return this.getSampleBomLines(sampleCardId);
  }

  // ── Wash & Care ──────────────────────────────────────────────────────────────

  async getWashCare(styleCardId: string) {
    return this.prisma.styleWashCare.findUnique({ where: { styleCardId } });
  }

  async upsertWashCare(styleCardId: string, dto: any) {
    await this.findStyleCardOrThrow(styleCardId);
    const data = pickWashCare(dto || {});
    return this.prisma.styleWashCare.upsert({
      where: { styleCardId },
      create: { ...data, styleCardId },
      update: data,
    });
  }

  // ── Sample Card Wash & Care — exact mirror of Style Card's above, own SampleWashCare table ──

  async getSampleWashCare(sampleCardId: string) {
    return this.prisma.sampleWashCare.findUnique({ where: { sampleCardId } });
  }

  async upsertSampleWashCare(sampleCardId: string, dto: any) {
    await this.findSampleCardOrThrow(sampleCardId);
    const data = pickWashCare(dto || {});
    return this.prisma.sampleWashCare.upsert({
      where: { sampleCardId },
      create: { ...data, sampleCardId },
      update: data,
    });
  }

  // ── Expense Lines ────────────────────────────────────────────────────────────

  async getExpenseLines(styleCardId: string) {
    return this.prisma.styleExpenseLine.findMany({ where: { styleCardId }, orderBy: { sortOrder: 'asc' } });
  }

  async upsertExpenseLines(styleCardId: string, lines: any[]) {
    await this.findStyleCardOrThrow(styleCardId);
    await this.prisma.styleExpenseLine.deleteMany({ where: { styleCardId } });
    if (lines?.length) {
      await this.prisma.styleExpenseLine.createMany({
        data: lines.map((l, i) => ({
          expenseType: l.expenseType, explanation: l.explanation, quantity: l.quantity ?? 0,
          unitPrice: l.unitPrice ?? 0, forex: l.forex, sortOrder: i, styleCardId,
        })),
      });
    }
    return this.getExpenseLines(styleCardId);
  }
}
