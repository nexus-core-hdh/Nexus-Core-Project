import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeRawRow } from './raw-row.util';

// Line-wise Production TNA, Phase B — the production progress of line processes (migration 20261221000000_line_tna_daily).
// Good = the received quantity of the line's Order Manufacturing Entry rows (MA_WorkOrderProduction + size rows), read
// live: an entry edited or deleted in Order Manufacturing Entry changes it here too. Rejected / rework / downtime come
// from the line's detail rows (WorkOrderLineActual). A deleted actual (or a deleted production row) counts nothing.

type Db = Prisma.TransactionClient | PrismaService;

export const LINE_DAILY_TABLES = ['WorkOrderLineDailyPlan', 'WorkOrderLineActual', 'WorkOrderLineHandover', 'WorkOrderLineReallocation'];
let ready = false;
/** True once the Phase B tables exist (a found state is remembered; a missing one is checked again next time). */
export async function lineDailyReady(db: Db): Promise<boolean> {
  if (ready) return true;
  const [{ n }] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN (${Prisma.join(LINE_DAILY_TABLES)})`);
  ready = Number(n) === LINE_DAILY_TABLES.length;
  return ready;
}

let directReady = false;
/** True once migration 20261222000000_line_entry_direct is applied: an entry can name a line without a TNA plan
 *  (WorkOrderLineActual."lineId", "lineProcessId" NULL). A found state is remembered. */
export async function lineDirectReady(db: Db): Promise<boolean> {
  if (directReady) return true;
  if (!(await lineDailyReady(db))) return false;
  const [{ n }] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'WorkOrderLineActual' AND column_name = 'lineId'`);
  directReady = Number(n) === 1;
  return directReady;
}

export interface LineProgress {
  good: number; rejected: number; rework: number; downtimeMinutes: number; entries: number;
  firstDate: string | null; lastDate: string | null;
  /** Handed over to following processes (issued or received; cancelled ones do not count). */
  handedOver: number;
  /** Received from earlier processes: accepted / rejected on receipt, and still waiting to be received. */
  receivedAccepted: number; receivedRejected: number; awaitingReceipt: number;
}
export const emptyProgress = (): LineProgress => ({
  good: 0, rejected: 0, rework: 0, downtimeMinutes: 0, entries: 0, firstDate: null, lastDate: null,
  handedOver: 0, receivedAccepted: 0, receivedRejected: 0, awaitingReceipt: 0,
});
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Progress of each line process (every id gets an entry). Optional `from` / `upTo` count only the actuals of those dates (handovers are always all-time). */
export async function lineProgress(db: Db, ids: number[], opts: { from?: string; upTo?: string } = {}): Promise<Map<number, LineProgress>> {
  const out = new Map<number, LineProgress>(ids.map((id) => [id, emptyProgress()]));
  if (!ids.length || !(await lineDailyReady(db))) return out;
  const actuals = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
    SELECT a."lineProcessId" AS id, count(*)::int AS n, COALESCE(sum(pv.qty), 0)::float AS good, sum(a."rejectedQty")::float AS rejected,
      sum(a."reworkQty")::float AS rework, sum(a."downtimeMinutes")::int AS downtime,
      to_char(min(a."actualDate"), 'YYYY-MM-DD') AS first, to_char(max(a."actualDate"), 'YYYY-MM-DD') AS last
    FROM "WorkOrderLineActual" a
    JOIN "MA_WorkOrderProduction" p ON p."RecId" = a."productionId" AND p."IsDeleted" = 0
    LEFT JOIN LATERAL (SELECT sum(v."Quantity") AS qty FROM "MA_WorkOrderProductionVariant" v WHERE v."WorkOrderProductionId" = p."RecId" AND COALESCE(v."IsDeleted", 0) = 0) pv ON true
    WHERE a."lineProcessId" IN (${Prisma.join(ids)}) AND a."deletedAt" IS NULL ${opts.from ? Prisma.sql`AND a."actualDate" >= ${opts.from}::date` : Prisma.empty}
      ${opts.upTo ? Prisma.sql`AND a."actualDate" <= ${opts.upTo}::date` : Prisma.empty}
    GROUP BY a."lineProcessId"`)) as any[];
  for (const r of actuals) {
    const p = out.get(Number(r.id))!;
    Object.assign(p, {
      good: r4(Number(r.good) || 0), rejected: r4(Number(r.rejected) || 0), rework: r4(Number(r.rework) || 0),
      downtimeMinutes: Number(r.downtime) || 0, entries: Number(r.n) || 0, firstDate: r.first ?? null, lastDate: r.last ?? null,
    });
  }
  const handovers = sanitizeRawRow(await db.$queryRaw<any[]>(Prisma.sql`
    SELECT h."fromLineProcessId" AS "from", h."toLineProcessId" AS "to", h.status, h.qty::float AS qty, h."acceptedQty"::float AS accepted, h."rejectedQty"::float AS rejected
    FROM "WorkOrderLineHandover" h
    WHERE h.status <> 'cancelled' AND (h."fromLineProcessId" IN (${Prisma.join(ids)}) OR h."toLineProcessId" IN (${Prisma.join(ids)}))`)) as any[];
  for (const h of handovers) {
    const from = out.get(Number(h.from));
    if (from) from.handedOver = r4(from.handedOver + Number(h.qty));
    const to = out.get(Number(h.to));
    if (!to) continue;
    if (h.status === 'received') { to.receivedAccepted = r4(to.receivedAccepted + Number(h.accepted || 0)); to.receivedRejected = r4(to.receivedRejected + Number(h.rejected || 0)); }
    else to.awaitingReceipt = r4(to.awaitingReceipt + Number(h.qty));
  }
  return out;
}

/** A line process's state from its plan and progress (plannedQty null = no quantity to measure against). */
export function lineStatus(p: { plannedQty: number | null; plannedStart: string; plannedEnd: string }, g: LineProgress, today: string): 'completed' | 'delayed' | 'in-progress' | 'due' | 'planned' {
  const done = p.plannedQty != null && p.plannedQty > 0 && g.good + 1e-9 >= p.plannedQty;
  if (done) return 'completed';
  if (today > p.plannedEnd) return 'delayed';
  if (g.entries > 0) return 'in-progress';
  return today >= p.plannedStart ? 'due' : 'planned';
}

/** Quantity an allocation has started: the most any of its piece-based processes has produced (good + rejected);
 *  `entries` counts its live actuals and `handovers` the live (not cancelled) handovers to or from its processes. */
export async function allocationStarted(db: Db, allocationId: number): Promise<{ started: number; entries: number; handovers: number }> {
  if (!(await lineDailyReady(db))) return { started: 0, entries: 0, handovers: 0 };
  const lps = await db.$queryRaw<any[]>(Prisma.sql`SELECT id, "unitId" FROM "WorkOrderLineProcess" WHERE "allocationId" = ${allocationId}`);
  if (!lps.length) return { started: 0, entries: 0, handovers: 0 };
  const ids = lps.map((l) => Number(l.id));
  const g = await lineProgress(db, ids);
  let started = 0;
  let entries = 0;
  for (const l of lps) {
    const p = g.get(Number(l.id)) ?? emptyProgress();
    entries += p.entries;
    if (l.unitId == null) started = Math.max(started, p.good + p.rejected);
  }
  const [{ n }] = await db.$queryRaw<any[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM "WorkOrderLineHandover" WHERE status <> 'cancelled' AND ("fromLineProcessId" IN (${Prisma.join(ids)}) OR "toLineProcessId" IN (${Prisma.join(ids)}))`);
  return { started: r4(started), entries, handovers: Number(n) || 0 };
}
