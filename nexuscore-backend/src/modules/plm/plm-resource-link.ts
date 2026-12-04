import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { currentLegacyCompany } from '../legacy-erp/legacy-company-scope';

// PLM Template lines and Sampling Flow tasks → a Resource Card (MA_Resource, the legacy resource master the
// user chose 2026-12-01). The link column "resourceId" (BIGINT → MA_Resource.RecId) comes from the STAGED
// migration 20261202000000_plm_resource_card_link and is deliberately NOT in schema.prisma until it is
// applied (Prisma would select it on every read and break a database without it). So it is read and written
// here with raw SQL, and only when the column exists. Without it, screens keep the Employee-based resource
// ("resourceEmployeeId"), and a Resource Card can't be chosen (a clear 503 instead of a half-saved value).
// The two ids are never mixed: resourceId is an MA_Resource RecId, resourceEmployeeId an EmployeeCard id.

export const PLM_RESOURCE_LINK_MIGRATION = '20261202000000_plm_resource_card_link';
export const PLM_RESOURCE_LINK_MISSING =
  `Resource Cards can't be assigned here yet: this database doesn't have the resource link columns (migration ${PLM_RESOURCE_LINK_MIGRATION} is not applied). Ask an administrator to apply it.`;

export type LinkTable = 'PlmTemplateLine' | 'SampleFlowTask';
export interface ResourceRef { id: number; code: string | null; name: string | null; resourceType: number | null; inUse: boolean }

let ready = false;
let checkedAt = 0;

/** True once both link columns exist (cached for good once true; re-checked every 30 s while false). */
export async function plmResourceLinkReady(db: Pick<PrismaService, '$queryRaw'>): Promise<boolean> {
  if (ready || Date.now() - checkedAt < 30_000) return ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'resourceId' AND table_name IN ('PlmTemplateLine', 'SampleFlowTask')`);
  ready = (rows[0]?.n ?? 0) === 2;
  checkedAt = Date.now();
  return ready;
}
/** Tests only. */
export function resetPlmResourceLinkCache() { ready = false; checkedAt = 0; }

export async function assertPlmResourceLink(db: Pick<PrismaService, '$queryRaw'>) {
  if (!(await plmResourceLinkReady(db))) throw new ServiceUnavailableException(PLM_RESOURCE_LINK_MISSING);
}

/** row id → its Resource Card (code, explanation, type, in use), for rows that have one. */
export async function readResourceLinks(db: Pick<PrismaService, '$queryRaw'>, table: LinkTable, ids: string[]): Promise<Map<string, ResourceRef>> {
  const out = new Map<string, ResourceRef>();
  if (!ids.length || !(await plmResourceLinkReady(db))) return out;
  const rows = await db.$queryRaw<any[]>(Prisma.sql`
    SELECT x."id" AS key, r."RecId"::int AS id, r."ResourceCode" AS code, r."Explanation" AS name, r."ResourceType"::int AS "resourceType",
      COALESCE(r."InUse", 0)::int AS "inUse"
    FROM ${Prisma.raw(`"${table}"`)} x JOIN "MA_Resource" r ON r."RecId" = x."resourceId"
    WHERE x."id" IN (${Prisma.join(ids)})`);
  for (const r of rows) out.set(r.key, { id: r.id, code: r.code, name: r.name, resourceType: r.resourceType, inUse: !!r.inUse });
  return out;
}

/** Writes the links (null clears one). Runs inside the caller's transaction when given one. */
export async function writeResourceLinks(db: Pick<PrismaService, '$executeRaw'>, table: LinkTable, links: Array<{ id: string; resourceId: number | null }>) {
  for (const l of links) {
    await db.$executeRaw(Prisma.sql`UPDATE ${Prisma.raw(`"${table}"`)} SET "resourceId" = ${l.resourceId} WHERE "id" = ${l.id}`);
  }
}

/**
 * Resource Cards that may be assigned: live and the caller's company's (another company's is "not found").
 * A NEW assignment must be in use; an assignment the row already had (`kept`) stays valid even if the
 * resource was since taken out of use.
 */
export async function assertAssignableResources(prisma: PrismaService, ids: number[], kept: Set<number> = new Set()) {
  const unique = [...new Set(ids.filter((n) => n != null))];
  if (!unique.length) return;
  for (const n of unique) if (!Number.isInteger(n) || n <= 0) throw new BadRequestException('Invalid resource');
  const { legacyCompanyId } = await currentLegacyCompany(prisma);
  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT "RecId"::int AS id, COALESCE("InUse", 0)::int AS "inUse", "ResourceCode" AS code FROM "MA_Resource"
    WHERE "RecId" IN (${Prisma.join(unique)}) AND COALESCE("IsDeleted", 0) = 0 AND ("CompanyId" = ${legacyCompanyId} OR "CompanyId" IS NULL)`);
  const found = new Map(rows.map((r) => [r.id, r]));
  for (const n of unique) {
    const r = found.get(n);
    if (!r) throw new BadRequestException('Resource not found');
    if (!r.inUse && !kept.has(n)) throw new BadRequestException(`Resource ${r.code} is not in use and can't be newly assigned`);
  }
}
