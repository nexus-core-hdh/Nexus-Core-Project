// Create User → role assignment → permission enforcement, IN MEMORY (no database): the real
// UsersService, UsersController route metadata and RolesGuard, with an in-memory stand-in for the
// Prisma tables they read (User, Role, Permission, RolePermission, UserRole, Branch).
//   Run: node --test -r ts-node/register/transpile-only test/users/role-assignment.test.ts
import 'reflect-metadata';
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Reflector } from '@nestjs/core';
import { UsersService } from '../../src/modules/users/users.service';
import { UsersController } from '../../src/modules/users/users.controller';
import { RolesController } from '../../src/modules/roles/roles.controller';
import { RolesGuard } from '../../src/common/guards/roles.guard';

type Perm = { id: string; module: string; action: string };
const PERMS: Perm[] = [
  { id: 'p-users-create', module: 'users', action: 'create' },
  { id: 'p-users-update', module: 'users', action: 'update' },
  { id: 'p-users-delete', module: 'users', action: 'delete' },
  { id: 'p-roles-manage', module: 'roles', action: 'manage' },
  { id: 'p-fabric-create', module: 'fabric', action: 'create' },
];

/** In-memory tables + the slice of the Prisma API the services/guard call. */
function world() {
  const db = {
    users: [
      { id: 'admin', companyId: 'A', name: 'Admin', email: 'admin@a.test', branchId: null as string | null, department: null as string | null },
      { id: 'clerk', companyId: 'A', name: 'Clerk', email: 'clerk@a.test', branchId: null, department: null },
      { id: 'none', companyId: 'A', name: 'No Role', email: 'none@a.test', branchId: null, department: null },
    ],
    branches: [{ id: 'br-a', companyId: 'A', name: 'Main' }, { id: 'br-b', companyId: 'B', name: 'Other' }],
    roles: [
      { id: 'r-admin', name: 'Admin', isSystem: true },
      { id: 'r-hr', name: 'HR Clerk', isSystem: false },       // users:create + users:update, NOT roles:manage
      { id: 'r-cutter', name: 'Cutting Operator', isSystem: false },
    ],
    rolePermissions: [
      ...PERMS.map((p) => ({ roleId: 'r-admin', permissionId: p.id })),
      { roleId: 'r-hr', permissionId: 'p-users-create' },
      { roleId: 'r-hr', permissionId: 'p-users-update' },
      { roleId: 'r-cutter', permissionId: 'p-fabric-create' },
    ],
    userRoles: [
      { userId: 'admin', roleId: 'r-admin', assignedBy: null as string | null },
      { userId: 'clerk', roleId: 'r-hr', assignedBy: null as string | null },
    ],
  };
  const roleOf = (id: string) => db.roles.find((r) => r.id === id)!;
  const permOf = (id: string) => PERMS.find((p) => p.id === id)!;
  const withRoles = (u: any) => u && ({ ...u, userRoles: db.userRoles.filter((ur) => ur.userId === u.id).map((ur) => ({ ...ur, role: roleOf(ur.roleId) })) });
  const rolesHeldBy = (userId: string) => db.userRoles.filter((ur) => ur.userId === userId).map((ur) => ur.roleId);
  const grantsOf = (userId: string) => db.rolePermissions.filter((rp) => rolesHeldBy(userId).includes(rp.roleId));

  const prismaTables = {
    user: {
      findUnique: async ({ where }: any) => withRoles(db.users.find((u) => (where.id ? u.id === where.id : u.email === where.email)) ?? null),
      findUniqueOrThrow: async ({ where }: any) => { const u = db.users.find((x) => x.id === where.id); if (!u) throw new Error('not found'); return withRoles(u); },
      create: async ({ data }: any) => { const u = { id: `u-${db.users.length + 1}`, branchId: null, department: null, ...data }; db.users.push(u); return { id: u.id }; },
      update: async ({ where, data }: any) => { const u = db.users.find((x) => x.id === where.id)!; Object.assign(u, data); return withRoles(u); },
    },
    branch: { findFirst: async ({ where }: any) => db.branches.find((b) => b.id === where.id && b.companyId === where.companyId) ?? null },
    role: { findUnique: async ({ where }: any) => db.roles.find((r) => r.id === where.id) ?? null },
    userRole: {
      create: async ({ data }: any) => { db.userRoles.push({ assignedBy: null, ...data }); return data; },
      findFirst: async ({ where }: any) => db.userRoles.find((ur) => ur.userId === where.userId && (!where.role?.isSystem || roleOf(ur.roleId).isSystem)) ?? null,
      // RolesGuard: the user's roles with their permissions.
      findMany: async ({ where }: any) => db.userRoles.filter((ur) => ur.userId === where.userId).map((ur) => ({
        ...ur, role: { ...roleOf(ur.roleId), permissions: db.rolePermissions.filter((rp) => rp.roleId === ur.roleId).map((rp) => ({ ...rp, permission: permOf(rp.permissionId) })) },
      })),
    },
    rolePermission: {
      // canManageRoles: roles:manage held through any of the actor's roles.
      findFirst: async ({ where }: any) => grantsOf(where.role.userRoles.some.userId).find((rp) => {
        const p = permOf(rp.permissionId);
        return p.module === where.permission.module && p.action === where.permission.action;
      }) ?? null,
      // effectivePermissions
      findMany: async ({ where }: any) => grantsOf(where.role.userRoles.some.userId).map((rp) => ({ permission: permOf(rp.permissionId) })),
    },
    passwordResetToken: { updateMany: async () => ({ count: 0 }) },
  };
  // A transaction sees the same tables; if the callback throws, every write it made is rolled back.
  const prisma: any = {
    ...prismaTables,
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const snapshot = JSON.stringify(db);
      try { return await fn(prismaTables); } catch (e) { Object.assign(db, JSON.parse(snapshot)); throw e; }
    },
  };
  const audit: any = { record: async () => undefined, recordSafe: async () => undefined };
  return { db, prisma, svc: new UsersService(prisma, audit) };
}

const base = { name: 'New Person', email: 'new@a.test', password: 'Temp#12345', companyId: 'A' };
const status = (e: any) => e?.getStatus?.();

describe('Create User with the selected role', () => {
  test('the chosen role is saved with the user, in the same transaction, recording who assigned it', async () => {
    const { db, svc } = world();
    const res: any = await svc.create({ ...base, branchId: 'br-a', department: 'Cutting', roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' });
    const id = res.data.id;
    assert.deepEqual(db.userRoles.filter((ur) => ur.userId === id), [{ userId: id, roleId: 'r-cutter', assignedBy: 'admin' }]);
    assert.deepEqual(res.data.userRoles.map((ur: any) => ur.role.name), ['Cutting Operator'], 'the response carries the assigned role (Users list Role column)');
  });

  test('no default role is added: the only role is the one selected', async () => {
    const { db, svc } = world();
    const res: any = await svc.create({ ...base, roleId: 'r-hr' }, { id: 'admin', companyId: 'A' });
    assert.deepEqual(db.userRoles.filter((ur) => ur.userId === res.data.id).map((ur) => ur.roleId), ['r-hr']);
  });

  test('an unknown role is rejected and nothing is created', async () => {
    const { db, svc } = world();
    await assert.rejects(svc.create({ ...base, roleId: 'r-missing' }, { id: 'admin', companyId: 'A' }), (e) => status(e) === 400);
    assert.equal(db.users.some((u) => u.email === base.email), false);
  });

  test('a creator without roles:manage cannot grant a role — refused, no account left behind without its role', async () => {
    const { db, svc } = world();
    await assert.rejects(svc.create({ ...base, roleId: 'r-cutter' }, { id: 'clerk', companyId: 'A' }), (e) => status(e) === 403 && /roles:manage/.test((e as Error).message));
    assert.equal(db.users.some((u) => u.email === base.email), false);
    assert.equal(db.userRoles.length, 2);
  });

  test('a user cannot be created in another company or another company\'s branch', async () => {
    const { db, svc } = world();
    await assert.rejects(svc.create({ ...base, companyId: 'B', roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' }), (e) => status(e) === 403);
    await assert.rejects(svc.create({ ...base, branchId: 'br-b', roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' }), (e) => status(e) === 400);
    assert.equal(db.users.length, 3);
  });
});

describe('Editing a user keeps the assigned role', () => {
  test('PATCH /users/:id (name, department, branch) leaves the user\'s role untouched and returns it', async () => {
    const { db, svc } = world();
    const created: any = await svc.create({ ...base, roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' });
    const id = created.data.id;
    const res: any = await svc.update({ id: 'admin', companyId: 'A' }, id, { name: 'Renamed', department: 'Finishing', branchId: 'br-a' } as any);
    assert.equal(res.data.name, 'Renamed');
    assert.deepEqual(res.data.userRoles.map((ur: any) => ur.roleId), ['r-cutter']);
    assert.deepEqual(db.userRoles.filter((ur) => ur.userId === id), [{ userId: id, roleId: 'r-cutter', assignedBy: 'admin' }]);
  });

  test('the edit endpoint cannot change roles: its DTO has no roleId (roles change only via roles:manage routes)', () => {
    const { UpdateUserDto } = require('../../src/modules/users/dto/update-user.dto');
    const { getMetadataStorage } = require('class-validator');
    const props = new Set(getMetadataStorage().getTargetValidationMetadatas(UpdateUserDto, '', true, false).map((m: any) => m.propertyName));
    assert.equal(props.has('roleId'), false);
  });
});

describe('The role determines access — enforced by the backend (RolesGuard), not the UI', () => {
  const reflector = new Reflector();
  const call = async (prisma: any, controller: any, handler: string, method: string, user: any) => {
    const guard = new RolesGuard(reflector, prisma);
    const ctx: any = {
      getType: () => 'http',
      getHandler: () => controller.prototype[handler],
      getClass: () => controller,
      switchToHttp: () => ({ getRequest: () => ({ method, user }) }),
    };
    return guard.canActivate(ctx);
  };
  const userFor = (id: string) => ({ id, companyId: 'A', mustChangePassword: false });

  test('a newly created user gets exactly their role\'s permissions', async () => {
    const { prisma, svc } = world();
    const res: any = await svc.create({ ...base, roleId: 'r-hr' }, { id: 'admin', companyId: 'A' });
    const u = userFor(res.data.id);
    assert.equal(await call(prisma, UsersController, 'create', 'POST', u), true, 'HR Clerk holds users:create');
    await assert.rejects(call(prisma, UsersController, 'remove', 'DELETE', u), (e) => status(e) === 403, 'but not users:delete');
    await assert.rejects(call(prisma, UsersController, 'assignRole', 'POST', u), (e) => status(e) === 403, 'nor roles:manage');
    await assert.rejects(call(prisma, RolesController, 'create', 'POST', u), (e) => status(e) === 403, 'so cannot create roles');
  });

  test('a role without users:create cannot create users (unauthorized access answers 403)', async () => {
    const { prisma, svc } = world();
    const res: any = await svc.create({ ...base, roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' });
    await assert.rejects(call(prisma, UsersController, 'create', 'POST', userFor(res.data.id)), (e) => status(e) === 403 && /Insufficient permissions/.test((e as Error).message));
  });

  test('a user with no role at all is refused every protected route', async () => {
    const { prisma } = world();
    for (const [ctrl, h, m] of [[UsersController, 'create', 'POST'], [UsersController, 'update', 'PATCH'], [RolesController, 'updatePermissions', 'PUT']] as const) {
      await assert.rejects(call(prisma, ctrl, h, m, userFor('none')), (e) => status(e) === 403, `${h}`);
    }
  });

  test('the Full access role keeps every protected route (existing administrators unaffected)', async () => {
    const { prisma } = world();
    for (const [ctrl, h, m] of [[UsersController, 'create', 'POST'], [UsersController, 'remove', 'DELETE'], [UsersController, 'assignRole', 'POST'], [RolesController, 'create', 'POST'], [RolesController, 'updatePermissions', 'PUT']] as const) {
      assert.equal(await call(prisma, ctrl, h, m, userFor('admin')), true, `${h}`);
    }
  });

  test('a user who must change their password is refused until they do', async () => {
    const { prisma } = world();
    await assert.rejects(call(prisma, UsersController, 'create', 'POST', { ...userFor('admin'), mustChangePassword: true }), (e) => status(e) === 403);
  });

  test('changing a role\'s permissions changes what its users may do', async () => {
    const { db, prisma, svc } = world();
    const res: any = await svc.create({ ...base, roleId: 'r-cutter' }, { id: 'admin', companyId: 'A' });
    const u = userFor(res.data.id);
    await assert.rejects(call(prisma, UsersController, 'create', 'POST', u), (e) => status(e) === 403);
    db.rolePermissions.push({ roleId: 'r-cutter', permissionId: 'p-users-create' }); // Permissions tab grants users:create
    assert.equal(await call(prisma, UsersController, 'create', 'POST', u), true);
  });
});
