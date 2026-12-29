// Approval Matrix (user decisions 2026-12-28): a screen's documents go through 1..N approval levels, each level
// approved by any one of its roles, in order. Which levels apply depends on the document's amount band. Tables
// (raw SQL, migration 20261228100000_approval_matrix): "ApprovalBand" (the matrix) and "ApprovalProgress" (one
// document's walk through its levels — a snapshot taken at submission, so editing the matrix never re-routes a
// document already in the queue). With no band for a screen, approval stays single-step as before.
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

export const MAX_BANDS = 10;
export const MAX_LEVELS = 5;

export interface MatrixLevel { level: number; roleIds: string[] }
export interface Band { id: string; screenKey: string; sortOrder: number; upToAmount: number | null; levels: MatrixLevel[] }
export interface ProgressLevel { level: number; roleIds: string[]; roleNames: string[] }
export interface ProgressStep { level: number; userId: string; userName: string | null; at: string; remarks: string | null }
export interface Progress { screenKey: string; transactionId: string; amount: number | null; bandId: string | null; levels: ProgressLevel[]; currentLevel: number; steps: ProgressStep[] }

type Db = { $queryRaw: any; $executeRaw: any };

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));

/**
 * The band an amount falls in: bands are in order, each covering amounts up to its limit (the last one: and above).
 * An unknown amount takes the last band — the strictest route, never a shortcut.
 */
export function pickBand(bands: Band[], amount: number | null | undefined): Band | null {
  if (!bands.length) return null;
  if (amount == null || !Number.isFinite(amount)) return bands[bands.length - 1];
  return bands.find((b) => b.upToAmount == null || amount <= b.upToAmount) ?? bands[bands.length - 1];
}

/** Validates a screen's bands from the Approval Matrix screen; returns them normalised (levels renumbered 1..n). */
export function normaliseBands(screenKey: string, input: unknown, knownRoleIds: Set<string>): Band[] {
  if (!Array.isArray(input)) throw new BadRequestException('bands must be a list');
  if (input.length > MAX_BANDS) throw new BadRequestException(`At most ${MAX_BANDS} amount bands`);
  let prev = 0;
  return input.map((raw: any, i: number) => {
    const last = i === input.length - 1;
    const upTo = num(raw?.upToAmount);
    if (last && upTo != null) throw new BadRequestException('The last band covers every larger amount — leave its "up to" empty');
    if (!last) {
      if (upTo == null || !Number.isFinite(upTo) || upTo <= 0) throw new BadRequestException(`Band ${i + 1}: enter the amount it goes up to`);
      if (upTo <= prev) throw new BadRequestException(`Band ${i + 1}: "up to" must be more than the band before (${prev})`);
      prev = upTo;
    }
    const levels = Array.isArray(raw?.levels) ? raw.levels : [];
    if (!levels.length) throw new BadRequestException(`Band ${i + 1}: add at least one approval level`);
    if (levels.length > MAX_LEVELS) throw new BadRequestException(`Band ${i + 1}: at most ${MAX_LEVELS} levels`);
    return {
      id: typeof raw?.id === 'string' && raw.id ? raw.id : randomUUID(),
      screenKey,
      sortOrder: i,
      upToAmount: upTo == null ? null : Math.round(upTo * 100) / 100,
      levels: levels.map((l: any, j: number) => {
        const roleIds = [...new Set((Array.isArray(l?.roleIds) ? l.roleIds : []).map(String))] as string[];
        if (!roleIds.length) throw new BadRequestException(`Band ${i + 1}, level ${j + 1}: choose who approves it`);
        const unknown = roleIds.find((r) => !knownRoleIds.has(r));
        if (unknown) throw new BadRequestException(`Band ${i + 1}, level ${j + 1}: a chosen role no longer exists`);
        return { level: j + 1, roleIds };
      }),
    };
  });
}

export async function loadBands(db: Db, screenKey: string): Promise<Band[]> {
  const rows: any[] = await db.$queryRaw(Prisma.sql`
    SELECT id, "screenKey", "sortOrder", "upToAmount", levels FROM "ApprovalBand" WHERE "screenKey" = ${screenKey} ORDER BY "sortOrder"`);
  return rows.map((r) => ({ id: r.id, screenKey: r.screenKey, sortOrder: r.sortOrder, upToAmount: num(r.upToAmount), levels: r.levels ?? [] }));
}

export async function loadAllBands(db: Db): Promise<Band[]> {
  const rows: any[] = await db.$queryRaw(Prisma.sql`SELECT id, "screenKey", "sortOrder", "upToAmount", levels FROM "ApprovalBand" ORDER BY "screenKey", "sortOrder"`);
  return rows.map((r) => ({ id: r.id, screenKey: r.screenKey, sortOrder: r.sortOrder, upToAmount: num(r.upToAmount), levels: r.levels ?? [] }));
}

export async function saveBands(db: Db, screenKey: string, bands: Band[], userId: string) {
  await db.$executeRaw(Prisma.sql`DELETE FROM "ApprovalBand" WHERE "screenKey" = ${screenKey}`);
  for (const b of bands) {
    await db.$executeRaw(Prisma.sql`
      INSERT INTO "ApprovalBand" (id, "screenKey", "sortOrder", "upToAmount", levels, "updatedBy", "updatedAt")
      VALUES (${b.id}, ${screenKey}, ${b.sortOrder}, ${b.upToAmount}, ${JSON.stringify(b.levels)}::jsonb, ${userId}, now())`);
  }
}

export async function loadProgress(db: Db, screenKey: string, transactionId: string): Promise<Progress | null> {
  const [r]: any[] = await db.$queryRaw(Prisma.sql`
    SELECT "screenKey", "transactionId", amount, "bandId", levels, "currentLevel", steps
    FROM "ApprovalProgress" WHERE "screenKey" = ${screenKey} AND "transactionId" = ${transactionId}`);
  return r ? { ...r, amount: num(r.amount), levels: r.levels ?? [], steps: r.steps ?? [] } : null;
}

export async function clearProgress(db: Db, screenKey: string, transactionId: string) {
  await db.$executeRaw(Prisma.sql`DELETE FROM "ApprovalProgress" WHERE "screenKey" = ${screenKey} AND "transactionId" = ${transactionId}`);
}

/** (Re)starts a document at level 1 of its band; with no band for the screen there is no progress (single step). */
export async function startProgress(db: Db, screenKey: string, transactionId: string, amount: number | null | undefined): Promise<Progress | null> {
  const band = pickBand(await loadBands(db, screenKey), amount);
  if (!band) { await clearProgress(db, screenKey, transactionId); return null; }
  const ids = [...new Set(band.levels.flatMap((l) => l.roleIds))];
  const roles: { id: string; name: string }[] = ids.length
    ? await db.$queryRaw(Prisma.sql`SELECT id, name FROM "Role" WHERE id IN (${Prisma.join(ids)})`) : [];
  const nameOf = new Map(roles.map((r) => [r.id, r.name]));
  const levels: ProgressLevel[] = band.levels.map((l) => ({ level: l.level, roleIds: l.roleIds, roleNames: l.roleIds.map((r) => nameOf.get(r) ?? 'a removed role') }));
  const amt = amount == null || !Number.isFinite(amount) ? null : amount;
  await db.$executeRaw(Prisma.sql`
    INSERT INTO "ApprovalProgress" ("screenKey", "transactionId", amount, "bandId", levels, "currentLevel", steps, "updatedAt")
    VALUES (${screenKey}, ${transactionId}, ${amt}, ${band.id}, ${JSON.stringify(levels)}::jsonb, 1, '[]'::jsonb, now())
    ON CONFLICT ("screenKey", "transactionId") DO UPDATE SET amount = EXCLUDED.amount, "bandId" = EXCLUDED."bandId",
      levels = EXCLUDED.levels, "currentLevel" = 1, steps = '[]'::jsonb, "updatedAt" = now()`);
  return { screenKey, transactionId, amount: amt, bandId: band.id, levels, currentLevel: 1, steps: [] };
}

/** The user's roles (and whether one is the system role — full access, may approve any level). */
export async function userRoles(db: Db, userId: string): Promise<{ roleIds: string[]; admin: boolean; name: string | null }> {
  const rows: { id: string; isSystem: boolean; userName: string | null }[] = await db.$queryRaw(Prisma.sql`
    SELECT r.id, r."isSystem", u.name AS "userName" FROM "User" u
    LEFT JOIN "UserRole" ur ON ur."userId" = u.id LEFT JOIN "Role" r ON r.id = ur."roleId"
    WHERE u.id = ${userId}`);
  return { roleIds: rows.filter((r) => r.id).map((r) => r.id), admin: rows.some((r) => r.isSystem), name: rows[0]?.userName ?? null };
}

/** Why this user can't approve the document's current level (null = they can). Same rules approve() enforces. */
export function levelBlock(p: Progress, userId: string, who: { roleIds: string[]; admin: boolean }): string | null {
  const lvl = p.levels[p.currentLevel - 1];
  if (!lvl) return null;
  const done = p.steps.find((s) => s.userId === userId);
  if (done) return `You approved level ${done.level} of this document — level ${lvl.level} needs another person.`;
  if (!who.admin && !lvl.roleIds.some((r) => who.roleIds.includes(r))) {
    return `Level ${lvl.level} of ${p.levels.length} is approved by ${lvl.roleNames.join(' or ')} — you don't have that role.`;
  }
  return null;
}
