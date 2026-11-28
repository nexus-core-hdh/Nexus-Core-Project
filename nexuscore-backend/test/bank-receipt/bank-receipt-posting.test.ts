// Bank Receipt approval and General Ledger posting (bank-receipt.service.ts approve / unapprove,
// bank-receipt-posting.service.ts) — on the throwaway test database only (`npm run test:bank-receipt`).
// Every row is created by this file, in two fresh legacy companies; nothing pre-existing is modified.
// The staged migration 20261117000000_bank_receipt_party_ledger_source is applied to the TEST database
// by prepare-test-db.ts (never to the development database).
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ApprovalService } from '../../src/modules/approval/approval.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { GlReceiptService } from '../../src/modules/legacy-erp/gl-receipt.service';
import { GlBalanceService } from '../../src/modules/legacy-erp/gl-balance.service';
import { PartyLedgerService } from '../../src/modules/legacy-erp/party-ledger.service';
import { BankReceiptService } from '../../src/modules/legacy-erp/bank-receipt.service';
import { BankReceiptController } from '../../src/modules/legacy-erp/bank-receipt.controller';
import { BankReceiptPostingService, bankReceiptLedgerReady, BANK_RECEIPT_POSTING } from '../../src/modules/legacy-erp/bank-receipt-posting.service';
import { accountingSchemaReady, resetAccountingSchemaCache } from '../../src/modules/legacy-erp/accounting-schema';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

const SCREEN_KEY = '/finance-erp/general-ledger/bank-receipts';
let prisma: PrismaService;
let svc: BankReceiptService;
let posting: BankReceiptPostingService;
let C: LegacyCompanyContext;
let D: LegacyCompanyContext;
let ALICE: string;
let BOB: string;
let savedConfig: any = null;
const ACTOR = { userId: 7, auditUserId: undefined as string | undefined, auditCompanyId: undefined as string | undefined };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const rows = (sql: Prisma.Sql) => prisma.$queryRaw<any[]>(sql);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const msg = (p: Promise<unknown>) => p.then(() => '', (e: any) => String(e?.response?.message ?? e?.message ?? e));

const acc: Record<string, number> = {};
const party: Record<string, number> = {};
const bankAcc: Record<string, number> = {};
const cc: Record<string, number> = {};

const newCompany = async () => {
  const id = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C').slice(0, 25)}, 'Bank posting test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const wp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${id}, ${uniq('W').slice(0, 25)}, 'W', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const co = await prisma.company.create({ data: { name: uniq('Co'), slug: uniq('co').toLowerCase() } });
  return { companyId: co.id, legacyCompanyId: id, workplaceId: wp } as LegacyCompanyContext;
};
const glAccount = (company: number, name: string, inUse = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${company}, ${uniq('GL-')}, ${name}, ${inUse}, 0) RETURNING "RecId" as id`);
const costCenter = (company: number) =>
  one(Prisma.sql`INSERT INTO "FI_CostCenter" ("CompanyId", "CostCenterCode", "CostCenterName", "InUse", "IsDeleted") VALUES (${company}, ${uniq('CC')}, 'CC', 1, 0) RETURNING "RecId" as id`);
const newBankAccount = async (company: number) => {
  const bank = await one(Prisma.sql`INSERT INTO "FI_Bank" ("CompanyId", "BankCode", "BankName", "InUse", "IsDeleted", "UUID") VALUES (${company}, ${uniq('BK').slice(0, 25)}, 'Meezan', 1, 0, gen_random_uuid()) RETURNING "RecId" as id`);
  return one(Prisma.sql`INSERT INTO "FI_BankAccount" ("BankId", "AccountCode", "AccountName", "InUse", "IsDeleted", "UUID")
    VALUES (${bank}, ${uniq('0').slice(0, 25)}, 'Meezan saving', 1, 0, gen_random_uuid()) RETURNING "RecId" as id`);
};
/** A bank account Integration row (Bank Account card › Integration). */
const integration = (bankAccountId: number, typeNo: number, glAccountId: number | null, costCenterId: number | null, inUse = 1) =>
  one(Prisma.sql`INSERT INTO "FI_BankAccountIA" ("BankAccountId", "TypeNo", "GLAccountId", "CostCenterId", "InUse", "InsertedAt", "InsertedBy", "IsDeleted", "UUID")
    VALUES (${bankAccountId}, ${typeNo}, ${glAccountId}, ${costCenterId}, ${inUse}, now(), 7, 0, gen_random_uuid()) RETURNING "RecId" as id`);

type L = { bank?: number; party?: number; gl?: number; credit?: number; cc?: number };
/** A type-4 (Bank Payment) receipt with these lines, in company C unless given. */
async function payment(lines: L[], ctx: LegacyCompanyContext = C, receiptType = 4) {
  return as(ctx, async () => {
    const h: any = await svc.create({ receiptType, receiptDate: '2026-11-17', explanation: 'test payment' }, ACTOR);
    for (const l of lines) {
      await svc.createItem(Number(h.id), { bankAccountId: l.bank ?? bankAcc.main, currentAccountId: l.party ?? null, glAccountId: l.gl ?? null,
        credit: l.credit ?? 1000, costCenterId: l.cc ?? null }, ACTOR);
    }
    return Number(h.id);
  });
}
const approve = (id: number, ctx: LegacyCompanyContext = C, user = BOB) => as(ctx, () => svc.approve(id, user, undefined, ctx.companyId));
const voucherLines = (glReceiptId: number) => rows(Prisma.sql`
  SELECT "AccountId"::int as a, "Debit"::float8 as d, "Credit"::float8 as c, "CostCenterId"::int as cc FROM "GL_ReceiptItem"
  WHERE "GLReceiptId" = ${glReceiptId} AND COALESCE("IsDeleted", 0) = 0 ORDER BY "ItemOrderNo", "RecId"`);
const entries = (glReceiptId: number) => rows(Prisma.sql`
  SELECT "currentAccountId"::int as p, "role", "debit"::float8 as d, "credit"::float8 as c, "sourceType" as s, "sourceId"::int as src, "glAccountId"::int as a
  FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" = ${glReceiptId} ORDER BY "id"`);
const head = async (id: number) => (await rows(Prisma.sql`
  SELECT "GLReceiptId"::int as gl, COALESCE("IsLocked", 0)::int as locked, COALESCE("IsApproved", 0)::int as approved FROM "FI_BankReceipt" WHERE "RecId" = ${id}`))[0];
const voucherCount = async (ctx: LegacyCompanyContext) => Number((await rows(Prisma.sql`SELECT count(*)::int as n FROM "GL_Receipt" WHERE "CompanyId" = ${ctx.legacyCompanyId}`))[0].n);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  resetAccountingSchemaCache();
  assert.equal(await accountingSchemaReady(prisma), true, 'accounting subledger applied to the test database');
  assert.equal(await bankReceiptLedgerReady(prisma), true, 'staged bank-receipt subledger source applied to the test database');
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace', 'FI_Bank', 'FI_BankAccount']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  C = await newCompany();
  D = await newCompany();
  const audit = new AuditService(prisma);
  const guard = new DeleteDependencyService(prisma);
  const balances = new GlBalanceService(prisma);
  const ledger = new PartyLedgerService(prisma);
  const gl = new GlReceiptService(prisma, guard, audit, balances, ledger);
  svc = new BankReceiptService(prisma, guard, audit, new ApprovalService(prisma, audit));
  posting = new BankReceiptPostingService(prisma, gl, audit, ledger);
  const newUser = async (n: string) => (await prisma.user.create({ data: { companyId: C.companyId, name: n, email: `${n}-${RUN}@test.invalid`.toLowerCase(), password: 'x' } })).id;
  ALICE = await newUser('alice');
  BOB = await newUser('bob');
  savedConfig = await prisma.approvalConfiguration.findUnique({ where: { screenKey: SCREEN_KEY } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: SCREEN_KEY } });

  const c = C.legacyCompanyId;
  acc.bank = await glAccount(c, 'Meezan current Account');
  acc.bank2 = await glAccount(c, 'Second bank');
  acc.payable = await glAccount(c, 'Payable - zain industries');
  acc.expense = await glAccount(c, 'Bank charges');
  acc.closed = await glAccount(c, 'Closed account', 0);
  cc.bank = await costCenter(c);
  cc.line = await costCenter(c);
  party.supplier = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
    VALUES (${c}, ${uniq('CS-')}, 'zain industries', ${acc.payable}, ${acc.payable}, 0) RETURNING "RecId" as id`);
  party.noSupplierGl = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "CustomerGLAccountId", "IsDeleted")
    VALUES (${c}, ${uniq('CS-')}, 'customer only', ${acc.payable}, 0) RETURNING "RecId" as id`);
  party.bankAsSupplier = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "IsDeleted")
    VALUES (${c}, ${uniq('CS-')}, 'mapped to the bank GL', ${acc.bank}, 0) RETURNING "RecId" as id`);
  bankAcc.main = await newBankAccount(c);
  await integration(bankAcc.main, 1, acc.bank, cc.bank);
  await integration(bankAcc.main, 7, acc.bank2, null); // another account type: never used for type 4
  bankAcc.unmapped = await newBankAccount(c);
  bankAcc.notInUse = await newBankAccount(c);
  await integration(bankAcc.notInUse, 1, acc.bank, null, 0);
  bankAcc.twice = await newBankAccount(c);
  await integration(bankAcc.twice, 1, acc.bank, null);
  await integration(bankAcc.twice, 1, acc.bank2, null);
  bankAcc.noGl = await newBankAccount(c);
  await integration(bankAcc.noGl, 1, null, null);
  bankAcc.closedGl = await newBankAccount(c);
  await integration(bankAcc.closedGl, 1, acc.closed, null);
});

after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: SCREEN_KEY } });
  if (savedConfig) await prisma.approvalConfiguration.create({ data: savedConfig });
  setNonHttpLegacyCompanyDefault({ companyId: 'test-default', legacyCompanyId: 1, workplaceId: 1 });
  await prisma.$disconnect();
});

describe('Bank Payment posting: account selection', () => {
  test('current account: Dr its Supplier GL Account / Cr the bank account\'s CHS-Current Account GL; cost centers; supplier entry; receipt linked and locked', async () => {
    const id = await payment([{ party: party.supplier, credit: 150004, cc: cc.line }]);
    await approve(id);
    const preview: any = await as(C, () => posting.preview(id));
    assert.deepEqual([preview.postable, preview.errors, preview.warnings], [true, [], []]);
    const r: any = await as(C, () => posting.post(id, ACTOR));
    assert.deepEqual((await voucherLines(r.glReceiptId)).map((l) => [l.a, l.d, l.c, l.cc]), [
      [acc.payable, 150004, 0, cc.line], // opposite side: the line's cost center
      [acc.bank, 0, 150004, cc.bank], // bank side: the Integration row's cost center
    ]);
    assert.deepEqual((await entries(r.glReceiptId)).map((e) => [e.p, e.role, e.d, e.c, e.s, e.src, e.a]),
      [[party.supplier, 'supplier', 150004, 0, 'bank-receipt', id, acc.payable]]);
    assert.deepEqual(await head(id), { gl: r.glReceiptId, locked: 1, approved: 1 });
    const h: any = await as(C, () => svc.get(id));
    assert.deepEqual([h.readOnlyReason, h.glReceiptNo], ['posted to the general ledger', r.glReceiptNo]);
  });

  test('current account AND a direct GL account: posts to the Supplier GL Account only, with a warning; the GL account is not used', async () => {
    const id = await payment([{ party: party.supplier, gl: acc.expense, credit: 250 }]);
    await approve(id);
    const preview: any = await as(C, () => posting.preview(id));
    assert.equal(preview.postable, true);
    assert.equal(preview.warnings.length, 1);
    assert.match(preview.warnings[0], /Line 1: the line's GL Account will NOT be used .*Supplier GL Account/);
    const r: any = await as(C, () => posting.post(id, ACTOR));
    assert.match(r.warnings[0], /will NOT be used/);
    const lines = await voucherLines(r.glReceiptId);
    assert.deepEqual(lines.map((l) => [l.a, l.d, l.c]), [[acc.payable, 250, 0], [acc.bank, 0, 250]]);
    assert.ok(!lines.some((l) => l.a === acc.expense), 'the direct GL account is never posted');
  });

  test('direct GL account (no current account): Dr that account / Cr bank; no subledger entry; several lines balance', async () => {
    const id = await payment([{ gl: acc.expense, credit: 100.5 }, { gl: acc.expense, credit: 0.25, cc: cc.line }]);
    await approve(id);
    const r: any = await as(C, () => posting.post(id, ACTOR));
    const lines = await voucherLines(r.glReceiptId);
    assert.deepEqual(lines.map((l) => [l.a, l.d, l.c]), [[acc.expense, 100.5, 0], [acc.bank, 0, 100.5], [acc.expense, 0.25, 0], [acc.bank, 0, 0.25]]);
    const sum = (k: 'd' | 'c') => lines.reduce((s, l) => s + Math.round(l[k] * 1e4), 0);
    assert.equal(sum('d'), sum('c'));
    assert.deepEqual(await entries(r.glReceiptId), []);
  });
});

describe('Bank Payment posting: refusals write nothing', () => {
  const refused = async (lines: L[], pattern: RegExp) => {
    const id = await payment(lines);
    await approve(id);
    const before = await voucherCount(C);
    const preview: any = await as(C, () => posting.preview(id));
    assert.equal(preview.postable, false);
    assert.ok(preview.errors.some((e: string) => pattern.test(e)), `preview errors ${JSON.stringify(preview.errors)} include ${pattern}`);
    assert.match(await msg(as(C, () => posting.post(id, ACTOR))), pattern);
    assert.equal(await voucherCount(C), before, 'no voucher written');
    assert.deepEqual(await head(id), { gl: null, locked: 0, approved: 1 });
  };

  test('neither a current account nor a GL account', () => refused([{}], /neither a Current Account nor a GL Account/));
  test('bank account without a CHS-Current Account Integration row', () => refused([{ bank: bankAcc.unmapped, gl: acc.expense }], /has no CHS-Current Account Integration mapping/));
  test('mapping not In Use', () => refused([{ bank: bankAcc.notInUse, gl: acc.expense }], /mapping is not In Use/));
  test('two mappings for the type (ambiguous)', () => refused([{ bank: bankAcc.twice, gl: acc.expense }], /has 2 CHS-Current Account Integration rows — it must have exactly one/));
  test('mapping without a GL account', () => refused([{ bank: bankAcc.noGl, gl: acc.expense }], /mapping has no GL account/));
  test('bank-side GL account inactive', () => refused([{ bank: bankAcc.closedGl, gl: acc.expense }], /\(bank-side\) is inactive/));
  test('current account without a Supplier GL Account', () => refused([{ party: party.noSupplierGl }], /has no Supplier GL Account/));
  test('opposite side is the bank\'s own GL account', () => refused([{ party: party.bankAsSupplier }], /is the bank account's own GL account/));

  test('opposite-side GL account made inactive after the line was saved', async () => {
    const gl = await glAccount(C.legacyCompanyId, 'later closed');
    const id = await payment([{ gl }]);
    await approve(id);
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Account" SET "InUse" = 0 WHERE "RecId" = ${gl}`);
    assert.match(await msg(as(C, () => posting.post(id, ACTOR))), /\(opposite-side\) is inactive/);
    assert.deepEqual(await head(id), { gl: null, locked: 0, approved: 1 });
  });

  test('only type 4 is posted: another type is refused with a clear message', async () => {
    assert.deepEqual(Object.keys(BANK_RECEIPT_POSTING), ['4']);
    const id = await payment([{ gl: acc.expense }], C, 1);
    await approve(id);
    assert.match(await msg(as(C, () => posting.post(id, ACTOR))), /Posting is not configured for 1-Bank Transaction Receipt: only 4-Bank Payment can be posted/);
  });

  test('another company cannot see or post the receipt', async () => {
    const id = await payment([{ gl: acc.expense }]);
    await approve(id);
    assert.match(await msg(as(D, () => posting.post(id, ACTOR))), /not found/);
    assert.match(await msg(as(D, () => posting.preview(id))), /not found/);
    assert.match(await msg(as(D, () => svc.approve(id, BOB, undefined, D.companyId))), /not found/);
  });
});

describe('approval, posting and reversal workflow', () => {
  test('posting needs approval; approval needs a line and makes the receipt read-only; unapprove reopens it', async () => {
    const empty = await payment([]);
    assert.match(await msg(approve(empty)), /Add at least one line before approving/);
    const id = await payment([{ gl: acc.expense }]);
    assert.match(await msg(as(C, () => posting.post(id, ACTOR))), /must be approved before it can be posted/);
    const p: any = await as(C, () => posting.preview(id));
    assert.deepEqual([p.status, p.postable], ['unapproved', false]);
    const h: any = await approve(id);
    assert.deepEqual([h.isApproved, h.readOnlyReason], [true, 'approved']);
    assert.match(await msg(as(C, () => svc.update(id, { explanation: 'x' }, ACTOR))), /is approved and cannot be changed/);
    const u: any = await as(C, () => svc.unapprove(id, BOB, C.companyId));
    assert.deepEqual([u.isApproved, u.readOnlyReason], [false, null]);
    await as(C, () => svc.update(id, { explanation: 'editable again' }, ACTOR));
  });

  test('duplicate posting: posting twice, or twice at once, creates exactly one voucher', async () => {
    const id = await payment([{ gl: acc.expense, credit: 42 }]);
    await approve(id);
    const before = await voucherCount(C);
    const results = await Promise.allSettled([as(C, () => posting.post(id, ACTOR)), as(C, () => posting.post(id, ACTOR))]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.match(String(failed.reason?.message), /already posted/);
    assert.equal(await voucherCount(C), before + 1);
    assert.match(await msg(as(C, () => posting.post(id, ACTOR))), /already posted/);
  });

  test('a posted receipt cannot be unapproved, edited or deleted', async () => {
    const id = await payment([{ gl: acc.expense }]);
    await approve(id);
    await as(C, () => posting.post(id, ACTOR));
    assert.match(await msg(as(C, () => svc.unapprove(id, BOB, C.companyId))), /reverse the posting before unapproving/);
    assert.match(await msg(as(C, () => svc.remove(id, ACTOR))), /posted to the general ledger and cannot be changed/);
    assert.match(await msg(as(C, () => svc.createItem(id, { bankAccountId: bankAcc.main, glAccountId: acc.expense, credit: 1 }, ACTOR))), /posted to the general ledger/);
  });

  test('reversal: mirrored voucher and supplier entry; receipt back to approved and unposted; never twice; can be posted again', async () => {
    const id = await payment([{ party: party.supplier, credit: 900, cc: cc.line }]);
    await approve(id);
    const r: any = await as(C, () => posting.post(id, ACTOR));
    const rev: any = await as(C, () => posting.reverse(id, ACTOR));
    assert.deepEqual((await voucherLines(rev.reversal.id)).map((l) => [l.a, l.d, l.c, l.cc]), [[acc.payable, 0, 900, cc.line], [acc.bank, 900, 0, cc.bank]]);
    assert.deepEqual((await entries(rev.reversal.id)).map((e) => [e.p, e.role, e.d, e.c, e.s]), [[party.supplier, 'supplier', 0, 900, 'bank-receipt-reversal']]);
    const [link] = await rows(Prisma.sql`SELECT "reversalGlReceiptId"::int as rev, "sourceType" as s FROM "GL_ReceiptReversal" WHERE "originalGlReceiptId" = ${r.glReceiptId}`);
    assert.deepEqual(link, { rev: rev.reversal.id, s: 'bank-receipt' });
    assert.deepEqual(await head(id), { gl: null, locked: 0, approved: 1 });
    assert.match(await msg(as(C, () => posting.reverse(id, ACTOR))), /is not posted/);
    const again: any = await as(C, () => posting.post(id, ACTOR));
    assert.notEqual(again.glReceiptId, r.glReceiptId);
    await as(C, () => posting.reverse(id, ACTOR));
    const u: any = await as(C, () => svc.unapprove(id, BOB, C.companyId));
    assert.equal(u.isApproved, false);
  });

  test('with an Approval Configuration: submit → pending; the submitter cannot approve; another user approves; unapprove re-submits', async () => {
    await prisma.approvalConfiguration.create({ data: { screenKey: SCREEN_KEY, approvalRequired: true, selfApprovalAllowed: false } });
    try {
      const id = await payment([{ gl: acc.expense }]);
      assert.match(await msg(approve(id)), /No approval request found/);
      await as(C, () => svc.submitForApproval(id, ALICE, C.companyId));
      assert.equal((await as(C, () => svc.getApprovalStatus(id)) as any).status, 'pending_approval');
      assert.match(await msg(approve(id, C, ALICE)), /cannot approve or reject your own submission/);
      assert.equal((await head(id)).approved, 0);
      await approve(id, C, BOB);
      assert.equal((await head(id)).approved, 1);
      await as(C, () => svc.unapprove(id, BOB, C.companyId));
      assert.deepEqual([(await head(id)).approved, (await as(C, () => svc.getApprovalStatus(id)) as any).status], [0, 'pending_approval']);
    } finally {
      await prisma.approvalConfiguration.deleteMany({ where: { screenKey: SCREEN_KEY } });
    }
  });

  test('permissions: approve/unapprove need approval:approve; post and reverse the same as Financial Receipt posting', () => {
    const reflector = new Reflector();
    const perm = (h: keyof BankReceiptController) =>
      resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [BankReceiptController.prototype[h] as any, BankReceiptController]), 'POST');
    const mods = (r: any) => r.permissions.map((p: any) => `${p.module}:${p.action}`).sort();
    assert.deepEqual(mods(perm('approve')), ['approval:approve']);
    assert.deepEqual(mods(perm('unapprove')), ['approval:approve']);
    assert.deepEqual(mods(perm('reject')), ['approval:reject']);
    assert.deepEqual(mods(perm('post')), ['approval:approve', 'financial-receipts:update']);
    assert.deepEqual(mods(perm('reverse')), ['approval:approve', 'financial-receipts:create']);
  });
});
