// Sample Card → Start Sampling Flow, through the REAL SampleFlowController + SampleFlowService on the throwaway
// test database (the staged migration 20261201000000_sample_flow is applied there by prepare-test-db).
// Covers: Department + company filtering of the template picker, Sample Types, task generation from the saved
// template, scheduling on save, idempotent Confirm, one active flow per card, mandatory / predecessor removal,
// failures that write nothing, Next / Previous Step, Revise (history kept), Request Task (once), Cancel, and
// that the template and the Sample Card themselves are never changed.
// Run: npm run test:sample-flow
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { ALL_DAYS } from '../../src/modules/plm/working-days';
import { SampleFlowController } from '../../src/modules/plm/sample-flow.controller';

let prisma: PrismaService;
let ctrl: SampleFlowController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
type U = { id: string; companyId: string; branchId: string };
let A: U; let B: U;
let deptA: string; let deptOther: string; let deptB: string;
let ST: { proto: string; fit: string; sms: string };
let emp: { a1: string; a2: string; b1: string };
let tpl: { main: string; other: string; noDept: string; inactive: string; theirs: string; cycle: string };
let mainLines: Record<string, string>;

const card = async (u: U, departmentId: string | null) =>
  (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: ST.proto, title: 'Card', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId, branchId: u.branchId, createdBy: u.id } })).id;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const defs = new PlmDefinitionsService(prisma);
  const ops = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
  ctrl = new SampleFlowController(new SampleFlowService(prisma, defs, ops, new CompanyCalendarService(prisma)));

  const company = async () => (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const [ca, cb] = [await company(), await company()];
  // The calendar-day baseline: these companies work every day, so the dates are the pre-calendar rule's exactly
  // (Working Days behaviour is tested in generated-templates.test.ts).
  for (const c of [ca, cb]) await new CompanyCalendarService(prisma).setWorkingDays(c, [...ALL_DAYS]);
  const [ba, bb] = [(await prisma.branch.create({ data: { companyId: ca, name: uniq('HQ') } })).id, (await prisma.branch.create({ data: { companyId: cb, name: uniq('HQ') } })).id];
  const user = async (companyId: string, branchId: string): Promise<U> => ({ id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId });
  A = await user(ca, ba); B = await user(cb, bb);
  const dept = async (branchId: string) => (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId } })).id;
  deptA = await dept(ba); deptOther = await dept(ba); deptB = await dept(bb);
  const st = async (name: string, sequence: number) => (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name, sequence } })).id;
  ST = { proto: await st('Initial Sample', 1), fit: await st('Lab Dips', 2), sms: await st('Strike-Off', 3) };
  const proc = async (name: string) => (await prisma.processCard.create({ data: { code: uniq('P'), name } })).id;
  const P = { yarn: await proc('YARN (IN HOUSE)'), dye: await proc('Yarn Dyeing'), knit: await proc('Knitting'), wash: await proc('Washing'), lab: await proc('Lab Dip'), pack: await proc('Packing') };
  const employee = async (departmentId: string, branchId: string) => (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Worker', departmentId, branchId } })).id;
  emp = { a1: await employee(deptA, ba), a2: await employee(deptA, ba), b1: await employee(deptB, bb) };

  const template = async (u: U, departmentId: string | null, lines: any[], isActive = true) => {
    const t = await prisma.plmTemplate.create({ data: { code: uniq('T'), name: 'Initial Sample', type: 'style-card', structure: {}, departmentId, isActive, branchId: u.branchId, createdBy: u.id } });
    for (const [i, l] of lines.entries()) await prisma.plmTemplateLine.create({ data: { templateId: t.id, sequence: i, ...l } });
    return t.id;
  };
  // Item:      1 yarn(proto, mand)  2 dye(after 1, proto)  3 knit(after 2, proto)  4 lab(fit)  5 pack(no type, after 3)  6 wash(sms)  7 wash(proto, not in use)
  tpl = {
    main: await template(A, deptA, [
      { sampleTypeId: ST.proto, processId: P.yarn, duration: 5, mandatory: true, resourceEmployeeId: emp.a1, explanation: 'Yarn in house' },
      { sampleTypeId: ST.proto, processId: P.dye, duration: 5, previousOrderNo: '1' },
      { sampleTypeId: ST.proto, processId: P.knit, duration: 3, previousOrderNo: '2', resourceEmployeeId: emp.a2 },
      { sampleTypeId: ST.fit, processId: P.lab, duration: 2 },
      { sampleTypeId: null, processId: P.pack, duration: 1, previousOrderNo: '3' },
      { sampleTypeId: ST.sms, processId: P.wash, duration: 4 },
      { sampleTypeId: ST.proto, processId: P.wash, duration: 9, inUse: false },
    ]),
    other: await template(A, deptOther, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1 }]),
    noDept: await template(A, null, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1 }]),
    inactive: await template(A, deptA, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1 }], false),
    theirs: await template(B, deptA, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1 }]),
    cycle: await template(A, deptA, [{ sampleTypeId: ST.proto, processId: P.yarn, duration: 1, previousOrderNo: '2' }, { sampleTypeId: ST.proto, processId: P.dye, duration: 1, previousOrderNo: '1' }]),
  };
  const lines = await prisma.plmTemplateLine.findMany({ where: { templateId: tpl.main }, orderBy: { sequence: 'asc' } });
  mainLines = Object.fromEntries(lines.map((l, i) => [String(i + 1), l.id]));
});
after(async () => { await prisma.$disconnect(); });

let keyN = 0;
const key = () => `rk-${RUN}-${++keyN}`;
const confirm = (cardId: string, extra: any = {}, u: U = A) => ctrl.createFlow(cardId, { requestKey: key(), templateId: tpl.main, sampleTypeIds: [ST.proto], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1', ...extra }, u) as Promise<any>;
const flowRows = async (cardId: string) => prisma.sampleFlow.findMany({ where: { sampleCardId: cardId }, include: { tasks: true } });

describe('Sampling Flow — template picker (Department + company)', () => {
  test('offers only in-use templates of the card\'s Department and company; not another Department\'s, Department-less, inactive or another company\'s', async () => {
    const c = await card(A, deptA);
    const r: any = await ctrl.eligibleTemplates(c, undefined as any, A);
    const ids = r.templates.map((t: any) => t.id);
    assert.ok(ids.includes(tpl.main) && ids.includes(tpl.cycle));
    for (const id of [tpl.other, tpl.noDept, tpl.inactive, tpl.theirs]) assert.ok(!ids.includes(id));
    assert.equal(r.department.id, deptA);
    assert.ok(r.templates.every((t: any) => t.department.id === deptA));
  });

  test('search by Flow Code or Explanation; a card without a Department gets a clear message and no templates', async () => {
    const c = await card(A, deptA);
    const code = (await prisma.plmTemplate.findUnique({ where: { id: tpl.main } }))!.code!;
    assert.deepEqual((await ctrl.eligibleTemplates(c, code, A) as any).templates.map((t: any) => t.id), [tpl.main]);
    assert.equal((await ctrl.eligibleTemplates(c, 'initial sample', A) as any).templates.length, 2);
    assert.equal((await ctrl.eligibleTemplates(c, 'zzz-nothing', A) as any).templates.length, 0);
    const none: any = await ctrl.eligibleTemplates(await card(A, null), undefined as any, A);
    assert.deepEqual(none.templates, []);
    assert.match(none.message, /no Department/);
  });

  test('another company can\'t see the card, and a template of another Department / company can\'t be opened for it', async () => {
    const c = await card(A, deptA);
    await assert.rejects(ctrl.eligibleTemplates(c, undefined as any, B), /Sample card not found/);
    await assert.rejects(ctrl.templateForFlow(c, tpl.theirs, A), /not available for this Sample Card's Department/);
    await assert.rejects(ctrl.templateForFlow(c, tpl.other, A), /not available/);
  });
});

describe('Sampling Flow — Sample Types and Request Tasks from the saved template', () => {
  test('the template\'s Sample Types (in-use lines only) and its lines with Item No, Previous Order No, Process, Mandatory, Duration, Resource', async () => {
    const r: any = await ctrl.templateForFlow(await card(A, deptA), tpl.main, A);
    assert.deepEqual(r.sampleTypes.map((t: any) => [t.name, t.tasks]), [['Initial Sample', 3], ['Lab Dips', 1], ['Strike-Off', 1]]);
    const l = Object.fromEntries(r.lines.map((x: any) => [x.itemNo, x]));
    assert.deepEqual(Object.keys(l).map(Number), [1, 2, 3, 4, 5, 6], 'item 7 is not in use');
    assert.deepEqual([l[1].process.name, l[1].mandatory, l[1].duration, l[1].resource.id, l[1].explanation], ['YARN (IN HOUSE)', true, 5, emp.a1, 'Yarn in house']);
    assert.deepEqual([l[3].previousOrderNo, l[3].resource.id, l[5].sampleTypeId], ['2', emp.a2, null]);
  });

  test('Confirm saves ONE flow with only the selected types\' tasks (+ lines with no type), scheduled and linked to their template lines', async () => {
    const c = await card(A, deptA);
    const f = await confirm(c, { sampleQuantity: 3 });
    assert.deepEqual(f.tasks.map((t: any) => [t.itemNo, t.process.name, t.plannedStart, t.plannedEnd]), [
      [1, 'YARN (IN HOUSE)', '2026-12-01', '2026-12-06'],
      [2, 'Yarn Dyeing', '2026-12-07', '2026-12-12'],
      [3, 'Knitting', '2026-12-13', '2026-12-16'],
      [5, 'Packing', '2026-12-17', '2026-12-18'],
    ]);
    assert.equal(f.deliveryDate, '2026-12-19');
    assert.deepEqual([f.version, f.status, f.sampleQuantity, f.sampleTypes.map((t: any) => t.id)], [1, 'active', 3, [ST.proto]]);
    const rows = await flowRows(c);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].tasks.map((t) => t.templateLineId).sort(), [mainLines['1'], mainLines['2'], mainLines['3'], mainLines['5']].sort());
    assert.equal(rows[0].tasks.find((t) => t.itemNo === 1)!.resourceEmployeeId, emp.a1);
  });

  test('several Sample Types: their tasks together (two independent roots start on the Start Date); unselected types\' tasks stay out', async () => {
    const both = await confirm(await card(A, deptA), { sampleTypeIds: [ST.proto, ST.fit] });
    assert.deepEqual(both.tasks.map((t: any) => t.itemNo), [1, 2, 3, 4, 5], 'Sample Types one after another (user decision 2026-12-10): proto 1 → 2 → 3, then fit 4, then the untyped 5');
    assert.equal(both.tasks.find((t: any) => t.itemNo === 4).plannedStart, '2026-12-01');
    assert.ok(!both.tasks.some((t: any) => t.itemNo === 6), 'Strike-Off was not selected');
    // A selection without Initial Sample is refused (see "validation"): item 5 (no type) follows item 3.
  });

  test('user choices are applied: root start, durations, assigned / cleared resources; the server recomputes the dates', async () => {
    const f = await confirm(await card(A, deptA), { tasks: [
      { key: mainLines['1'], start: '2026-12-05', resourceEmployeeId: null },
      { key: mainLines['2'], duration: 1, resourceEmployeeId: emp.a2 },
    ] });
    const by = Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, t]));
    assert.deepEqual([by[1].plannedStart, by[1].resource, by[2].plannedStart, by[2].duration, by[2].resource.id, by[3].plannedStart, by[3].resource.id],
      ['2026-12-05', null, '2026-12-11', 1, emp.a2, '2026-12-13', emp.a2]);
  });

  test('Previous Order No changed in Request Tasks: the server schedules with it, saves it on the flow, and leaves the template alone', async () => {
    const tplBefore = JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl.main }, orderBy: { sequence: 'asc' } }));
    // Template: 1 (5 d) → 2 (5 d) → 3 (3 d) → 5 (1 d). Item 2 cleared (a root), Item 3 now follows Item 1.
    const f = await confirm(await card(A, deptA), { tasks: [
      { key: mainLines['2'], previousOrderNo: null },
      { key: mainLines['3'], previousOrderNo: '1' },
    ] });
    const by = Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, t]));
    assert.deepEqual([by[2].previousOrderNo, by[2].previousItemNo, by[3].previousOrderNo, by[3].previousItemNo], [null, null, '1', 1]);
    assert.deepEqual([by[1].plannedStart, by[2].plannedStart, by[3].plannedStart, by[5].plannedStart], ['2026-12-01', '2026-12-01', '2026-12-07', '2026-12-11']);
    assert.equal(f.deliveryDate, '2026-12-13');
    assert.equal(by[1].resource.id, emp.a1, 'resources, durations and mandatory flags are untouched');
    assert.equal(by[3].resource.id, emp.a2);
    assert.equal(by[1].mandatory, true);
    // Item 2 is no longer followed, so it can now be removed.
    const g = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['3'], previousOrderNo: '1' }, { key: mainLines['2'], deleted: true }] });
    assert.deepEqual(g.tasks.map((t: any) => t.itemNo).sort(), [1, 3, 5]);
    assert.equal(JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl.main }, orderBy: { sequence: 'asc' } })), tplBefore, 'template unchanged');
  });
});

describe('Sampling Flow — removing a task auto-shifts its followers (user request 2026-12-09)', () => {
  // Proto selection: 1 (root, mandatory) → 2 → 3 → 5.
  const saved = async (f: any) => Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, [t.previousOrderNo, t.previousItemNo]]));
  test('a removed middle task: its follower now follows the nearest earlier kept row; saved and read back the same', async () => {
    const c = await card(A, deptA);
    const f = await confirm(c, { tasks: [{ key: mainLines['2'], deleted: true }] });
    assert.deepEqual(await saved(f), { 1: [null, null], 3: ['1', 1], 5: ['3', 3] }, 'Item 3 follows Item 1 now; Item 5 unchanged');
    const again = (await ctrl.getCardFlow(c, A) as any).flows.find((x: any) => x.id === f.id);
    assert.deepEqual(await saved(again), await saved(f), 'reopened: the same dependencies');
    const rows = await flowRows(c);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].tasks.map((t) => [t.itemNo, t.previousOrderNo]).sort((a, b) => (a[0] as number) - (b[0] as number)), [[1, null], [3, '1'], [5, '3']]);
    // Dates are the scheduler's for the shifted chain 1 → 3 → 5.
    const by = Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, t]));
    assert.ok(by[3].plannedStart > by[1].plannedStart && by[5].plannedStart > by[3].plannedStart);
  });

  test('consecutive removed tasks (2 and 3, ticked in any order): Item 5 follows 3 → 2 → 1', async () => {
    for (const order of [['2', '3'], ['3', '2']]) {
      const f = await confirm(await card(A, deptA), { tasks: order.map((n) => ({ key: mainLines[n], deleted: true })) });
      assert.deepEqual(await saved(f), { 1: [null, null], 5: ['1', 1] });
    }
  });

  test('several followers of one removed task are all shifted; the nearest earlier kept row wins over the removed task\'s own P', async () => {
    // 3 and 5 both follow 2; then 2 is removed → both follow 1.
    const f = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['5'], previousOrderNo: '2' }, { key: mainLines['2'], deleted: true }] });
    assert.deepEqual(await saved(f), { 1: [null, null], 3: ['1', 1], 5: ['1', 1] });
    // 3 follows 1 and is removed; 5 followed 3 → it follows 2 (the nearest earlier kept row), not 3's own P (1).
    const g = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['3'], previousOrderNo: '1', deleted: true }] });
    assert.deepEqual(await saved(g), { 1: [null, null], 2: ['1', 1], 5: ['2', 2] });
  });

  test('removing the last task or a task nothing follows changes no other task', async () => {
    const f = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['5'], deleted: true }] });
    assert.deepEqual(await saved(f), { 1: [null, null], 2: ['1', 1], 3: ['2', 2] });
  });

  test('never the task itself: 2 follows removed 3 → 2 follows 1 (the removed rows\' own P doesn\'t matter)', async () => {
    const f = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['2'], previousOrderNo: '3' }, { key: mainLines['3'], previousOrderNo: '2', deleted: true }] });
    assert.deepEqual(await saved(f), { 1: [null, null], 2: ['1', 1], 5: ['2', 2] });
  });

  test('a failure after the shift (a foreign resource) writes nothing; the template is never changed', async () => {
    const tplBefore = JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl.main }, orderBy: { sequence: 'asc' } }));
    const c = await card(A, deptA);
    await assert.rejects(confirm(c, { tasks: [{ key: mainLines['2'], deleted: true }, { key: mainLines['3'], resourceEmployeeId: emp.b1 }] }), /not one of this company's employees/);
    assert.equal((await flowRows(c)).length, 0);
    assert.equal(JSON.stringify(await prisma.plmTemplateLine.findMany({ where: { templateId: tpl.main }, orderBy: { sequence: 'asc' } })), tplBefore);
  });
});

describe('Sampling Flow — manual start of a following task (user decision 2026-12-10)', () => {
  test('a later start by hand is saved and its successors are dated from it; one before the predecessor ends is refused, nothing saved', async () => {
    // Proto: 1 (5 d) → 2 (5 d: 12-07, ends 12-12) → 3 (3 d) → 5 (1 d); every day is a working day.
    const f = await confirm(await card(A, deptA), { tasks: [{ key: mainLines['3'], start: '2026-12-16' }] });
    const by = Object.fromEntries(f.tasks.map((t: any) => [t.itemNo, t.plannedStart]));
    assert.deepEqual(by, { 1: '2026-12-01', 2: '2026-12-07', 3: '2026-12-16', 5: '2026-12-20' });
    const c = await card(A, deptA);
    await assert.rejects(confirm(c, { tasks: [{ key: mainLines['3'], start: '2026-12-12' }] }), /Item 3: Start date 2026-12-12 is before Item 2 ends \(2026-12-12\); the earliest start is 2026-12-13/);
    assert.equal((await flowRows(c)).length, 0);
  });
});

describe('Sampling Flow — auto-shift: a failure inside the save transaction rolls everything back', () => {
  // The real service on a Prisma client whose interactive transaction fails right AFTER the flow and its tasks
  // (with the shifted Previous Order Nos) were written inside it — so the rollback, not an early check, is tested.
  const failingService = (seen: { tasks: any[] }) => {
    const wrapTx = (tx: any) => new Proxy(tx, {
      get(target, prop) {
        if (prop === 'sampleFlow') {
          return new Proxy(target.sampleFlow, {
            get(model, k) {
              if (k === 'create') {
                return async (args: any) => {
                  const flow = await model.create(args);
                  seen.tasks = await target.sampleFlowTask.findMany({ where: { flowId: flow.id }, orderBy: { itemNo: 'asc' } });
                  throw new Error('injected failure after the flow and its tasks were written');
                };
              }
              const v = model[k]; return typeof v === 'function' ? v.bind(model) : v;
            },
          });
        }
        const v = target[prop]; return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const db = new Proxy(prisma, {
      get(target, prop, recv) {
        if (prop === '$transaction') return (fn: any, opts?: any) => target.$transaction((tx: any) => fn(wrapTx(tx)), opts);
        const v = Reflect.get(target, prop, recv); return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as PrismaService;
    const ops = new PlmOperationsService(db, { publish: async () => {} } as any, { log: async () => {} } as any);
    return new SampleFlowService(db, new PlmDefinitionsService(db), ops, new CompanyCalendarService(db));
  };
  const dto = (extra: any = {}) => ({ requestKey: key(), templateId: tpl.main, sampleTypeIds: [ST.proto], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1', ...extra });

  test('a new flow: the shifted tasks were written inside the transaction, then the failure leaves no flow and no task rows', async () => {
    const c = await card(A, deptA);
    const seen = { tasks: [] as any[] };
    const d = dto({ tasks: [{ key: mainLines['2'], deleted: true }, { key: mainLines['3'], deleted: true }] });
    const tasksBefore = await prisma.sampleFlowTask.count();
    await assert.rejects(failingService(seen).createFlow(c, d as any, A as any), /injected failure/);
    assert.deepEqual(seen.tasks.map((t) => [t.itemNo, t.previousOrderNo, t.previousItemNo]), [[1, null, null], [5, '1', 1]],
      'inside the transaction: Item 5 was written following Item 1 (shifted past removed 3 → 2)');
    assert.equal((await flowRows(c)).length, 0, 'no SampleFlow for the card');
    assert.equal(await prisma.sampleFlow.count({ where: { requestKey: d.requestKey } }), 0, 'no flow with the request key');
    assert.equal(await prisma.sampleFlowTask.count({ where: { id: { in: seen.tasks.map((t) => t.id) } } }), 0, 'none of the written task rows survived');
    assert.equal(await prisma.sampleFlowTask.count(), tasksBefore, 'no task rows added anywhere');
    // The same card can still be confirmed normally afterwards (no half-written state blocks it).
    const ok = await confirm(c, { tasks: [{ key: mainLines['2'], deleted: true }, { key: mainLines['3'], deleted: true }] });
    assert.deepEqual(ok.tasks.map((t: any) => [t.itemNo, t.previousOrderNo]), [[1, null], [5, '1']]);
  });

  test('a revision: the failure also undoes the old flow\'s "revised" status; the active flow and its tasks are exactly as before', async () => {
    const c = await card(A, deptA);
    const v1 = await confirm(c);
    const snapshot = async () => JSON.stringify((await flowRows(c)).map((f) => ({ ...f, tasks: [...f.tasks].sort((a, b) => a.itemNo - b.itemNo) })));
    const before = await snapshot();
    const seen = { tasks: [] as any[] };
    await assert.rejects(failingService(seen).createFlow(c, dto({ previousFlowId: v1.id, colorwayId: undefined, tasks: [{ key: mainLines['2'], deleted: true }] }) as any, A as any), /injected failure/);
    assert.deepEqual(seen.tasks.map((t) => [t.itemNo, t.previousOrderNo]), [[1, null], [3, '1'], [5, '3']], 'the shifted version 2 was written inside the transaction');
    assert.equal(await snapshot(), before, 'version 1 still active and unchanged; no version 2');
    assert.equal((await prisma.sampleFlow.findUnique({ where: { id: v1.id } }))!.status, 'active');
  });

  test('company isolation: another company\'s user can\'t save a flow with removed tasks on this company\'s card; nothing written', async () => {
    const c = await card(A, deptA);
    await assert.rejects(confirm(c, { tasks: [{ key: mainLines['2'], deleted: true }] }, B));
    assert.equal((await flowRows(c)).length, 0);
    // …and this company's own user can.
    const f = await confirm(c, { tasks: [{ key: mainLines['2'], deleted: true }] }, A);
    assert.deepEqual(f.tasks.map((t: any) => [t.itemNo, t.previousOrderNo]), [[1, null], [3, '1'], [5, '3']]);
  });
});

describe('Sampling Flow — validation and failures write nothing', () => {
  const refused = async (cardId: string, extra: any, re: RegExp, u: U = A) => {
    await assert.rejects(confirm(cardId, extra, u), re);
    assert.equal((await flowRows(cardId)).length, 0, 'nothing saved');
  };
  test('no / duplicate / foreign Sample Types, removing a mandatory task, a bad quantity, start or resource', async () => {
    const c = await card(A, deptA);
    await refused(c, { sampleTypeIds: [] }, /Select at least one Sample Type/);
    await refused(c, { sampleTypeIds: [ST.proto, ST.proto] }, /selected twice/);
    await refused(c, { sampleTypeIds: [ST.fit, 'nope'] }, /not on this template/);
    await refused(c, { tasks: [{ key: mainLines['1'], deleted: true }] }, /Item 1 is mandatory/);
    await refused(c, { sampleQuantity: 0 }, /Sample Quantity/);
    await refused(c, { startDate: '2026-13-01' }, /valid Start Date/);
    await refused(c, { tasks: [{ key: mainLines['2'], resourceEmployeeId: emp.b1 }] }, /not one of this company's employees/);
    await refused(c, { tasks: [{ key: mainLines['4'] }] }, /does not belong/);
    await refused(c, { tasks: [{ key: mainLines['2'], duration: -1 }] }, /Duration/);
    await refused(c, { sampleTypeIds: [ST.fit] }, /Item 5: Follows Item 3, which is not part of this flow/);
    await refused(c, { tasks: [{ key: mainLines['1'], previousOrderNo: '3' }] }, /Circular Previous Order No between Items 1, 2, 3/);
    await refused(c, { tasks: [{ key: mainLines['2'], previousOrderNo: '99' }] }, /Follows Item 99, which is not part of this flow/);
    await refused(c, { tasks: [{ key: mainLines['2'], previousOrderNo: 'x' }] }, /is not an Item No/);
    await refused(c, { tasks: [{ key: mainLines['3'], previousOrderNo: '1' }, { key: mainLines['1'], deleted: true }] }, /Item 1 is mandatory/);
  });

  test('a circular template is refused with a clear message; another company can\'t confirm on the card', async () => {
    const c = await card(A, deptA);
    await refused(c, { templateId: tpl.cycle }, /Circular Previous Order No between Items 1, 2/);
    await refused(c, {}, /Sample card not found/, B);
  });

  test('repeated / retried Confirm with the same request key returns the same flow; a second flow is refused while one is active', async () => {
    const c = await card(A, deptA);
    const requestKey = key();
    const body = { requestKey, templateId: tpl.main, sampleTypeIds: [ST.proto], startDate: '2026-12-01', sampleQuantity: 1, colorwayId: 'CW-1' };
    const [x, y, z] = await Promise.all([ctrl.createFlow(c, body, A), ctrl.createFlow(c, body, A), ctrl.createFlow(c, body, A)]) as any[];
    assert.equal(new Set([x.id, y.id, z.id]).size, 1);
    const rows = await flowRows(c);
    assert.deepEqual([rows.length, rows[0].tasks.length], [1, 4], 'one flow, no duplicate tasks');
    await assert.rejects(confirm(c), /already has an active sampling flow/);
    assert.equal((await flowRows(c)).length, 1);
  });
});

describe('Sampling Flow — reopening and the sidebar actions', () => {
  test('reopening the card returns the saved flow; a card without one returns none; another company sees nothing', async () => {
    const c = await card(A, deptA);
    assert.deepEqual(await ctrl.getCardFlow(c, A), {
      available: true, message: null, colorwayFlows: true, colorwayMessage: null,
      colorways: [{ id: 'CW-1', name: 'Red', pantoneCode: null, flowId: null }], flows: [], flow: null, versions: 0,
    });
    const f = await confirm(c);
    const again: any = await ctrl.getCardFlow(c, A);
    assert.deepEqual([again.flow.id, again.flow.tasks.map((t: any) => t.itemNo), again.flow.stage], [f.id, [1, 2, 3, 5], 'planned']);
    await assert.rejects(ctrl.getCardFlow(c, B), /Sample card not found/);
  });

  test('Next Step starts, then completes and starts the next task in schedule order; Previous Step undoes it', async () => {
    const f = await confirm(await card(A, deptA));
    const status = (x: any) => x.tasks.map((t: any) => `${t.itemNo}:${t.status}`).join(' ');
    let s: any = await ctrl.nextStep(f.id, { today: '2026-12-01' }, A);
    assert.equal(status(s), '1:started 2:planned 3:planned 5:planned');
    assert.equal(s.tasks[0].actualStart, '2026-12-01');
    s = await ctrl.nextStep(f.id, { today: '2026-12-06' }, A);
    assert.equal(status(s), '1:completed 2:started 3:planned 5:planned');
    assert.deepEqual([s.tasks[0].actualEnd, s.currentTaskId], ['2026-12-06', s.tasks[1].id]);
    s = await ctrl.previousStep(f.id, A);
    assert.equal(status(s), '1:started 2:planned 3:planned 5:planned');
    s = await ctrl.previousStep(f.id, A);
    assert.equal(status(s), '1:planned 2:planned 3:planned 5:planned');
    await assert.rejects(ctrl.previousStep(f.id, A), /no earlier step/);
    for (let i = 0; i < 5; i++) s = await ctrl.nextStep(f.id, {}, A);
    assert.equal(s.stage, 'completed');
    await assert.rejects(ctrl.nextStep(f.id, {}, A), /already done/);
  });

  test('Revise saves version 2 (the old version kept as "revised"), carrying each task\'s progress', async () => {
    const c = await card(A, deptA);
    const v1 = await confirm(c);
    await ctrl.nextStep(v1.id, { today: '2026-12-01' }, A);
    const v2 = await confirm(c, { previousFlowId: v1.id, startDate: '2026-12-10', tasks: [{ key: mainLines['3'], duration: 10 }] });
    assert.deepEqual([v2.version, v2.status, v2.tasks[0].status, v2.tasks[0].plannedStart, v2.tasks[2].duration], [2, 'active', 'started', '2026-12-10', 10]);
    const rows = await flowRows(c);
    assert.deepEqual(rows.map((r) => [r.version, r.status]).sort(), [[1, 'revised'], [2, 'active']]);
    assert.equal((await ctrl.getCardFlow(c, A) as any).flow.id, v2.id);
    await assert.rejects(confirm(c, { previousFlowId: v1.id }), /no longer the active flow/);
  });

  test('Request Task raises one PLM Task for the task (repeat clicks reuse it)', async () => {
    const f = await confirm(await card(A, deptA));
    const t1 = f.tasks[0];
    const [a, b] = await Promise.all([ctrl.requestTask(f.id, t1.id, A), ctrl.requestTask(f.id, t1.id, A)]) as any[];
    assert.equal(a.plmTask.id, b.plmTask.id);
    const tasks = await prisma.plmTask.findMany({ where: { id: a.plmTask.id } });
    assert.equal(tasks.length, 1);
    assert.match(tasks[0].title, /^YARN \(IN HOUSE\) — /);
    assert.equal(tasks[0].taskType, 'sample-flow');
    assert.equal((await prisma.sampleFlowTask.findUnique({ where: { id: t1.id } }))!.plmTaskId, a.plmTask.id);
    await assert.rejects(ctrl.requestTask(f.id, t1.id, B), /not found/);
  });

  test('Cancel Sampling Flow cancels it (kept as history); a new flow can then be started; actions on the cancelled flow are refused', async () => {
    const c = await card(A, deptA);
    const f = await confirm(c);
    await assert.rejects(ctrl.cancel(f.id, B), /not found/);
    assert.deepEqual(await ctrl.cancel(f.id, A), { id: f.id, status: 'cancelled' });
    assert.equal((await ctrl.getCardFlow(c, A) as any).flow, null);
    await assert.rejects(ctrl.nextStep(f.id, {}, A), /cancelled/);
    const again = await confirm(c);
    assert.deepEqual([again.status, again.version], ['active', 2], 'the version count continues after a cancelled flow');
    assert.deepEqual((await flowRows(c)).map((r) => r.status).sort(), ['active', 'cancelled']);
  });

  test('the PLM Template and the Sample Card are never changed by any of this', async () => {
    const c = await card(A, deptA);
    const tBefore = await prisma.plmTemplate.findUnique({ where: { id: tpl.main }, include: { lines: { orderBy: { sequence: 'asc' } } } });
    const cBefore = await prisma.sampleCard.findUnique({ where: { id: c } });
    const f = await confirm(c);
    await ctrl.nextStep(f.id, {}, A);
    await ctrl.cancel(f.id, A);
    assert.deepEqual(await prisma.plmTemplate.findUnique({ where: { id: tpl.main }, include: { lines: { orderBy: { sequence: 'asc' } } } }), tBefore);
    assert.deepEqual(await prisma.sampleCard.findUnique({ where: { id: c } }), cBefore);
  });
});

describe('Sampling Flow — Next Step options, Sample Types one after another, and the process popup (user decisions 2026-12-10)', () => {
  // Template main with all three types: proto 1 yarn(mand) → 2 dye → 3 knit; fit 4 lab; (no type) 5 pack after 3; sms 6 wash.
  // Types in template order: proto, fit, (no type), sms.
  const all = (c: string) => confirm(c, { sampleTypeIds: [ST.proto, ST.fit, ST.sms] });
  const status = (x: any) => x.tasks.map((t: any) => `${t.itemNo}:${t.status}`).join(' ');
  const id = (x: any, itemNo: number) => x.tasks.find((t: any) => t.itemNo === itemNo).id;
  const dates = (x: any) => x.tasks.map((t: any) => `${t.itemNo}:${t.plannedStart.slice(5)}..${t.plannedEnd.slice(5)}`).join(' ');

  test('the sidebar lists the tasks type by type (template order), and Next Step finishes one Sample Type before the next', async () => {
    const f = await all(await card(A, deptA));
    assert.deepEqual(f.tasks.map((t: any) => t.itemNo), [1, 2, 3, 4, 5, 6]);
    let s: any;
    for (let i = 0; i < 4; i++) s = await ctrl.nextStep(f.id, { today: '2026-12-01' }, A);
    assert.equal(status(s), '1:completed 2:completed 3:completed 4:started 5:planned 6:planned', 'Lab Dips (fit) starts only after every proto task');
    s = await ctrl.nextStep(f.id, {}, A);
    assert.equal(status(s), '1:completed 2:completed 3:completed 4:completed 5:started 6:planned');
    s = await ctrl.nextStep(f.id, {}, A);
    s = await ctrl.nextStep(f.id, {}, A);
    assert.deepEqual([s.stage, s.progress], ['completed', { completed: 6, total: 6 }]);
  });

  test('"continue without completing": the current step stays Started and the next one starts too; Complete waits for open steps', async () => {
    const f = await all(await card(A, deptA));
    await ctrl.nextStep(f.id, {}, A);
    let s: any = await ctrl.nextStep(f.id, { mode: 'continue' }, A);
    assert.equal(status(s), '1:started 2:started 3:planned 4:planned 5:planned 6:planned');
    s = await ctrl.nextStep(f.id, { mode: 'continue' }, A);
    s = await ctrl.nextStep(f.id, { mode: 'continue' }, A);
    assert.equal(status(s), '1:started 2:started 3:started 4:started 5:planned 6:planned', 'an earlier type that has started lets the next one start under "continue"');
    assert.equal(s.currentTaskId, id(s, 4), 'the current step is the latest started one');
    s = await ctrl.nextStep(f.id, { mode: 'complete' }, A);
    assert.equal(status(s), '1:started 2:started 3:started 4:completed 5:planned 6:planned', 'completes Lab Dips; Packing waits for Knitting to be done');
    for (const n of [1, 2, 3]) s = await ctrl.completeTask(f.id, id(s, n), { today: '2026-12-09' }, A);
    s = await ctrl.nextStep(f.id, {}, A);
    assert.equal(status(s), '1:completed 2:completed 3:completed 4:completed 5:started 6:planned');
    await assert.rejects(ctrl.nextStep(f.id, { mode: 'skip' as any }, A), /Unknown Next Step option/);
  });

  test('"cancel this step": a cancelled step counts as done; a mandatory one can\'t be cancelled; Previous Step brings it back', async () => {
    const f = await all(await card(A, deptA));
    await ctrl.nextStep(f.id, {}, A);
    await assert.rejects(ctrl.nextStep(f.id, { mode: 'cancel' }, A), /mandatory/);
    await ctrl.nextStep(f.id, {}, A);
    let s: any = await ctrl.nextStep(f.id, { mode: 'cancel', today: '2026-12-08' }, A);
    assert.equal(status(s), '1:completed 2:cancelled 3:started 4:planned 5:planned 6:planned');
    assert.equal(s.tasks[1].actualEnd, '2026-12-08');
    s = await ctrl.previousStep(f.id, A);
    assert.equal(status(s), '1:completed 2:started 3:planned 4:planned 5:planned 6:planned');
  });

  test('the popup: Complete and Cancel a task; Delete a planned one (its follower follows the nearest earlier kept task; dates re-calculated)', async () => {
    const f = await all(await card(A, deptA));
    let s: any = await ctrl.completeTask(f.id, id(f, 4), { today: '2026-12-02' }, A);
    assert.deepEqual([s.tasks[3].status, s.tasks[3].actualStart, s.tasks[3].actualEnd], ['completed', '2026-12-02', '2026-12-02']);
    await assert.rejects(ctrl.completeTask(f.id, id(f, 4), {}, A), /already completed/);
    await assert.rejects(ctrl.cancelTask(f.id, id(f, 1), {}, A), /mandatory/);
    s = await ctrl.cancelTask(f.id, id(f, 6), {}, A);
    assert.equal(s.tasks[5].status, 'cancelled');
    await assert.rejects(ctrl.cancelTask(f.id, id(f, 6), {}, A), /already cancelled/);
    await assert.rejects(ctrl.deleteTask(f.id, id(f, 1), A), /mandatory/);
    await assert.rejects(ctrl.deleteTask(f.id, id(f, 4), A), /hasn't started/);
    assert.equal(dates(s), '1:12-01..12-06 2:12-07..12-12 3:12-13..12-16 4:12-01..12-03 5:12-17..12-18 6:12-01..12-05');
    s = await ctrl.deleteTask(f.id, id(f, 2), A);
    assert.deepEqual(s.tasks.map((t: any) => t.itemNo), [1, 3, 4, 5, 6]);
    assert.deepEqual([s.tasks[1].previousOrderNo, s.tasks[1].previousItemNo], ['1', 1], 'Knitting now follows Yarn');
    assert.equal(dates(s), '1:12-01..12-06 3:12-07..12-10 4:12-01..12-03 5:12-11..12-12 6:12-01..12-05');
    assert.equal(s.deliveryDate, '2026-12-13');
    await assert.rejects(ctrl.deleteTask(f.id, id(s, 1), B), /not found/);
  });

  test('the popup: changing a task\'s date re-dates the tasks after it; too early is refused; an overtaken manual start goes automatic', async () => {
    const f = await all(await card(A, deptA));
    let s: any = await ctrl.setTaskStart(f.id, id(f, 1), { start: '2026-12-03' }, A);
    assert.equal(dates(s), '1:12-03..12-08 2:12-09..12-14 3:12-15..12-18 4:12-01..12-03 5:12-19..12-20 6:12-01..12-05');
    assert.deepEqual([s.startDate, s.deliveryDate], ['2026-12-01', '2026-12-21']);
    await assert.rejects(ctrl.setTaskStart(f.id, id(f, 2), { start: '2026-12-05' }, A), /before Item 1 ends/);
    await assert.rejects(ctrl.setTaskStart(f.id, id(f, 2), { start: 'soon' }, A), /valid date/);
    s = await ctrl.setTaskStart(f.id, id(f, 2), { start: '2026-12-11' }, A);
    assert.equal(dates(s), '1:12-03..12-08 2:12-11..12-16 3:12-17..12-20 4:12-01..12-03 5:12-21..12-22 6:12-01..12-05', 'a manual later start');
    s = await ctrl.setTaskStart(f.id, id(f, 1), { start: '2026-12-10' }, A);
    assert.equal(dates(s), '1:12-10..12-15 2:12-16..12-21 3:12-22..12-25 4:12-01..12-03 5:12-26..12-27 6:12-01..12-05', 'Dyeing\'s manual start was overtaken');
    s = await ctrl.completeTask(f.id, id(s, 4), {}, A);
    await assert.rejects(ctrl.setTaskStart(f.id, id(s, 4), { start: '2026-12-05' }, A), /completed/);
    await assert.rejects(ctrl.setTaskStart(f.id, id(s, 1), { start: '2026-12-05' }, B), /not found/);
  });
});
