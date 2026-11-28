// Outward Gate Pass — the Report Builder document source (reports/outward-gate-pass.report.ts) and its
// data (InventoryReceiptGatePassService.buildOutward). Throwaway full-schema test database
// (`npm run test:gate-pass`); every test seeds its own receipts. Checks every printed value against the
// IM_Receipt / IM_ReceiptItem rows it comes from, which receipt types print (by direction, never by
// number), that receipts and companies never mix, the standard report, the title, and exports — and that
// the Inward Gate Pass is unchanged next to it.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { InventoryReceiptService } from '../../src/modules/legacy-erp/inventory-receipt.service';
import { InventoryReceiptGatePassService } from '../../src/modules/legacy-erp/inventory-receipt-gate-pass.service';
import { ReportBuilderService } from '../../src/modules/reports/report-builder.service';
import { ReportExportService } from '../../src/modules/reports/report-export.service';
import { UploadService } from '../../src/modules/upload/upload.service';
import { standardLegacyReportInputs } from '../../src/modules/reports/standard-legacy-reports';
import { OUTWARD_GATE_PASS_SECTIONS } from '../../src/modules/reports/outward-gate-pass.report';
import { runAsLegacyCompany } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let reports: ReportBuilderService;
let exporter: ReportExportService;
let companyId: string;
let branchId: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.toUpperCase();
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<{ id: number }[]>(sql))[0].id);
const user = () => ({ id: 'outward-gate-pass-test', companyId });

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  const receipts = new InventoryReceiptService(prisma, null as any, null as any, null as any, null as any, audit);
  reports = new ReportBuilderService(prisma, audit, undefined, new InventoryReceiptGatePassService(prisma, receipts));
  exporter = new ReportExportService(new UploadService(prisma));
  const company = await prisma.company.create({ data: { name: `Outward Pass ${RUN}`, address: '21 KM Ferozepur Road, Lahore' } });
  companyId = company.id;
  branchId = (await prisma.branch.create({ data: { companyId, name: `Outward Pass ${RUN}` } })).id;
});
after(async () => { await prisma.$disconnect(); });

interface LineSeed { name: string; unit: string; gross: number | null; qty: number; wo?: string; shade?: string; lot?: string; rolls?: number; remarks?: string }

/** One receipt with its party, warehouse(s) and lines (legacy company 1 unless `legacyCompany`). */
async function seedReceipt(o: {
  type: number; party: string; warehouse: string; outWarehouse?: string; driver?: string; vehicle?: string; document?: string;
  lines: LineSeed[]; legacyCompany?: number;
}) {
  const co = o.legacyCompany ?? 1;
  const party = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (${co}, ${uniq('P')}, ${o.party}, 0) RETURNING "RecId" as id`);
  const wh = async (name: string) => one(Prisma.sql`INSERT INTO "IM_Warehouse" ("CompanyId", "WarehouseCode", "WarehouseName", "IsDeleted") VALUES (${co}, ${uniq('W')}, ${name}, 0) RETURNING "RecId" as id`);
  const inWh = await wh(o.warehouse);
  const outWh = o.outWarehouse ? await wh(o.outWarehouse) : null;
  const receiptNo = uniq('OGP-');
  const receiptId = await one(Prisma.sql`
    INSERT INTO "IM_Receipt" ("CompanyId", "ReceiptNo", "ReceiptType", "ReceiptDate", "CurrentAccountId", "InWarehouseId", "OutWarehouseId", "DriverName", "PlateNumber", "DocumentNo", "IsDeleted")
    VALUES (${co}, ${receiptNo}, ${o.type}, ${'2026-11-20'}::timestamp, ${party}, ${inWh}, ${outWh}, ${o.driver ?? null}, ${o.vehicle ?? null}, ${o.document ?? null}, 0) RETURNING "RecId" as id`);
  for (const [i, l] of o.lines.entries()) {
    const item = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (${co}, ${uniq('F')}, ${l.name}, 'FABRIC', 0) RETURNING "RecId" as id`);
    const unit = await one(Prisma.sql`INSERT INTO "MD_UnitSetItem" ("UnitCode", "UnitName", "IsDeleted") VALUES (${l.unit}, ${l.unit}, 0) RETURNING "RecId" as id`);
    let woItem: number | null = null;
    if (l.wo) {
      const wo = await one(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "IsDeleted") VALUES (${co}, ${l.wo}, 0) RETURNING "RecId" as id`);
      woItem = await one(Prisma.sql`INSERT INTO "MA_WorkOrderItem" ("WorkOrderId", "ItemOrderNo", "IsDeleted") VALUES (${wo}, 1, 0) RETURNING "RecId" as id`);
    }
    const shade = l.shade ? (await prisma.colorCard.create({ data: { code: uniq('CC'), name: l.shade, color: '#888888', branchId } })).id : null;
    await prisma.$executeRaw`
      INSERT INTO "IM_ReceiptItem" ("InventoryReceiptId", "ItemOrderNo", "InventoryId", "UnitId", "GrossQuantity", "Quantity", "WorkOrderReceiptItemId", "ColorCardId", "PartyNo", "PackageQuantity", "Explanation", "IsDeleted")
      VALUES (${receiptId}, ${i + 1}, ${item}, ${unit}, ${l.gross}, ${l.qty}, ${woItem}, ${shade}, ${l.lot ?? null}, ${l.rolls ?? null}, ${l.remarks ?? null}, 0)`;
  }
  return { receiptId, receiptNo };
}

const inputNamed = (name: string) => standardLegacyReportInputs().find((r) => r.name === name)!;
async function run(name: 'Outward Gate Pass' | 'Inward Gate Pass', receiptId: number) {
  const { definition } = await reports.validate('legacy-erp', inputNamed(name));
  return reports.preview('legacy-erp', definition, { [definition.filters[0].id]: { value: String(receiptId) } }, user());
}
const out = (id: number) => run('Outward Gate Pass', id);
const section = (r: any, key: string) => r.sections.find((s: any) => s.key === key);
const header = (r: any) => Object.fromEntries(section(r, 'section.header').rows.map((x: any) => [x.label, x.value]));

test('the standard Outward Gate Pass report validates next to the Inward one: header, lines, signatures, one Receipt filter', async () => {
  const { definition } = await reports.validate('legacy-erp', inputNamed('Outward Gate Pass'));
  assert.equal(definition.dataSource, 'outward-gate-pass');
  assert.deepEqual(definition.columns.map((c) => c.field), OUTWARD_GATE_PASS_SECTIONS.map(([k]) => k));
  assert.deepEqual([definition.filters[0].field, definition.filters[0].operator, definition.filters[0].prompt], ['receiptId', 'eq', true]);
  assert.equal(standardLegacyReportInputs().filter((r) => /gate pass/i.test(r.name)).length, 2, 'one Inward and one Outward — no duplicates');
});

test('Outside Process Sent (134): header, every line and per-unit totals come from the selected receipt; titled OUTWARD GATE PASS', async () => {
  const a = await seedReceipt({
    type: 134, party: `Dyeing House ${RUN}`, warehouse: 'Greige Store', driver: 'ASLAM', vehicle: 'LES-1234', document: 'DC-77',
    lines: [
      { name: 'S. JERSEY 160 GSM', unit: 'KG', gross: 101, qty: 100.5, wo: uniq('W/O-'), shade: 'NAVY BLUE - 19-4024', lot: 'LOT-9', rolls: 4, remarks: 'FOR DYEING' },
      { name: 'RIB 1X1', unit: 'KG', gross: null, qty: 12.25 },
      { name: 'TAPE 10MM', unit: 'MTR', gross: null, qty: 300, remarks: 'RETURNABLE' },
    ],
  });
  const r = await out(a.receiptId);
  assert.deepEqual(r.appliedFilters, [`Receipt ${a.receiptNo}`]);
  assert.deepEqual(r.document, { showTitle: true, title: 'OUTWARD GATE PASS', companyAddress: '21 KM Ferozepur Road, Lahore', showSectionTitles: false });
  const h = header(r);
  assert.deepEqual(
    [h['Party Name'], h['OGP #'], h['Receipt Type'], h['Ware House'], h['Driver Name'], h['Vehicle #'], h['Document']],
    [`Dyeing House ${RUN}`, a.receiptNo, 'Outside Process Sent Receipt', 'Greige Store', 'ASLAM', 'LES-1234', 'DC-77'],
  );
  assert.equal(new Date(h['Date']).toISOString().slice(0, 10), '2026-11-20');

  const lines = section(r, 'section.lines');
  assert.deepEqual(lines.columns.map((c: any) => c.label), ['Sr#.', 'Name', 'GROSS', 'Quantity', 'UOM', 'W/O', 'Shade', 'Lot #', 'Rolls/Bags', 'Remarks']);
  assert.equal(lines.rows.length, 3, 'one row per receipt line');
  const [l1, l2, l3] = lines.rows;
  assert.deepEqual([l1.srNo, l1.name, l1.gross, l1.quantity, l1.unit, l1.lot, l1.rollsBags, l1.remarks], [1, 'S. JERSEY 160 GSM', 101, 100.5, 'KG', 'LOT-9', 4, 'FOR DYEING']);
  assert.match(String(l1.workOrder), /^W\/O-/);
  assert.match(String(l1.shade), /^NAVY BLUE - 19-4024 - CC/);
  assert.deepEqual([l2.srNo, l2.gross, l2.workOrder, l2.shade, l2.lot, l2.rollsBags, l2.remarks], [2, null, null, null, null, null, null], 'missing optional values stay blank');
  assert.deepEqual([l3.quantity, l3.unit], [300, 'MTR']);
  assert.deepEqual(lines.footerRows.map((x: any) => [x.name, x.gross, x.quantity, x.rollsBags]), [['Total (KG)', 101, 112.75, 4], ['Total (MTR)', 0, 300, 0]]);

  assert.deepEqual(section(r, 'section.signatures').rows.map((x: any) => x.label), ['Store Keeper', 'Gate Clerk', 'Carrier / Driver', 'Authorised By']);

  for (const format of ['pdf', 'xlsx', 'csv'] as const) {
    const file = await exporter.export(r, format, `Outward Pass ${RUN}`);
    assert.ok(file.buffer.length > 100, `${format} export`);
    assert.equal(file.contentType.includes(format === 'pdf' ? 'pdf' : format === 'csv' ? 'csv' : 'sheet'), true);
  }
  const csv = (await exporter.export(r, 'csv', 'x')).buffer.toString('utf8');
  assert.ok(csv.includes('S. JERSEY 160 GSM') && csv.includes('Total (MTR)'));
});

test('every OUTWARD type prints it (Purchase Return, Outside Process Return, Manufacture Send); the warehouse the goods leave from wins when stored', async () => {
  for (const [type, label] of [[122, 'Purchase Return'], [12, 'Outside Process Return Receipt'], [140, 'Manufacture Send Receipt']] as const) {
    const a = await seedReceipt({ type, party: `P${type} ${RUN}`, warehouse: 'Main Store', lines: [{ name: `Item ${type}`, unit: 'PCS', gross: null, qty: type }] });
    const r = await out(a.receiptId);
    assert.equal(header(r)['Receipt Type'], label);
    assert.equal(header(r)['Ware House'], 'Main Store', 'the screen\'s Warehouse');
    assert.deepEqual(section(r, 'section.lines').rows.map((x: any) => [x.name, x.quantity]), [[`Item ${type}`, type]]);
  }
  const legacy = await seedReceipt({ type: 122, party: `Legacy ${RUN}`, warehouse: 'In Store', outWarehouse: 'Dispatch Store', lines: [] });
  assert.equal(header(await out(legacy.receiptId))['Ware House'], 'Dispatch Store', 'OutWarehouseId when a (legacy) receipt stores it');
});

test('direction decides — never the number: inward receipts are refused by the Outward pass and still print the Inward pass unchanged (11 → Inward, 134 → Outward)', async () => {
  const inward = await seedReceipt({ type: 11, party: `Knitter ${RUN}`, warehouse: 'Ecru Store', driver: 'IMRAN', lines: [{ name: 'FLEECE', unit: 'KG', gross: 15, qty: 14.5 }] });
  await assert.rejects(out(inward.receiptId), /Outside Process Receive Receipt — the Outward Gate Pass prints outward receipts only/);
  const r = await run('Inward Gate Pass', inward.receiptId);
  assert.deepEqual(r.document, { showTitle: false, companyAddress: '21 KM Ferozepur Road, Lahore', showSectionTitles: false }, 'Inward Gate Pass: no title, as before');
  assert.deepEqual(section(r, 'section.header').rows.slice(0, 2).map((x: any) => [x.label, x.value]), [['Supplier Name', `Knitter ${RUN}`], ['IGP #', inward.receiptNo]]);
  const sent = await seedReceipt({ type: 134, party: `Sent ${RUN}`, warehouse: 'Store', lines: [] });
  await assert.rejects(run('Inward Gate Pass', sent.receiptId), /Outside Process Sent Receipt — the Inward Gate Pass prints inward receipts only/);
  for (const type of [2, 133, 17, 16]) {
    const x = await seedReceipt({ type, party: `T${type} ${RUN}`, warehouse: 'Store', lines: [] });
    await assert.rejects(out(x.receiptId), /prints outward receipts only/, `type ${type}`);
  }
});

test('two receipts never mix; another company\'s receipt, a missing or deleted one is not printed; an empty one prints its header', async () => {
  const a = await seedReceipt({ type: 134, party: `Party A ${RUN}`, warehouse: 'Store A', lines: [{ name: 'Yarn A', unit: 'KG', gross: 10, qty: 9 }] });
  const b = await seedReceipt({ type: 122, party: `Party B ${RUN}`, warehouse: 'Store B', lines: [{ name: 'Yarn B', unit: 'BAG', gross: null, qty: 3 }, { name: 'Yarn C', unit: 'BAG', gross: null, qty: 4 }] });
  const [ra, rb] = await Promise.all([out(a.receiptId), out(b.receiptId)]);
  assert.equal(header(ra)['Party Name'], `Party A ${RUN}`);
  assert.equal(header(rb)['Party Name'], `Party B ${RUN}`);
  assert.deepEqual(section(ra, 'section.lines').rows.map((x: any) => x.name), ['Yarn A']);
  assert.deepEqual(section(rb, 'section.lines').rows.map((x: any) => x.name), ['Yarn B', 'Yarn C']);
  assert.deepEqual(section(rb, 'section.lines').footerRows.map((x: any) => x.quantity), [7]);

  // Company isolation: a receipt of legacy company 2 is not found for legacy company 1 (and vice versa).
  const other = await seedReceipt({ type: 134, party: `Other Co ${RUN}`, warehouse: 'Their Store', lines: [{ name: 'Theirs', unit: 'KG', gross: null, qty: 1 }], legacyCompany: 2 });
  await assert.rejects(out(other.receiptId), /not found/);
  await assert.rejects(runAsLegacyCompany({ companyId, legacyCompanyId: 2, workplaceId: 1 }, () => out(a.receiptId)), /not found/);

  await assert.rejects(out(999999999), /Receipt 999999999 was not found/);
  const empty = await seedReceipt({ type: 140, party: `Empty ${RUN}`, warehouse: 'Store', lines: [] });
  const r = await out(empty.receiptId);
  assert.equal(header(r)['Party Name'], `Empty ${RUN}`);
  assert.deepEqual([section(r, 'section.lines').rows, section(r, 'section.lines').footerRows, section(r, 'section.lines').emptyText], [[], [], 'This receipt has no lines.']);
  await prisma.$executeRaw`UPDATE "IM_Receipt" SET "IsDeleted" = 1 WHERE "RecId" = ${empty.receiptId}`;
  await assert.rejects(out(empty.receiptId), /not found/);
  const { definition } = await reports.validate('legacy-erp', inputNamed('Outward Gate Pass'));
  assert.match(String((await reports.preview('legacy-erp', definition, {}, user())).notice), /Choose the Receipt to print/);
});

test('printing changes nothing: the receipt and its lines are byte-for-byte the same afterwards', async () => {
  const a = await seedReceipt({ type: 134, party: `RO ${RUN}`, warehouse: 'Store', lines: [{ name: 'X', unit: 'KG', gross: 2, qty: 1 }] });
  const snap = async () => JSON.stringify(await prisma.$queryRaw`SELECT r.*, (SELECT json_agg(i ORDER BY i."RecId") FROM "IM_ReceiptItem" i WHERE i."InventoryReceiptId" = r."RecId") AS items FROM "IM_Receipt" r WHERE r."RecId" = ${a.receiptId}`, (_k, v) => (typeof v === 'bigint' ? String(v) : v));
  const before = await snap();
  const r = await out(a.receiptId);
  await exporter.export(r, 'pdf', 'x');
  assert.equal(await snap(), before);
});
