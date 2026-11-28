// GL Receipt (Finance ERP › General Ledger › GL Receipts) — GL_Receipt / GL_ReceiptItem /
// GL_ReceiptAttachment through GlReceiptService, on the throwaway test database only
// (`npm run test:gl-receipt`). Every row used here is created by this file (fresh GL accounts,
// cost center, project, work order, receipts); nothing pre-existing is modified.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DeleteDependencyService, GL_RECEIPT_REFERENCES } from '../../src/modules/legacy-erp/delete-dependency.service';
import { GlReceiptService, GlReceiptActor } from '../../src/modules/legacy-erp/gl-receipt.service';
import { GlReceiptAttachmentsService } from '../../src/modules/legacy-erp/gl-receipt-attachments.service';
import { GlReceiptController } from '../../src/modules/legacy-erp/gl-receipt.controller';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: GlReceiptService;
let files: GlReceiptAttachmentsService;
const audits: any[] = [];
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const ACTOR: GlReceiptActor = { userId: 7, auditUserId: 'user-7', auditCompanyId: 'company-a' };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const gl = (c: number, code: string, name: string, inUse = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${c}, ${code}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);
const dbRow = async (sql: Prisma.Sql) => (await prisma.$queryRaw<any[]>(sql))[0];

let tax: { id: number; code: string; name: string };
let dyeing: { id: number; code: string; name: string };
let closedAcc: { id: number; code: string };
let bAcc: number;
let ccA: { id: number; code: string; name: string };
let ccB: number;
let projA: { id: number; code: string; name: string };
let woNo: string;

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };

  const guard = new DeleteDependencyService(prisma);
  svc = new GlReceiptService(prisma, guard, { recordSafe: async (p: any) => { audits.push(p); } } as any);
  files = new GlReceiptAttachmentsService(prisma);

  tax = { code: uniq('03-02-'), name: 'Sales Tax Receiveable', id: 0 };
  tax.id = await gl(1, tax.code, tax.name);
  dyeing = { code: uniq('05-01-'), name: 'Fabric Dyeing & Finishing Charges', id: 0 };
  dyeing.id = await gl(1, dyeing.code, dyeing.name);
  closedAcc = { code: uniq('99-'), id: 0 };
  closedAcc.id = await gl(1, closedAcc.code, 'Closed', 0);
  bAcc = await gl(bId, uniq('03-'), 'B account');
  ccA = { code: uniq('CC'), name: 'Dyeing Unit', id: 0 };
  ccA.id = await one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted", "UUID") VALUES (1, ${ccA.code}, ${ccA.name}, 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  ccB = await one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('CC')}, 'B cc', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  projA = { code: uniq('PR'), name: 'Winter Line', id: 0 };
  projA.id = await one(Prisma.sql`INSERT INTO "FI_Project" ("CompanyId", "ProjectCode", "ProjectName", "InUse", "IsDeleted", "UUID") VALUES (1, ${projA.code}, ${projA.name}, 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  woNo = uniq('W/O-');
  await prisma.$executeRaw(Prisma.sql`INSERT INTO "MA_WorkOrder" ("CompanyId", "WorkOrderNo", "IsDeleted", "UUID") VALUES (1, ${woNo}, 0, gen_random_uuid())`);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

const newReceipt = (ctx: LegacyCompanyContext, extra: Record<string, any> = {}) =>
  as(ctx, () => svc.create({ receiptDate: '2026-06-16', ...extra }, ACTOR));

describe('GL receipt header', () => {
  test('create assigns the next 8-digit number of the company, stamps company/workplace and saves every header field', async () => {
    const next = await as(A, () => svc.nextReceiptNo());
    assert.match(next, /^\d{8}$/);
    const r = await newReceipt(A, {
      documentNo: 'INV#3607', controlCode: 0, specialCode: 'Purchase', accessCode: 'FABRIC',
      projectId: projA.id, explanation: 'L.S FLEECE CROSS 85% CTN',
    });
    assert.equal(r.receiptNo, next);
    assert.equal(r.receiptType, 1);
    assert.equal(r.receiptTypeLabel, 'General Ledger Receipt');
    assert.equal(r.receiptDate, '2026-06-16', 'date stored and read back exactly (no time-zone shift)');
    assert.deepEqual(
      { d: r.documentNo, c: r.controlCode, s: r.specialCode, a: r.accessCode, p: r.projectId, pc: r.projectCode, pn: r.projectName, e: r.explanation },
      { d: 'INV#3607', c: 0, s: 'Purchase', a: 'FABRIC', p: projA.id, pc: projA.code, pn: projA.name, e: 'L.S FLEECE CROSS 85% CTN' },
    );
    assert.equal(r.workplaceId, 1);
    assert.equal(r.debit, 0);
    assert.equal(r.credit, 0);
    assert.equal(r.readOnlyReason, null);
    assert.equal(r.resource, null);
    const raw = await dbRow(Prisma.sql`SELECT "CompanyId", "WorkplaceId", "ReceiptType", "InsertedBy", "IsDeleted" FROM "GL_Receipt" WHERE "RecId" = ${r.id}`);
    assert.deepEqual(raw, { CompanyId: 1, WorkplaceId: 1, ReceiptType: 1, InsertedBy: 7, IsDeleted: 0 });
    const second = await newReceipt(A);
    assert.equal(BigInt(second.receiptNo), BigInt(r.receiptNo) + 1n);
    assert.ok(audits.some((x) => x.entityType === 'GLReceipt' && x.action === 'create' && x.entityId === String(r.id)));
  });

  test('Receipt No is unique within a company (manual number), but each company numbers on its own', async () => {
    const no = uniq('M');
    await newReceipt(A, { receiptNo: no });
    await assert.rejects(newReceipt(A, { receiptNo: no.toLowerCase() }), /already exists/);
    const inB = await newReceipt(B, { receiptNo: no });
    assert.equal(inB.receiptNo, no);
  });

  test('validation: date required/valid, C a whole number, project must be the company\'s', async () => {
    await assert.rejects(as(A, () => svc.create({}, ACTOR)), /Receipt Date is required/);
    await assert.rejects(newReceipt(A, { receiptDate: '16/06/2026' }), /must be a date/);
    await assert.rejects(newReceipt(A, { controlCode: 'x' }), /whole number/);
    await assert.rejects(newReceipt(B, { projectId: projA.id }), /Project not found/);
  });

  test('find by Receipt No and list are company-scoped and searchable', async () => {
    const r = await newReceipt(A, { documentNo: uniq('DOC') });
    assert.equal((await as(A, () => svc.getByReceiptNo(r.receiptNo))).id, r.id);
    const listed: any = await as(A, () => svc.list(r.documentNo, { page: 1, pageSize: 10 }));
    assert.deepEqual(listed.rows.map((x: any) => x.id), [r.id]);
    const inB: any = await as(B, () => svc.list(r.documentNo, { page: 1, pageSize: 10 }));
    assert.equal(inB.total, 0);
    await assert.rejects(as(B, () => svc.get(r.id)), /not found/);
    await assert.rejects(as(B, () => svc.listItems(r.id)), /not found/);
    await assert.rejects(as(B, () => svc.update(r.id, { explanation: 'x' }, ACTOR)), /not found/);
    await assert.rejects(as(B, () => svc.remove(r.id, ACTOR)), /not found/);
  });
});

describe('GL receipt lines and totals', () => {
  test('lines store the real GL account / cost center / work order and keep header totals = sum of lines', async () => {
    const r = await newReceipt(A, { receiptDate: '2026-06-16' });
    const l1 = await as(A, () => svc.createItem(r.id, { accountId: tax.id, debit: 330.283, manufacturingOrderNo: woNo, termDate: '2026-06-16' }, ACTOR));
    const l2 = await as(A, () => svc.createItem(r.id, { accountId: dyeing.id, costCenterId: ccA.id, debit: '642132.517', explanation: 'L.S TERRY CROSS' }, ACTOR));
    const l3 = await as(A, () => svc.createItem(r.id, { accountId: tax.id, credit: 642462.8, documentNo: 'INV#3607' }, ACTOR));
    assert.deepEqual([l1.itemOrderNo, l2.itemOrderNo, l3.itemOrderNo], [1, 2, 3]);
    assert.deepEqual({ id: l1.accountId, code: l1.accountCode, name: l1.accountName }, { id: tax.id, code: tax.code, name: tax.name });
    assert.deepEqual({ id: l2.accountId, code: l2.accountCode, name: l2.accountName }, { id: dyeing.id, code: dyeing.code, name: dyeing.name });
    assert.deepEqual({ id: l2.costCenterId, code: l2.costCenterCode, name: l2.costCenterName }, { id: ccA.id, code: ccA.code, name: ccA.name });
    assert.equal(l1.manufacturingOrderNo, woNo);
    assert.equal(l1.termDate, '2026-06-16');
    const raw = await dbRow(Prisma.sql`SELECT "ReceiptType", to_char("ReceiptDate", 'YYYY-MM-DD') d FROM "GL_ReceiptItem" WHERE "RecId" = ${l1.id}`);
    assert.deepEqual(raw, { ReceiptType: 1, d: '2026-06-16' });

    let h = await as(A, () => svc.get(r.id));
    assert.equal(h.debit, 642462.8);
    assert.equal(h.credit, 642462.8);

    await as(A, () => svc.updateItem(r.id, l2.id, { debit: 642000 }, ACTOR));
    h = await as(A, () => svc.get(r.id));
    assert.equal(h.debit, 642330.283);
    await as(A, () => svc.removeItem(r.id, l1.id, ACTOR));
    h = await as(A, () => svc.get(r.id));
    assert.equal(h.debit, 642000);
    assert.deepEqual((await as(A, () => svc.listItems(r.id))).map((l: any) => l.id), [l2.id, l3.id]);
    const del = await dbRow(Prisma.sql`SELECT "IsDeleted", "DeletedBy" FROM "GL_ReceiptItem" WHERE "RecId" = ${l1.id}`);
    assert.deepEqual(del, { IsDeleted: 1, DeletedBy: 7 }, 'soft delete');

    // Changing the receipt date updates the date copy on its lines.
    await as(A, () => svc.update(r.id, { receiptDate: '2026-06-20' }, ACTOR));
    const dates = await prisma.$queryRaw<any[]>(Prisma.sql`SELECT DISTINCT to_char("ReceiptDate", 'YYYY-MM-DD') d FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${r.id} AND "IsDeleted" = 0`);
    assert.deepEqual(dates, [{ d: '2026-06-20' }]);
  });

  test('line validation: account required, company-owned and active; amounts non-negative and not both; refs checked', async () => {
    const r = await newReceipt(A);
    const add = (d: Record<string, any>) => as(A, () => svc.createItem(r.id, d, ACTOR));
    await assert.rejects(add({ debit: 1 }), /Account is required/);
    await assert.rejects(add({ accountId: bAcc, debit: 1 }), /Account not found/);
    await assert.rejects(add({ accountId: closedAcc.id, debit: 1 }), /inactive/);
    await assert.rejects(add({ accountId: tax.id, debit: 1, credit: 1 }), /not both/);
    await assert.rejects(add({ accountId: tax.id, debit: -5 }), /cannot be negative/);
    await assert.rejects(add({ accountId: tax.id, debit: 'abc' }), /must be a number/);
    await assert.rejects(add({ accountId: tax.id, costCenterId: ccB }), /Cost center not found/);
    await assert.rejects(add({ accountId: tax.id, manufacturingOrderNo: uniq('NOPE') }), /Manufacturing order .* not found/);
    await assert.rejects(add({ accountId: tax.id, termDate: 'tomorrow' }), /must be a date/);
    const line = await add({ accountId: tax.id, debit: 5 });
    await assert.rejects(as(A, () => svc.updateItem(r.id, line.id, { credit: 5 }, ACTOR)), /not both/, 'merged with the stored debit');
    assert.equal((await as(A, () => svc.get(r.id))).debit, 5, 'rejected writes change nothing');
  });

  test('a line whose account was deactivated later stays editable without re-picking it', async () => {
    const acc = await gl(1, uniq('77-'), 'Later closed');
    const r = await newReceipt(A);
    const line = await as(A, () => svc.createItem(r.id, { accountId: acc, debit: 10 }, ACTOR));
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Account" SET "InUse" = 0 WHERE "RecId" = ${acc}`);
    const edited = await as(A, () => svc.updateItem(r.id, line.id, { explanation: 'still fine' }, ACTOR));
    assert.equal(edited.explanation, 'still fine');
    assert.equal(edited.accountId, acc);
  });

  test('lines of another company\'s receipt cannot be read or written', async () => {
    const r = await newReceipt(A);
    const line = await as(A, () => svc.createItem(r.id, { accountId: tax.id, debit: 1 }, ACTOR));
    await assert.rejects(as(B, () => svc.createItem(r.id, { accountId: bAcc, debit: 1 }, ACTOR)), /not found/);
    await assert.rejects(as(B, () => svc.updateItem(r.id, line.id, { debit: 2 }, ACTOR)), /not found/);
    await assert.rejects(as(B, () => svc.removeItem(r.id, line.id, ACTOR)), /not found/);
    const other = await newReceipt(A);
    await assert.rejects(as(A, () => svc.updateItem(other.id, line.id, { debit: 2 }, ACTOR)), /Line not found/, 'line must belong to the receipt in the URL');
  });
});

describe('read-only states, delete, resource, balance', () => {
  test('an approved / locked / closed / cancelled receipt is read-only for header, lines, delete and attachments', async () => {
    for (const flag of ['IsApproved', 'IsLocked', 'IsClosed', 'IsCancelled']) {
      const r = await newReceipt(A);
      const line = await as(A, () => svc.createItem(r.id, { accountId: tax.id, debit: 1 }, ACTOR));
      await prisma.$executeRawUnsafe(`UPDATE "GL_Receipt" SET "${flag}" = 1 WHERE "RecId" = ${r.id}`);
      const h = await as(A, () => svc.get(r.id));
      assert.ok(h.readOnlyReason, `${flag} → read-only`);
      await assert.rejects(as(A, () => svc.update(r.id, { explanation: 'x' }, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.createItem(r.id, { accountId: tax.id, debit: 1 }, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.updateItem(r.id, line.id, { debit: 2 }, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.removeItem(r.id, line.id, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => svc.remove(r.id, ACTOR)), /cannot be changed/);
      await assert.rejects(as(A, () => files.upload(r.id, { kind: 'document', fileName: 'a.txt', dataUrl: 'data:text/plain;base64,aGk=' }, 7)), /read-only/);
      assert.equal((await as(A, () => files.list(r.id, 'document'))).length, 0, 'still readable');
    }
  });

  test('delete soft-deletes the receipt and its lines; a source document pointing at it blocks the delete', async () => {
    const r = await newReceipt(A);
    const line = await as(A, () => svc.createItem(r.id, { accountId: tax.id, debit: 1 }, ACTOR));
    await as(A, () => svc.remove(r.id, ACTOR));
    await assert.rejects(as(A, () => svc.get(r.id)), /not found/);
    const raw = await dbRow(Prisma.sql`SELECT h."IsDeleted" h, i."IsDeleted" i FROM "GL_Receipt" h JOIN "GL_ReceiptItem" i ON i."GLReceiptId" = h."RecId" WHERE i."RecId" = ${line.id}`);
    assert.deepEqual(raw, { h: 1, i: 1 });

    const linked = await newReceipt(A);
    const invNo = uniq('INV');
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "IM_Invoice" ("CompanyId", "ReceiptType", "ReceiptNo", "GLReceiptId", "IsDeleted") VALUES (1, 11, ${invNo}, ${linked.id}, 0)`);
    const invId = (await dbRow(Prisma.sql`SELECT "RecId"::int as id FROM "IM_Invoice" WHERE "ReceiptNo" = ${invNo}`)).id;
    const h = await as(A, () => svc.get(linked.id));
    assert.deepEqual(h.resource, {
      resource: 'Invoice', resourceType: '11-Outside Process Receive Receipt', resourceNo: invNo,
      resourceKind: 'invoice', resourceId: invId, resourceReceiptType: 11,
    });
    await assert.rejects(as(A, () => svc.remove(linked.id, ACTOR)), /cannot be deleted because related Invoice/);
    assert.equal((await as(A, () => svc.get(linked.id))).id, linked.id, 'still there');
  });

  test('every live FK into GL_Receipt (other than its own lines/attachments) is covered by the delete guard', async () => {
    const fks = await prisma.$queryRaw<{ t: string }[]>`
      SELECT DISTINCT cl.relname AS t FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid
      WHERE c.contype = 'f' AND c.confrelid = '"GL_Receipt"'::regclass`;
    const covered = new Set(GL_RECEIPT_REFERENCES.map(([, t]) => t));
    covered.add('FI_PartyLedgerEntry'); // own checks (requiresTable) in delete-dependency.service.ts
    covered.add('GL_ReceiptReversal');
    const missing = fks.map((f) => f.t).filter((t) => !covered.has(t) && t !== 'GL_ReceiptItem' && t !== 'GL_ReceiptAttachment');
    assert.deepEqual(missing, []);
  });

  test('account balance = POSTED Σ debit − Σ credit of the account in the company; drafts reported separately; cancelled / deleted excluded', async () => {
    const acc = { id: await gl(1, uniq('40-'), 'Balance test'), };
    const other = await gl(1, uniq('41-'), 'Balance counter');
    const r1 = await newReceipt(A);
    await as(A, () => svc.createItem(r1.id, { accountId: acc.id, debit: 1000 }, ACTOR));
    await as(A, () => svc.createItem(r1.id, { accountId: other, credit: 1000 }, ACTOR));
    const gone = await as(A, () => svc.createItem(r1.id, { accountId: acc.id, debit: 999 }, ACTOR));
    await as(A, () => svc.removeItem(r1.id, gone.id, ACTOR));
    const r2 = await newReceipt(A);
    await as(A, () => svc.createItem(r2.id, { accountId: acc.id, credit: 250.5 }, ACTOR));
    await as(A, () => svc.createItem(r2.id, { accountId: other, debit: 250.5 }, ACTOR));
    // Before posting: nothing posted, all of it draft.
    const draft = await as(A, () => svc.accountBalance(acc.id));
    assert.deepEqual({ d: draft.debit, c: draft.credit, bal: draft.balance, dd: draft.draftDebit, dc: draft.draftCredit }, { d: '0', c: '0', bal: '0', dd: '1000.00000000', dc: '250.50000000' });
    await as(A, () => svc.post(r1.id, ACTOR));
    await as(A, () => svc.post(r2.id, ACTOR));
    const cancelled = await newReceipt(A);
    await as(A, () => svc.createItem(cancelled.id, { accountId: acc.id, debit: 5000 }, ACTOR));
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET "IsCancelled" = 1 WHERE "RecId" = ${cancelled.id}`);
    const deleted = await newReceipt(A);
    await as(A, () => svc.createItem(deleted.id, { accountId: acc.id, debit: 7000 }, ACTOR));
    await as(A, () => svc.remove(deleted.id, ACTOR));

    const b = await as(A, () => svc.accountBalance(acc.id));
    assert.deepEqual({ d: b.debit, c: b.credit, bal: b.balance, side: b.side, dd: b.draftDebit }, { d: '1000.00000000', c: '250.50000000', bal: '749.5', side: 'DB', dd: '0' });
    await assert.rejects(as(B, () => svc.accountBalance(acc.id)), /Account not found/);
  });

  test('attachments: upload, list, download and soft delete on the GL receipt; other companies get 404', async () => {
    const r = await newReceipt(A);
    const up = await as(A, () => files.upload(r.id, { kind: 'document', fileName: 'voucher.txt', dataUrl: 'data:text/plain;base64,aGVsbG8=' }, 7));
    assert.deepEqual((await as(A, () => files.list(r.id, 'document'))).map((f: any) => f.fileName), ['voucher.txt']);
    const content = await as(A, () => files.content(r.id, up.id));
    assert.equal(Buffer.from(content.buffer).toString(), 'hello');
    await assert.rejects(as(A, () => files.upload(r.id, { kind: 'document', fileName: 'x.exe', dataUrl: 'data:a/b;base64,AA==' }, 7)), /Only PDF/);
    await assert.rejects(as(B, () => files.list(r.id, 'document')), /not found/);
    await assert.rejects(as(B, () => files.content(r.id, up.id)), /not found/);
    await assert.rejects(as(B, () => files.remove(r.id, up.id, 7)), /not found/);
    await as(A, () => files.remove(r.id, up.id, 7));
    assert.equal((await as(A, () => files.list(r.id, 'document'))).length, 0);
  });
});

describe('GL receipt permissions', () => {
  const reflector = new Reflector();
  const resolve = (handler: keyof GlReceiptController, method: string) =>
    resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [GlReceiptController.prototype[handler] as any, GlReceiptController]), method);

  test('writes need the existing financial-receipts permissions; reads need a signed-in user', () => {
    const perm = (action: string) => ({ kind: 'permissions', permissions: [{ module: 'financial-receipts', action }], source: 'module' });
    assert.deepEqual(resolve('create', 'POST'), perm('create'));
    assert.deepEqual(resolve('updateItem', 'PUT'), perm('update'));
    assert.deepEqual(resolve('removeItem', 'DELETE'), perm('delete'));
    assert.deepEqual(resolve('remove', 'DELETE'), perm('delete'));
    assert.deepEqual(resolve('uploadAttachment', 'POST'), perm('create'));
    assert.deepEqual(resolve('list', 'GET'), { kind: 'authenticated' });
  });
});
