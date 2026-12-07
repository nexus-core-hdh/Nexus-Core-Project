import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiTags } from '@nestjs/swagger';
import { DocketManagementService } from './docket-management.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

// Document Types, Docket Templates and Approval Workflows belong to the company of their branch; one without a
// branch is shared by every company — readable and usable by all, changed by none (plm-card-scope.ts). Each route by
// id checks this first: another company's record answers 404 like a missing one; a shared one refuses changes (403).
@ApiTags('Docket Setup')
@PermissionModule('dockets', 'Dockets')
@Controller('docket-setup')
export class DocketManagementController {
  constructor(private readonly svc: DocketManagementService) {}

  // Document Types
  @Get('document-types') listDocumentTypes(@CurrentUser() u: any, @Query() q: any) { return this.svc.listDocumentTypes(u.branchId, q, u); }
  @Post('document-types') createDocumentType(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createDocumentType(dto, u.branchId, u); }
  @Get('document-types/:id') async getDocumentType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('documentTypeCard', id, u, 'read'); return this.svc.getDocumentType(id); }
  @Put('document-types/:id') async updateDocumentType(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('documentTypeCard', id, u, 'write'); return this.svc.updateDocumentType(id, dto, u); }
  @Delete('document-types/:id') async deleteDocumentType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('documentTypeCard', id, u, 'write'); return this.svc.deleteDocumentType(id); }
  @Patch('document-types/:id/toggle') async toggleDocumentType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('documentTypeCard', id, u, 'write'); return this.svc.toggleDocumentType(id); }

  // Templates
  @Get('templates') listTemplates(@CurrentUser() u: any, @Query() q: any) { return this.svc.listTemplates(u.branchId, q, u); }
  @Post('templates') createTemplate(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createTemplate(dto, u.branchId, u.id, u); }
  @Get('templates/:id') async getTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'read'); return this.svc.getTemplate(id); }
  @Put('templates/:id') async updateTemplate(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.updateTemplate(id, dto, u); }
  @Delete('templates/:id') async deleteTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.deleteTemplate(id); }
  @Post('templates/:id/items') async addTemplateItem(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.addTemplateItem(id, dto, u); }
  @Put('templates/:id/items/:itemId') async updateTemplateItem(@Param('id') id: string, @Param('itemId') itemId: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.updateTemplateItem(id, itemId, dto, u); }
  @Delete('templates/:id/items/:itemId') async deleteTemplateItem(@Param('id') id: string, @Param('itemId') itemId: string, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.deleteTemplateItem(id, itemId); }
  @Post('templates/:id/duplicate') async duplicateTemplate(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'read'); return this.svc.duplicateTemplate(id, dto, u.branchId, u.id, u); }
  @Patch('templates/:id/set-default') async setDefaultTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('docketTemplate', id, u, 'write'); return this.svc.setDefaultTemplate(id, u.branchId); }

  // Approval Workflows
  @Get('approval-workflows') listWorkflows(@CurrentUser() u: any, @Query() q: any) { return this.svc.listWorkflows(u.branchId, q, u); }
  @Post('approval-workflows') createWorkflow(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createWorkflow(dto, u.branchId, u); }
  @Get('approval-workflows/:id') async getWorkflow(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('approvalWorkflow', id, u, 'read'); return this.svc.getWorkflow(id); }
  @Put('approval-workflows/:id') async updateWorkflow(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertOwned('approvalWorkflow', id, u, 'write'); return this.svc.updateWorkflow(id, dto, u); }
  @Delete('approval-workflows/:id') async deleteWorkflow(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertOwned('approvalWorkflow', id, u, 'write'); return this.svc.deleteWorkflow(id); }
}
