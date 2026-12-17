import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ReportSchedulesService, ScheduleInput } from './report-schedules.service';
import { ReportSchedulerService } from './report-scheduler.service';

// Reports → Scheduled Reports. report-schedules:view / create / update / delete / run (Run Now, Test Email, Retry) —
// synced into the permission catalog at startup and granted to the "Full access" role; grantable per role. Saving
// also needs view + export on the report's module and send rights on the mailbox (checked in the service).
const P = (action: string) => ({ module: 'report-schedules', action });

@ApiTags('Scheduled Reports')
@PermissionModule('report-schedules', 'Scheduled Reports')
@Controller('report-schedules')
export class ReportSchedulesController {
  constructor(
    private readonly schedules: ReportSchedulesService,
    private readonly scheduler: ReportSchedulerService,
  ) {}

  @Get('access')
  @AllowAuthenticated()
  @ApiOperation({ summary: "The signed-in user's Scheduled Reports and Email Accounts rights (for menus and buttons)" })
  access(@CurrentUser() u: any) {
    return this.schedules.access(u);
  }

  @Get('dashboard')
  @Permissions(P('view'))
  @ApiOperation({ summary: 'Counts of schedules, last-30-day deliveries and the next run (real data only)' })
  dashboard(@CurrentUser() u: any) {
    return this.schedules.dashboard(u);
  }

  @Get('reports')
  @Permissions(P('view'))
  @ApiOperation({ summary: 'Saved reports the user could schedule (view + export on their module)' })
  reports(@CurrentUser() u: any) {
    return this.schedules.schedulableReports(u);
  }

  @Get('reports/:module/:id/prompts')
  @Permissions(P('view'))
  @ApiOperation({ summary: 'The prompt filters of a report — the parameters a schedule answers' })
  prompts(@Param('module') module: string, @Param('id') id: string, @CurrentUser() u: any) {
    return this.schedules.reportPrompts(module, id, u);
  }

  @Get('runs')
  @Permissions(P('view'))
  @ApiOperation({ summary: 'Execution history (newest first)' })
  runs(@CurrentUser() u: any, @Query('scheduleId') scheduleId?: string, @Query('status') status?: string, @Query('page') page?: string, @Query('pageSize') pageSize?: string) {
    return this.schedules.runs(u, { scheduleId, status, page: Number(page) || 1, pageSize: Number(pageSize) || 25 });
  }

  @Post('runs/:runId/retry')
  @Permissions(P('run'))
  @ApiOperation({ summary: 'Retry a failed run (an ambiguous delivery needs confirmAmbiguous)' })
  retry(@Param('runId') runId: string, @Body() body: { confirmAmbiguous?: boolean }, @CurrentUser() u: any) {
    return this.scheduler.retry(runId, u, { confirmAmbiguous: !!body?.confirmAmbiguous });
  }

  @Get()
  @Permissions(P('view'))
  list(@CurrentUser() u: any, @Query('status') status?: string, @Query('search') search?: string) {
    return this.schedules.list(u, { status, search });
  }

  @Get(':id')
  @Permissions(P('view'))
  get(@Param('id') id: string, @CurrentUser() u: any) {
    return this.schedules.get(id, u);
  }

  @Post()
  @Permissions(P('create'))
  create(@Body() dto: ScheduleInput, @CurrentUser() u: any) {
    return this.schedules.create(dto, u);
  }

  @Patch(':id')
  @Permissions(P('update'))
  @ApiOperation({ summary: 'Edit; the editor becomes the owner whose rights the schedule runs with' })
  update(@Param('id') id: string, @Body() dto: ScheduleInput, @CurrentUser() u: any) {
    return this.schedules.update(id, dto, u);
  }

  @Post(':id/pause')
  @Permissions(P('update'))
  pause(@Param('id') id: string, @CurrentUser() u: any) {
    return this.schedules.pause(id, u);
  }

  @Post(':id/resume')
  @Permissions(P('update'))
  resume(@Param('id') id: string, @CurrentUser() u: any) {
    return this.schedules.resume(id, u);
  }

  @Delete(':id')
  @Permissions(P('delete'))
  remove(@Param('id') id: string, @CurrentUser() u: any) {
    return this.schedules.remove(id, u);
  }

  @Post(':id/run-now')
  @Permissions(P('run'))
  @ApiOperation({ summary: 'Generate and send now; the regular schedule is unchanged' })
  runNow(@Param('id') id: string, @CurrentUser() u: any) {
    return this.scheduler.runNow(id, u);
  }

  @Post(':id/test-email')
  @Permissions(P('run'))
  @ApiOperation({ summary: 'Send the real report only to me, marked [Test]; the schedule is unchanged' })
  testEmail(@Param('id') id: string, @CurrentUser() u: any) {
    return this.scheduler.testEmail(id, u);
  }
}
