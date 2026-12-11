import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CriticalPathChartService } from './critical-path-chart.service';
import { CriticalPathChartExportService, type ChartExportBody } from './critical-path-chart-export.service';

// PLM → Critical Path Chart → Style Card Chart. Read-only; scoped to the signed-in user's company.
@ApiTags('PLM Critical Path Chart')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class CriticalPathChartController {
  constructor(private readonly svc: CriticalPathChartService, private readonly exporter: CriticalPathChartExportService) {}

  @Get('critical-path-chart')
  chart(@CurrentUser() u: any) { return this.svc.chart(u); }

  /**
   * Excel / PDF of the chart as the screen shows it: `flowIds` = the rows left by its filters, in its sort order;
   * `processKeys` = its process columns; `today` = the user's day (for overdue). POST because the id list can be long;
   * nothing is written — so, like the GET above, open to any signed-in user of the company (AllowAuthenticated).
   */
  @Post('critical-path-chart/export') @HttpCode(200) @AllowAuthenticated()
  async export(@Body() body: ChartExportBody, @CurrentUser() u: any, @Res() res: any) {
    const { buffer, contentType, fileName } = await this.exporter.export(u, body ?? {});
    res.set({ 'Content-Type': contentType, 'Content-Length': buffer.length, 'Content-Disposition': `attachment; filename="${fileName}"`, 'Cache-Control': 'no-store' });
    res.send(buffer);
  }
}
