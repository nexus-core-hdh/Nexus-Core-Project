import { Module } from '@nestjs/common';
import { ApprovalService } from './approval.service';
import { ApprovalController } from './approval.controller';
import { ApprovalConfigurationService } from './approval-configuration.service';
import { ApprovalConfigurationController } from './approval-configuration.controller';
import { AuditModule } from '../audit/audit.module';
import { ApprovalMatrixService } from './approval-matrix.service';
import { ApprovalMatrixController } from './approval-matrix.controller';

@Module({
  imports: [AuditModule],
  controllers: [ApprovalController, ApprovalConfigurationController, ApprovalMatrixController],
  providers: [ApprovalService, ApprovalConfigurationService, ApprovalMatrixService],
  exports: [ApprovalService],
})
export class ApprovalModule {}
