import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { RolesService } from './roles.service';
import { RolesController, PermissionsController, PermissionSettingsController } from './roles.controller';

@Module({
  imports: [AccessModule],
  controllers: [RolesController, PermissionsController, PermissionSettingsController],
  providers: [RolesService],
  exports: [RolesService],
})
export class RolesModule {}
