// PLM Templates — saved templates are listed for their company, and only their company (2026-11-28: saved
// templates "not appearing"). The REAL PlmDefinitionsService + PlmDefinitionsController on the throwaway test
// database. PlmTemplate has no companyId — only a nullable branchId and createdBy — so a template is the
// company's when its branch is one of the company's branches, or it has no branch and a company user saved it.
// Run: npm run test:plm-templates (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmDefinitionsController } from '../../src/modules/plm/plm-definitions.controller';

let prisma: PrismaService;
let svc: PlmDefinitionsService;
let ctrl: PlmDefinitionsController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
type U = { id: string; companyId: string; branchId: string | null };
let A: { branch: string; branch2: string; user: U; user2: U; branchless: U };
let B: { branch: string; user: U };

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  svc = new PlmDefinitionsService(prisma);
  ctrl = new PlmDefinitionsController(svc);
  const company = async (name: string) => (await prisma.company.create({ data: { name: uniq(name) } })).id;
  const branch = async (companyId: string) => (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
  const user = async (companyId: string, branchId: string | null): Promise<U> => {
    const u = await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } });
    return { id: u.id, companyId, branchId };
  };
  const ca = await company('Tpl A');
  const cb = await company('Tpl B');
  const [ba, ba2, bb] = [await branch(ca), await branch(ca), await branch(cb)];
  A = { branch: ba, branch2: ba2, user: await user(ca, ba), user2: await user(ca, ba2), branchless: await user(ca, null) };
  B = { branch: bb, user: await user(cb, bb) };
});
after(async () => { await prisma.$disconnect(); });

/** Saved the way the PLM Templates screen saves it (POST through the controller as `u`). */
const save = (u: U, extra: any = {}) => ctrl.createTemplate({ code: uniq('T'), name: uniq('Template'), type: 'style-card', structure: {}, ...extra }, u) as Promise<any>;
const codes = async (u: U, branchId?: string) => ((await ctrl.listTemplates(u, branchId)) as any[]).map((t) => t.code);

describe('PLM Templates: saved templates are listed for their own company', () => {
  test('a saved template appears in the list right after saving, and again on reopening (a fresh list call); no duplicates', async () => {
    const t = await save(A.user);
    assert.ok((await codes(A.user)).includes(t.code));
    const again = await codes(A.user);
    assert.equal(again.filter((c) => c === t.code).length, 1);
    assert.equal(t.branchId, A.branch, 'saved on the signed-in user\'s branch (server-side)');
  });

  test('a template saved by a user WITHOUT a branch is listed for the company (it used to be invisible to every branch user)', async () => {
    const t = await save(A.branchless);
    assert.equal(t.branchId, null);
    assert.ok((await codes(A.user)).includes(t.code), 'visible to a branch user of the same company');
    assert.ok((await codes(A.branchless)).includes(t.code), 'and to its own branchless creator');
    assert.ok(!(await codes(B.user)).includes(t.code), 'never to another company');
  });

  test('another company\'s templates are never listed — also not for a branchless user (who used to see every company\'s)', async () => {
    const theirs = await save(B.user);
    const ours = await save(A.user);
    assert.ok(!(await codes(A.user)).includes(theirs.code));
    assert.ok(!(await codes(A.branchless)).includes(theirs.code));
    assert.ok((await codes(A.branchless)).includes(ours.code), 'a branchless user sees their company\'s templates');
    assert.ok(!(await codes(B.user)).includes(ours.code));
  });

  test('the existing branch rule is kept: a branch user sees their branch\'s templates, not another branch\'s of the same company', async () => {
    const mine = await save(A.user);
    const otherBranch = await save(A.user2);
    const list = await codes(A.user);
    assert.ok(list.includes(mine.code));
    assert.ok(!list.includes(otherBranch.code));
    assert.ok((await codes(A.user, A.branch2)).includes(otherBranch.code), 'a requested branch of the own company is allowed');
  });

  test('asking for another company\'s branch is refused', async () => {
    await assert.rejects(ctrl.listTemplates(A.user, B.branch), /not one of your company's branches/);
  });

  test('the browser cannot place a template on another company\'s branch (create ignores a sent branchId; update keeps the branch)', async () => {
    const t = await save(A.user, { branchId: B.branch });
    assert.equal(t.branchId, A.branch);
    const updated: any = await ctrl.updateTemplate(t.id, { name: 'Renamed', branchId: B.branch }, A.user);
    assert.deepEqual([updated.name, updated.branchId], ['Renamed', A.branch]);
    assert.ok(!(await codes(B.user)).includes(t.code));
  });

  test('editing and reopening preserve the template (header and lines); it stays listed', async () => {
    const t = await save(A.user, { description: 'Before' });
    await ctrl.updateTemplate(t.id, { name: 'After edit', description: 'After' }, A.user);
    await ctrl.upsertTemplateDetailLines(t.id, [{ previousOrderNo: null, sampleTypeId: null, activityTypeId: null, mandatory: true, selectSampleType: false, duration: 3, resourceEmployeeId: null, quantity: null, explanation: 'Cut', specialCode: null, inUse: true }], A.user);
    const reopened: any = await ctrl.getTemplate(t.id, A.user);
    assert.deepEqual([reopened.name, reopened.description, reopened.lines.length, reopened.lines[0].explanation], ['After edit', 'After', 1, 'Cut']);
    assert.ok((await codes(A.user)).includes(t.code));
  });

  test('another company\'s template cannot be opened, changed, duplicated or deleted (404, nothing changes)', async () => {
    const theirs = await save(B.user, { description: 'theirs' });
    for (const call of [
      () => ctrl.getTemplate(theirs.id, A.user),
      () => ctrl.updateTemplate(theirs.id, { name: 'hijack' }, A.user),
      () => ctrl.duplicateTemplate(theirs.id, A.user),
      () => ctrl.upsertTemplateDetailLines(theirs.id, [], A.user),
      () => ctrl.deleteTemplate(theirs.id, A.user),
    ]) await assert.rejects(call(), /PlmTemplate not found/);
    const still = await prisma.plmTemplate.findUnique({ where: { id: theirs.id } });
    assert.deepEqual([still?.name, still?.description], [theirs.name, 'theirs']);
  });

  test('inactive templates stay out of the list (unchanged rule); duplicate stays in the company', async () => {
    const t = await save(A.user);
    const copy: any = await ctrl.duplicateTemplate(t.id, A.user);
    assert.equal(copy.branchId, A.branch);
    await ctrl.updateTemplate(t.id, { isActive: false }, A.user);
    const list = await codes(A.user);
    assert.ok(!list.includes(t.code));
    assert.ok(list.includes(copy.code) || copy.code === null);
  });
});
