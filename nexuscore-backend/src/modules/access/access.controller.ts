import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from './access.service';

// Users & Roles is managed with the existing roles permissions (the system role holds both).
const READ = { module: 'roles', action: 'read' };
const MANAGE = { module: 'roles', action: 'manage' };

@ApiTags('Access (Users & Roles)')
@Controller('access')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  /** The signed-in user's screens (menu, page guard, buttons). */
  @Get('me') @AllowAuthenticated()
  me(@CurrentUser('id') userId: string) { return this.access.me(userId); }

  @Get('catalog') @Permissions(READ)
  catalog() { return this.access.catalog(); }

  @Post('catalog/sync') @Permissions(MANAGE)
  sync(@Body() body: any, @CurrentUser() user: any) { return this.access.syncCatalog(body, user); }

  @Get('coverage') @Permissions(READ)
  coverage() { return this.access.coverage(); }

  @Get('roles') @Permissions(READ)
  roles() { return this.access.roles(); }

  @Post('roles') @Permissions(MANAGE)
  createRole(@Body() body: any, @CurrentUser() user: any) { return this.access.createRole(body, user); }

  @Put('roles/:id') @Permissions(MANAGE)
  updateRole(@Param('id') id: string, @Body() body: any, @CurrentUser() user: any) { return this.access.updateRole(id, body, user); }

  @Delete('roles/:id') @Permissions(MANAGE)
  deleteRole(@Param('id') id: string, @CurrentUser() user: any) { return this.access.deleteRole(id, user); }

  @Get('roles/:id/matrix') @Permissions(READ)
  matrix(@Param('id') id: string) { return this.access.roleMatrix(id); }

  @Put('roles/:id/matrix') @Permissions(MANAGE)
  saveMatrix(@Param('id') id: string, @Body() body: any, @CurrentUser() user: any) { return this.access.saveRoleMatrix(id, body, user); }

  @Get('users') @Permissions(READ)
  users(@CurrentUser() user: any) { return this.access.users(user); }

  @Put('users/:id/roles') @Permissions(MANAGE)
  setRoles(@Param('id') id: string, @Body() body: any, @CurrentUser() user: any) { return this.access.setUserRoles(id, body, user); }

  @Get('users/:id/overrides') @Permissions(READ)
  overrides(@Param('id') id: string, @CurrentUser() user: any) { return this.access.userOverrides(id, user); }

  @Put('users/:id/overrides') @Permissions(MANAGE)
  saveOverrides(@Param('id') id: string, @Body() body: any, @CurrentUser() user: any) { return this.access.saveUserOverrides(id, body, user); }

  @Get('users/:id/effective') @Permissions(READ)
  effective(@Param('id') id: string, @CurrentUser() user: any) { return this.access.effective(id, user); }
}
