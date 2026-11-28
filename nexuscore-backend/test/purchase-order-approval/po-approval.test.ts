// Purchase Order approval lock — submit → Pending Approval (locked) → Approve (locked) → Unapprove
// (back to Draft, editable) → resubmit → Reject (editable) → resubmit. A pending or approved order
// refuses every header / line / variant / explanation / attachment / delete write and resubmission
// with HTTP 409 straight through the service (and the attachment routes), so a direct API call can't
// bypass the screen. Without an approval request nothing is locked (Approval Configuration off), and
// Subcontract Order (same service, type 3) keeps its existing behavior. Throwaway test database only
// (`npm run test:po-approval`); the Purchase Order screen's Approval Configuration row is put back
// exactly as found.
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();

import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuditService } from '../../src/modules/audit/audit.service';
import { ApprovalService } from '../../src/modules/approval/approval.service';
import { LegacyMasterLookupService } from '../../src/modules/legacy-erp/legacy-master-lookup.service';
import { DeleteDependencyService } from '../../src/modules/legacy-erp/delete-dependency.service';
import { ReceiptTraceabilityService } from '../../src/modules/legacy-erp/receipt-traceability.service';
import { PurchaseOrderService, screenKeyFor } from '../../src/modules/legacy-erp/purchase-order.service';
import { PurchaseOrderController } from '../../src/modules/legacy-erp/purchase-order.controller';
import { resolveRequiredPermissions } from '../../src/common/decorators/permissions.decorator';

let prisma: PrismaService;
let svc: PurchaseOrderService;
let approvals: ApprovalService;
let ctrl: PurchaseOrderController;
let companyId: string;
let account: number;
let warehouse: number;
let inv: number;
const USER = 7;
let ALICE = '';
let BOB = '';
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toUpperCase();
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`;
const one = async (sql: Prisma.Sql) => Number((await prisma.$queryRaw<any[]>(sql))[0].id);
const PO_KEY = screenKeyFor(1);
let savedConfig: any = null;
const attachmentCalls: string[] = [];

const code = (p: Promise<unknown>) => p.then(() => 200, (e: any) => e?.getStatus?.() ?? e?.message);
const msg = (p: Promise<unknown>) => p.then(() => '', (e: any) => String(e?.response?.message ?? e?.message ?? e));
const statusOf = async (id: number) => (await approvals.getStatus(PO_KEY, String(id)))?.status ?? null;
const header = async (id: number) => (await prisma.$queryRaw<any[]>`
  SELECT COALESCE("IsApproved", 0)::int AS approved, "ApprovedAt" AS "approvedAt", "DocumentNo" AS doc, COALESCE("IsDeleted", 0)::int AS deleted
  FROM "IM_OrderReceipt" WHERE "RecId" = ${id}`)[0];

before(async () => {
  prisma = new PrismaService();
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const audit = new AuditService(prisma);
  approvals = new ApprovalService(prisma, audit);
  svc = new PurchaseOrderService(prisma, approvals, new LegacyMasterLookupService(prisma, null as any), new DeleteDependencyService(prisma), new ReceiptTraceabilityService(prisma), audit);
  ctrl = new PurchaseOrderController(svc, {
    upload: async () => { attachmentCalls.push('upload'); return {}; },
    remove: async () => { attachmentCalls.push('remove'); return {}; },
  } as any);
  companyId = (await prisma.company.create({ data: { name: `PO Approval ${RUN}` } })).id;
  const newUser = async (n: string) => (await prisma.user.create({ data: { companyId, name: n, email: `${n}-${RUN}@test.invalid`.toLowerCase(), password: 'x' } })).id;
  ALICE = await newUser('alice');
  BOB = await newUser('bob');
  account = await one(Prisma.sql`INSERT INTO "FI_Account" ("CompanyId", "CurrentAccountCode", "CurrentAccountName", "IsDeleted") VALUES (1, ${uniq('A')}, 'Supplier', 0) RETURNING "RecId" as id`);
  warehouse = await one(Prisma.sql`INSERT INTO "IM_Warehouse" ("CompanyId", "WarehouseCode", "WarehouseName", "IsDeleted") VALUES (1, ${uniq('W')}, 'Main', 0) RETURNING "RecId" as id`);
  inv = await one(Prisma.sql`INSERT INTO "IM_Item" ("CompanyId", "InventoryCode", "InventoryName", "AccessCode", "IsDeleted") VALUES (1, ${uniq('I')}, 'Yarn', 'YARN', 0) RETURNING "RecId" as id`);
  savedConfig = await prisma.approvalConfiguration.findUnique({ where: { screenKey: PO_KEY } });
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: PO_KEY } });
});
after(async () => {
  await prisma.approvalConfiguration.deleteMany({ where: { screenKey: PO_KEY } });
  if (savedConfig) await prisma.approvalConfiguration.create({ data: savedConfig });
  await prisma.$disconnect();
});

/** As the screen's Save does: header, then a line. */
async function newOrder(type = 1) {
  const created: any = await svc.create({ receiptDate: '2026-11-01', currentAccountId: account, warehouseId: warehouse }, USER, type, type === 1 ? 'PO' : 'SO', ALICE, companyId);
  const line: any = await svc.createItem(created.id, { inventoryId: inv, quantity: 5 }, USER, type, ALICE, companyId);
  const variant = await one(Prisma.sql`
    INSERT INTO "IM_OrderReceiptItemVariant" ("OrderReceiptItemId", "InventoryId", "Quantity", "IsDeleted") VALUES (${Number(line.id)}, ${inv}, 1, 0) RETURNING "RecId" as id`);
  const expl: any = await svc.createExplanation(created.id, { explanationText: 'note' }, USER);
  return { id: Number(created.id), lineId: Number(line.id), variant, explId: Number(expl.id ?? expl.RecId ?? 0) };
}

/** Every write path, each expected to answer with `want` (200 = allowed). Explanation / line deletes run last. */
async function writes(o: { id: number; lineId: number; variant: number }) {
  return {
    update: await code(svc.update(o.id, { documentNo: uniq('D') }, USER, 1, ALICE, companyId)),
    createItem: await code(svc.createItem(o.id, { inventoryId: inv, quantity: 1 }, USER, 1, ALICE, companyId)),
    updateItem: await code(svc.updateItem(o.lineId, { quantity: 6 }, USER, ALICE, companyId)),
    updateVariant: await code(svc.updateItemVariantLine(o.variant, { quantity: 2 }, USER, ALICE, companyId)),
    createExplanation: await code(svc.createExplanation(o.id, { explanationText: 'more' }, USER)),
    uploadAttachment: await code(ctrl.uploadAttachment(o.id, { kind: 'document', fileName: 'a.pdf', dataUrl: 'data:,' }, String(USER))),
    removeAttachment: await code(ctrl.removeAttachment(o.id, 1, String(USER))),
  };
}
const all = (v: number) => ({ update: v, createItem: v, updateItem: v, updateVariant: v, createExplanation: v, uploadAttachment: v, removeAttachment: v });

describe('Purchase Order approval lock', () => {
  test('approval not configured / never submitted: nothing is locked (unchanged behavior); Unapprove has nothing to undo', async () => {
    const o = await newOrder();
    assert.equal(await statusOf(o.id), null);
    assert.deepEqual(await writes(o), all(200));
    assert.equal(await code(svc.unapprove(o.id, BOB, 1, companyId)), 404);
    assert.equal(await code(svc.remove(o.id, USER, 1, ALICE, companyId)), 200);
  });

  test('submit → pending: every write, resubmission and delete is refused (409); self-approval refused; another approver approves', async () => {
    await prisma.approvalConfiguration.create({ data: { screenKey: PO_KEY, approvalRequired: true, isActive: true, selfApprovalAllowed: false } });
    const o = await newOrder();
    await svc.submitForApproval(o.id, ALICE, 1, companyId);
    assert.equal(await statusOf(o.id), 'pending_approval');
    const before = await header(o.id);
    attachmentCalls.length = 0;
    assert.deepEqual(await writes(o), all(409));
    assert.deepEqual(attachmentCalls, [], 'attachment service never reached');
    assert.match(await msg(svc.update(o.id, { documentNo: 'X' }, USER)), /is pending approval/);
    assert.equal(await code(svc.removeItem(o.lineId, USER)), 409);
    assert.equal(await code(svc.removeItemVariantLine(o.variant, USER)), 409);
    assert.equal(await code(svc.remove(o.id, USER)), 409);
    assert.equal(await code(svc.submitForApproval(o.id, ALICE, 1, companyId)), 409, 'already pending — not resubmitted');
    assert.deepEqual(await header(o.id), before, 'nothing changed');
    assert.equal(await code(svc.unapprove(o.id, BOB, 1, companyId)), 400, 'only an approved order can be unapproved');

    assert.equal(await code(svc.approve(o.id, ALICE, undefined, 1, companyId)), 403, 'own submission');
    await svc.approve(o.id, BOB, 'ok', 1, companyId);
    assert.equal(await statusOf(o.id), 'approved');
    assert.equal((await header(o.id)).approved, 1);
  });

  test('approved: locked (409 "unapprove it"); Unapprove → Draft (editable, header flag cleared, audited); resubmit; reject → editable; resubmit', async () => {
    const o = await newOrder();
    await svc.submitForApproval(o.id, ALICE, 1, companyId);
    await svc.approve(o.id, BOB, undefined, 1, companyId);
    assert.deepEqual(await writes(o), all(409));
    assert.match(await msg(svc.updateItem(o.lineId, { quantity: 9 }, USER)), /is approved — unapprove it/);
    assert.equal(await code(svc.remove(o.id, USER)), 409);
    assert.equal(await code(svc.submitForApproval(o.id, ALICE, 1, companyId)), 409);
    assert.equal(await code(svc.reject(o.id, BOB, 'late', 1, companyId)), 400, 'an approved order is not rejected — it is unapproved');

    const reopened: any = await svc.unapprove(o.id, BOB, 1, companyId);
    assert.equal(Number(reopened.isApproved), 0);
    assert.equal(await statusOf(o.id), 'draft');
    assert.deepEqual([(await header(o.id)).approved, (await header(o.id)).approvedAt], [0, null]);
    const audit = await prisma.auditLog.findMany({ where: { companyId, entityId: String(o.id), action: 'unapprove' } });
    assert.equal(audit.length, 1, 'Unapprove is in the audit trail');
    assert.equal(await code(svc.unapprove(o.id, BOB, 1, companyId)), 400, 'not twice');
    // Draft: editable again; the list's "unapproved" filter shows it.
    assert.deepEqual(await writes(o), all(200));
    const { receiptNo } = await svc.get(o.id);
    const listed: any = await svc.list(receiptNo, 'unapproved', 1, null);
    const rows = Array.isArray(listed) ? listed : listed.rows;
    assert.ok(rows.some((r: any) => Number(r.id) === o.id), 'draft order listed as unapproved');

    // Resubmit → pending → reject (reason required) → editable → resubmit → pending.
    await svc.submitForApproval(o.id, ALICE, 1, companyId);
    assert.equal(await statusOf(o.id), 'pending_approval');
    assert.equal(await code(svc.reject(o.id, BOB, '', 1, companyId)), 400, 'reason required');
    await svc.reject(o.id, BOB, 'wrong price', 1, companyId);
    assert.equal(await statusOf(o.id), 'rejected');
    assert.deepEqual(await writes(o), all(200));
    await svc.submitForApproval(o.id, ALICE, 1, companyId);
    assert.equal(await statusOf(o.id), 'pending_approval');
    assert.equal(await code(svc.update(o.id, { documentNo: 'Y' }, USER)), 409);
  });

  test('Subcontract Order (same service, type 3) keeps its behavior: a pending order is not locked', async () => {
    const o = await newOrder(3);
    await svc.submitForApproval(o.id, ALICE, 3, companyId);
    assert.equal((await approvals.getStatus(screenKeyFor(3), String(o.id)))?.status, 'pending_approval');
    assert.equal(await code(svc.update(o.id, { documentNo: uniq('S') }, USER, 3)), 200);
    assert.equal(await code(svc.updateItem(o.lineId, { quantity: 3 }, USER)), 200);
  });

  test('Unapprove needs approval:approve (like Approve); Reject approval:reject', () => {
    const route = (name: string, method: string) => {
      const handler = (PurchaseOrderController.prototype as any)[name];
      const get = <T>(key: string) => (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, PurchaseOrderController)) as T;
      return resolveRequiredPermissions(get, method);
    };
    for (const name of ['approve', 'unapprove']) {
      assert.deepEqual(route(name, 'POST'), { kind: 'permissions', source: 'explicit', permissions: [{ module: 'approval', action: 'approve' }] }, name);
    }
    assert.deepEqual(route('reject', 'POST'), { kind: 'permissions', source: 'explicit', permissions: [{ module: 'approval', action: 'reject' }] });
  });
});
