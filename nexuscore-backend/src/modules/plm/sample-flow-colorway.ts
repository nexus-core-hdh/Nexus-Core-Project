import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

// Colorway-wise Sampling Flows (2026-12-07): each Colorway of a Sample Card has its own, independent Sampling
// Flow. A flow's Colorway lives in two "SampleFlow" columns from the STAGED migration
// 20261207000000_sample_flow_colorway:
//   "colorwayId"   — the Colorway's identity: the swatchCardId of its entry in SampleCard.colorways
//   "colorwayName" — the Colorway's name when the flow was started (a snapshot: renaming or removing the
//                    Colorway on the card later never changes or hides the flow)
// The migration also makes the "one ACTIVE flow" rule per Sample Card + Colorway (partial unique indexes).
// The columns are deliberately NOT in schema.prisma until the migration is applied (Prisma would select them on
// every read and break a database without them), so they are read and written here with raw SQL, and only
// when the migration is in place. Without it the Sampling Flow keeps working exactly as before: one flow per
// Sample Card, no Colorway (the screens say why).

export const SAMPLE_FLOW_COLORWAY_MIGRATION = '20261207000000_sample_flow_colorway';
export const SAMPLE_FLOW_COLORWAY_MISSING =
  `Colorway-wise sampling flows aren't available yet: this database doesn't have the flow Colorway columns (migration ${SAMPLE_FLOW_COLORWAY_MIGRATION} is not applied). The Sample Card keeps one sampling flow until an administrator applies it.`;

export interface CardColorway { id: string; name: string; pantoneCode: string | null }
export interface FlowColorway { id: string | null; name: string | null }

let ready = false;
let checkedAt = 0;

/** True once the Colorway columns AND the per-Colorway unique index exist (cached for good once true;
 *  re-checked every 30 s while false). */
export async function sampleFlowColorwayReady(db: Pick<PrismaService, '$queryRaw'>): Promise<boolean> {
  if (ready || Date.now() - checkedAt < 30_000) return ready;
  const rows = await db.$queryRaw<{ cols: number; idx: number }[]>(Prisma.sql`
    SELECT
      (SELECT count(*)::int FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'SampleFlow' AND column_name IN ('colorwayId', 'colorwayName')) AS cols,
      (SELECT count(*)::int FROM pg_indexes
        WHERE schemaname = current_schema() AND tablename = 'SampleFlow' AND indexname = 'SampleFlow_one_active_per_card_colorway') AS idx`);
  ready = rows[0]?.cols === 2 && rows[0]?.idx === 1;
  checkedAt = Date.now();
  return ready;
}
/** Tests only. */
export function resetSampleFlowColorwayCache() { ready = false; checkedAt = 0; }

/** The Sample Card's saved Colorways (SampleCard.colorways JSON), in their saved order, one per swatchCardId. */
export function cardColorways(json: unknown): CardColorway[] {
  const out: CardColorway[] = [];
  if (!Array.isArray(json)) return out;
  for (const c of json as any[]) {
    const id = c && typeof c.swatchCardId === 'string' ? c.swatchCardId.trim() : '';
    if (!id || out.some((x) => x.id === id)) continue;
    const name = String(c.colorName ?? c.name ?? '').trim();
    out.push({ id, name: name || id, pantoneCode: c.pantoneCode ? String(c.pantoneCode) : null });
  }
  return out;
}

/** flow id → its Colorway (both null for a flow started without one). Empty when the migration isn't applied. */
export async function readFlowColorways(db: Pick<PrismaService, '$queryRaw'>, flowIds: string[]): Promise<Map<string, FlowColorway>> {
  const out = new Map<string, FlowColorway>();
  if (!flowIds.length || !(await sampleFlowColorwayReady(db))) return out;
  const rows = await db.$queryRaw<{ id: string; colorwayId: string | null; colorwayName: string | null }[]>(Prisma.sql`
    SELECT "id", "colorwayId", "colorwayName" FROM "SampleFlow" WHERE "id" IN (${Prisma.join(flowIds)})`);
  for (const r of rows) out.set(r.id, { id: r.colorwayId, name: r.colorwayName });
  return out;
}

/** The ACTIVE flow of a Sample Card + Colorway (colorwayId null = the card's active flow without a Colorway). */
export async function activeFlowIdFor(db: Pick<PrismaService, '$queryRaw'>, cardId: string, colorwayId: string | null): Promise<string | null> {
  const rows = await db.$queryRaw<{ id: string }[]>(colorwayId == null
    ? Prisma.sql`SELECT "id" FROM "SampleFlow" WHERE "sampleCardId" = ${cardId} AND "status" = 'active' AND "colorwayId" IS NULL LIMIT 1`
    : Prisma.sql`SELECT "id" FROM "SampleFlow" WHERE "sampleCardId" = ${cardId} AND "status" = 'active' AND "colorwayId" = ${colorwayId} LIMIT 1`);
  return rows[0]?.id ?? null;
}

/** A flow is created with this interim status inside its Confirm transaction, then given its Colorway and made
 *  active by ONE statement (activateWithColorway). Creating it "active" first would put it under the
 *  no-Colorway unique index for a moment and clash with a card's older no-Colorway flow. Never committed. */
export const FLOW_STARTING = 'starting';

/** Gives a NEW flow (created as FLOW_STARTING in the caller's transaction) its Colorway and makes it active.
 *  The per-Sample-Card + Colorway unique index is checked here. */
export async function activateWithColorway(db: Pick<PrismaService, '$executeRaw'>, flowId: string, colorway: FlowColorway) {
  await db.$executeRaw(Prisma.sql`UPDATE "SampleFlow" SET "colorwayId" = ${colorway.id}, "colorwayName" = ${colorway.name}, "status" = 'active' WHERE "id" = ${flowId} AND "status" = ${FLOW_STARTING}`);
}

/** A unique-index violation, from Prisma's model API (P2002) or from raw SQL (P2010 carrying Postgres 23505). */
export function isUniqueViolation(e: any): boolean {
  return e?.code === 'P2002' || (e?.code === 'P2010' && String(e?.meta?.code ?? '') === '23505') || /23505|unique constraint/i.test(String(e?.message ?? '')) && /SampleFlow_one_active/.test(String(e?.message ?? ''));
}
