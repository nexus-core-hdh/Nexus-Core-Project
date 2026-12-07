import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlmOperationsService } from './plm-operations.service';
import { PlmReportsService } from './plm-reports.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('PLM Operations')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class PlmOperationsController {
  constructor(
    private readonly svc: PlmOperationsService,
    private readonly reports: PlmReportsService,
  ) {}

  // PLM Orders
  @Get('orders') listOrders(@CurrentUser() u: any, @Query() q: any) { return this.svc.listOrders(u.branchId, q, u); }
  @Post('orders') createOrder(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createOrder(dto, u.branchId, u.id, u); }
  // By-id routes: the order / task must be the signed-in user's company's (404 like a missing one).
  @Get('orders/:id') async getOrder(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.getOrder(id, u); }
  @Put('orders/:id') async updateOrder(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.updateOrder(id, dto, u); }
  @Delete('orders/:id') async deleteOrder(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.deleteOrder(id); }
  @Patch('orders/:id/status') async updateOrderStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.updateOrderStatus(id, body.status, body.notes, u.id, u.companyId); }
  @Get('orders/:id/tasks') async getOrderTasks(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.getOrderTasks(id, u); }
  @Post('orders/:id/tasks') async createOrderTask(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOrderInCompany(id, u); return this.svc.createOrderTask(id, dto, u.branchId, u.id, u); }

  // PLM Tasks
  @Get('tasks') listTasks(@CurrentUser() u: any, @Query() q: any) { return this.svc.listTasks(u.branchId, q, u); }
  @Post('tasks') createTask(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createTask(dto, u.branchId, u.id, u); }
  @Get('tasks/my-tasks') getMyTasks(@CurrentUser() u: any) { return this.svc.getMyTasks(u.id, u.branchId); }
  @Get('tasks/overdue') getOverdueTasks(@CurrentUser() u: any) { return this.svc.getOverdueTasks(u.branchId); }
  @Get('tasks/:id') async getTask(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertTaskInCompany(id, u); return this.svc.getTask(id, u); }
  @Put('tasks/:id') async updateTask(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertTaskInCompany(id, u); return this.svc.updateTask(id, dto, u); }
  @Delete('tasks/:id') async deleteTask(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertTaskInCompany(id, u); return this.svc.deleteTask(id); }
  @Patch('tasks/:id/status') async updateTaskStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertTaskInCompany(id, u); return this.svc.updateTaskStatus(id, body.status, body.actualHrs, body.notes, u.id); }

  // Critical Path
  @Get('critical-path') listCriticalPaths(@CurrentUser() u: any, @Query() q: any) { return this.svc.listCriticalPaths(u.branchId, q, u.companyId); }
  @Post('critical-path') createCriticalPathFromBody(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createCriticalPathForCompany(dto?.styleCardId, dto, u.companyId); }
  @Get('critical-path/:id/gantt') getGantt(@Param('id') id: string, @CurrentUser() u: any) { return this.svc.getGanttData(id, u.companyId); }
  @Get('critical-path/:styleCardId') getCriticalPath(@Param('styleCardId') id: string, @CurrentUser() u: any) { return this.svc.getCriticalPath(id, u.companyId); }
  @Post('critical-path/:styleCardId') createCriticalPath(@Param('styleCardId') id: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.createCriticalPath(id, dto, u); }
  @Post('critical-path/:id/tasks') addCPTask(@Param('id') cpId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.addCriticalPathTask(cpId, dto, u.companyId); }
  @Put('critical-path/:id/tasks/:taskId') updateCPTask(@Param('id') cpId: string, @Param('taskId') tId: string, @Body() dto: any, @CurrentUser() u: any) { return this.svc.updateCriticalPathTask(cpId, tId, dto, u.companyId); }
  @Patch('critical-path/:id/tasks/:taskId/status') updateCPTaskStatus(@Param('id') cpId: string, @Param('taskId') tId: string, @Body('status') status: string, @CurrentUser() u: any) { return this.svc.updateCriticalPathTaskStatus(cpId, tId, status, u.companyId); }
  @Delete('critical-path/:id/tasks/:taskId') deleteCPTask(@Param('id') cpId: string, @Param('taskId') tId: string, @CurrentUser() u: any) { return this.svc.deleteCriticalPathTask(cpId, tId, u.companyId); }

  // Documents
  // PLM Documents belong to the company of their branch (plm-card-scope.ts): by-id routes answer 404 for another
  // company's document; a new document may only be attached to the company's own Style / Sample / Product Card or order.
  @Get('documents') listDocuments(@CurrentUser() u: any, @Query() q: any) { return this.svc.listDocuments(u.branchId, q, u); }
  @Post('documents') createDocumentDirect(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createDocument(dto, u.branchId, u.id, u); }
  @Post('documents/upload') createDocument(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createDocument(dto, u.branchId, u.id, u); }
  @Get('documents/:id') async getDocument(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.getDocument(id); }
  @Delete('documents/:id') async deleteDocument(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.deleteDocument(id); }
  @Post('documents/:id/new-version') async newDocumentVersion(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.createDocumentVersion(id, dto, u.id); }
  @Get('documents/:id/versions') async getDocumentVersions(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.getDocumentVersions(id, u); }

  // Reports
  @Get('reports/delayed-tasks') @ApiOperation({ summary: 'Delayed tasks report' }) delayedTasks(@CurrentUser() u: any, @Query() q: any) { return this.reports.delayedTasksReport(u.branchId, q); }
  @Get('reports/daily-tasks') @ApiOperation({ summary: 'Daily tasks report' }) dailyTasks(@CurrentUser() u: any, @Query() q: any) { return this.reports.dailyTasksReport(u.branchId, q); }
  @Get('reports/cancelled-tasks') cancelledTasks(@CurrentUser() u: any, @Query() q: any) { return this.reports.cancelledTasksReport(u.branchId, q); }
  @Get('reports/sample-cost') sampleCost(@CurrentUser() u: any, @Query() q: any) { return this.reports.sampleCostReport(u.branchId, q); }
  @Get('reports/sample-history') sampleHistory(@CurrentUser() u: any, @Query() q: any) { return this.reports.sampleHistoryReport(u.branchId, q); }
  @Get('reports/analyse-cubes') analyseCubes(@CurrentUser() u: any, @Query() q: any) { return this.reports.analyseCubesReport(u.branchId, q); }
}
