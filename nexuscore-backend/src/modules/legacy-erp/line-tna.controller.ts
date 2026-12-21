import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { AllocationInput, LineInput, LineTnaService, TeamInput } from './line-tna.service';
import { LineTnaExportService } from './line-tna-export.service';

// Line-wise Production TNA (Phase A) — its own permission module, synced into the permission catalog at startup and
// granted to the "Full access" role; grantable per role from Roles & Permissions:
//   line-tna:read     lines, teams, an order's allocation, schedule preview, Grand Chart and its export
//   line-tna:create   new production line / team
//   line-tna:update   edit lines / teams, save draft line allocations
//   line-tna:delete   delete a line / team (refused while used), remove a draft / cancel an approved allocation
//   line-tna:approve  approve line allocations (generates the line-wise TNA and updates the Production Plan dates)
// Company isolation: every query goes through the caller's legacy company. Static routes come before ':id'.
const READ = { module: 'line-tna', action: 'read' };
const CREATE = { module: 'line-tna', action: 'create' };
const UPDATE = { module: 'line-tna', action: 'update' };
const DELETE = { module: 'line-tna', action: 'delete' };
const APPROVE = { module: 'line-tna', action: 'approve' };

const ids = (v: unknown, label: string): number[] | undefined => {
  if (v == null || v === '') return undefined;
  const list = String(v).split(',').map((x) => x.trim()).filter(Boolean).map(Number);
  if (list.some((n) => !Number.isInteger(n) || n <= 0) || list.length > 200) throw new BadRequestException(`${label} is not valid`);
  return list;
};
const strs = (v: unknown): string[] | undefined => {
  if (v == null || v === '') return undefined;
  return String(v).split(',').map((x) => x.trim()).filter(Boolean).slice(0, 200);
};

@ApiTags('Legacy ERP - Line-wise Production TNA')
@PermissionModule('line-tna', 'Line-wise Production TNA')
@Controller('legacy-erp/line-tna')
export class LineTnaController {
  constructor(private readonly svc: LineTnaService, private readonly prisma: PrismaService, private readonly exporter: LineTnaExportService) {}

  @Get('access')
  @AllowAuthenticated()
  async access(@CurrentUser('id') userId: string) {
    const roles = await this.prisma.userRole.findMany({ where: { userId }, include: { role: { include: { permissions: { include: { permission: true } } } } } });
    const granted = new Set(roles.flatMap((r) => r.role.permissions.map((p) => `${p.permission.module}:${p.permission.action}`)));
    return {
      read: granted.has('line-tna:read'), create: granted.has('line-tna:create'), update: granted.has('line-tna:update'),
      delete: granted.has('line-tna:delete'), approve: granted.has('line-tna:approve'),
      // Posting a daily actual writes an Order Manufacturing Entry, so it also needs that screen's right.
      postProduction: granted.has('order-manufacturing:update'),
    };
  }

  @Get('refs/:kind') @Permissions(READ)
  refs(@Param('kind') kind: string, @Query('search') search?: string) { return this.svc.refs(kind, search?.slice(0, 100)); }

  // ── Production Lines ──
  @Get('lines') @Permissions(READ)
  lines(@Query() q: Record<string, string>) { return this.svc.listLines({ search: q.search?.slice(0, 100), inUse: q.inUse }); }
  @Get('lines/:id') @Permissions(READ)
  line(@Param('id', ParseIntPipe) id: number) { return this.svc.getLine(id); }
  @Post('lines') @Permissions(CREATE)
  createLine(@Body() dto: LineInput, @CurrentUser('id') userId: string) { return this.svc.saveLine(null, dto ?? {}, userId); }
  @Put('lines/:id') @Permissions(UPDATE)
  updateLine(@Param('id', ParseIntPipe) id: number, @Body() dto: LineInput, @CurrentUser('id') userId: string) { return this.svc.saveLine(id, dto ?? {}, userId); }
  @Delete('lines/:id') @Permissions(DELETE)
  deleteLine(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.deleteLine(id, userId); }

  // ── Teams ──
  @Get('teams') @Permissions(READ)
  teams(@Query() q: Record<string, string>) { return this.svc.listTeams({ search: q.search?.slice(0, 100) }); }
  @Post('teams') @Permissions(CREATE)
  createTeam(@Body() dto: TeamInput, @CurrentUser('id') userId: string) { return this.svc.saveTeam(null, dto ?? {}, userId); }
  @Put('teams/:id') @Permissions(UPDATE)
  updateTeam(@Param('id', ParseIntPipe) id: number, @Body() dto: TeamInput, @CurrentUser('id') userId: string) { return this.svc.saveTeam(id, dto ?? {}, userId); }
  @Delete('teams/:id') @Permissions(DELETE)
  deleteTeam(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.deleteTeam(id, userId); }

  // ── Grand Chart ──
  private ganttQuery(q: Record<string, string>) {
    return {
      workOrderIds: ids(q.workOrderIds, 'Order'), lineIds: ids(q.lineIds, 'Line'), processIds: ids(q.processIds, 'Process'), teamIds: ids(q.teamIds, 'Team'),
      departmentIds: strs(q.departmentIds), employeeId: q.employeeId?.trim() || undefined,
      from: q.from?.trim() || undefined, to: q.to?.trim() || undefined, criticalOnly: q.criticalOnly === 'true',
    };
  }
  @Get('gantt') @Permissions(READ)
  gantt(@Query() q: Record<string, string>) { return this.svc.gantt(this.ganttQuery(q)); }
  @Get('gantt/export') @Permissions(READ)
  async exportGantt(@Query() q: Record<string, string>, @Res() res: Response) {
    const format = q.format === 'pdf' ? 'pdf' : 'xlsx';
    const buffer = format === 'pdf' ? await this.exporter.pdf(this.ganttQuery(q)) : await this.exporter.xlsx(this.ganttQuery(q));
    const stamp = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type': format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Length': String(buffer.length), 'Content-Disposition': `attachment; filename="line-wise-tna-${stamp}.${format}"`, 'Cache-Control': 'no-store',
    });
    res.send(buffer);
  }

  // ── Order allocation ──
  @Get('orders/:workOrderId') @Permissions(READ)
  workspace(@Param('workOrderId', ParseIntPipe) id: number) { return this.svc.workspace(id); }
  @Put('orders/:workOrderId/allocations') @Permissions(UPDATE)
  saveDrafts(@Param('workOrderId', ParseIntPipe) id: number, @Body() body: { allocations?: AllocationInput[]; version?: string }, @CurrentUser('id') userId: string) {
    return this.svc.saveDrafts(id, body ?? {}, userId);
  }
  @Post('orders/:workOrderId/preview') @Permissions(READ)
  preview(@Param('workOrderId', ParseIntPipe) id: number, @Body() body: { allocationIds?: number[] }) { return this.svc.preview(id, body ?? {}); }
  @Post('orders/:workOrderId/approve') @Permissions(APPROVE)
  approve(@Param('workOrderId', ParseIntPipe) id: number, @Body() body: { allocationIds?: number[]; confirm?: boolean; version?: string }, @CurrentUser('id') userId: string) {
    return this.svc.approve(id, body ?? {}, userId);
  }
  @Post('allocations/:id/cancel') @Permissions(DELETE)
  cancel(@Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }, @CurrentUser('id') userId: string) { return this.svc.cancel(id, body ?? {}, userId); }
}
