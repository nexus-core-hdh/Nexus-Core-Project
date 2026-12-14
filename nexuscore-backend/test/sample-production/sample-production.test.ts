// Sample Production Tracking (Phase 1), through the REAL SampleProductionController / SampleProductionService and
// SampleFlowService on the throwaway test database (migration 20261210000000_sample_production is
// applied there by prepare-test-db; applied to development 2026-12-10).
// Covers: per-process Unit / Planned Qty / QC flag from the template on Confirm, daily entries (Input = Good +
// Rejected + Rework, rework back to the same process), available-quantity gating by received handovers,
// handovers (direct follower only, partial, different units, cancel), the QC gate, Complete (short needs a
// reason) and Reopen, reversal corrections, idempotency, the flow lock under concurrent writes, company
// isolation, permissions on every route, the register's KPIs / filters, and the Sampling Flow / Sample Card
// actions that production records switch off (Next / Previous Step, Revise, card delete).
// Run: npm run test:sample-production
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PlmDefinitionsService } from '../../src/modules/plm/plm-definitions.service';
import { PlmOperationsService } from '../../src/modules/plm/plm-operations.service';
import { PlmCardsService } from '../../src/modules/plm/plm-cards.service';
import { SampleFlowService } from '../../src/modules/plm/sample-flow.service';
import { SampleProductionService, localToday } from '../../src/modules/plm/sample-production.service';
import { SampleProductionController } from '../../src/modules/plm/sample-production.controller';
import { SampleProductionExportService } from '../../src/modules/plm/sample-production-export.service';
import * as ExcelJS from 'exceljs';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { ALL_DAYS } from '../../src/modules/plm/working-days';
import { PERMISSIONS_KEY, PERMISSION_MODULE_KEY } from '../../src/common/decorators/permissions.decorator';

let prisma: PrismaService;
let flows: SampleFlowService;
let defs: PlmDefinitionsService;
let ctrl: SampleProductionController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
let keyN = 0;
const key = () => `sp-${RUN}-${++keyN}`;
type U = { id: string; companyId: string; branchId: string };
let A: U; let B: U;
let deptA: string; let deptB: string; let ST: string;
let unit: { pcs: number; kg: number; gone: number };
let tpl: { a: string; b: string };
let empA: string; let empB: string;
const today = localToday();

const card = async (u: U, departmentId: string) =>
  (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SPC'), sampleTypeId: ST, title: 'Production card', colorways: [{ swatchCardId: 'CW-1', colorName: 'Red' }], departmentId, branchId: u.branchId, createdBy: u.id } })).id;
/** A started flow: 1 Knitting (Pcs, Planned = Sample Qty 10) → 2 Washing (Kg, Planned 5 from the line, QC required) → 3 Packing (Pcs). */
const startFlow = async (u: U = A, extra: any = {}) => {
  const c = await card(u, u === A ? deptA : deptB);
  const f: any = await flows.createFlow(c, { requestKey: key(), templateId: u === A ? tpl.a : tpl.b, sampleTypeIds: [ST], startDate: '2026-12-01', sampleQuantity: 10, colorwayId: 'CW-1', ...extra }, u);
  const t = Object.fromEntries(f.tasks.map((x: any) => [x.itemNo, x.id])) as Record<number, string>;
  return { cardId: c, flowId: f.id as string, flow: f, t };
};
const proc = (d: any, taskId: string) => d.processes.find((p: any) => p.id === taskId);
const entry = (u: U, flowId: string, taskId: string, input: number, good: number, rejected = 0, rework = 0, extra: any = {}) =>
  ctrl.addEntry(flowId, { requestKey: key(), taskId, entryDate: today, inputQty: input, goodQty: good, rejectedQty: rejected, reworkQty: rework, ...extra }, u) as Promise<any>;
const handover = (u: U, flowId: string, from: string, to: string, qty: number) =>
  ctrl.issueHandover(flowId, { requestKey: key(), fromTaskId: from, toTaskId: to, qty, issuedOn: today }, u) as Promise<any>;
const receive = (u: U, flowId: string, handoverId: string, receivedQty: number, rejectedQty = 0) =>
  ctrl.receiveHandover(flowId, handoverId, { receivedQty, rejectedQty, receivedOn: today }, u) as Promise<any>;
const inspect = (u: U, flowId: string, taskId: string, result: 'pass' | 'fail', extra: any = {}) =>
  ctrl.addInspection(flowId, { requestKey: key(), taskId, result, inspectedOn: today, ...extra }, u) as Promise<any>;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  defs = new PlmDefinitionsService(prisma);
  const ops = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
  flows = new SampleFlowService(prisma, defs, ops, new CompanyCalendarService(prisma));
  const spSvc = new SampleProductionService(prisma);
  ctrl = new SampleProductionController(spSvc, prisma, new SampleProductionExportService(prisma, spSvc));

  const company = async () => (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const [ca, cb] = [await company(), await company()];
  for (const c of [ca, cb]) await new CompanyCalendarService(prisma).setWorkingDays(c, [...ALL_DAYS]);
  const [ba, bb] = [(await prisma.branch.create({ data: { companyId: ca, name: uniq('HQ') } })).id, (await prisma.branch.create({ data: { companyId: cb, name: uniq('HQ') } })).id];
  const user = async (companyId: string, branchId: string): Promise<U> => ({ id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId });
  A = await user(ca, ba); B = await user(cb, bb);
  deptA = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId: ba } })).id;
  deptB = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId: bb } })).id;
  empA = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Operator', departmentId: deptA, branchId: ba } })).id;
  empB = (await prisma.employeeCard.create({ data: { employeeNumber: uniq('E'), name: 'Operator', departmentId: deptB, branchId: bb } })).id;
  ST = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  const mkUnit = async (code: string, deleted = 0) => {
    const [r] = await prisma.$queryRaw<{ id: number }[]>(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "UnitName", "IsDeleted") VALUES (${code}, ${code}, ${deleted}) RETURNING "RecId" AS id`);
    return Number(r.id);
  };
  unit = { pcs: await mkUnit('Pcs'), kg: await mkUnit('Kg'), gone: await mkUnit('Old', 1) };
  const P = async (name: string) => (await prisma.processCard.create({ data: { code: uniq('P'), name } })).id;
  const P1 = await P('Knitting'); const P2 = await P('Washing'); const P3 = await P('Packing');
  const template = async (u: U, departmentId: string) => {
    const t = await prisma.plmTemplate.create({ data: { code: uniq('T'), name: 'Production', type: 'style-card', structure: {}, departmentId, isActive: true, branchId: u.branchId, createdBy: u.id } });
    // Saved through the real template-lines save, with each line's Unit and QC flag.
    await defs.upsertTemplateLines(t.id, [
      { sampleTypeId: ST, processId: P1, duration: 2, unitId: unit.pcs },
      { sampleTypeId: ST, processId: P2, duration: 2, previousOrderNo: '1', quantity: 5, unitId: unit.kg, inspectionRequired: true },
      { sampleTypeId: ST, processId: P3, duration: 1, previousOrderNo: '2', unitId: unit.pcs },
    ]);
    return t.id;
  };
  tpl = { a: await template(A, deptA), b: await template(B, deptB) };
});
after(async () => { await prisma.$disconnect(); });

describe('Sample Production — template lines and the flow\'s per-process plan', () => {
  test('template lines keep their Unit / QC flag; a save without them keeps the saved values; an unknown or deleted unit is refused', async () => {
    const t: any = await defs.getTemplate(tpl.a);
    assert.deepEqual(t.lines.map((l: any) => [l.unitCode, l.inspectionRequired]), [['Pcs', false], ['Kg', true], ['Pcs', false]]);
    // An older client re-saves the lines without the new fields (each with its id): nothing is cleared.
    await defs.upsertTemplateLines(tpl.a, t.lines.map((l: any) => ({ id: l.id, sampleTypeId: l.sampleTypeId, processId: l.processId, duration: l.duration, previousOrderNo: l.previousOrderNo, quantity: l.quantity })));
    const again: any = await defs.getTemplate(tpl.a);
    assert.deepEqual(again.lines.map((l: any) => [l.unitCode, l.inspectionRequired]), [['Pcs', false], ['Kg', true], ['Pcs', false]]);
    await assert.rejects(defs.upsertTemplateLines(tpl.a, [{ sampleTypeId: ST, unitId: 99999999 }]), /not one of this company's units/);
    await assert.rejects(defs.upsertTemplateLines(tpl.a, [{ sampleTypeId: ST, unitId: unit.gone }]), /not one of this company's units/);
    await assert.rejects(defs.upsertTemplateLines(tpl.a, [{ sampleTypeId: ST, unitId: 'abc' }]), /Unknown unit/);
    // …and the refused saves changed nothing.
    assert.equal(((await defs.getTemplate(tpl.a)) as any).lines.length, 3);
  });

  test('Confirm copies each line\'s Unit / QC flag; Planned Qty = the line Qty, else the Sample Quantity for a piece unit; choices override', async () => {
    const { flow } = await startFlow();
    assert.deepEqual(flow.tasks.map((t: any) => [t.itemNo, t.unitCode, t.plannedQty, t.inspectionRequired]), [[1, 'Pcs', 10, false], [2, 'Kg', 5, true], [3, 'Pcs', 10, false]]);
    assert.equal(flow.hasProduction, false);
    const lines: any = await flows.templateForFlow(await card(A, deptA), tpl.a, A);
    assert.equal(lines.production, true);
    const l2 = lines.lines.find((l: any) => l.itemNo === 2);
    const { flow: chosen } = await startFlow(A, { tasks: [{ key: l2.key, unitId: unit.pcs, plannedQty: '7.5', inspectionRequired: false }] });
    const c2 = chosen.tasks.find((t: any) => t.itemNo === 2);
    assert.deepEqual([c2.unitCode, c2.plannedQty, c2.inspectionRequired], ['Pcs', 7.5, false]);
    await assert.rejects(startFlow(A, { tasks: [{ key: l2.key, plannedQty: -1 }] }), /Planned Qty must be more than 0/);
    await assert.rejects(startFlow(A, { tasks: [{ key: l2.key, plannedQty: 1.2345 }] }), /at most 3 decimals/);
  });

  test('Plan: a process\'s Unit can\'t change once quantities were recorded in it; Planned Qty can', async () => {
    const { flowId, t } = await startFlow();
    let d: any = await ctrl.setPlan(flowId, t[1], { unitId: unit.kg, plannedQty: 12 }, A);
    assert.deepEqual([proc(d, t[1]).unitCode, proc(d, t[1]).plannedQty], ['Kg', 12]);
    await entry(A, flowId, t[1], 2, 2);
    await assert.rejects(ctrl.setPlan(flowId, t[1], { unitId: unit.pcs }, A), /its Unit can't change/);
    d = await ctrl.setPlan(flowId, t[1], { plannedQty: 3 }, A);
    assert.equal(proc(d, t[1]).plannedQty, 3);
    assert.ok(d.audit.some((a: any) => a.action === 'plan' && a.details.before.plannedQty === 12));
  });
});

describe('Sample Production — daily entries, handovers and available quantity', () => {
  test('Input = Good + Rejected + Rework; rework returns to the same process; a following process only uses what it received', async () => {
    const { flowId, t } = await startFlow();
    await assert.rejects(entry(A, flowId, t[1], 10, 7, 1, 1), /must equal the Input Qty/);
    await assert.rejects(entry(A, flowId, t[1], 0, 0), /Input Qty must be more than 0/);
    await assert.rejects(entry(A, flowId, t[2], 1, 1), /Only 0 Kg is available/);
    await assert.rejects(ctrl.addEntry(flowId, { requestKey: key(), taskId: t[1], entryDate: '2999-01-01', inputQty: 1, goodQty: 1 }, A), /can't be in the future/);
    await assert.rejects(entry(A, flowId, t[1], 1, 1, 0, 0, { employeeId: empB }), /not one of this company's employees/);
    let d = await entry(A, flowId, t[1], 10, 7, 1, 2, { employeeId: empA, shift: 'A', machine: 'K-1' });
    assert.equal(proc(d, t[1]).status, 'started');
    assert.equal(proc(d, t[1]).actualStart, today);
    d = await entry(A, flowId, t[1], 2, 2); // the 2 reworked pieces, reprocessed
    const p1 = proc(d, t[1]);
    assert.deepEqual([p1.input, p1.good, p1.rejected, p1.rework, p1.pending, p1.handoverable], [12, 9, 1, 2, 1, 9]);
    assert.equal(p1.available, null); // a first process is not gated

    // Handovers: only to the process that directly follows; never more than the good output not yet handed over.
    await assert.rejects(handover(A, flowId, t[1], t[3], 1), /does not follow Item 1/);
    await assert.rejects(handover(A, flowId, t[1], t[2], 9.5), /Only 9 Pcs of good output/);
    d = await handover(A, flowId, t[1], t[2], 6);
    const h = d.handovers[0];
    assert.equal(proc(d, t[2]).awaitingReceipt, 6);
    assert.equal(d.overview.awaitingReceipt, true);
    await assert.rejects(entry(A, flowId, t[2], 1, 1), /Only 0 Kg is available/); // issued, not yet received
    // A different unit: the receiver records its own count (Kg), checked only for Accepted + Rejected = Received.
    await assert.rejects(ctrl.receiveHandover(flowId, h.id, { receivedQty: 3, acceptedQty: 3, rejectedQty: 1, receivedOn: today }, A), /must equal the Received Qty/);
    d = await receive(A, flowId, h.id, 3.2, 0.2);
    assert.deepEqual([proc(d, t[2]).received, proc(d, t[2]).receiptRejected, proc(d, t[2]).available], [3, 0.2, 3]);
    await assert.rejects(receive(A, flowId, h.id, 1), /already received/);
    await assert.rejects(ctrl.cancelHandover(flowId, h.id, {}, A), /received handover can't be cancelled/);
    await assert.rejects(entry(A, flowId, t[2], 3.5, 3.5), /Only 3 Kg is available/);
    d = await entry(A, flowId, t[2], 3, 2, 0, 1);
    assert.equal(proc(d, t[2]).available, 1); // 3 received − 3 used + 1 rework
    d = await entry(A, flowId, t[2], 1, 1);
    assert.equal(proc(d, t[2]).available, 0);
    assert.equal(proc(d, t[2]).state, 'in-progress');

    // A cancelled handover gives its quantity back to the sender.
    d = await handover(A, flowId, t[1], t[2], 2);
    const h2 = d.handovers.find((x: any) => x.status === 'issued');
    assert.equal(proc(d, t[1]).handoverable, 1);
    d = await ctrl.cancelHandover(flowId, h2.id, { reason: 'Wrong batch' }, A);
    assert.equal(proc(d, t[1]).handoverable, 3);
    assert.equal(d.overview.awaitingReceipt, false);
    assert.deepEqual(d.audit.map((a: any) => a.action).filter((x: string) => x.startsWith('handover')).sort(), ['handover-cancelled', 'handover-issued', 'handover-issued', 'handover-received']);
  });

  test('same unit: the receiver can\'t receive more than was handed over', async () => {
    const { flowId, t } = await startFlow();
    await ctrl.setPlan(flowId, t[2], { unitId: unit.pcs }, A);
    await entry(A, flowId, t[1], 4, 4);
    const d = await handover(A, flowId, t[1], t[2], 4);
    await assert.rejects(receive(A, flowId, d.handovers[0].id, 5), /Only 4 Pcs was handed over/);
    assert.equal(proc(await receive(A, flowId, d.handovers[0].id, 4), t[2]).received, 4);
  });

  test('a correction is a reversal entry (with a reason), never an edit; not twice, not past what was handed over', async () => {
    const { flowId, t } = await startFlow();
    let d = await entry(A, flowId, t[1], 5, 5);
    const first = d.entries[0];
    d = await entry(A, flowId, t[1], 3, 3);
    const second = d.entries.find((e: any) => e.id !== first.id);
    await handover(A, flowId, t[1], t[2], 4);
    await assert.rejects(ctrl.reverseEntry(flowId, first.id, {}, A), /Give a reason/);
    await assert.rejects(ctrl.reverseEntry(flowId, first.id, { reason: 'typo' }, A), /already handed over/); // 8 − 5 < 4
    d = await ctrl.reverseEntry(flowId, second.id, { reason: 'Counted twice' }, A);
    assert.deepEqual([proc(d, t[1]).input, proc(d, t[1]).good], [5, 5]);
    const rev = d.entries.find((e: any) => e.reversalOf === second.id);
    assert.deepEqual([rev.inputQty, rev.goodQty, rev.reason], [-3, -3, 'Counted twice']);
    assert.equal(d.entries.find((e: any) => e.id === second.id).reversed, true);
    await assert.rejects(ctrl.reverseEntry(flowId, second.id, { reason: 'again' }, A), /already reversed/);
    await assert.rejects(ctrl.reverseEntry(flowId, rev.id, { reason: 'undo' }, A), /can't itself be reversed/);
    // The database refuses an edit-by-SQL that breaks the quantity rule, too.
    await assert.rejects(prisma.$executeRaw(Prisma.sql`UPDATE "SampleProductionEntry" SET "goodQty" = 99 WHERE id = ${first.id}`));
  });
});

describe('Sample Production — QC gate, Complete and Reopen', () => {
  test('a required inspection must pass before handover / complete; a failed one blocks until a later pass', async () => {
    const { flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 10, 10);
    let d = await handover(A, flowId, t[1], t[2], 10);
    await receive(A, flowId, d.handovers[0].id, 5);
    await entry(A, flowId, t[2], 5, 5);
    await assert.rejects(handover(A, flowId, t[2], t[3], 1), /needs a passing inspection before it hands over/);
    await assert.rejects(ctrl.complete(flowId, t[2], {}, A), /needs a passing inspection before it can be completed/);
    await assert.rejects(inspect(A, flowId, t[2], 'fail'), /Describe the defect/);
    d = await inspect(A, flowId, t[2], 'fail', { defectCategory: 'Shrinkage', inspectorId: empA, checklist: [{ item: 'Shade', ok: true }, { item: 'Size', ok: false, note: '-3%' }] });
    assert.equal(proc(d, t[2]).state, 'blocked');
    assert.equal(d.overview.status, 'blocked');
    const reg: any = await ctrl.register({ status: 'blocked' } as any, A);
    assert.ok(reg.rows.some((r: any) => r.flowId === flowId));
    await assert.rejects(handover(A, flowId, t[2], t[3], 1), /latest inspection of this process failed/);
    d = await inspect(A, flowId, t[2], 'pass');
    assert.equal(proc(d, t[2]).gateOpen, true);
    d = await handover(A, flowId, t[2], t[3], 5);
    assert.equal(d.inspections.length, 2);
    assert.deepEqual(d.inspections[0].checklist, [{ item: 'Shade', ok: true, note: null }, { item: 'Size', ok: false, note: '-3%' }]);
  });

  test('Complete any time: short of Planned needs a reason; not while a handover to it waits; Reopen needs a reason', async () => {
    const { flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 9, 9);
    await assert.rejects(ctrl.complete(flowId, t[1], {}, A), /short of Planned .* give a reason/);
    let d: any = await ctrl.complete(flowId, t[1], { reason: 'One piece kept for the archive' }, A);
    const p1 = proc(d, t[1]);
    assert.deepEqual([p1.status, p1.closeReason, p1.actualEnd, p1.pending], ['completed', 'One piece kept for the archive', today, 1]);
    assert.ok(p1.completedBy);
    await assert.rejects(entry(A, flowId, t[1], 1, 1), /completed; reopen it/);
    await assert.rejects(ctrl.complete(flowId, t[1], { reason: 'x' }, A), /already completed/);
    // A completed process can still hand over its good output.
    d = await handover(A, flowId, t[1], t[2], 9);
    await inspect(A, flowId, t[2], 'pass'); // item 2 needs QC; that gate is checked first
    await assert.rejects(ctrl.complete(flowId, t[2], { reason: 'x' }, A), /still waiting to be received/);
    await assert.rejects(ctrl.reopen(flowId, t[1], {}, A), /Give a reason to reopen/);
    d = await ctrl.reopen(flowId, t[1], { reason: 'One more piece found' }, A);
    assert.deepEqual([proc(d, t[1]).status, proc(d, t[1]).closeReason, proc(d, t[1]).actualEnd], ['started', null, null]);
    assert.deepEqual(d.audit.slice(0, 2).map((a: any) => a.action), ['reopened', 'inspection']);
  });
});

describe('Sample Production — safety: idempotency, the flow lock, company isolation, permissions', () => {
  test('the same request key writes once (a retried click); on another flow it is refused', async () => {
    const a = await startFlow(); const b = await startFlow();
    const body = { requestKey: key(), taskId: a.t[1], entryDate: today, inputQty: 2, goodQty: 2 };
    await ctrl.addEntry(a.flowId, body, A);
    const d: any = await ctrl.addEntry(a.flowId, body, A);
    assert.equal(d.entries.length, 1);
    await assert.rejects(ctrl.addEntry(b.flowId, { ...body, taskId: b.t[1] }, A), /already used for another flow/);
    await assert.rejects(ctrl.addEntry(a.flowId, { ...body, requestKey: undefined }, A), /request key is required/);
  });

  test('two users using the same available quantity at once: one wins, the other is refused (no over-use)', async () => {
    const { flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 4, 4);
    const d = await handover(A, flowId, t[1], t[2], 4);
    await receive(A, flowId, d.handovers[0].id, 4);
    const results = await Promise.allSettled([entry(A, flowId, t[2], 3, 3), entry(A, flowId, t[2], 3, 3), entry(A, flowId, t[2], 3, 3)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of results.filter((x) => x.status === 'rejected') as PromiseRejectedResult[]) assert.match(r.reason.message, /Only 1 Kg is available/);
    const [{ input }] = await prisma.$queryRaw<{ input: number }[]>(Prisma.sql`SELECT sum("inputQty")::float AS input FROM "SampleProductionEntry" WHERE "taskId" = ${t[2]}`);
    assert.equal(input, 3);
  });

  test('another company can\'t see or write a flow; its register shows only its own flows', async () => {
    const a = await startFlow(A);
    const b = await startFlow(B);
    await entry(A, a.flowId, a.t[1], 1, 1);
    await assert.rejects(ctrl.detail(a.flowId, B), /Sampling flow not found/);
    await assert.rejects(entry(B, a.flowId, a.t[1], 1, 1), /Sampling flow not found/);
    await assert.rejects(ctrl.setPlan(a.flowId, a.t[1], { plannedQty: 1 }, B), /Sampling flow not found/);
    await assert.rejects(ctrl.complete(a.flowId, a.t[1], { reason: 'x' }, B), /Sampling flow not found/);
    await assert.rejects(entry(A, b.flowId, b.t[1], 1, 1), /Sampling flow not found/);
    // A task of another flow can't be written through this flow.
    await assert.rejects(entry(A, a.flowId, b.t[1], 1, 1), /Process not found on this flow/);
    const ra: any = await ctrl.register({ pageSize: 100 } as any, A);
    const rb: any = await ctrl.register({ pageSize: 100 } as any, B);
    assert.ok(ra.rows.some((r: any) => r.flowId === a.flowId) && !ra.rows.some((r: any) => r.flowId === b.flowId));
    assert.ok(rb.rows.some((r: any) => r.flowId === b.flowId) && !rb.rows.some((r: any) => r.flowId === a.flowId));
    assert.equal(rb.kpis.total, rb.total);
  });

  test('every route needs an explicit sample-production permission (only "access" is open to any signed-in user)', () => {
    const proto = SampleProductionController.prototype as any;
    assert.equal(Reflect.getMetadata(PERMISSION_MODULE_KEY, SampleProductionController).module, 'sample-production');
    const expected: Record<string, string> = {
      register: 'read', export: 'read', detail: 'read', setPlan: 'plan', addEntry: 'entry', reverseEntry: 'correct', issueHandover: 'handover',
      receiveHandover: 'handover', cancelHandover: 'handover', addInspection: 'inspect', complete: 'complete', reopen: 'complete',
      tna: 'read', tnaExport: 'read', replanPreview: 'read', replan: 'plan',
    };
    for (const [m, action] of Object.entries(expected)) {
      assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto[m]), [{ module: 'sample-production', action }], m);
    }
    const routes = Object.getOwnPropertyNames(proto).filter((m) => m !== 'constructor');
    assert.deepEqual(routes.filter((m) => !(m in expected)), ['access']);
  });
});

describe('Sample Production — the register', () => {
  test('KPIs and status / search / process filters; pagination', async () => {
    const a = await startFlow(); const b = await startFlow();
    await entry(A, b.flowId, b.t[1], 1, 1);
    const sn = (await prisma.sampleCard.findUnique({ where: { id: a.cardId } }))!.sampleNumber;
    const one: any = await ctrl.register({ search: sn } as any, A);
    assert.deepEqual(one.rows.map((r: any) => r.flowId), [a.flowId]);
    assert.equal(one.rows[0].status, 'not-started');
    assert.equal(one.rows[0].currentProcess, 'Knitting');
    const inProd: any = await ctrl.register({ status: 'in-production', pageSize: 100 } as any, A);
    assert.ok(inProd.rows.some((r: any) => r.flowId === b.flowId) && !inProd.rows.some((r: any) => r.flowId === a.flowId));
    const all: any = await ctrl.register({ pageSize: 5 } as any, A);
    assert.ok(all.rows.length <= 5);
    assert.equal(all.kpis.total, all.kpis.notStarted + all.kpis.inProduction + all.kpis.completed + all.kpis.blocked);
    await assert.rejects(ctrl.register({ status: 'nonsense' } as any, A), /Unknown status filter/);
    await assert.rejects(ctrl.register({ from: '2026-13-01' } as any, A), /not a real date|must be a date/);
    // The planned dates are in the past (start 2026-12-01), so an unfinished flow shows as delayed.
    if (today > '2026-12-03') assert.equal(one.rows[0].delayed, true);
  });

  test('a row carries its quantity, the flow\'s Sample Type (from the PLM Template) and revisions; type tabs, charts and "all" rows', async () => {
    const a = await startFlow(); await startFlow();
    const sn = (await prisma.sampleCard.findUnique({ where: { id: a.cardId } }))!.sampleNumber;
    const one: any = await ctrl.register({ search: sn } as any, A);
    assert.deepEqual([one.rows[0].sampleQuantity, one.rows[0].sampleType, one.rows[0].sampleTypeIds, one.rows[0].revisions, one.rows[0].completedOn], [10, 'Proto', [ST], 0, null]);
    const all: any = await ctrl.register({ pageSize: 'all' } as any, A);
    assert.equal(all.rows.length, all.total, '"all" returns every filtered row');
    const tab = all.typeCounts.find((t: any) => t.id === ST);
    assert.equal(tab.count, all.total, 'every flow of this company is a Proto flow');
    const proto: any = await ctrl.register({ sampleTypeId: ST, pageSize: 100 } as any, A);
    assert.equal(proto.kpis.total, all.kpis.total);
    const none: any = await ctrl.register({ sampleTypeId: 'no-such-type' } as any, A);
    assert.deepEqual([none.total, none.kpis.total, none.typeCounts.find((t: any) => t.id === ST).count], [0, 0, tab.count], 'the tabs keep their counts; the chosen type narrows the rest');
    const week: any = await ctrl.register({ from: '2026-11-30', to: '2026-12-06' } as any, A);
    assert.deepEqual(week.charts.trend.map((w: any) => [w.weekStart, w.started]), [['2026-11-30', week.kpis.total]], 'every flow here started 2026-12-01 (Monday 30 Nov week)');
    assert.ok(Array.isArray(week.charts.customers) && week.charts.customers.length <= 5);
  });
  test('Export: Excel has the summary + every sheet for the filtered samples (or one sample); PDF is a PDF; a bad format is refused', async () => {
    const { flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 4, 3, 1);
    const sn = (await prisma.sampleFlow.findUnique({ where: { id: flowId }, include: { sampleCard: true } }) as any).sampleCard.sampleNumber;
    const res = () => { const r: any = { headers: {} as any, body: null as any }; r.set = (h: any) => Object.assign(r.headers, h); r.send = (b: any) => { r.body = b; }; return r; };
    const x = res();
    await ctrl.export({ flowIds: flowId, format: 'xlsx' } as any, A, x);
    assert.match(x.headers['Content-Disposition'], new RegExp(`sample-${sn}-.*\.xlsx`));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Samples', 'Process Details', 'Daily Entries', 'Handovers', 'Inspections', 'Audit Trail']);
    const data = (name: string) => { const rows: any[][] = []; wb.getWorksheet(name)!.eachRow((r, i) => { if (i > 6) rows.push((r.values as any[]).slice(1)); }); return rows; };
    assert.deepEqual(data('Samples').map((r) => r[1]), [sn], 'only the asked sample');
    const [{ n: tasks }] = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM "SampleFlowTask" WHERE "flowId" = ${flowId} AND status <> 'cancelled'`);
    assert.equal(data('Process Details').length, tasks, 'one row per process');
    assert.ok(data('Process Details').every((r) => r[0] === sn));
    const e = data('Daily Entries');
    assert.deepEqual([e.length, e[0][6], e[0][7], e[0][8]], [1, 4, 3, 1], 'the entry with its Input / Good / Rejected');
    assert.ok(data('Audit Trail').length >= 1);
    const summary = new Map(data('Summary').map((r) => [r[0], r[1]]));
    assert.equal(summary.get('Samples'), 1);
    const p = res();
    await ctrl.export({ search: sn, format: 'pdf' } as any, A, p);
    assert.equal(p.headers['Content-Type'], 'application/pdf');
    assert.equal(Buffer.from(p.body).subarray(0, 5).toString(), '%PDF-');
    await assert.rejects(ctrl.export({ format: 'csv' } as any, A, res()), /xlsx or pdf/);
    const other = res();
    await ctrl.export({ flowIds: flowId, format: 'xlsx' } as any, B, other);
    const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(other.body);
    let n = 0; wb2.getWorksheet('Samples')!.eachRow((_r, i) => { if (i > 6) n++; });
    assert.equal(n, 1, 'another company gets only the "nothing recorded" line, never this sample');
    assert.notEqual(String(wb2.getWorksheet('Samples')!.getRow(7).getCell(2).value ?? ''), sn);
  });
});

describe('Sample Production — what production records switch off in the Sampling Flow', () => {
  test('Next / Previous Step, Revise and Sample Card delete are refused once a flow has production records; unchanged before', async () => {
    const { flowId, t, cardId, flow } = await startFlow();
    // Before any production record: Next Step still works (the existing flow behaviour).
    const n: any = await flows.nextStep(flowId, A, today);
    assert.equal(n.hasProduction, false);
    await flows.previousStep(flowId, A);
    await entry(A, flowId, t[1], 1, 1);
    const f: any = await flows.getFlow(flowId);
    assert.equal(f.hasProduction, true);
    await assert.rejects(flows.nextStep(flowId, A, today), /tracked in Sample Production/);
    await assert.rejects(flows.previousStep(flowId, A), /tracked in Sample Production/);
    await assert.rejects(
      flows.createFlow(cardId, { requestKey: key(), templateId: tpl.a, sampleTypeIds: [ST], startDate: '2026-12-01', sampleQuantity: 10, colorwayId: 'CW-1', previousFlowId: flowId } as any, A),
      /already has production records/);
    const cards = new PlmCardsService(prisma, {} as any, {} as any, {} as any);
    await assert.rejects(cards.deleteSampleCard(cardId), /has Sample Production records/);
    // Nothing was changed by the refusals.
    assert.equal((await prisma.sampleFlow.findUnique({ where: { id: flowId } }))!.status, 'active');
    assert.ok(await prisma.sampleCard.findUnique({ where: { id: cardId } }));
    assert.equal(flow.version, (await prisma.sampleFlow.findUnique({ where: { id: flowId } }))!.version);
  });

  test('a card whose flows have no production records can still be deleted', async () => {
    const { cardId } = await startFlow();
    const cards = new PlmCardsService(prisma, {} as any, {} as any, {} as any);
    await cards.deleteSampleCard(cardId);
    assert.equal(await prisma.sampleCard.findUnique({ where: { id: cardId } }), null);
  });
});

describe('Sample Production — TNA Sheet, Gantt data and Re-plan following processes', () => {
  const res = () => { const r: any = { headers: {} as any, body: null as any }; r.set = (h: any) => Object.assign(r.headers, h); r.send = (b: any) => { r.body = b; }; return r; };

  test('TNA data: one sample per flow with every process (planned / actual / state / delay); another company sees none of it', async () => {
    const { cardId, flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 4, 4);
    const sn = (await prisma.sampleCard.findUnique({ where: { id: cardId } }))!.sampleNumber;
    const r: any = await ctrl.tna({ search: sn } as any, A);
    assert.equal(r.samples.length, 1);
    const s = r.samples[0];
    assert.equal(s.flowId, flowId);
    assert.deepEqual(s.processes.map((p: any) => [p.itemNo, p.name, p.previousItemNo ?? null]), [[1, 'Knitting', null], [2, 'Washing', 1], [3, 'Packing', 2]]);
    const k = s.processes[0];
    assert.equal(k.state, 'in-progress');
    assert.equal(k.actualStart, today);
    assert.equal(k.actualEnd, null);
    assert.ok(k.plannedStart && k.plannedEnd && typeof k.plannedDuration === 'number');
    assert.equal(s.processes[1].state, 'planned');
    const rb: any = await ctrl.tna({ search: sn } as any, B);
    assert.equal(rb.samples.length, 0);
  });

  test('TNA Sheet export: the sheet has one row per sample and a column group per process; Process Details lists every process', async () => {
    const { cardId } = await startFlow();
    const sn = (await prisma.sampleCard.findUnique({ where: { id: cardId } }))!.sampleNumber;
    const x = res();
    await ctrl.tnaExport({ search: sn } as any, A, x);
    assert.match(x.headers['Content-Disposition'], /sample-tna-sheet-.*\.xlsx/);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Sample TNA Sheet', 'Process Details']);
    const ws = wb.getWorksheet('Sample TNA Sheet')!;
    const groups = (ws.getRow(5).values as any[]).map((v) => String(v ?? '')).join('|');
    for (const p of ['KNITTING', 'WASHING', 'PACKING']) assert.ok(groups.toUpperCase().includes(p), p);
    const texts: string[] = []; ws.eachRow((row, i) => { if (i > 6) texts.push((row.values as any[]).map((v) => String(v ?? '')).join('|')); });
    assert.equal(texts.length, 1);
    assert.ok(texts[0].includes(sn));
    let details = 0; wb.getWorksheet('Process Details')!.eachRow((r, i) => { if (i > 1) { details++; assert.ok((r.values as any[]).map(String).includes(sn)); } });
    assert.equal(details, 3);
  });

  test('Re-plan: a late process pushes the not-started followers (durations kept), Delivery follows; only after confirming the previewed version', async () => {
    const { flowId, t } = await startFlow();
    await entry(A, flowId, t[1], 2, 2); // Knitting started (its planned dates are in the past)
    const before = await prisma.sampleFlowTask.findMany({ where: { flowId }, orderBy: { itemNo: 'asc' } });
    const flowBefore = (await prisma.sampleFlow.findUnique({ where: { id: flowId } }))!;
    const p: any = await ctrl.replanPreview(flowId, A);
    assert.equal(p.active, true);
    if (today <= '2026-12-05') return; // the planned dates aren't late yet on this clock
    assert.deepEqual(p.changes.map((c: any) => [c.itemNo, c.processName, c.afterName]), [[2, 'Washing', 'Knitting'], [3, 'Packing', 'Washing']]);
    for (const c of p.changes) assert.ok(c.to.start > c.from.start && c.shiftDays > 0);
    assert.ok(p.deliveryDate.to > String(p.deliveryDate.from ?? ''));
    // The preview wrote nothing.
    const still = await prisma.sampleFlowTask.findMany({ where: { flowId }, orderBy: { itemNo: 'asc' } });
    assert.deepEqual(still.map((x) => [x.plannedStart, x.plannedEnd]), before.map((x) => [x.plannedStart, x.plannedEnd]));
    await assert.rejects(ctrl.replan(flowId, {}, A), /Preview the re-plan first/);
    await assert.rejects(ctrl.replan(flowId, { version: 'stale' }, A), (e: any) => e.status === 409 && !!e.response?.preview);
    await assert.rejects(ctrl.replanPreview(flowId, B), /Sampling flow not found/);
    await assert.rejects(ctrl.replan(flowId, { version: p.version }, B), /Sampling flow not found/);
    const r: any = await ctrl.replan(flowId, { version: p.version }, A);
    assert.equal(r.applied, 2);
    const after = await prisma.sampleFlowTask.findMany({ where: { flowId }, orderBy: { itemNo: 'asc' } });
    const d = (x: any) => (x ? new Date(x).toISOString().slice(0, 10) : null);
    assert.deepEqual([d(after[0].plannedStart), d(after[0].plannedEnd)], [d(before[0].plannedStart), d(before[0].plannedEnd)], 'the late process itself keeps its plan');
    assert.deepEqual(after.slice(1).map((x) => [d(x.plannedStart), d(x.plannedEnd)]), p.changes.map((c: any) => [c.to.start, c.to.end]));
    assert.deepEqual(after.map((x) => [d(x.actualStart), d(x.actualEnd)]), before.map((x) => [d(x.actualStart), d(x.actualEnd)]), 'actual dates never change');
    const flowAfter = (await prisma.sampleFlow.findUnique({ where: { id: flowId } }))!;
    assert.equal(d(flowAfter.deliveryDate), p.deliveryDate.to);
    assert.notEqual(d(flowAfter.deliveryDate), d(flowBefore.deliveryDate));
    const [audit] = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT details FROM "SampleProductionAudit" WHERE "flowId" = ${flowId} AND action = 'replan'`);
    assert.equal(audit.details.moved.length, 2);
    // Nothing left to move; the same version can't be applied twice.
    const again: any = await ctrl.replanPreview(flowId, A);
    assert.equal(again.changes.length, 0);
    await assert.rejects(ctrl.replan(flowId, { version: p.version }, A), (e: any) => e.status === 409);
  });
});
