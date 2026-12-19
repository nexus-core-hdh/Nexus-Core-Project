import { ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

// Production TNA tables come from migration 20261212000000_production_tna (applied to development 2026-12-12), the
// merchandising milestone columns from 20261213000000_production_tna_milestones; both are
// deliberately NOT in schema.prisma (like Sample Production's): read and written with raw SQL, only once they exist.
// Until then the Production TNA screen answers 503 with this message and Production Tracking works exactly as before.

export const PRODUCTION_TNA_MIGRATION = '20261212000000_production_tna, 20261213000000_production_tna_milestones, 20261219000000_line_wise_tna';
export const PRODUCTION_TNA_MISSING =
  `Production TNA isn't available yet: this database doesn't have its tables (migrations ${PRODUCTION_TNA_MIGRATION} are not all applied). Ask an administrator to apply it.`;

const TABLES = ['ProductionTna', 'ProductionTnaLine', 'WorkOrderTna', 'WorkOrderTnaLine', 'ProductionTnaDependency', 'WorkOrderTnaDependency', 'ProductionTeam'];
/** Columns of the second migration (milestones), checked as table.column. */
const COLUMNS = ['WorkOrderTnaLine.milestoneStatus', 'WorkOrderTna.remarks', 'ProductionTnaLine.dependencyCondition', 'WorkOrderTnaLine.dependencyCondition'];
type Db = Pick<PrismaService, '$queryRaw'>;
let ready = false;
let checkedAt = 0;

/** True once every table and column exists (cached for good once true; re-checked every 30 s while false). */
export async function productionTnaReady(db: Db): Promise<boolean> {
  if (ready || Date.now() - checkedAt < 30_000) return ready;
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(TABLES)})`);
  const cols = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema()
      AND (table_name || '.' || column_name) IN (${Prisma.join(COLUMNS)})`);
  ready = Number(rows[0]?.n ?? 0) === TABLES.length && Number(cols[0]?.n ?? 0) === COLUMNS.length;
  checkedAt = Date.now();
  return ready;
}
/** Tests only. */
export function resetProductionTnaCache() { ready = false; checkedAt = 0; }

export async function assertProductionTna(db: Db) {
  if (!(await productionTnaReady(db))) throw new ServiceUnavailableException(PRODUCTION_TNA_MISSING);
}
