import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ReportsModule } from '../reports/reports.module';
import { EmailModule } from '../email/email.module';
import { ReportSchedulesController } from './report-schedules.controller';
import { ReportSchedulesService } from './report-schedules.service';
import { ReportScheduleRunner } from './report-schedule-runner.service';
import { ReportSchedulerService } from './report-scheduler.service';

@Module({
  imports: [AuditModule, ReportsModule, EmailModule],
  controllers: [ReportSchedulesController],
  providers: [ReportSchedulesService, ReportScheduleRunner, ReportSchedulerService],
})
export class ReportSchedulesModule {}
