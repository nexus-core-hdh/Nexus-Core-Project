import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';

import databaseConfig from './config/database.config';
import jwtConfig from './config/jwt.config';
import rabbitmqConfig from './config/rabbitmq.config';

import { PrismaModule } from './prisma/prisma.module';
import { MessagingModule } from './messaging/messaging.module';

import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';

import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { AccessModule } from './modules/access/access.module';
import { CompanyModule } from './modules/company/company.module';
import { BranchModule } from './modules/branch/branch.module';
import { FabricModule } from './modules/fabric/fabric.module';
import { CuttingModule } from './modules/cutting/cutting.module';
import { BpmModule } from './modules/bpm/bpm.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ReportsModule } from './modules/reports/reports.module';
import { WhatsappModule } from './modules/whatsapp/whatsapp.module';
import { EntitiesModule } from './modules/entities/entities.module';
import { LookupModule } from './modules/lookup/lookup.module';
import { CrmModule } from './modules/crm/crm.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { FinanceModule } from './modules/finance/finance.module';
import { PipelineModule } from './modules/pipeline/pipeline.module';
import { FilesModule } from './modules/files/files.module';
import { CommunicationModule } from './modules/communication/communication.module';
import { FeedModule } from './modules/feed/feed.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { CollabModule } from './modules/collab/collab.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { FitnessModule } from './modules/fitness/fitness.module';
import { TablesModule } from './modules/tables/tables.module';
import { LogsModule } from './modules/logs/logs.module';
import { UserSettingsModule } from './modules/user-settings/user-settings.module';
import { AppConfigModule } from './modules/config/config.module';
import { PlmModule } from './modules/plm/plm.module';
import { CostingModule } from './modules/costing/costing.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { StyleExtrasModule } from './modules/style-extras/style-extras.module';
import { MenuItemsModule } from './modules/menu-items/menu-items.module';
import { HealthModule } from './modules/health/health.module';
import { StubsModule } from './modules/stubs/stubs.module';
import { DocketManagementModule } from './modules/docket-management/docket-management.module';
import { LegacyErpModule } from './modules/legacy-erp/legacy-erp.module';
import { ApprovalModule } from './modules/approval/approval.module';
import { GeneralSettingsModule } from './modules/general-settings/general-settings.module';
import { UploadModule } from './modules/upload/upload.module';
import { AiAssistantModule } from './modules/ai-assistant/ai-assistant.module';
import { AuditModule } from './modules/audit/audit.module';
import { EmailModule } from './modules/email/email.module';
import { ReportSchedulesModule } from './modules/report-schedules/report-schedules.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, jwtConfig, rabbitmqConfig],
      envFilePath: '.env',
    }),
    // Global limit per signed-in user (or per client IP when anonymous) — see AppThrottlerGuard.
    // Auth endpoints (login, refresh, password reset) set much stricter per-route limits.
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: parseInt(process.env.THROTTLE_TTL || '60') * 1000,
        limit: parseInt(process.env.THROTTLE_LIMIT || '600'),
      },
    ]),
    PrismaModule,
    MessagingModule,

    // Core modules
    AuthModule,
    UsersModule,
    RolesModule,
    AccessModule,
    CompanyModule,
    BranchModule,

    // Legacy / industry-specific
    FabricModule,
    CuttingModule,
    BpmModule,
    NotificationsModule,
    ReportsModule,
    WhatsappModule,

    // Migrated CRM platform modules
    EntitiesModule,
    LookupModule,
    CrmModule,
    CatalogModule,
    FinanceModule,
    PipelineModule,
    FilesModule,
    CommunicationModule,
    FeedModule,
    DocumentsModule,
    CollabModule,
    ProjectsModule,
    FitnessModule,
    TablesModule,
    LogsModule,
    UserSettingsModule,
    AppConfigModule,
    PlmModule,
    CostingModule,
    DashboardModule,
    StyleExtrasModule,
    DocketManagementModule,
    MenuItemsModule,
    HealthModule,
    StubsModule,

    // Migrated SQL Server ERP schema (raw SQL via PrismaService, tables not in schema.prisma)
    LegacyErpModule,
    EmailModule,
    ReportSchedulesModule,

    // Centralized General Settings -> Approval Configuration framework
    ApprovalModule,
    GeneralSettingsModule,

    // Generic file upload (uploadApi.uploadSingle) — backs PLM Attachments/Picture Gallery
    UploadModule,
    AiAssistantModule,

    // Centralized, project-wide Audit / Log Tracking framework — extends the existing AuditLog
    // table (ApprovalModule/plm-cards.service.ts/cutting.service.ts already write to it), not a
    // second/competing history mechanism. Exports AuditService so any other module's service can
    // inject it and call record() at its own existing CRUD transaction boundary.
    AuditModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
  ],
})
export class AppModule {}
