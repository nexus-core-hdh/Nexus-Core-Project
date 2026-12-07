import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { WorkOrderService, WORK_ORDER_SCREEN_KEY } from './work-order.service';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';
import { AuditService, AUDIT_ACTIONS, hasRealChanges, enrichDisplayRefs, FkResolver } from '../audit/audit.service';
import { FabricYarnRequirementsService } from './fabric-yarn-requirements.service';
import { assertNonNegative, assertAllNonNegative } from './numeric-guards.util';
import { ownStyleCardIdForRequest } from '../plm/plm-card-scope';

// Matches work-order.service.ts's/fabric-yarn-requirements.service.ts's own COLOR_SIZE_SEP exactly
// — the existing client-side convention that already encodes Manufacturing Quantities' Color+Size
// into MA_WorkOrderItemVariant.Explanation. Do not diverge from this separator.
const COLOR_SIZE_SEP = '‖';

// The one Production Color comparison this service uses (trimmed, case-insensitive) — the same
// rule getOrderQtyBySize already matches Manufacturing Quantities' colors with.
const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface CuttingCardSizeRow {
  sizeCode: string;
  orderQty: number;
  willBeCutQty: number;
  cutQty: number;
  less: number;
  over: number;
}

export interface ColorMatrixRow {
  color: string;
  // cutQty: Cut logged for this color across every Fabric (the legacy Cutting Card's own Cut row).
  bySize: Record<string, { orderQty: number; willBeCutQty: number; cutQty: number }>;
  total: { orderQty: number; willBeCutQty: number; cutQty: number };
}


export interface ApplicableFabric {
  materialKey: string;
  materialLabel: string;
  inventoryId: number | null;
  inventoryCode: string | null;
  inventoryName: string | null;
  variant1: string | null;
  variant2: string | null;
  colorCardId: string | null;
  colorCode: string | null;
  colorName: string | null;
  wastage: number;
  markerWidth: number | null;
  markerLength: number | null;
  m2Weight: number | null;
  // True when this Fabric does NOT apply to the color under the current Production Color mapping and
  // is listed only because a Cutting Card with entries already exists for it — so those existing
  // entries stay readable and editable. Never eligible for a new Cutting Entry.
  notMapped?: boolean;
}

// Cutting Card / Cutting Entry — persisted per (Work Order, Production Color, Fabric). Order Qty
// and Will-Be-Cut Qty are NEVER stored: both are recomputed on every read from the Work Order's
// own already-authoritative sources (MA_WorkOrderItemVariant + the existing willBeCutQty()
// formula, duplicated byte-for-byte from fabric-yarn-requirements.service.ts so this can never
// silently disagree with Will Cut Qty/Requirements calculations elsewhere in the app). Only the
// genuinely new figure — the actual entered Cut Qty per Size, per Fabric — is persisted
// (CuttingCardSize, under one CuttingCard row per Work Order + Color + Fabric).
//
// Fabric identity: `materialKey`, the SAME `${lineType}:variant:<variant1 lowercased>` /
// `${lineType}:card:<inventoryId>` formula work-orders/page.tsx's own loadBomMaterialGroups (C/S
// Details material columns) already groups by — not a new identity scheme, just applied here too
// so a Work Order's "MAIN FAB" means the same thing on both screens.
@Injectable()
export class CuttingCardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workOrderSvc: WorkOrderService,
    private readonly fabricYarnSvc: FabricYarnRequirementsService,
    private readonly masterLookup: LegacyMasterLookupService,
    private readonly audit: AuditService,
  ) {}

  // ── Audit ────────────────────────────────────────────────────────────────────────────────
  // A Cutting Card belongs to a Work Order (a tab/sub-screen of it, same as Requirements), so its
  // events reuse WORK_ORDER_SCREEN_KEY exactly like fabric-yarn-requirements.service.ts does —
  // Module/Menu resolve automatically once a real Work Order MenuItem exists (none does today, so
  // they stay empty rather than being fabricated). The lazy get-or-create of the empty card shell
  // on first open is deliberately NOT audited: it is a read-triggered placeholder with no user
  // data; the first real change (Detail save / Entry add) is what gets recorded.
  private displayResolvers(): Record<string, FkResolver> {
    return { factoryId: (id) => this.masterLookup.getById('current-account', Number(id), { includeInactive: true }) };
  }

  private async workOrderNo(workOrderId: number): Promise<string | null> {
    const wo = await this.workOrderSvc.get(workOrderId).catch(() => null);
    return (wo as any)?.workOrderNo ?? null;
  }

  private entrySnapshot(entry: any) {
    const sizes: Record<string, number> = {};
    for (const sz of entry.sizes ?? []) sizes[sz.sizeCode] = Number(sz.quantity);
    return { id: entry.id, cuttingCardId: entry.cuttingCardId, date: entry.date, factoryId: entry.factoryId, partyNo: entry.partyNo, document: entry.document, explanation: entry.explanation, sizes };
  }

  private async loadEntry(entryId: string) {
    const e = await this.prisma.cuttingCardEntry.findUnique({ where: { id: entryId }, include: { sizes: true } });
    return e ? enrichDisplayRefs(this.entrySnapshot(e), this.displayResolvers()) : null;
  }

  private async auditEntry(
    action: string, workOrderId: number, cardId: string, entryId: string, before: any, after: any, userId?: string, companyId?: string,
  ) {
    if (!userId || !companyId) return;
    const section = 'Cutting Entry (CuttingCardEntry)';
    const woNo = await this.workOrderNo(workOrderId);
    await this.audit.recordSafe({
      userId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
      entityType: 'CuttingCardEntry', entityId: entryId, action,
      documentNo: woNo,
      parentEntityType: 'CuttingCard', parentEntityId: cardId, parentDocumentNo: woNo,
      ...(before ? { before: { [section]: before } } : {}), ...(after ? { after: { [section]: after } } : {}),
    });
  }

  // Byte-for-byte copy of fabric-yarn-requirements.service.ts's own willBeCutQty() — see that
  // file's comment for why this must stay a private per-call copy, not a shared import: rounding
  // is applied PER SIZE, independently, never on a summed total.
  private willBeCutQty(originalQty: number, extraCuttingPercent: number): number {
    return Math.max(0, Math.ceil(originalQty * (1 + extraCuttingPercent / 100)));
  }

  private materialKeyFor(variant1: string | null | undefined, inventoryId: number | null | undefined, lineType = 'fabric'): string {
    const v1 = String(variant1 || '').trim();
    return v1 ? `${lineType}:variant:${v1.toLowerCase()}` : `${lineType}:card:${inventoryId ?? 'none'}`;
  }

  // Dynamic size list for this Work Order — same priority order work-orders/page.tsx's own
  // `selectedSizes` uses (minus the ephemeral, never-persisted "manual Size Group override" tier,
  // which has no meaning outside that one screen session): 1) this Work Order's own already-saved
  // Manufacturing Quantity sizes (real DB data, union across every Color so a color with a genuine
  // 0 for one size still shows that size's column) 2) the linked Style Card's current sizes.
  // Never hardcoded.
  private async resolveSizes(workOrderId: number): Promise<string[]> {
    const items = await this.workOrderSvc.listItems(workOrderId);
    const primaryItemId = items[0]?.id;
    const sizesSeen = new Set<string>();
    if (primaryItemId != null) {
      const variants = await this.workOrderSvc.listItemVariants(primaryItemId);
      for (const v of variants) {
        const [, size] = String(v.explanation || '').split(COLOR_SIZE_SEP);
        if (size && size.trim()) sizesSeen.add(size.trim());
      }
    }
    if (sizesSeen.size) return Array.from(sizesSeen);
    const wo: any = await this.workOrderSvc.get(workOrderId).catch(() => null);
    const styleCardId = await ownStyleCardIdForRequest(this.prisma, wo?.styleCardId); // never another company's card
    if (!styleCardId) return [];
    const style = await this.prisma.styleCard.findUnique({ where: { id: styleCardId }, select: { sizes: true } }).catch(() => null);
    const sizes = Array.isArray(style?.sizes) ? (style!.sizes as any[]) : [];
    return sizes.filter((s) => typeof s === 'string' && s.trim()).map((s) => String(s).trim());
  }

  // Single read of this Work Order's real MA_WorkOrderItemVariant rows, grouped by Color (in the
  // order each color first appears — never sorted/invented) then by Size. Shared by getColorMatrix
  // (every color at once) and getOrderQtyBySize (one color) so there is exactly one place that
  // parses the Color‖Size composite key for this service.
  private async getAllVariantQuantities(workOrderId: number): Promise<{ byColorSize: Map<string, Map<string, number>>; colorsInOrder: string[]; extraCuttingPercent: number }> {
    const [items, headerRows] = await Promise.all([
      this.workOrderSvc.listItems(workOrderId),
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "Quantity2" as "quantity2" FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} AND "IsDeleted" = 0`),
    ]);
    const extraCuttingPercent = Number(headerRows[0]?.quantity2) || 0;
    const primaryItemId = items[0]?.id;
    const byColorSize = new Map<string, Map<string, number>>();
    const colorsInOrder: string[] = [];
    if (primaryItemId == null) return { byColorSize, colorsInOrder, extraCuttingPercent };
    const variants = await this.workOrderSvc.listItemVariants(primaryItemId);
    for (const v of variants) {
      const [colorRaw, size] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      if (!size || !size.trim()) continue;
      const color = colorRaw.trim();
      if (!color) continue; // a Cutting Card is always scoped to a real, named Production Color
      if (!byColorSize.has(color)) { byColorSize.set(color, new Map()); colorsInOrder.push(color); }
      const bySize = byColorSize.get(color)!;
      bySize.set(size.trim(), (bySize.get(size.trim()) || 0) + (Number(v.quantity) || 0));
    }
    return { byColorSize, colorsInOrder, extraCuttingPercent };
  }

  // Order Qty, per Size, for ONE Production Color only — never merged with another color's own
  // quantities.
  private async getOrderQtyBySize(workOrderId: number, productionColor: string): Promise<{ bySize: Map<string, number>; extraCuttingPercent: number }> {
    const { byColorSize, extraCuttingPercent } = await this.getAllVariantQuantities(workOrderId);
    const key = productionColor.trim().toLowerCase();
    const match = Array.from(byColorSize.entries()).find(([c]) => c.toLowerCase() === key);
    return { bySize: match ? match[1] : new Map(), extraCuttingPercent };
  }

  // Every real, saved Production Color on this Work Order (from Manufacturing Quantities —
  // NEVER invented, never a Style Card fallback: a Cutting Card only ever makes sense once real
  // quantities exist) with its own Order/Will-Be-Cut per size. Colors NOT present here simply
  // never render — there is nothing to cut yet.
  async getColorMatrix(workOrderId: number) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    await this.workOrderSvc.get(workOrderId); // 404s if the Work Order itself doesn't exist
    const [sizes, { byColorSize, colorsInOrder, extraCuttingPercent }, cutByColor] = await Promise.all([
      this.resolveSizes(workOrderId),
      this.getAllVariantQuantities(workOrderId),
      this.getCutTotalsByColor(workOrderId),
    ]);
    const colors: ColorMatrixRow[] = colorsInOrder.map((color) => {
      const bySizeRaw = byColorSize.get(color)!;
      const cutRaw = cutByColor.get(color.trim().toLowerCase()) ?? {};
      const bySize: Record<string, { orderQty: number; willBeCutQty: number; cutQty: number }> = {};
      let orderTotal = 0;
      let willBeCutTotal = 0;
      let cutTotal = 0;
      for (const sizeCode of sizes) {
        const orderQty = bySizeRaw.get(sizeCode) || 0;
        const willBeCutQty = this.willBeCutQty(orderQty, extraCuttingPercent);
        const cutQty = cutRaw[sizeCode] || 0;
        bySize[sizeCode] = { orderQty, willBeCutQty, cutQty };
        orderTotal += orderQty;
        willBeCutTotal += willBeCutQty;
        cutTotal += cutQty;
      }
      return { color, bySize, total: { orderQty: orderTotal, willBeCutQty: willBeCutTotal, cutQty: cutTotal } };
    });
    return { workOrderId, sizes, extraCuttingPercent, colors };
  }

  // Applicable Fabrics for ONE Production Color — reuses fabric-yarn-requirements.service.ts's own
  // resolveBomLines() (the audited "Work Order's own Fabric BOM wins, else Style Card Fabric BOM
  // falls back" priority, decided independently of Trim/Ornament/Process) — zero new BOM-resolution
  // logic. Grouped by materialKey (one dropdown entry per real material, e.g. "MAIN FAB"), each
  // filtered to the lines that actually apply to this color: a no-colour line with no Variant-2
  // applies to every color (the "common material" convention); a line WITH a Variant-2 applies
  // only when it case-insensitively matches; a coloured line with no Variant-2 is unmapped and
  // applies to none. A material with none of its lines applicable to this
  // color is left out entirely — never padded in with an unrelated color's own mapping.
  async listApplicableFabrics(workOrderId: number, productionColor: string): Promise<ApplicableFabric[]> {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const key = productionColor.trim().toLowerCase();
    const lines = await this.fabricYarnSvc.resolveBomLines(workOrderId, 'fabric');
    const byMaterial = new Map<string, any[]>();
    for (const l of lines) {
      const materialKey = this.materialKeyFor(l.variant1, l.inventoryId);
      (byMaterial.get(materialKey) ?? byMaterial.set(materialKey, []).get(materialKey)!).push(l);
    }
    const inventoryIds = Array.from(new Set(lines.map((l: any) => l.inventoryId).filter((id: any) => id != null)));
    const colorCardIds = Array.from(new Set(lines.map((l: any) => l.colorCardId).filter(Boolean)));
    const [names, colors] = await Promise.all([
      this.resolveInventoryNames(inventoryIds),
      colorCardIds.length
        ? this.prisma.colorCard.findMany({ where: { id: { in: colorCardIds } }, select: { id: true, code: true, name: true } })
        : Promise.resolve([] as { id: string; code: string; name: string }[]),
    ]);
    const colorById = new Map(colors.map((c): [string, { id: string; code: string; name: string }] => [c.id, c]));
    const out: ApplicableFabric[] = [];
    for (const [materialKey, materialLines] of byMaterial) {
      // Explicit Production Color mapping rule (fabric-yarn-requirements.service.ts
      // resolveApplicableQuantityScopes): a line applies to this color when its Variant-2 is this
      // color, or when it is a no-colour common line. A coloured line with no Variant-2 is unmapped
      // and applies to no color.
      const relevant = materialLines.filter((l) => {
        const v2 = String(l.variant2 || '').trim();
        return v2 ? v2.toLowerCase() === key : !l.colorCardId;
      });
      if (!relevant.length) continue; // this material doesn't apply to this color at all
      // Prefer the color-specific line (real Variant-2 match) over the common/unsplit one, so the
      // dropdown's own colorCardId reflects what actually applies to THIS color, not a generic
      // fallback that happens to be first in BOM order.
      const l = relevant.find((r) => String(r.variant2 || '').trim()) || relevant[0];
      const cc = l.colorCardId ? colorById.get(l.colorCardId) : undefined;
      const inv = l.inventoryId != null ? names.get(Number(l.inventoryId)) : undefined;
      out.push({
        materialKey,
        materialLabel: String(l.variant1 || '').trim() || inv?.code || inv?.name || `Item #${l.inventoryId}`,
        inventoryId: l.inventoryId ?? null,
        inventoryCode: inv?.code ?? null,
        inventoryName: inv?.name ?? null,
        variant1: l.variant1 ?? null,
        variant2: l.variant2 ?? null,
        colorCardId: l.colorCardId ?? null,
        colorCode: cc?.code ?? null,
        colorName: cc?.name ?? null,
        wastage: Number(l.wastage) || 0,
        markerWidth: l.markerWidth != null ? Number(l.markerWidth) : null,
        markerLength: l.markerLength != null ? Number(l.markerLength) : null,
        m2Weight: l.m2Weight != null ? Number(l.m2Weight) : null,
      });
    }
    // Existing Cutting Cards (with at least one entry) for a Fabric that no longer applies to this
    // color — e.g. its line is not mapped to it — are still listed, flagged `notMapped`, so the
    // entries already recorded stay readable and editable. Nothing is created, moved or changed.
    const existing = await this.prisma.cuttingCard.findMany({
      where: { workOrderId },
      select: { productionColor: true, materialKey: true, materialLabel: true, _count: { select: { entries: true } } },
    });
    for (const card of existing) {
      if (!card._count.entries || !sameColor(card.productionColor, productionColor)) continue;
      if (out.some((f) => f.materialKey === card.materialKey)) continue;
      const l = byMaterial.get(card.materialKey)?.[0];
      const inv = l?.inventoryId != null ? names.get(Number(l.inventoryId)) : undefined;
      out.push({
        materialKey: card.materialKey,
        materialLabel: card.materialLabel || String(l?.variant1 || '').trim() || inv?.code || inv?.name || card.materialKey,
        inventoryId: l?.inventoryId ?? null,
        inventoryCode: inv?.code ?? null,
        inventoryName: inv?.name ?? null,
        variant1: l?.variant1 ?? null,
        variant2: null, colorCardId: null, colorCode: null, colorName: null,
        wastage: 0, markerWidth: null, markerLength: null, m2Weight: null,
        notMapped: true,
      });
    }
    return out;
  }

  // Inventory Code/Name for a batch of Fabric Card ids — the exact same IM_Item table/columns
  // fabric-yarn-requirements.service.ts's own resolveInventoryNames() reads (that copy is private,
  // so this is a same-shaped query here rather than a new cross-module dependency for one lookup).
  private async resolveInventoryNames(ids: number[]): Promise<Map<number, { code: string; name: string }>> {
    const distinct = Array.from(new Set(ids.filter((id) => id != null)));
    if (!distinct.length) return new Map();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "InventoryCode" as code, "InventoryName" as name
      FROM "IM_Item" WHERE "RecId" IN (${Prisma.join(distinct)})
    `);
    return new Map(rows.map((r) => [Number(r.id), { code: r.code, name: r.name }]));
  }

  // Sum of already-SAVED Cut Qty (i.e. every Cutting Entry's own per-size quantities) across every
  // Fabric's own CuttingCard row for this (Work Order, Color) — used only for the main Cutting
  // Card screen's read-only preview panel (the per-Fabric Cutting Entry screen is where entries
  // are actually logged/edited). Never persisted itself; always a live re-aggregation.
  async getColorCutTotals(workOrderId: number, productionColor: string): Promise<Record<string, number>> {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const color = productionColor.trim();
    const cards = await this.prisma.cuttingCard.findMany({
      where: { workOrderId, productionColor: { equals: color, mode: 'insensitive' } },
      include: { entries: { include: { sizes: true } } },
    });
    const bySize: Record<string, number> = {};
    for (const card of cards) {
      for (const entry of card.entries) {
        for (const s of entry.sizes) {
          bySize[s.sizeCode] = (bySize[s.sizeCode] || 0) + Number(s.quantity);
        }
      }
    }
    return bySize;
  }

  // Same aggregation as getColorCutTotals above, but for EVERY color of the Work Order in one query
  // — used by Order Manufacturing Entry's read model (order-manufacturing.service.ts) so its
  // "Cutting" column is the exact same Cut Qty definition the Cutting Card screens already show,
  // never a second calculation. Keyed by lowercased/trimmed color, then size.
  async getCutTotalsByColor(workOrderId: number): Promise<Map<string, Record<string, number>>> {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const cards = await this.prisma.cuttingCard.findMany({
      where: { workOrderId },
      include: { entries: { include: { sizes: true } } },
    });
    const out = new Map<string, Record<string, number>>();
    for (const card of cards) {
      const key = card.productionColor.trim().toLowerCase();
      const bySize = out.get(key) ?? {};
      for (const entry of card.entries) {
        for (const s of entry.sizes) bySize[s.sizeCode] = (bySize[s.sizeCode] || 0) + Number(s.quantity);
      }
      out.set(key, bySize);
    }
    return out;
  }

  // Get-or-create, idempotent on the (workOrderId, productionColor, materialKey) unique key —
  // opening the Cutting Entry screen for the same Work Order + Color + Fabric never creates a
  // second row, and a DIFFERENT Fabric under the same Work Order + Color always gets its own.
  // The color is matched the way sameColor() matches it everywhere else here (trimmed, any letter
  // case), so "Red" and "RED" never become two cards for the one Production Color.
  private async getOrCreateCard(workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, userId?: string) {
    const color = productionColor.trim();
    const existing = await this.prisma.cuttingCard.findFirst({
      where: { workOrderId, materialKey, productionColor: { equals: color, mode: 'insensitive' } },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return existing;
    return this.prisma.cuttingCard.create({ data: { workOrderId, productionColor: color, materialKey, materialLabel, createdBy: userId ?? null } });
  }

  // FI_Account Code/Name for a batch of Factory ids — the exact same real Factory master
  // MA_WorkOrder.FactoryId already uses (see work-order.service.ts's own HEADER_COLUMNS comment),
  // queried directly here rather than adding a new cross-module AccountService dependency for one
  // batch lookup.
  private async resolveFactoryNames(ids: (number | null | undefined)[]): Promise<Map<number, { code: string; name: string }>> {
    const distinct = Array.from(new Set(ids.filter((id): id is number => id != null)));
    if (!distinct.length) return new Map();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "CurrentAccountCode" as code, "CurrentAccountName" as name
      FROM "FI_Account" WHERE "RecId" IN (${Prisma.join(distinct)}) AND "IsDeleted" = 0
    `);
    return new Map(rows.map((r) => [Number(r.id), { code: r.code, name: r.name }]));
  }

  // Cutting Loss % is deliberately NEVER stored (see CuttingCard's own schema comment) — always
  // (Marker Grams - Actual Grams) / Marker Grams * 100, computed fresh from the two real stored
  // values every time either of them could have changed.
  private cuttingLossPercent(markerGrams: number | null, actualGrams: number | null): number | null {
    if (markerGrams == null || actualGrams == null || markerGrams <= 0) return null;
    return Math.round(((markerGrams - actualGrams) / markerGrams) * 100 * 100) / 100;
  }

  private toNum(v: any): number | null {
    return v == null ? null : Number(v);
  }

  private detailShape(card: any) {
    return {
      markerNo: card.markerNo, spreader: card.spreader, cadOperator: card.cadOperator, cutter: card.cutter,
      specialCode: card.specialCode, explanation: card.explanation, fabricType: card.fabricType,
      markerWeight: this.toNum(card.markerWeight), markerPlies: this.toNum(card.markerPlies), markerCount: this.toNum(card.markerCount),
      sentForCutting: this.toNum(card.sentForCutting), increase: this.toNum(card.increase), returnQty: this.toNum(card.returnQty),
      endOfRoll: this.toNum(card.endOfRoll), clipping: this.toNum(card.clipping),
      markerGrams: this.toNum(card.markerGrams), actualGrams: this.toNum(card.actualGrams),
      cuttingLossPercent: this.cuttingLossPercent(this.toNum(card.markerGrams), this.toNum(card.actualGrams)),
    };
  }

  async getCuttingCard(workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, userId?: string) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    await this.workOrderSvc.get(workOrderId); // 404s if the Work Order itself doesn't exist
    const card = await this.getOrCreateCard(workOrderId, productionColor, materialKey, materialLabel, userId);
    const [sizes, mfg, entryRows] = await Promise.all([
      this.resolveSizes(workOrderId),
      this.getOrderQtyBySize(workOrderId, productionColor),
      this.prisma.cuttingCardEntry.findMany({ where: { cuttingCardId: card.id }, include: { sizes: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    const factoryIds = entryRows.map((e) => e.factoryId).filter((id): id is number => id != null);
    const factories = await this.resolveFactoryNames(factoryIds);

    // Cut Qty per size = SUM across every logged Cutting Entry — never a second, independently
    // editable number (see CuttingCardEntry's own schema comment).
    const cutBySize = new Map<string, number>();
    for (const entry of entryRows) {
      for (const s of entry.sizes) {
        cutBySize.set(s.sizeCode, (cutBySize.get(s.sizeCode) || 0) + Number(s.quantity));
      }
    }
    // Per-size first, always — Grand Total below is a SUM of these already-computed rows, never a
    // separate round(sum(...) * pct) computed from the totals directly.
    const rows: CuttingCardSizeRow[] = sizes.map((sizeCode) => {
      const orderQty = mfg.bySize.get(sizeCode) || 0;
      const willBeCut = this.willBeCutQty(orderQty, mfg.extraCuttingPercent);
      const cutQty = cutBySize.get(sizeCode) || 0;
      return {
        sizeCode,
        orderQty,
        willBeCutQty: willBeCut,
        cutQty,
        less: Math.max(willBeCut - cutQty, 0),
        over: Math.max(cutQty - willBeCut, 0),
      };
    });
    const totals = rows.reduce(
      (acc, r) => ({
        orderQty: acc.orderQty + r.orderQty,
        willBeCutQty: acc.willBeCutQty + r.willBeCutQty,
        cutQty: acc.cutQty + r.cutQty,
        less: acc.less + r.less,
        over: acc.over + r.over,
      }),
      { orderQty: 0, willBeCutQty: 0, cutQty: 0, less: 0, over: 0 },
    );
    const entries = entryRows.map((e) => {
      const factory = e.factoryId != null ? factories.get(e.factoryId) : undefined;
      const entrySizes: Record<string, number> = {};
      let entryTotal = 0;
      for (const s of e.sizes) { entrySizes[s.sizeCode] = Number(s.quantity); entryTotal += Number(s.quantity); }
      return {
        id: e.id, date: e.date, factoryId: e.factoryId, factoryCode: factory?.code ?? null, factoryName: factory?.name ?? null,
        partyNo: e.partyNo, document: e.document, explanation: e.explanation, sizes: entrySizes, total: entryTotal,
      };
    });
    return {
      cardId: card.id,
      workOrderId,
      productionColor: card.productionColor,
      materialKey: card.materialKey,
      materialLabel: card.materialLabel,
      extraCuttingPercent: mfg.extraCuttingPercent,
      sizes,
      rows,
      totals,
      detail: this.detailShape(card),
      entries,
      updatedAt: card.updatedAt,
    };
  }

  // Saves the "Cutting Analysis Detail" panel — one flat set of real fields per (Work Order,
  // Color, Fabric) context (see CuttingCard's own schema comment for why these live on the card
  // itself, not per Entry). Every numeric field is rejected outright if negative, never silently
  // clamped, per the project-wide "no negative values" rule.
  async saveCuttingCardDetail(
    workOrderId: number, productionColor: string, materialKey: string, materialLabel: string,
    detail: Partial<{
      markerNo: string | null; spreader: string | null; cadOperator: string | null; cutter: string | null;
      specialCode: string | null; explanation: string | null; fabricType: string | null;
      markerWeight: number | null; markerPlies: number | null; markerCount: number | null;
      sentForCutting: number | null; increase: number | null; returnQty: number | null;
      endOfRoll: number | null; clipping: number | null; markerGrams: number | null; actualGrams: number | null;
    }>,
    userId?: string,
    companyId?: string,
  ) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    assertAllNonNegative({
      'Marker Weight': detail.markerWeight, 'Marker Plies': detail.markerPlies, 'Marker Count': detail.markerCount,
      'Sent for Cutting': detail.sentForCutting, Increase: detail.increase, Return: detail.returnQty,
      'End of Roll': detail.endOfRoll, Clipping: detail.clipping, 'Marker (Grams)': detail.markerGrams, 'Actual (Grams)': detail.actualGrams,
    });
    const card = await this.getOrCreateCard(workOrderId, productionColor, materialKey, materialLabel, userId);
    const updatedCard = await this.prisma.cuttingCard.update({ where: { id: card.id }, data: detail as any });
    // Only a real persisted change is an Updated event (updatedAt always moves, so it is ignored).
    if (userId && companyId && hasRealChanges(card, updatedCard, ['updatedAt'])) {
      const woNo = await this.workOrderNo(workOrderId);
      await this.audit.recordSafe({
        userId, companyId, screenKey: WORK_ORDER_SCREEN_KEY,
        entityType: 'CuttingCard', entityId: card.id, action: AUDIT_ACTIONS.UPDATE, documentNo: woNo,
        parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: woNo,
        before: { 'Cutting Card (CuttingCard)': card }, after: { 'Cutting Card (CuttingCard)': updatedCard },
      });
    }
    return this.getCuttingCard(workOrderId, productionColor, materialKey, materialLabel, userId);
  }

  // Confirms a CuttingCardEntry genuinely belongs to THIS Work Order AND to the Production Color +
  // Fabric the request is scoped to before allowing it to be mutated/deleted — an entry of another
  // color (or Fabric) can never be edited through this color's context, so one color's Cut
  // quantities can't be changed by mistake from another's screen or a replayed id.
  private async assertEntryBelongsToWorkOrder(entryId: string, workOrderId: number, productionColor: string, materialKey: string) {
    const entry = await this.prisma.cuttingCardEntry.findUnique({ where: { id: entryId }, include: { cuttingCard: true } });
    if (
      !entry || entry.cuttingCard.workOrderId !== workOrderId
      || !sameColor(entry.cuttingCard.productionColor, productionColor) || entry.cuttingCard.materialKey !== materialKey
    ) {
      throw new NotFoundException('Cutting Entry not found for this Work Order, Production Color and Fabric.');
    }
    return entry;
  }

  // Adds one new, real, persisted (blank) Cutting Entry row — the reference screen's own "Add
  // Cutting Entry" action. No size quantities yet (the frontend fills them in per-cell via
  // setCuttingEntrySize below); an entry with zero sizes simply contributes 0 to every size's Cut
  // total, exactly like a freshly Added Color row on Manufacturing Quantities contributes 0 until
  // sizes are typed in.
  async addCuttingEntry(workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, userId?: string, companyId?: string) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    await this.assertMappedForNewEntry(workOrderId, productionColor, materialKey);
    const card = await this.getOrCreateCard(workOrderId, productionColor, materialKey, materialLabel, userId);
    const entry = await this.prisma.cuttingCardEntry.create({ data: { cuttingCardId: card.id } });
    await this.auditEntry(AUDIT_ACTIONS.CREATE, workOrderId, card.id, entry.id, null, await this.loadEntry(entry.id), userId, companyId);
    return this.getCuttingCard(workOrderId, productionColor, materialKey, materialLabel, userId);
  }

  async updateCuttingEntry(
    workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, entryId: string,
    patch: Partial<{ date: string | null; factoryId: number | null; partyNo: string | null; document: string | null; explanation: string | null }>,
    userId?: string,
    companyId?: string,
  ) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const owned = await this.assertEntryBelongsToWorkOrder(entryId, workOrderId, productionColor, materialKey);
    const before = userId && companyId ? await this.loadEntry(entryId) : null;
    await this.prisma.cuttingCardEntry.update({
      where: { id: entryId },
      data: { ...patch, date: patch.date === undefined ? undefined : (patch.date ? new Date(patch.date) : null) },
    });
    if (before) {
      const after = await this.loadEntry(entryId);
      if (hasRealChanges(before, after)) await this.auditEntry(AUDIT_ACTIONS.UPDATE, workOrderId, owned.cuttingCardId, entryId, before, after, userId, companyId);
    }
    return this.getCuttingCard(workOrderId, productionColor, materialKey, materialLabel, userId);
  }

  // Upserts ONE size cell within ONE Cutting Entry — negative quantities rejected outright.
  async setCuttingEntrySize(
    workOrderId: number, productionColor: string, materialKey: string, materialLabel: string,
    entryId: string, sizeCode: string, quantity: number, userId?: string, companyId?: string,
  ) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    assertNonNegative(quantity, `Cut Qty (${sizeCode})`);
    const owned = await this.assertEntryBelongsToWorkOrder(entryId, workOrderId, productionColor, materialKey);
    const before = userId && companyId ? await this.loadEntry(entryId) : null;
    await this.prisma.cuttingCardEntrySize.upsert({
      where: { entryId_sizeCode: { entryId, sizeCode } },
      update: { quantity },
      create: { entryId, sizeCode, quantity },
    });
    if (before) {
      const after = await this.loadEntry(entryId);
      if (hasRealChanges(before, after)) await this.auditEntry(AUDIT_ACTIONS.UPDATE, workOrderId, owned.cuttingCardId, entryId, before, after, userId, companyId);
    }
    return this.getCuttingCard(workOrderId, productionColor, materialKey, materialLabel, userId);
  }

  async deleteCuttingEntry(workOrderId: number, productionColor: string, materialKey: string, materialLabel: string, entryId: string, userId?: string, companyId?: string) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const owned = await this.assertEntryBelongsToWorkOrder(entryId, workOrderId, productionColor, materialKey);
    const before = userId && companyId ? await this.loadEntry(entryId) : null; // last valid state incl. sizes
    await this.prisma.cuttingCardEntry.delete({ where: { id: entryId } }); // CuttingCardEntrySize rows cascade
    if (before) await this.auditEntry(AUDIT_ACTIONS.DELETE, workOrderId, owned.cuttingCardId, entryId, before, null, userId, companyId);
    return this.getCuttingCard(workOrderId, productionColor, materialKey, materialLabel, userId);
  }

  // ── Complete-Order Cutting ────────────────────────────────────────────────────────────────
  // The Cutting Entry screen for the whole Work Order: every Production Color a Fabric applies to,
  // with ONE size-wise Order / Will Be Cut / Cut / Less / Over summary (totals.bySize — each figure
  // the sum of the colors' own per-size figures, so one color's over-cut never hides another's
  // shortfall) and every color's entries tagged with their color. Read-only: storage is unchanged —
  // one CuttingCard per (Work Order, Color, Fabric) — and entries are added/edited/deleted through
  // the per-color methods above, so Colour-wise Cutting shows exactly the same entries and Cut.

  // The Work Order's Fabrics (one per materialKey), each with the Production Colors it applies to,
  // in Manufacturing Quantities' color order — the per-color listApplicableFabrics rule, unioned.
  // `notMappedColors`: the colors listed only because an existing Cutting Card has entries there
  // (listApplicableFabrics' `notMapped`) — shown and editable, never offered for a new entry.
  // `notMapped` is true when every one of the Fabric's colors is such a color.
  async listOrderFabrics(workOrderId: number): Promise<(ApplicableFabric & { colors: string[]; notMappedColors: string[] })[]> {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    const { colorsInOrder } = await this.getAllVariantQuantities(workOrderId);
    const out = new Map<string, ApplicableFabric & { colors: string[]; notMappedColors: string[] }>();
    for (const color of colorsInOrder) {
      for (const f of await this.listApplicableFabrics(workOrderId, color)) {
        const found = out.get(f.materialKey);
        if (!found) {
          out.set(f.materialKey, { ...f, colors: [color], notMappedColors: f.notMapped ? [color] : [] });
          continue;
        }
        found.colors.push(color);
        if (f.notMapped) found.notMappedColors.push(color);
        // Describe the Fabric by a color it IS mapped to, when it has one.
        else if (found.notMapped) out.set(f.materialKey, { ...f, colors: found.colors, notMappedColors: found.notMappedColors });
      }
    }
    return Array.from(out.values()).map((f) => ({ ...f, notMapped: f.notMappedColors.length === f.colors.length }));
  }

  // A new Cutting Entry needs the Fabric to apply to that color under the current mapping — an
  // existing Cutting Card listed only as `notMapped` keeps its entries editable but gets no new ones.
  private async assertMappedForNewEntry(workOrderId: number, productionColor: string, materialKey: string) {
    const fabric = (await this.listApplicableFabrics(workOrderId, productionColor)).find((f) => f.materialKey === materialKey);
    if (!fabric || fabric.notMapped) {
      throw new BadRequestException(`This Fabric is not mapped to ${productionColor.trim()} on the Work Order's Fabric BOM — its existing Cutting Entries stay editable, but a new entry needs the Fabric mapped to this Production Color first (Work Order C/S Details).`);
    }
  }

  private async requireOrderFabric(workOrderId: number, materialKey: string) {
    const fabric = (await this.listOrderFabrics(workOrderId)).find((f) => f.materialKey === materialKey);
    if (!fabric) throw new BadRequestException('This Fabric is not on the Work Order\'s Fabric BOM for any of its Production Colors.');
    return fabric;
  }

  // Read-only: never creates a CuttingCard (a color without one simply shows Cut 0 and no entries).
  async getOrderCutting(workOrderId: number, materialKey: string) {
    await this.workOrderSvc.assertOwned(workOrderId); // company isolation
    await this.workOrderSvc.get(workOrderId); // 404s if the Work Order itself doesn't exist
    const fabric = await this.requireOrderFabric(workOrderId, materialKey);
    const [sizes, { byColorSize, extraCuttingPercent }, cards] = await Promise.all([
      this.resolveSizes(workOrderId),
      this.getAllVariantQuantities(workOrderId),
      this.prisma.cuttingCard.findMany({
        where: { workOrderId, materialKey },
        include: { entries: { include: { sizes: true }, orderBy: { createdAt: 'asc' } } },
      }),
    ]);
    const factories = await this.resolveFactoryNames(cards.flatMap((c) => c.entries.map((e) => e.factoryId)));
    const zero = () => ({ orderQty: 0, willBeCutQty: 0, cutQty: 0, less: 0, over: 0 });
    const grand: Record<string, ReturnType<typeof zero>> = Object.fromEntries(sizes.map((s) => [s, zero()]));
    const entries: any[] = [];
    const colors = fabric.colors.map((color) => {
      const card = cards.find((c) => sameColor(c.productionColor, color)) ?? null;
      const cutBySize = new Map<string, number>();
      for (const e of card?.entries ?? []) for (const s of e.sizes) cutBySize.set(s.sizeCode, (cutBySize.get(s.sizeCode) || 0) + Number(s.quantity));
      const orderBySize = byColorSize.get(color) ?? new Map<string, number>();
      const rows: CuttingCardSizeRow[] = sizes.map((sizeCode) => {
        const orderQty = orderBySize.get(sizeCode) || 0;
        const willBeCutQty = this.willBeCutQty(orderQty, extraCuttingPercent);
        const cutQty = cutBySize.get(sizeCode) || 0;
        const row = { sizeCode, orderQty, willBeCutQty, cutQty, less: Math.max(willBeCutQty - cutQty, 0), over: Math.max(cutQty - willBeCutQty, 0) };
        for (const k of Object.keys(grand[sizeCode]) as (keyof ReturnType<typeof zero>)[]) grand[sizeCode][k] += row[k];
        return row;
      });
      const totals = rows.reduce((acc, r) => {
        for (const k of Object.keys(acc) as (keyof typeof acc)[]) acc[k] += r[k];
        return acc;
      }, zero());
      for (const e of card?.entries ?? []) {
        const factory = e.factoryId != null ? factories.get(e.factoryId) : undefined;
        const entrySizes: Record<string, number> = {};
        let total = 0;
        for (const s of e.sizes) { entrySizes[s.sizeCode] = Number(s.quantity); total += Number(s.quantity); }
        entries.push({
          id: e.id, color, cardId: card!.id, createdAt: e.createdAt, date: e.date, factoryId: e.factoryId,
          factoryCode: factory?.code ?? null, factoryName: factory?.name ?? null,
          partyNo: e.partyNo, document: e.document, explanation: e.explanation, sizes: entrySizes, total,
        });
      }
      return { color, cardId: card?.id ?? null, rows, totals, notMapped: fabric.notMappedColors.includes(color) };
    });
    entries.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const grandTotals = Object.values(grand).reduce((acc, r) => {
      for (const k of Object.keys(acc) as (keyof typeof acc)[]) acc[k] += r[k];
      return acc;
    }, zero());
    return {
      workOrderId, materialKey, materialLabel: fabric.materialLabel, extraCuttingPercent, sizes,
      colors, notMappedColors: fabric.notMappedColors, totals: { bySize: grand, grand: grandTotals }, entries,
    };
  }
}
