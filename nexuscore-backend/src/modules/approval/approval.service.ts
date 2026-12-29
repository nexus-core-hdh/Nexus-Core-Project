import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { clearProgress, levelBlock, loadBands, loadProgress, startProgress, userRoles, type Progress } from './approval-matrix';

export type ApprovalStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'completed';

// Real entity identity for an approval transition, so it can be written through the central
// AuditService (company-scoped, real entityType/documentNo, Module/Menu resolution) instead of
// the old direct-write bypass — see writeAudit's own comment below for why this is additive/
// optional rather than a required param. The caller (inventory-receipt.service.ts/
// purchase-order.service.ts) already has all of this at its own submitForApproval/approve/
// reject call sites — it's the exact same data its own create()/update()/remove() audit calls
// already use.
export interface ApprovalAuditContext {
  companyId: string;
  entityType: string;
  documentNo?: string | null;
  parentEntityType?: string | null;
  parentEntityId?: string | null;
  parentDocumentNo?: string | null;
  /** The document's total — picks its Approval Matrix amount band (unknown → the strictest band). */
  amount?: number | null;
}

// Centralized approval policy engine (General Settings -> Approval Configuration). Generic on
// purpose — knows nothing about IM_Receipt/IM_OrderReceipt/etc.; a module that wants approval
// gating calls submit()/approve()/reject() here and, only on success, performs its own existing
// completion side effect (e.g. inventory-receipt.service.ts still owns "SET IsApproved = 1").
// History is never duplicated into a second table — every transition is written to the
// existing generic AuditLog, reused as-is (now via the central AuditService — see writeAudit).
@Injectable()
export class ApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // `tx` (an in-flight Prisma.$transaction client) is optional and additive everywhere below —
  // every call site that omits it keeps writing through `this.prisma` exactly as before. It
  // exists so a caller with its own side-effect write to make alongside a decision (e.g.
  // inventory-receipt.service.ts's approve() also flipping IM_Receipt.IsApproved) can wrap both
  // in ONE atomic transaction: if either write fails, neither is committed, satisfying "approval
  // + stock/business-column update must be atomic" without this generic service knowing anything
  // about the caller's own table.
  //
  // HARDENING FIX (Category B -> migrated to the central AuditService): this used to always
  // `prisma.auditLog.create()` directly, with entityType = screenKey (a URL path, not the real
  // entity type — never matched the CREATE/UPDATE/DELETE rows for the same document) and no
  // companyId at all (nullable column, so it wrote successfully but the row was then invisible to
  // every company-scoped Log Tracking query — a silent, permanent orphan). Now routes through
  // AuditService.record (real entityType, companyId, Module/Menu resolution, documentNo) whenever
  // the caller passes an ApprovalAuditContext; `ctx` stays optional so a hypothetical future
  // caller that hasn't been updated yet still gets an audit row (old shape) instead of none.
  private async writeAudit(
    screenKey: string,
    transactionId: string,
    action: string,
    changedBy: string,
    oldValues: any,
    newValues: any,
    tx?: Prisma.TransactionClient,
    ctx?: ApprovalAuditContext,
  ) {
    if (ctx?.companyId) {
      await this.audit.record(
        {
          userId: changedBy,
          companyId: ctx.companyId,
          screenKey,
          entityType: ctx.entityType,
          entityId: transactionId,
          action,
          before: oldValues,
          after: newValues,
          documentNo: ctx.documentNo ?? undefined,
          parentEntityType: ctx.parentEntityType ?? undefined,
          parentEntityId: ctx.parentEntityId ?? undefined,
          parentDocumentNo: ctx.parentDocumentNo ?? undefined,
        },
        tx,
      );
      return;
    }
    const client = tx ?? this.prisma;
    await client.auditLog.create({
      data: { entityType: screenKey, entityId: transactionId, action, changedBy, oldValues, newValues },
    });
  }

  async isApprovalRequired(screenKey: string): Promise<boolean> {
    const cfg = await this.prisma.approvalConfiguration.findUnique({ where: { screenKey } });
    return !!cfg && cfg.isActive && cfg.approvalRequired;
  }

  getConfig(screenKey: string) {
    return this.prisma.approvalConfiguration.findUnique({ where: { screenKey } });
  }

  /** The request plus, on a screen with an Approval Matrix, its level progress (levels, current level, who approved). */
  async getStatus(screenKey: string, transactionId: string) {
    const row = await this.prisma.approvalRequest.findUnique({ where: { screenKey_transactionId: { screenKey, transactionId } } });
    if (!row) return row;
    const progress = await loadProgress(this.prisma, screenKey, transactionId);
    return { ...row, progress: progress && progress.levels.length ? progress : null };
  }

  /**
   * getStatus() plus what it means for the user asking: `selfDecisionBlocked` is true when THIS user
   * submitted the pending transaction and the screen does not allow self-approval — exactly the rule
   * decide() enforces, so a screen can hide Approve / Reject instead of offering a click that is
   * always refused. Ids are compared as the same exact strings decide() compares (the NexusCore user
   * id of the submitter vs. the logged-in user). Information only: decide() still enforces it.
   */
  async getStatusFor(screenKey: string, transactionId: string, userId: string | null | undefined) {
    const row = await this.getStatus(screenKey, transactionId);
    if (!row) return row;
    const submittedByCurrentUser = !!userId && row.submittedBy === userId;
    const selfAllowed = submittedByCurrentUser ? !!(await this.getConfig(screenKey))?.selfApprovalAllowed : false;
    // Approval Matrix: may this user approve the CURRENT level? (their role, and not a level they approved already)
    const levelBlocked = row.status === 'pending_approval' && row.progress && userId
      ? levelBlock(row.progress, userId, await userRoles(this.prisma, userId)) : null;
    return { ...row, submittedByCurrentUser, selfDecisionBlocked: row.status === 'pending_approval' && submittedByCurrentUser && !selfAllowed, levelBlocked };
  }

  // Create/Modify -> Submit -> Pending Approval. Idempotent per (screenKey, transactionId): a
  // fresh submission and a resubmission after rejection both just move the same row back to
  // pending_approval, clearing any prior decision — the full transition trail lives in AuditLog,
  // not in row history here.
  async submit(screenKey: string, transactionId: string, userId: string, tx?: Prisma.TransactionClient, ctx?: ApprovalAuditContext) {
    const client = tx ?? this.prisma;
    const cfg = await this.getConfig(screenKey);
    const existing = await this.getStatus(screenKey, transactionId);
    const previousStatus = existing?.status ?? 'draft';
    const row = await client.approvalRequest.upsert({
      where: { screenKey_transactionId: { screenKey, transactionId } },
      create: {
        screenKey, transactionId, status: 'pending_approval',
        submittedBy: userId, submittedAt: new Date(),
        approvalLevel: cfg?.approvalLevel ?? 1,
      },
      update: {
        status: 'pending_approval', submittedBy: userId, submittedAt: new Date(),
        decidedBy: null, decidedAt: null, remarks: null,
      },
    });
    // Approval Matrix: the document starts at level 1 of its amount band (none configured → single step, as before).
    await startProgress(client, screenKey, transactionId, ctx?.amount);
    await this.writeAudit(screenKey, transactionId, 'submit', userId, { status: previousStatus }, { status: 'pending_approval' }, tx, ctx);
    return row;
  }

  approve(screenKey: string, transactionId: string, userId: string, remarks?: string, tx?: Prisma.TransactionClient, ctx?: ApprovalAuditContext) {
    return this.decide(screenKey, transactionId, userId, 'approved', remarks, tx, ctx);
  }

  reject(screenKey: string, transactionId: string, userId: string, remarks: string, tx?: Prisma.TransactionClient, ctx?: ApprovalAuditContext) {
    if (!remarks?.trim()) throw new BadRequestException('A rejection reason is required.');
    return this.decide(screenKey, transactionId, userId, 'rejected', remarks, tx, ctx);
  }

  private async decide(screenKey: string, transactionId: string, userId: string, newStatus: 'approved' | 'rejected', remarks?: string, tx?: Prisma.TransactionClient, ctx?: ApprovalAuditContext) {
    const client = tx ?? this.prisma;
    const existing = await client.approvalRequest.findUnique({ where: { screenKey_transactionId: { screenKey, transactionId } } });
    if (!existing) throw new NotFoundException('No approval request found for this transaction.');
    if (existing.status !== 'pending_approval') {
      throw new BadRequestException(`This transaction is not pending approval (current status: ${existing.status}).`);
    }
    // Self-approval restriction — data-dependent, so it can't live in the generic RolesGuard
    // permission check; enforced here against the real submittedBy on the row.
    const cfg = await client.approvalConfiguration.findUnique({ where: { screenKey } });
    if (existing.submittedBy === userId && !cfg?.selfApprovalAllowed) {
      throw new ForbiddenException('You cannot approve or reject your own submission. Another user with approval permission must approve or reject it.');
    }
    // Conditional UPDATE (WHERE status is STILL pending_approval), not a plain update-by-id —
    // closes a genuine race the read-then-write check above can't: two concurrent approve/reject
    // calls could both pass that check before either writes. Postgres serializes concurrent
    // UPDATEs to the same row; the loser's WHERE re-evaluates after the winner commits and no
    // longer matches "pending_approval", so updateMany reports 0 rows instead of silently
    // deciding an already-decided transaction a second time (an already-Approved row can never
    // be Approved again, and stock/business posting — done only after this succeeds by the
    // caller — can never fire twice for the same transaction).
    // Approval Matrix: an approval only clears the current level; the document is approved after the last one.
    let progress: Progress | null = null;
    if (newStatus === 'approved') {
      progress = await loadProgress(client, screenKey, transactionId);
      // Submitted before the matrix was set up: route it now (bands exist → level 1).
      if (!progress && (await loadBands(client, screenKey)).length) progress = await startProgress(client, screenKey, transactionId, ctx?.amount);
      if (progress && progress.levels.length) {
        const who = await userRoles(client, userId);
        const blocked = levelBlock(progress, userId, who);
        if (blocked) throw new ForbiddenException(blocked);
        const step = { level: progress.currentLevel, userId, userName: who.name, at: new Date().toISOString(), remarks: remarks ?? null };
        if (progress.currentLevel < progress.levels.length) {
          const moved: number = await client.$executeRaw(Prisma.sql`
            UPDATE "ApprovalProgress" SET steps = steps || ${JSON.stringify([step])}::jsonb, "currentLevel" = "currentLevel" + 1, "updatedAt" = now()
            WHERE "screenKey" = ${screenKey} AND "transactionId" = ${transactionId} AND "currentLevel" = ${progress.currentLevel}`);
          if (!moved) throw new BadRequestException('This level was already approved by another request.');
          const next = progress.levels[progress.currentLevel];
          await this.writeAudit(screenKey, transactionId, 'approve-level', userId, { status: 'pending_approval', level: progress.currentLevel },
            { status: 'pending_approval', levelApproved: progress.currentLevel, of: progress.levels.length, next: next.roleNames.join(' or '), remarks: remarks ?? null }, tx, ctx);
          const row = await client.approvalRequest.findUniqueOrThrow({ where: { screenKey_transactionId: { screenKey, transactionId } } });
          return { ...row, progress: { ...progress, currentLevel: progress.currentLevel + 1, steps: [...progress.steps, step] } };
        }
        await client.$executeRaw(Prisma.sql`
          UPDATE "ApprovalProgress" SET steps = steps || ${JSON.stringify([step])}::jsonb, "updatedAt" = now()
          WHERE "screenKey" = ${screenKey} AND "transactionId" = ${transactionId}`);
        progress = { ...progress, steps: [...progress.steps, step] };
      }
    }
    const { count } = await client.approvalRequest.updateMany({
      where: { screenKey, transactionId, status: 'pending_approval' },
      data: { status: newStatus, decidedBy: userId, decidedAt: new Date(), remarks: remarks ?? null },
    });
    if (count === 0) {
      throw new BadRequestException('This transaction was already decided by another request.');
    }
    // A rejection sends the document back to the start: the next submission begins at level 1 again.
    if (newStatus === 'rejected') await clearProgress(client, screenKey, transactionId);
    await this.writeAudit(screenKey, transactionId, newStatus, userId, { status: 'pending_approval' }, { status: newStatus, remarks: remarks ?? null }, tx, ctx);
    const row = await client.approvalRequest.findUniqueOrThrow({ where: { screenKey_transactionId: { screenKey, transactionId } } });
    return { ...row, progress };
  }

  // Approved -> Draft (Unapprove): reopens a decided-approved transaction for correction; the next
  // Save resubmits it through submit() above. Same conditional-UPDATE race guard as decide() — only
  // a row that is STILL approved moves — and the transition is written to AuditLog like the others.
  // The permission (approval:approve) is enforced on the caller's route, as for approve().
  async unapprove(screenKey: string, transactionId: string, userId: string, tx?: Prisma.TransactionClient, ctx?: ApprovalAuditContext) {
    const client = tx ?? this.prisma;
    const existing = await client.approvalRequest.findUnique({ where: { screenKey_transactionId: { screenKey, transactionId } } });
    if (!existing) throw new NotFoundException('No approval request found for this transaction.');
    if (existing.status !== 'approved') {
      throw new BadRequestException(`Only an approved transaction can be unapproved (current status: ${existing.status}).`);
    }
    const { count } = await client.approvalRequest.updateMany({
      where: { screenKey, transactionId, status: 'approved' },
      data: { status: 'draft', decidedBy: null, decidedAt: null, remarks: null },
    });
    if (count === 0) throw new BadRequestException('This transaction was already changed by another request.');
    await clearProgress(client, screenKey, transactionId);
    await this.writeAudit(screenKey, transactionId, 'unapprove', userId, { status: 'approved' }, { status: 'draft' }, tx, ctx);
    return client.approvalRequest.findUniqueOrThrow({ where: { screenKey_transactionId: { screenKey, transactionId } } });
  }

  getPending(screenKey?: string) {
    return this.prisma.approvalRequest.findMany({
      where: { status: 'pending_approval', ...(screenKey ? { screenKey } : {}) },
      orderBy: { submittedAt: 'asc' },
    });
  }

  // Reuses AuditLog directly — no dedicated approval-history table.
  getHistory(screenKey: string, transactionId: string) {
    return this.prisma.auditLog.findMany({
      where: { entityType: screenKey, entityId: transactionId },
      orderBy: { createdAt: 'asc' },
    });
  }
}
