// Accounting: GL balances, manual voucher posting / reversal, supplier/customer subledger, Financial
// Receipt posting, reconciliation and the historical backfill — on the throwaway test database only
// (`npm run test:accounting`). Every row is created by this file, in two fresh legacy companies
// (C and D) so balances are exact; nothing pre-existing is read for an assertion or modified.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { before, after, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { Reflector } from '@nestjs/core';
import { ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { GlReceiptService, GlReceiptActor } from '../../src/modules/legacy-erp/gl-receipt.service';
import { GlReceiptController } from '../../src/modules/legacy-erp/gl-receipt.controller';
import { FiReceiptController } from '../../src/modules/legacy-erp/fi-receipt.controller';
import { GlBalanceService } from '../../src/modules/legacy-erp/gl-balance.service';
import { PartyLedgerService } from '../../src/modules/legacy-erp/party-ledger.service';
import { AccountingReconciliationService } from '../../src/modules/legacy-erp/accounting-reconciliation.service';
import { FiReceiptService } from '../../src/modules/legacy-erp/fi-receipt.service';
import { FiReceiptPostingService } from '../../src/modules/legacy-erp/fi-receipt-posting.service';
import { GlAccountService } from '../../src/modules/legacy-erp/gl-account.service';
import { AccountService } from '../../src/modules/legacy-erp/account.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { planPartyLedgerBackfill, applyPartyLedgerBackfill } from '../../src/modules/legacy-erp/party-ledger-backfill';
import { accountingSchemaReady, assertAccountingSchema, resetAccountingSchemaCache } from '../../src/modules/legacy-erp/accounting-schema';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';
import { LegacyCompanyContext } from '../../src/modules/legacy-erp/legacy-company-context.service';
import { runAsLegacyCompany, setNonHttpLegacyCompanyDefault } from '../../src/modules/legacy-erp/legacy-company-scope';

let prisma: PrismaService;
let gl: GlReceiptService;
let balances: GlBalanceService;
let ledger: PartyLedgerService;
let recon: AccountingReconciliationService;
let fi: FiReceiptService;
let fiPost: FiReceiptPostingService;
let coa: GlAccountService;
let parties: AccountService;
let C: LegacyCompanyContext;
let D: LegacyCompanyContext;
const ACTOR: GlReceiptActor = { userId: 7, auditUserId: 'user-7', auditCompanyId: 'co' };
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const rows = (sql: Prisma.Sql) => prisma.$queryRaw<any[]>(sql);
const as = <T = any>(ctx: LegacyCompanyContext, fn: () => Promise<T>): Promise<T> => runAsLegacyCompany(ctx, fn);
const msg = (p: Promise<unknown>) => p.then(() => '', (e: any) => String(e?.response?.message ?? e?.message ?? e));
const status = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e?.getStatus?.() ?? 500);

const acc: Record<string, number> = {};
const party: Record<string, number> = {};
let dAcc: number;
let dParty: number;

const glAccount = (company: number, code: string, inUse = 1) =>
  one(Prisma.sql`INSERT INTO "GL_Account" ("CompanyId", "AccountCode", "AccountName", "InUse", "IsDeleted") VALUES (${company}, ${uniq(code)}, ${code}, ${inUse}, 0) RETURNING "RecId" as id`);
const currentAccount = (company: number, name: string, sup: number | null, cus: number | null) =>
  one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "SupplierGLAccountId", "CustomerGLAccountId", "IsDeleted")
    VALUES (${company}, ${uniq('CA-')}, ${name}, ${sup}, ${cus}, 0) RETURNING "RecId" as id`);
const newCompany = async () => {
  const id = await one(Prisma.sql`INSERT INTO "MD_Company" ("CompanyCode", "CompanyName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('C').slice(0, 25)}, 'Ledger test', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const wp = await one(Prisma.sql`INSERT INTO "MD_Workplace" ("CompanyId", "WorkplaceCode", "WorkplaceName", "InUse", "IsDeleted", "UUID") VALUES (${id}, ${uniq('W').slice(0, 25)}, 'W', 1, 0, gen_random_uuid()) RETURNING "RecId" AS id`);
  const co = await prisma.company.create({ data: { name: uniq('Co'), slug: uniq('co').toLowerCase() } });
  return { companyId: co.id, legacyCompanyId: id, workplaceId: wp } as LegacyCompanyContext;
};

type Line = { acc: number; d?: number | string; c?: number | string; party?: number; role?: 'supplier' | 'customer' };
/** A draft manual voucher in `ctx` with these lines (and party choices). */
async function voucher(ctx: LegacyCompanyContext, lines: Line[], date = '2026-10-01') {
  return as(ctx, async () => {
    const h: any = await gl.create({ receiptDate: date, explanation: 'test voucher' }, ACTOR);
    for (const l of lines) {
      const item: any = await gl.createItem(h.id, { accountId: l.acc, debit: l.d ?? 0, credit: l.c ?? 0 }, ACTOR);
      if (l.party) await gl.setItemParty(h.id, item.id, { currentAccountId: l.party, role: l.role }, ACTOR);
    }
    return Number(h.id);
  });
}
const bal = async (ctx: LegacyCompanyContext, accountId: number) => (await as(ctx, () => balances.balances({ accountId })))[0];
const entries = (glReceiptId: number) => rows(Prisma.sql`
  SELECT e."currentAccountId" as p, e."role", e."debit"::text as d, e."credit"::text as c, e."sourceType" as s, e."reversesEntryId" as r, e."glAccountId" as a
  FROM "FI_PartyLedgerEntry" e WHERE e."glReceiptId" = ${glReceiptId} ORDER BY e."id"`);

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  resetAccountingSchemaCache();
  assert.equal(await accountingSchemaReady(prisma), true, 'staged accounting migration is applied to the test database');
  setNonHttpLegacyCompanyDefault(null);
  for (const t of ['MD_Company', 'MD_Workplace']) {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"${t}"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "${t}"), 1))`);
  }
  C = await newCompany();
  D = await newCompany();
  const audit = { recordSafe: async () => {} } as any;
  const guard = new DeleteDependencyService(prisma);
  balances = new GlBalanceService(prisma);
  ledger = new PartyLedgerService(prisma);
  gl = new GlReceiptService(prisma, guard, audit, balances, ledger);
  recon = new AccountingReconciliationService(prisma, balances);
  fi = new FiReceiptService(prisma, guard);
  fiPost = new FiReceiptPostingService(prisma, gl, audit, ledger);
  coa = new GlAccountService(prisma, guard, audit, balances);
  parties = new AccountService(prisma, new LegacyMasterLookupService(prisma, null as any), audit);

  const c = C.legacyCompanyId;
  for (const k of ['cash', 'bank', 'expense', 'revenue', 'payable', 'receivable', 'shared', 'payable2']) acc[k] = await glAccount(c, `${k.slice(0, 4)}-`);
  acc.closed = await glAccount(c, 'closed-', 0);
  party.supplier = await currentAccount(c, 'Supplier S', acc.payable, null);
  party.customer = await currentAccount(c, 'Customer K', null, acc.receivable);
  party.dual = await currentAccount(c, 'Both ways (two accounts)', acc.payable2, acc.receivable);
  party.sharedDual = await currentAccount(c, 'Both ways (one account)', acc.shared, acc.shared);
  party.idle = await currentAccount(c, 'No postings', null, null);
  dAcc = await glAccount(D.legacyCompanyId, 'd-cash-');
  dParty = await currentAccount(D.legacyCompanyId, 'D party', null, null);
});

after(async () => {
  await prisma.$disconnect();
});

describe('GL balances: one calculation, posted only, drafts separate', () => {
  test('a draft never counts; posting moves it into the balance; trial balance balances', async () => {
    const v = await voucher(C, [{ acc: acc.expense, d: 100 }, { acc: acc.cash, c: 100 }]);
    let e = await bal(C, acc.expense);
    assert.deepEqual([e.closing, e.draftDebit, e.side], ['0', '100.00000000', '']);
    await as(C, () => gl.post(v, ACTOR));
    e = await bal(C, acc.expense);
    assert.deepEqual([e.debit, e.closing, e.draftDebit, e.side], ['100.00000000', '100.00000000', '0', 'DB']);
    const tb = await as(C, () => balances.trialBalance());
    assert.equal(tb.balanced, true);
    assert.equal(tb.totals.debit, tb.totals.credit);
    // The GL Receipt panel uses the same calculation.
    const panel = await as(C, () => gl.accountBalance(acc.expense));
    assert.deepEqual([panel.balance, panel.side, panel.basis], ['100', 'DB', 'posted']);
    // Chart of Accounts too.
    const row = (await as(C, () => coa.list())).find((r: any) => Number(r.id) === acc.expense);
    assert.deepEqual([row.debit, row.balance, row.side], ['100.00000000', '100', 'DB']);
  });

  test('exact decimals: 0.1 + 0.2 = 0.3, no float drift', async () => {
    const v = await voucher(C, [{ acc: acc.expense, d: '0.1' }, { acc: acc.expense, d: '0.2' }, { acc: acc.bank, c: '0.3' }]);
    const before = (await bal(C, acc.bank)).closing;
    await as(C, () => gl.post(v, ACTOR));
    const after = (await bal(C, acc.bank)).closing;
    assert.equal((Number(after) - Number(before)).toFixed(8), '-0.30000000');
  });

  test('a locked but unbalanced voucher is an exception: excluded from balances, listed by the reconciliation', async () => {
    const v = await voucher(C, [{ acc: acc.revenue, c: 40 }]);
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET "IsLocked" = 1 WHERE "RecId" = ${v}`); // test data: simulates a damaged legacy row
    assert.equal((await bal(C, acc.revenue)).closing, '0');
    const r = await as(C, () => recon.run());
    const check = r.checks.find((c) => c.key === 'vouchers-balanced')!;
    assert.equal(check.status, 'fail');
    assert.ok(check.items!.some((i: any) => i.id === v));
    assert.equal(r.checks.find((c) => c.key === 'gl-balanced')!.status, 'ok', 'posted totals still balance');
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET "IsCancelled" = 1 WHERE "RecId" = ${v}`); // set aside for later checks
  });

  test('company isolation: another company sees none of it', async () => {
    const v = await voucher(D, [{ acc: dAcc, d: 55 }, { acc: dAcc, c: 55 }]);
    await as(D, () => gl.post(v, ACTOR));
    const cRows = await as(C, () => balances.balances());
    assert.ok(!cRows.some((r) => r.accountId === dAcc));
    assert.equal(await status(as(D, () => gl.accountBalance(acc.expense))), 404);
    assert.equal(await status(as(D, () => balances.accountLedger(acc.expense))), 404);
    assert.equal(await status(as(D, () => ledger.statement(party.supplier))), 404);
    assert.equal(await status(as(C, () => gl.post(v, ACTOR))), 404);
  });

  test('account ledger: opening before the start date, running balance, closing', async () => {
    const a = await glAccount(C.legacyCompanyId, 'lg-');
    const v1 = await voucher(C, [{ acc: a, d: 10 }, { acc: acc.cash, c: 10 }], '2026-01-05');
    const v2 = await voucher(C, [{ acc: a, d: 5 }, { acc: acc.cash, c: 5 }], '2026-02-05');
    const v3 = await voucher(C, [{ acc: acc.cash, d: 3 }, { acc: a, c: 3 }], '2026-02-06');
    for (const v of [v1, v2, v3]) await as(C, () => gl.post(v, ACTOR));
    const l = await as(C, () => balances.accountLedger(a, { from: '2026-02-01' }));
    assert.equal(l.opening, '10.00000000');
    assert.deepEqual(l.lines.map((x: any) => x.balance), ['15.00000000', '12.00000000']);
    assert.equal(l.closing, '12.00000000');
  });
});

describe('Account Card (Chart of Accounts): Monthly / Forex Balance Breakdowns / Forex field', () => {
  const months = (r: any) => r.rows.map((m: any) => [m.month, Number(m.debit), Number(m.credit), Number(m.balance)]);
  let forex: number;
  before(async () => {
    await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"MD_Forex"', 'RecId'), GREATEST((SELECT MAX("RecId") FROM "MD_Forex"), 1))`);
    forex = await one(Prisma.sql`INSERT INTO "MD_Forex" ("ForexCode", "ForexName", "InUse", "IsDeleted", "UUID") VALUES (${uniq('F').slice(0, 25)}, 'Card forex', 1, 0, gen_random_uuid()) RETURNING "RecId"::int as id`);
  });

  test('an account with no postings: 12 zero months, no years, zero totals — nothing is written', async () => {
    const a = await glAccount(C.legacyCompanyId, 'card0-');
    const before = await rows(Prisma.sql`SELECT count(*)::int as n FROM "GL_ReceiptItem" WHERE "AccountId" = ${a}`);
    const m: any = await as(C, () => coa.monthly(a, { year: '2026' }));
    assert.equal(m.rows.length, 12);
    assert.deepEqual(m.rows.map((r: any) => r.month), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.ok(m.rows.every((r: any) => Number(r.debit) === 0 && Number(r.credit) === 0 && Number(r.balance) === 0));
    assert.deepEqual([Number(m.totals.debit), Number(m.totals.credit), Number(m.totals.balance), m.years, m.basis], [0, 0, 0, [], 'posted']);
    assert.deepEqual(await as(C, () => coa.forexBreakdown(a, {})), []);
    assert.deepEqual(await rows(Prisma.sql`SELECT count(*)::int as n FROM "GL_ReceiptItem" WHERE "AccountId" = ${a}`), before, 'viewing writes no ledger lines');
  });

  test('posted lines per calendar month of the chosen year; drafts and other years excluded; totals; years list', async () => {
    const a = await glAccount(C.legacyCompanyId, 'card1-');
    const posted = [
      await voucher(C, [{ acc: a, d: 10 }, { acc: acc.cash, c: 10 }], '2026-01-15'),
      await voucher(C, [{ acc: a, d: '2.5' }, { acc: acc.cash, c: '2.5' }], '2026-01-20'),
      await voucher(C, [{ acc: acc.cash, d: 4 }, { acc: a, c: 4 }], '2026-03-02'),
      await voucher(C, [{ acc: a, d: 7 }, { acc: acc.cash, c: 7 }], '2025-12-31'),
    ];
    for (const v of posted) await as(C, () => gl.post(v, ACTOR));
    await voucher(C, [{ acc: a, d: 99 }, { acc: acc.cash, c: 99 }], '2026-03-05'); // draft — never counted
    const m: any = await as(C, () => coa.monthly(a, { year: '2026' }));
    const nonZero = months(m).filter((r: number[]) => r[1] || r[2]);
    assert.deepEqual(nonZero, [[1, 12.5, 0, 12.5], [3, 0, 4, -4]]);
    assert.deepEqual([m.totals.debit, m.totals.credit, m.totals.balance], ['12.50000000', '4.00000000', '8.50000000']);
    assert.deepEqual(m.years, [2025, 2026]);
    const prev: any = await as(C, () => coa.monthly(a, { year: '2025' }));
    assert.deepEqual(months(prev).filter((r: number[]) => r[1] || r[2]), [[12, 7, 0, 7]]);
    // The year's net equals the GL balance calculation for the same period.
    const b = (await as(C, () => balances.balances({ accountId: a, from: '2026-01-01', to: '2026-12-31' })))[0];
    assert.equal(Number(m.totals.balance), Number(b.debit) - Number(b.credit));
    // Forex Balance Breakdowns: per month (all years combined) or per year + month.
    const all: any[] = await as(C, () => coa.forexBreakdown(a, {}));
    assert.deepEqual(all.map((r) => [r.year, r.month, r.forexId, Number(r.debit), Number(r.credit)]), [[null, 1, null, 12.5, 0], [null, 3, null, 0, 4], [null, 12, null, 7, 0]]);
    const byYear: any[] = await as(C, () => coa.forexBreakdown(a, { yearBased: '1' }));
    assert.deepEqual(byYear.map((r) => [r.year, r.month]), [[2025, 12], [2026, 1], [2026, 3]]);
  });

  test('Forex filter keeps only lines tagged with that currency (base amounts, no conversion)', async () => {
    const a = await glAccount(C.legacyCompanyId, 'card2-');
    const v1 = await voucher(C, [{ acc: a, d: 30 }, { acc: acc.cash, c: 30 }], '2026-05-10');
    const v2 = await voucher(C, [{ acc: a, d: 20 }, { acc: acc.cash, c: 20 }], '2026-05-11');
    for (const v of [v1, v2]) await as(C, () => gl.post(v, ACTOR));
    // test data: tag v1's line with the currency (no posting path sets it on GL lines yet)
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_ReceiptItem" SET "ForexId" = ${forex} WHERE "GLReceiptId" = ${v1} AND "AccountId" = ${a}`);
    const all: any = await as(C, () => coa.monthly(a, { year: '2026' }));
    assert.equal(Number(all.rows[4].debit), 50);
    const fx: any = await as(C, () => coa.monthly(a, { year: '2026', forexId: String(forex) }));
    assert.equal(Number(fx.rows[4].debit), 30);
    assert.equal(fx.forexId, forex);
    assert.ok(fx.forexCode);
    const br: any[] = await as(C, () => coa.forexBreakdown(a, {}));
    assert.deepEqual(br.map((r) => [r.month, r.forexId, Number(r.debit)]).sort((x, y) => String(x[1]).localeCompare(String(y[1]))), [[5, forex, 30], [5, null, 20]].sort((x, y) => String(x[1]).localeCompare(String(y[1]))));
  });

  test('validation and company isolation', async () => {
    const a = await glAccount(C.legacyCompanyId, 'card3-');
    assert.equal(await status(as(C, () => coa.monthly(a, {}))), 400, 'year required');
    assert.equal(await status(as(C, () => coa.monthly(a, { year: '26' }))), 400);
    assert.equal(await status(as(C, () => coa.monthly(a, { year: '2026', forexId: 'x' }))), 400);
    assert.equal(await status(as(D, () => coa.monthly(a, { year: '2026' }))), 404, "another company's account");
    assert.equal(await status(as(D, () => coa.forexBreakdown(a, {}))), 404);
  });

  test('Forex field: saved on create / update, cleared with null, unknown refused; returned with its code', async () => {
    const created: any = await as(C, () => coa.create({ accountCode: uniq('FX-'), accountName: 'Forex account', forexId: forex, accountType: 1, cdType: 3 }, 7));
    assert.deepEqual([created.forexId, created.accountType, created.cdType, created.inUse], [forex, 1, 3, true]);
    assert.ok(created.forexCode);
    const got: any = await as(C, () => coa.get(created.id));
    assert.equal(got.forexId, forex);
    const cleared: any = await as(C, () => coa.update(created.id, { forexId: null }, 7));
    assert.deepEqual([cleared.forexId, cleared.forexCode, cleared.accountName], [null, null, 'Forex account']);
    assert.equal(await status(as(C, () => coa.update(created.id, { forexId: 987654321 }, 7))), 400);
    assert.equal(await status(as(C, () => coa.create({ accountCode: uniq('FX-'), accountName: 'x', forexId: 987654321 }, 7))), 400);
  });
});

describe('manual voucher posting lifecycle', () => {
  test('posting refuses invalid vouchers, listing every problem, and writes nothing', async () => {
    const unbalanced = await voucher(C, [{ acc: acc.expense, d: 100 }, { acc: acc.cash, c: 90 }]);
    assert.match(await msg(as(C, () => gl.post(unbalanced, ACTOR))), /are not equal/);
    const oneSided = await voucher(C, [{ acc: acc.expense, d: 100 }]);
    assert.match(await msg(as(C, () => gl.post(oneSided, ACTOR))), /at least one debit line and one credit line/);
    const zero = await voucher(C, [{ acc: acc.expense, d: 10 }, { acc: acc.cash, c: 10 }, { acc: acc.cash }]);
    assert.match(await msg(as(C, () => gl.post(zero, ACTOR))), /Line 3 .*has no amount/);
    const precise = await voucher(C, [{ acc: acc.expense, d: '1.000001' }, { acc: acc.cash, c: '1.000001' }]);
    assert.match(await msg(as(C, () => gl.post(precise, ACTOR))), /decimal places/);
    const inactive = await voucher(C, [{ acc: acc.expense, d: 5 }, { acc: acc.cash, c: 5 }]);
    const tmp = await glAccount(C.legacyCompanyId, 'sc-');
    const item: any = await as(C, () => gl.createItem(inactive, { accountId: tmp, debit: 1 }, ACTOR));
    await as(C, () => gl.createItem(inactive, { accountId: acc.cash, credit: 1 }, ACTOR));
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Account" SET "InUse" = 0 WHERE "RecId" = ${tmp}`);
    assert.match(await msg(as(C, () => gl.post(inactive, ACTOR))), /is inactive/);
    assert.ok(item);
    for (const v of [unbalanced, oneSided, zero, precise, inactive]) {
      const h: any = await as(C, () => gl.get(v));
      assert.equal(h.postingStatus, 'draft');
      assert.equal((await entries(v)).length, 0);
    }
  });

  test('a line on a Supplier/Customer GL Account needs its party; the role must match the mapping', async () => {
    const v = await voucher(C, [{ acc: acc.expense, d: 50 }, { acc: acc.payable, c: 50 }]);
    assert.match(await msg(as(C, () => gl.post(v, ACTOR))), /Supplier\/Customer GL Account of .*choose the party/);
    const lines: any[] = await as(C, () => gl.listItems(v));
    const payLine = lines.find((l) => l.accountId === acc.payable);
    assert.match(await msg(as(C, () => gl.setItemParty(v, payLine.id, { currentAccountId: party.customer }, ACTOR))), /neither the Supplier nor the Customer GL Account/);
    await as(C, () => gl.setItemParty(v, payLine.id, { currentAccountId: party.supplier }, ACTOR));
    const posted: any = await as(C, () => gl.post(v, ACTOR));
    assert.equal(posted.postingStatus, 'posted');
    assert.deepEqual((await entries(v)).map((e) => [e.p, e.role, e.c, e.s]), [[party.supplier, 'supplier', '50.00000000', 'gl-voucher']]);
    // One account for both roles: the role has to be chosen.
    const s = await voucher(C, [{ acc: acc.expense, d: 7 }, { acc: acc.shared, c: 7 }]);
    const sl = (await as(C, () => gl.listItems(s))).find((l: any) => l.accountId === acc.shared);
    assert.match(await msg(as(C, () => gl.setItemParty(s, sl.id, { currentAccountId: party.sharedDual }, ACTOR))), /both the Supplier and the Customer GL Account .*choose supplier or customer/);
    await as(C, () => gl.setItemParty(s, sl.id, { currentAccountId: party.sharedDual, role: 'customer' }, ACTOR));
    await as(C, () => gl.post(s, ACTOR));
    assert.deepEqual((await entries(s)).map((e) => e.role), ['customer']);
  });

  test('posted vouchers are read-only; posting twice or in parallel posts once', async () => {
    const v = await voucher(C, [{ acc: acc.expense, d: 9 }, { acc: acc.cash, c: 9 }]);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => as(C, () => gl.post(v, ACTOR))));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.match(await msg(as(C, () => gl.post(v, ACTOR))), /already posted/);
    assert.match(await msg(as(C, () => gl.update(v, { explanation: 'x' }, ACTOR))), /is posted and cannot be changed/);
    assert.match(await msg(as(C, () => gl.createItem(v, { accountId: acc.cash, debit: 1 }, ACTOR))), /is posted and cannot be changed/);
    assert.match(await msg(as(C, () => gl.remove(v, ACTOR))), /is posted and cannot be changed/);
  });

  test('reversal: a posted counter-voucher, party entries mirrored, nets to zero; never twice; drafts and reversals refused', async () => {
    const before = await bal(C, acc.payable);
    const v = await voucher(C, [{ acc: acc.expense, d: 80 }, { acc: acc.payable, c: 80, party: party.supplier }]);
    await as(C, () => gl.post(v, ACTOR));
    const r: any = await as(C, () => gl.reverse(v, ACTOR));
    assert.equal(r.voucher.reversedBy.receiptNo, r.reversal.receiptNo);
    const rev: any = await as(C, () => gl.get(r.reversal.id));
    assert.deepEqual([rev.postingStatus, rev.reverses.id], ['posted', v]);
    assert.equal((await bal(C, acc.payable)).closing, before.closing, 'GL nets to zero');
    const orig = await entries(v);
    const mirror = await entries(r.reversal.id);
    assert.deepEqual(mirror.map((e) => [e.p, e.d, e.c, e.s]), [[party.supplier, '80.00000000', '0.00000000', 'gl-voucher-reversal']]);
    assert.ok(mirror[0].r != null && orig.length === 1);
    assert.match(await msg(as(C, () => gl.reverse(v, ACTOR))), /already been reversed/);
    assert.match(await msg(as(C, () => gl.reverse(r.reversal.id, ACTOR))), /is the reversal of/);
    const draft = await voucher(C, [{ acc: acc.expense, d: 1 }, { acc: acc.cash, c: 1 }]);
    assert.match(await msg(as(C, () => gl.reverse(draft, ACTOR))), /not posted/);
  });
});

describe('supplier/customer subledger', () => {
  test('statement: opening, movements with running balance, closing; monthly totals; one balance for a dual-role party', async () => {
    const p = await currentAccount(C.legacyCompanyId, 'Statement party', acc.payable2, acc.receivable);
    const v1 = await voucher(C, [{ acc: acc.expense, d: 100 }, { acc: acc.payable2, c: 100, party: p }], '2026-03-10'); // we owe 100
    const v2 = await voucher(C, [{ acc: acc.receivable, d: 30, party: p }, { acc: acc.revenue, c: 30 }], '2026-04-10'); // they owe 30
    for (const v of [v1, v2]) await as(C, () => gl.post(v, ACTOR));
    const s = await as(C, () => ledger.statement(p, '2026-04-01'));
    assert.equal(s.opening, '-100.00000000');
    assert.deepEqual(s.lines.map((l: any) => [l.role, l.balance]), [['customer', '-70.00000000']]);
    assert.equal(s.closing, '-70.00000000');
    const b = (await as(C, () => ledger.balances(p)))!.get(p);
    assert.deepEqual([b.balance, b.supplierBalance, b.customerBalance], ['-70.00000000', '-100.00000000', '30.00000000']);
    const m = await as(C, () => ledger.monthly(p));
    assert.deepEqual([m![0].fiscalYear, m![0].credit03, m![0].debit04], [2026, 100, 30]);
  });

  test('Current Accounts list: subledger balances; no postings → shown as none, never 0; a party with entries cannot be deleted', async () => {
    const list: any = await as(C, () => parties.list(undefined, null));
    const rowsOut = Array.isArray(list) ? list : list.rows;
    const s = rowsOut.find((r: any) => Number(r.id) === party.supplier);
    const idle = rowsOut.find((r: any) => Number(r.id) === party.idle);
    assert.equal(s.ledgerStatus, 'posted');
    assert.equal(typeof s.balance, 'number');
    assert.deepEqual([idle.ledgerStatus, idle.debit, idle.balance], ['none', null, null]);
    assert.match(await msg(as(C, () => parties.remove(party.supplier, 7))), /posted supplier\/customer ledger entries/);
  });
});

describe('Financial Receipt → GL posting', () => {
  const fiReceipt = async (lines: Array<{ party: number; d?: number; c?: number }>) => as(C, async () => {
    const h: any = await fi.create({ receiptDate: '2026-10-15', explanation: 'payment' }, 7);
    for (const l of lines) await fi.createItem(Number(h.id), { currentAccountId: l.party, debit: l.d ?? 0, credit: l.c ?? 0 }, 7);
    return Number(h.id);
  });

  test('a supplier payment posts Dr payable / Cr bank and a supplier entry; the receipt is then read-only; reversal reopens it', async () => {
    const id = await fiReceipt([{ party: party.supplier, d: 300 }]);
    assert.match(await msg(as(C, () => fiPost.post(id, {}, ACTOR))), /Choose the cash \/ bank GL account/);
    assert.match(await msg(as(C, () => fiPost.post(id, { counterAccountId: acc.closed }, ACTOR))), /is inactive/);
    assert.match(await msg(as(C, () => fiPost.post(id, { counterAccountId: acc.payable }, ACTOR))), /would cancel inside one account/);
    const r: any = await as(C, () => fiPost.post(id, { counterAccountId: acc.bank }, ACTOR));
    const lines = await rows(Prisma.sql`SELECT "AccountId" as a, "Debit"::text as d, "Credit"::text as c FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${r.glReceiptId} ORDER BY "ItemOrderNo"`);
    assert.deepEqual(lines.map((l) => [l.a, Number(l.d), Number(l.c)]), [[acc.payable, 300, 0], [acc.bank, 0, 300]]);
    assert.deepEqual((await entries(r.glReceiptId)).map((e) => [e.p, e.role, e.d, e.s]), [[party.supplier, 'supplier', '300.00000000', 'financial-receipt']]);
    const h: any = await as(C, () => fi.get(id));
    assert.deepEqual([h.isPosted, h.glReceiptNo], [true, r.glReceiptNo]);
    assert.match(await msg(as(C, () => fi.update(id, { explanation: 'x' }, 7))), /is posted and cannot be changed/);
    assert.match(await msg(as(C, () => fi.createItem(id, { currentAccountId: party.supplier, debit: 1 }, 7))), /is posted/);
    assert.match(await msg(as(C, () => fiPost.post(id, { counterAccountId: acc.bank }, ACTOR))), /already posted/);
    const rev: any = await as(C, () => fiPost.reverse(id, ACTOR));
    assert.deepEqual((await entries(rev.reversal.id)).map((e) => [e.c, e.s]), [['300.00000000', 'financial-receipt-reversal']]);
    assert.equal((await as(C, () => fi.get(id)) as any).isPosted, false);
    await as(C, () => fi.update(id, { explanation: 'corrected' }, 7)); // editable again
    const again: any = await as(C, () => fiPost.post(id, { counterAccountId: acc.cash }, ACTOR));
    assert.notEqual(again.glReceiptId, r.glReceiptId);
  });

  test('a party with both a supplier and a customer account needs the role; a customer receipt credits the receivable', async () => {
    const id = await fiReceipt([{ party: party.dual, c: 120 }]);
    assert.match(await msg(as(C, () => fiPost.post(id, { counterAccountId: acc.bank }, ACTOR))), /choose which role/);
    const r: any = await as(C, () => fiPost.post(id, { counterAccountId: acc.bank, roles: { [party.dual]: 'customer' } }, ACTOR));
    const lines = await rows(Prisma.sql`SELECT "AccountId" as a, "Debit"::float8 as d, "Credit"::float8 as c FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${r.glReceiptId} ORDER BY "ItemOrderNo"`);
    assert.deepEqual(lines.map((l) => [l.a, l.d, l.c]), [[acc.receivable, 0, 120], [acc.bank, 120, 0]]);
    const noAccount = await fiReceipt([{ party: party.idle, d: 5 }]);
    assert.match(await msg(as(C, () => fiPost.post(noAccount, { counterAccountId: acc.bank }, ACTOR))), /has no Supplier or Customer GL Account/);
  });
});

describe('reconciliation', () => {
  test('control accounts reconcile; a posted control-account line without a party entry is flagged; allocations are not supported', async () => {
    let r = await as(C, () => recon.run());
    const sub = () => r.checks.find((c) => c.key === 'subledger-gl')!;
    assert.equal(sub().items!.filter((i: any) => i.type === 'difference').length, 0, JSON.stringify(sub().items));
    // A legacy-style posting on the payable account with no party entry (test data written directly).
    const v = await voucher(C, [{ acc: acc.expense, d: 4 }, { acc: acc.payable, c: 4, party: party.supplier }]);
    await prisma.$executeRaw(Prisma.sql`DELETE FROM "GL_ReceiptItemParty" WHERE "glReceiptItemId" IN (SELECT "RecId" FROM "GL_ReceiptItem" WHERE "GLReceiptId" = ${v})`);
    await prisma.$executeRaw(Prisma.sql`UPDATE "GL_Receipt" SET "IsLocked" = 1 WHERE "RecId" = ${v}`);
    r = await as(C, () => recon.run());
    assert.ok(sub().items!.some((i: any) => i.type === 'no-party-entry' && i.voucherNo));
    assert.ok(sub().items!.some((i: any) => i.type === 'difference' && i.accountId === acc.payable));
    assert.equal(r.checks.find((c) => c.key === 'allocations')!.status, 'not-supported');
    assert.equal(r.checks.find((c) => c.key === 'reversals')!.status, 'ok');
    assert.equal(r.checks.find((c) => c.key === 'isolation')!.status, 'ok');
    assert.equal(r.checks.find((c) => c.key === 'duplicates')!.status, 'ok');
  });
});

describe('historical backfill (dry run, rejection, confirmed apply, idempotency)', () => {
  /** A JV in the shape the invoice JV builder writes, linked from a purchase invoice — written directly (test data). */
  async function legacyInvoiceJv(itemAcc: number, partyAcc: number, partyId: number, total = 500) {
    const c = C.legacyCompanyId;
    const h = await one(Prisma.sql`INSERT INTO "GL_Receipt" ("CompanyId", "WorkplaceId", "ReceiptType", "ReceiptNo", "ReceiptDate", "DocumentNo", "Explanation", "Debit", "Credit", "IsLocked", "IsDeleted", "UUID")
      VALUES (${c}, ${C.workplaceId}, 1, ${uniq('BF')}, '2026-05-01', 'INVX', 'JV of Invoice [2-Purchase Receipt] INVX', ${total}, ${total}, 1, 0, gen_random_uuid()) RETURNING "RecId" as id`);
    await prisma.$executeRaw(Prisma.sql`INSERT INTO "GL_ReceiptItem" ("GLReceiptId", "ReceiptType", "ItemOrderNo", "AccountId", "Debit", "Credit", "SourceId", "IsDeleted", "UUID")
      VALUES (${h}, 1, 1, ${itemAcc}, ${total}, 0, 999999, 0, gen_random_uuid()), (${h}, 1, 2, ${partyAcc}, 0, ${total}, NULL, 0, gen_random_uuid())`);
    const inv = await one(Prisma.sql`INSERT INTO "IM_Invoice" ("CompanyId", "ReceiptType", "ReceiptNo", "ReceiptDate", "CurrentAccountId", "GrandTotal", "GLReceiptId", "IsDeleted", "UUID")
      VALUES (${c}, 2, ${uniq('INVBF')}, '2026-05-01', ${partyId}, ${total}, ${h}, 0, gen_random_uuid()) RETURNING "RecId" as id`);
    return { h, inv, no: (await rows(Prisma.sql`SELECT "ReceiptNo" as n FROM "GL_Receipt" WHERE "RecId" = ${h}`))[0].n as string };
  }

  test('plans only verifiable JVs, rejects the rest with reasons, writes only confirmed ones, once', async () => {
    const good = await legacyInvoiceJv(acc.expense, acc.payable, party.supplier);
    const selfCancel = await legacyInvoiceJv(acc.payable, acc.payable, party.supplier);
    const remapped = await legacyInvoiceJv(acc.expense, acc.payable2, party.supplier);
    const count = async () => Number((await rows(Prisma.sql`SELECT count(*)::int n FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" IN (${good.h}, ${selfCancel.h}, ${remapped.h})`))[0].n);

    const plan = await planPartyLedgerBackfill(prisma, C.legacyCompanyId);
    assert.ok(plan.proposals.some((p) => p.voucherNo === good.no && p.currentAccountId === party.supplier && p.credit === '500.00000000'));
    assert.match(plan.rejected.find((r) => r.voucherNo === selfCancel.no)!.reason, /cancels inside one account/);
    assert.match(plan.rejected.find((r) => r.voucherNo === remapped.no)!.reason, /no longer .*Supplier GL Account/);
    assert.equal(await count(), 0, 'planning writes nothing');

    const res = await applyPartyLedgerBackfill(prisma, C.legacyCompanyId, [good.no, selfCancel.no]);
    assert.deepEqual(res.applied, [good.no]);
    assert.match(res.notApplied[0].reason, /cancels inside one account/);
    await applyPartyLedgerBackfill(prisma, C.legacyCompanyId, [good.no]); // re-run
    assert.equal(await count(), 1, 'idempotent');
    assert.ok((await planPartyLedgerBackfill(prisma, C.legacyCompanyId)).skippedAlreadyRecorded.includes(good.no));
  });
});

describe('safety rails', () => {
  test('without the subledger tables: reads say unavailable, posting is refused (503)', async () => {
    resetAccountingSchemaCache();
    const fake = { $queryRaw: async () => [{ n: 0 }] } as any;
    assert.equal(await accountingSchemaReady(fake), false);
    await assert.rejects(assertAccountingSchema(fake), (e: any) => e instanceof ServiceUnavailableException && /isn't installed/.test(e.message));
    resetAccountingSchemaCache();
    assert.equal(await accountingSchemaReady(prisma), true);
  });

  test('permissions: posting and reversing need approval:approve plus the voucher module permission', () => {
    const reflector = new Reflector();
    const glPerm = (h: keyof GlReceiptController) =>
      resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [GlReceiptController.prototype[h] as any, GlReceiptController]), 'POST');
    const fiPerm = (h: keyof FiReceiptController) =>
      resolveRequiredPermissions(<T>(k: string) => reflector.getAllAndOverride<T>(k, [FiReceiptController.prototype[h] as any, FiReceiptController]), 'POST');
    const mods = (r: any) => r.permissions.map((p: any) => `${p.module}:${p.action}`).sort();
    assert.deepEqual(mods(glPerm('post')), ['approval:approve', 'financial-receipts:update']);
    assert.deepEqual(mods(glPerm('reverse')), ['approval:approve', 'financial-receipts:create']);
    assert.deepEqual(mods(fiPerm('post')), ['approval:approve', 'financial-receipts:update']);
    assert.deepEqual(mods(fiPerm('reverse')), ['approval:approve', 'financial-receipts:create']);
  });
});
