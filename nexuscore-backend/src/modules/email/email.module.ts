import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { EmailAccountsController } from './email-accounts.controller';
import { EmailAccountsService } from './email-accounts.service';
import { EmailTransportFactory } from './email-transport';

@Module({
  imports: [AuditModule],
  controllers: [EmailAccountsController],
  providers: [EmailAccountsService, EmailTransportFactory],
  exports: [EmailAccountsService],
})
export class EmailModule {}
