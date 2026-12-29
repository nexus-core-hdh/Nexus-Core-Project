// Users & Roles — the ERP-wide screen matrix (user decision 2026-12-28). See common/security/screen-access.ts for the
// rules (Module → Sub-module → Screen gates, screens default closed, deny wins) and user-permissions.ts for how a
// user's access is worked out. Tables: migration 20261228000000_screen_access.
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  ACTION_LABEL, GATE_ACTION, NodeKind, Override, SCREEN_RULES, derivedPermissions, effectiveScreens, extraActions, ruleFor, screenActions, screenKey,
} from '../../common/security/screen-access';
import { accessNodes, invalidateAccessCache, roleGrantsOf, screenAccessReady, userAccess } from '../../common/security/user-permissions';

const AUDIT_SCREEN = '/administration/users-roles';
const MAX_NODES = 5000;

export interface CatalogInput { key?: string; kind?: string; parentKey?: string | null; title?: string; href?: string | null; sortOrder?: number }
interface Actor { id: string; companyId: string }

const KINDS: NodeKind[] = ['module', 'submodule', 'screen'];
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async ready() {
    if (!(await screenAccessReady(this.prisma))) {
      throw new ServiceUnavailableException('Users & Roles isn\'t available yet: migration 20261228000000_screen_access is not applied. Ask an administrator to apply it.');
    }
  }

  /** Labels of every action a screen can carry (standard + screen-specific), for the matrix header and cells. */
  private actionLabels() {
    const labels: Record<string, string> = { ...ACTION_LABEL, [GATE_ACTION]: 'Access' };
    for (const r of SCREEN_RULES) for (const x of r.extras ?? []) labels[x.key] = x.label;
    return labels;
  }

  // ─────────────────────────────── the signed-in user ───────────────────────────────

  /** What the frontend needs to filter the menu, guard pages and show / hide buttons. */
  async me(userId: string) {
    const a = await userAccess(this.prisma, userId);
    const ready = await screenAccessReady(this.prisma);
    const nodes = ready && !a.admin && !a.legacy ? await accessNodes(this.prisma) : new Map();
    return {
      ready, admin: a.admin, legacy: a.legacy,
      screens: Object.fromEntries([...a.screens].map(([k, v]) => [k, [...v]])),
      // Every screen the matrix governs (href): a route matching one of these needs View on it.
      governed: [...nodes.values()].filter((n) => n.kind === 'screen' && n.href).map((n) => n.href as string),
    };
  }

  /** The frontend's resource-path check (permission-settings/check[-batch]): may the user open these screens? */
  async check(userId: string, paths: string[]): Promise<Record<string, boolean>> {
    const a = await userAccess(this.prisma, userId);
    const out: Record<string, boolean> = {};
    for (const p of paths ?? []) {
      if (typeof p !== 'string') continue;
      // Admin and users still on an unmanaged role see everything (as before). A managed user opens only the screens
      // the matrix gives them — a screen not in the catalog yet is closed (new screens start closed).
      out[p] = a.admin || a.legacy || a.screens.has(p) || a.screens.has(screenKey(p));
    }
    return out;
  }

  // ─────────────────────────────── catalog ───────────────────────────────

  /** Upserts the screen catalog from the live menu the administrator's browser built (Module → Sub-module → Screen). */
  async syncCatalog(input: { nodes?: CatalogInput[] }, actor: Actor) {
    await this.ready();
    if (!Array.isArray(input?.nodes) || !input.nodes.length) throw new BadRequestException('nodes must be a non-empty list');
    if (input.nodes.length > MAX_NODES) throw new BadRequestException(`At most ${MAX_NODES} menu nodes`);
    const clean = new Map<string, { key: string; kind: NodeKind; parentKey: string | null; title: string; href: string | null; sortOrder: number; actions: string[] }>();
    for (const [i, n] of input.nodes.entries()) {
      const key = text(n.key, 600);
      const kind = n.kind as NodeKind;
      const title = text(n.title, 200);
      if (!key || !KINDS.includes(kind) || !title) throw new BadRequestException(`Menu node ${i + 1} (${title || n.href || 'untitled'}): key, kind and title are required`);
      if (clean.has(key)) continue; // the same screen listed twice: the first place wins
      const href = kind === 'screen' ? text(n.href, 600) || null : null;
      if (kind === 'screen' && !href) throw new BadRequestException(`Menu node ${i + 1} (${title}): a screen needs its link`);
      clean.set(key, {
        key, kind, title, href, parentKey: text(n.parentKey, 600) || null,
        sortOrder: Number.isInteger(n.sortOrder) ? Number(n.sortOrder) : i,
        actions: kind === 'screen' ? screenActions(href) : [GATE_ACTION],
      });
    }
    for (const n of clean.values()) {
      if (n.parentKey && !clean.has(n.parentKey)) throw new BadRequestException(`Menu node ${n.title}: its parent is not in the list`);
      if (n.kind === 'screen' && !n.parentKey) throw new BadRequestException(`Screen ${n.title} has no module`);
    }
    await this.prisma.$transaction(async (tx) => {
      for (const n of clean.values()) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "AccessNode" (key, kind, "parentKey", title, href, "sortOrder", actions, "seenAt")
          VALUES (${n.key}, ${n.kind}, ${n.parentKey}, ${n.title}, ${n.href}, ${n.sortOrder}, ${n.actions}::text[], now())
          ON CONFLICT (key) DO UPDATE SET kind = EXCLUDED.kind, "parentKey" = EXCLUDED."parentKey", title = EXCLUDED.title, href = EXCLUDED.href,
            "sortOrder" = EXCLUDED."sortOrder", actions = EXCLUDED.actions, "seenAt" = now()`);
      }
    }, { timeout: 60_000 });
    invalidateAccessCache();
    return this.catalog([...clean.keys()]);
  }

  /** Catalog nodes (all, or the given keys) with the labels of their actions. */
  async catalog(keys?: string[]) {
    await this.ready();
    const nodes = [...(await accessNodes(this.prisma)).values()].filter((n) => !keys || keys.includes(n.key));
    return {
      nodes: nodes.map((n) => ({
        ...n,
        // Screens without a backend rule only control the menu and the page (the coverage view lists them).
        backend: n.kind === 'screen' ? (ruleFor(n.href)?.modules ?? []) : [],
      })),
      labels: this.actionLabels(),
    };
  }

  // ─────────────────────────────── roles ───────────────────────────────

  async roles() {
    await this.ready();
    const rows = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT r.id, r.name, r.description, r."isSystem", COALESCE(m.managed, false) AS managed, r."createdAt",
        (SELECT count(*)::int FROM "UserRole" ur WHERE ur."roleId" = r.id) AS users,
        (SELECT count(*)::int FROM "RoleAccess" ra WHERE ra."roleId" = r.id AND array_length(ra.actions, 1) > 0) AS grants,
        (SELECT count(*)::int FROM "RolePermission" rp WHERE rp."roleId" = r.id) AS "legacyPermissions"
      FROM "Role" r LEFT JOIN "AccessRoleMode" m ON m."roleId" = r.id
      ORDER BY r."isSystem" DESC, r.name`);
    return rows;
  }

  async createRole(body: { name?: string; description?: string | null; copyFromRoleId?: string | null }, actor: Actor) {
    await this.ready();
    const name = text(body?.name, 100);
    if (!name) throw new BadRequestException('Enter the role name');
    const description = text(body?.description, 500) || null;
    if (await this.prisma.role.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } })) throw new ConflictException(`A role named ${name} already exists`);
    const from = body?.copyFromRoleId ? await this.prisma.role.findUnique({ where: { id: String(body.copyFromRoleId) } }) : null;
    if (body?.copyFromRoleId && !from) throw new NotFoundException('The role to copy was not found');
    if (from?.isSystem) throw new BadRequestException('The system role has full access and is not copied — start from an empty role or copy another one.');
    const role = await this.prisma.$transaction(async (tx) => {
      const r = await tx.role.create({ data: { name, description } });
      await tx.$executeRaw(Prisma.sql`INSERT INTO "AccessRoleMode" ("roleId", managed, "updatedBy") VALUES (${r.id}, true, ${actor.id})`);
      if (from) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "RoleAccess" ("roleId", "nodeKey", actions, "updatedBy")
          SELECT ${r.id}, "nodeKey", actions, ${actor.id} FROM "RoleAccess" WHERE "roleId" = ${from.id}`);
      }
      return r;
    });
    invalidateAccessCache();
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'Role', entityId: role.id, action: 'create', documentNo: name, after: { name, description, copiedFrom: from?.name ?? null } });
    return (await this.roles()).find((r) => r.id === role.id);
  }

  async updateRole(id: string, body: { name?: string; description?: string | null }, actor: Actor) {
    const role = await this.roleOr404(id);
    const name = body?.name !== undefined ? text(body.name, 100) : role.name;
    if (!name) throw new BadRequestException('Enter the role name');
    if (name.toLowerCase() !== role.name.toLowerCase() && await this.prisma.role.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, id: { not: id } } })) {
      throw new ConflictException(`A role named ${name} already exists`);
    }
    const description = body?.description !== undefined ? text(body.description, 500) || null : role.description;
    await this.prisma.role.update({ where: { id }, data: { name, description } });
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'Role', entityId: id, action: 'update', documentNo: name, before: { name: role.name, description: role.description }, after: { name, description } });
    return (await this.roles()).find((r) => r.id === id);
  }

  async deleteRole(id: string, actor: Actor) {
    const role = await this.roleOr404(id);
    if (role.isSystem) throw new ConflictException('The system role cannot be deleted');
    const users = await this.prisma.userRole.count({ where: { roleId: id } });
    if (users > 0) throw new ConflictException(`${role.name} is assigned to ${users} user${users === 1 ? '' : 's'} — take it off them first.`);
    await this.prisma.role.delete({ where: { id } });
    invalidateAccessCache();
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'Role', entityId: id, action: 'delete', documentNo: role.name, before: { name: role.name } });
    return { message: 'Role deleted' };
  }

  private async roleOr404(id: string) {
    await this.ready();
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  /** The role's grants: node key → actions (module / sub-module: ["access"]; screen: its actions). */
  async roleMatrix(id: string) {
    const role = await this.roleOr404(id);
    const rows = await this.prisma.$queryRaw<{ nodeKey: string; actions: string[] }[]>(Prisma.sql`SELECT "nodeKey", actions FROM "RoleAccess" WHERE "roleId" = ${id}`);
    const [mode] = await this.prisma.$queryRaw<{ managed: boolean }[]>(Prisma.sql`SELECT managed FROM "AccessRoleMode" WHERE "roleId" = ${id}`);
    return {
      role: { id: role.id, name: role.name, isSystem: role.isSystem, managed: !!mode?.managed },
      grants: Object.fromEntries(rows.filter((r) => r.actions?.length).map((r) => [r.nodeKey, r.actions])),
    };
  }

  /** Replaces the role's whole matrix. Saving makes the role managed by it (its old RolePermission grants stop counting). */
  async saveRoleMatrix(id: string, body: { grants?: Record<string, string[]> }, actor: Actor) {
    const role = await this.roleOr404(id);
    if (role.isSystem) throw new ConflictException('The system role always has full access — its matrix is not edited.');
    if (!body?.grants || typeof body.grants !== 'object' || Array.isArray(body.grants)) throw new BadRequestException('grants must be an object of node → actions');
    const nodes = await accessNodes(this.prisma);
    const clean: { key: string; actions: string[] }[] = [];
    for (const [key, raw] of Object.entries(body.grants)) {
      if (!Array.isArray(raw)) throw new BadRequestException(`${key}: actions must be a list`);
      const node = nodes.get(key);
      if (!node) throw new BadRequestException(`${key} is not in the screen catalog — reopen Users & Roles so the menu is synced, then save again.`);
      const acts = [...new Set(raw.map(String))];
      for (const a of acts) if (!node.actions.includes(a)) throw new BadRequestException(`${node.title}: "${a}" is not an action of this ${node.kind}`);
      // A screen action without View gives nothing: keep only meaningful rows.
      if (node.kind === 'screen' && acts.length && !acts.includes('view')) throw new BadRequestException(`${node.title}: tick View before its other actions`);
      if (acts.length) clean.push({ key, actions: acts.sort() });
    }
    const before = await this.roleMatrix(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`DELETE FROM "RoleAccess" WHERE "roleId" = ${id}`);
      for (const c of clean) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "RoleAccess" ("roleId", "nodeKey", actions, "updatedBy") VALUES (${id}, ${c.key}, ${c.actions}::text[], ${actor.id})`);
      }
      await tx.$executeRaw(Prisma.sql`INSERT INTO "AccessRoleMode" ("roleId", managed, "updatedBy") VALUES (${id}, true, ${actor.id})
        ON CONFLICT ("roleId") DO UPDATE SET managed = true, "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`);
    }, { timeout: 60_000 });
    invalidateAccessCache();
    const after = Object.fromEntries(clean.map((c) => [c.key, c.actions]));
    const changed = [...new Set([...Object.keys(before.grants), ...Object.keys(after)])]
      .filter((k) => JSON.stringify([...(before.grants[k] ?? [])].sort()) !== JSON.stringify(after[k] ?? []))
      .map((k) => ({ node: nodes.get(k)?.title ?? k, before: before.grants[k] ?? [], after: after[k] ?? [] }));
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'RoleAccess', entityId: id, action: 'matrix-save', documentNo: role.name,
      before: { managed: before.role.managed }, after: { managed: true, changed } });
    return this.roleMatrix(id);
  }

  // ─────────────────────────────── users ───────────────────────────────

  async users(actor: Actor) {
    await this.ready();
    const users = await this.prisma.user.findMany({
      where: { companyId: actor.companyId },
      select: { id: true, name: true, email: true, isActive: true, department: true, branch: { select: { name: true } }, userRoles: { select: { roleId: true, role: { select: { name: true, isSystem: true } } } } },
      orderBy: { name: 'asc' },
    });
    const overrides = await this.prisma.$queryRaw<{ userId: string; n: number }[]>(Prisma.sql`SELECT "userId", count(*)::int AS n FROM "UserAccessOverride" GROUP BY "userId"`);
    const byUser = new Map(overrides.map((o) => [o.userId, o.n]));
    return users.map((u) => ({
      id: u.id, name: u.name, email: u.email, isActive: u.isActive, department: u.department, branch: u.branch?.name ?? null,
      roles: u.userRoles.map((r) => ({ id: r.roleId, name: r.role.name, isSystem: r.role.isSystem })), overrides: byUser.get(u.id) ?? 0,
    }));
  }

  private async userOr404(userId: string, actor: Actor) {
    await this.ready();
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, companyId: true } });
    if (!user || user.companyId !== actor.companyId) throw new NotFoundException('User not found');
    return user;
  }

  async setUserRoles(userId: string, body: { roleIds?: string[] }, actor: Actor) {
    const user = await this.userOr404(userId, actor);
    if (!Array.isArray(body?.roleIds)) throw new BadRequestException('roleIds must be a list');
    const roleIds = [...new Set(body.roleIds.map(String))];
    const roles = await this.prisma.role.findMany({ where: { id: { in: roleIds } } });
    if (roles.length !== roleIds.length) throw new BadRequestException('Some of these roles no longer exist');
    const current = await this.prisma.userRole.findMany({ where: { userId }, include: { role: true } });
    // Never lock yourself out: you can't take the system role off your own account.
    if (userId === actor.id && current.some((c) => c.role.isSystem) && !roles.some((r) => r.isSystem)) {
      throw new ForbiddenException('You can\'t remove the system role from your own account — another administrator has to do that.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId, roleId: { notIn: roleIds } } });
      for (const id of roleIds) {
        await tx.userRole.upsert({ where: { userId_roleId: { userId, roleId: id } }, create: { userId, roleId: id, assignedBy: actor.id }, update: {} });
      }
    });
    invalidateAccessCache();
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'UserRole', entityId: userId, action: 'roles-set', documentNo: user.name,
      before: { roles: current.map((c) => c.role.name) }, after: { roles: roles.map((r) => r.name) } });
    return (await this.users(actor)).find((u) => u.id === userId);
  }

  async userOverrides(userId: string, actor: Actor) {
    await this.userOr404(userId, actor);
    return this.prisma.$queryRaw<Override[]>(Prisma.sql`SELECT "nodeKey", action, effect FROM "UserAccessOverride" WHERE "userId" = ${userId} ORDER BY "nodeKey", action`);
  }

  async saveUserOverrides(userId: string, body: { overrides?: Override[] }, actor: Actor) {
    const user = await this.userOr404(userId, actor);
    if (!Array.isArray(body?.overrides)) throw new BadRequestException('overrides must be a list');
    if (body.overrides.length > 2000) throw new BadRequestException('At most 2,000 overrides per user');
    const nodes = await accessNodes(this.prisma);
    const seen = new Set<string>();
    const clean: Override[] = [];
    for (const o of body.overrides) {
      const node = nodes.get(String(o?.nodeKey));
      if (!node) throw new BadRequestException(`${o?.nodeKey} is not in the screen catalog`);
      if (!node.actions.includes(String(o.action))) throw new BadRequestException(`${node.title}: "${o.action}" is not an action of this ${node.kind}`);
      if (o.effect !== 'grant' && o.effect !== 'deny') throw new BadRequestException(`${node.title}: effect must be grant or deny`);
      const k = `${node.key}|${o.action}`;
      if (seen.has(k)) throw new BadRequestException(`${node.title}: ${o.action} is listed twice`);
      seen.add(k);
      clean.push({ nodeKey: node.key, action: String(o.action), effect: o.effect });
    }
    const before = await this.userOverrides(userId, actor);
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`DELETE FROM "UserAccessOverride" WHERE "userId" = ${userId}`);
      for (const o of clean) {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "UserAccessOverride" ("userId", "nodeKey", action, effect, "createdBy") VALUES (${userId}, ${o.nodeKey}, ${o.action}, ${o.effect}, ${actor.id})`);
      }
    });
    invalidateAccessCache();
    const label = (o: Override) => `${o.effect} ${nodes.get(o.nodeKey)?.title ?? o.nodeKey} · ${o.action}`;
    await this.audit.recordSafe({ userId: actor.id, companyId: actor.companyId, screenKey: AUDIT_SCREEN, entityType: 'UserAccessOverride', entityId: userId, action: 'overrides-save', documentNo: user.name,
      before: { overrides: before.map(label) }, after: { overrides: clean.map(label) } });
    return this.userOverrides(userId, actor);
  }

  /** Effective access of one user, with the reason for every action: which role, an override, or a closed gate. */
  async effective(userId: string, actor: Actor) {
    const user = await this.userOr404(userId, actor);
    const a = await userAccess(this.prisma, userId);
    const nodes = await accessNodes(this.prisma);
    const roles = await this.prisma.userRole.findMany({ where: { userId }, include: { role: true } });
    const modes = roles.length
      ? await this.prisma.$queryRaw<{ roleId: string }[]>(Prisma.sql`SELECT "roleId" FROM "AccessRoleMode" WHERE managed AND "roleId" IN (${Prisma.join(roles.map((r) => r.roleId))})`)
      : [];
    const managed = new Set(modes.map((m) => m.roleId));
    const perRole = new Map<string, Map<string, Set<string>>>();
    for (const r of roles) if (managed.has(r.roleId) && !r.role.isSystem) perRole.set(r.role.name, await roleGrantsOf(this.prisma, [r.roleId]));
    const overrides = await this.userOverrides(userId, actor);
    const merged = await roleGrantsOf(this.prisma, roles.filter((r) => managed.has(r.roleId) && !r.role.isSystem).map((r) => r.roleId));
    const screens = effectiveScreens(nodes, merged, overrides);
    const via = (key: string, action: string) => {
      const out: string[] = [];
      for (const [name, g] of perRole) if (g.get(key)?.has(action)) out.push(name);
      const o = overrides.find((x) => x.nodeKey === key && x.action === action);
      if (o?.effect === 'grant') out.push('user grant');
      return { via: out, denied: o?.effect === 'deny' };
    };
    const gateReason = (key: string | null): string | null => {
      let k = key; let guard = 0;
      while (k && guard++ < 10) {
        const n = nodes.get(k);
        if (!n) return 'not in the catalog';
        const v = via(k, GATE_ACTION);
        if (v.denied) return `${n.title}: denied for this user`;
        if (!v.via.length) return `${n.title} is closed`;
        k = n.parentKey;
      }
      return null;
    };
    const rows = [...nodes.values()].filter((n) => n.kind === 'screen').map((n) => {
      const open = screens.get(n.key);
      return {
        key: n.key, title: n.title, href: n.href, parentKey: n.parentKey,
        closedBy: open ? null : gateReason(n.parentKey) ?? (via(n.key, 'view').denied ? 'View denied for this user' : 'View not given'),
        actions: Object.fromEntries(n.actions.map((act) => [act, { allowed: !!open?.has(act), ...via(n.key, act) }])),
      };
    });
    return {
      user: { id: user.id, name: user.name },
      admin: a.admin, legacy: a.legacy,
      roles: roles.map((r) => ({ id: r.roleId, name: r.role.name, isSystem: r.role.isSystem, managed: managed.has(r.roleId) })),
      screens: rows,
      backendPermissions: [...(a.admin || a.legacy ? a.permissions : derivedPermissions(nodes, screens))].sort(),
      labels: this.actionLabels(),
    };
  }

  /** Which catalog screens reach the backend (a rule) and which only control the menu and the page. */
  async coverage() {
    await this.ready();
    const nodes = [...(await accessNodes(this.prisma)).values()].filter((n) => n.kind === 'screen');
    const bound = nodes.filter((n) => (ruleFor(n.href)?.modules.length ?? 0) > 0);
    const catalog = await this.prisma.permission.findMany({ select: { module: true }, distinct: ['module'] });
    const used = new Set(SCREEN_RULES.flatMap((r) => r.modules));
    return {
      screens: nodes.length, bound: bound.length,
      menuOnly: nodes.filter((n) => !bound.includes(n)).map((n) => ({ key: n.key, title: n.title, href: n.href })),
      backendModulesWithoutScreen: catalog.map((c) => c.module).filter((m) => !used.has(m)).sort(),
      extras: Object.fromEntries(nodes.filter((n) => extraActions(n.href).length).map((n) => [n.key, extraActions(n.href).map((x) => x.label)])),
    };
  }
}
