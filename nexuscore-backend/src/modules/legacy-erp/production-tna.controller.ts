import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { AssignInput, ProductionTnaService, TnaHeaderInput } from './production-tna.service';
import { ProductionTnaExportService } from './production-tna-export.service';

// Production TNA (Time & Action) — the screen under Production Tracking. Its own permission module, synced into the
// permission catalog at startup and granted to the "Full access" role; grantable per role from Roles & Permissions:
//   production-tna:read    open TNAs, lookups, TNA vs Actual
//   production-tna:create  new TNA
//   production-tna:update  edit a TNA, assign it to a Production Order / remove the assignment, On Hold, TNA Sheet milestones / remarks, re-plan
//   production-tna:delete  delete a TNA (refused while any order uses or used it)
// Company isolation: every query goes through the caller's legacy company (currentLegacyCompany), so another
// company's TNA / Work Order answers 404. Static routes come before ':id'.
export const TNA_READ = { module: 'production-tna', action: 'read' };
export const TNA_CREATE = { module: 'production-tna', action: 'create' };
export const TNA_UPDATE = { module: 'production-tna', action: 'update' };
export const TNA_DELETE = { module: 'production-tna', action: 'delete' };

const posInt = (v: unknown, label: string): number | undefined => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} is not valid`);
  return n;
};

@ApiTags('Legacy ERP - Production TNA')
@PermissionModule('production-tna', 'Production TNA (Time & Action)')
@Controller('legacy-erp/production-tna')
export class ProductionTnaController {
  constructor(private readonly svc: ProductionTnaService, private readonly prisma: PrismaService, private readonly exporter: ProductionTnaExportService) {}

  /** What the signed-in user may do on the screen (buttons are hidden / disabled without the right). */
  @Get('access')
  @AllowAuthenticated()
  async access(@CurrentUser('id') userId: string) {
    const roles = await this.prisma.userRole.findMany({ where: { userId }, include: { role: { include: { permissions: { include: { permission: true } } } } } });
    const granted = new Set(roles.flatMap((r) => r.role.permissions.map((p) => `${p.permission.module}:${p.permission.action}`)));
    return {
      read: granted.has('production-tna:read'), create: granted.has('production-tna:create'),
      update: granted.has('production-tna:update'), delete: granted.has('production-tna:delete'),
    };
  }

  @Get('refs/:kind') @Permissions(TNA_READ)
  refs(@Param('kind') kind: string, @Query('search') search?: string) { return this.svc.refs(kind, search); }

  @Get('tracking') @Permissions(TNA_READ)
  tracking(@Query() q: Record<string, string>) {
    return this.svc.trackingReport({
      tnaId: posInt(q.tnaId, 'TNA'), workOrderId: posInt(q.workOrderId, 'Production Order'),
      status: q.status?.trim() || undefined, search: q.search?.trim().slice(0, 100) || undefined,
    });
  }

  /** TNA Sheet as Excel: the same orders and filters as the screen. */
  @Get('sheet/export') @Permissions(TNA_READ)
  async exportSheet(@Query() q: Record<string, string>, @Res() res: Response) {
    const file = await this.exporter.sheetXlsx({ tnaId: posInt(q.tnaId, 'TNA'), status: q.status?.trim() || undefined, search: q.search?.trim().slice(0, 100) || undefined });
    res.set({
      'Content-Type': file.contentType, 'Content-Length': String(file.buffer.length),
      'Content-Disposition': `attachment; filename="${file.fileName}"`, 'Cache-Control': 'no-store',
    });
    res.send(file.buffer);
  }

  @Get() @Permissions(TNA_READ)
  list(@Query() q: Record<string, string>) {
    return this.svc.list({ search: q.search?.slice(0, 100), inUse: q.inUse, page: Number(q.page) || 1, pageSize: Number(q.pageSize) || 25 });
  }

  @Post() @Permissions(TNA_CREATE)
  create(@Body() dto: TnaHeaderInput, @CurrentUser('id') userId: string) { return this.svc.create(dto ?? {}, userId); }

  @Delete('assignments/:id') @Permissions(TNA_UPDATE)
  unassign(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.unassign(id, userId); }

  @Put('assignment-lines/:id/hold') @Permissions(TNA_UPDATE)
  hold(@Param('id', ParseIntPipe) id: number, @Body() body: { onHold?: boolean; reason?: string }, @CurrentUser('id') userId: string) {
    return this.svc.setHold(id, body ?? {}, userId);
  }

  @Put('assignment-lines/:id/milestone') @Permissions(TNA_UPDATE)
  milestone(@Param('id', ParseIntPipe) id: number, @Body() body: Record<string, unknown>, @CurrentUser('id') userId: string) {
    return this.svc.setMilestone(id, body ?? {}, userId);
  }

  @Post('assignments/:id/replan/preview') @Permissions(TNA_READ)
  replanPreview(@Param('id', ParseIntPipe) id: number) { return this.svc.previewReplan(id); }

  @Post('assignments/:id/replan') @Permissions(TNA_UPDATE)
  replan(@Param('id', ParseIntPipe) id: number, @Body() body: { version?: string }, @CurrentUser('id') userId: string) {
    return this.svc.applyReplan(id, body ?? {}, userId);
  }

  @Put('assignments/:id/remarks') @Permissions(TNA_UPDATE)
  remarks(@Param('id', ParseIntPipe) id: number, @Body() body: { remarks?: string | null }, @CurrentUser('id') userId: string) {
    return this.svc.setRemarks(id, body ?? {}, userId);
  }

  @Get(':id') @Permissions(TNA_READ)
  get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }

  @Put(':id') @Permissions(TNA_UPDATE)
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: TnaHeaderInput, @CurrentUser('id') userId: string) { return this.svc.update(id, dto ?? {}, userId); }

  @Delete(':id') @Permissions(TNA_DELETE)
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.remove(id, userId); }

  /** Read-only: what assigning would do (dates, plan to be replaced, warnings). POST so the body carries the choice. */
  @Post(':id/assign/preview') @Permissions(TNA_READ)
  preview(@Param('id', ParseIntPipe) id: number, @Body() body: AssignInput) { return this.svc.previewAssignment(id, body ?? {}); }

  @Post(':id/assign') @Permissions(TNA_UPDATE)
  assign(@Param('id', ParseIntPipe) id: number, @Body() body: AssignInput, @CurrentUser('id') userId: string) { return this.svc.assign(id, body ?? {}, userId); }
}
