// Production TNA — the REAL ProductionTnaService over the throwaway test database, together with the real Production
// Tracking / Production Plan services it builds on: create / edit / reorder / delete a TNA, assign it to Production
// Orders (plan generated, an existing plan replaced only after confirmation), actuals from Order Manufacturing Entry,
// statuses, several orders on one template, history unchanged after template edits, On Hold, permissions metadata,
// company isolation, and that nothing here writes a production entry.
// Run: npm run test:production-tna (prepares the throwaway database first).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { CompanyCalendarService } from '../../src/modules/company/company-calendar.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { CuttingCardService } from '../../src/modules/legacy-erp/cutting-card.service';
import { PackingListService } from '../../src/modules/legacy-erp/packing-list.service';
import { FabricYarnRequirementsService } from '../../src/modules/legacy-erp/fabric-yarn-requirements.service';
import { FabricYarnRecipeService } from '../../src/modules/legacy-erp/fabric-yarn-recipe.service';
import { FabricPlanningService } from '../../src/modules/legacy-erp/fabric-planning.service';
import { YarnRequirementReportService } from '../../src/modules/legacy-erp/yarn-requirement-report.service';
import { ProcessFollowUpService } from '../../src/modules/legacy-erp/process-follow-up.service';
import { DyeingFollowUpService } from '../../src/modules/legacy-erp/dyeing-follow-up.service';
import { ProductionPlanService } from '../../src/modules/legacy-erp/production-plan.service';
import { ProductionTrackingService } from '../../src/modules/legacy-erp/production-tracking.service';
import { ProductionTnaService } from '../../src/modules/legacy-erp/production-tna.service';
import { ProductionTnaController } from '../../src/modules/legacy-erp/production-tna.controller';
import { ProductionTnaExportService } from '../../src/modules/legacy-erp/production-tna-export.service';
import * as ExcelJS from 'exceljs';
import { PERMISSIONS_KEY } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let plans: ProductionPlanService;
let tracking: ProductionTrackingService;
let tna: ProductionTnaService;
let exporter: ProductionTnaExportService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
let USER: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const asB = <T>(fn: () => Promise<T>) => runAsLegacyCompany(B, fn);
const pad = (n: number) => String(n).padStart(2, '0');
const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
let knit: number, sew: number, pack: number, extra: number;
let resource: number;
let customer: number;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const workOrders = new WorkOrderService(prisma, audit, null as any);
  const requirements = new FabricYarnRequirementsService(prisma, workOrders, new FabricYarnRecipeService(prisma, null as any, null as any), audit);
  const cutting = new CuttingCardService(prisma, workOrders, requirements, null as any, audit);
  const packing = new PackingListService(prisma, cutting, workOrders);
  const planning = new FabricPlanningService(prisma, workOrders, requirements, null as any);
  plans = new ProductionPlanService(prisma, workOrders);
  tracking = new ProductionTrackingService(prisma, workOrders, cutting, new ProcessFollowUpService(prisma), packing,
    new YarnRequirementReportService(prisma, requirements, planning), new DyeingFollowUpService(prisma), plans);
  const calendar = new CompanyCalendarService(prisma);
  tna = new ProductionTnaService(prisma, audit, calendar, workOrders, tracking, plans);
  exporter = new ProductionTnaExportService(prisma, tna);

  const company = await prisma.company.create({ data: { name: `TNA Co ${RUN}` } });
  USER = (await prisma.user.create({ data: { companyId: company.id, name: 'tna tester', email: `tna-${RUN}@test.invalid`, password: 'x' } })).id;
  await calendar.setWorkingDays(company.id, [0, 1, 2, 3, 4, 5, 6]); // every day working → dates easy to check
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId: company.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${company.id}-b`, legacyCompanyId: bId, workplaceId: bWp };
  const process = async (name: string) => one(Prisma.sql`INSERT INTO "MA_Process" ("ProcessCode", "ProcessName", "IsDeleted") VALUES (${uniq('P').slice(0, 20)}, ${`${name} ${RUN}`}, 0) RETURNING "RecId" as id`);
  knit = await process('Knitting'); sew = await process('Sewing'); pack = await process('Packing'); extra = await process('Washing');
  resource = await one(Prisma.sql`INSERT INTO "MA_Resource" ("CompanyId", "ResourceCode", "Explanation", "InUse", "IsDeleted") VALUES (1, ${uniq('R').slice(0, 25)}, 'Azhar Mahmood', 1, 0) RETURNING "RecId"::int as id`);
  customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CurrentAccountType", "IsDeleted") VALUES (1, ${uniq('C')}, 'TNA Buyer', 1, 0) RETURNING "RecId" as id`);
});
after(async () => { await prisma.$disconnect(); });

/** A Work Order (company 1) with Manufacturing Quantities of one colour (M/L = 50/50) and an entry() helper. */
async function order() {
  const no = uniq('W/O');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "WorkOrderDate", "DeliveryDate", "CurrentAccountId", "IsDeleted")
    VALUES (1, ${no}, ${day(-20)}::date, ${day(30)}::date, ${customer}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  const variant: Record<string, number> = {};
  for (const [i, size] of (['M', 'L'] as const).entries()) {
    variant[size] = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`NAVY‖${size}`}, 50, ${i + 1}, 0) RETURNING "RecId" as id`);
  }
  const factory = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('F')}, 'Factory', 0) RETURNING "RecId" as id`);
  const entry = async (processId: number, inOut: 1 | 2, m: number, l: number, date: string) => {
    const pid = await one(Prisma.sql`
      INSERT INTO "MA_WorkOrderProduction" ("WorkOrderItemId", "ProcessId", "CurrentAccountId", "InOut", "IsRepair", "ProductionType", "ProductionDate", "IsDeleted")
      VALUES (${itemId}, ${processId}, ${factory}, ${inOut}, 0, 1, ${date}::date, 0) RETURNING "RecId" as id`);
    for (const [size, q] of [['M', m], ['L', l]] as const) {
      await prisma.$executeRaw`INSERT INTO "MA_WorkOrderProductionVariant" ("WorkOrderProductionId", "WorkOrderItemVariantId", "Quantity", "IsDeleted") VALUES (${pid}, ${variant[size]}, ${q}, 0)`;
    }
  };
  return { id, no, entry };
}

const baseLines = () => [
  { processId: knit, activityExplanation: 'Knitting', durationDays: 2, resourceId: resource },
  { processId: sew, activityExplanation: 'Stitching', durationDays: 3, previousOrderNo: '1' },
  { processId: pack, activityExplanation: 'Packing', durationDays: 1, previousOrderNo: '2', capacity: 500, specialCode: 'PK' },
];
const planOf = async (woId: number) => (await asA(() => plans.get(woId))).rows;
const trackingOf = async (woId: number) => (await asA(() => tna.trackingReport({ workOrderId: woId }))).orders[0];
const productionCount = async () => Number((await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "MA_WorkOrderProduction"`)[0].n);

describe('Production TNA (test database)', () => {
  let tnaId: number;
  let wo1: Awaited<ReturnType<typeof order>>;
  let wo2: Awaited<ReturnType<typeof order>>;

  test('1. create a TNA: auto TNA No., lines in order with their masters, audit trail; validation', async () => {
    await assert.rejects(asA(() => tna.create({ explanation: '', lines: baseLines() }, USER)), /Explanation is required/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: 999999999 }] }, USER)), /Row 1: Process not found/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', lines: [{ processId: knit }, { processId: knit }] }, USER)), /already on row 1/);
    await assert.rejects(asA(() => tna.create({ explanation: 'x', customerAccountId: 999999999, lines: baseLines() }, USER)), /Customer not found/);

    const t = await asA(() => tna.create({ explanation: `TNA Without Yarn Dyeing ${RUN}`, customerAccountId: customer, styleGroup: 'Tops', brand: 'Acme', lines: baseLines() }, USER));
    tnaId = t.id;
    assert.match(t.tnaNo, /^\d{8}$/);
    const t2 = await asA(() => tna.create({ explanation: `second ${RUN}`, lines: [{ processId: knit }] }, USER));
    assert.equal(Number(t2.tnaNo), Number(t.tnaNo) + 1, 'TNA No. is sequential per company');
    assert.deepEqual(t.lines.map((l: any) => [l.itemNo, l.processId, l.previousOrderNo, l.durationDays]), [[1, knit, null, 2], [2, sew, '1', 3], [3, pack, '2', 1]]);
    assert.equal(t.lines[0].resourceName, 'Azhar Mahmood');
    assert.equal(t.lines[2].capacity, 500);
    assert.equal(t.customerName, 'TNA Buyer');
    const logs = await prisma.auditLog.count({ where: { entityType: 'ProductionTna', entityId: String(t.id), action: 'create' } });
    assert.equal(logs, 1);
    const listed = await asA(() => tna.list({ search: RUN }));
    assert.ok(listed.rows.some((r: any) => r.id === t.id && r.lines === 3));
  });

  test('2–4. edit: reorder keeps each row (and remaps nothing silently), add / remove rows, stale save refused', async () => {
    const t = await asA(() => tna.get(tnaId));
    const [k, s, p] = t.lines;
    // Reorder: Packing first (no predecessor), then Knitting, then Stitching following Knitting (now Item 2); add Washing; then remove it.
    const reordered = await asA(() => tna.update(tnaId, {
      explanation: t.explanation, customerAccountId: customer, version: t.version,
      lines: [{ ...p, previousOrderNo: null }, { ...k }, { ...s, previousOrderNo: '2' }, { processId: extra, durationDays: 1, previousOrderNo: '3' }],
    }, USER));
    assert.deepEqual(reordered.lines.map((l: any) => [l.itemNo, l.processId]), [[1, pack], [2, knit], [3, sew], [4, extra]]);
    assert.equal(reordered.lines[1].id, k.id, 'a moved row keeps its identity');
    await assert.rejects(asA(() => tna.update(tnaId, { explanation: 'stale', version: t.version, lines: baseLines() }, USER)), /changed by someone else/);
    // Back to the original order without the added row.
    const back = await asA(() => tna.update(tnaId, { explanation: reordered.explanation, customerAccountId: customer, version: reordered.version, lines: [k, s, p] }, USER));
    assert.deepEqual(back.lines.map((l: any) => [l.itemNo, l.processId, l.id]), [[1, knit, k.id], [2, sew, s.id], [3, pack, p.id]]);
    assert.equal(back.lines.length, 3, 'the removed row is gone');
  });

  test('5–6. assign to a Production Order: dates generated, Production Plan written, order-specific records linked; no production entry created', async () => {
    wo1 = await asA(() => order());
    const before = await productionCount();
    const start = day(-10);
    const preview = await asA(() => tna.previewAssignment(tnaId, { workOrderId: wo1.id, startDate: start }));
    assert.deepEqual(preview.errors, []);
    assert.equal(preview.needsConfirm, false);
    assert.deepEqual(preview.lines.map((l: any) => [l.start, l.end]), [[start, addDays(start, 2)], [addDays(start, 3), addDays(start, 6)], [addDays(start, 7), addDays(start, 8)]]);
    const res = await asA(() => tna.assign(tnaId, { workOrderId: wo1.id, startDate: start }, USER));
    assert.ok(res.assignmentId);
    const plan = await planOf(wo1.id);
    assert.deepEqual(plan.map((r) => [r.processId, r.start, r.end]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
      [[knit, start, addDays(start, 2)], [sew, addDays(start, 3), addDays(start, 6)], [pack, addDays(start, 7), addDays(start, 8)]]);
    const links = await prisma.$queryRaw<any[]>`SELECT "planId"::int AS "planId", "processId" FROM "WorkOrderTnaLine" WHERE "assignmentId" = ${res.assignmentId}`;
    assert.deepEqual(new Set(links.map((l) => l.planId)), new Set(plan.map((p) => p.id)), 'each order process record points at its plan row');
    assert.equal(await productionCount(), before, 'assigning never writes production entries');
    // Production Tracking sees the plan: Knitting's planned end is past and nothing is done → delayed there too.
    const snap = await asA(() => tracking.detail(wo1.id));
    assert.equal(snap.stages.find((s: any) => s.key === `process:${knit}`)!.plan!.end, addDays(start, 2));
  });

  test('7–9. actuals from Order Manufacturing Entry: completed / in progress / delayed, durations and delays', async () => {
    const start = day(-10);
    await asA(async () => {
      await wo1.entry(knit, 2, 50, 50, addDays(start, 0)); await wo1.entry(knit, 1, 50, 50, addDays(start, 4)); // completed, 2 days late
      await wo1.entry(sew, 2, 50, 50, addDays(start, 5)); await wo1.entry(sew, 1, 20, 20, addDays(start, 6)); // 40 %, planned end passed
    });
    const o = await trackingOf(wo1.id);
    const [k, s, p] = o.lines;
    assert.deepEqual([k.status, k.actualStart, k.actualEnd, k.actualDuration, k.plannedDuration, k.delayDays, k.completion], ['completed', start, addDays(start, 4), 4, 2, 2, 100]);
    assert.deepEqual([s.status, s.actualStart, s.actualEnd, s.actualDuration, s.completion, s.delayDays], ['delayed', addDays(start, 5), null, null, 40, 4]);
    assert.deepEqual([p.status, p.actualStart, p.due], ['delayed', null, false], 'Packing planned end passed with nothing done → delayed');
    assert.equal(o.progress, Math.round(((100 + 40 + 0) / 3) * 100) / 100);
    assert.deepEqual(o.counts, { total: 3, notStarted: 0, inProgress: 0, completed: 1, delayed: 2, onHold: 0 });
    const r = await asA(() => tna.trackingReport({ tnaId }));
    assert.equal(r.lineAverages[k.tnaLineId!], 4, 'template Actual Duration = average over completed orders');
    assert.ok(r.workingDays.length > 0 && r.workingDays.every((d: number) => d >= 0 && d <= 6), "the company working days come with the report (Gantt shading)");
  });

  test('Re-plan: a late process pushes the not-started followers in the Production Plan (preview, then confirm); actuals and started processes never move', async () => {
    const o = await trackingOf(wo1.id);
    const assignmentId = o.assignmentId;
    const planBefore = await planOf(wo1.id);
    const prodBefore = await productionCount();
    const p: any = await asA(() => tna.previewReplan(assignmentId));
    // Knitting is done, Sewing is running past its end (projected to finish today), Packing hasn't started → only Packing moves.
    assert.equal(p.changes.length, 1);
    assert.match(p.changes[0].processName, /^Packing/); assert.match(p.changes[0].afterName, /^Sewing/);
    const [c] = p.changes;
    assert.ok(c.to.start > day(0) && c.to.end >= c.to.start && c.shiftDays > 0);
    assert.deepEqual(await planOf(wo1.id), planBefore, 'the preview writes nothing');
    await assert.rejects(asA(() => tna.applyReplan(assignmentId, {}, USER)), /Preview the re-plan first/);
    await assert.rejects(asA(() => tna.applyReplan(assignmentId, { version: 'stale' }, USER)), (e: any) => e.status === 409 && !!e.response?.preview);
    await assert.rejects(asB(() => tna.previewReplan(assignmentId)), /not found/);
    await assert.rejects(asB(() => tna.applyReplan(assignmentId, { version: p.version }, USER)), /not found/);
    const r: any = await asA(() => tna.applyReplan(assignmentId, { version: p.version }, USER));
    assert.equal(r.applied, 1);
    const plan = await planOf(wo1.id);
    const byProc = (rows: any[]) => new Map(rows.map((x) => [x.processId, [x.start, x.end]]));
    assert.deepEqual(byProc(plan).get(pack), [c.to.start, c.to.end]);
    assert.deepEqual(byProc(plan).get(knit), byProc(planBefore).get(knit));
    assert.deepEqual(byProc(plan).get(sew), byProc(planBefore).get(sew), 'a started process keeps its planned dates');
    assert.equal(await productionCount(), prodBefore, 'no production entry is written or changed');
    const after = await trackingOf(wo1.id);
    assert.deepEqual(after.lines.map((l: any) => [l.actualStart, l.actualEnd]), o.lines.map((l: any) => [l.actualStart, l.actualEnd]), 'actual dates never change');
    assert.equal(after.lines[2].plannedStart, c.to.start, 'the TNA screens read the moved plan');
    const audits = await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "AuditLog" WHERE "entityType" = 'WorkOrderTna' AND "entityId" = ${String(assignmentId)} AND action = 'replan'`;
    assert.equal(audits[0].n, 1);
    assert.equal((await asA(() => tna.previewReplan(assignmentId))).changes.length, 0, 'nothing left to move');
    await assert.rejects(asA(() => tna.applyReplan(assignmentId, { version: p.version }, USER)), (e: any) => e.status === 409, 'the same preview can\'t be applied twice');
  });

  test('10. a second order on the same TNA is independent; an existing hand-entered plan is replaced only after confirmation, its quantity kept', async () => {
    wo2 = await asA(() => order());
    await asA(() => plans.save(wo2.id, [{ processId: sew, start: day(1), end: day(2), quantity: 777 }, { processId: extra, start: day(1), end: day(3) }], USER));
    const start = day(5);
    await assert.rejects(asA(() => tna.assign(tnaId, { workOrderId: wo2.id, startDate: start }, USER)), (e: any) => e.status === 409 && e.response.preview.existingPlan.length === 2);
    assert.equal((await planOf(wo2.id)).length, 2, 'nothing written without confirmation');
    await asA(() => tna.assign(tnaId, { workOrderId: wo2.id, startDate: start, confirm: true }, USER));
    const plan = await planOf(wo2.id);
    assert.deepEqual(plan.map((r) => r.processId).sort(), [knit, sew, pack].sort(), 'the process outside the TNA left the plan');
    assert.equal(plan.find((r) => r.processId === sew)!.quantity, 777, 'the planned quantity of a kept process stays');
    assert.equal(plan.find((r) => r.processId === knit)!.start, start);
    const removed = await prisma.$queryRaw<any[]>`SELECT pl."IsDeleted" FROM "MA_WorkOrderPlan" pl JOIN "MA_WorkOrderItem" wi ON wi."RecId" = pl."WorkOrderItemId" WHERE wi."WorkOrderId" = ${wo2.id} AND pl."ProcessId" = ${extra}`;
    assert.equal(Number(removed[0].IsDeleted), 1, 'soft-deleted, kept in history');
    const o2 = await trackingOf(wo2.id);
    assert.ok(o2.lines.every((l: any) => l.status === 'not-started' && l.actualStart == null), "order 1's production never shows on order 2");
    assert.equal((await planOf(wo1.id)).find((r) => r.processId === knit)!.start, day(-10), 'order 1 untouched');
  });

  test('11. template edits never change an assigned order (snapshot + plan); re-assigning is explicit and keeps history', async () => {
    const before1 = await trackingOf(wo1.id);
    const planBefore = await planOf(wo1.id);
    const t = await asA(() => tna.get(tnaId));
    await asA(() => tna.update(tnaId, { explanation: 'changed', customerAccountId: customer, version: t.version, lines: t.lines.map((l: any) => ({ ...l, durationDays: 9, activityExplanation: 'NEW TEXT' })) }, USER));
    const after1 = await trackingOf(wo1.id);
    assert.deepEqual(after1.lines.map((l: any) => [l.tnaStart, l.tnaEnd, l.plannedDuration, l.activityExplanation]), before1.lines.map((l: any) => [l.tnaStart, l.tnaEnd, l.plannedDuration, l.activityExplanation]));
    assert.deepEqual(await planOf(wo1.id), planBefore);
    // Explicit re-assignment (confirmation required) closes the old assignment, which stays as history.
    await assert.rejects(asA(() => tna.assign(tnaId, { workOrderId: wo1.id, startDate: day(-10) }, USER)), (e: any) => e.status === 409);
    await asA(() => tna.assign(tnaId, { workOrderId: wo1.id, startDate: day(-10), confirm: true }, USER));
    const hist = await prisma.$queryRaw<any[]>`SELECT count(*)::int AS all, count(*) FILTER (WHERE "removedAt" IS NULL)::int AS active FROM "WorkOrderTna" WHERE "workOrderId" = ${wo1.id}`;
    assert.deepEqual([hist[0].all, hist[0].active], [2, 1]);
    assert.equal((await trackingOf(wo1.id)).lines[0].plannedDuration, 9, 'the new assignment uses the edited template');
    assert.equal((await trackingOf(wo1.id)).lines[0].status, 'completed', 'actual production is never lost — it belongs to the order, not the TNA');
  });

  test('On Hold needs a reason; it shows until released; Completed is never shown as On Hold', async () => {
    const o = await trackingOf(wo1.id);
    const sewLine = o.lines.find((l: any) => l.processId === sew)!;
    await assert.rejects(asA(() => tna.setHold(sewLine.id, { onHold: true }, USER)), /reason/);
    await asA(() => tna.setHold(sewLine.id, { onHold: true, reason: 'Waiting for trims' }, USER));
    let l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === sew)!;
    assert.deepEqual([l.status, l.holdReason], ['on-hold', 'Waiting for trims']);
    await asA(() => tna.setHold(sewLine.id, { onHold: false }, USER));
    l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === sew)!;
    // Released → back to its data status. Re-assigned in test 11 with 9-day durations, Sewing now ends in the future.
    assert.deepEqual([l.status, l.holdReason, l.plannedEnd! > day(0)], ['in-progress', null, true]);
    const only = await asA(() => tna.trackingReport({ tnaId, status: 'completed' }));
    assert.ok(only.orders.every((x: any) => x.lines.every((y: any) => y.status === 'completed')));
  });

  test('TNA Sheet: a milestone is recorded by hand only where there is no production entry; status / round / dates / remarks drive the line', async () => {
    const o = await trackingOf(wo1.id);
    assert.ok('orderQty' in o && 'customerOrderNo' in o && 'orderDate' in o, 'order figures for the sheet');
    const knitLine = o.lines.find((l: any) => l.processId === knit)!;
    const packLine = o.lines.find((l: any) => l.processId === pack)!;
    assert.deepEqual([knitLine.source, knitLine.hasProduction, packLine.source, packLine.hasProduction], ['production', true, null, false]);
    // A process with production entries keeps Production Tracking's actuals.
    await assert.rejects(asA(() => tna.setMilestone(knitLine.id, { status: 'approved', doneAt: day(-1) }, USER)), (e: any) => e.status === 409 && /production entries/.test(e.message));
    // Validation: Approved needs its date; no future dates; Approved date needs Approved / Received.
    await assert.rejects(asA(() => tna.setMilestone(packLine.id, { status: 'approved' }, USER)), /Enter the Approved date/);
    await assert.rejects(asA(() => tna.setMilestone(packLine.id, { status: 'submitted', submittedAt: day(2) }, USER)), /future/);
    await assert.rejects(asA(() => tna.setMilestone(packLine.id, { status: 'submitted', doneAt: day(-1) }, USER)), /needs the status Approved or Received/);
    await assert.rejects(asA(() => tna.setMilestone(packLine.id, { status: 'bogus' }, USER)), /Status is not valid/);

    await asA(() => tna.setMilestone(packLine.id, { status: 'submitted', round: 2, submittedAt: day(-3), remarks: 'Sent by DHL' }, USER));
    let l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === pack)!;
    assert.equal(l.source, 'milestone');
    assert.deepEqual(l.milestone, { status: 'submitted', round: 2, label: 'V-2 Submitted', submittedAt: day(-3), doneAt: null, remarks: 'Sent by DHL' });
    assert.deepEqual([l.status, l.actualStart, l.actualEnd, l.completion], [l.plannedEnd! < day(0) ? 'delayed' : 'in-progress', day(-3), null, 0]);

    await asA(() => tna.setMilestone(packLine.id, { status: 'approved', round: 2, submittedAt: day(-3), doneAt: day(-1) }, USER));
    l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === pack)!;
    assert.deepEqual([l.status, l.milestone.label, l.actualStart, l.actualEnd, l.completion], ['completed', 'V-2 Approved', day(-3), day(-1), 100]);

    await asA(() => tna.setMilestone(packLine.id, { status: 'not-required', submittedAt: day(-3) }, USER));
    l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === pack)!;
    assert.deepEqual([l.status, l.milestone.label, l.milestone.submittedAt, l.actualStart, l.completion], ['completed', 'Not Required', null, null, null]);

    await asA(() => tna.setMilestone(packLine.id, { status: null }, USER));
    l = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === pack)!;
    assert.deepEqual([l.source, l.milestone.status], [null, null]);
    const audits = await prisma.$queryRaw<any[]>`SELECT count(*)::int AS n FROM "AuditLog" WHERE "entityType" = 'WorkOrderTnaLine' AND "entityId" = ${String(packLine.id)} AND action = 'milestone'`;
    assert.equal(audits[0].n, 4, 'every milestone change is audited');

    // Order remarks.
    await assert.rejects(asA(() => tna.setRemarks(o.assignmentId, { remarks: 'x'.repeat(501) }, USER)), /at most 500/);
    await asA(() => tna.setRemarks(o.assignmentId, { remarks: 'KNIT DONE PPS FABRIC HOLD' }, USER));
    assert.equal((await trackingOf(wo1.id)).remarks, 'KNIT DONE PPS FABRIC HOLD');
    // Another company can't touch them.
    await assert.rejects(asB(() => tna.setMilestone(packLine.id, { status: 'wip' }, USER)), /not found/);
    await assert.rejects(asB(() => tna.setRemarks(o.assignmentId, { remarks: 'x' }, USER)), /not found/);
  });

  test('TNA Sheet Excel: one row per order, a column group per process with its status cell; Process Details lists every process', async () => {
    const packId = (await trackingOf(wo1.id)).lines.find((x: any) => x.processId === pack)!.id;
    await asA(() => tna.setMilestone(packId, { status: 'approved', round: 3, submittedAt: day(-4), doneAt: day(-2) }, USER));
    const file = await asA(() => exporter.sheetXlsx({ tnaId }));
    assert.match(file.fileName, /^tna-sheet-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer as any);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['TNA Sheet', 'Process Details']);
    const ws = wb.getWorksheet('TNA Sheet')!;
    const groups = (ws.getRow(5).values as any[]).filter(Boolean).map(String);
    assert.equal(groups[0], 'ORDER');
    assert.ok(groups.some((g) => g.includes(`KNITTING ${RUN}`.toUpperCase())) && groups.some((g) => g.includes(`PACKING ${RUN}`.toUpperCase())), groups.join('|'));
    assert.equal(groups.at(-1), 'OVERALL');
    const rows: any[][] = [];
    ws.eachRow((r, n) => { if (n > 6) rows.push(r.values as any[]); });
    const o1 = rows.find((r) => r.includes(wo1.no))!;
    assert.ok(o1, 'order 1 has its row');
    assert.ok(o1.includes('V-3 Approved'), 'the recorded milestone shows as on the sheet');
    assert.ok(o1.some((v) => typeof v === 'string' && /^(✓ Production Ready|⚠ Overdue|● In Progress|❚❚ On Hold|○ Not Started)$/.test(v)), 'overall status');
    assert.ok(o1.includes('KNIT DONE PPS FABRIC HOLD'), 'remarks');
    const details = wb.getWorksheet('Process Details')!;
    assert.equal(details.rowCount - 1, (await asA(() => tna.trackingReport({ tnaId }))).orders.reduce((n: number, o: any) => n + o.lines.length, 0));
    // Another company exports nothing of it.
    const other = new ExcelJS.Workbook();
    await other.xlsx.load((await asB(() => exporter.sheetXlsx({}))).buffer as any);
    assert.equal(other.getWorksheet('Process Details')!.rowCount, 1);
  });

  test('delete: refused while assigned (dependency check); an unused TNA deletes; unassign keeps the plan', async () => {
    await assert.rejects(asA(() => tna.remove(tnaId, USER)), /assigned to 2 Production Orders/);
    const spare = await asA(() => tna.create({ explanation: `spare ${RUN}`, lines: [{ processId: knit }] }, USER));
    await asA(() => tna.remove(spare.id, USER));
    await assert.rejects(asA(() => tna.get(spare.id)), /TNA not found/);
    const o2 = await trackingOf(wo2.id);
    const planBefore = await planOf(wo2.id);
    await asA(() => tna.unassign(o2.assignmentId, USER));
    assert.equal(await trackingOf(wo2.id), undefined);
    assert.deepEqual(await planOf(wo2.id), planBefore, 'the Production Plan stays');
  });

  test('12a. company isolation: another company sees none of it', async () => {
    await assert.rejects(asB(() => tna.get(tnaId)), /TNA not found/);
    await assert.rejects(asB(() => tna.previewAssignment(tnaId, { workOrderId: wo1.id })), /not found/);
    const r = await asB(() => tna.trackingReport({}));
    assert.equal(r.orders.length, 0);
    const list = await asB(() => tna.list({ search: RUN }));
    assert.equal(list.total, 0);
  });

  test('12b. permissions: every route declares its production-tna right', () => {
    const want: Record<string, string> = {
      refs: 'read', tracking: 'read', list: 'read', get: 'read', preview: 'read',
      create: 'create', update: 'update', assign: 'update', unassign: 'update', hold: 'update', milestone: 'update', remarks: 'update', remove: 'delete', exportSheet: 'read', replanPreview: 'read', replan: 'update',
    };
    for (const [method, action] of Object.entries(want)) {
      const perms = Reflect.getMetadata(PERMISSIONS_KEY, (ProductionTnaController.prototype as any)[method]);
      assert.deepEqual(perms, [{ module: 'production-tna', action }], method);
    }
  });
});
