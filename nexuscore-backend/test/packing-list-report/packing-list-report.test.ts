// Packing List report — the Report Builder document source (reports/packing-list.report.ts) and its
// data (legacy-erp/packing-list-report.service.ts), run the way Manage Reports runs it: the standard
// report is created through ReportBuilderService.create and executed with run() / exported with
// ReportExportService — the same calls the report view makes, whether it was opened from Manage
// Reports or from the Packing List screen's Print Packing List button. Throwaway test database only
// (`npm run test:packing-list-report`); every test seeds its own Work Order and Packing List.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME, legacyCompanyOneBranchId } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { WorkOrderService } from '../../src/modules/legacy-erp/work-order.service';
import { CuttingCardService } from '../../src/modules/legacy-erp/cutting-card.service';
import { PackingListService } from '../../src/modules/legacy-erp/packing-list.service';
import { PackingListReportService } from '../../src/modules/legacy-erp/packing-list-report.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { ReportBuilderService } from '../../src/modules/reports/report-builder.service';
import { ReportExportService } from '../../src/modules/reports/report-export.service';
import { UploadService } from '../../src/modules/upload/upload.service';
import { REPORT_SOURCES } from '../../src/modules/reports/report-sources';
import { standardLegacyReportInputs } from '../../src/modules/reports/standard-legacy-reports';
import { PACKING_LIST_REPORT_NAME, PACKING_LIST_SECTIONS, PACKING_LIST_SOURCE_KEY } from '../../src/modules/reports/packing-list.report';
import * as calc from '../../src/modules/legacy-erp/packing-list.calc';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let packing: PackingListService;
let reports: ReportBuilderService;
let exporter: ReportExportService;
let lookup: LegacyMasterLookupService;
let companyId: string;
let branchId: string;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
let reportId: string;
let filterId: string;
const USER = 7;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}-${RUN}-${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const asA = <T>(fn: () => Promise<T>) => runAsLegacyCompany(A, fn);
const user = () => ({ id: 'packing-report-test', companyId });

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const workOrders = new WorkOrderService(prisma, audit, null as any);
  const cutting = new CuttingCardService(prisma, workOrders, null as any, null as any, audit);
  packing = new PackingListService(prisma, cutting, workOrders);
  lookup = new LegacyMasterLookupService(prisma, null as any);
  // No audit entries for the test's report definition (its user is not a real User row).
  reports = new ReportBuilderService(prisma, { recordSafe: async () => undefined } as any, undefined, undefined, undefined, undefined, undefined, undefined, undefined, new PackingListReportService(prisma, packing));
  exporter = new ReportExportService(new UploadService(prisma));
  const company = await prisma.company.create({ data: { name: `Packing Co ${RUN}`, address: '21 KM Ferozepur Road, Lahore' } });
  companyId = company.id;
  branchId = (await prisma.branch.create({ data: { companyId, name: `Packing ${RUN}` } })).id;
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  A = { companyId, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: `${companyId}-b`, legacyCompanyId: bId, workplaceId: bWp };

  // The standard report, created exactly as Manage Reports / the installer creates it.
  const input = standardLegacyReportInputs().find((r) => r.name === PACKING_LIST_REPORT_NAME)!;
  const created: any = await reports.create('legacy-erp', input, { id: 'packing-report-test', companyId });
  reportId = created.id;
  filterId = (created.filters as any[])[0].id;
});
after(async () => { await prisma.$disconnect(); });

/** A Work Order with a Style Card and Manufacturing Quantities ([color, size, qty] in Order sequence). */
async function workOrder(variants: [string, string, number][]) {
  const customer = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('C')}, 'Harness Customer', 0) RETURNING "RecId" as id`);
  // The Work Order is legacy company 1's, so its Style Card is on that company's branch (plm-card-scope.ts).
  const style = await prisma.styleCard.create({ data: { styleNumber: uniq('ST'), title: 'Harness Sweat', branchId: await legacyCompanyOneBranchId(prisma), createdBy: 'test' } });
  const no = uniq('W/O');
  const id = await one(Prisma.sql`
    INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "CurrentAccountId", "CustomerOrderNo", "StyleCardId", "IsDeleted")
    VALUES (1, ${no}, ${customer}, ${uniq('CO')}, ${style.id}, 0) RETURNING "RecId" as id`);
  const itemId = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${id}, 1, 0) RETURNING "RecId" as id`);
  let subNo = 0;
  for (const [color, size, qty] of variants) {
    await prisma.$executeRaw`INSERT INTO "MA_WorkOrderItemVariant" ("WorkOrderItemId", "Explanation", "Quantity", "SubNo", "IsDeleted") VALUES (${itemId}, ${`${color}‖${size}`}, ${qty}, ${++subNo}, 0)`;
  }
  return { id, no, style };
}

const SIZES = ['3M', '6M', '9M'];
const LINES = [
  { startBox: 1, endBox: 3, color: 'ECRU', styleWeight: 0.13, packageWeight: 1.5, quantities: { '3M': 6, '6M': 12, '9M': 12 } },
  { startBox: 4, endBox: 4, color: 'ECRU', styleWeight: 0.13, packageWeight: 1.5, quantities: { '3M': 5 } },
  { startBox: 5, endBox: 9, color: 'ECRU', styleWeight: 0.13, packageWeight: 1.5, quantities: { '6M': 90 } },
];

async function packingList(lines = LINES) {
  const w = await workOrder([['ECRU', '3M', 100], ['ECRU', '6M', 500], ['ECRU', '9M', 50]]);
  const pl: any = await asA(() => packing.create({
    workOrderId: w.id, packagingDate: '2026-02-14', shipmentDate: '2026-02-20', documentNo: 'REF-77', dimension: '60X40X30 CM', customerOrderNo: 'CUST-1035',
  }, USER));
  await asA(() => packing.saveLines(pl.id, lines as any, USER));
  return { ...w, packingListId: Number(pl.id), packingNo: pl.packagingNo as string };
}

const runReport = (packingListId: number | string) => asA(() => reports.run('legacy-erp', reportId, { [filterId]: { value: String(packingListId) } }, user()));
const section = (r: any, key: string) => r.sections.find((s: any) => s.key === key);
const header = (r: any) => Object.fromEntries(section(r, 'section.header').rows.map((x: any) => [x.key, x.value]));

describe('registration in Manage Reports', () => {
  test('one Packing List data source and one standard Packing List report, asking for the packing list', async () => {
    assert.equal(REPORT_SOURCES.filter((s) => s.key === PACKING_LIST_SOURCE_KEY).length, 1);
    assert.equal(standardLegacyReportInputs().filter((r) => r.name === PACKING_LIST_REPORT_NAME).length, 1);
    const def: any = await reports.get('legacy-erp', reportId, user());
    assert.deepEqual(def.columns.map((c: any) => c.field), PACKING_LIST_SECTIONS.map(([k]) => k));
    assert.deepEqual([def.filters[0].field, def.filters[0].operator, def.filters[0].prompt], ['packingListId', 'eq', true]);
    const cat: any = await reports.catalog('legacy-erp', user());
    assert.equal(cat.sources.filter((s: any) => s.key === PACKING_LIST_SOURCE_KEY).length, 1);
  });

  test('without a packing list the report asks for one; a bad id is refused', async () => {
    const empty: any = await asA(() => reports.run('legacy-erp', reportId, {}, user()));
    assert.equal(empty.notice, 'Choose the Packing List to print.');
    await assert.rejects(runReport('abc'), /Choose a valid Packing List/);
    await assert.rejects(runReport(99999999), /Packing List 99999999 was not found/);
  });
});

describe('the printed packing list', () => {
  test('header: packing no, dates, order, customer, customer order no, style, document no, dimensions, company', async () => {
    const p = await packingList();
    const r: any = await runReport(p.packingListId);
    assert.deepEqual(r.appliedFilters, [`Packing List ${p.packingNo}`]);
    const h = header(r);
    assert.equal(h.packingNo, p.packingNo);
    // Dates: exactly the stored values the Packing List screen reads (compared through the same
    // service read, not literal days — legacy timestamps carry the known DB/Node time-zone offset).
    const saved: any = await asA(() => packing.get(p.packingListId));
    assert.equal(new Date(h.packingDate as any).getTime(), new Date(saved.packagingDate).getTime());
    assert.equal(new Date(h.shipmentDate as any).getTime(), new Date(saved.shipmentDate).getTime());
    assert.equal(h.orderNo, p.no);
    assert.equal(h.customer, 'Harness Customer');
    assert.equal(h.customerOrderNo, 'CUST-1035');
    assert.equal(h.styleCode, p.style.styleNumber);
    assert.equal(h.styleName, 'Harness Sweat');
    assert.equal(h.documentNo, 'REF-77');
    assert.equal(h.dimensions, '60X40X30 CM');
    assert.deepEqual(r.document, { showTitle: true, companyAddress: '21 KM Ferozepur Road, Lahore', showSectionTitles: true, compactTables: false });
  });

  test('order and packaged quantities per size, in the Work Order size order, with totals', async () => {
    const p = await packingList();
    const r: any = await runReport(p.packingListId);
    const order = section(r, 'section.orderQuantity');
    assert.deepEqual(order.columns.map((c: any) => c.label), ['Quantity', ...SIZES, 'Total']);
    assert.deepEqual(order.rows, [{ label: 'Order', 'size:3M': 100, 'size:6M': 500, 'size:9M': 50, total: 650 }]);
    const packed = section(r, 'section.packagedQuantity');
    // Per size: quantity per box × boxes, summed over the lines (6×3 + 5×1; 12×3 + 90×5; 12×3).
    assert.deepEqual(packed.rows, [{ label: 'Packaged', 'size:3M': 23, 'size:6M': 486, 'size:9M': 36, total: 545 }]);
    // Same numbers as the Packing List screen's own summary.
    const summary: any = await asA(() => packing.summary(p.packingListId));
    assert.deepEqual(SIZES.map((s) => summary.rows.packed[s]), [23, 486, 36]);
    assert.deepEqual(SIZES.map((s) => summary.rows.order[s]), [100, 500, 50]);
  });

  test('boxes: range, color, per-box size quantities, Qty Per Box, Total Qty, Net / Gross Weight, and a reconciled Total row', async () => {
    const p = await packingList();
    const r: any = await runReport(p.packingListId);
    const boxes = section(r, 'section.boxes');
    assert.deepEqual(boxes.columns.map((c: any) => c.label), ['Box', 'Color', ...SIZES, 'Qty Per Box', 'Total Qty', 'Net Weight', 'Gross Weight']);
    const pick = (row: any) => [row.box, row.color, row['size:3M'], row['size:6M'], row['size:9M'], row.qtyPerBox, row.totalQty, row.netWeight, row.grossWeight];
    const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    const rows = boxes.rows.map(pick);
    assert.deepEqual(rows.map((x: any[]) => x.slice(0, 7)), [
      ['1 - 3', 'ECRU', 6, 12, 12, 30, 90],
      ['4 - 4', 'ECRU', 5, null, null, 5, 5],
      ['5 - 9', 'ECRU', null, 90, null, 90, 450],
    ]);
    // Weights are the screen's own formulas: net = pieces × style weight; gross = net + boxes × package weight.
    assert.ok(close(rows[0][7], 90 * 0.13) && close(rows[0][8], 90 * 0.13 + 3 * 1.5));
    assert.ok(close(rows[2][7], 450 * 0.13) && close(rows[2][8], 450 * 0.13 + 5 * 1.5));
    const [total] = boxes.footerRows;
    const expected = calc.packingTotals(LINES.map((l) => ({ ...l, sizes: l.quantities as Record<string, number> })), SIZES);
    assert.equal(total.box, 'Total');
    assert.deepEqual([total['size:3M'], total['size:6M'], total['size:9M'], total.totalQty], [23, 486, 36, 545]);
    assert.ok(close(total.netWeight, expected.netWeight) && close(total.grossWeight, expected.grossWeight));
    assert.equal(total.totalQty, boxes.rows.reduce((t: number, x: any) => t + x.totalQty, 0), 'Total Qty reconciles with the lines');
    assert.equal(total.totalQty, section(r, 'section.packagedQuantity').rows[0].total, 'boxes total = packaged total');
  });

  test('many boxes: every row kept; CSV, Excel and PDF export (multi-page PDF)', async () => {
    const lines = Array.from({ length: 70 }, (_, i) => ({ startBox: i + 1, endBox: i + 1, color: 'ECRU', styleWeight: 0.1, packageWeight: 1, quantities: { '3M': 1 + (i % 5) } }));
    const p = await packingList(lines);
    const r: any = await runReport(p.packingListId);
    assert.equal(section(r, 'section.boxes').rows.length, 70);
    assert.equal(section(r, 'section.boxes').footerRows[0].totalQty, lines.reduce((t, l) => t + l.quantities['3M'], 0));
    for (const format of ['csv', 'xlsx', 'pdf'] as const) {
      const file = await exporter.export(r, format, `Packing Co ${RUN}`);
      assert.ok(file.buffer.length > 500, `${format} not empty`);
      if (format === 'pdf') {
        const pages = (file.buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
        assert.ok(pages >= 2, `70 box rows span more than one PDF page (got ${pages})`);
      }
      if (format === 'csv') assert.match(file.buffer.toString('utf8'), /70 - 70/);
    }
  });

  test('printing is read-only: the packing list, its lines and size quantities are unchanged', async () => {
    const p = await packingList();
    const snap = async () => JSON.stringify({
      h: await prisma.$queryRaw`SELECT * FROM "IM_PackagingList" WHERE "RecId" = ${p.packingListId}`,
      l: await prisma.$queryRaw`SELECT * FROM "IM_PackagingListItem" WHERE "PackagingListId" = ${p.packingListId} ORDER BY "RecId"`,
      s: await prisma.$queryRaw`SELECT s.* FROM "PackingListItemSize" s JOIN "IM_PackagingListItem" i ON i."RecId" = s."packingListItemId" WHERE i."PackagingListId" = ${p.packingListId} ORDER BY s.id`,
    }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    const before = await snap();
    await runReport(p.packingListId);
    await exporter.export(await runReport(p.packingListId), 'pdf', 'x');
    assert.equal(await snap(), before);
  });

  test('optional: write a sample PDF for visual review (PACKING_REPORT_PDF=<file>)', { skip: process.env.PACKING_REPORT_PDF ? false : 'set PACKING_REPORT_PDF' }, async () => {
    const sizes = ['3M', '6M', '9M', '12M', '18M', '2Y', '3Y', '4Y'];
    const w = await workOrder(sizes.map((s, i) => ['ECRU MELANGE', s, 300 + i * 40] as [string, string, number]));
    const pl: any = await asA(() => packing.create({ workOrderId: w.id, packagingDate: '2026-02-14', shipmentDate: '2026-02-14', documentNo: 'DOC-1', dimension: '60X40X30 CM', customerOrderNo: 'CO-1' }, USER));
    const lines: any[] = [{ startBox: 1, endBox: 10, color: 'ECRU MELANGE', styleWeight: 0.14, packageWeight: 1.1, quantities: Object.fromEntries(sizes.map((s, i) => [s, i < 2 ? 6 : 12])) }];
    let box = 11;
    for (let k = 0; k < 40; k++) {
      const s = sizes[k % sizes.length];
      const n = 1 + (k % 4);
      lines.push({ startBox: box, endBox: box + n - 1, color: 'ECRU MELANGE', styleWeight: 0.14, packageWeight: 1.1, quantities: { [s]: 20 + (k % 7) * 10 } });
      box += n;
    }
    await asA(() => packing.saveLines(pl.id, lines, USER));
    const file = await exporter.export(await runReport(pl.id), 'pdf', `Packing Co ${RUN}`);
    require('fs').writeFileSync(process.env.PACKING_REPORT_PDF!, file.buffer);
  });

  test("company isolation: another company's user cannot print this packing list or find it in the lookup", async () => {
    const p = await packingList();
    await assert.rejects(runAsLegacyCompany(B, () => reports.run('legacy-erp', reportId, { [filterId]: { value: String(p.packingListId) } }, user())), /was not found/);
    const mine = await asA(() => lookup.search('packing-list', p.packingNo));
    assert.deepEqual(mine.map((x: any) => [x.id, x.code]), [[p.packingListId, p.packingNo]]);
    assert.deepEqual(await runAsLegacyCompany(B, () => lookup.search('packing-list', p.packingNo)), []);
  });
});
