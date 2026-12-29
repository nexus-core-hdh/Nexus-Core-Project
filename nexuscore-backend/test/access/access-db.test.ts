// Users & Roles — screen-level access over the throwaway test database (user decisions 2026-12-28): catalog sync,
// Module → Sub-module → Screen gates, screens closed by default, per-user grant / deny (deny wins), legacy roles keep
// working, the system role keeps everything, backend grants derived from screens reach RolesGuard, and the checks
// the frontend's menu / page guard uses.
// Run: npm run test:access (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { AccessService } from '../../src/modules/access/access.service';
import { RolesGuard } from '../../src/common/guards/roles.guard';
import { LineTnaController } from '../../src/modules/legacy-erp/line-tna.controller';
import { userAccess, userGrants } from '../../src/common/security/user-permissions';
import { screenActions } from '../../src/common/security/screen-access';

let prisma: PrismaService;
let svc: AccessService;
let ADMIN: { id: string; companyId: string };
let OTHER_CO: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
const M = `Production ${RUN}`;
const MOD = `mod:${M}`, SUB = `sub:${M}/TNA`, MOD2 = `mod:Finance ${RUN}`;
const LINE = `production-tracking.line-tna`, GANTT = `production-tracking.line-gantt`, DAILY = `production-tracking.daily-${RUN}`, LEDGER = `finance-erp.ledger-${RUN}`;
let roleId: string, legacyRoleId: string, systemRoleId: string;
let clerk: string, legacyUser: string, adminUser: string;

const user = async (name: string, companyId = ADMIN.companyId) =>
  (await prisma.user.create({ data: { companyId, name, email: `${name.replace(/\W/g, '')}-${RUN}@test.invalid`, password: 'x' } })).id;
const give = async (userId: string, rid: string) => prisma.userRole.create({ data: { userId, roleId: rid } });
const can = async (userId: string, key: string) => (await svc.check(userId, [key]))[key];

/** RolesGuard on a real route (its @Permissions metadata) for this user. */
async function guard(userId: string, handler: keyof LineTnaController, method = 'PUT') {
  const g = new RolesGuard(new Reflector(), prisma);
  const ctx: any = {
    getType: () => 'http', getHandler: () => (LineTnaController.prototype as any)[handler], getClass: () => LineTnaController,
    switchToHttp: () => ({ getRequest: () => ({ method, user: { id: userId, mustChangePassword: false } }) }),
  };
  try { return await g.canActivate(ctx); } catch (e: any) { if (e?.status === 403) return false; throw e; }
}

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new AccessService(prisma, new AuditService(prisma));
  const co = await prisma.company.create({ data: { name: `Access Co ${RUN}` } });
  OTHER_CO = (await prisma.company.create({ data: { name: `Other Co ${RUN}` } })).id;
  adminUser = await user('access admin', co.id);
  ADMIN = { id: adminUser, companyId: co.id };
  systemRoleId = (await prisma.role.create({ data: { name: `System ${RUN}`, isSystem: true } })).id;
  await give(adminUser, systemRoleId);
  // A pre-existing (legacy) role with RolePermission grants, never touched by the matrix.
  const perm = await prisma.permission.upsert({ where: { module_action: { module: 'line-tna', action: 'update' } }, create: { module: 'line-tna', action: 'update' }, update: {}, select: { id: true } });
  const read = await prisma.permission.upsert({ where: { module_action: { module: 'line-tna', action: 'read' } }, create: { module: 'line-tna', action: 'read' }, update: {}, select: { id: true } });
  legacyRoleId = (await prisma.role.create({ data: { name: `Legacy ${RUN}`, permissions: { create: [{ permissionId: perm.id }, { permissionId: read.id }] } } })).id;
  clerk = await user('tna clerk');
  legacyUser = await user('legacy user');
  await give(legacyUser, legacyRoleId);
});
after(async () => { await prisma.$disconnect(); });

describe('Users & Roles: screen access (test database)', () => {
  test('1. catalog sync: Module → Sub-module → Screen; screen actions come from the screen (rule / kind)', async () => {
    const r = await svc.syncCatalog({ nodes: [
      { key: MOD, kind: 'module', title: M },
      { key: SUB, kind: 'submodule', parentKey: MOD, title: 'TNA' },
      { key: LINE, kind: 'screen', parentKey: SUB, title: 'Line-wise TNA', href: '/production-tracking/line-tna' },
      { key: GANTT, kind: 'screen', parentKey: SUB, title: 'Grand Gantt', href: '/production-tracking/line-gantt' },
      { key: DAILY, kind: 'screen', parentKey: MOD, title: 'Daily', href: `/production-tracking/daily-${RUN}` },
      { key: MOD2, kind: 'module', title: `Finance ${RUN}` },
      { key: LEDGER, kind: 'screen', parentKey: MOD2, title: 'Ledger', href: `/finance-erp/ledger-${RUN}` },
    ] }, ADMIN);
    const n = (k: string) => r.nodes.find((x: any) => x.key === k)!;
    assert.deepEqual(n(MOD).actions, ['access']);
    assert.deepEqual(n(LINE).actions, ['view', 'create', 'edit', 'delete', 'approve', 'unapprove', 'print', 'export', 'x:reallocate']);
    assert.deepEqual(n(GANTT).actions, ['view', 'print', 'export'], 'a report-like screen');
    assert.deepEqual(n(LEDGER).actions, screenActions('/finance-erp/ledger'));
    assert.deepEqual(n(LINE).backend, ['line-tna']);
    assert.equal(r.labels['x:reallocate'], 'Reallocate');
    await assert.rejects(svc.syncCatalog({ nodes: [{ key: 'x', kind: 'screen', title: 'Orphan', href: '/x' }] }, ADMIN), /has no module/);
  });

  test('2. a new role is managed and starts closed; ticking a module does not open its screens', async () => {
    const role = await svc.createRole({ name: `TNA Clerk ${RUN}`, description: 'Line-wise TNA only' }, ADMIN);
    roleId = role.id;
    assert.equal(role.managed, true);
    await give(clerk, roleId);
    let a = await userAccess(prisma, clerk);
    assert.deepEqual([a.admin, a.legacy, a.screens.size], [false, false, 0]);
    assert.equal(await can(clerk, LINE), false);
    await svc.saveRoleMatrix(roleId, { grants: { [MOD]: ['access'], [SUB]: ['access'] } }, ADMIN);
    assert.equal(await can(clerk, LINE), false, 'module + sub-module open, screen not ticked');
    await assert.rejects(svc.saveRoleMatrix(roleId, { grants: { [LINE]: ['edit'] } }, ADMIN), /tick View before its other actions/);
    await assert.rejects(svc.saveRoleMatrix(roleId, { grants: { [GANTT]: ['view', 'edit'] } }, ADMIN), /"edit" is not an action/);
    await assert.rejects(svc.saveRoleMatrix(roleId, { grants: { 'nope.screen': ['view'] } }, ADMIN), /not in the screen catalog/);
    await assert.rejects(svc.saveRoleMatrix(systemRoleId, { grants: {} }, ADMIN), /always has full access/);
    a = await userAccess(prisma, clerk);
    assert.equal(a.permissions.size, 0);
  });

  test('3. gates: a closed module or sub-module hides the screens under it; open gates + View show the screen', async () => {
    await svc.saveRoleMatrix(roleId, { grants: { [MOD]: ['access'], [LINE]: ['view', 'edit'], [DAILY]: ['view'] } }, ADMIN);
    assert.equal(await can(clerk, LINE), false, 'sub-module TNA closed');
    assert.equal(await can(clerk, DAILY), true, 'screen directly under the open module');
    await svc.saveRoleMatrix(roleId, { grants: { [SUB]: ['access'], [LINE]: ['view', 'edit'], [DAILY]: ['view'] } }, ADMIN);
    assert.equal(await can(clerk, LINE), false, 'module closed → everything under it closed');
    assert.equal(await can(clerk, DAILY), false);
    await svc.saveRoleMatrix(roleId, { grants: { [MOD]: ['access'], [SUB]: ['access'], [LINE]: ['view', 'edit'], [DAILY]: ['view'] } }, ADMIN);
    const a = await userAccess(prisma, clerk);
    assert.deepEqual([...a.screens.get(LINE)!].sort(), ['edit', 'view']);
    assert.equal(a.screens.has(GANTT), false);
    // Backend grants are derived from the screens: View → read, Edit → update. No approve.
    assert.deepEqual([...a.permissions].filter((p) => p.startsWith('line-tna:')).sort(), ['line-tna:read', 'line-tna:update', 'line-tna:view']);
    assert.equal(await guard(clerk, 'saveDrafts' as any), true, 'PUT allocations needs line-tna:update');
    assert.equal(await guard(clerk, 'approve' as any, 'POST'), false, 'approve needs line-tna:approve');
    assert.equal(a.permissions.has('line-tna:delete'), false);
  });

  test('4. user overrides: grant adds, deny removes — deny always wins, also on a gate', async () => {
    await svc.saveUserOverrides(clerk, { overrides: [{ nodeKey: LINE, action: 'approve', effect: 'grant' }, { nodeKey: LINE, action: 'edit', effect: 'deny' }] }, ADMIN);
    let a = await userAccess(prisma, clerk);
    assert.deepEqual([...a.screens.get(LINE)!].sort(), ['approve', 'view']);
    assert.equal(await guard(clerk, 'approve' as any, 'POST'), true);
    assert.equal(await guard(clerk, 'saveDrafts' as any), false, 'denied Edit takes line-tna:update away at once');
    await svc.saveUserOverrides(clerk, { overrides: [{ nodeKey: MOD, action: 'access', effect: 'deny' }] }, ADMIN);
    a = await userAccess(prisma, clerk);
    assert.equal(a.screens.size, 0, 'module denied for this user');
    const eff = await svc.effective(clerk, ADMIN);
    assert.equal(eff.screens.find((s: any) => s.key === LINE)!.closedBy, `${M}: denied for this user`);
    await assert.rejects(svc.saveUserOverrides(clerk, { overrides: [{ nodeKey: GANTT, action: 'edit', effect: 'grant' }] as any }, ADMIN), /not an action/);
    await svc.saveUserOverrides(clerk, { overrides: [] }, ADMIN);
    const e2 = await svc.effective(clerk, ADMIN);
    const line = e2.screens.find((s: any) => s.key === LINE)!;
    assert.deepEqual([line.closedBy, line.actions.view.allowed, line.actions.view.via], [null, true, [`TNA Clerk ${RUN}`]]);
    assert.equal(e2.screens.find((s: any) => s.key === GANTT)!.closedBy, 'View not given');
  });

  test('5. rollout: a legacy (unmanaged) role keeps its grants and the full menu; the system role keeps everything', async () => {
    const l = await userAccess(prisma, legacyUser);
    assert.deepEqual([l.admin, l.legacy], [false, true]);
    assert.ok(l.permissions.has('line-tna:update'));
    assert.equal(await can(legacyUser, LEDGER), true);
    assert.equal(await guard(legacyUser, 'saveDrafts' as any), true);
    const ad = await userAccess(prisma, adminUser);
    assert.deepEqual([ad.admin, ad.legacy], [true, false]);
    assert.equal(await can(adminUser, LEDGER), true);
    // Copying a role copies its matrix; the copy is managed.
    const copy = await svc.createRole({ name: `TNA Clerk copy ${RUN}`, copyFromRoleId: roleId }, ADMIN);
    assert.deepEqual((await svc.roleMatrix(copy.id)).grants, (await svc.roleMatrix(roleId)).grants);
    await assert.rejects(svc.createRole({ name: `x ${RUN}`, copyFromRoleId: systemRoleId }, ADMIN), /not copied/);
    // Managing the legacy role makes its old RolePermission grants stop counting.
    await svc.saveRoleMatrix(legacyRoleId, { grants: { [MOD]: ['access'], [DAILY]: ['view'] } }, ADMIN);
    const l2 = await userAccess(prisma, legacyUser);
    assert.deepEqual([l2.legacy, l2.permissions.has('line-tna:update'), await can(legacyUser, DAILY), await can(legacyUser, LINE)], [false, false, true, false]);
    assert.equal((await userGrants(prisma, legacyUser)).permissions.has('line-tna:update'), false);
  });

  test('6. users: own company only; roles assigned in one call; no locking yourself out; a role in use is not deleted', async () => {
    const outsider = await user('outsider', OTHER_CO);
    const list = await svc.users(ADMIN);
    assert.ok(list.some((u: any) => u.id === clerk));
    assert.equal(list.some((u: any) => u.id === outsider), false);
    await assert.rejects(svc.effective(outsider, ADMIN), /User not found/);
    await assert.rejects(svc.setUserRoles(adminUser, { roleIds: [roleId] }, ADMIN), /can't remove the system role from your own account/);
    const u = await svc.setUserRoles(clerk, { roleIds: [roleId, legacyRoleId] }, ADMIN);
    assert.deepEqual(u!.roles.map((r: any) => r.id).sort(), [roleId, legacyRoleId].sort());
    await assert.rejects(svc.deleteRole(roleId, ADMIN), /assigned to 1 user/);
    await assert.rejects(svc.deleteRole(systemRoleId, ADMIN), /cannot be deleted/);
    const logs = await prisma.auditLog.count({ where: { companyId: ADMIN.companyId, entityType: { in: ['RoleAccess', 'UserRole', 'UserAccessOverride', 'Role'] } } });
    assert.ok(logs >= 8, `every change is audited (${logs})`);
  });

  test('7. the frontend payload: screens with actions and every governed screen', async () => {
    const me = await svc.me(clerk);
    assert.deepEqual([me.admin, me.legacy], [false, false]);
    assert.ok(me.governed.includes('/production-tracking/line-tna'));
    assert.deepEqual([...me.screens[LINE]].sort(), ['edit', 'view']);
    const cov = await svc.coverage();
    assert.ok(cov.menuOnly.some((s: any) => s.key === LEDGER), 'a screen without a backend rule controls only menu + page');
  });
});
