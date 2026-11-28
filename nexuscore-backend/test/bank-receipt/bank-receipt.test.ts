// Bank Receipts (Finance ERP › General Ledger › Bank Receipts) on the legacy FI_BankReceipt /
// FI_BankReceiptItem / FI_BankReceiptAttachment tables — on the throwaway test database only
// (`npm run test:bank-receipt`). Every row used here is created by this file; nothing pre-existing is
// modified, and nothing is posted, approved or reversed.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { BankReceiptService, BankReceiptActor } from '../../src/modules/legacy-erp/bank-receipt.service';
import { BankReceiptAttachmentsService } from '../../src/modules/legacy-erp/bank-receipt-attachments.service';
import { BankReceiptController } from '../../src/modules/legacy-erp/bank-receipt.controller';
import { BANK_RECEIPT_TYPES } from '../../src/modules/legacy-erp/bank-receipt-types.config';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let svc: BankReceiptService;
let files: BankReceiptAttachmentsService;
let A: LegacyCompanyContext;
let B: LegacyCompanyContext;
const ACTOR: BankReceiptActor = { userId: 7 };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const dbRow = async (sql: Prisma.Sql) => (await prisma.$queryRaw<any[]>(sql))[0];
const rowsOf = (r: any) => (Array.isArray(r) ? r : r.rows);

// Masters of company A (legacy 1) and company B (created here).
const m = { bankAccA: 0, bankAccA2: 0, bankAccOff: 0, bankAccB: 0, glA: 0, glOffA: 0, glB: 0, caA: 0, caB: 0, ccA: 0, forex: 0 };
// A unique receipt type number range would collide with other runs; receipts are found by id instead.

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace', 'FI_Bank', 'FI_BankAccount', 'MD_Forex']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  const bId = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('B').slice(0, 25)}, 'Company B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const bWp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${bId}, ${uniq('WB').slice(0, 25)}, 'B', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const coA = await prisma.company.create({ data: { name: uniq('A'), slug: uniq('a').toLowerCase() } });
  const coB = await prisma.company.create({ data: { name: uniq('B'), slug: uniq('b').toLowerCase() } });
  A = { companyId: coA.id, legacyCompanyId: 1, workplaceId: 1 };
  B = { companyId: coB.id, legacyCompanyId: bId, workplaceId: bWp };

  const bank = (cid: number) => one(Prisma.sql`INSERT INTO "FI_Bank" ("CompanyId", "BankCode", "BankName", "InUse", "IsDeleted", "UUID") VALUES (${cid}, ${uniq('BK').slice(0, 25)}, 'Soneri Bank', 1, 0, gen_random_uuid()) RETURNING "RecId" as id`);
  const bankAcc = (bankId: number, inUse = 1) => one(Prisma.sql`INSERT INTO "FI_BankAccount" ("BankId", "AccountCode", "AccountName", "AccountNo", "IbanNo", "SpecialCode", "InUse", "IsDeleted", "UUID")
    VALUES (${bankId}, ${uniq('0').slice(0, 25)}, ${uniq('Soneri Bank A/C#')}, '02011735301', 'PK00SONE0000002011735301', 'SP1', ${inUse}, 0, gen_random_uuid()) RETURNING "RecId" as id`);
  const bankA = await bank(1);
  const bankB = await bank(bId);
  m.bankAccA = await bankAcc(bankA);
  m.bankAccA2 = await bankAcc(bankA);
  m.bankAccOff = await bankAcc(bankA, 0);
  m.bankAccB = await bankAcc(bankB);
  const gl = (cid: number, inUse = 1) => one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${cid}, ${uniq('06-04-')}, 'Bank Charges', ${inUse}, 0) RETURNING "RecId" as id`);
  m.glA = await gl(1);
  m.glOffA = await gl(1, 0);
  m.glB = await gl(bId);
  m.caA = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('CA')}, 'Party A', 0) RETURNING "RecId" as id`);
  m.caB = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (${bId}, ${uniq('CA')}, 'Party B', 0) RETURNING "RecId" as id`);
  m.ccA = await one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted") VALUES (1, ${uniq('CC')}, 'Main', 1, 0) RETURNING "RecId" as id`);
  m.forex = await one(Prisma.sql`INSERT INTO "MD_Forex" ("ForexCode", "ForexName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('F').slice(0, 25)}, 'Test forex', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);

  const guard = new DeleteDependencyService(prisma);
  svc = new BankReceiptService(prisma, guard, { recordSafe: async () => {} } as any);
  files = new BankReceiptAttachmentsService(prisma);
});
after(async () => {
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

const newReceipt = (ctx: LegacyCompanyContext, receiptType = 1, extra: Record<string, any> = {}) =>
  as(ctx, () => svc.create({ receiptType, receiptDate: '2026-03-26', ...extra }, ACTOR));

describe('Bank receipt types', () => {
  test('are exactly the legacy list (id + label), type 4 credit-only', () => {
    assert.deepEqual(BANK_RECEIPT_TYPES.map((t) => `${t.receiptType}-${t.label}`), [
      '1-Bank Transaction Receipt', '2-Remittance Receipt', '3-Money Order Received', '4-Bank Payment', '5-Bank Special Receipt',
      '6-Opening Receipt', '8-Forex Selling Document', '9-Forex Purchase Document', '13-Cheque Collection', '14-Cheque Payment',
    ]);
    assert.deepEqual(BANK_RECEIPT_TYPES.filter((t) => t.amountSide === 'credit').map((t) => t.receiptType), [4]);
  });

  test('an unknown type is refused', async () => {
    await assert.rejects(newReceipt(A, 7), /Unknown bank receipt type/);
    await assert.rejects(newReceipt(A, 99), /Unknown bank receipt type/);
  });
});

describe('Header', () => {
  test('numbered per company + type (8 digits), stamped with the company, header fields saved', async () => {
    const r1 = await newReceipt(A, 13, { documentNo: 'DOC-1', specialCode: 'SP', accessCode: 'AC', controlCode: 0, explanation: 'something', costCenterId: m.ccA, forexId: m.forex, forexRate: 1 });
    const r2 = await newReceipt(A, 13);
    assert.match(r1.receiptNo, /^\d{8}$/);
    assert.equal(BigInt(r2.receiptNo), BigInt(r1.receiptNo) + 1n);
    assert.equal(r1.receiptType, 13);
    assert.equal(r1.receiptTypeLabel, 'Cheque Collection');
    assert.equal(r1.receiptDate, '2026-03-26');
    assert.equal(r1.costCenterId, m.ccA);
    assert.equal(r1.readOnlyReason, null);
    const raw = await dbRow(Prisma.sql`SELECT "CompanyId", "WorkplaceId", "DocumentNo", "SpecialCode", "AccessCode", "ControlCode", "Explanation", "InsertedBy", "IsDeleted" FROM "FI_BankReceipt" WHERE "RecId" = ${r1.id}`);
    assert.deepEqual(raw, { CompanyId: 1, WorkplaceId: 1, DocumentNo: 'DOC-1', SpecialCode: 'SP', AccessCode: 'AC', ControlCode: 0, Explanation: 'something', InsertedBy: 7, IsDeleted: 0 });
    // Another type has its own series; preview = next number.
    const preview = await as(A, () => svc.nextReceiptNo(14));
    const r3 = await newReceipt(A, 14);
    assert.equal(r3.receiptNo, preview);
  });

  test('a manual Receipt No must be free in that type (case-insensitive); the same number is fine in another type', async () => {
    const no = uniq('M').slice(0, 25);
    await newReceipt(A, 2, { receiptNo: no });
    await assert.rejects(newReceipt(A, 2, { receiptNo: no.toLowerCase() }), /already exists/);
    await newReceipt(A, 3, { receiptNo: no });
    const found = await as(A, () => svc.getByReceiptNo(2, no));
    assert.equal(found.receiptType, 2);
  });

  test('validation: date required, field lengths, type cannot change', async () => {
    await assert.rejects(as(A, () => svc.create({ receiptType: 1 }, ACTOR)), /Receipt Date is required/);
    await assert.rejects(newReceipt(A, 1, { specialCode: 'X'.repeat(16) }), /Special Code is 16 characters — at most 15/);
    await assert.rejects(newReceipt(A, 1, { explanation: 'X'.repeat(101) }), /Explanation is 101 characters/);
    const r = await newReceipt(A, 1);
    await assert.rejects(as(A, () => svc.update(r.id, { receiptType: 2 }, ACTOR)), /cannot be changed/);
  });

  test('list: company-scoped, filter by type and date range, search, sort', async () => {
    const tag = uniq('LIST');
    const a1 = await newReceipt(A, 1, { explanation: tag, receiptDate: '2026-03-11' });
    const a2 = await newReceipt(A, 4, { explanation: tag, receiptDate: '2026-03-26' });
    const b1 = await newReceipt(B, 1, { explanation: tag });
    const listA = rowsOf(await as(A, () => svc.list(tag, {}, { page: 1, pageSize: 50 })));
    assert.deepEqual(listA.map((r: any) => r.id), [a2.id, a1.id], 'newest date first by default');
    assert.ok(!listA.some((r: any) => r.id === b1.id), 'other company never listed');
    assert.equal(listA[0].receiptTypeLabel, 'Bank Payment');
    const t1 = rowsOf(await as(A, () => svc.list(tag, { receiptType: '1' }, null)));
    assert.deepEqual(t1.map((r: any) => r.id), [a1.id]);
    const ranged = rowsOf(await as(A, () => svc.list(tag, { dateFrom: '2026-03-20', dateTo: '2026-03-26' }, null)));
    assert.deepEqual(ranged.map((r: any) => r.id), [a2.id]);
    const asc = rowsOf(await as(A, () => svc.list(tag, {}, { page: 1, pageSize: 50, sortBy: 'receiptType', sortDir: 'asc' })));
    assert.deepEqual(asc.map((r: any) => r.receiptType), [1, 4]);
    await assert.rejects(as(A, () => svc.list(tag, { receiptType: '7' }, null)), /Unknown bank receipt type/);
  });

  test('another company can neither read nor change a receipt', async () => {
    const r = await newReceipt(A, 1);
    await assert.rejects(as(B, () => svc.get(r.id)), /not found/);
    await assert.rejects(as(B, () => svc.update(r.id, { explanation: 'x' }, ACTOR)), /not found/);
    await assert.rejects(as(B, () => svc.remove(r.id, ACTOR)), /not found/);
    await assert.rejects(as(B, () => svc.listItems(r.id)), /not found/);
    await assert.rejects(as(B, () => svc.createItem(r.id, { bankAccountId: m.bankAccB, credit: 1 }, ACTOR)), /not found/);
    await assert.rejects(as(B, () => files.list(r.id, 'document')), /not found/);
  });
});

describe('Lines', () => {
  test('need a bank account of the company (in use when chosen); references must be the company\'s own', async () => {
    const r = await newReceipt(A, 1);
    await assert.rejects(as(A, () => svc.createItem(r.id, { credit: 5 }, ACTOR)), /Bank account is required/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccB, credit: 5 }, ACTOR)), /Bank account not found/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccOff, credit: 5 }, ACTOR)), /not in use/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, glAccountId: m.glB, credit: 5 }, ACTOR)), /Account not found/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, glAccountId: m.glOffA, credit: 5 }, ACTOR)), /inactive/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, currentAccountId: m.caB, credit: 5 }, ACTOR)), /Current account not found/);
    // B's picker never offers A's bank accounts, and vice versa.
    const pickA = await as(A, () => svc.bankAccounts());
    assert.ok(pickA.some((x: any) => x.id === m.bankAccA) && !pickA.some((x: any) => x.id === m.bankAccB) && !pickA.some((x: any) => x.id === m.bankAccOff));
    const byId = await as(A, () => svc.bankAccounts(undefined, m.bankAccOff));
    assert.equal(byId[0]?.id, m.bankAccOff, 'by id: an account not in use still resolves (saved lines keep it)');
    assert.deepEqual(await as(B, () => svc.bankAccounts(undefined, m.bankAccA)), []);
  });

  test('saved with every grid column, numbered, totals kept in step; header date copied to lines', async () => {
    const r = await newReceipt(A, 1);
    const l1 = await as(A, () => svc.createItem(r.id, {
      bankAccountId: m.bankAccA, glAccountId: m.glA, currentAccountId: m.caA, documentNo: 'D1', explanation: 'Bank charges',
      currentAccountBank: 'HBL', currentAccountBankBranch: 'Main', currentAccountAccountNo: '123', ibanNo: 'PK00', controlCode: 2,
      costCenterId: m.ccA, isAdvancePayment: true, credit: 8780, forexId: m.forex, forexRate: 1, forexCredit: 0,
    }, ACTOR));
    assert.equal(l1.itemOrderNo, 1);
    assert.equal(l1.bankAccountId, m.bankAccA);
    assert.match(l1.bankAccountName, /^Soneri Bank A\/C#/);
    assert.equal(l1.bankAccountAccountNo, '02011735301');
    assert.equal(l1.bankAccountIbanNo, 'PK00SONE0000002011735301');
    assert.equal(l1.glAccountName, 'Bank Charges');
    assert.equal(l1.currentAccountName, 'Party A');
    assert.equal(l1.isAdvancePayment, true);
    assert.equal(l1.controlCode, 2);
    assert.equal(l1.credit, 8780);
    const l2 = await as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA2, debit: 100 }, ACTOR));
    assert.equal(l2.itemOrderNo, 2);
    let h = await as(A, () => svc.get(r.id));
    assert.deepEqual([h.debit, h.credit], [100, 8780]);
    await as(A, () => svc.updateItem(r.id, l1.id, { credit: 46294 }, ACTOR));
    await as(A, () => svc.removeItem(r.id, l2.id, ACTOR));
    h = await as(A, () => svc.get(r.id));
    assert.deepEqual([h.debit, h.credit], [0, 46294]);
    const items = await as(A, () => svc.listItems(r.id));
    assert.deepEqual(items.map((i: any) => i.id), [l1.id]);
    await as(A, () => svc.update(r.id, { receiptDate: '2026-04-01' }, ACTOR));
    const raw = await dbRow(Prisma.sql`SELECT to_char("ReceiptDate", 'YYYY-MM-DD') as d, "ReceiptType" as t FROM "FI_BankReceiptItem" WHERE "RecId" = ${l1.id}`);
    assert.deepEqual(raw, { d: '2026-04-01', t: 1 });
  });

  test('amount rules: non-negative, not both sides; type 4 (Bank Payment) is credit-only', async () => {
    const r = await newReceipt(A, 1);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: -1 }, ACTOR)), /cannot be negative/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: 1, debit: 1 }, ACTOR)), /not both/);
    await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, forexCredit: 1, forexDebit: 1 }, ACTOR)), /not both/);
    const l = await as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: 5 }, ACTOR));
    await assert.rejects(as(A, () => svc.updateItem(r.id, l.id, { debit: 5 }, ACTOR)), /not both/, 'merged with the saved credit');
    const mo = await newReceipt(A, 4);
    assert.equal(mo.amountSide, 'credit');
    await assert.rejects(as(A, () => svc.createItem(mo.id, { bankAccountId: m.bankAccA, debit: 5 }, ACTOR)), /credit-only/);
    await assert.rejects(as(A, () => svc.createItem(mo.id, { bankAccountId: m.bankAccA, forexDebit: 5 }, ACTOR)), /credit-only/);
    await as(A, () => svc.createItem(mo.id, { bankAccountId: m.bankAccA, credit: 5 }, ACTOR));
  });
});

describe('Read-only and delete', () => {
  test('approved, locked, cancelled or GL-linked receipts are read-only (header, lines, attachments, delete)', async () => {
    for (const flag of ['IsApproved', 'IsLocked', 'IsCancelled', 'GLReceiptId'] as const) {
      const r = await newReceipt(A, 1);
      const l = await as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: 1 }, ACTOR));
      if (flag === 'GLReceiptId') {
        const gl = await one(Prisma.sql`INSERT INTO "GL_Receipt" ("CompanyId", "ReceiptType", "ReceiptNo", "IsDeleted", "UUID") VALUES (1, 1, ${uniq('T').slice(0, 25)}, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
        await prisma.$executeRaw(Prisma.sql`UPDATE "FI_BankReceipt" SET "GLReceiptId" = ${gl} WHERE "RecId" = ${r.id}`);
      } else {
        await prisma.$executeRawUnsafe(`UPDATE "FI_BankReceipt" SET "${flag}" = 1 WHERE "RecId" = ${r.id}`);
      }
      assert.ok((await as(A, () => svc.get(r.id))).readOnlyReason, flag);
      await assert.rejects(as(A, () => svc.update(r.id, { explanation: 'x' }, ACTOR)), /cannot be changed/, flag);
      await assert.rejects(as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: 1 }, ACTOR)), /cannot be changed/, flag);
      await assert.rejects(as(A, () => svc.updateItem(r.id, l.id, { credit: 2 }, ACTOR)), /cannot be changed/, flag);
      await assert.rejects(as(A, () => svc.removeItem(r.id, l.id, ACTOR)), /cannot be changed/, flag);
      await assert.rejects(as(A, () => svc.remove(r.id, ACTOR)), /cannot be changed/, flag);
      await assert.rejects(as(A, () => files.upload(r.id, { kind: 'document', fileName: 'a.txt', dataUrl: 'data:text/plain;base64,aGk=' }, 7)), /read-only/, flag);
    }
  });

  test('delete is a soft delete of the receipt and its lines, refused while another record refers to it', async () => {
    const r = await newReceipt(A, 1);
    const l = await as(A, () => svc.createItem(r.id, { bankAccountId: m.bankAccA, credit: 1 }, ACTOR));
    await as(A, () => svc.remove(r.id, ACTOR));
    assert.deepEqual(await dbRow(Prisma.sql`SELECT h."IsDeleted" as h, i."IsDeleted" as i FROM "FI_BankReceipt" h JOIN "FI_BankReceiptItem" i ON i."BankReceiptId" = h."RecId" WHERE h."RecId" = ${r.id}`), { h: 1, i: 1 });
    await assert.rejects(as(A, () => svc.get(r.id)), /not found/);

    const used = await newReceipt(A, 1);
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "IM_Invoice" ("CompanyId", "ReceiptType", "ReceiptNo", "BankReceiptId", "IsDeleted") VALUES (1, 2, ${uniq('INV').slice(0, 25)}, ${used.id}, 0)`);
    await assert.rejects(as(A, () => svc.remove(used.id, ACTOR)), /related Invoice records exist/);
    assert.ok(await as(A, () => svc.get(used.id)));
    void l;
  });

  test('attachments: upload, list, content, remove', async () => {
    const r = await newReceipt(A, 1);
    const up = await as(A, () => files.upload(r.id, { kind: 'document', fileName: 'slip.txt', dataUrl: 'data:text/plain;base64,aGVsbG8=' }, 7));
    assert.equal(up.fileType, 'TXT');
    const listed = await as(A, () => files.list(r.id, 'document'));
    assert.deepEqual(listed.map((x: any) => x.id), [up.id]);
    const c = await as(A, () => files.content(r.id, up.id));
    assert.equal(c.buffer.toString(), 'hello');
    await assert.rejects(as(A, () => files.upload(r.id, { kind: 'document', fileName: 'x.exe', dataUrl: 'data:a;base64,aGk=' }, 7)), /Only PDF/);
    await as(A, () => files.remove(r.id, up.id, 7));
    assert.deepEqual(await as(A, () => files.list(r.id, 'document')), []);
  });
});

describe('Routes', () => {
  test('writes need the financial-receipts permissions; reads are open to signed-in users; approval and posting routes are exactly these', () => {
    const reflector = new Reflector();
    const proto = BankReceiptController.prototype as any;
    const resolve = (method: string, http: string) =>
      resolveRequiredPermissions(<T>(key: string) => reflector.getAllAndOverride<T>(key, [proto[method], BankReceiptController]), http);
    assert.deepEqual(resolve('create', 'POST'), { kind: 'permissions', permissions: [{ module: 'financial-receipts', action: 'create' }], source: 'module' });
    assert.deepEqual(resolve('updateItem', 'PUT'), { kind: 'permissions', permissions: [{ module: 'financial-receipts', action: 'update' }], source: 'module' });
    assert.deepEqual(resolve('remove', 'DELETE'), { kind: 'permissions', permissions: [{ module: 'financial-receipts', action: 'delete' }], source: 'module' });
    assert.deepEqual(resolve('list', 'GET'), { kind: 'authenticated' });
    // Approval and GL posting (bank-receipt-posting.test.ts covers their behaviour and permissions).
    assert.deepEqual(Object.getOwnPropertyNames(proto).filter((n) => /post|approv|reverse|submit|reject/i.test(n)).sort(),
      ['approvalStatus', 'approve', 'post', 'postingPreview', 'reject', 'reverse', 'submitForApproval', 'unapprove']);
  });
});
