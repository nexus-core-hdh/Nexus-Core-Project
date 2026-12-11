// PLM → Critical Path Chart, through the REAL controllers + services on the throwaway test database:
//   • Style Card Chart (GET plm/critical-path-chart): the saved Sampling Flows exactly as stored (DATE columns →
//     "YYYY-MM-DD", no shift), one row per ACTIVE flow of the user's company, process columns, Style Card
//     identification fields, the critical chain, and that reading it writes nothing.
//   • Critical Paths tab (the original one-path Gantt): company scoping, New Path / Add Task write only the
//     tables' own fields, and the Gantt answer's shape.
// Run: npm run test:critical-path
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
import { CriticalPathChartService, criticalItemNos } from '../../src/modules/plm/critical-path-chart.service';
import { CriticalPathChartController } from '../../src/modules/plm/critical-path-chart.controller';
import { CriticalPathChartExportService, taskTiming } from '../../src/modules/plm/critical-path-chart-export.service';
import * as ExcelJS from 'exceljs';
import { PlmOperationsController } from '../../src/modules/plm/plm-operations.controller';

let prisma: PrismaService;
let chart: CriticalPathChartController;
let exporter: CriticalPathChartExportService;
let ops: PlmOperationsController;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
type U = { id: string; companyId: string; branchId: string };
let A: U; let B: U;
let P: Record<'yarn' | 'knit' | 'wash' | 'pack', string>;
let deptA: string;
let styleA: string; let styleB: string;
let flowMain: string; let flowNoStyle: string;
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const defs = new PlmDefinitionsService(prisma);
  const opsSvc = new PlmOperationsService(prisma, { publish: async () => {} } as any, { log: async () => {} } as any);
  const chartSvc = new CriticalPathChartService(prisma, new SampleFlowService(prisma, defs, opsSvc, new CompanyCalendarService(prisma)));
  exporter = new CriticalPathChartExportService(prisma, chartSvc);
  chart = new CriticalPathChartController(chartSvc, exporter);
  ops = new PlmOperationsController(opsSvc, {} as any);

  const company = async () => (await prisma.company.create({ data: { name: uniq('Co') } })).id;
  const [ca, cb] = [await company(), await company()];
  const [ba, bb] = [(await prisma.branch.create({ data: { companyId: ca, name: uniq('HQ') } })).id, (await prisma.branch.create({ data: { companyId: cb, name: uniq('HQ') } })).id];
  const user = async (companyId: string, branchId: string): Promise<U> => ({ id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email: `${uniq('u')}@test.invalid`.toLowerCase(), password: 'x' } })).id, companyId, branchId });
  A = await user(ca, ba); B = await user(cb, bb);
  deptA = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Merchandising', branchId: ba } })).id;
  const proc = async (name: string) => (await prisma.processCard.create({ data: { code: uniq('P'), name } })).id;
  P = { yarn: await proc('YARN (IN HOUSE)'), knit: await proc('Knitting'), wash: await proc('Washing'), pack: await proc('Packing') };
  const st = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Strike-Off - Printing', sequence: 1 } })).id;

  styleA = (await prisma.styleCard.create({ data: {
    styleNumber: uniq('4123-'), title: 'SWEAT ML ACLUB', branchId: ba, createdBy: A.id, departmentId: deptA, customerStyleNo: 'CUST-9', explanations: 'Front print',
    attachments: [{ id: 'a1', name: 'spec.pdf', type: 'application/pdf', url: 'upload/spec' }, { id: 'a2', name: 'front.png', type: 'image/png', url: 'upload/front' }],
  } })).id;
  styleB = (await prisma.styleCard.create({ data: { styleNumber: uniq('B-'), title: 'Other company', branchId: bb, createdBy: B.id } })).id;

  const card = async (u: U, styleCardId: string | null, extra: any = {}) =>
    (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: st, title: 'Sample', styleCardId, branchId: u.branchId, createdBy: u.id, ...extra } })).id;
  const flow = async (u: U, cardId: string, status: string, tasks: any[], start = '2026-12-01') => {
    const f = await prisma.sampleFlow.create({ data: { sampleCardId: cardId, status, startDate: D(start), deliveryDate: D('2026-12-12'), sampleTypeIds: [st], branchId: u.branchId, createdBy: u.id, templateName: 'T' } });
    for (const t of tasks) {
      await prisma.sampleFlowTask.create({ data: { flowId: f.id, itemNo: t.item, previousItemNo: t.prev ?? null, previousOrderNo: t.prev == null ? null : String(t.prev), processId: t.process ?? null, explanation: t.expl ?? null, duration: t.dur, plannedStart: D(t.ps), plannedEnd: D(t.pe), status: t.status ?? 'planned', actualStart: t.as ? D(t.as) : null, actualEnd: t.ae ? D(t.ae) : null } });
    }
    return f.id;
  };
  // Main flow: 1 → 2 → 4 is the long chain (ends 2026-12-11); 3 follows 1 and ends earlier; 5 is a free root.
  flowMain = await flow(A, await card(A, styleA), 'active', [
    { item: 1, process: P.yarn, dur: 2, ps: '2026-12-01', pe: '2026-12-03', status: 'completed', as: '2026-12-01', ae: '2026-12-05' },
    { item: 2, prev: 1, process: P.knit, dur: 3, ps: '2026-12-04', pe: '2026-12-07', status: 'started', as: '2026-12-06' },
    { item: 3, prev: 1, process: P.wash, dur: 1, ps: '2026-12-04', pe: '2026-12-05' },
    { item: 4, prev: 2, process: P.pack, dur: 3, ps: '2026-12-08', pe: '2026-12-11' },
    { item: 5, expl: 'Courier', dur: 0, ps: '2026-12-02', pe: '2026-12-02' },
  ]);
  // A Sample Card without a Style Card (the row falls back to the Sample Card), with its own picture + department.
  flowNoStyle = await flow(A, await card(A, null, { departmentId: deptA, images: ['upload/sample-pic'], explanations: 'Sample note' }), 'active', [
    { item: 1, process: P.knit, dur: 1, ps: '2026-11-20', pe: '2026-11-21' },
  ], '2026-11-20');
  // Not charted: a revised (history) flow of company A, and company B's active flow.
  await flow(A, await card(A, styleA), 'revised', [{ item: 1, process: P.yarn, dur: 1, ps: '2026-12-01', pe: '2026-12-02' }]);
  await flow(B, await card(B, styleB), 'active', [{ item: 1, process: P.yarn, dur: 1, ps: '2026-12-01', pe: '2026-12-02' }]);
});
after(async () => { await prisma.$disconnect(); });

describe('Style Card Chart (GET plm/critical-path-chart)', () => {
  test('one row per ACTIVE flow of the user\'s company; revised flows and other companies are not shown', async () => {
    const a: any = await chart.chart(A);
    assert.equal(a.available, true);
    assert.deepEqual(a.rows.map((r: any) => r.flowId).sort(), [flowMain, flowNoStyle].sort());
    const b: any = await chart.chart(B);
    assert.equal(b.rows.length, 1);
    assert.ok(!b.rows.some((r: any) => r.flowId === flowMain), 'company B never sees company A');
    assert.equal(b.rows[0].styleCard.id, styleB);
  });

  test('dates are the stored calendar days ("YYYY-MM-DD"), unchanged and unshifted; missing actuals stay null', async () => {
    const row = (await chart.chart(A) as any).rows.find((r: any) => r.flowId === flowMain);
    const byProcess = (id: string) => row.cells[`p:${id}`];
    assert.deepEqual(byProcess(P.yarn).map((t: any) => [t.plannedStart, t.plannedEnd, t.actualStart, t.actualEnd, t.status]), [['2026-12-01', '2026-12-03', '2026-12-01', '2026-12-05', 'completed']]);
    assert.deepEqual(byProcess(P.knit).map((t: any) => [t.plannedStart, t.plannedEnd, t.actualStart, t.actualEnd]), [['2026-12-04', '2026-12-07', '2026-12-06', null]]);
    assert.deepEqual(byProcess(P.pack).map((t: any) => [t.plannedStart, t.plannedEnd, t.actualStart, t.actualEnd]), [['2026-12-08', '2026-12-11', null, null]]);
    assert.equal(row.startDate, '2026-12-01');
    assert.equal(row.deliveryDate, '2026-12-12');
    const stored = await prisma.sampleFlowTask.findMany({ where: { flowId: flowMain }, orderBy: { itemNo: 'asc' } });
    const charted = Object.values(row.cells).flat() as any[];
    for (const t of stored) {
      const c = charted.find((x) => x.id === t.id);
      assert.equal(c.plannedStart, t.plannedStart.toISOString().slice(0, 10));
      assert.equal(c.plannedEnd, t.plannedEnd.toISOString().slice(0, 10));
      assert.equal(c.duration, t.duration);
      assert.equal(c.previousItemNo, t.previousItemNo);
    }
  });

  test('process columns: each process once, in dependency order; a task without a Process is grouped by its Explanation', async () => {
    const a: any = await chart.chart(A);
    const names = a.processes.map((p: any) => p.name);
    for (const n of ['YARN (IN HOUSE)', 'Knitting', 'Washing', 'Packing', 'Courier']) assert.equal(names.filter((x: string) => x === n).length, 1, n);
    assert.ok(names.indexOf('YARN (IN HOUSE)') < names.indexOf('Knitting'));
    assert.ok(names.indexOf('Knitting') < names.indexOf('Packing'));
    const courier = a.processes.find((p: any) => p.name === 'Courier');
    assert.equal(courier.processId, null);
    assert.equal(a.rows.find((r: any) => r.flowId === flowMain).cells[courier.key][0].explanation, 'Courier');
  });

  test('critical = the Previous Order No chain ending at the latest planned end (1 → 2 → 4), not the side branch or the free root', async () => {
    const row = (await chart.chart(A) as any).rows.find((r: any) => r.flowId === flowMain);
    const crit = (Object.values(row.cells).flat() as any[]).filter((t) => t.critical).map((t) => t.itemNo).sort();
    assert.deepEqual(crit, [1, 2, 4]);
    assert.deepEqual([...criticalItemNos([{ itemNo: 1, previousItemNo: null, plannedEnd: '2026-12-02' }, { itemNo: 2, previousItemNo: null, plannedEnd: '2026-12-02' }])].sort(), [1, 2], 'two chains ending the same day are both critical');
    assert.deepEqual([...criticalItemNos([{ itemNo: 1, previousItemNo: null, plannedEnd: null }])], [], 'no dates → nothing critical');
  });

  test('identification columns: Style Card code / name / department / customer style / explanation / first IMAGE; a card without a Style Card falls back to the Sample Card', async () => {
    const a: any = await chart.chart(A);
    const main = a.rows.find((r: any) => r.flowId === flowMain);
    assert.equal(main.styleCard.id, styleA);
    assert.equal(main.styleCard.title, 'SWEAT ML ACLUB');
    assert.equal(main.department.name, 'Merchandising');
    assert.equal(main.customerStyle, 'CUST-9');
    assert.equal(main.explanation, 'Front print');
    assert.deepEqual(main.picture, { url: 'upload/front', name: 'front.png' }, 'the PDF attachment is skipped');
    assert.deepEqual(main.sampleTypes, ['Strike-Off - Printing']);
    const loose = a.rows.find((r: any) => r.flowId === flowNoStyle);
    assert.equal(loose.styleCard, null);
    assert.equal(loose.department.name, 'Merchandising');
    assert.deepEqual(loose.picture, { url: 'upload/sample-pic', name: '' });
    assert.equal(loose.explanation, 'Sample note');
  });

  test('reading the chart writes nothing', async () => {
    const snap = async () => JSON.stringify(await prisma.sampleFlowTask.findMany({ where: { flowId: { in: [flowMain, flowNoStyle] } }, orderBy: { id: 'asc' } }))
      + JSON.stringify(await prisma.sampleFlow.findMany({ where: { id: { in: [flowMain, flowNoStyle] } }, orderBy: { id: 'asc' } }));
    const before = await snap();
    const plmTasks = await prisma.plmTask.count();
    await chart.chart(A); await chart.chart(A);
    assert.equal(await snap(), before);
    assert.equal(await prisma.plmTask.count(), plmTasks);
  });
});

describe('Style Card Chart export (POST plm/critical-path-chart/export)', () => {
  const sheetRows = async (buffer: Buffer, name: string) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    const ws = wb.getWorksheet(name)!;
    const out: any[][] = [];
    ws.eachRow((row, i) => { if (i >= 6) out.push(Array.from((row.values as any[]).slice(1), (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null))); });
    return { wb, rows: out };
  };

  test('the variance is the screen\'s rule: finished = Actual End − Planned End; unfinished is overdue only after the Planned End', () => {
    assert.deepEqual(taskTiming({ status: 'completed', plannedEnd: '2026-12-03', actualEnd: '2026-12-05' }, '2026-12-09'), { kind: 'late', days: 2, label: '+2 d late', detail: 'Finished 2 days after the planned end' });
    assert.equal(taskTiming({ status: 'completed', plannedEnd: '2026-12-05', actualEnd: '2026-12-04' }, '2026-12-09')!.kind, 'early');
    assert.equal(taskTiming({ status: 'started', plannedEnd: '2026-12-07', actualEnd: null }, '2026-12-09')!.label, '+2 d overdue');
    assert.equal(taskTiming({ status: 'planned', plannedEnd: '2026-12-09', actualEnd: null }, '2026-12-09'), null, 'due today is not overdue');
  });

  test('Excel: exactly the screen\'s rows (its order) and process columns; summary, chart, by-process, styles and every task', async () => {
    const { buffer, fileName, contentType } = await exporter.export(A, {
      format: 'xlsx', flowIds: [flowNoStyle, flowMain, 'not-a-flow'], processKeys: [`p:${P.knit}`, `p:${P.yarn}`], today: '2026-12-09', filters: ['Process Knitting'],
    });
    assert.equal(fileName, 'critical-path-chart-2026-12-09.xlsx');
    assert.match(contentType, /spreadsheetml/);
    const { wb, rows: chartRows } = await sheetRows(buffer, 'Chart');
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Chart', 'By Process', 'Styles', 'Task Details']);
    // Header: identification, then the processes in the chart's own column order (Yarn before Knitting), only the two sent.
    assert.deepEqual(chartRows[0], ['Style Code', 'Colorway', 'Style Name', 'Department', 'Start Date', 'Delivery Date', 'YARN (IN HOUSE)', 'Knitting']);
    assert.equal(chartRows.length, 3, 'header + the 2 rows; an unknown id is ignored');
    assert.equal(chartRows[1][2], 'Sample', 'the screen\'s order: the card without a Style Card first');
    assert.deepEqual(chartRows[2].slice(2, 6), ['SWEAT ML ACLUB', 'Merchandising', '2026-12-01', '2026-12-12']);
    assert.match(chartRows[2][6], /^Completed · Critical\nPlan 01 Dec 2026 → 03 Dec 2026\nAct 01 Dec 2026 → 05 Dec 2026\n\+2 d late$/);
    assert.match(chartRows[2][7], /^Started · Critical\nPlan 04 Dec 2026 → 07 Dec 2026\nAct 06 Dec 2026 → —\n\+2 d overdue$/);
    assert.equal(chartRows[1][6] ?? null, null, 'no Yarn task on that row');
    assert.match(chartRows[1][7], /^Planned · Critical\nPlan 20 Nov 2026 → 21 Nov 2026\n\+18 d overdue$/);

    const details = (await sheetRows(buffer, 'Task Details')).rows;
    assert.deepEqual(details.slice(1).map((r) => [r[3], r[4], r[8], r[9], r[12], r[13], r[14], r[15]]), [
      ['Knitting', 1, '2026-11-20', '2026-11-21', 'Planned', '+18 d overdue', 18, 'Yes'],
      ['YARN (IN HOUSE)', 1, '2026-12-01', '2026-12-03', 'Completed', '+2 d late', 2, 'Yes'],
      ['Knitting', 2, '2026-12-04', '2026-12-07', 'Started', '+2 d overdue', 2, 'Yes'],
    ], 'Washing / Packing / Courier are not on the screen, so not exported');

    const summary = Object.fromEntries((await sheetRows(buffer, 'Summary')).rows.slice(1).map((r) => [r[0], r[1]]));
    assert.deepEqual([summary['Styles (sampling flows)'], summary['Processes'], summary['Tasks'], summary['Completed'], summary['Started'], summary['Planned'], summary['Overdue'], summary['Finished late'], summary['On the critical path']], [2, 2, 3, 1, 1, 1, 2, 1, 3]);

    const byProcess = (await sheetRows(buffer, 'By Process')).rows;
    assert.deepEqual(byProcess.slice(1).map((r) => [r[0], r[2], r[3], r[7], r[12], r[13]]), [['YARN (IN HOUSE)', 1, 1, 0, '2026-12-01', '2026-12-03'], ['Knitting', 2, 2, 2, '2026-11-20', '2026-12-07']]);
    const styles = (await sheetRows(buffer, 'Styles')).rows;
    assert.deepEqual(styles[2].slice(1, 3).concat(styles[2].slice(13, 20)), [styles[2][1], 'SWEAT ML ACLUB', 2, 1, 50, 1, 1, 'Knitting', 'YARN (IN HOUSE) → Knitting']);
  });

  test('no ids = the whole chart; another company\'s ids export nothing; PDF; bad input is refused; nothing is written', async () => {
    const before = await prisma.sampleFlowTask.count();
    const all = await sheetRows((await exporter.export(A, { format: 'xlsx', today: '2026-12-09' })).buffer, 'Chart');
    assert.equal(all.rows.length, 3);
    assert.equal(all.rows[0].length, 6 + (await chart.chart(A) as any).processes.length);
    const other = await sheetRows((await exporter.export(B, { format: 'xlsx', flowIds: [flowMain, flowNoStyle] })).buffer, 'Chart');
    assert.deepEqual(other.rows.slice(1).map((r) => r[0]), ['Nothing to show for these filters.'], 'company B gets none of company A\'s rows');
    const pdf = await exporter.export(A, { format: 'pdf', today: '2026-12-09' });
    assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
    assert.equal(pdf.fileName, 'critical-path-chart-2026-12-09.pdf');
    await assert.rejects(exporter.export(A, { format: 'csv' }), /format must be xlsx or pdf/);
    await assert.rejects(exporter.export(A, { format: 'xlsx', flowIds: 'abc' }), /flowIds must be a list/);
    // Through the controller: the file goes out as an attachment.
    const sent: any = {};
    await chart.export({ format: 'pdf' }, A, { set: (h: any) => Object.assign(sent, h), send: (b: Buffer) => { sent.body = b; } });
    assert.match(sent['Content-Disposition'], /attachment; filename="critical-path-chart-\d{4}-\d{2}-\d{2}\.pdf"/);
    assert.equal(sent['Content-Type'], 'application/pdf');
    assert.equal(await prisma.sampleFlowTask.count(), before);
  });
});

describe('Critical Paths tab (the original one-path Gantt)', () => {
  let cpId: string;
  test('New Path writes only the CriticalPath fields (the screen\'s extra fields used to make it fail) and only for the company\'s own Style Card', async () => {
    const r: any = await ops.createCriticalPathFromBody({ styleCardId: styleA, name: 'Main path', title: 'ignored', startDate: '2026-12-01', endDate: '2026-12-20', createdBy: 'x', bogus: 1 }, A);
    cpId = r.id;
    const saved = await prisma.criticalPath.findUniqueOrThrow({ where: { id: cpId } });
    assert.deepEqual([saved.name, saved.styleCardId, saved.startDate.toISOString().slice(0, 10), saved.endDate.toISOString().slice(0, 10)], ['Main path', styleA, '2026-12-01', '2026-12-20']);
    await assert.rejects(ops.createCriticalPathFromBody({ styleCardId: styleB, name: 'x', startDate: '2026-12-01', endDate: '2026-12-02' }, A), /Style card not found/);
    await assert.rejects(ops.createCriticalPathFromBody({ styleCardId: styleA, name: 'again', startDate: '2026-12-01', endDate: '2026-12-02' }, A), /already has a critical path/);
    await assert.rejects(ops.createCriticalPathFromBody({ styleCardId: styleA, name: 'x', startDate: '2026-02-30', endDate: '2026-12-02' }, A), /valid Start Date/);
  });

  test('Add Task writes the task with its calendar dates; the Gantt answers { gantt: [...] }; other companies get 404', async () => {
    await ops.addCPTask(cpId, { name: 'Knit', plannedStart: '2026-12-02', plannedEnd: '2026-12-05', daysOffset: 3, duration: 9, responsibleDept: 'x', departmentId: 'KNT' }, A);
    const g: any = await ops.getGantt(cpId, A);
    assert.ok(Array.isArray(g.gantt));
    assert.deepEqual(g.gantt.map((t: any) => [t.title, t.plannedStart.toISOString().slice(0, 10), t.plannedEnd.toISOString().slice(0, 10), t.durationDays, t.departmentId, t.sequence]), [['Knit', '2026-12-02', '2026-12-05', 3, 'KNT', 1]]);
    await assert.rejects(ops.getGantt(cpId, B), /not found/);
    await assert.rejects(ops.addCPTask(cpId, { title: 'x', plannedStart: '2026-12-02', plannedEnd: '2026-12-03' }, B), /not found/);
    const listB: any = await ops.listCriticalPaths(B, {});
    assert.ok(!listB.data.some((p: any) => p.id === cpId));
    const listA: any = await ops.listCriticalPaths(A, {});
    assert.ok(listA.data.some((p: any) => p.id === cpId));
  });
});
