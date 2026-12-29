import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RolesService } from './roles.service';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRolePermissionsDto } from './dto/update-permissions.dto';
import { AllowAuthenticated, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';

const MANAGE_ROLES = { module: 'roles', action: 'manage' };

@ApiTags('Roles')
@Controller('roles')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Permissions(MANAGE_ROLES)
  @Post()
  @ApiOperation({ summary: 'Create role' })
  create(@Body() dto: CreateRoleDto) {
    return this.rolesService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all roles' })
  findAll() {
    return this.rolesService.findAll();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get role by ID with permissions' })
  findOne(@Param('id') id: string) {
    return this.rolesService.findOne(id);
  }

  @Permissions(MANAGE_ROLES)
  @Put(':id')
  @ApiOperation({ summary: 'Update role' })
  update(@Param('id') id: string, @Body() dto: CreateRoleDto) {
    return this.rolesService.update(id, dto);
  }

  @Permissions(MANAGE_ROLES)
  @Delete(':id')
  @ApiOperation({ summary: 'Delete role' })
  remove(@Param('id') id: string) {
    return this.rolesService.remove(id);
  }

  @Get(':id/permissions')
  @ApiOperation({ summary: 'Get permissions assigned to a role' })
  getRolePermissions(@Param('id') id: string) {
    return this.rolesService.findOne(id);
  }

  @Permissions(MANAGE_ROLES)
  @Put(':id/permissions')
  @ApiOperation({ summary: 'Bulk update role permissions (toggle)' })
  updatePermissions(@Param('id') id: string, @Body() dto: UpdateRolePermissionsDto) {
    return this.rolesService.updatePermissions(id, dto);
  }
}

// Stand-alone /permission-settings controller (registered in RolesModule)
@ApiTags('Permission Settings')
@Controller('permission-settings')
export class PermissionSettingsController {
  constructor(private readonly access: AccessService) {}

  // The frontend's screen check (sidebar clicks, Module Launcher, screen search), answered from the Users & Roles
  // screen matrix (AccessService.check). Admin and users still on an unmanaged role keep seeing every screen.
  @AllowAuthenticated()
  @Get('check')
  async checkResourcePermission(@Query('resourcePath') resourcePath: string, @CurrentUser('id') userId: string) {
    const r = await this.access.check(userId, [resourcePath]);
    return { hasPermission: !!r[resourcePath] };
  }

  // Batched form of `check` — one request for the whole menu (the global rate limiter makes one request per screen fail).
  // A read, so any signed-in user may call it.
  @AllowAuthenticated()
  @Post('check-batch')
  async checkResourcePermissionsBatch(@Body('resourcePaths') resourcePaths: string[], @CurrentUser('id') userId: string) {
    return { permissions: await this.access.check(userId, Array.isArray(resourcePaths) ? resourcePaths.slice(0, 5000) : []) };
  }

  @Get('matrix')
  getMatrix() { return []; }

  @Permissions(MANAGE_ROLES)
  @Post('upsert')
  upsert(@Body() _dto: any) { return { success: true }; }

  @Get()
  list() { return []; }

  @Get('hierarchical')
  hierarchical() { return []; }

  @Permissions(MANAGE_ROLES)
  @Post('hierarchical/upsert')
  upsertHierarchical(@Body() _dto: any) { return { success: true }; }
}

// Stand-alone /permissions controller (registered in RolesModule)
@ApiTags('Permissions')
@Controller('permissions')
export class PermissionsController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  @ApiOperation({ summary: 'Get all available permissions (module:action catalog)' })
  getAll() {
    return this.rolesService.getAllPermissions();
  }
}
