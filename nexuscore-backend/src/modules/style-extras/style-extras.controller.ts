import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiTags } from '@nestjs/swagger';
import { StyleExtrasService } from './style-extras.service';

@ApiTags('PLM Style Extras')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class StyleExtrasController {
  constructor(private readonly svc: StyleExtrasService) {}

  // Every route first checks the card is the signed-in user's company's (plm-card-scope.ts): another
  // company's card id answers 404 like a missing card; nothing of it is read or written.
  private style(id: string, u: any) { return this.svc.assertCardInCompany('styleCard', id, u); }
  private sample(id: string, u: any) { return this.svc.assertCardInCompany('sampleCard', id, u); }

  @Get('style-cards/:id/bom-lines') async getBomLines(@Param('id') id: string, @CurrentUser() u: any) { await this.style(id, u); return this.svc.getBomLines(id); }
  @Put('style-cards/:id/bom-lines') async upsertBomLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.style(id, u); return this.svc.upsertBomLines(id, lines, u); }

  @Get('style-cards/:id/wash-care') async getWashCare(@Param('id') id: string, @CurrentUser() u: any) { await this.style(id, u); return this.svc.getWashCare(id); }
  @Put('style-cards/:id/wash-care') async upsertWashCare(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.style(id, u); return this.svc.upsertWashCare(id, dto); }

  @Get('style-cards/:id/expense-lines') async getExpenseLines(@Param('id') id: string, @CurrentUser() u: any) { await this.style(id, u); return this.svc.getExpenseLines(id); }
  @Put('style-cards/:id/expense-lines') async upsertExpenseLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.style(id, u); return this.svc.upsertExpenseLines(id, lines); }

  // Sample Card — same BOM/Wash & Care persistence, own SampleBomLine/SampleWashCare tables.
  @Get('sample-cards/:id/bom-lines') async getSampleBomLines(@Param('id') id: string, @CurrentUser() u: any) { await this.sample(id, u); return this.svc.getSampleBomLines(id); }
  @Put('sample-cards/:id/bom-lines') async upsertSampleBomLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.sample(id, u); return this.svc.upsertSampleBomLines(id, lines, u); }

  @Get('sample-cards/:id/wash-care') async getSampleWashCare(@Param('id') id: string, @CurrentUser() u: any) { await this.sample(id, u); return this.svc.getSampleWashCare(id); }
  @Put('sample-cards/:id/wash-care') async upsertSampleWashCare(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.sample(id, u); return this.svc.upsertSampleWashCare(id, dto); }
}
