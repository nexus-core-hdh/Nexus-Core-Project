import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { TaskCenterService, TC_COMPANY, TC_DEPARTMENT, TC_READ } from './task-center.service';

// Production TNA → Task Center (read-only). Its own permission module, granted from Users & Access Control:
//   task-center:read        open the screen — My Tasks
//   task-center:department  Department Tasks (the department of the user's Employee Card)
//   task-center:company     Company Tasks (every task of the company)
// One route per scope, so each right is required by the guard itself (and listed in the permission catalog).
@ApiTags('Legacy ERP - Task Center')
@PermissionModule('task-center', 'Task Center (Production TNA)')
@Controller('legacy-erp/task-center')
export class TaskCenterController {
  constructor(private readonly svc: TaskCenterService) {}

  /** What the signed-in user may see and do, and the Employee Card their login is linked to. */
  @Get('access') @AllowAuthenticated()
  access(@CurrentUser('id') userId: string) { return this.svc.access(userId); }

  @Get('my') @Permissions(TC_READ)
  my(@CurrentUser('id') userId: string) { return this.svc.tasks('my', userId); }

  @Get('department') @Permissions(TC_READ, TC_DEPARTMENT)
  department(@CurrentUser('id') userId: string) { return this.svc.tasks('department', userId); }

  @Get('company') @Permissions(TC_READ, TC_COMPANY)
  company(@CurrentUser('id') userId: string) { return this.svc.tasks('company', userId); }
}
