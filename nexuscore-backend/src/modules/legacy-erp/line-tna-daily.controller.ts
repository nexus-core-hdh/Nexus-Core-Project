import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ActualInput, HandoverInput, LineTnaDailyService, PlanEntryInput, ReallocateInput, ReceiveInput } from './line-tna-daily.service';

// Line-wise Production TNA, Phase B — daily plan, daily actual, handover, reallocation (line-tna-daily.service.ts).
// Same permission module as Phase A (line-tna):
//   line-tna:read      daily board, a line process's plans / actuals / handovers, the handover register
//   line-tna:update    save / generate daily plans; issue, receive and cancel handovers
//   line-tna:update + order-manufacturing:update   post or correct a daily actual (it IS an Order Manufacturing Entry)
//   line-tna:delete + order-manufacturing:update   delete a daily actual
//   line-tna:approve   reallocate an approved line's quantity to another line
// Company isolation: every query goes through the caller's legacy company.
const READ = { module: 'line-tna', action: 'read' };
const UPDATE = { module: 'line-tna', action: 'update' };
const DELETE = { module: 'line-tna', action: 'delete' };
const APPROVE = { module: 'line-tna', action: 'approve' };
const POST_PRODUCTION = { module: 'order-manufacturing', action: 'update' };

const optId = (v: unknown, label: string): number | undefined => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new BadRequestException(`${label} is not valid`);
  return n;
};

@ApiTags('Legacy ERP - Line-wise Production TNA')
@PermissionModule('line-tna', 'Line-wise Production TNA')
@Controller('legacy-erp/line-tna')
export class LineTnaDailyController {
  constructor(private readonly svc: LineTnaDailyService) {}

  @Get('daily/board') @Permissions(READ)
  board(@Query() q: Record<string, string>) {
    return this.svc.board({ date: q.date?.trim() || undefined, lineId: optId(q.lineId, 'Line'), workOrderId: optId(q.workOrderId, 'Order') });
  }
  @Get('daily/processes/:id') @Permissions(READ)
  process(@Param('id', ParseIntPipe) id: number) { return this.svc.processContext(id); }

  @Put('daily/plans') @Permissions(UPDATE)
  savePlans(@Body() body: { entries?: PlanEntryInput[] }, @CurrentUser('id') userId: string) { return this.svc.savePlans(body ?? {}, userId); }
  @Post('daily/plans/generate') @Permissions(UPDATE)
  generate(@Body() body: { lineProcessIds?: number[] }, @CurrentUser('id') userId: string) { return this.svc.generatePlans(body ?? {}, userId); }

  @Post('daily/actuals') @Permissions(UPDATE, POST_PRODUCTION)
  postActual(@Body() dto: ActualInput, @CurrentUser('id') userId: string) { return this.svc.postActual(dto ?? {}, userId); }
  @Put('daily/actuals/:id') @Permissions(UPDATE, POST_PRODUCTION)
  updateActual(@Param('id', ParseIntPipe) id: number, @Body() dto: ActualInput, @CurrentUser('id') userId: string) { return this.svc.updateActual(id, dto ?? {}, userId); }
  @Post('daily/actuals/:id/delete') @Permissions(DELETE, POST_PRODUCTION)
  deleteActual(@Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }, @CurrentUser('id') userId: string) { return this.svc.deleteActual(id, body ?? {}, userId); }

  @Get('handovers') @Permissions(READ)
  handovers(@Query() q: Record<string, string>) {
    return this.svc.handoverRows({ workOrderId: optId(q.workOrderId, 'Order'), lineId: optId(q.lineId, 'Line'), status: q.status?.trim() || undefined });
  }
  @Post('handovers') @Permissions(UPDATE)
  issue(@Body() dto: HandoverInput, @CurrentUser('id') userId: string) { return this.svc.issueHandover(dto ?? {}, userId); }
  @Post('handovers/:id/receive') @Permissions(UPDATE)
  receive(@Param('id', ParseIntPipe) id: number, @Body() dto: ReceiveInput, @CurrentUser('id') userId: string) { return this.svc.receiveHandover(id, dto ?? {}, userId); }
  @Post('handovers/:id/cancel') @Permissions(UPDATE)
  cancelHandover(@Param('id', ParseIntPipe) id: number, @Body() body: { reason?: string }, @CurrentUser('id') userId: string) { return this.svc.cancelHandover(id, body ?? {}, userId); }

  @Post('allocations/:id/reallocate') @Permissions(APPROVE)
  reallocate(@Param('id', ParseIntPipe) id: number, @Body() dto: ReallocateInput, @CurrentUser('id') userId: string) { return this.svc.reallocate(id, dto ?? {}, userId); }
}
