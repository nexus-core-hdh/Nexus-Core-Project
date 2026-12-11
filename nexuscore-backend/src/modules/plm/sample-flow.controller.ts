import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SampleFlowService, type CreateFlowDto, type NextStepMode } from './sample-flow.service';

// Sample Card → Start Sampling Flow. Every route is scoped to the signed-in user's company (the Sample Card
// and the flow must be on one of its branches; templates by the PLM Templates company rule).
@ApiTags('PLM Sampling Flow')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class SampleFlowController {
  constructor(private readonly svc: SampleFlowService) {}

  @Get('sample-cards/:id/flow')
  getCardFlow(@Param('id') id: string, @CurrentUser() u: any) { return this.svc.getCardFlow(id, u); }

  @Get('sample-cards/:id/flow-templates')
  eligibleTemplates(@Param('id') id: string, @Query('search') search: string, @CurrentUser() u: any) { return this.svc.eligibleTemplates(id, u, search); }

  @Get('sample-cards/:id/flow-templates/:templateId')
  templateForFlow(@Param('id') id: string, @Param('templateId') templateId: string, @CurrentUser() u: any) { return this.svc.templateForFlow(id, templateId, u); }

  @Post('sample-cards/:id/flow')
  createFlow(@Param('id') id: string, @Body() dto: CreateFlowDto, @CurrentUser() u: any) { return this.svc.createFlow(id, dto, u); }

  @Post('sample-flows/:flowId/next-step')
  nextStep(@Param('flowId') flowId: string, @Body() body: { today?: string; mode?: NextStepMode }, @CurrentUser() u: any) { return this.svc.nextStep(flowId, u, body?.today, body?.mode ?? 'complete'); }

  @Post('sample-flows/:flowId/previous-step')
  previousStep(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.previousStep(flowId, u); }

  @Post('sample-flows/:flowId/cancel')
  cancel(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.cancelFlow(flowId, u); }

  // The process popup: Complete / Cancel / Delete a task, or change its planned start (followers are re-dated).
  @Post('sample-flows/:flowId/tasks/:taskId/complete')
  completeTask(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() body: { today?: string }, @CurrentUser() u: any) { return this.svc.completeTask(flowId, taskId, u, body?.today); }

  @Post('sample-flows/:flowId/tasks/:taskId/cancel')
  cancelTask(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() body: { today?: string }, @CurrentUser() u: any) { return this.svc.cancelTask(flowId, taskId, u, body?.today); }

  @Delete('sample-flows/:flowId/tasks/:taskId')
  deleteTask(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @CurrentUser() u: any) { return this.svc.deleteTask(flowId, taskId, u); }

  @Put('sample-flows/:flowId/tasks/:taskId/start')
  setTaskStart(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @Body() body: { start?: string }, @CurrentUser() u: any) { return this.svc.setTaskStart(flowId, taskId, String(body?.start ?? ''), u); }

  @Post('sample-flows/:flowId/tasks/:taskId/request')
  requestTask(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @CurrentUser() u: any) { return this.svc.requestTask(flowId, taskId, u); }
}
