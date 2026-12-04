// Company Working Days (Companies screen → Create / company details): default, validation (DTO + service),
// persistence in SystemSetting per company, independence between companies, the own-company PUT /company
// path and the platform-owner PUT /companies/:id/working-days path — through the REAL services on the
// throwaway test database. Run: npm run test:company
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { CompanyService } from '../../src/modules/company/company.service';
import { CompanyController } from '../../src/modules/company/company.controller';
import { CompaniesController } from '../../src/modules/company/companies.controller';
import { CompanyProvisioningService, PROVISIONING_PERMISSIONS } from '../../src/modules/company/company-provisioning.service';
import { CompanyCalendarService, WORKING_DAYS_KEY } from '../../src/modules/company/company-calendar.service';
import { CreateCompanyDto } from '../../src/modules/company/dto/create-company.dto';
import { UpdateCompanyDto } from '../../src/modules/company/dto/update-company.dto';
import { nexuscoreValidationPipe } from '../../src/common/pipes/validation.pipe';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';

let prisma: PrismaService;
let calendar: CompanyCalendarService;
let provisioning: CompanyProvisioningService;
let own: CompanyController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`.toLowerCase();

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  calendar = new CompanyCalendarService(prisma);
  provisioning = new CompanyProvisioningService(prisma, new AuditService(prisma), calendar);
  own = new CompanyController(new CompanyService(prisma, calendar));
});
after(async () => { await prisma.$disconnect(); });

async function actor(opts: { owner: boolean; actions?: ('create' | 'read')[] }) {
  const company = await prisma.company.create({ data: { name: `Co ${uniq('')}`, slug: uniq('co'), isPlatformOwner: opts.owner } });
  const branch = await prisma.branch.create({ data: { name: 'HQ', companyId: company.id } });
  const user = await prisma.user.create({ data: { companyId: company.id, branchId: branch.id, name: 'u', email: `${uniq('u')}@test.invalid`, password: 'x' } });
  if (opts.actions?.length) {
    const role = await prisma.role.create({ data: { name: uniq('role') } });
    for (const action of opts.actions) {
      const perm = await prisma.permission.upsert({ where: { module_action: { module: 'companies', action } }, create: { module: 'companies', action }, update: {} });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
    }
    await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  }
  return { id: user.id, companyId: company.id };
}
const rows = (companyId: string) => prisma.systemSetting.findMany({ where: { key: WORKING_DAYS_KEY, companyId } });
const pipe = (body: any, metatype: any) => nexuscoreValidationPipe.transform(body, { type: 'body', metatype });
const rejects400 = (p: Promise<unknown>, re: RegExp) =>
  assert.rejects(p, (e: any) => { assert.equal(e?.getStatus?.(), 400); assert.match(JSON.stringify(e.getResponse?.() ?? e.message), re); return true; });

describe('Company Working Days', () => {
  test('a company without a saved setting gets the default (Sunday off, Monday–Saturday) — never "every day"; an unreadable value too', async () => {
    const a = await actor({ owner: false });
    assert.deepEqual(await calendar.workingDays(a.companyId), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(((await own.getCompany(a.companyId)) as any).data.workingDays, [1, 2, 3, 4, 5, 6]);
    assert.equal((await rows(a.companyId)).length, 0, 'reading never writes');
    await prisma.systemSetting.create({ data: { key: WORKING_DAYS_KEY, companyId: a.companyId, value: 'not json' } });
    assert.deepEqual(await calendar.workingDays(a.companyId), [1, 2, 3, 4, 5, 6]);
  });

  test('the request body is validated: weekdays 0–6, at least one (Create and Edit)', async () => {
    for (const metatype of [UpdateCompanyDto, CreateCompanyDto]) {
      const base = metatype === CreateCompanyDto ? { name: 'Acme', slug: uniq('acme') } : {};
      await rejects400(pipe({ ...base, workingDays: [] }, metatype), /at least one day/);
      await rejects400(pipe({ ...base, workingDays: [7] }, metatype), /0 \(Sunday\) … 6 \(Saturday\)/);
      await rejects400(pipe({ ...base, workingDays: ['mon'] }, metatype), /0 \(Sunday\) … 6 \(Saturday\)/);
      await rejects400(pipe({ ...base, workingDays: 'weekdays' }, metatype), /list of weekdays/);
      assert.deepEqual((await pipe({ ...base, workingDays: [1, 3, 5] }, metatype)).workingDays, [1, 3, 5]);
    }
    await assert.rejects(calendar.setWorkingDays('any', []), /choose at least one day/);
  });

  test('Edit (own company, PUT /company): saved, restored on reopen exactly, a second save updates the same row; other fields untouched; zero days refused with nothing written', async () => {
    const a = await actor({ owner: false });
    const nameBefore = (await prisma.company.findUniqueOrThrow({ where: { id: a.companyId } })).name;
    const r: any = await own.updateCompany(a.companyId, Object.assign(new UpdateCompanyDto(), { workingDays: [5, 1, 3, 1] }));
    assert.deepEqual(r.data.workingDays, [1, 3, 5], 'sorted, duplicates dropped');
    assert.equal(r.data.name, nameBefore);
    assert.deepEqual(((await own.getCompany(a.companyId)) as any).data.workingDays, [1, 3, 5], 'reopened');
    await own.updateCompany(a.companyId, Object.assign(new UpdateCompanyDto(), { workingDays: [0, 6] }));
    assert.equal((await rows(a.companyId)).length, 1, 'one row per company');
    assert.deepEqual(await calendar.workingDays(a.companyId), [0, 6]);
    await own.updateCompany(a.companyId, Object.assign(new UpdateCompanyDto(), { name: 'Renamed' }));
    assert.deepEqual(await calendar.workingDays(a.companyId), [0, 6], 'saving other fields keeps the calendar');
    await assert.rejects(own.updateCompany(a.companyId, Object.assign(new UpdateCompanyDto(), { name: 'Nope', workingDays: [] })), /at least one day/);
    const after = await prisma.company.findUniqueOrThrow({ where: { id: a.companyId } });
    assert.equal(after.name, 'Renamed', 'a refused save writes nothing');
    assert.deepEqual(await calendar.workingDays(a.companyId), [0, 6]);
  });

  test('companies are independent: changing one company\'s days never changes another\'s', async () => {
    const [a, b] = [await actor({ owner: false }), await actor({ owner: false })];
    await calendar.setWorkingDays(a.companyId, [1, 2, 3, 4, 5]);
    await calendar.setWorkingDays(b.companyId, [0, 1, 2, 3, 4]);
    await calendar.setWorkingDays(a.companyId, [2]);
    assert.deepEqual(await calendar.workingDays(a.companyId), [2]);
    assert.deepEqual(await calendar.workingDays(b.companyId), [0, 1, 2, 3, 4]);
  });

  test('Create (platform owner): the chosen days are saved with the new company; none chosen = the default', async () => {
    const owner = await actor({ owner: true, actions: ['create', 'read'] });
    const chosen: any = await provisioning.create(owner, Object.assign(new CreateCompanyDto(), { name: 'Mon-Fri Co', slug: uniq('monfri'), workingDays: [1, 2, 3, 4, 5] }));
    assert.deepEqual(chosen.data.workingDays, [1, 2, 3, 4, 5]);
    assert.deepEqual((await rows(chosen.data.id)).map((r) => JSON.parse(r.value)), [{ days: [1, 2, 3, 4, 5] }]);
    const plain: any = await provisioning.create(owner, Object.assign(new CreateCompanyDto(), { name: 'Default Co', slug: uniq('default') }));
    assert.deepEqual(await calendar.workingDays(plain.data.id), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(((await provisioning.get(owner, plain.data.id)) as any).data.workingDays, [1, 2, 3, 4, 5, 6]);
  });

  test('another company\'s days (PUT /companies/:id/working-days): companies:create + platform owner only, validated, audited; nothing else changes', async () => {
    const reflector = new Reflector();
    const handler = (CompaniesController.prototype as any).setWorkingDays;
    assert.deepEqual(resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [handler, CompaniesController]), 'PUT'),
      { kind: 'permissions', permissions: [PROVISIONING_PERMISSIONS.create], source: 'explicit' });
    const owner = await actor({ owner: true, actions: ['create', 'read'] });
    const target = await actor({ owner: false });
    const outsider = await actor({ owner: false, actions: ['create', 'read'] });
    await assert.rejects(provisioning.setWorkingDays(outsider, target.companyId, [1]), (e: any) => e?.getStatus?.() === 403);
    await assert.rejects(provisioning.setWorkingDays(owner, target.companyId, []), /at least one day/);
    assert.equal((await rows(target.companyId)).length, 0);
    const r: any = await provisioning.setWorkingDays(owner, target.companyId, [1, 2, 3, 4]);
    assert.deepEqual(r.data.workingDays, [1, 2, 3, 4]);
    assert.deepEqual(await calendar.workingDays(target.companyId), [1, 2, 3, 4]);
    assert.deepEqual(await calendar.workingDays(owner.companyId), [1, 2, 3, 4, 5, 6], 'the owner\'s own calendar is untouched');
    const log = await prisma.auditLog.findFirst({ where: { entityType: 'Company', entityId: target.companyId, action: 'update' }, orderBy: { createdAt: 'desc' } });
    assert.ok(log, 'audited');
  });
});
