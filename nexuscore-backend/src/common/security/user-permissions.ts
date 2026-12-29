import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AccessNodeRow, Override, derivedPermissions, effectiveScreens } from './screen-access';

type Db = Pick<PrismaService, 'userRole' | '$queryRaw'>;

export interface UserAccess {
  /** "module:action" grants every backend guard checks. */
  permissions: Set<string>;
  roleIds: string[];
  /** Holds the system role (Admin): everything, always. */
  admin: boolean;
  /** Holds a role not yet managed by the screen matrix (or no role at all): the menu is not filtered (as before). */
  legacy: boolean;
  /** Managed users only: screen key → actions (gates, grants and overrides applied). */
  screens: Map<string, Set<string>>;
  nodes: Map<string, AccessNodeRow>;
}

// Only the screen catalog is cached (it changes only through a catalog sync). A user's grants are read on every
// request, so taking access away works on the very next request.
const TTL_MS = 60_000;
let generation = 0;
let ready: boolean | null = null;

/** Call after the screen catalog (or anything else cached here) changes. */
export function invalidateAccessCache() { generation++; }

/** Migration 20261228000000_screen_access applied? (cached once true). */
export async function screenAccessReady(db: Pick<PrismaService, '$queryRaw'>): Promise<boolean> {
  if (ready) return true;
  if (typeof (db as any)?.$queryRaw !== 'function') return false; // an in-memory stand-in without SQL (unit tests)
  const [r] = await db.$queryRaw<{ ok: boolean }[]>(Prisma.sql`SELECT to_regclass('"RoleAccess"') IS NOT NULL AND to_regclass('"UserAccessOverride"') IS NOT NULL AS ok`);
  ready = !!r?.ok;
  return ready;
}

let nodesCache: { at: number; gen: number; db: object; nodes: Map<string, AccessNodeRow> } | null = null;
export async function accessNodes(db: Pick<PrismaService, '$queryRaw'>): Promise<Map<string, AccessNodeRow>> {
  if (nodesCache && nodesCache.db === db && nodesCache.gen === generation && Date.now() - nodesCache.at < TTL_MS) return nodesCache.nodes;
  const rows = await db.$queryRaw<AccessNodeRow[]>(Prisma.sql`SELECT key, kind, "parentKey", title, href, actions FROM "AccessNode"`);
  const nodes = new Map(rows.map((r) => [r.key, { ...r, actions: r.actions ?? [] }]));
  nodesCache = { at: Date.now(), gen: generation, db, nodes };
  return nodes;
}

/** Role grants of the given (managed) roles merged: node key → actions. */
export async function roleGrantsOf(db: Pick<PrismaService, '$queryRaw'>, roleIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (!roleIds.length) return out;
  const rows = await db.$queryRaw<{ nodeKey: string; actions: string[] }[]>(Prisma.sql`SELECT "nodeKey", actions FROM "RoleAccess" WHERE "roleId" IN (${Prisma.join(roleIds)})`);
  for (const r of rows) {
    if (!out.has(r.nodeKey)) out.set(r.nodeKey, new Set());
    for (const a of r.actions ?? []) out.get(r.nodeKey)!.add(a);
  }
  return out;
}

/**
 * The user's effective access — the single source every guard and access endpoint reads:
 *   - the system role (Admin): its RolePermission grants (all of them), no screen filtering;
 *   - a role NOT managed by the screen matrix: its RolePermission grants, as before (rollout safety);
 *   - managed roles: screens from the matrix (Module → Sub-module → Screen gates, user overrides, deny wins) and the
 *     backend grants derived from them (screen-access.ts SCREEN_RULES).
 */
export async function userAccess(db: Db, userId: string): Promise<UserAccess> {
  const rows = await db.userRole.findMany({
    where: { userId },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  const roleIds = rows.map((ur) => ur.roleId);
  const admin = rows.some((ur) => ur.role.isSystem);
  const managedIds = new Set<string>();
  const isReady = await screenAccessReady(db);
  if (isReady && roleIds.length) {
    const m = await db.$queryRaw<{ roleId: string }[]>(Prisma.sql`SELECT "roleId" FROM "AccessRoleMode" WHERE managed AND "roleId" IN (${Prisma.join(roleIds)})`);
    for (const r of m) managedIds.add(r.roleId);
  }
  const permissions = new Set<string>();
  for (const ur of rows) {
    if (managedIds.has(ur.roleId) && !ur.role.isSystem) continue;
    for (const rp of ur.role.permissions) permissions.add(`${rp.permission.module}:${rp.permission.action}`);
  }
  const legacy = !admin && (!roleIds.length || rows.some((ur) => !ur.role.isSystem && !managedIds.has(ur.roleId)));
  let screens = new Map<string, Set<string>>();
  let nodes = new Map<string, AccessNodeRow>();
  if (isReady && managedIds.size && !admin) {
    nodes = await accessNodes(db);
    const grants = await roleGrantsOf(db, [...managedIds]);
    const overrides = await db.$queryRaw<Override[]>(Prisma.sql`SELECT "nodeKey", action, effect FROM "UserAccessOverride" WHERE "userId" = ${userId}`);
    screens = effectiveScreens(nodes, grants, overrides);
    for (const p of derivedPermissions(nodes, screens)) permissions.add(p);
  }
  return { permissions, roleIds, admin, legacy, screens, nodes };
}

/** The user's granted "module:action" permissions and role ids (see userAccess).
 *  For checks a route decorator cannot express (per-record rights, background jobs acting for a user). */
export async function userGrants(db: Db, userId: string): Promise<{ permissions: Set<string>; roleIds: string[] }> {
  const a = await userAccess(db, userId);
  return { permissions: a.permissions, roleIds: a.roleIds };
}
