import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../../messaging/messaging.service';
import { AuditService, AUDIT_ACTIONS } from '../audit/audit.service';
import { assertBranchRowInCompany, assertCardInCompany, assertCardLinksInCompany, assertEntityInCompany, branchForCreate, docketTemplateScopeForBranch, DOCKET_TEMPLATE_OWN_FIRST, hideForeignCards, inCompanyBranches, listBranchWhere, type ScopeUser } from './plm-card-scope';

@Injectable()
export class PlmOperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
  ) {}

  private async nextNumber(prefix: string, model: string, field: string): Promise<string> {
    const year = new Date().getFullYear();
    const last = await (this.prisma as any)[model].findFirst({
      where: { [field]: { startsWith: `${prefix}-${year}-` } },
      orderBy: { [field]: 'desc' },
      select: { [field]: true },
    });
    const seq = last ? parseInt(last[field].split('-').pop()!) + 1 : 1;
    return `${prefix}-${year}-${String(seq).padStart(3, '0')}`;
  }

  // ── Company ownership (plm-card-scope.ts) ─────────────────────────────────────────────────────
  // PLM Orders and Tasks belong to the company of their branch; the controller checks it on every by-id route
  // (404 like a missing record). Their Style / Sample / Product Card, PLM Order and branch must be the
  // company's own when a save sets or changes them; another company's card is never shown nested in them.
  async assertOrderInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'plmOrder', id, user, 'PLM Order not found'); }
  async assertTaskInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'plmTask', id, user, 'PLM Task not found'); }

  // ── PLM Orders ────────────────────────────────────────────────────────────────
  async listOrders(branchId: string, q?: Record<string, string>, user?: ScopeUser) {
    const where: any = { branchId };
    if (q?.status) where.status = q.status;
    if (q?.buyerName) where.buyerName = { contains: q.buyerName, mode: 'insensitive' };
    if (q?.styleCardId) where.styleCardId = q.styleCardId;
    if (q?.dateFrom || q?.dateTo) {
      where.createdAt = {};
      if (q.dateFrom) where.createdAt.gte = new Date(q.dateFrom);
      if (q.dateTo) where.createdAt.lte = new Date(q.dateTo);
    }
    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.plmOrder.findMany({
        where,
        include: {
          styleCard: { select: { id: true, styleNumber: true, title: true } },
          _count: { select: { tasks: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.plmOrder.count({ where }),
    ]);
    return { data: user ? await hideForeignCards(this.prisma, user.companyId, data, 'styleCard') : data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async createOrder(dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    if (user) await assertCardLinksInCompany(this.prisma, { ...dto, branchId: undefined }, user); // branchId: the user's own (below)
    const orderNumber = await this.nextNumber('PLM-ORD', 'plmOrder', 'orderNumber');
    const order = await this.prisma.plmOrder.create({
      data: { ...dto, orderNumber, branchId, createdBy },
      include: { styleCard: { select: { id: true, styleNumber: true, title: true } } },
    });
    const templateCode = dto.orderType === 'export' ? 'ORDER_EXPORT' : 'ORDER_LOCAL';
    await this.autoCreateDocket('plm_order', order.id, `Docket — ${order.orderNumber}`, branchId, createdBy, templateCode);
    return order;
  }

  async getOrder(id: string, user?: ScopeUser) {
    const r = await this.prisma.plmOrder.findUnique({
      where: { id },
      include: {
        styleCard: { select: { id: true, styleNumber: true, title: true } },
        tasks: { where: user ? await inCompanyBranches(this.prisma, user.companyId) : undefined, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!r) throw new NotFoundException('PLM Order not found');
    return user ? (await hideForeignCards(this.prisma, user.companyId, [r], 'styleCard'))[0] : r;
  }

  async updateOrder(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getOrder(id);
    if (user) await assertCardLinksInCompany(this.prisma, dto, user, saved);
    return this.prisma.plmOrder.update({ where: { id }, data: dto });
  }

  async deleteOrder(id: string) {
    await this.getOrder(id);
    await this.prisma.plmOrder.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async updateOrderStatus(id: string, status: string, notes: string, changedBy: string, companyId?: string) {
    const order = await this.getOrder(id);
    const updated = await this.prisma.plmOrder.update({ where: { id }, data: { status } });
    await this.messaging.publish('nexuscore.plm.order.status_changed', { orderId: id, status, changedBy });
    if (companyId) {
      await this.audit.recordSafe({
        userId: changedBy,
        companyId,
        screenKey: '/plm/orders',
        entityType: 'PlmOrder',
        entityId: id,
        action: AUDIT_ACTIONS.UPDATE,
        documentNo: order.orderNumber,
        before: { status: order.status },
        after: { status, notes },
      });
    }
    await this.messaging.publish('nexuscore.notifications', {
      type: 'order_updated',
      title: 'Order Status Changed',
      message: `Order ${order.orderNumber} moved to ${status}`,
      referenceId: id,
      referenceType: 'plm_order',
      userId: order.createdBy,
    });
    return updated;
  }

  async getOrderTasks(orderId: string, user?: ScopeUser) {
    return this.prisma.plmTask.findMany({ where: { plmOrderId: orderId, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) }, orderBy: { createdAt: 'asc' } });
  }

  async createOrderTask(orderId: string, dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    const order = await this.getOrder(orderId);
    if (user) await assertCardLinksInCompany(this.prisma, { ...dto, plmOrderId: undefined, branchId: undefined }, user);
    const taskNumber = await this.nextNumber('TSK', 'plmTask', 'taskNumber');
    return this.prisma.plmTask.create({
      data: { ...dto, taskNumber, plmOrderId: orderId, branchId, createdBy },
    });
  }

  // ── PLM Tasks ─────────────────────────────────────────────────────────────────
  async listTasks(branchId: string, q?: Record<string, string>, user?: ScopeUser) {
    const where: any = { branchId };
    if (q?.status) where.status = q.status;
    if (q?.taskType) where.taskType = q.taskType;
    if (q?.departmentId) where.departmentId = q.departmentId;
    if (q?.assignedTo) where.assignedTo = q.assignedTo;
    if (q?.plmOrderId) where.plmOrderId = q.plmOrderId;
    if (q?.priority) where.priority = q.priority;
    if (q?.isOverdue === 'true') {
      where.plannedEnd = { lt: new Date() };
      where.status = { notIn: ['completed', 'cancelled'] };
    }
    if (q?.dateFrom || q?.dateTo) {
      where.plannedEnd = {};
      if (q.dateFrom) where.plannedEnd.gte = new Date(q.dateFrom);
      if (q.dateTo) where.plannedEnd.lte = new Date(q.dateTo);
    }
    const page = parseInt(q?.page || '1');
    const limit = parseInt(q?.limit || '20');
    const [data, total] = await Promise.all([
      this.prisma.plmTask.findMany({
        where,
        include: {
          plmOrder: { select: { id: true, orderNumber: true } },
          styleCard: { select: { id: true, styleNumber: true, title: true } },
        },
        orderBy: [{ priority: 'desc' }, { plannedEnd: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.plmTask.count({ where }),
    ]);
    return { data: user ? await hideForeignCards(this.prisma, user.companyId, data, 'styleCard') : data, meta: { total, page, limit, pages: Math.ceil(total / limit) } };
  }

  async createTask(dto: any, branchId: string, createdBy: string, user?: ScopeUser) {
    if (user) await assertCardLinksInCompany(this.prisma, { ...dto, branchId: undefined }, user);
    const taskNumber = await this.nextNumber('TSK', 'plmTask', 'taskNumber');
    return this.prisma.plmTask.create({ data: { ...dto, taskNumber, branchId, createdBy } });
  }

  async getTask(id: string, user?: ScopeUser) {
    const r = await this.prisma.plmTask.findUnique({
      where: { id },
      include: {
        plmOrder: { select: { id: true, orderNumber: true } },
        styleCard: { select: { id: true, styleNumber: true, title: true } },
      },
    });
    if (!r) throw new NotFoundException('PLM Task not found');
    return user ? (await hideForeignCards(this.prisma, user.companyId, [r], 'styleCard'))[0] : r;
  }

  async updateTask(id: string, dto: any, user?: ScopeUser) {
    const saved = await this.getTask(id);
    if (user) await assertCardLinksInCompany(this.prisma, dto, user, saved);
    return this.prisma.plmTask.update({ where: { id }, data: dto });
  }

  async deleteTask(id: string) {
    await this.getTask(id);
    await this.prisma.plmTask.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async updateTaskStatus(id: string, status: string, actualHrs: number | undefined, notes: string, changedBy: string) {
    const task = await this.getTask(id);
    const data: any = { status };
    if (status === 'in_progress' && !task.actualStart) data.actualStart = new Date();
    if (status === 'completed') {
      data.actualEnd = new Date();
      if (actualHrs !== undefined) data.actualHrs = actualHrs;
    }
    const isOverdue =
      task.plannedEnd &&
      new Date() > new Date(task.plannedEnd) &&
      !['completed', 'cancelled'].includes(status);
    if (isOverdue) {
      const days = Math.floor((Date.now() - new Date(task.plannedEnd!).getTime()) / 86400000);
      await this.messaging.publish('nexuscore.notifications', {
        type: 'plm_task_delayed',
        title: 'Task Delayed',
        message: `Task "${task.title}" is ${days} day(s) overdue`,
        referenceId: id,
        referenceType: 'plm_task',
        userId: task.assignedTo || task.createdBy,
      });
    }
    const updated = await this.prisma.plmTask.update({ where: { id }, data });
    await this.messaging.publish('nexuscore.plm.task.updated', { taskId: id, status, changedBy });
    return updated;
  }

  async getMyTasks(userId: string, branchId: string) {
    return this.prisma.plmTask.findMany({
      where: { assignedTo: userId, branchId, status: { notIn: ['completed', 'cancelled'] } },
      orderBy: [{ priority: 'desc' }, { plannedEnd: 'asc' }],
    });
  }

  async getOverdueTasks(branchId: string) {
    return this.prisma.plmTask.findMany({
      where: {
        branchId,
        plannedEnd: { lt: new Date() },
        status: { notIn: ['completed', 'cancelled'] },
      },
      orderBy: { plannedEnd: 'asc' },
    });
  }

  // ── Critical Path ─────────────────────────────────────────────────────────────
  /** Critical paths belong to a Style Card; a company sees those whose Style Card is on one of its branches. */
  private async criticalPathScope(companyId?: string) {
    if (!companyId) return {};
    const branches = (await this.prisma.branch.findMany({ where: { companyId }, select: { id: true } })).map((b) => b.id);
    return { styleCard: { branchId: { in: branches } } };
  }

  async listCriticalPaths(branchId: string, q: any = {}, companyId?: string) {
    const { page = 1, limit = 50 } = q;
    const skip = (Number(page) - 1) * Number(limit);
    const where = await this.criticalPathScope(companyId);
    const [data, total] = await this.prisma.$transaction([
      this.prisma.criticalPath.findMany({
        where, skip, take: Number(limit),
        include: { styleCard: { select: { id: true, title: true, styleNumber: true } }, tasks: { select: { id: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.criticalPath.count({ where }),
    ]);
    return { data, meta: { total, page: Number(page), pages: Math.ceil(total / Number(limit)) } };
  }

  /** `companyId` (always passed by the controller): another company's Style Card's path answers 404. */
  async getCriticalPath(styleCardId: string, companyId?: string) {
    const cp = await this.prisma.criticalPath.findFirst({
      where: { styleCardId, ...(await this.criticalPathScope(companyId)) },
      include: {
        tasks: {
          include: { processCard: { select: { id: true, name: true } } },
          orderBy: { sequence: 'asc' },
        },
      },
    });
    if (!cp) throw new NotFoundException('Critical path not found for this style card');
    return cp;
  }

  async createCriticalPath(styleCardId: string, dto: any, user?: ScopeUser) {
    if (user) await assertCardInCompany(this.prisma, 'styleCard', styleCardId, user);
    return this.prisma.criticalPath.create({
      data: {
        ...dto,
        styleCardId,
        tasks: dto.tasks ? { create: dto.tasks } : undefined,
      },
      include: { tasks: { orderBy: { sequence: 'asc' } } },
    });
  }

  /** POST plm/critical-path (the Critical Path Chart's "New Path"): only the CriticalPath columns are written,
   *  and the Style Card must be the signed-in company's. */
  async createCriticalPathForCompany(styleCardId: unknown, dto: any, companyId: string) {
    if (typeof styleCardId !== 'string' || !styleCardId) throw new BadRequestException('Select a Style Card.');
    const scope = (await this.criticalPathScope(companyId)) as any;
    const card = await this.prisma.styleCard.findFirst({ where: { id: styleCardId, ...scope.styleCard }, select: { id: true } });
    if (!card) throw new NotFoundException('Style card not found');
    const name = String(dto?.name ?? dto?.title ?? '').trim();
    if (!name) throw new BadRequestException('Enter a title.');
    const startDate = this.cpDate(dto?.startDate, 'Start Date');
    const endDate = this.cpDate(dto?.endDate, 'End Date');
    if (endDate < startDate) throw new BadRequestException('End Date is before Start Date.');
    try {
      return await this.prisma.criticalPath.create({ data: { styleCardId, name, startDate, endDate } });
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException('This Style Card already has a critical path.');
      throw e;
    }
  }

  private cpDate(value: unknown, label: string) {
    const s = typeof value === 'string' ? value.trim() : '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    const d = m ? new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00.000Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== `${m![1]}-${m![2]}-${m![3]}`) throw new BadRequestException(`Enter a valid ${label}.`);
    return d;
  }

  async addCriticalPathTask(cpId: string, dto: any, companyId?: string) {
    if (companyId !== undefined) {
      if (!(await this.prisma.criticalPath.findFirst({ where: { id: cpId, ...(await this.criticalPathScope(companyId)) }, select: { id: true } }))) {
        throw new NotFoundException('Critical path not found');
      }
      // Only the CriticalPathTask columns (the screen used to send fields the table doesn't have).
      const title = String(dto?.title ?? dto?.name ?? '').trim();
      if (!title) throw new BadRequestException('Enter a task name.');
      const plannedStart = this.cpDate(dto?.plannedStart, 'Planned Start');
      const plannedEnd = this.cpDate(dto?.plannedEnd, 'Planned End');
      if (plannedEnd < plannedStart) throw new BadRequestException('Planned End is before Planned Start.');
      const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      dto = {
        title, plannedStart: plannedStart.toISOString(), plannedEnd: plannedEnd.toISOString(),
        durationDays: Math.round((plannedEnd.getTime() - plannedStart.getTime()) / 86400000),
        assignedTo: text(dto?.assignedTo), departmentId: text(dto?.departmentId), notes: text(dto?.notes),
      };
    }
    const lastTask = await this.prisma.criticalPathTask.findFirst({ where: { criticalPathId: cpId }, orderBy: { sequence: 'desc' } });
    const sequence = (lastTask?.sequence ?? 0) + 1;
    return this.prisma.criticalPathTask.create({
      data: { ...dto, criticalPathId: cpId, sequence, plannedStart: dto.plannedStart ? new Date(dto.plannedStart) : undefined, plannedEnd: dto.plannedEnd ? new Date(dto.plannedEnd) : undefined },
    });
  }

  /** The task, if it is on the given path and that path's Style Card is the company's — else 404. A task id is
   *  never trusted on its own (it used to be updated / deleted whatever path the URL named). */
  private async ownCriticalPathTask(cpId: string, taskId: string, companyId?: string) {
    const task = await this.prisma.criticalPathTask.findFirst({
      where: { id: String(taskId ?? ''), criticalPathId: String(cpId ?? ''), ...(companyId !== undefined ? { criticalPath: await this.criticalPathScope(companyId) } : {}) },
    });
    if (!task) throw new NotFoundException('CriticalPathTask not found');
    return task;
  }

  async updateCriticalPathTask(cpId: string, taskId: string, dto: any, companyId?: string) {
    await this.ownCriticalPathTask(cpId, taskId, companyId);
    const { id: _id, criticalPathId: _cp, ...data } = dto ?? {}; // a task never moves to another path
    return this.prisma.criticalPathTask.update({ where: { id: taskId }, data });
  }

  async updateCriticalPathTaskStatus(cpId: string, taskId: string, status: string, companyId?: string) {
    const task = await this.ownCriticalPathTask(cpId, taskId, companyId);
    const data: any = { status };
    if (status === 'in_progress' && !task.actualStart) data.actualStart = new Date();
    if (status === 'completed') data.actualEnd = new Date();
    if (task.plannedEnd && new Date() > new Date(task.plannedEnd)) {
      data.delayDays = Math.floor((Date.now() - new Date(task.plannedEnd).getTime()) / 86400000);
    }
    return this.prisma.criticalPathTask.update({ where: { id: taskId }, data });
  }

  async deleteCriticalPathTask(cpId: string, taskId: string, companyId?: string) {
    await this.ownCriticalPathTask(cpId, taskId, companyId);
    await this.prisma.criticalPathTask.delete({ where: { id: taskId } });
    return { message: 'Task deleted' };
  }

  async getGanttData(cpId: string, companyId?: string) {
    const cp = await this.prisma.criticalPath.findFirst({
      where: { id: cpId, ...(await this.criticalPathScope(companyId)) },
      include: { tasks: { orderBy: { sequence: 'asc' } } },
    });
    if (!cp) throw new NotFoundException('Critical path not found');

    const start = new Date(cp.startDate);
    const end = new Date(cp.endDate);
    const totalDays = Math.ceil((end.getTime() - start.getTime()) / 86400000);

    const gantt = cp.tasks.map((t) => {
      const taskStart = new Date(t.plannedStart);
      const taskEnd = new Date(t.plannedEnd);
      const offsetDays = Math.floor((taskStart.getTime() - start.getTime()) / 86400000);
      const durationDays = Math.ceil((taskEnd.getTime() - taskStart.getTime()) / 86400000);
      const actualStart = t.actualStart ? new Date(t.actualStart) : null;
      const actualEnd = t.actualEnd ? new Date(t.actualEnd) : null;
      return {
        ...t,
        offsetDays,
        durationDays,
        actualOffsetDays: actualStart ? Math.floor((actualStart.getTime() - start.getTime()) / 86400000) : null,
        actualDurationDays: actualStart && actualEnd
          ? Math.ceil((actualEnd.getTime() - actualStart.getTime()) / 86400000)
          : null,
        isDelayed: t.delayDays ? t.delayDays > 0 : false,
      };
    });

    return { criticalPath: cp, gantt, totalDays, startDate: cp.startDate, endDate: cp.endDate };
  }

  // ── Documents ─────────────────────────────────────────────────────────────────
  async assertDocumentInCompany(id: string, user: ScopeUser) { await assertBranchRowInCompany(this.prisma, 'plmDocument', id, user, 'Document not found'); }
  async listDocuments(branchId: string, q?: Record<string, string>, user?: ScopeUser & { branchId?: string | null }) {
    const where: any = { ...(user ? await listBranchWhere(this.prisma, user) : { branchId }), isLatest: true };
    if (q?.entityType) where.entityType = q.entityType;
    if (q?.entityId) where.entityId = q.entityId;
    if (q?.category) where.category = q.category;
    if (q?.uploadedBy) where.uploadedBy = q.uploadedBy;
    return this.prisma.plmDocument.findMany({ where, orderBy: { createdAt: 'desc' } });
  }

  /** `user` (always passed by the controller): the document's branch and the card it is attached to must be the company's. */
  async createDocument(dto: any, branchId: string, uploadedBy: string, user?: ScopeUser & { branchId?: string | null }) {
    if (user) {
      branchId = await branchForCreate(this.prisma, user, branchId);
      await assertEntityInCompany(this.prisma, dto?.entityType, dto?.entityId, user);
    }
    const { id: _id, ...rest } = dto ?? {};
    dto = rest;
    const documentNumber = await this.nextNumber('DOC', 'plmDocument', 'documentNumber');
    return this.prisma.plmDocument.create({
      data: { ...dto, documentNumber, branchId, uploadedBy, isLatest: true },
    });
  }

  async getDocument(id: string) {
    const r = await this.prisma.plmDocument.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Document not found');
    return r;
  }

  async deleteDocument(id: string) {
    await this.getDocument(id);
    await this.prisma.plmDocument.delete({ where: { id } });
    return { message: 'Deleted' };
  }

  async createDocumentVersion(id: string, dto: any, uploadedBy: string) {
    const existing = await this.getDocument(id);
    await this.prisma.plmDocument.update({ where: { id }, data: { isLatest: false } });
    const parts = existing.version.split('.');
    const newVersion = `${parts[0]}.${parseInt(parts[1] || '0') + 1}`;
    const documentNumber = await this.nextNumber('DOC', 'plmDocument', 'documentNumber');
    return this.prisma.plmDocument.create({
      data: {
        ...dto,
        documentNumber,
        entityType: existing.entityType,
        entityId: existing.entityId,
        category: existing.category,
        title: existing.title,
        branchId: existing.branchId,
        uploadedBy,
        version: newVersion,
        isLatest: true,
      },
    });
  }

  async getDocumentVersions(id: string, user?: ScopeUser) {
    const doc = await this.getDocument(id);
    return this.prisma.plmDocument.findMany({
      where: { entityType: doc.entityType, entityId: doc.entityId, category: doc.category, title: doc.title, ...(user ? await inCompanyBranches(this.prisma, user.companyId) : {}) },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async autoCreateDocket(
    entityType: string,
    entityId: string,
    title: string,
    branchId: string,
    createdBy: string,
    templateCode?: string,
  ) {
    try {
      // Only the card's company's own templates, or shared ones (never another company's).
      const template = await (this.prisma as any).docketTemplate.findFirst({
        where: {
          AND: [await docketTemplateScopeForBranch(this.prisma, branchId), templateCode ? { code: templateCode, isActive: true } : { entityType, isDefault: true, isActive: true }],
        },
        orderBy: DOCKET_TEMPLATE_OWN_FIRST,
        include: { items: { include: { documentTypeCard: true }, orderBy: { sequence: 'asc' } } },
      });

      const year = new Date().getFullYear();
      const last = await (this.prisma as any).docket.findFirst({
        where: { docketNumber: { startsWith: `DCK-${year}-` } },
        orderBy: { docketNumber: 'desc' },
        select: { docketNumber: true },
      });
      const seq = last ? parseInt(last.docketNumber.split('-').pop()!) + 1 : 1;
      const docketNumber = `DCK-${year}-${String(seq).padStart(3, '0')}`;

      const docket = await (this.prisma as any).docket.create({
        data: {
          docketNumber, entityType, entityId,
          templateId: template?.id ?? null,
          title, status: 'incomplete', completeness: 0,
          totalItems: 0, approvedItems: 0, pendingItems: 0, missingItems: 0,
          branchId, createdBy,
        },
      });

      if (template?.items?.length) {
        for (const item of template.items) {
          await (this.prisma as any).docketItem.create({
            data: {
              docketId: docket.id,
              documentTypeCardId: item.documentTypeCardId,
              title: item.documentTypeCard.name,
              isRequired: item.isRequired,
              sequence: item.sequence,
              status: 'missing',
            },
          });
        }
        await (this.prisma as any).docket.update({
          where: { id: docket.id },
          data: { totalItems: template.items.length, missingItems: template.items.length },
        });
      }

      await (this.prisma as any).docketAuditLog.create({
        data: { docketId: docket.id, action: 'docket_created', changedBy: createdBy, newValues: { entityType, entityId, auto: true } },
      });
    } catch (err) {
      console.error(`[PLM] Failed to auto-create docket for ${entityType}/${entityId}:`, err);
    }
  }
}
