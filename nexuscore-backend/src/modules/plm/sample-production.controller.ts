import { BadRequestException, Body, Controller, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { SampleProductionService, type RegisterQuery } from './sample-production.service';
import { sampleProductionReady } from './sample-production-schema';
import { SampleProductionExportService } from './sample-production-export.service';

// Sample Production Tracking (PLM → Sample Management). Every route needs an explicit sample-production
// permission (synced into the permission catalog at startup and granted to the "Full access" role; grantable to
// other roles from Roles & Permissions). Every query is scoped to the signed-in user's company.
export const SP = {
  read: { module: 'sample-production', action: 'read' },
  plan: { module: 'sample-production', action: 'plan' },
  entry: { module: 'sample-production', action: 'entry' },
  correct: { module: 'sample-production', action: 'correct' },
  handover: { module: 'sample-production', action: 'handover' },
  inspect: { module: 'sample-production', action: 'inspect' },
  complete: { module: 'sample-production', action: 'complete' },
};
const ACTIONS = Object.keys(SP) as (keyof typeof SP)[];

@ApiTags('PLM Sample Production')
@PermissionModule('sample-production', 'Sample production tracking')
@Controller('plm/sample-production')
export class SampleProductionController {
  constructor(private readonly svc: SampleProductionService, private readonly prisma: PrismaService, private readonly exporter: SampleProductionExportService) {}

  /** The signed-in user's Sample Production rights (drives which buttons the screen offers; the server still checks each call). */
  @Get('access')
  @AllowAuthenticated()
  async access(@CurrentUser('id') userId: string) {
    const roles = await this.prisma.userRole.findMany({ where: { userId }, include: { role: { include: { permissions: { include: { permission: true } } } } } });
    const granted = new Set(roles.flatMap((r) => r.role.permissions.map((p) => `${p.permission.module}:${p.permission.action}`)));
    // `ready`: the Sample Production tables exist (the PLM Template editor shows its Unit / QC columns only then).
    return { ...Object.fromEntries(ACTIONS.map((a) => [a, granted.has(`sample-production:${SP[a].action}`)])), ready: await sampleProductionReady(this.prisma) };
  }

  @Get('flows') @Permissions(SP.read)
  register(@Query() q: RegisterQuery, @CurrentUser() u: any) { return this.svc.register(u, q); }

  /** Excel / PDF of every sample matching the register filters (or `flowIds`): summary, samples, processes, entries, handovers, inspections, audit. */
  @Get('export') @Permissions(SP.read)
  async export(@Query() q: RegisterQuery & { format?: string }, @CurrentUser() u: any, @Res() res: any) {
    const format = (q.format ?? 'xlsx') as 'xlsx' | 'pdf';
    if (format !== 'xlsx' && format !== 'pdf') throw new BadRequestException('format must be xlsx or pdf');
    const { buffer, contentType, fileName } = await this.exporter.export(u, q, format);
    res.set({ 'Content-Type': contentType, 'Content-Length': buffer.length, 'Content-Disposition': `attachment; filename="${fileName}"`, 'Cache-Control': 'no-store' });
    res.send(buffer);
  }

  /** TNA Sheet / Gantt Chart: the samples under the register's filters with every process's planned / actual dates. */
  @Get('tna') @Permissions(SP.read)
  tna(@Query() q: RegisterQuery, @CurrentUser() u: any) { return this.svc.tna(u, q); }

  /** TNA Sheet as Excel (same filters). */
  @Get('tna/export') @Permissions(SP.read)
  async tnaExport(@Query() q: RegisterQuery, @CurrentUser() u: any, @Res() res: any) {
    const { buffer, contentType, fileName } = await this.exporter.tnaSheet(u, q);
    res.set({ 'Content-Type': contentType, 'Content-Length': buffer.length, 'Content-Disposition': `attachment; filename="${fileName}"`, 'Cache-Control': 'no-store' });
    res.send(buffer);
  }

  /** Re-plan following processes: what would move (nothing written). */
  @Post('flows/:flowId/replan/preview') @Permissions(SP.read)
  replanPreview(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.previewReplan(u, flowId); }

  /** Re-plan following processes: writes the previewed dates (409 when they changed since). */
  @Post('flows/:flowId/replan') @Permissions(SP.plan)
  replan(@Param('flowId') flowId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.applyReplan(u, flowId, dto ?? {}); }

  @Get('flows/:flowId') @Permissions(SP.read)
  detail(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.detail(u, flowId); }

  @Put('flows/:flowId/processes/:taskId/plan') @Permissions(SP.plan)
  setPlan(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.setPlan(u, flowId, taskId, dto ?? {}); }

  @Post('flows/:flowId/entries') @Permissions(SP.entry)
  addEntry(@Param('flowId') flowId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.addEntry(u, flowId, dto); }

  @Post('flows/:flowId/entries/:entryId/reverse') @Permissions(SP.correct)
  reverseEntry(@Param('flowId') flowId: string, @Param('entryId') entryId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.reverseEntry(u, flowId, entryId, dto); }

  @Post('flows/:flowId/handovers') @Permissions(SP.handover)
  issueHandover(@Param('flowId') flowId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.issueHandover(u, flowId, dto); }

  @Post('flows/:flowId/handovers/:handoverId/receive') @Permissions(SP.handover)
  receiveHandover(@Param('flowId') flowId: string, @Param('handoverId') handoverId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.receiveHandover(u, flowId, handoverId, dto); }

  @Post('flows/:flowId/handovers/:handoverId/cancel') @Permissions(SP.handover)
  cancelHandover(@Param('flowId') flowId: string, @Param('handoverId') handoverId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.cancelHandover(u, flowId, handoverId, dto); }

  @Post('flows/:flowId/inspections') @Permissions(SP.inspect)
  addInspection(@Param('flowId') flowId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.addInspection(u, flowId, dto); }

  @Post('flows/:flowId/processes/:taskId/complete') @Permissions(SP.complete)
  complete(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.completeTask(u, flowId, taskId, dto); }

  @Post('flows/:flowId/processes/:taskId/reopen') @Permissions(SP.complete)
  reopen(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.reopenTask(u, flowId, taskId, dto); }
}
