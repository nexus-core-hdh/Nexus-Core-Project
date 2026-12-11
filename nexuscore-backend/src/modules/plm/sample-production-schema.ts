import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { companyScopeSql } from '../legacy-erp/legacy-company-scope';

// Sample Production Tracking tables / columns come from migration 20261210000000_sample_production (applied to
// development 2026-12-10) and are deliberately NOT in schema.prisma (Prisma would select the new columns on every
// SampleFlowTask / PlmTemplateLine read and break a database without them, e.g. production). Read and written with raw
// SQL, and only once they exist; until then the Sample Production screens answer 503 with this message and the
// Sampling Flow / PLM Templates work exactly as before.

export const SAMPLE_PRODUCTION_MIGRATION = '20261210000000_sample_production';
export const SAMPLE_PRODUCTION_MISSING =
  `Sample Production Tracking isn't available yet: this database doesn't have its tables (migration ${SAMPLE_PRODUCTION_MIGRATION} is not applied). Ask an administrator to apply it.`;

type Db = Pick<PrismaService, '$queryRaw'>;
let ready = false;
let checkedAt = 0;

/** True once every table and column exists (cached for good once true; re-checked every 30 s while false). */
export async function sampleProductionReady(db: Db): Promise<boolean> {
  if (ready || Date.now() - checkedAt < 30_000) return ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema = current_schema()
              AND table_name IN ('SampleProductionEntry', 'SampleHandover', 'SampleInspection', 'SampleProductionAudit'))
         + (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema()
              AND ((table_name = 'SampleFlowTask' AND column_name IN ('unitId', 'unitCode', 'plannedQty', 'inspectionRequired', 'closeReason', 'completedBy'))
                OR (table_name = 'PlmTemplateLine' AND column_name IN ('unitId', 'inspectionRequired'))))::int AS n`);
  ready = Number(rows[0]?.n ?? 0) === 12;
  checkedAt = Date.now();
  return ready;
}
/** Tests only. */
export function resetSampleProductionCache() { ready = false; checkedAt = 0; }

export async function assertSampleProduction(db: Db) {
  if (!(await sampleProductionReady(db))) throw new ServiceUnavailableException(SAMPLE_PRODUCTION_MISSING);
}

/** Does a flow (or any flow of a Sample Card) have production records? Then its route can't be stepped by
 *  Next / Previous Step, revised (Phase 2) or deleted with its card. False when the tables don't exist. */
export async function flowsWithProduction(db: Db, where: { flowIds?: string[]; sampleCardId?: string }): Promise<Set<string>> {
  if (!(await sampleProductionReady(db))) return new Set();
  const flowFilter = where.flowIds
    ? (where.flowIds.length ? Prisma.sql`f.id IN (${Prisma.join(where.flowIds)})` : Prisma.sql`false`)
    : Prisma.sql`f."sampleCardId" = ${where.sampleCardId ?? ''}`;
  const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT f.id FROM "SampleFlow" f WHERE ${flowFilter} AND (
      EXISTS (SELECT 1 FROM "SampleProductionEntry" e WHERE e."flowId" = f.id)
      OR EXISTS (SELECT 1 FROM "SampleHandover" h WHERE h."flowId" = f.id)
      OR EXISTS (SELECT 1 FROM "SampleInspection" i WHERE i."flowId" = f.id))`);
  return new Set(rows.map((r) => r.id));
}

/** A unit of the legacy unit master (MD_UnitSetItem) the caller's company may use; null for none. */
export async function resolveLegacyUnit(prisma: PrismaService, unitId: unknown): Promise<{ id: number; code: string } | null> {
  if (unitId == null || unitId === '') return null;
  const id = Number(unitId);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('Unknown unit.');
  const [u] = await prisma.$queryRaw<{ id: bigint; code: string | null }[]>(Prisma.sql`
    SELECT "RecId" AS id, "UnitCode" AS code FROM "MD_UnitSetItem" WHERE "RecId" = ${id} AND COALESCE("IsDeleted", 0) = 0 ${await companyScopeSql(prisma, 'MD_UnitSetItem')}`);
  if (!u) throw new BadRequestException('That unit is not one of this company\'s units.');
  return { id: Number(u.id), code: String(u.code ?? '').trim() || String(u.id) };
}

export interface LineProduction { unitId: number | null; unitCode: string | null; inspectionRequired: boolean }

/** Template lines' / flow tasks' Unit and inspection flag (empty when the columns don't exist). */
export async function readProductionColumns(db: Db, table: 'PlmTemplateLine' | 'SampleFlowTask', ids: string[]): Promise<Map<string, LineProduction & { plannedQty?: number | null }>> {
  if (!ids.length || !(await sampleProductionReady(db))) return new Map();
  const rows = table === 'PlmTemplateLine'
    ? await db.$queryRaw<{ id: string; unitId: bigint | null; unitCode: string | null; inspectionRequired: boolean }[]>(Prisma.sql`
        SELECT l.id, l."unitId", u."UnitCode" AS "unitCode", l."inspectionRequired"
        FROM "PlmTemplateLine" l LEFT JOIN "MD_UnitSetItem" u ON u."RecId" = l."unitId" WHERE l.id IN (${Prisma.join(ids)})`)
    : await db.$queryRaw<{ id: string; unitId: bigint | null; unitCode: string | null; inspectionRequired: boolean; plannedQty: Prisma.Decimal | null }[]>(Prisma.sql`
        SELECT t.id, t."unitId", t."unitCode", t."inspectionRequired", t."plannedQty" FROM "SampleFlowTask" t WHERE t.id IN (${Prisma.join(ids)})`);
  return new Map(rows.map((r: any) => [r.id, {
    unitId: r.unitId == null ? null : Number(r.unitId), unitCode: r.unitCode ?? null, inspectionRequired: !!r.inspectionRequired,
    ...(table === 'SampleFlowTask' ? { plannedQty: r.plannedQty == null ? null : Number(r.plannedQty) } : {}),
  }]));
}
