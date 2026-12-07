import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany, legacyCompanyOrNull } from '../legacy-erp/legacy-company-scope';

// Company ownership for Style Cards and Sample Cards — the same rule Sampling Flow (sample-flow.service.ts)
// and PLM Templates already use: a card belongs to the company that owns its branch. Another company's card
// answers exactly like a missing one (404, same message), so its existence is never revealed.
//
// The records a card links to (department, employees, route, mood board, measurement chart, CRM customer,
// a Sample Card's Style Card, the card's own branch) must be the same company's when a save CHANGES them.
// An unchanged value is accepted as saved, so a card already holding an older link can still be saved
// (the Customer / Current Account rule in plm-customer-account.ts does the same).

export type CardModel = 'styleCard' | 'sampleCard';
export type ScopeUser = { companyId: string };

const NOT_FOUND: Record<CardModel, string> = { styleCard: 'StyleCard not found', sampleCard: 'SampleCard not found' };

export async function companyBranchIds(prisma: PrismaService, companyId: string): Promise<string[]> {
  if (!companyId) return [];
  return (await prisma.branch.findMany({ where: { companyId }, select: { id: true } })).map((b) => b.id);
}

/** 404 unless the card exists on one of the user's company's branches. */
export async function assertCardInCompany(prisma: PrismaService, model: CardModel, id: string, user: ScopeUser): Promise<void> {
  const branches = await companyBranchIds(prisma, user?.companyId);
  const where = { id: String(id ?? ''), branchId: { in: branches } };
  const found = model === 'styleCard'
    ? await prisma.styleCard.findFirst({ where, select: { id: true } })
    : await prisma.sampleCard.findFirst({ where, select: { id: true } });
  if (!found) throw new NotFoundException(NOT_FOUND[model]);
}

// field → [label, how its owner is found]. `branch`: required company branch; `branchOrShared`: a null branch is
// a shared master; `company`: a companyId column (null = shared).
type Owner = 'branch' | 'branchOrShared' | 'company' | 'self';
type Ref = { label: string; owner: Owner; find: (prisma: PrismaService, id: string) => Promise<{ branchId?: string | null; companyId?: string | null; id?: string } | null> };

const employee = (label: string): Ref => ({ label, owner: 'branch', find: (p, id) => p.employeeCard.findUnique({ where: { id }, select: { branchId: true } }) });
const COMMON: Record<string, Ref> = {
  branchId: { label: 'Branch', owner: 'self', find: (p, id) => p.branch.findUnique({ where: { id }, select: { id: true, companyId: true } }) },
  departmentId: { label: 'Department', owner: 'branch', find: (p, id) => p.departmentCard.findUnique({ where: { id }, select: { branchId: true } }) },
  measurementChartId: { label: 'Measurement Chart', owner: 'branchOrShared', find: (p, id) => p.measurementChart.findUnique({ where: { id }, select: { branchId: true } }) },
  customerId: { label: 'Customer', owner: 'company', find: (p, id) => p.customer.findUnique({ where: { id }, select: { companyId: true } }) },
  designerId: employee('Designer'),
  representativeId: employee('Representative'),
};
const REFS: Record<CardModel, Record<string, Ref>> = {
  styleCard: {
    ...COMMON,
    moodBoardId: { label: 'Mood Board', owner: 'branch', find: (p, id) => p.moodBoard.findUnique({ where: { id }, select: { branchId: true } }) },
    productionMerchandiserId: employee('Production Merchandiser'),
    productMerchandiserId: employee('Product Merchandiser'),
    bomRouteCardId: { label: 'Route', owner: 'branch', find: (p, id) => p.routeCard.findUnique({ where: { id }, select: { branchId: true } }) },
  },
  sampleCard: {
    ...COMMON,
    styleCardId: { label: 'Style Card', owner: 'branch', find: (p, id) => p.styleCard.findUnique({ where: { id }, select: { branchId: true } }) },
    routeCardId: { label: 'Route', owner: 'branch', find: (p, id) => p.routeCard.findUnique({ where: { id }, select: { branchId: true } }) },
  },
};

/** The fields a save would write for ownership checks: the linked records' current values on the card. */
export function cardRefFields(model: CardModel): string[] {
  return Object.keys(REFS[model]);
}

/**
 * 400 ("<Label>: not found in your company.") when the dto links the card to another company's record.
 * `current` = the card's saved values (update); a field equal to its saved value is not re-checked.
 * Clearing a link (null / '') is always allowed — except the card's own branch, which is required.
 */
export async function assertCardRefsInCompany(prisma: PrismaService, model: CardModel, dto: Record<string, unknown> | null | undefined, user: ScopeUser, current: Record<string, unknown> = {}): Promise<void> {
  if (!dto) return;
  let branches: string[] | null = null;
  for (const [field, ref] of Object.entries(REFS[model])) {
    if (!(field in dto)) continue;
    const value = dto[field];
    if (value === undefined) continue;
    if (value === null || value === '') {
      if (field === 'branchId') throw new BadRequestException(`${ref.label}: is required.`);
      continue;
    }
    if (current[field] != null && String(current[field]) === String(value)) continue;
    const row = typeof value === 'string' ? await ref.find(prisma, value) : null;
    branches ??= await companyBranchIds(prisma, user?.companyId);
    const ok = !!row && (
      ref.owner === 'self' ? row.companyId === user?.companyId
        : ref.owner === 'company' ? row.companyId == null || row.companyId === user?.companyId
          : ref.owner === 'branchOrShared' ? row.branchId == null || branches.includes(row.branchId)
            : !!row.branchId && branches.includes(row.branchId)
    );
    if (!ok) throw new BadRequestException(`${ref.label}: not found in your company.`);
  }
}

// ── Lists and nested records ─────────────────────────────────────────────────────────────────────
// Records that hang off a card (samples, product cards, PLM orders, costing sheets, study templates) carry
// their own branchId: a list or nested include shows only the caller's company's rows, so an older link from
// another company's record to this card (or from this card to another company's) is never shown.

/** Prisma `where` fragment: rows on one of the company's branches. */
export async function inCompanyBranches(prisma: PrismaService, companyId: string): Promise<{ branchId: { in: string[] } }> {
  return { branchId: { in: await companyBranchIds(prisma, companyId) } };
}

/**
 * Raw SQL condition (text, no parameters): the Style / Sample Card `cardAlias` belongs to the NexusCore company
 * mapped to the legacy company `legacyCompanyExpr` (a column such as `wo."CompanyId"`, or a number). Added to
 * `JOIN "StyleCard" sc ON sc.id = wo."StyleCardId" AND <this>`, a Work Order's older link to another company's
 * card joins nothing — its Style shows empty and that card's number / title is never read.
 */
export function cardOfLegacyCompanyCondition(cardAlias: string, legacyCompanyExpr: string | number): string {
  const expr = typeof legacyCompanyExpr === 'number' ? String(Math.trunc(legacyCompanyExpr)) : legacyCompanyExpr;
  return `${cardAlias}."branchId" IN (SELECT cb.id FROM "Branch" cb JOIN "Company" cc ON cc.id = cb."companyId" WHERE cc."legacyCompanyId" = ${expr})`;
}
/** cardOfLegacyCompanyCondition as Prisma.Sql. */
export const cardOfLegacyCompanySql = (cardAlias: string, legacyCompanyExpr: string | number): Prisma.Sql =>
  Prisma.raw(cardOfLegacyCompanyCondition(cardAlias, legacyCompanyExpr));

/** The Style Card id when that card is the company's own, else null (a Work Order's older link to another
 *  company's card is then treated as no Style Card at all — nothing of that card is read or copied). */
export async function ownStyleCardId(prisma: PrismaService, companyId: string, styleCardId: unknown): Promise<string | null> {
  if (typeof styleCardId !== 'string' || !styleCardId) return null;
  const found = await prisma.styleCard.findFirst({ where: { id: styleCardId, branchId: { in: await companyBranchIds(prisma, companyId) } }, select: { id: true } });
  return found ? found.id : null;
}

/** For legacy-ERP code (Work Orders and the screens built on them): the Style Card id when the card belongs to the
 *  company mapped to the current request's legacy company (Company.legacyCompanyId — one company per legacy
 *  company), else null. The same rule as cardOfLegacyCompanyCondition, so every Work Order screen agrees. Fails
 *  closed without a company context. */
export async function ownStyleCardIdForRequest(prisma: PrismaService, styleCardId: unknown): Promise<string | null> {
  if (typeof styleCardId !== 'string' || !styleCardId) return null;
  const { legacyCompanyId } = await currentLegacyCompany(prisma);
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT sc.id FROM "StyleCard" sc WHERE sc.id = ${styleCardId} AND ${cardOfLegacyCompanySql('sc', Number(legacyCompanyId))}`);
  return rows[0]?.id ?? null;
}

// ── BOM lines ───────────────────────────────────────────────────────────────────────────────────
/**
 * A BOM save may only use the company's own Colour Cards and its own (or shared, CompanyId NULL) Fabric/Trim
 * Cards (IM_Item). A colour or item the card's BOM already holds is accepted as saved, so a BOM that already
 * carries an older link can still be saved. 400 otherwise; nothing is written (callers check before replacing).
 */
export async function assertBomRefsInCompany(
  prisma: PrismaService, lines: Array<{ colorCardId?: unknown; fabricInventoryId?: unknown }>, user: ScopeUser,
  saved: Array<{ colorCardId: string | null; fabricInventoryId: number | null }>,
): Promise<void> {
  const savedColors = new Set(saved.map((s) => s.colorCardId).filter(Boolean) as string[]);
  const savedItems = new Set(saved.map((s) => s.fabricInventoryId).filter((v) => v != null).map(Number));
  const colors = [...new Set(lines.map((l) => l.colorCardId).filter((v) => v != null && v !== '').map(String))].filter((c) => !savedColors.has(c));
  if (colors.length) {
    const ok = await prisma.colorCard.count({ where: { id: { in: colors }, branchId: { in: await companyBranchIds(prisma, user?.companyId) } } });
    if (ok !== colors.length) throw new BadRequestException('Colour: not found in your company.');
  }
  const items = [...new Set(lines.map((l) => l.fabricInventoryId).filter((v) => v != null && v !== '').map(Number))].filter((i) => !savedItems.has(i));
  if (items.length) {
    if (items.some((i) => !Number.isInteger(i))) throw new BadRequestException('Fabric/Trim Card: not found in your company.');
    const ctx = await legacyCompanyOrNull(prisma);
    if (!ctx) throw new BadRequestException('Fabric/Trim Card: not found in your company.');
    const rows = await prisma.$queryRaw<{ id: number }[]>(Prisma.sql`
      SELECT "RecId"::int AS id FROM "IM_Item" WHERE "RecId" IN (${Prisma.join(items)}) AND ("CompanyId" = ${ctx.legacyCompanyId} OR "CompanyId" IS NULL)`);
    if (rows.length !== items.length) throw new BadRequestException('Fabric/Trim Card: not found in your company.');
  }
}

// ── Records that point at a card ────────────────────────────────────────────────────────────────
const CARD_LINKS: Record<string, { label: string; find: (p: PrismaService, id: string) => Promise<{ branchId: string } | null> }> = {
  styleCardId: { label: 'Style Card', find: (p, id) => p.styleCard.findUnique({ where: { id }, select: { branchId: true } }) },
  sampleCardId: { label: 'Sample Card', find: (p, id) => p.sampleCard.findUnique({ where: { id }, select: { branchId: true } }) },
  productCardId: { label: 'Product Card', find: (p, id) => p.productCard.findUnique({ where: { id }, select: { branchId: true } }) },
  swatchCardId: { label: 'Swatch Card', find: (p, id) => p.swatchCard.findUnique({ where: { id }, select: { branchId: true } }) },
  plmOrderId: { label: 'PLM Order', find: (p, id) => p.plmOrder.findUnique({ where: { id }, select: { branchId: true } }) },
  // The record's own branch (a save could otherwise move it onto another company's branch).
  branchId: { label: 'Branch', find: async (p, id) => ((await p.branch.findUnique({ where: { id }, select: { id: true } })) ? { branchId: id } : null) },
};

/**
 * A costing sheet / PLM order / PLM task (and its own branch) may only point at the caller's company's Style, Sample or Product
 * Card (or PLM Order). `current` = the record's saved values: an unchanged link is accepted as saved.
 * 400 ("Style Card: not found in your company.") otherwise.
 */
export async function assertCardLinksInCompany(prisma: PrismaService, dto: Record<string, unknown> | null | undefined, user: ScopeUser, current: Record<string, unknown> = {}): Promise<void> {
  if (!dto) return;
  let branches: string[] | null = null;
  for (const [field, link] of Object.entries(CARD_LINKS)) {
    const value = dto[field];
    if (value === undefined || value === null || value === '') continue;
    if (current[field] != null && String(current[field]) === String(value)) continue;
    const row = typeof value === 'string' ? await link.find(prisma, value) : null;
    branches ??= await companyBranchIds(prisma, user?.companyId);
    if (!row || !branches.includes(row.branchId)) throw new BadRequestException(`${link.label}: not found in your company.`);
  }
}


/**
 * Nested Style / Sample Card summaries (`row[key]` = { id, ... }) of another company are hidden (set to null), so a
 * record holding an older link to another company's card never shows that card's number or title.
 */
export async function hideForeignCards<T extends Record<string, any>>(prisma: PrismaService, companyId: string, rows: T[], key: string, model: CardModel = 'styleCard'): Promise<T[]> {
  const ids = [...new Set(rows.map((r) => r?.[key]?.id).filter(Boolean) as string[])];
  if (!ids.length) return rows;
  const where = { id: { in: ids }, branchId: { in: await companyBranchIds(prisma, companyId) } };
  const own = new Set((model === 'styleCard'
    ? await prisma.styleCard.findMany({ where, select: { id: true } })
    : await prisma.sampleCard.findMany({ where, select: { id: true } })).map((r) => r.id));
  return rows.map((r) => (r?.[key]?.id && !own.has(r[key].id) ? { ...r, [key]: null } : r));
}

// ── Branch-owned PLM records and masters ──────────────────────────────────────────────────────
// Every other PLM record (Mood Boards, Swatch Cards, PLM Documents, Dockets, the masters: departments, employees,
// colours, routes, ...) carries its own branchId and belongs to that branch's company — the same rule as the
// cards above. A few masters may have no branch at all (Measurement Charts, Docket Document Types / Templates,
// Approval Workflows): such a row is SHARED — every company can read and use it, but no single company may change
// or delete it (that would change it for every other company too).

export type BranchModel =
  | 'costingSheet' | 'plmOrder' | 'plmTask' | 'productCard' | 'studyTemplateCard'
  | 'moodBoard' | 'swatchCard' | 'plmDocument' | 'docket'
  | 'departmentCard' | 'employeeCard' | 'resourceCard' | 'activityTypeCard' | 'colorCard' | 'brandCard' | 'seasonCard'
  | 'genderCard' | 'sizeCard' | 'sampleTaskType' | 'routeCard'
  | 'measurementChart' | 'documentTypeCard' | 'docketTemplate' | 'approvalWorkflow';

/** Models whose branchId may be NULL = shared by every company. */
export const SHARED_WHEN_UNBRANCHED: ReadonlySet<BranchModel> = new Set<BranchModel>(['measurementChart', 'documentTypeCard', 'docketTemplate', 'approvalWorkflow']);

/** 'read': a shared (unbranched) row is accepted; 'write': a shared row is refused (403) — it is not one company's. */
export type SharedAccess = 'read' | 'write';
export const SHARED_READ_ONLY = 'This is a shared record used by every company; it cannot be changed or deleted from one company.';

/**
 * 404 (`notFound`, the same message as a missing id) unless the row exists on one of the user's company's
 * branches. For a model that may be shared (SHARED_WHEN_UNBRANCHED) an unbranched row passes for 'read' and is
 * refused with 403 for 'write'.
 */
export async function assertBranchRowInCompany(prisma: PrismaService, model: BranchModel, id: string, user: ScopeUser, notFound: string, access: SharedAccess = 'read'): Promise<void> {
  const branches = await companyBranchIds(prisma, user?.companyId);
  const shared = SHARED_WHEN_UNBRANCHED.has(model);
  const where = { id: String(id ?? ''), ...(shared ? { OR: [{ branchId: { in: branches } }, { branchId: null }] } : { branchId: { in: branches } }) };
  const found = await (prisma[model] as any).findFirst({ where, select: { branchId: true } });
  if (!found) throw new NotFoundException(notFound);
  if (found.branchId == null && access === 'write') throw new ForbiddenException(SHARED_READ_ONLY);
}

export const FOREIGN_BRANCH = "That branch is not one of your company's branches.";

/**
 * Prisma `where` fragment for a list / lookup. A branch asked for by the request must be one of the company's
 * (403 otherwise — never another company's rows); without one, the user's own branch as before; a user without a
 * branch gets every branch of the company (never every company). `shared` adds the unbranched shared rows when no
 * particular branch was asked for.
 */
export async function listBranchWhere(
  prisma: PrismaService, user: { companyId: string; branchId?: string | null }, requestedBranchId?: string | null, opts: { shared?: boolean } = {},
): Promise<Record<string, unknown>> {
  const branches = await companyBranchIds(prisma, user?.companyId);
  if (requestedBranchId) {
    if (!branches.includes(String(requestedBranchId))) throw new ForbiddenException(FOREIGN_BRANCH);
    return { branchId: String(requestedBranchId) };
  }
  if (user?.branchId && branches.includes(user.branchId)) return { branchId: user.branchId };
  return opts.shared ? { OR: [{ branchId: { in: branches } }, { branchId: null }] } : { branchId: { in: branches } };
}

/**
 * The branch a new record is created on: the one sent (it must be the company's) or the user's own.
 * 400 "Branch: is required." / "Branch: not found in your company.".
 */
export async function branchForCreate(prisma: PrismaService, user: { companyId: string; branchId?: string | null }, requested: unknown): Promise<string> {
  const value = requested != null && requested !== '' ? String(requested) : user?.branchId ?? null;
  if (!value) throw new BadRequestException('Branch: is required.');
  if (!(await companyBranchIds(prisma, user?.companyId)).includes(value)) throw new BadRequestException('Branch: not found in your company.');
  return value;
}

/**
 * An update may not move a record onto another company's branch, nor clear its branch (which would turn it into a
 * shared record). An unchanged branch is accepted. 400 otherwise.
 */
export async function assertBranchChangeInCompany(prisma: PrismaService, dto: Record<string, unknown> | null | undefined, user: ScopeUser, currentBranchId: string | null | undefined): Promise<void> {
  if (!dto || !('branchId' in dto) || dto.branchId === undefined) return;
  const value = dto.branchId;
  if (value === null || value === '') {
    if (currentBranchId == null) return; // a shared row stays shared (only reachable where writes are allowed)
    throw new BadRequestException('Branch: is required.');
  }
  if (currentBranchId != null && String(value) === String(currentBranchId)) return;
  if (!(await companyBranchIds(prisma, user?.companyId)).includes(String(value))) throw new BadRequestException('Branch: not found in your company.');
}

/** A record a master / PLM record links to, owned through its branch (`shared`: an unbranched row is usable). */
export type OwnedRef = { label: string; model: BranchModel; shared?: boolean };
export const OWNED_REFS = {
  department: { label: 'Department', model: 'departmentCard' },
  employee: (label: string): OwnedRef => ({ label, model: 'employeeCard' }),
  resource: { label: 'Resource', model: 'resourceCard' },
  route: { label: 'Route', model: 'routeCard' },
  moodBoard: { label: 'Mood Board', model: 'moodBoard' },
  swatch: { label: 'Swatch Card', model: 'swatchCard' },
  measurementChart: { label: 'Measurement Chart', model: 'measurementChart', shared: true },
  documentType: { label: 'Document Type', model: 'documentTypeCard', shared: true },
  docketTemplate: { label: 'Docket Template', model: 'docketTemplate', shared: true },
} as const satisfies Record<string, OwnedRef | ((l: string) => OwnedRef)>;

/**
 * 400 ("<Label>: not found in your company.") when `dto[field]` (for each field in `refs`) points at another
 * company's record. Empty values and values equal to `current[field]` (already saved) are accepted.
 */
export async function assertRefsInCompany(prisma: PrismaService, dto: Record<string, unknown> | null | undefined, user: ScopeUser, refs: Record<string, OwnedRef>, current: Record<string, unknown> = {}): Promise<void> {
  if (!dto) return;
  let branches: string[] | null = null;
  for (const [field, ref] of Object.entries(refs)) {
    const value = dto[field];
    if (value === undefined || value === null || value === '') continue;
    if (current[field] != null && String(current[field]) === String(value)) continue;
    const row = typeof value === 'string' ? await (prisma[ref.model] as any).findUnique({ where: { id: value }, select: { branchId: true } }) : null;
    branches ??= await companyBranchIds(prisma, user?.companyId);
    const ok = !!row && (row.branchId == null ? !!ref.shared : branches.includes(row.branchId));
    if (!ok) throw new BadRequestException(`${ref.label}: not found in your company.`);
  }
}

/** Docket / PLM Document `entityType` → the card link it names (the same check as CARD_LINKS). */
export const ENTITY_TYPE_LINK: Record<string, string> = {
  style_card: 'styleCardId', sample_card: 'sampleCardId', product_card: 'productCardId', swatch_card: 'swatchCardId', plm_order: 'plmOrderId',
};
/** 400 when an entity (entityType + entityId) of a known card type is another company's (or missing). */
export async function assertEntityInCompany(prisma: PrismaService, entityType: unknown, entityId: unknown, user: ScopeUser, current: { entityType?: unknown; entityId?: unknown } = {}): Promise<void> {
  const field = ENTITY_TYPE_LINK[String(entityType ?? '')];
  if (!field || entityId == null || entityId === '') return;
  if (String(current.entityType ?? '') === String(entityType) && String(current.entityId ?? '') === String(entityId)) return;
  await assertCardLinksInCompany(prisma, { [field]: String(entityId) }, user);
}

/**
 * Docket templates a new docket on `branchId` may use: that branch's company's own templates or shared (unbranched)
 * ones — never another company's. Own templates are preferred (sort with DOCKET_TEMPLATE_OWN_FIRST).
 */
export async function docketTemplateScopeForBranch(prisma: PrismaService, branchId: string | null | undefined): Promise<Record<string, unknown>> {
  const owner = branchId ? await prisma.branch.findUnique({ where: { id: branchId }, select: { companyId: true } }) : null;
  const branches = owner ? await companyBranchIds(prisma, owner.companyId) : [];
  return { OR: [{ branchId: { in: branches } }, { branchId: null }] };
}
export const DOCKET_TEMPLATE_OWN_FIRST = [{ branchId: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }] as const;
