import { Module } from '@nestjs/common';
import { PlmDefinitionsService } from './plm-definitions.service';
import { PlmCardsService } from './plm-cards.service';
import { PlmOperationsService } from './plm-operations.service';
import { PlmReportsService } from './plm-reports.service';
import { PlmDefinitionsController } from './plm-definitions.controller';
import { PlmCardsController } from './plm-cards.controller';
import { PlmOperationsController } from './plm-operations.controller';
import { SampleFlowController } from './sample-flow.controller';
import { SampleFlowService } from './sample-flow.service';
import { SampleProductionController } from './sample-production.controller';
import { SampleProductionService } from './sample-production.service';
import { SampleProductionExportService } from './sample-production-export.service';
import { CriticalPathChartController } from './critical-path-chart.controller';
import { CriticalPathChartService } from './critical-path-chart.service';
import { CriticalPathChartExportService } from './critical-path-chart-export.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { DeleteDependencyService } from '../legacy-erp/delete-dependency.service';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [AuditModule],
  controllers: [PlmDefinitionsController, PlmCardsController, PlmOperationsController, SampleFlowController, SampleProductionController, CriticalPathChartController],
  providers: [PlmDefinitionsService, PlmCardsService, PlmOperationsService, PlmReportsService, DeleteDependencyService, SampleFlowService, SampleProductionService, SampleProductionExportService, CriticalPathChartService, CriticalPathChartExportService, CompanyCalendarService],
  exports: [PlmCardsService, PlmOperationsService],
})
export class PlmModule {}
