import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { ProductionTrackingService, TrackingFilters, TrackingSort } from './production-tracking.service';
import { ProductionTrackingExportService, TrackingReport } from './production-tracking-export.service';
import { ISSUE_KINDS, IssueKind, ProductionTrackingReportsService } from './production-tracking-reports.service';
import { ProductionPlanService, PlanRowInput } from './production-plan.service';
import type { OrderStatus } from './production-tracking.calc';
import { userGrants } from '../../common/security/user-permissions';

// Production Tracking (top-level menu). Every read needs production-tracking:read and every
// Production Plan write production-tracking:update — both synced into the permission catalog at
// startup and granted to the "Full access" role, grantable to other roles from Roles & Permissions.
// Company isolation: every query goes through the caller's legacy company (LegacyCompanyGuard +
// currentLegacyCompany), so another company's Work Order answers 404.
export const PT_READ = { module: 'production-tracking', action: 'read' };
export const PT_UPDATE = { module: 'production-tracking', action: 'update' };

const STATUSES: OrderStatus[] = ['completed', 'in-progress', 'pending', 'delayed'];
const SORTS: TrackingSort[] = ['orderNo', 'orderDate', 'deliveryDate', 'customer', 'quantity', 'completion', 'status'];

function filtersOf(q: Record<string, string | undefined>): TrackingFilters {
  const s = (k: string) => (q[k] && String(q[k]).trim() ? String(q[k]).trim().slice(0, 100) : undefined);
  const customerId = s('customerId') ? Number(s('customerId')) : undefined;
  if (customerId !== undefined && !(Number.isInteger(customerId) && customerId > 0)) throw new BadRequestException('Customer is not valid');
  const status = s('status') as OrderStatus | undefined;
  if (status && !STATUSES.includes(status)) throw new BadRequestException('Status is not valid');
  const orderState = s('orderState') as TrackingFilters['orderState'];
  if (orderState && orderState !== 'open' && orderState !== 'closed') throw new BadRequestException('Order State is not valid');
  return {
    orderDateFrom: s('orderDateFrom'), orderDateTo: s('orderDateTo'), deliveryDateFrom: s('deliveryDateFrom'), deliveryDateTo: s('deliveryDateTo'),
    customerId, search: s('search'), orderNo: s('orderNo'), style: s('style'), status, orderState, stage: s('stage'),
  };
}

@ApiTags('Legacy ERP - Production Tracking')
@PermissionModule('production-tracking', 'Production tracking')
@Controller('legacy-erp/production-tracking')
export class ProductionTrackingController {
  constructor(
    private readonly svc: ProductionTrackingService,
    private readonly exporter: ProductionTrackingExportService,
    private readonly plans: ProductionPlanService,
    private readonly prisma: PrismaService,
    private readonly reports: ProductionTrackingReportsService,
  ) {}

  private reportData(report: TrackingReport, q: Record<string, string>) {
    const f = filtersOf(q);
    const s = (k: string) => (q[k] && String(q[k]).trim() ? String(q[k]).trim() : undefined);
    if (report === 'departments') return this.reports.departments(f, s('department'));
    if (report === 'materials') {
      const kind = s('material') ?? 'all';
      if (!['yarn', 'fabric', 'trim', 'all'].includes(kind)) throw new BadRequestException('Material must be yarn, fabric, trim or all');
      return this.reports.materials(f, kind as 'yarn' | 'fabric' | 'trim' | 'all');
    }
    if (report === 'daily') {
      const processId = s('processId') ? Number(s('processId')) : undefined;
      if (processId !== undefined && !(Number.isInteger(processId) && processId > 0)) throw new BadRequestException('Process is not valid');
      return this.reports.daily(f, { from: s('from'), to: s('to'), processId });
    }
    const issue = s('issue') as IssueKind | undefined;
    if (issue && !ISSUE_KINDS.includes(issue)) throw new BadRequestException('Issue is not valid');
    return this.reports.delayed(f, issue);
  }

  @Get('departments') @Permissions(PT_READ)
  departments(@Query() q: Record<string, string>) { return this.reportData('departments', q); }

  @Get('materials') @Permissions(PT_READ)
  materials(@Query() q: Record<string, string>) { return this.reportData('materials', q); }

  @Get('daily') @Permissions(PT_READ)
  daily(@Query() q: Record<string, string>) { return this.reportData('daily', q); }

  @Get('delayed') @Permissions(PT_READ)
  delayed(@Query() q: Record<string, string>) { return this.reportData('delayed', q); }

  /** What the signed-in user may do here — the sidebar hides the menu without read. */
  @Get('access')
  @AllowAuthenticated()
  async access(@CurrentUser('id') userId: string) {
    const { permissions: granted } = await userGrants(this.prisma, userId);
    // taskCenter: the sidebar's Production TNA section also shows (with Task Center only) for task-center:read alone.
    return { read: granted.has('production-tracking:read'), updatePlan: granted.has('production-tracking:update'), taskCenter: granted.has('task-center:read') };
  }

  @Get('overview') @Permissions(PT_READ)
  overview(@Query() q: Record<string, string>) { return this.svc.overview(filtersOf(q)); }

  @Get('orders') @Permissions(PT_READ)
  orders(@Query() q: Record<string, string>) {
    const sort = q.sort as TrackingSort | undefined;
    if (sort && !SORTS.includes(sort)) throw new BadRequestException('Sort is not valid');
    return this.svc.list(filtersOf(q), { page: Number(q.page) || 1, pageSize: Number(q.pageSize) || 25, sort, dir: q.dir === 'asc' ? 'asc' : 'desc' });
  }

  @Get('processes') @Permissions(PT_READ)
  processes() { return this.svc.processMaster(); }

  @Get('dispatch') @Permissions(PT_READ)
  dispatch(@Query() q: Record<string, string>) { return this.svc.dispatch(filtersOf(q)); }

  @Get('export') @Permissions(PT_READ)
  async export(@Query() q: Record<string, string>, @Res() res: Response) {
    const format = q.format === 'pdf' ? 'pdf' : q.format === 'xlsx' ? 'xlsx' : null;
    if (!format) throw new BadRequestException('Format must be xlsx or pdf');
    const report = q.report && q.report !== 'orders' ? (q.report as TrackingReport) : null;
    if (report && !['departments', 'materials', 'daily', 'delayed'].includes(report)) throw new BadRequestException('Report is not valid');
    const file = report
      ? await this.exporter.exportReport(report, await this.reportData(report, q), filtersOf(q), format)
      : await this.exporter.export(filtersOf(q), format);
    res.set({
      'Content-Type': file.contentType,
      'Content-Length': String(file.buffer.length),
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
      'Cache-Control': 'no-store',
    });
    res.send(file.buffer);
  }

  @Get('orders/:id') @Permissions(PT_READ)
  detail(@Param('id', ParseIntPipe) id: number) { return this.svc.detail(id); }

  @Get('orders/:id/stages/:key') @Permissions(PT_READ)
  stage(@Param('id', ParseIntPipe) id: number, @Param('key') key: string) { return this.svc.stageTransactions(id, key); }

  @Get('orders/:id/plan') @Permissions(PT_READ)
  plan(@Param('id', ParseIntPipe) id: number) { return this.plans.get(id); }

  @Put('orders/:id/plan') @Permissions(PT_UPDATE)
  savePlan(@Param('id', ParseIntPipe) id: number, @Body('rows') rows: PlanRowInput[], @CurrentUser('id') userId: string) {
    return this.plans.save(id, rows, userId);
  }
}
