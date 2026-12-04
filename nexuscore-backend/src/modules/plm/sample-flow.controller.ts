import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SampleFlowService, type CreateFlowDto } from './sample-flow.service';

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
  nextStep(@Param('flowId') flowId: string, @Body() body: { today?: string }, @CurrentUser() u: any) { return this.svc.nextStep(flowId, u, body?.today); }

  @Post('sample-flows/:flowId/previous-step')
  previousStep(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.previousStep(flowId, u); }

  @Post('sample-flows/:flowId/cancel')
  cancel(@Param('flowId') flowId: string, @CurrentUser() u: any) { return this.svc.cancelFlow(flowId, u); }

  @Post('sample-flows/:flowId/tasks/:taskId/request')
  requestTask(@Param('flowId') flowId: string, @Param('taskId') taskId: string, @CurrentUser() u: any) { return this.svc.requestTask(flowId, taskId, u); }
}
