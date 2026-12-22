import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, AUDIT_ACTIONS, hasRealChanges } from '../audit/audit.service';
import { WorkOrderService } from './work-order.service';
import { CuttingCardService } from './cutting-card.service';
import { FabricYarnRequirementsService } from './fabric-yarn-requirements.service';
import { sanitizeRawRow } from './raw-row.util';
import { assertOwnedRow, assertRefsSameCompany, currentLegacyCompany } from './legacy-company-scope';
import { ownStyleCardIdForRequest } from '../plm/plm-card-scope';
import { assertAllNonNegative } from './numeric-guards.util';
import { lineDailyReady, lineDirectReady, lineProgress } from './line-tna-progress';

// Order Manufacturing Entry — MenuItem.href, same screenKey convention every audited screen uses.
export const ORDER_MANUFACTURING_SCREEN_KEY = '/legacy-erp/order-manufacturing-entry';

// Same Color‖Size convention work-order.service.ts / cutting-card.service.ts already use to encode
// Manufacturing Quantities into MA_WorkOrderItemVariant.Explanation. Do not diverge from it.
const COLOR_SIZE_SEP = '‖';

// Order Manufacturing Entry — NOT a new entity. Manufacturing transactions live in the already-
// existing, already-migrated legacy tables MA_WorkOrderProduction (header: one row per entry) and
// MA_WorkOrderProductionVariant (child: one row per Color×Size, FK -> MA_WorkOrderItemVariant), both
// 0 rows before this feature (first writer). Every screen field maps onto a REAL existing column:
//   Factory -> CurrentAccountId (FK FI_Account)      Date -> ProductionDate
//   Explanation / AdditionalInformation / PartyNo / DocumentNo / Weight -> same-named columns
//   Process -> ProcessId (FK MA_Process — the existing 'process' master)
//   Type -> ProductionSubType = MA_QualityType.RecId (the existing 'quality-type' master; the table
//           has no dedicated Quality FK column, so this is the closest existing smallint slot)
//   Size quantities -> MA_WorkOrderProductionVariant.Quantity (Color/Size derived from the linked
//           MA_WorkOrderItemVariant.Explanation)
// The legacy schema carries no lookup table for InOut / IsRepair, so the convention is defined once
// here: InOut 1 = IN (receive from factory), 2 = OUT (send to factory); IsRepair 1 marks the two
// Repair flows. ProductionType is set to 1 ("manufacturing entry") on every row this screen writes.
export type ManufacturingMode = 'in' | 'out' | 'repair-sent' | 'repair-received';
const MODES: Record<ManufacturingMode, { inOut: number; isRepair: number; label: string }> = {
  in: { inOut: 1, isRepair: 0, label: 'Manufacturing IN' },
  out: { inOut: 2, isRepair: 0, label: 'Manufacturing OUT' },
  'repair-sent': { inOut: 2, isRepair: 1, label: 'Sent (Repair)' },
  'repair-received': { inOut: 1, isRepair: 1, label: 'Received (Repair)' },
};
const PRODUCTION_TYPE_MANUFACTURING = 1;

export interface EntryRowDto {
  id?: number | null;
  factoryId?: number | null;
  date?: string | null;
  explanation?: string | null;
  additionalInformation?: string | null;
  partyNo?: string | null;
  documentNo?: string | null;
  qualityTypeId?: number | null;
  weight?: number | null;
  sizes?: Record<string, number>;
  /** Manufacturing IN only: the line process (Line-wise TNA) this receipt was produced on. Left out = unchanged;
   *  null = not linked to a line. */
  lineProcessId?: number | null;
  /** Manufacturing IN only: a production line chosen WITHOUT a TNA plan (lineProcessId null). Left out = unchanged. */
  lineId?: number | null;
  /** Manufacturing IN only: price per piece -> MA_WorkOrderProduction.UnitPrice (company currency). Left out = unchanged. */
  unitPrice?: number | null;
}
export interface SaveEntriesDto {
  workOrderId: number;
  processId: number;
  color: string;
  mode: ManufacturingMode;
  rows: EntryRowDto[];
  deletedIds?: number[];
}
export interface PriceContractRowDto {
  id?: number | null;
  factoryId?: number | null;
  price?: number | null;
  forexId?: number | null;
  quantity?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  explanation?: string | null;
}

type Names = Map<number, { code: string | null; name: string | null }>;
/** A line a Manufacturing IN entry can be booked to: a planned line process (key lp:<id>) or, without a plan, a line
 *  of the Production Lines master (key line:<id>, lineProcessId null). */
export interface LineOption {
  key: string; planned: boolean; lineProcessId: number | null; lineId: number; lineCode: string | null; lineName: string | null;
  color: string | null; size: string | null; lotNo: string | null; selectable: boolean; label: string;
}
export type LineTarget = { lineProcessId: number | null; lineId: number | null } | null;
interface NormalizedEntry {
  id: number | null;
  factoryId: number | null;
  date: string | null;
  explanation: string | null;
  additionalInformation: string | null;
  partyNo: string | null;
  documentNo: string | null;
  qualityTypeId: number | null;
  weight: number | null;
  sizes: Record<string, number>;
  /** MA_WorkOrderProduction.UnitPrice (price per piece; Manufacturing IN). */
  unitPrice?: number | null;
}
/** The entry's amount: total pieces × price per piece (null = no price). */
const amountOf = (e: { unitPrice?: number | null; sizes: Record<string, number> }) =>
  e.unitPrice == null ? null : Math.round(Object.values(e.sizes).reduce((a, b) => a + b, 0) * e.unitPrice * 100) / 100;
export const MAX_UNIT_PRICE = 1e12;

const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s ? s : null;
};
const intOrNull = (v: unknown): number | null => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};
const numOrNull = (v: unknown): number | null => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const dayOf = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};
const ck = (s: string) => s.trim().toLowerCase();
// ColorCard.color is stored in mixed formats (#RRGGBB, #AARRGGBB — see live rows); normalized to a
// plain opaque #RRGGBB for display swatches only, never persisted anywhere.
const toHex = (c?: string | null): string | null => {
  if (!c) return null;
  const s = c.replace('#', '');
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toUpperCase()}`;
  if (/^[0-9a-f]{8}$/i.test(s)) return `#${s.slice(2).toUpperCase()}`;
  return null;
};

type LegacyProcess = { id: number; code: string | null; name: string | null };
export type RouteProcessProblem = 'not-linked' | 'linked-process-missing';
export interface ResolvedRouteProcess {
  /** The Route Card line's own process (PLM ProcessCard) — what the Route Card screen shows. */
  routeProcess: { id: string; code: string; name: string };
  /** The legacy MA_Process it is recorded under (ProcessCard.legacyProcessId), or null. */
  legacy: LegacyProcess | null;
  problem: RouteProcessProblem | null;
}

/**
 * A Route Card's active lines (already in the Route's order) resolved to the legacy MA_Process
 * Order Manufacturing Entry records under — only through the explicit ProcessCard.legacyProcessId
 * link (never by name or code: the two masters' codes differ). A line with no link, or a link to a
 * deleted / missing MA_Process, is kept with its problem so it is reported, not dropped.
 */
export function resolveRouteProcesses(
  lines: { processCardId: string; code: string; name: string; legacyProcessId: number | null }[],
  legacyById: Map<number, LegacyProcess>,
): ResolvedRouteProcess[] {
  return lines.map((l) => {
    const routeProcess = { id: l.processCardId, code: l.code, name: l.name };
    if (l.legacyProcessId == null) return { routeProcess, legacy: null, problem: 'not-linked' as const };
    const legacy = legacyById.get(Number(l.legacyProcessId)) ?? null;
    return { routeProcess, legacy, problem: legacy ? null : ('linked-process-missing' as const) };
  });
}

@Injectable()
export class OrderManufacturingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly workOrderSvc: WorkOrderService,
    private readonly cuttingSvc: CuttingCardService,
    private readonly fabricYarnSvc: FabricYarnRequirementsService,
  ) {}

  private modeDef(mode: string) {
    const def = MODES[mode as ManufacturingMode];
    if (!def) throw new BadRequestException(`Unknown manufacturing mode "${mode}".`);
    return def;
  }

  // ── small master resolvers ────────────────────────────────────────────────────────────────
  private async accountNames(ids: (number | null | undefined)[]): Promise<Names> {
    const d = Array.from(new Set(ids.filter((i): i is number => i != null)));
    if (!d.length) return new Map();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId" as id, "CurrentAccountCode" as code, "CurrentAccountName" as name FROM "FI_Account" WHERE "RecId" IN (${Prisma.join(d)})`);
    return new Map(rows.map((r) => [Number(r.id), { code: r.code, name: r.name }]));
  }
  private async qualityTypes(): Promise<{ id: number; code: string | null; name: string | null }[]> {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "QualityCode" as code, "QualityName" as name FROM "MA_QualityType"
      WHERE COALESCE("IsDeleted", 0) = 0 AND COALESCE("InUse", 1) <> 0 ORDER BY "RecId"
    `);
    return rows.map((r) => ({ id: Number(r.id), code: r.code, name: r.name }));
  }
  /**
   * The processes this Work Order may record, from its Route: Work Order (MA_WorkOrder.StyleCardId)
   * → Style Card (bomRouteCardId) → Route Card → its active RouteCardLine rows, in the Route Card
   * screen's own order (RouteCardLine.sequence) → each line's ProcessCard → its explicitly linked
   * legacy MA_Process (ProcessCard.legacyProcessId; see resolveRouteProcesses).
   *  - No Route: every MA_Process, unrestricted (unchanged behaviour).
   *  - A Route: `routeProcesses` lists every one of its active processes; `processes` only those
   *    with a live legacy process (the ones an entry can store); `diagnostics` says, per process, why
   *    one is not available. Never falls back to every process — an empty Route allows nothing.
   */
  async allowedProcesses(workOrderId: number) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const master: LegacyProcess[] = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT "RecId" as id, "ProcessCode" as code, "ProcessName" as name FROM "MA_Process" WHERE COALESCE("IsDeleted", 0) = 0 ORDER BY "ProcessName", "RecId"`))
      .map((r: any) => ({ id: Number(r.id), code: (r.code as string | null) ?? null, name: (r.name as string | null) ?? null }));
    const wo = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "StyleCardId" as "styleCardId" FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} AND "IsDeleted" = 0`);
    if (!wo[0]) throw new NotFoundException('Work order not found');
    // Only the company's own Style Card's Route (an older link to another company's card counts as no route).
    const styleCardId = await ownStyleCardIdForRequest(this.prisma, wo[0].styleCardId as string | null);
    const routes = styleCardId ? await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT rc."id", rc."code", rc."name" FROM "StyleCard" sc JOIN "RouteCard" rc ON rc."id" = sc."bomRouteCardId" WHERE sc."id" = ${styleCardId}`) : [];
    const route = routes[0] ? { id: String(routes[0].id), code: String(routes[0].code), name: String(routes[0].name) } : null;
    if (!route) return { restricted: false, reason: 'no-route' as const, route: null, processes: master, routeProcesses: [] as ResolvedRouteProcess[], diagnostics: [] as string[] };

    const lines = sanitizeRawRow(await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT pc."id" as "processCardId", pc."code", pc."name", pc."legacyProcessId"
      FROM "RouteCardLine" l JOIN "ProcessCard" pc ON pc."id" = l."processId"
      WHERE l."routeCardId" = ${route.id} AND l."isActive" = true
      ORDER BY l."sequence" ASC`));
    const routeProcesses = resolveRouteProcesses(lines.map((l: any) => ({
      processCardId: String(l.processCardId), code: String(l.code), name: String(l.name), legacyProcessId: l.legacyProcessId == null ? null : Number(l.legacyProcessId),
    })), new Map(master.map((m) => [m.id, m])));
    const processes: LegacyProcess[] = [];
    for (const r of routeProcesses) if (r.legacy && !processes.some((p) => p.id === r.legacy!.id)) processes.push(r.legacy);
    const label = (p: { code: string | null; name: string | null }) => [p.code, p.name].filter(Boolean).join(' ');
    const diagnostics = routeProcesses.filter((r) => r.problem).map((r) => r.problem === 'not-linked'
      ? `Route process ${label(r.routeProcess)} has no linked legacy process (MA_Process) — it cannot be recorded here until its Process Card is linked to one.`
      : `Route process ${label(r.routeProcess)} is linked to a legacy process that no longer exists — its Process Card needs a new link.`);
    if (!routeProcesses.length) diagnostics.push(`Route ${label(route)} has no active processes.`);
    return { restricted: true, reason: routeProcesses.length ? null : ('no-route-processes' as const), route, processes, routeProcesses, diagnostics };
  }

  private async processInfo(processId: number | null) {
    if (processId == null) return null;
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId" as id, "ProcessCode" as code, "ProcessName" as name FROM "MA_Process" WHERE "RecId" = ${processId} AND COALESCE("IsDeleted", 0) = 0`);
    return rows[0] ? { id: Number(rows[0].id), code: rows[0].code as string | null, name: rows[0].name as string | null } : null;
  }

  // "Locking" for this screen follows the Work Order's own persisted state (MA_WorkOrder.IsClosed /
  // IsLocked / IsCancelled) — the same flags the Work Order screen owns — checked from the DB on every write.
  private async lockReason(workOrderId: number): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "IsClosed" as c, "IsLocked" as l, "IsCancelled" as x FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId} AND "IsDeleted" = 0`);
    const r = rows[0];
    if (!r) throw new NotFoundException('Work order not found');
    if (Number(r.x) === 1) return 'This Work Order is cancelled.';
    if (Number(r.c) === 1) return 'This Work Order is closed.';
    if (Number(r.l) === 1) return 'This Work Order is locked.';
    return null;
  }
  private async assertOpen(workOrderId: number) {
    const reason = await this.lockReason(workOrderId);
    if (reason) throw new ForbiddenException(`${reason} Manufacturing entries cannot be changed.`);
  }

  // ── transactions -> per (color,size) aggregates ────────────────────────────────────────────
  private async loadAggregates(workOrderId: number, processId: number | null) {
    const bySizeByColor = new Map<string, Record<string, { sent: number; received: number; returned: number }>>();
    const qualityByColor = new Map<string, Map<number, number>>();
    if (processId == null) return { bySizeByColor, qualityByColor };
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT p."InOut" as "inOut", COALESCE(p."IsRepair", 0) as "isRepair", p."ProductionSubType" as "qualityTypeId",
             iv."Explanation" as explanation, v."Quantity" as quantity
      FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      JOIN "MA_WorkOrderProductionVariant" v ON v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0
      JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
      WHERE it."WorkOrderId" = ${workOrderId} AND p."IsDeleted" = 0 AND p."ProcessId" = ${processId}
    `);
    for (const r of rows) {
      const [colorRaw, sizeRaw] = String(r.explanation || '').split(COLOR_SIZE_SEP);
      const color = ck(colorRaw || '');
      const size = (sizeRaw || '').trim();
      if (!color || !size) continue;
      const q = Number(r.quantity) || 0;
      const bySize = bySizeByColor.get(color) ?? {};
      const cell = bySize[size] ?? { sent: 0, received: 0, returned: 0 };
      const inOut = Number(r.inOut);
      const repair = Number(r.isRepair) === 1;
      if (inOut === 1) cell.received += q;            // Manufacturing IN + Received (Repair)
      else if (inOut === 2 && !repair) cell.sent += q; // Manufacturing OUT
      else if (inOut === 2 && repair) cell.returned += q; // Sent (Repair)
      bySize[size] = cell;
      bySizeByColor.set(color, bySize);
      if (inOut === 1 && r.qualityTypeId != null) {
        const qm = qualityByColor.get(color) ?? new Map<number, number>();
        qm.set(Number(r.qualityTypeId), (qm.get(Number(r.qualityTypeId)) || 0) + q);
        qualityByColor.set(color, qm);
      }
    }
    return { bySizeByColor, qualityByColor };
  }

  // ── BOM material columns (real BOM/recipe — never hardcoded) ────────────────────────────────
  // Fabric/Trim go through FabricYarnRequirementsService.resolveBomLines (the audited "Work Order's own
  // BOM wins, else the Style Card BOM" priority the Requirements/Cutting screens already trust);
  // Ornament/Process only ever exist as the Work Order's own BOM. Grouped by the same material key
  // work-orders/page.tsx's C/S Details already uses, so "MAIN FAB" means the same thing everywhere.
  private async buildMaterials(workOrderId: number, colors: string[]) {
    type Group = { key: string; lineType: string; label: string; inventoryId: number | null; mainFabric: boolean; lines: any[] };
    const groups = new Map<string, Group>();
    const add = (lineType: string, lines: any[], mainOf: (l: any) => boolean) => {
      for (const l of lines) {
        const v1 = String(l.variant1 || '').trim();
        if (!v1 && l.inventoryId == null) continue;
        const key = v1 ? `${lineType}:variant:${v1.toLowerCase()}` : `${lineType}:card:${l.inventoryId}`;
        const g = groups.get(key) ?? { key, lineType, label: v1, inventoryId: l.inventoryId ?? null, mainFabric: false, lines: [] as any[] };
        g.lines.push(l);
        g.mainFabric = g.mainFabric || mainOf(l);
        groups.set(key, g);
      }
    };
    for (const lt of ['fabric', 'trim'] as const) {
      const lines = await this.fabricYarnSvc.resolveBomLines(workOrderId, lt);
      const styleIds = lines.filter((l) => l.isMaster === undefined).map((l) => String(l.id));
      const styleMain = styleIds.length
        ? new Map((await this.prisma.styleBomLine.findMany({ where: { id: { in: styleIds } }, select: { id: true, mainFabric: true } })).map((s) => [s.id, s.mainFabric]))
        : new Map<string, boolean>();
      add(lt, lines, (l) => (l.isMaster !== undefined ? !!l.isMaster : !!styleMain.get(String(l.id))));
    }
    for (const lt of ['ornament', 'process'] as const) {
      add(lt, await this.workOrderSvc.listBom(workOrderId, lt), (l) => !!l.isMaster);
    }
    const all = Array.from(groups.values());
    const invIds = Array.from(new Set(all.map((g) => g.inventoryId).filter((i): i is number => i != null)));
    const cardIds = Array.from(new Set(all.flatMap((g) => g.lines.map((l) => l.colorCardId as string | null)).filter((c): c is string => !!c)));
    const [inv, cards] = await Promise.all([
      invIds.length ? this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId" as id, "InventoryCode" as code, "InventoryName" as name FROM "IM_Item" WHERE "RecId" IN (${Prisma.join(invIds)})`) : Promise.resolve([] as any[]),
      cardIds.length ? this.prisma.colorCard.findMany({ where: { id: { in: cardIds } }, select: { id: true, code: true, name: true, color: true } }) : Promise.resolve([] as any[]),
    ]);
    const invById = new Map(inv.map((r) => [Number(r.id), r]));
    const cardById = new Map(cards.map((c: any) => [c.id, c]));
    // Main Fabric first (stable within each partition), same ordering the Work Order's C/S Details uses.
    const ordered = [...all].sort((a, b) => (b.mainFabric ? 1 : 0) - (a.mainFabric ? 1 : 0));
    const columns = ordered.map((g) => {
      const item = g.inventoryId != null ? invById.get(g.inventoryId) : undefined;
      return { key: g.key, lineType: g.lineType, label: g.label || item?.name || item?.code || `Item #${g.inventoryId}`, mainFabric: g.mainFabric };
    });
    const cellsByColor = new Map<string, Record<string, { code: string | null; name: string | null; hex: string | null }>>();
    for (const color of colors) {
      const cells: Record<string, { code: string | null; name: string | null; hex: string | null }> = {};
      for (const g of ordered) {
        // Explicit Production Color mapping only (Variant-2 = this color). A line without Variant-2
        // is either unmapped (has a Material Color — applies to no color) or a no-colour common
        // line (no colour to show either way), so neither supplies this cell's colour.
        const line = ck(color) ? g.lines.find((l) => ck(String(l.variant2 || '')) === ck(color)) : undefined;
        const card = line?.colorCardId ? cardById.get(line.colorCardId) : undefined;
        cells[g.key] = card ? { code: card.code, name: card.name, hex: toHex(card.color) } : { code: null, name: null, hex: null };
      }
      cellsByColor.set(ck(color), cells);
    }
    return { columns, cellsByColor };
  }

  // ── the one read model both the main screen and the child screen's bottom summary use ──────
  private async buildReadModel(workOrderId: number, processId: number | null) {
    const matrix = await this.cuttingSvc.getColorMatrix(workOrderId); // 404s if WO missing
    const colorNames = matrix.colors.map((c) => c.color);
    const [cut, agg, mats, qualityTypes] = await Promise.all([
      this.cuttingSvc.getCutTotalsByColor(workOrderId),
      this.loadAggregates(workOrderId, processId),
      this.buildMaterials(workOrderId, colorNames),
      this.qualityTypes(),
    ]);
    const sizes = matrix.sizes;
    const blank = () => ({ order: 0, willBeCut: 0, cutting: 0, sent: 0, received: 0, returned: 0, balance: 0 });
    type Cell = ReturnType<typeof blank>;
    const addTo = (t: Cell, c: Cell) => { (Object.keys(t) as (keyof Cell)[]).forEach((k) => { t[k] += c[k]; }); };
    const grandBySize: Record<string, Cell> = Object.fromEntries(sizes.map((s) => [s, blank()]));
    const grandTotals = blank();
    const rows = matrix.colors.map((c) => {
      const key = ck(c.color);
      const bySize: Record<string, Cell> = {};
      const totals = blank();
      for (const s of sizes) {
        const t = agg.bySizeByColor.get(key)?.[s];
        const cell: Cell = {
          order: c.bySize[s]?.orderQty || 0,
          willBeCut: c.bySize[s]?.willBeCutQty || 0,
          cutting: cut.get(key)?.[s] || 0,
          sent: t?.sent || 0,
          received: t?.received || 0,
          returned: t?.returned || 0,
          balance: 0,
        };
        // Balance = Order − Received + Return: pieces still owed by the factory. A piece sent back for
        // repair is owed again (+Return) until it is received again (Received includes Received (Repair)).
        cell.balance = cell.order - cell.received + cell.returned;
        bySize[s] = cell;
        addTo(totals, cell);
        addTo(grandBySize[s], cell);
      }
      addTo(grandTotals, totals);
      const q = agg.qualityByColor.get(key);
      const byQuality: Record<string, number> = {};
      if (q) for (const [id, qty] of q) byQuality[String(id)] = qty;
      return { color: c.color, cells: mats.cellsByColor.get(key) || {}, bySize, totals, byQuality };
    });
    const qualityTotals: Record<string, number> = {};
    for (const r of rows) for (const [id, qty] of Object.entries(r.byQuality)) qualityTotals[id] = (qualityTotals[id] || 0) + qty;
    return {
      sizes,
      extraCuttingPercent: matrix.extraCuttingPercent,
      materialColumns: mats.columns,
      qualityColumns: qualityTypes,
      rows,
      grandTotal: { bySize: grandBySize, totals: grandTotals, byQuality: qualityTotals },
    };
  }

  private async header(workOrderId: number, processIdParam: number | null) {
    const wo: any = await this.workOrderSvc.get(workOrderId);
    const [rawProc, accounts] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "ProcessId" as pid FROM "MA_WorkOrder" WHERE "RecId" = ${workOrderId}`),
      this.accountNames([wo.currentAccountId]),
    ]);
    const processId = processIdParam ?? (rawProc[0]?.pid != null ? Number(rawProc[0].pid) : null);
    const ownStyle = await ownStyleCardIdForRequest(this.prisma, wo.styleCardId); // never another company's card
    const [process, style] = await Promise.all([
      this.processInfo(processId),
      ownStyle ? this.prisma.styleCard.findUnique({ where: { id: ownStyle }, select: { id: true, styleNumber: true, title: true, attachments: true } }) : Promise.resolve(null),
    ]);
    const att = Array.isArray(style?.attachments) ? (style!.attachments as any[]) : [];
    const image = att.find((a) => typeof a?.type === 'string' && a.type.startsWith('image/') && a.url);
    const cust = wo.currentAccountId != null ? accounts.get(Number(wo.currentAccountId)) : undefined;
    return {
      workOrder: { id: workOrderId, workOrderNo: wo.workOrderNo as string, customerId: wo.currentAccountId ?? null, customerCode: cust?.code ?? null, customerName: cust?.name ?? null },
      style: style ? { id: style.id, styleNumber: style.styleNumber, title: style.title, imageUrl: (image?.url as string) ?? null } : null,
      process,
      lockReason: await this.lockReason(workOrderId),
    };
  }

  // Main screen read model.
  async getContext(workOrderId: number, processId?: number | null) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const head = await this.header(workOrderId, processId ?? null);
    const model = await this.buildReadModel(workOrderId, head.process?.id ?? null);
    return { ...head, ...model };
  }

  // ── child screen: one (Work Order, Process, Color, mode) ─────────────────────────────────
  private async loadEntries(workOrderId: number, processId: number, color: string, mode: ManufacturingMode, onlyIds?: number[]) {
    const def = MODES[mode];
    const idFilter = onlyIds?.length ? Prisma.sql`AND p."RecId" IN (${Prisma.join(onlyIds)})` : Prisma.sql``;
    const heads = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT p."RecId" as id, p."CurrentAccountId" as "factoryId", to_char(p."ProductionDate", 'YYYY-MM-DD') as date, p."Explanation" as explanation,
             p."AdditionalInformation" as "additionalInformation", p."PartyNo" as "partyNo", p."DocumentNo" as "documentNo",
             p."ProductionSubType" as "qualityTypeId", p."Weight" as weight, p."UnitPrice" as "unitPrice"
      FROM "MA_WorkOrderProduction" p
      JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      WHERE it."WorkOrderId" = ${workOrderId} AND p."IsDeleted" = 0 AND p."ProcessId" = ${processId}
        AND p."InOut" = ${def.inOut} AND COALESCE(p."IsRepair", 0) = ${def.isRepair} ${idFilter}
      ORDER BY p."ProductionDate" NULLS LAST, p."RecId"
    `);
    if (!heads.length) return [] as (NormalizedEntry & { variantIdBySize: Record<string, number> })[];
    const vars = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT v."WorkOrderProductionId" as pid, v."RecId" as vid, v."Quantity" as quantity, iv."Explanation" as explanation
      FROM "MA_WorkOrderProductionVariant" v
      JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
      WHERE COALESCE(v."IsDeleted", 0) = 0 AND v."WorkOrderProductionId" IN (${Prisma.join(heads.map((h) => Number(h.id)))})
    `);
    const byPid = new Map<number, { color: string; sizes: Record<string, number>; variantIdBySize: Record<string, number> }>();
    for (const v of vars) {
      const [c, s] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      if (!c?.trim() || !s?.trim()) continue;
      const e = byPid.get(Number(v.pid)) ?? { color: c.trim(), sizes: {}, variantIdBySize: {} };
      e.sizes[s.trim()] = (e.sizes[s.trim()] || 0) + (Number(v.quantity) || 0);
      e.variantIdBySize[s.trim()] = Number(v.vid);
      byPid.set(Number(v.pid), e);
    }
    const out: (NormalizedEntry & { variantIdBySize: Record<string, number> })[] = [];
    for (const h of sanitizeRawRow(heads)) {
      const e = byPid.get(Number(h.id));
      if (!e || ck(e.color) !== ck(color)) continue; // entry belongs to another color (or has no size rows at all)
      out.push({
        id: Number(h.id), factoryId: h.factoryId != null ? Number(h.factoryId) : null, date: dayOf(h.date),
        explanation: text(h.explanation), additionalInformation: text(h.additionalInformation), partyNo: text(h.partyNo), documentNo: text(h.documentNo),
        qualityTypeId: h.qualityTypeId != null ? Number(h.qualityTypeId) : null, weight: numOrNull(h.weight),
        unitPrice: numOrNull(h.unitPrice), sizes: e.sizes, variantIdBySize: e.variantIdBySize,
      });
    }
    return out;
  }

  async getEntries(workOrderId: number, processId: number, color: string, mode: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const def = this.modeDef(mode);
    const m = mode as ManufacturingMode;
    const head = await this.header(workOrderId, processId);
    if (!head.process) throw new BadRequestException('A valid Process is required.');
    const model = await this.buildReadModel(workOrderId, processId);
    const row = model.rows.find((r) => ck(r.color) === ck(color));
    if (!row) throw new NotFoundException(`"${color}" is not a Production Color of this Work Order.`);
    const entries = await this.loadEntries(workOrderId, processId, row.color, m);
    const names = await this.accountNames(entries.map((e) => e.factoryId));
    const lines = m === 'in' ? await this.lineContext(workOrderId, processId, row.color, entries.map((e) => e.id!)) : null;
    return {
      ...head,
      mode: m,
      modeLabel: def.label,
      color: row.color,
      sizes: model.sizes,
      materialColumns: model.materialColumns,
      colorCells: row.cells,
      qualityTypes: model.qualityColumns,
      // Line-wise TNA (Manufacturing IN only; null = no line tables / another transaction kind): the lines this receipt
      // can be booked to, and each entry's current line. Picking one links the SAME entry — no second entry anywhere.
      // Planned lines (approved allocations) come first; then, when an entry may name a line without a plan, the other
      // In Use lines of the Production Lines master (planned: false — no plan, balance or efficiency for those entries).
      lineOptions: lines?.options ?? null,
      // Manufacturing IN: price per piece of the last priced entry of this order and process, offered for a new row.
      defaultUnitPrice: m === 'in' ? [...entries].reverse().find((e) => e.unitPrice != null)?.unitPrice ?? (await this.lastUnitPrice(workOrderId, processId)) : null,
      entries: entries.map(({ variantIdBySize: _v, ...e }) => {
        const f = e.factoryId != null ? names.get(e.factoryId) : undefined;
        const link = lines?.linkOf.get(e.id!);
        return {
          ...e, factoryCode: f?.code ?? null, factoryName: f?.name ?? null, total: Object.values(e.sizes).reduce((a, b) => a + b, 0), amount: amountOf(e),
          ...(lines ? { lineProcessId: link?.live ? link.lineProcessId : null, lineId: link?.live && link.lineProcessId == null ? link.lineId : null } : {}),
        };
      }),
      summary: { color: row, grandTotal: model.grandTotal },
    };
  }

  private normalizeRow(r: EntryRowDto, sizes: string[]): NormalizedEntry {
    const sz: Record<string, number> = {};
    for (const s of sizes) sz[s] = Number(r.sizes?.[s]) || 0;
    return {
      id: intOrNull(r.id), factoryId: intOrNull(r.factoryId), date: dayOf(r.date), explanation: text(r.explanation),
      additionalInformation: text(r.additionalInformation), partyNo: text(r.partyNo), documentNo: text(r.documentNo),
      qualityTypeId: intOrNull(r.qualityTypeId), weight: numOrNull(r.weight), sizes: sz, unitPrice: numOrNull(r.unitPrice),
    };
  }
  private hasData(e: NormalizedEntry) {
    return e.factoryId != null || e.explanation || e.additionalInformation || e.partyNo || e.documentNo || (e.weight ?? 0) > 0 || Object.values(e.sizes).some((q) => q > 0);
  }

  private snapshot(e: NormalizedEntry, ctx: { workOrderNo: string; process: { id: number; code: string | null; name: string | null }; color: string; modeLabel: string; sizes: string[] }, accounts: Names, quality: Map<number, { code: string | null; name: string | null }>, line?: string | null) {
    const ref = (id: number | null, m: Names) => (id == null ? null : { id, code: m.get(id)?.code ?? null, name: m.get(id)?.name ?? null });
    return {
      'Work Order': ctx.workOrderNo,
      Process: ctx.process,
      'Production Color': ctx.color,
      'Transaction': ctx.modeLabel,
      Factory: ref(e.factoryId, accounts),
      Date: e.date,
      Explanation: e.explanation,
      'Additional Information': e.additionalInformation,
      'Party No': e.partyNo,
      'Document No': e.documentNo,
      Type: ref(e.qualityTypeId, quality),
      Weight: e.weight,
      // Canonical size order with 0 for a size the row has no value for — so a before/after diff
      // compares like with like regardless of the order the DB returned the size rows in.
      Sizes: Object.fromEntries(ctx.sizes.map((s) => [s, e.sizes[s] || 0])),
      Total: Object.values(e.sizes).reduce((a, b) => a + b, 0),
      'Unit Price': e.unitPrice ?? null,
      Amount: amountOf(e),
      ...(line !== undefined ? { Line: line } : {}),
    };
  }

  /** Line-wise TNA for Manufacturing IN: the approved line processes of this order / process / colour (an allocation
   *  without a colour takes every colour) plus any line an entry is already linked to, and each entry's link (live
   *  or removed — WorkOrderLineActual has one row per production entry). Null when the line tables don't exist. */
  private async lineContext(workOrderId: number, processId: number, color: string, productionIds: number[], db: Prisma.TransactionClient | PrismaService = this.prisma) {
    if (!(await lineDailyReady(db))) return null;
    const direct = await lineDirectReady(db);
    const links = productionIds.length ? await db.$queryRaw<any[]>(Prisma.sql`
      SELECT "productionId"::int AS pid, id, "lineProcessId", ${direct ? Prisma.sql`"lineId"` : Prisma.sql`NULL::int`} AS "lineId",
        "deletedAt" IS NULL AS live, to_char("actualDate", 'YYYY-MM-DD') AS "actualDate"
      FROM "WorkOrderLineActual" WHERE "productionId" IN (${Prisma.join(productionIds)})`) : [];
    const linked = [...new Set(links.filter((l) => l.live && l.lineProcessId != null).map((l) => Number(l.lineProcessId)))];
    const rows = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
      SELECT lp.id AS "lineProcessId", lp."itemNo", a."lineId", l."LineCode" AS "lineCode", l."LineName" AS "lineName",
        a.color, a.size, a."lotNo", a.status AS "allocationStatus"
      FROM "WorkOrderLineProcess" lp
      JOIN "WorkOrderLineAllocation" a ON a.id = lp."allocationId"
      JOIN "MA_Line" l ON l."RecId" = a."lineId"
      WHERE a."workOrderId" = ${workOrderId} AND lp."processId" = ${processId}
        AND ((a.status = 'approved' AND (a.color IS NULL OR lower(trim(a.color)) = lower(trim(${color}))))
          ${linked.length ? Prisma.sql`OR lp.id IN (${Prisma.join(linked)})` : Prisma.empty})
      ORDER BY l."LineCode", a.size NULLS FIRST, a."lotNo" NULLS FIRST, lp.id`)) as any[];
    const options: LineOption[] = rows.map((r) => ({
      key: `lp:${Number(r.lineProcessId)}`, planned: true,
      lineProcessId: Number(r.lineProcessId), lineId: Number(r.lineId), lineCode: r.lineCode, lineName: r.lineName,
      color: r.color ?? null, size: r.size ?? null, lotNo: r.lotNo ?? null, selectable: r.allocationStatus === 'approved',
      label: [r.lineCode, r.size ? `size ${r.size}` : null, r.lotNo ? `lot ${r.lotNo}` : null].filter(Boolean).join(' · '),
    }));
    if (direct) {
      // Lines WITHOUT a plan: every In Use line of the company, except one already offered as a planned line for every
      // size (its entries belong to that plan), plus any line an entry is already booked to without a plan.
      const coveredLines = new Set(options.filter((o) => o.selectable && !o.size).map((o) => o.lineId));
      const directLinked = [...new Set(links.filter((l) => l.live && l.lineProcessId == null && l.lineId != null).map((l) => Number(l.lineId)))];
      const ctx = await currentLegacyCompany(this.prisma);
      const master = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
        SELECT "RecId"::int AS id, "LineCode" AS code, "LineName" AS name, COALESCE("InUse", 0) = 1 AS "inUse" FROM "MA_Line"
        WHERE "CompanyId" = ${ctx.legacyCompanyId} AND COALESCE("IsDeleted", 0) = 0
          AND (COALESCE("InUse", 0) = 1 ${directLinked.length ? Prisma.sql`OR "RecId" IN (${Prisma.join(directLinked)})` : Prisma.empty})
        ORDER BY "LineCode", "RecId"`)) as any[];
      for (const l of master) {
        if (coveredLines.has(Number(l.id)) && !directLinked.includes(Number(l.id))) continue;
        options.push({
          key: `line:${Number(l.id)}`, planned: false, lineProcessId: null, lineId: Number(l.id), lineCode: l.code, lineName: l.name,
          color: null, size: null, lotNo: null, selectable: !!l.inUse && !coveredLines.has(Number(l.id)),
          label: `${[l.code, l.name].filter(Boolean).join(' ')} (without plan)`,
        });
      }
    }
    const linkOf = new Map<number, { id: number; lineProcessId: number | null; lineId: number | null; live: boolean; actualDate: string }>(
      links.map((l) => [Number(l.pid), {
        id: Number(l.id), lineProcessId: l.lineProcessId == null ? null : Number(l.lineProcessId), lineId: l.lineId == null ? null : Number(l.lineId),
        live: !!l.live, actualDate: l.actualDate,
      }]));
    return { options, linkOf, direct };
  }

  /** Price per piece of the latest priced Manufacturing IN entry of this order and process (any colour). */
  private async lastUnitPrice(workOrderId: number, processId: number): Promise<number | null> {
    const [r] = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT p."UnitPrice" AS price FROM "MA_WorkOrderProduction" p JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      WHERE it."WorkOrderId" = ${workOrderId} AND p."ProcessId" = ${processId} AND p."IsDeleted" = 0 AND p."InOut" = 1 AND COALESCE(p."IsRepair", 0) = 0
        AND p."UnitPrice" IS NOT NULL
      ORDER BY p."ProductionDate" DESC NULLS LAST, p."RecId" DESC LIMIT 1`);
    return r ? numOrNull(r.price) : null;
  }

  // Save = insert new rows, update changed existing rows (matched by RecId, never by content, so a
  // repeated Save can never duplicate), soft-delete removed rows. Nothing is written for an unchanged
  // row and no audit event is created for it (hasRealChanges).
  async saveEntries(dto: SaveEntriesDto, currentUserId: string, companyId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', Number(dto.workOrderId), 'Work order'); await assertRefsSameCompany(this.prisma, (dto.rows || []).map((r: any) => ['FI_Account', r?.factoryId, 'Factory'] as [string, unknown, string]));
    const def = this.modeDef(dto.mode);
    const workOrderId = Number(dto.workOrderId);
    const processId = Number(dto.processId);
    if (!workOrderId || !processId) throw new BadRequestException('Work Order and Process are required.');
    await this.assertOpen(workOrderId);
    const head = await this.header(workOrderId, processId);
    if (!head.process) throw new BadRequestException('A valid Process is required.');
    const items = await this.workOrderSvc.listItems(workOrderId);
    const primaryItemId = items[0]?.id;
    if (primaryItemId == null) throw new BadRequestException('This Work Order has no Style Info line yet.');
    const variants = await this.workOrderSvc.listItemVariants(primaryItemId);
    const colorLower = ck(dto.color || '');
    const liveVariantBySize = new Map<string, number>();
    let canonicalColor: string | null = null;
    for (const v of variants as any[]) {
      const [c, s] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      if (!c?.trim() || !s?.trim() || ck(c) !== colorLower) continue;
      canonicalColor = canonicalColor ?? c.trim();
      if (!liveVariantBySize.has(s.trim())) liveVariantBySize.set(s.trim(), Number(v.id));
    }
    if (!canonicalColor) throw new NotFoundException(`"${dto.color}" is not a Production Color of this Work Order.`);
    const sizes = Array.from(liveVariantBySize.keys());

    const quality = await this.qualityTypes();
    const qualityMap = new Map(quality.map((q) => [q.id, q]));
    const existing = await this.loadEntries(workOrderId, processId, canonicalColor, dto.mode);
    const existingById = new Map(existing.map((e) => [e.id!, e]));

    // Price per piece is entered on Manufacturing IN only; a row that sends none (or another transaction kind) keeps its price.
    const incoming = (dto.rows || []).map((r) => {
      const n = this.normalizeRow(r, sizes);
      if (dto.mode !== 'in' || r?.unitPrice === undefined) n.unitPrice = n.id != null ? existingById.get(n.id)?.unitPrice ?? null : null;
      return n;
    });
    // New entries only for a process the Work Order's Route allows (when it restricts any); entries
    // already saved under a process since dropped from the Route can still be edited or deleted.
    if (incoming.some((r) => r.id == null)) {
      const allowed = await this.allowedProcesses(workOrderId);
      if (allowed.restricted && !allowed.processes.some((p) => p.id === processId)) {
        throw new BadRequestException(`Process "${[head.process.code, head.process.name].filter(Boolean).join(' ')}" is not on this Work Order's Route (${allowed.route?.name ?? ''}). New entries can only use the Route's processes that are linked to a legacy process${allowed.processes.length ? `: ${allowed.processes.map((p) => [p.code, p.name].filter(Boolean).join(' ')).join(', ')}` : ' — none is linked yet'}.`);
      }
    }
    for (const r of incoming) {
      assertAllNonNegative({ Weight: r.weight, 'Unit Price': r.unitPrice, ...Object.fromEntries(Object.entries(r.sizes).map(([s, q]) => [`Quantity (${s})`, q])) });
      if (r.unitPrice != null && r.unitPrice > MAX_UNIT_PRICE) throw new BadRequestException('Unit Price is too large.');
      if (r.qualityTypeId != null && !qualityMap.has(r.qualityTypeId)) throw new BadRequestException('Unknown Type (Quality Type).');
      if (r.id != null && !existingById.has(r.id)) throw new NotFoundException('Manufacturing entry not found for this Work Order / Process / Color.');
    }
    const deletedIds = Array.from(new Set((dto.deletedIds || []).map(Number))).filter((id) => existingById.has(id));
    const foreignDeleted = (dto.deletedIds || []).map(Number).filter((id) => !existingById.has(id));
    if (foreignDeleted.length) throw new NotFoundException('Manufacturing entry not found for this Work Order / Process / Color.');

    // A Document No is unique per (Factory, Process, Color, transaction kind) among the non-deleted
    // entries — so a re-submitted / double-clicked Save can never silently create the same entry twice.
    const docKey = (factoryId: number | null, documentNo: string | null) => `${factoryId ?? ''}|${(documentNo ?? '').toLowerCase()}`;
    const takenDocs = new Set(existing.filter((e) => e.documentNo && !deletedIds.includes(e.id!)).map((e) => docKey(e.factoryId, e.documentNo)));
    for (const r of incoming) {
      if (!r.documentNo) continue;
      const key = docKey(r.factoryId, r.documentNo);
      const own = r.id != null ? existingById.get(r.id) : undefined;
      if (own && docKey(own.factoryId, own.documentNo) === key) continue; // unchanged identity of an existing row
      if (takenDocs.has(key)) throw new BadRequestException(`Document No "${r.documentNo}" already exists for this Factory in ${def.label} (${canonicalColor}).`);
      takenDocs.add(key);
    }
    const accounts = await this.accountNames([...incoming.map((r) => r.factoryId), ...existing.map((e) => e.factoryId)]);
    for (const r of incoming) if (r.factoryId != null && !accounts.has(r.factoryId)) throw new BadRequestException('Unknown Factory.');

    // Line-wise TNA (Manufacturing IN): the line each entry is booked to. It is the SAME entry — the link is one
    // WorkOrderLineActual row per production entry, written in this transaction; nothing is entered twice.
    const lines = dto.mode === 'in' ? await this.lineContext(workOrderId, processId, canonicalColor, existing.map((e) => e.id!)) : null;
    const rawLine = (dto.rows || []).map((r) => r?.lineProcessId);
    const rawDirect = (dto.rows || []).map((r) => r?.lineId);
    if (!lines && [...rawLine, ...rawDirect].some((v) => v != null)) throw new BadRequestException('A line can only be chosen on a Manufacturing IN entry (and once Line-wise TNA is set up).');
    const optionOf = new Map((lines?.options ?? []).map((o) => [o.key, o]));
    const keyOf = (t: LineTarget) => (t == null ? null : t.lineProcessId != null ? `lp:${t.lineProcessId}` : `line:${t.lineId}`);
    const currentTarget = (id: number | null): LineTarget => {
      const l = id != null ? lines?.linkOf.get(id) : undefined;
      return l?.live ? { lineProcessId: l.lineProcessId, lineId: l.lineProcessId == null ? l.lineId : null } : null;
    };
    const currentLine = (id: number | null) => currentTarget(id)?.lineProcessId ?? null; // the planned line process, if any
    const lineLabel = (t: LineTarget) => {
      const k = keyOf(t);
      return k == null ? null : optionOf.get(k)?.label ?? (t!.lineProcessId != null ? `line process ${t!.lineProcessId}` : `line ${t!.lineId}`);
    };
    const posInt = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : NaN; };
    // undefined (both) = the row sent no line value: keep what it has.
    const targetLine: LineTarget[] = incoming.map((r, i) => {
      const v = rawLine[i];
      const d = rawDirect[i];
      if (!lines) return null;
      if (v === undefined && d === undefined) return currentTarget(r.id);
      const blank = (x: unknown) => x == null || x === '';
      if (blank(v) && blank(d)) return null;
      const current = keyOf(currentTarget(r.id));
      if (!blank(v)) {
        const n = posInt(v);
        const o = optionOf.get(`lp:${n}`);
        if (!o) throw new BadRequestException('The chosen Line is not an approved line of this order, process and colour.');
        if (!o.selectable && o.key !== current) throw new BadRequestException(`Line ${o.label} is no longer approved for this order; choose another line.`);
        if (o.size) {
          const other = Object.entries(r.sizes).filter(([sz, q]) => q > 0 && ck(sz) !== ck(o.size!)).map(([sz]) => sz);
          if (other.length) throw new BadRequestException(`Line ${o.label} makes size ${o.size} only; this entry also has ${other.join(', ')}.`);
        }
        return { lineProcessId: n, lineId: null };
      }
      if (!lines.direct) throw new BadRequestException('A line without a TNA plan can be chosen once migration 20261222000000_line_entry_direct is applied.');
      const n = posInt(d);
      const o = optionOf.get(`line:${n}`);
      if (!o) throw new BadRequestException('The chosen Line is not a production line of this company (or it has an approved plan for this order — choose the planned line).');
      if (!o.selectable && o.key !== current) throw new BadRequestException(`Line ${o.label} can't take new entries (not In Use, or it has an approved plan for this order — choose the planned line).`);
      return { lineProcessId: null, lineId: n };
    });
    const ctx = { workOrderNo: head.workOrder.workOrderNo, process: head.process, color: canonicalColor, modeLabel: def.label, sizes };
    // The snapshot carries the line on Manufacturing IN, so a change of line alone is saved and audited like any edit.
    const lineSnap = (t: LineTarget) => (lines ? lineLabel(t) : undefined);
    const userInt = Number(currentUserId) || 1;
    const auditQueue: Parameters<AuditService['recordSafe']>[0][] = [];
    const audit = (action: string, id: number, before?: unknown, after?: unknown, documentNo?: string | null) =>
      auditQueue.push({
        userId: currentUserId, companyId, screenKey: ORDER_MANUFACTURING_SCREEN_KEY, entityType: 'MA_WorkOrderProduction', entityId: String(id), action,
        documentNo: documentNo ?? head.workOrder.workOrderNo, parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: head.workOrder.workOrderNo,
        ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
      });

    await this.prisma.$transaction(async (tx) => {
      // Line processes whose good output this save changes: their rows are locked (as a daily actual locks them), and
      // after the writes their good output may not fall below what they already handed over to the next process.
      const touched = new Set<number>();
      if (lines) {
        for (const id of deletedIds) { const c = currentLine(id); if (c != null) touched.add(c); }
        incoming.forEach((e, i) => {
          const before = currentLine(e.id);
          if (before != null && (before !== (targetLine[i]?.lineProcessId ?? null) || e.id == null || hasRealChanges({ v: existingById.get(e.id)!.sizes }, { v: e.sizes }))) touched.add(before);
        });
        const ids = [...touched];
        if (ids.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM "WorkOrderLineProcess" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
      }
      const syncLine = async (productionId: number, target: LineTarget, date: string | null, reason: string) => {
        if (!lines) return;
        const link = lines.linkOf.get(productionId);
        const day = date ?? new Date().toISOString().slice(0, 10);
        if (target == null) {
          if (link?.live) await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineActual" SET "deletedAt" = now(), "deletedBy" = ${currentUserId}, "deleteReason" = ${reason} WHERE id = ${link.id}`);
          return;
        }
        // Same row for the entry whichever line it moves to (one row per production entry); exactly one of the two is set.
        const lineCol = lines.direct ? Prisma.sql`, "lineId" = ${target.lineId}` : Prisma.empty;
        if (link) {
          if (link.live && link.lineProcessId === target.lineProcessId && (target.lineProcessId != null || link.lineId === target.lineId) && link.actualDate === day) return;
          await tx.$executeRaw(Prisma.sql`UPDATE "WorkOrderLineActual" SET "lineProcessId" = ${target.lineProcessId} ${lineCol}, "actualDate" = ${day}::date, "deletedAt" = NULL, "deletedBy" = NULL,
            "deleteReason" = NULL, "updatedBy" = ${currentUserId}, "updatedAt" = now() WHERE id = ${link.id}`);
        } else if (lines.direct) {
          await tx.$executeRaw(Prisma.sql`INSERT INTO "WorkOrderLineActual" ("lineProcessId", "lineId", "productionId", "actualDate", "createdBy", "updatedBy")
            VALUES (${target.lineProcessId}, ${target.lineId}, ${productionId}, ${day}::date, ${currentUserId}, ${currentUserId})`);
        } else {
          await tx.$executeRaw(Prisma.sql`INSERT INTO "WorkOrderLineActual" ("lineProcessId", "productionId", "actualDate", "createdBy", "updatedBy")
            VALUES (${target.lineProcessId}, ${productionId}, ${day}::date, ${currentUserId}, ${currentUserId})`);
        }
      };
      const writeVariants = async (pid: number, e: NormalizedEntry, current: Record<string, number>) => {
        for (const [idx, s] of sizes.entries()) {
          const liveId = liveVariantBySize.get(s)!;
          const q = e.sizes[s] || 0;
          if (current[s] != null) {
            await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProductionVariant" SET "Quantity" = ${q}, "WorkOrderItemVariantId" = ${liveId}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt} WHERE "RecId" = ${current[s]}`);
          } else {
            await tx.$executeRaw(Prisma.sql`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId","WorkOrderItemVariantId","SubNo","Quantity","InsertedAt","InsertedBy","IsDeleted","UUID") VALUES (${pid}, ${liveId}, ${idx + 1}, ${q}, now(), ${userInt}, 0, gen_random_uuid())`);
          }
        }
      };
      for (const id of deletedIds) {
        const before = existingById.get(id)!;
        await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProductionVariant" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "WorkOrderProductionId" = ${id} AND COALESCE("IsDeleted", 0) = 0`);
        await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProduction" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" = ${id}`);
        audit(AUDIT_ACTIONS.DELETE, id, { 'Manufacturing Entry': this.snapshot(before, ctx, accounts, qualityMap, lineSnap(currentTarget(id))) }, undefined, before.documentNo);
        await syncLine(id, null, null, 'Entry deleted in Order Manufacturing Entry');
      }
      for (const [i, e] of incoming.entries()) {
        const total = Object.values(e.sizes).reduce((a, b) => a + b, 0);
        if (e.id == null) {
          if (!this.hasData(e)) continue; // the trailing blank grid row
          const rows = await tx.$queryRaw<any[]>(Prisma.sql`
            INSERT INTO "MA_WorkOrderProduction"
              ("WorkOrderItemId","ProductionType","ProcessId","CurrentAccountId","DocumentNo","InOut","IsRepair","ProductionSubType","ProductionDate","Quantity","Weight","Explanation","AdditionalInformation","PartyNo","UnitPrice","InsertedAt","InsertedBy","IsDeleted","UUID")
            VALUES (${primaryItemId}, ${PRODUCTION_TYPE_MANUFACTURING}, ${processId}, ${e.factoryId}, ${e.documentNo}, ${def.inOut}, ${def.isRepair}, ${e.qualityTypeId}, ${e.date}::date, ${total}, ${e.weight}, ${e.explanation}, ${e.additionalInformation}, ${e.partyNo}, ${e.unitPrice ?? null}, now(), ${userInt}, 0, gen_random_uuid())
            RETURNING "RecId" as id
          `);
          const newId = Number(rows[0].id);
          await writeVariants(newId, e, {});
          await syncLine(newId, targetLine[i], e.date, '');
          audit(AUDIT_ACTIONS.CREATE, newId, undefined, { 'Manufacturing Entry': this.snapshot({ ...e, id: newId }, ctx, accounts, qualityMap, lineSnap(targetLine[i])) }, e.documentNo);
        } else {
          const before = existingById.get(e.id)!;
          const beforeSnap = this.snapshot(before, ctx, accounts, qualityMap, lineSnap(currentTarget(e.id)));
          const afterSnap = this.snapshot(e, ctx, accounts, qualityMap, lineSnap(targetLine[i]));
          if (!hasRealChanges({ v: beforeSnap }, { v: afterSnap })) continue; // unchanged -> no write, no audit
          await tx.$executeRaw(Prisma.sql`
            UPDATE "MA_WorkOrderProduction" SET "CurrentAccountId" = ${e.factoryId}, "DocumentNo" = ${e.documentNo}, "ProductionSubType" = ${e.qualityTypeId},
              "ProductionDate" = ${e.date}::date, "Quantity" = ${total}, "Weight" = ${e.weight}, "Explanation" = ${e.explanation},
              "AdditionalInformation" = ${e.additionalInformation}, "PartyNo" = ${e.partyNo}, "UnitPrice" = ${e.unitPrice ?? null}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt}
            WHERE "RecId" = ${e.id}
          `);
          await writeVariants(e.id, e, before.variantIdBySize);
          await syncLine(e.id, targetLine[i], e.date, 'Line removed in Order Manufacturing Entry');
          audit(AUDIT_ACTIONS.UPDATE, e.id, { 'Manufacturing Entry': beforeSnap }, { 'Manufacturing Entry': afterSnap }, e.documentNo);
        }
      }
      // Handed-over output can't be taken back here: a line process keeps at least what it handed over.
      if (touched.size) {
        const progress = await lineProgress(tx, [...touched]);
        for (const [lp, g] of progress) {
          if (g.good + 1e-9 < g.handedOver) {
            throw new BadRequestException(`Line ${lineLabel({ lineProcessId: lp, lineId: null })} has already handed over ${g.handedOver} to the next process; this change would leave it only ${g.good} good. Cancel or reduce the handover first (Line Handovers).`);
          }
        }
      }
    });
    for (const a of auditQueue) await this.audit.recordSafe(a);
    return this.getEntries(workOrderId, processId, canonicalColor, dto.mode);
  }

  // ── Line-wise TNA daily actuals (decision 2026-12-19: actuals extend Order Manufacturing Entry) ─────────────
  // A line's daily actual IS a Manufacturing IN entry. These helpers write the same MA_WorkOrderProduction (+ variant)
  // rows saveEntries writes, with the same column mapping and the same rules (Work Order open, process on the Route,
  // a Production Colour of the order, size quantities ≥ 0, a Document No unique per Factory / Process / Colour / IN),
  // inside the CALLER's transaction so the line's detail row (line-tna-daily.service.ts) and the production row are
  // written together or not at all. saveEntries is unchanged; such entries show on this screen like any other.

  /** The order / process / colour a receipt is written for, validated; throws when the order is closed or locked. */
  async receiptTarget(workOrderId: number, processId: number, color: string, opts: { newEntry: boolean }) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order');
    await this.assertOpen(workOrderId);
    const head = await this.header(workOrderId, processId);
    if (!head.process) throw new BadRequestException('A valid Process is required.');
    if (opts.newEntry) {
      const allowed = await this.allowedProcesses(workOrderId);
      if (allowed.restricted && !allowed.processes.some((p) => p.id === processId)) {
        throw new BadRequestException(`Process "${[head.process.code, head.process.name].filter(Boolean).join(' ')}" is not on this Work Order's Route (${allowed.route?.name ?? ''}), so no manufacturing entry can be recorded for it.`);
      }
    }
    const items = await this.workOrderSvc.listItems(workOrderId);
    const primaryItemId = items[0]?.id;
    if (primaryItemId == null) throw new BadRequestException('This Work Order has no Style Info line yet.');
    const variants = await this.workOrderSvc.listItemVariants(primaryItemId);
    const variantBySize = new Map<string, number>();
    let canonicalColor: string | null = null;
    for (const v of variants as any[]) {
      const [c, s] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      if (!c?.trim() || !s?.trim() || ck(c) !== ck(color || '')) continue;
      canonicalColor = canonicalColor ?? c.trim();
      if (!variantBySize.has(s.trim())) variantBySize.set(s.trim(), Number(v.id));
    }
    if (!canonicalColor) throw new BadRequestException(`"${color}" is not a Production Color of this Work Order.`);
    return { workOrderId, workOrderNo: head.workOrder.workOrderNo, process: head.process, primaryItemId: Number(primaryItemId), color: canonicalColor, sizes: [...variantBySize.keys()], variantBySize };
  }

  /** The order's Production Colours and their sizes (primary Style Info line), for the line actual form. */
  async colorSizes(workOrderId: number) {
    const items = await this.workOrderSvc.listItems(workOrderId);
    if (items[0]?.id == null) return [] as { color: string; sizes: string[] }[];
    const out = new Map<string, { color: string; sizes: string[] }>();
    for (const v of (await this.workOrderSvc.listItemVariants(items[0].id)) as any[]) {
      const [c, s] = String(v.explanation || '').split(COLOR_SIZE_SEP);
      if (!c?.trim() || !s?.trim()) continue;
      const e = out.get(ck(c)) ?? { color: c.trim(), sizes: [] };
      if (!e.sizes.includes(s.trim())) e.sizes.push(s.trim());
      out.set(ck(c), e);
    }
    return [...out.values()];
  }

  /** Writes (id = null) or rewrites one Manufacturing IN row of `target`; returns its RecId. Audited like saveEntries. */
  async writeReceipt(
    tx: Prisma.TransactionClient,
    target: Awaited<ReturnType<OrderManufacturingService['receiptTarget']>>,
    e: { id: number | null; factoryId: number | null; date: string; documentNo: string | null; qualityTypeId: number | null; weight: number | null; explanation: string | null; resourceId: number | null; sizes: Record<string, number> },
    audit: { userId: string; companyId: string },
  ): Promise<number> {
    const def = MODES.in;
    const sizes: Record<string, number> = {};
    for (const [s, q] of Object.entries(e.sizes)) {
      if (!target.variantBySize.has(s)) throw new BadRequestException(`Size "${s}" is not a size of ${target.color} on this Work Order.`);
      sizes[s] = Number(q) || 0;
    }
    assertAllNonNegative({ Weight: e.weight, ...Object.fromEntries(Object.entries(sizes).map(([s, q]) => [`Quantity (${s})`, q])) });
    const quality = await this.qualityTypes();
    const qualityMap = new Map(quality.map((q) => [q.id, q]));
    if (e.qualityTypeId != null && !qualityMap.has(e.qualityTypeId)) throw new BadRequestException('Unknown Type (Quality Type).');
    const accounts = await this.accountNames([e.factoryId]);
    if (e.factoryId != null) {
      await assertRefsSameCompany(this.prisma, [['FI_Account', e.factoryId, 'Factory']]);
      if (!accounts.has(e.factoryId)) throw new BadRequestException('Unknown Factory.');
    }
    if (e.documentNo) {
      const dup = await tx.$queryRaw<any[]>(Prisma.sql`
        SELECT 1 FROM "MA_WorkOrderProduction" p JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
        WHERE it."WorkOrderId" = ${target.workOrderId} AND p."IsDeleted" = 0 AND p."ProcessId" = ${target.process.id} AND p."InOut" = ${def.inOut}
          AND COALESCE(p."IsRepair", 0) = ${def.isRepair} AND lower(p."DocumentNo") = lower(${e.documentNo})
          AND p."CurrentAccountId" IS NOT DISTINCT FROM ${e.factoryId}::bigint AND p."RecId" <> ${e.id ?? 0}
          AND EXISTS (SELECT 1 FROM "MA_WorkOrderProductionVariant" v JOIN "MA_WorkOrderItemVariant" iv ON iv."RecId" = v."WorkOrderItemVariantId"
            WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0 AND lower(trim(split_part(iv."Explanation", ${COLOR_SIZE_SEP}, 1))) = lower(${target.color}))
        LIMIT 1`);
      if (dup.length) throw new BadRequestException(`Document No "${e.documentNo}" already exists for this Factory in ${def.label} (${target.color}).`);
    }
    const userInt = Number(audit.userId) || 1;
    const total = Object.values(sizes).reduce((a, b) => a + b, 0);
    const norm: NormalizedEntry = {
      id: e.id, factoryId: e.factoryId, date: e.date, explanation: e.explanation, additionalInformation: null, partyNo: null,
      documentNo: e.documentNo, qualityTypeId: e.qualityTypeId, weight: e.weight, sizes,
    };
    const ctx = { workOrderNo: target.workOrderNo, process: target.process, color: target.color, modeLabel: def.label, sizes: target.sizes };
    const record = (action: string, id: number, before?: unknown, after?: unknown) => this.audit.record({
      userId: audit.userId, companyId: audit.companyId, screenKey: ORDER_MANUFACTURING_SCREEN_KEY, entityType: 'MA_WorkOrderProduction', entityId: String(id), action,
      documentNo: e.documentNo ?? target.workOrderNo, parentEntityType: 'MA_WorkOrder', parentEntityId: String(target.workOrderId), parentDocumentNo: target.workOrderNo,
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
    }, tx);
    if (e.id == null) {
      const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
        INSERT INTO "MA_WorkOrderProduction"
          ("WorkOrderItemId","ProductionType","ProcessId","CurrentAccountId","DocumentNo","InOut","IsRepair","ProductionSubType","ProductionDate","Quantity","Weight","Explanation","ResourceId","InsertedAt","InsertedBy","IsDeleted","UUID")
        VALUES (${target.primaryItemId}, ${PRODUCTION_TYPE_MANUFACTURING}, ${target.process.id}, ${e.factoryId}, ${e.documentNo}, ${def.inOut}, ${def.isRepair}, ${e.qualityTypeId}, ${e.date}::date, ${total}, ${e.weight}, ${e.explanation}, ${e.resourceId}, now(), ${userInt}, 0, gen_random_uuid())
        RETURNING "RecId" as id`);
      const id = Number(row.id);
      for (const [idx, s] of target.sizes.entries()) {
        if (sizes[s] == null) continue;
        await tx.$executeRaw(Prisma.sql`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId","WorkOrderItemVariantId","SubNo","Quantity","InsertedAt","InsertedBy","IsDeleted","UUID") VALUES (${id}, ${target.variantBySize.get(s)!}, ${idx + 1}, ${sizes[s]}, now(), ${userInt}, 0, gen_random_uuid())`);
      }
      await record(AUDIT_ACTIONS.CREATE, id, undefined, { 'Manufacturing Entry': this.snapshot({ ...norm, id }, ctx, accounts, qualityMap) });
      return id;
    }
    const [before] = await this.loadEntries(target.workOrderId, target.process.id, target.color, 'in', [e.id]);
    if (!before) throw new NotFoundException('The manufacturing entry of this actual was deleted or changed colour in Order Manufacturing Entry.');
    const beforeAccounts = await this.accountNames([before.factoryId, e.factoryId]);
    await tx.$executeRaw(Prisma.sql`
      UPDATE "MA_WorkOrderProduction" SET "CurrentAccountId" = ${e.factoryId}, "DocumentNo" = ${e.documentNo}, "ProductionSubType" = ${e.qualityTypeId},
        "ProductionDate" = ${e.date}::date, "Quantity" = ${total}, "Weight" = ${e.weight}, "Explanation" = ${e.explanation}, "ResourceId" = ${e.resourceId},
        "UpdatedAt" = now(), "UpdatedBy" = ${userInt}
      WHERE "RecId" = ${e.id} AND "IsDeleted" = 0`);
    for (const [idx, s] of target.sizes.entries()) {
      const q = sizes[s] ?? 0;
      const vid = before.variantIdBySize[s];
      if (vid != null) await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProductionVariant" SET "Quantity" = ${q}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt} WHERE "RecId" = ${vid}`);
      else if (q) await tx.$executeRaw(Prisma.sql`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId","WorkOrderItemVariantId","SubNo","Quantity","InsertedAt","InsertedBy","IsDeleted","UUID") VALUES (${e.id}, ${target.variantBySize.get(s)!}, ${idx + 1}, ${q}, now(), ${userInt}, 0, gen_random_uuid())`);
    }
    await record(AUDIT_ACTIONS.UPDATE, e.id, { 'Manufacturing Entry': this.snapshot(before, ctx, beforeAccounts, qualityMap) }, { 'Manufacturing Entry': this.snapshot(norm, ctx, beforeAccounts, qualityMap) });
    return e.id;
  }

  /** Soft-deletes one Manufacturing entry (and its size rows) the way saveEntries does; audited. */
  async deleteReceipt(tx: Prisma.TransactionClient, workOrderId: number, productionId: number, audit: { userId: string; companyId: string }) {
    const userInt = Number(audit.userId) || 1;
    const [row] = await tx.$queryRaw<any[]>(Prisma.sql`
      SELECT p."RecId", p."DocumentNo", p."Quantity" FROM "MA_WorkOrderProduction" p JOIN "MA_WorkOrderItem" it ON it."RecId" = p."WorkOrderItemId"
      WHERE p."RecId" = ${productionId} AND it."WorkOrderId" = ${workOrderId} AND p."IsDeleted" = 0 FOR UPDATE OF p`);
    if (!row) return false; // already deleted (e.g. in Order Manufacturing Entry)
    await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProductionVariant" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "WorkOrderProductionId" = ${productionId} AND COALESCE("IsDeleted", 0) = 0`);
    await tx.$executeRaw(Prisma.sql`UPDATE "MA_WorkOrderProduction" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" = ${productionId}`);
    await this.audit.record({
      userId: audit.userId, companyId: audit.companyId, screenKey: ORDER_MANUFACTURING_SCREEN_KEY, entityType: 'MA_WorkOrderProduction', entityId: String(productionId),
      action: AUDIT_ACTIONS.DELETE, documentNo: row.DocumentNo ?? null, parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId),
      before: { 'Manufacturing Entry': { Quantity: Number(row.Quantity) || 0, 'Document No': row.DocumentNo ?? null, Source: 'Line-wise daily actual' } },
    }, tx);
    return true;
  }

  // ── Price Contract: SM_ServicePriceList rows linked to the Work Order's own Style Info line(s) ──
  // SM_ServicePriceList already has WorkOrderItemId / CurrAccId (Factory) / Price / ForexId /
  // StartDate / EndDate / Quantity / Explanation. No Price Contract screen/service existed anywhere
  // in the app before this (only Purchase/Sale Contract on SM_Contract, a different document), so
  // this is the minimum real flow over that one table. It has no Process column, so a price
  // contract is per Work Order + Factory, not per Process.
  async listPriceContracts(workOrderId: number) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation
    const wo: any = await this.workOrderSvc.get(workOrderId);
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT sp."RecId" as id, sp."CurrAccId" as "factoryId", sp."Price" as price, sp."ForexId" as "forexId", sp."Quantity" as quantity,
             to_char(sp."StartDate", 'YYYY-MM-DD') as "startDate", to_char(sp."EndDate", 'YYYY-MM-DD') as "endDate", sp."Explanation" as explanation
      FROM "SM_ServicePriceList" sp JOIN "MA_WorkOrderItem" it ON it."RecId" = sp."WorkOrderItemId"
      WHERE it."WorkOrderId" = ${workOrderId} AND COALESCE(sp."IsDeleted", 0) = 0 ORDER BY sp."RecId"
    `);
    const clean = sanitizeRawRow(rows);
    const forexIds = Array.from(new Set(clean.map((r: any) => r.forexId).filter((i: any) => i != null)));
    const [accounts, forex] = await Promise.all([
      this.accountNames(clean.map((r: any) => (r.factoryId != null ? Number(r.factoryId) : null))),
      forexIds.length ? this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT "RecId" as id, "ForexCode" as code FROM "MD_Forex" WHERE "RecId" IN (${Prisma.join(forexIds)})`) : Promise.resolve([] as any[]),
    ]);
    const forexById = new Map(forex.map((f) => [Number(f.id), f.code as string]));
    return {
      workOrder: { id: workOrderId, workOrderNo: wo.workOrderNo as string },
      lockReason: await this.lockReason(workOrderId),
      rows: clean.map((r: any) => ({
        id: Number(r.id), factoryId: r.factoryId != null ? Number(r.factoryId) : null,
        factoryCode: accounts.get(Number(r.factoryId))?.code ?? null, factoryName: accounts.get(Number(r.factoryId))?.name ?? null,
        price: numOrNull(r.price), forexId: r.forexId != null ? Number(r.forexId) : null, forexCode: forexById.get(Number(r.forexId)) ?? null,
        quantity: numOrNull(r.quantity), startDate: dayOf(r.startDate), endDate: dayOf(r.endDate), explanation: text(r.explanation),
      })),
    };
  }

  async savePriceContracts(workOrderId: number, rows: PriceContractRowDto[], deletedIds: number[] | undefined, currentUserId: string, companyId: string) {
    await assertOwnedRow(this.prisma, 'MA_WorkOrder', workOrderId, 'Work order'); // company isolation await assertRefsSameCompany(this.prisma, (rows || []).map((r) => ['FI_Account', r?.factoryId, 'Factory'] as [string, unknown, string]));
    await this.assertOpen(workOrderId);
    const wo: any = await this.workOrderSvc.get(workOrderId);
    const items = await this.workOrderSvc.listItems(workOrderId);
    const primaryItemId = items[0]?.id;
    if (primaryItemId == null) throw new BadRequestException('This Work Order has no Style Info line yet.');
    const current = await this.listPriceContracts(workOrderId);
    const byId = new Map(current.rows.map((r) => [r.id, r]));
    const userInt = Number(currentUserId) || 1;
    const norm = (r: PriceContractRowDto) => ({
      id: intOrNull(r.id), factoryId: intOrNull(r.factoryId), price: numOrNull(r.price), forexId: intOrNull(r.forexId), quantity: numOrNull(r.quantity),
      startDate: dayOf(r.startDate), endDate: dayOf(r.endDate), explanation: text(r.explanation),
    });
    const incoming = (rows || []).map(norm);
    for (const r of incoming) {
      assertAllNonNegative({ Price: r.price, Quantity: r.quantity });
      if (r.id != null && !byId.has(r.id)) throw new NotFoundException('Price contract not found for this Work Order.');
      if (r.startDate && r.endDate && r.endDate < r.startDate) throw new BadRequestException('End Date cannot be before Start Date.');
    }
    const removed = (deletedIds || []).map(Number);
    if (removed.some((id) => !byId.has(id))) throw new NotFoundException('Price contract not found for this Work Order.');
    const snap = (r: any) => ({ 'Work Order': wo.workOrderNo, Factory: r.factoryId, Price: r.price, Currency: r.forexId, Quantity: r.quantity, 'Start Date': r.startDate, 'End Date': r.endDate, Explanation: r.explanation });
    const auditQueue: Parameters<AuditService['recordSafe']>[0][] = [];
    const audit = (action: string, id: number, before?: unknown, after?: unknown) => auditQueue.push({
      userId: currentUserId, companyId, screenKey: ORDER_MANUFACTURING_SCREEN_KEY, entityType: 'SM_ServicePriceList', entityId: String(id), action,
      documentNo: wo.workOrderNo, parentEntityType: 'MA_WorkOrder', parentEntityId: String(workOrderId), parentDocumentNo: wo.workOrderNo,
      ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
    });
    await this.prisma.$transaction(async (tx) => {
      for (const id of removed) {
        await tx.$executeRaw(Prisma.sql`UPDATE "SM_ServicePriceList" SET "IsDeleted" = 1, "DeletedAt" = now(), "DeletedBy" = ${userInt} WHERE "RecId" = ${id}`);
        audit(AUDIT_ACTIONS.DELETE, id, { 'Price Contract': snap(byId.get(id)) });
      }
      for (const r of incoming) {
        if (r.id == null) {
          if (r.factoryId == null && r.price == null && !r.explanation) continue; // blank grid row
          const ins = await tx.$queryRaw<any[]>(Prisma.sql`
            INSERT INTO "SM_ServicePriceList" ("WorkOrderItemId","CurrAccId","Price","ForexId","Quantity","StartDate","EndDate","Explanation","InUse","InsertedAt","InsertedBy","IsDeleted","UUID")
            VALUES (${primaryItemId}, ${r.factoryId}, ${r.price}, ${r.forexId}, ${r.quantity}, ${r.startDate}::date, ${r.endDate}::date, ${r.explanation}, 1, now(), ${userInt}, 0, gen_random_uuid()) RETURNING "RecId" as id
          `);
          audit(AUDIT_ACTIONS.CREATE, Number(ins[0].id), undefined, { 'Price Contract': snap(r) });
        } else {
          const before = byId.get(r.id)!;
          if (!hasRealChanges({ v: snap(before) }, { v: snap(r) })) continue;
          await tx.$executeRaw(Prisma.sql`
            UPDATE "SM_ServicePriceList" SET "CurrAccId" = ${r.factoryId}, "Price" = ${r.price}, "ForexId" = ${r.forexId}, "Quantity" = ${r.quantity},
              "StartDate" = ${r.startDate}::date, "EndDate" = ${r.endDate}::date, "Explanation" = ${r.explanation}, "UpdatedAt" = now(), "UpdatedBy" = ${userInt} WHERE "RecId" = ${r.id}
          `);
          audit(AUDIT_ACTIONS.UPDATE, r.id, { 'Price Contract': snap(before) }, { 'Price Contract': snap(r) });
        }
      }
    });
    for (const a of auditQueue) await this.audit.recordSafe(a);
    return this.listPriceContracts(workOrderId);
  }
}
