// Approval Matrix (user decisions 2026-12-28): multi-level approval, a role set per level, levels chosen by the
// document's amount band. The real ApprovalService against the throwaway test database (`npm run test:approval-matrix`),
// plus Inventory Receipts end to end (IsApproved only after the last level) and the matrix screen's validation.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ApprovalService } from '../../src/modules/approval/approval.service';
import { ApprovalConfigurationService } from '../../src/modules/approval/approval-configuration.service';
import { ApprovalMatrixService } from '../../src/modules/approval/approval-matrix.service';
import { normaliseBands, pickBand, saveBands, type Band } from '../../src/modules/approval/approval-matrix';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { ReceiptTraceabilityService } from '../../src/modules/legacy-erp/receipt-traceability.service';
import { InventoryReceiptService, screenKeyFor } from '../../src/modules/legacy-erp/inventory-receipt.service';
import { RECEIPT_TYPES } from '../../src/modules/legacy-erp/receipt-types.config';

let prisma: PrismaService;
let approvals: ApprovalService;
let matrix: ApprovalMatrixService;
let receipts: InventoryReceiptService;
let companyId: string;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
const SK = `/test/approval-matrix-${RUN}`;
const U: Record<string, string> = {};
const R: Record<string, string> = {};
let seq = 0;
const tx = () => `T${RUN}${++seq}`;
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: any) => e?.getStatus?.() ?? e?.message);
const message = async (p: Promise<unknown>) => p.then(() => 'ok', (e: any) => String(e?.message ?? e));
const RECEIPT_TYPE = 2; // Purchase Receipt
const RECEIPT_SK = screenKeyFor(RECEIPT_TYPE);
const BANK_SK = '/finance-erp/general-ledger/bank-receipts';
let saved: any[] = [];
let savedBands: any[] = [];

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  approvals = new ApprovalService(prisma, audit);
  matrix = new ApprovalMatrixService(prisma, audit, new ApprovalConfigurationService(prisma, audit));
  receipts = new InventoryReceiptService(prisma, approvals, new LegacyMasterLookupService(prisma, null as any),
    new DeleteDependencyService(prisma), new ReceiptTraceabilityService(prisma), audit);
  companyId = (await prisma.company.create({ data: { name: `Approval Matrix ${RUN}` } })).id;
  for (const [k, sys] of [['store', false], ['finance', false], ['admin', true]] as const) {
    R[k] = (await prisma.role.create({ data: { name: `${k} ${RUN}`, isSystem: sys } })).id;
  }
  for (const [k, roles] of [['alice', []], ['sam', ['store']], ['fay', ['finance']], ['dual', ['store', 'finance']], ['root', ['admin']]] as const) {
    U[k] = (await prisma.user.create({ data: { companyId, name: k, email: `${k}-${RUN}@test.invalid`.toLowerCase(), password: 'x' } })).id;
    for (const r of roles) await prisma.userRole.create({ data: { userId: U[k], roleId: R[r] } });
  }
  await prisma.approvalConfiguration.create({ data: { screenKey: SK, approvalRequired: true, isActive: true, selfApprovalAllowed: false } });
  // Up to 500,000: Store. Above: Store, then Finance.
  await prisma.$transaction((t) => saveBands(t, SK, normaliseBands(SK, [
    { upToAmount: 500000, levels: [{ roleIds: [R.store] }] },
    { upToAmount: null, levels: [{ roleIds: [R.store] }, { roleIds: [R.finance] }] },
  ], new Set(Object.values(R))), U.root));
  saved = await prisma.approvalConfiguration.findMany({ where: { screenKey: { in: [RECEIPT_SK, BANK_SK] } } });
  savedBands = await prisma.$queryRaw<any[]>`SELECT * FROM "ApprovalBand" WHERE "screenKey" IN (${RECEIPT_SK}, ${BANK_SK})`;
});
after(async () => {
  await prisma.$executeRaw`DELETE FROM "ApprovalBand" WHERE "screenKey" IN (${SK}, ${RECEIPT_SK}, ${BANK_SK})`;
  for (const b of savedBands) {
    await prisma.$executeRaw`INSERT INTO "ApprovalBand" (id, "screenKey", "sortOrder", "upToAmount", levels, "updatedBy", "updatedAt")
      VALUES (${b.id}, ${b.screenKey}, ${b.sortOrder}, ${b.upToAmount}, ${JSON.stringify(b.levels)}::jsonb, ${b.updatedBy}, ${b.updatedAt})`;
  }
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: { in: [SK, RECEIPT_SK, BANK_SK] } } });
  for (const c of saved) await prisma.approvalConfiguration.create({ data: c });
  await prisma.$disconnect();
});

const ctx = (amount: number | null) => ({ companyId, entityType: 'Test', documentNo: 'T', amount });

describe('bands', () => {
  const b = (upToAmount: number | null): Band => ({ id: String(upToAmount), screenKey: SK, sortOrder: 0, upToAmount, levels: [] });
  test('an amount picks the first band it fits; above every limit, or unknown → the last (strictest) band', () => {
    const bands = [b(500), b(5000), b(null)];
    assert.equal(pickBand(bands, 0)?.id, '500');
    assert.equal(pickBand(bands, 500)?.id, '500', '"up to" includes the limit');
    assert.equal(pickBand(bands, 500.01)?.id, '5000');
    assert.equal(pickBand(bands, 1e9)?.id, 'null');
    assert.equal(pickBand(bands, null)?.id, 'null');
    assert.equal(pickBand([], 10), null);
  });
  test('validation: rising limits, the last band open-ended, every level has an approver', () => {
    const roles = new Set(['r1']);
    const lv = [{ roleIds: ['r1'] }];
    assert.match(String((() => { try { normaliseBands(SK, [{ upToAmount: 100, levels: lv }], roles); } catch (e: any) { return e.message; } })()), /last band covers every larger amount/);
    assert.match(String((() => { try { normaliseBands(SK, [{ upToAmount: 100, levels: lv }, { upToAmount: 50, levels: lv }, { levels: lv }], roles); } catch (e: any) { return e.message; } })()), /must be more than the band before/);
    assert.match(String((() => { try { normaliseBands(SK, [{ levels: [] }], roles); } catch (e: any) { return e.message; } })()), /add at least one approval level/);
    assert.match(String((() => { try { normaliseBands(SK, [{ levels: [{ roleIds: [] }] }], roles); } catch (e: any) { return e.message; } })()), /choose who approves it/);
    assert.match(String((() => { try { normaliseBands(SK, [{ levels: [{ roleIds: ['gone'] }] }], roles); } catch (e: any) { return e.message; } })()), /no longer exists/);
    const ok = normaliseBands(SK, [{ upToAmount: '100', levels: lv }, { levels: [...lv, ...lv] }], roles);
    assert.deepEqual(ok.map((x) => [x.upToAmount, x.levels.map((l) => l.level)]), [[100, [1]], [null, [1, 2]]]);
  });
});

describe('the approval engine with levels', () => {
  test('a small document needs one level: only its role approves it', async () => {
    const id = tx();
    await approvals.submit(SK, id, U.alice, undefined, ctx(100000));
    assert.equal((await approvals.getStatus(SK, id) as any).progress.levels.length, 1);
    assert.match(await message(approvals.approve(SK, id, U.fay, undefined, undefined, ctx(100000))), /Level 1 of 1 is approved by store .* you don't have that role/);
    const r: any = await approvals.approve(SK, id, U.sam, 'ok', undefined, ctx(100000));
    assert.equal(r.status, 'approved');
  });

  test('a large document: level 1 then level 2, each by its own role and a different person', async () => {
    const id = tx();
    await approvals.submit(SK, id, U.alice, undefined, ctx(900000));
    const s0: any = await approvals.getStatusFor(SK, id, U.fay);
    assert.equal(s0.progress.levels.length, 2);
    assert.match(s0.levelBlocked, /Level 1 of 2 is approved by store/);
    assert.equal(await status(approvals.approve(SK, id, U.fay, undefined, undefined, ctx(900000))), 403, 'Finance cannot approve level 1');
    const r1: any = await approvals.approve(SK, id, U.sam, undefined, undefined, ctx(900000));
    assert.equal(r1.status, 'pending_approval', 'level 1 only');
    assert.equal(r1.progress.currentLevel, 2);
    assert.equal((await approvals.getStatusFor(SK, id, U.fay) as any).levelBlocked, null, 'Finance may approve level 2');
    assert.match(await message(approvals.approve(SK, id, U.sam, undefined, undefined, ctx(900000))), /level 2 needs another person/);
    const r2: any = await approvals.approve(SK, id, U.fay, 'final', undefined, ctx(900000));
    assert.equal(r2.status, 'approved');
    const s2: any = await approvals.getStatus(SK, id);
    assert.deepEqual(s2.progress.steps.map((x: any) => [x.level, x.userName]), [[1, 'sam'], [2, 'fay']]);
    const audit = await prisma.auditLog.findMany({ where: { entityId: id }, orderBy: { createdAt: 'asc' }, select: { action: true } });
    assert.deepEqual(audit.map((a) => a.action), ['submit', 'approve-level', 'approved']);
  });

  test('one person never approves two levels — even holding both roles', async () => {
    const id = tx();
    await approvals.submit(SK, id, U.alice, undefined, ctx(900000));
    await approvals.approve(SK, id, U.dual, undefined, undefined, ctx(900000));
    assert.match(await message(approvals.approve(SK, id, U.dual, undefined, undefined, ctx(900000))), /You approved level 1 of this document — level 2 needs another person/);
    assert.match((await approvals.getStatusFor(SK, id, U.dual) as any).levelBlocked, /needs another person/);
  });

  test('the system role may approve any level; the submitter still may not approve their own', async () => {
    const id = tx();
    await approvals.submit(SK, id, U.root, undefined, ctx(900000));
    assert.equal(await status(approvals.approve(SK, id, U.root, undefined, undefined, ctx(900000))), 403, 'self-approval is still off');
    const id2 = tx();
    await approvals.submit(SK, id2, U.alice, undefined, ctx(900000));
    await approvals.approve(SK, id2, U.root, undefined, undefined, ctx(900000));
    assert.equal(((await approvals.getStatus(SK, id2)) as any).progress.currentLevel, 2);
  });

  test('reject (at any level) starts it over at level 1; unapprove clears the levels', async () => {
    const id = tx();
    await approvals.submit(SK, id, U.alice, undefined, ctx(900000));
    await approvals.approve(SK, id, U.sam, undefined, undefined, ctx(900000));
    await approvals.reject(SK, id, U.fay, 'wrong price', undefined, ctx(900000));
    assert.equal(((await approvals.getStatus(SK, id)) as any).progress, null);
    await approvals.submit(SK, id, U.alice, undefined, ctx(900000));
    assert.equal(((await approvals.getStatus(SK, id)) as any).progress.currentLevel, 1, 'resubmitted → level 1 again');
    await approvals.approve(SK, id, U.sam, undefined, undefined, ctx(900000));
    await approvals.approve(SK, id, U.fay, undefined, undefined, ctx(900000));
    await approvals.unapprove(SK, id, U.fay, undefined, ctx(900000));
    assert.equal(((await approvals.getStatus(SK, id)) as any).progress, null);
  });

  test('a document submitted before the matrix existed is routed at its first approval', async () => {
    const id = tx();
    await prisma.approvalRequest.create({ data: { screenKey: SK, transactionId: id, status: 'pending_approval', submittedBy: U.alice } });
    const r: any = await approvals.approve(SK, id, U.sam, undefined, undefined, ctx(900000));
    assert.equal(r.status, 'pending_approval');
    assert.equal(r.progress.currentLevel, 2);
  });
});

describe('Inventory Receipts end to end', () => {
  test('IsApproved (stock) only after the last level; level 1 leaves the receipt pending', async () => {
    await prisma.approvalConfiguration.deleteMany({ where: { screenKey: RECEIPT_SK } });
    await prisma.approvalConfiguration.create({ data: { screenKey: RECEIPT_SK, approvalRequired: true, isActive: true } });
    await prisma.$transaction((t) => saveBands(t, RECEIPT_SK, normaliseBands(RECEIPT_SK, [
      { upToAmount: 1000, levels: [{ roleIds: [R.store] }] },
      { levels: [{ roleIds: [R.store] }, { roleIds: [R.finance] }] },
    ], new Set(Object.values(R))), U.root));
    const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
    const account = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${'A' + RUN}, 'Supplier', 0) RETURNING "RecId" as id`);
    const warehouse = await one(Prisma.sql`INSERT INTO "IM_Warehouse" ("CompanyId", "WarehouseCode", "WarehouseName", "IsDeleted") VALUES (1, ${'W' + RUN}, 'Main', 0) RETURNING "RecId" as id`);
    const inv = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${'I' + RUN}, 'Fabric', 'FABRIC', 0) RETURNING "RecId" as id`);
    const cfg = RECEIPT_TYPES.find((t) => t.receiptType === RECEIPT_TYPE)!;
    const created: any = await receipts.create({ receiptDate: '2026-12-28', currentAccountId: account, inWarehouseId: warehouse }, 7, RECEIPT_TYPE, cfg.numberPrefix, U.alice, companyId);
    const id = Number(created.id);
    const line: any = await receipts.createItem(id, { inventoryId: inv, quantity: 10 }, 7, RECEIPT_TYPE, U.alice, companyId);
    await prisma.$executeRaw`UPDATE "IM_ReceiptItem" SET "NetItemTotal" = 5000 WHERE "RecId" = ${Number(line.id)}`;
    await receipts.submitForApproval(id, U.alice, RECEIPT_TYPE, companyId);
    const st: any = await receipts.getApprovalStatus(id, RECEIPT_TYPE, U.sam);
    assert.equal(st.progress.levels.length, 2, 'a 5,000 receipt is in the second band');
    assert.equal(Number(st.progress.amount), 5000);
    const approved = async () => Number((await prisma.$queryRaw<any[]>`SELECT COALESCE("IsApproved", 0)::int AS a FROM "IM_Receipt" WHERE "RecId" = ${id}`)[0].a);
    await receipts.approve(id, U.sam, undefined, RECEIPT_TYPE, companyId);
    assert.equal(await approved(), 0, 'level 1 approved — still not approved, stock not counted');
    assert.equal(await status(receipts.approve(id, U.sam, undefined, RECEIPT_TYPE, companyId)), 403);
    await receipts.approve(id, U.fay, undefined, RECEIPT_TYPE, companyId);
    assert.equal(await approved(), 1, 'level 2 approved → the receipt is approved');
  });
});

describe('the Approval Matrix screen', () => {
  test('lists the covered screens with the approver roles; saves settings and bands; refuses what makes no sense', async () => {
    const list = await matrix.list();
    const keys = list.screens.map((s) => s.screenKey);
    assert.ok(keys.includes(BANK_SK) && keys.includes('/legacy-erp/purchase-orders-list') && keys.includes('/legacy-erp/subcontract-orders-list'));
    assert.ok(keys.some((k) => k.startsWith('/legacy-erp/inventory-receipts-list')));
    assert.ok(!keys.some((k) => k.includes('style')), 'only the approval screens');
    assert.ok(list.roles.some((r: any) => r.id === R.finance));
    const actor = { id: U.root, companyId };
    assert.match(await message(matrix.save({ screenKey: '/legacy-erp/style-cards', approvalRequired: true, bands: [] }, actor)), /not on the Approval Matrix/);
    assert.match(await message(matrix.save({ screenKey: BANK_SK, approvalRequired: false, bands: [{ levels: [{ roleIds: [R.store] }] }] }, actor)), /Turn on "Approval required"/);
    const s: any = await matrix.save({ screenKey: BANK_SK, approvalRequired: true, selfApprovalAllowed: false,
      bands: [{ upToAmount: 250000, levels: [{ roleIds: [R.store] }] }, { levels: [{ roleIds: [R.store] }, { roleIds: [R.finance, R.admin] }] }] }, actor);
    assert.equal(s.approvalRequired, true);
    assert.deepEqual(s.bands.map((b: any) => [b.upToAmount, b.levels.length]), [[250000, 1], [null, 2]]);
    assert.deepEqual(s.bands[1].levels[1].roleIds, [R.finance, R.admin]);
    const cleared: any = await matrix.save({ screenKey: BANK_SK, approvalRequired: true, bands: [] }, actor);
    assert.equal(cleared.bands.length, 0, 'no bands → single-step approval again');
  });
});
