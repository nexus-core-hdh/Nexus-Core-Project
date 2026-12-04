import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CriticalPathChartService } from './critical-path-chart.service';

// PLM → Critical Path Chart → Style Card Chart. Read-only; scoped to the signed-in user's company.
@ApiTags('PLM Critical Path Chart')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class CriticalPathChartController {
  constructor(private readonly svc: CriticalPathChartService) {}

  @Get('critical-path-chart')
  chart(@CurrentUser() u: any) { return this.svc.chart(u); }
}
