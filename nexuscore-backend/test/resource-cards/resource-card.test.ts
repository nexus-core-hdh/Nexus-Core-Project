// Resource Cards (MA_Resource — the legacy resource master) and their use in PLM Templates and the Sampling Flow,
// through the REAL controllers/services on the throwaway test database. The staged migration
// 20261202000000_plm_resource_card_link (PlmTemplateLine / SampleFlowTask "resourceId") is applied there by
// prepare-test-db. Run: npm run test:resource-cards
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ResourceCardService } from '../../src/modules/legacy-erp/resource-card.service';
import { ResourceCardController } from '../../src/modules/legacy-erp/resource-card.controller';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmDefinitionsController } from '../../src/modules/plm/plm-definitions.controller';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { ALL_DAYS } from '../../src/modules/plm/working-days';
import { SampleFlowController } from '../../src/modules/plm/sample-flow.controller';
import { plmResourceLinkReady, resetPlmResourceLinkCache } from '../../src/modules/plm/plm-resource-link';

let prisma: PrismaService;
let rc: ResourceCardController;
let tplCtrl: PlmDefinitionsController;
let flowCtrl: SampleFlowController;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 25);
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const rowsOf = (r: any) => (Array.isArray(r) ? r : r.rows);
// Company A's (legacy 1) and company B's masters.
let m: { dep: number; emp: number; emp2: number; veh: number; wp: number; depB: number; empB: number; setEmp: number; setAll: number; setMachine: number; itemEmp1: number; itemEmp2: number; itemAll: number; itemMachine: number };
let plmUser: { id: string; companyId: string; branchId: string };

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace', 'MD_Department', 'HR_Employee', 'IM_Vehicle', 'MA_Resource', 'MA_ResourceAttributeSet', 'MA_ResourceAttributeSetItem', 'MA_ResourceAttribute']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B')}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB')}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  // These fixtures check resources with the calendar-day dates (every day working).
  for (const co of [coA, coB]) await new CompanyCalendarService(prisma).setWorkingDays(co.id, [...ALL_DAYS]);
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };
  const dep = (cid: number, name: string) => one(Prisma.sql`INSERT INTO "MD_Department" ("CompanyId", "DepartmentCode", "DepartmentName", "InUse", "IsDeleted", "UUID") VALUES (${cid}, ${uniq('D')}, ${name}, 1, 0, gen_random_uuid()) RETURNING "RecId"::int AS id`);
  const emp = (cid: number, name: string) => one(Prisma.sql`INSERT INTO "HR_Employee" ("CompanyId", "EmployeeCode", "EmployeeName", "IsDeleted", "UUID") VALUES (${cid}, ${uniq('E')}, ${name}, 0, gen_random_uuid()) RETURNING "RecId"::int AS id`);
  const set = (rt: number | null, name: string) => one(Prisma.sql`INSERT INTO "MA_ResourceAttributeSet" ("CompanyId", "AttributeCode", "AttributeName", "ResourceType", "InUse", "IsDeleted", "UUID") VALUES (1, ${uniq('AS')}, ${name}, ${rt}, 1, 0, gen_random_uuid()) RETURNING "RecId"::int AS id`);
  const item = (s: number, name: string) => one(Prisma.sql`INSERT INTO "MA_ResourceAttributeSetItem" ("AttributeSetId", "AttributeItemCode", "AttributeItemName", "InUse", "IsDeleted", "UUID") VALUES (${s}, ${uniq('AI')}, ${name}, 1, 0, gen_random_uuid()) RETURNING "RecId"::int AS id`);
  const setEmp = await set(1, 'Skill level'); const setAll = await set(null, 'Shift'); const setMachine = await set(3, 'Needle type');
  m = {
    dep: await dep(1, 'Commercial'), emp: await emp(1, 'Ans Munir'), emp2: await emp(1, 'Asim Ali'),
    veh: await one(Prisma.sql`INSERT INTO "IM_Vehicle" ("CompanyId", "VehicleCode", "VehicleName", "InUse", "IsDeleted", "UUID") VALUES (1, ${uniq('V')}, 'Van', 1, 0, gen_random_uuid()) RETURNING "RecId"::int AS id`),
    wp: 1, depB: await dep(bId, 'Other company dept'), empB: await emp(bId, 'Other company employee'),
    setEmp, setAll, setMachine, itemEmp1: await item(setEmp, 'Senior'), itemEmp2: await item(setEmp, 'Junior'), itemAll: await item(setAll, 'Day'), itemMachine: await item(setMachine, 'Ball point'),
  };
  rc = new ResourceCardController(new ResourceCardService(prisma));
  const defs = new PlmDefinitionsService(prisma);
  tplCtrl = new PlmDefinitionsController(defs);
  flowCtrl = new SampleFlowController(new SampleFlowService(prisma, defs, new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any), new CompanyCalendarService(prisma)));
  const branch = await prisma.branch.create({ data: { companyId: coA.id, name: uniq('HQ') } });
  const u = await prisma.user.create({ data: { companyId: coA.id, branchId: branch.id, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } });
  plmUser = { id: u.id, companyId: coA.id, branchId: branch.id };
  resetPlmResourceLinkCache();
});
after(async () => { await prisma.$disconnect(); });

const employeeCard = (extra: any = {}) => ({ code: uniq('R'), explanation: 'Ans Munir', resourceType: 1, employeeId: m.emp, departmentId: m.dep, workplaceId: m.wp, ...extra });
const create = (extra: any = {}, ctx = A) => as(ctx, () => rc.create(employeeCard(extra), '1')) as Promise<any>;

describe('Resource Cards — the card (MA_Resource)', () => {
  test('create saves every General field with its real linked ids; reading it back shows their codes / names', async () => {
    const r = await create({ accessCode: 'AC1', specialCode: 'SP1', dailyWorkingTime: 480, planningGroup: 'Sewing , Knitting,', phone: '0300-1', inUse: true });
    assert.deepEqual(
      [r.resourceTypeName, r.employeeId, r.employeeName, r.departmentId, r.departmentName, r.workplaceId, r.dailyWorkingTime, r.planningGroup, r.phone, r.accessCode, r.specialCode, r.inUse, r.readOnly],
      ['Employee', m.emp, 'Ans Munir', m.dep, 'Commercial', 1, 480, 'Sewing, Knitting', '0300-1', 'AC1', 'SP1', true, false],
    );
    const again: any = await as(A, () => rc.get(r.id));
    assert.equal(again.code, r.code);
  });

  test('validation: code required / unique (any case), explanation required, Resource Type, the type\'s own link, linked records of this company only', async () => {
    const r = await create();
    await assert.rejects(create({ code: r.code.toLowerCase() }), /already exists/);
    await assert.rejects(create({ code: '' }), /Code is required/);
    await assert.rejects(create({ explanation: ' ' }), /Resource Explanation is required/);
    await assert.rejects(create({ resourceType: 4 }), /Employee, Vehicle or Machine/);
    await assert.rejects(create({ employeeId: null }), /An Employee resource needs its Employee/);
    await assert.rejects(create({ resourceType: 2, vehicleId: null }), /A Vehicle resource needs its Vehicle/);
    await assert.rejects(create({ departmentId: m.depB }), /Department not found/);
    await assert.rejects(create({ employeeId: m.empB }), /Employee not found/);
    await assert.rejects(create({ dailyWorkingTime: 2000 }), /Daily Working Period/);
    const veh: any = await create({ resourceType: 2, vehicleId: m.veh, employeeId: null });
    assert.deepEqual([veh.resourceTypeName, veh.vehicleName], ['Vehicle', 'Van']);
    const machine: any = await create({ resourceType: 3, employeeId: null, capacity: 12.5 });
    assert.deepEqual([machine.resourceTypeName, machine.capacity], ['Machine', 12.5]);
  });

  test('Main Resource: another resource of the company; never itself or one of its own sub-resources', async () => {
    const parent = await create();
    const child = await create({ parentResourceId: parent.id });
    assert.deepEqual([child.parentResourceId, child.parentResourceCode], [parent.id, parent.code]);
    await assert.rejects(as(A, () => rc.update(parent.id, { parentResourceId: child.id }, '1')), /can't be this resource or one of its own sub-resources/);
    await assert.rejects(as(A, () => rc.update(parent.id, { parentResourceId: parent.id }, '1')), /can't be this resource/);
  });

  test('changing Resource Type keeps the other saved values (an Employee resource turned Machine keeps its Employee)', async () => {
    const r = await create();
    const t: any = await as(A, () => rc.update(r.id, { resourceType: 3 }, '1'));
    assert.deepEqual([t.resourceTypeName, t.employeeId, t.departmentId], ['Machine', m.emp, m.dep]);
  });

  test('Work Days and General save independently: neither erases the other', async () => {
    const r = await create();
    let w: any = await as(A, () => rc.workDays(r.id, { weekdays: { mon: true, tue: true, wed: true, thu: true, fri: true, sat: true, sun: false }, shiftStart: '08:00', shiftEnd: '17:30' }, '1'));
    assert.deepEqual([w.workDays, w.shiftStart, w.shiftEnd, w.weekdays.sat, w.weekdays.sun], [63, '08:00', '17:30', true, false]);
    w = await as(A, () => rc.update(r.id, { explanation: 'Renamed', workDays: 0, shiftStart: null }, '1'));
    assert.deepEqual([w.explanation, w.workDays, w.shiftStart], ['Renamed', 63, '08:00'], 'General ignores work-day keys');
    w = await as(A, () => rc.workDays(r.id, { workDays: 5, shiftStart: '', shiftEnd: '' }, '1'));
    assert.deepEqual([w.explanation, w.workDays, w.weekdays.mon, w.weekdays.tue, w.weekdays.wed, w.shiftStart], ['Renamed', 5, true, false, true, null]);
    await assert.rejects(as(A, () => rc.workDays(r.id, { workDays: 200 }, '1')), /0–127/);
    await assert.rejects(as(A, () => rc.workDays(r.id, { shiftStart: '25:00' }, '1')), /time like 08:00/);
  });

  test('Attributes: the sets for the resource\'s type (and for every type); one value each; saved apart from General', async () => {
    const r = await create();
    const a: any = await as(A, () => rc.attributes(r.id));
    const setIds = a.sets.map((s: any) => s.id);
    assert.ok(setIds.includes(m.setEmp) && setIds.includes(m.setAll));
    assert.ok(!setIds.includes(m.setMachine), 'a Machine-only set is not offered for an Employee resource');
    let v: any = await as(A, () => rc.updateAttributes(r.id, [{ attributeSetId: m.setEmp, attributeSetItemId: m.itemEmp1 }, { attributeSetId: m.setAll, attributeSetItemId: m.itemAll }], '1'));
    assert.deepEqual(v.values.map((x: any) => x.attributeSetItemId).sort(), [m.itemEmp1, m.itemAll].sort());
    v = await as(A, () => rc.updateAttributes(r.id, [{ attributeSetId: m.setEmp, attributeSetItemId: m.itemEmp2 }, { attributeSetId: m.setAll, attributeSetItemId: m.itemAll }], '1'));
    assert.deepEqual(v.values.map((x: any) => x.attributeSetItemId).sort(), [m.itemEmp2, m.itemAll].sort(), 'changed one, kept the other');
    await as(A, () => rc.update(r.id, { explanation: 'General only' }, '1'));
    assert.equal(((await as(A, () => rc.attributes(r.id))) as any).values.length, 2, 'a General save keeps Attributes');
    await assert.rejects(as(A, () => rc.updateAttributes(r.id, [{ attributeSetId: m.setMachine, attributeSetItemId: m.itemMachine }], '1')), /not available/);
    await assert.rejects(as(A, () => rc.updateAttributes(r.id, [{ attributeSetId: m.setEmp, attributeSetItemId: m.itemAll }], '1')), /not one of/);
    v = await as(A, () => rc.updateAttributes(r.id, [], '1'));
    assert.equal(v.values.length, 0);
  });

  test('list: search by code / explanation, sort, page, type / in-use filters', async () => {
    const tag = uniq('LST');
    await create({ code: `${tag}A`, explanation: 'Zeta machine', resourceType: 3, employeeId: null });
    await create({ code: `${tag}B`, explanation: 'Alpha person' });
    await create({ code: `${tag}C`, explanation: 'Beta person', inUse: false });
    const page: any = await as(A, () => rc.list(tag, undefined, undefined, { page: 1, pageSize: 2, sortBy: 'explanation', sortDir: 'asc' } as any));
    assert.equal(page.total, 3);
    assert.deepEqual(page.rows.map((r: any) => r.explanation), ['Alpha person', 'Beta person']);
    assert.deepEqual(rowsOf(await as(A, () => rc.list('zeta', undefined, undefined, null))).map((r: any) => r.code).filter((c: string) => c.startsWith(tag)), [`${tag}A`]);
    assert.deepEqual(rowsOf(await as(A, () => rc.list(tag, '3', undefined, null))).map((r: any) => r.code), [`${tag}A`]);
    assert.deepEqual(rowsOf(await as(A, () => rc.list(tag, undefined, '1', null))).map((r: any) => r.code).sort(), [`${tag}A`, `${tag}B`]);
  });

  test('company isolation: another company neither sees, opens, changes nor deletes a resource, and its lookups list only its own records', async () => {
    const r = await create();
    assert.ok(!rowsOf(await as(B, () => rc.list(r.code, undefined, undefined, null))).length);
    await assert.rejects(as(B, () => rc.get(r.id)), /Resource card not found/);
    await assert.rejects(as(B, () => rc.update(r.id, { explanation: 'x' }, '1')), /not found/);
    await assert.rejects(as(B, () => rc.remove(r.id, '1')), /not found/);
    const depsA = (await as(A, () => rc.refs('department')) as any[]).map((d) => d.id);
    assert.ok(depsA.includes(m.dep) && !depsA.includes(m.depB));
    const empsB = (await as(B, () => rc.refs('employee')) as any[]).map((d) => d.id);
    assert.ok(empsB.includes(m.empB) && !empsB.includes(m.emp));
    // B can create its own resource with the same code (codes are unique per company).
    const own: any = await as(B, () => rc.create({ code: r.code, explanation: 'B res', resourceType: 3 }, '1'));
    assert.equal(own.code, r.code);
  });

  test('delete: refused while another resource uses it as Main Resource or a PLM template line uses it; otherwise removed', async () => {
    const parent = await create();
    await create({ parentResourceId: parent.id });
    await assert.rejects(as(A, () => rc.remove(parent.id, '1')), /cannot be deleted because related Resource \(as Main Resource\)/);
    const lone = await create();
    assert.deepEqual(await as(A, () => rc.remove(lone.id, '1')), { message: 'Deleted' });
    await assert.rejects(as(A, () => rc.get(lone.id)), /not found/);
  });
});

describe('Resource Cards in PLM Templates and the Sampling Flow', () => {
  let dept: string; let st: string; let pc: string;
  const template = async (lines: any[]) => {
    const t: any = await tplCtrl.createTemplate({ code: uniq('T'), name: 'Res tpl', type: 'style-card', structure: {}, departmentId: dept }, plmUser);
    return as(A, () => tplCtrl.upsertTemplateDetailLines(t.id, lines.map((l, i) => ({ sequence: i, sampleTypeId: st, processId: pc, duration: 2, mandatory: false, selectSampleType: false, inUse: true, ...l })), plmUser)) as Promise<any>;
  };
  before(async () => {
    dept = (await prisma.departmentCard.create({ data: { code: uniq('PD'), name: 'Dev', branchId: plmUser.branchId } })).id;
    st = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto' } })).id;
    pc = (await prisma.processCard.create({ data: { code: uniq('PC'), name: 'Knitting' } })).id;
  });

  test('the link columns exist on the test database (staged migration applied there)', async () => {
    assert.equal(await plmResourceLinkReady(prisma), true);
    assert.deepEqual(await tplCtrl.templateResourceLinkStatus(), { available: true });
  });

  test('a template line saves and restores the real Resource Card (id, code, explanation); a duplicate keeps it', async () => {
    const r = await create();
    const t = await template([{ resourceId: r.id }, { resourceId: null }]);
    assert.deepEqual([t.lines[0].resourceId, t.lines[0].resourceCard.code, t.lines[0].resourceCard.name, t.lines[1].resourceId], [r.id, r.code, 'Ans Munir', null]);
    const reopened: any = await as(A, () => tplCtrl.getTemplate(t.id, plmUser));
    assert.equal(reopened.lines[0].resourceCard.id, r.id);
    const copy: any = await as(A, () => tplCtrl.duplicateTemplate(t.id, plmUser));
    assert.equal(copy.lines[0].resourceId, r.id);
    await assert.rejects(as(A, () => rc.remove(r.id, '1')), /cannot be deleted because related PLM Template line records exist/);
  });

  test('a resource not in use can\'t be newly assigned, but a line that already has it keeps it; another company\'s resource is refused', async () => {
    const r = await create();
    const t = await template([{ resourceId: r.id }]);
    await as(A, () => rc.update(r.id, { inUse: false }, '1'));
    const resaved = await as(A, () => tplCtrl.upsertTemplateDetailLines(t.id, [{ sequence: 0, sampleTypeId: st, processId: pc, duration: 3, resourceId: r.id, inUse: true }], plmUser)) as any;
    assert.equal(resaved.lines[0].resourceId, r.id, 'kept');
    const other = await template([{ resourceId: null }]);
    await assert.rejects(as(A, () => tplCtrl.upsertTemplateDetailLines(other.id, [{ sequence: 0, sampleTypeId: st, processId: pc, duration: 3, resourceId: r.id, inUse: true }], plmUser)), /not in use and can't be newly assigned/);
    const theirs: any = await as(B, () => rc.create({ code: uniq('RB'), explanation: 'B', resourceType: 3 }, '1'));
    await assert.rejects(as(A, () => tplCtrl.upsertTemplateDetailLines(other.id, [{ sequence: 0, sampleTypeId: st, processId: pc, duration: 3, resourceId: theirs.id, inUse: true }], plmUser)), /Resource not found/);
  });

  test('Sampling Flow: the template\'s Resource Card comes through; Assign / Clear change only their task; saved and reopened; Request Task names it', async () => {
    const r1 = await create({ explanation: 'Knitter' });
    const r2 = await create({ resourceType: 3, employeeId: null, explanation: 'Machine 7' });
    const t = await template([{ resourceId: r1.id }, { resourceId: r1.id, previousOrderNo: '1' }, { resourceId: null, previousOrderNo: '2' }]);
    const card = (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: st, title: 'Res card', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId: dept, branchId: plmUser.branchId, createdBy: plmUser.id } })).id;
    const det: any = await as(A, () => flowCtrl.templateForFlow(card, t.id, plmUser));
    assert.deepEqual(det.lines[0].resource, { kind: 'resource', id: r1.id, code: r1.code, name: 'Knitter', resourceType: 1, inUse: true });
    const keys = det.lines.map((l: any) => l.key);
    const flow: any = await as(A, () => flowCtrl.createFlow(card, {
      requestKey: uniq('rk'), templateId: t.id, sampleTypeIds: [st], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1',
      tasks: [{ key: keys[1], resourceId: r2.id }, { key: keys[0], resourceId: null }],
    }, plmUser));
    const by = Object.fromEntries(flow.tasks.map((x: any) => [x.itemNo, x]));
    assert.deepEqual([by[1].resource, by[2].resource.id, by[2].resource.kind, by[3].resource], [null, r2.id, 'resource', null], 'cleared item 1, assigned item 2, item 3 untouched (none)');
    assert.deepEqual(by[2].plannedStart, '2026-12-04', 'scheduling unchanged');
    const reopened: any = await as(A, () => flowCtrl.getCardFlow(card, plmUser));
    assert.equal(reopened.flow.tasks.find((x: any) => x.itemNo === 2).resource.code, r2.code);
    const req: any = await as(A, () => flowCtrl.requestTask(flow.id, by[2].id, plmUser));
    const task = await prisma.plmTask.findUnique({ where: { id: req.plmTask.id } });
    assert.equal(task!.assignedTo, `${r2.code} - Machine 7`);
    // Revise keeps a resource that is meanwhile out of use (it was already assigned).
    await as(A, () => rc.update(r2.id, { inUse: false }, '1'));
    const v2: any = await as(A, () => flowCtrl.createFlow(card, {
      requestKey: uniq('rk'), templateId: t.id, sampleTypeIds: [st], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1', previousFlowId: flow.id,
      tasks: [{ key: keys[1], resourceId: r2.id }, { key: keys[0], resourceId: null }],
    }, plmUser));
    assert.equal(v2.tasks.find((x: any) => x.itemNo === 2).resource.id, r2.id);
  });

  test('an Employee-Card resource saved on older templates still comes through as an Employee (ids never mixed)', async () => {
    const ec = await prisma.employeeCard.create({ data: { employeeNumber: uniq('EC'), name: 'Legacy emp', departmentId: dept, branchId: plmUser.branchId } });
    const t = await template([{ resourceEmployeeId: ec.id, resourceId: null }]);
    const card = (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: st, title: 'Emp card', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId: dept, branchId: plmUser.branchId, createdBy: plmUser.id } })).id;
    const det: any = await as(A, () => flowCtrl.templateForFlow(card, t.id, plmUser));
    assert.deepEqual(det.lines[0].resource, { kind: 'employee', id: ec.id, code: ec.employeeNumber, name: 'Legacy emp' });
    const flow: any = await as(A, () => flowCtrl.createFlow(card, { requestKey: uniq('rk'), templateId: t.id, sampleTypeIds: [st], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1' }, plmUser));
    assert.deepEqual([flow.tasks[0].resource.kind, flow.tasks[0].resource.id], ['employee', ec.id]);
  });
});

// 2026-12-02: the Employee picker showed nothing — Employees are Employee Cards (EmployeeCard, the Employee Cards
// screen), not legacy HR_Employee rows. Resource Cards now link Employee / Department Cards (migration
// 20261202010000_resource_card_employee_department_cards).
describe('Resource Cards — Employee / Department from Employee Cards and Department Cards', () => {
  let dc: string; let dcOff: string; let ec: string; let ecOff: string; let ecB: string; let dcB: string;
  before(async () => {
    const coB = await prisma.company.findUnique({ where: { id: B.companyId } });
    const branchB = await prisma.branch.create({ data: { companyId: coB!.id, name: uniq('HQB') } });
    dc = (await prisma.departmentCard.create({ data: { code: uniq('DC'), name: 'Development', branchId: plmUser.branchId } })).id;
    dcOff = (await prisma.departmentCard.create({ data: { code: uniq('DC'), name: 'Closed dept', branchId: plmUser.branchId, isActive: false } })).id;
    dcB = (await prisma.departmentCard.create({ data: { code: uniq('DC'), name: 'B dept', branchId: branchB.id } })).id;
    ec = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('EMP'), name: 'Abubakar Amin', departmentId: dc, branchId: plmUser.branchId } })).id;
    ecOff = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('EMP'), name: 'Left company', departmentId: dc, branchId: plmUser.branchId, isActive: false } })).id;
    ecB = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('EMP'), name: 'Other company person', departmentId: dcB, branchId: branchB.id } })).id;
  });
  const cardRes = (extra: any = {}, ctx = A) => as(ctx, () => rc.create({ code: uniq('R'), explanation: 'Abubakar Amin', resourceType: 1, employeeCardId: ec, departmentCardId: dc, ...extra }, '1')) as Promise<any>;

  test('the Employee picker lists the company\'s active Employee Cards (search by number or name), with their department; never another company\'s or inactive ones', async () => {
    const all = (await as(A, () => rc.refs('employee-card')) as any[]);
    assert.ok(all.some((e) => e.id === ec && e.name === 'Abubakar Amin' && e.department.id === dc));
    assert.ok(!all.some((e) => e.id === ecOff || e.id === ecB));
    const code = (await prisma.employeeCard.findUnique({ where: { id: ec } }))!.employeeNumber;
    assert.deepEqual((await as(A, () => rc.refs('employee-card', code)) as any[]).map((e) => e.id), [ec]);
    assert.ok((await as(A, () => rc.refs('employee-card', 'abubakar')) as any[]).some((e) => e.id === ec));
    assert.deepEqual((await as(B, () => rc.refs('employee-card')) as any[]).map((e) => e.id).filter((id) => [ec, ecB].includes(id)), [ecB]);
    const deps = (await as(A, () => rc.refs('department-card')) as any[]).map((d) => d.id);
    assert.ok(deps.includes(dc) && !deps.includes(dcOff) && !deps.includes(dcB));
  });

  test('saving stores the real Employee / Department Card ids; reopening shows them; an edit that leaves them alone keeps them', async () => {
    const r = await cardRes();
    const code = (await prisma.employeeCard.findUnique({ where: { id: ec } }))!.employeeNumber;
    assert.deepEqual([r.employeeCardId, r.employeeCardCode, r.employeeCardName, r.departmentCardId, r.departmentCardName], [ec, code, 'Abubakar Amin', dc, 'Development']);
    const reopened: any = await as(A, () => rc.get(r.id));
    assert.equal(reopened.employeeCardId, ec);
    const edited: any = await as(A, () => rc.update(r.id, { explanation: 'Abubakar Amin (sewing)', phone: '0300' }, '1'));
    assert.deepEqual([edited.employeeCardId, edited.departmentCardId, edited.explanation], [ec, dc, 'Abubakar Amin (sewing)']);
    const listed = (rowsOf(await as(A, () => rc.list(r.code, undefined, undefined, null))) as any[])[0];
    assert.equal(listed.employeeCardName, 'Abubakar Amin');
  });

  test('an Employee resource needs an Employee (Card); inactive or another company\'s cards can\'t be newly chosen; one already linked stays valid', async () => {
    await assert.rejects(cardRes({ employeeCardId: null }), /An Employee resource needs its Employee/);
    await assert.rejects(cardRes({ employeeCardId: ecOff }), /not active and can't be newly assigned/);
    await assert.rejects(cardRes({ employeeCardId: ecB }), /Employee not found/);
    await assert.rejects(cardRes({ departmentCardId: dcB }), /Department not found/);
    await assert.rejects(cardRes({ employeeCardId: 'not-an-id' }), /Employee not found/);
    const r = await cardRes();
    await prisma.employeeCard.update({ where: { id: ec }, data: { isActive: false } });
    try {
      const kept: any = await as(A, () => rc.update(r.id, { employeeCardId: ec, explanation: 'still linked' }, '1'));
      assert.equal(kept.employeeCardId, ec, 'an existing link survives the employee being deactivated');
      await assert.rejects(cardRes(), /not active/);
    } finally {
      await prisma.employeeCard.update({ where: { id: ec }, data: { isActive: true } });
    }
    const machine: any = await cardRes({ resourceType: 3, employeeCardId: null });
    assert.equal(machine.resourceTypeName, 'Machine', 'Machines need no Employee');
  });

  test('another company can\'t open a resource linked to this company\'s Employee Card', async () => {
    const r = await cardRes();
    await assert.rejects(as(B, () => rc.get(r.id)), /Resource card not found/);
  });
});
