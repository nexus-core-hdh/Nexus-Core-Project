import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlmDefinitionsService } from './plm-definitions.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('PLM Definitions')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class PlmDefinitionsController {
  constructor(private readonly svc: PlmDefinitionsService) {}

  // Style Sample Types
  @Get('style-sample-types') listSampleTypes() { return this.svc.listSampleTypes(); }
  @Post('style-sample-types') createSampleType(@Body() dto: any) { return this.svc.createSampleType(dto); }
  @Get('style-sample-types/:id') getSampleType(@Param('id') id: string) { return this.svc.getSampleType(id); }
  @Put('style-sample-types/:id') updateSampleType(@Param('id') id: string, @Body() dto: any) { return this.svc.updateSampleType(id, dto); }
  @Delete('style-sample-types/:id') deleteSampleType(@Param('id') id: string) { return this.svc.deleteSampleType(id); }

  // Design Detail Types
  @Get('design-detail-types') listDesignDetailTypes() { return this.svc.listDesignDetailTypes(); }
  @Post('design-detail-types') createDesignDetailType(@Body() dto: any) { return this.svc.createDesignDetailType(dto); }
  @Get('design-detail-types/:id') getDesignDetailType(@Param('id') id: string) { return this.svc.getDesignDetailType(id); }
  @Put('design-detail-types/:id') updateDesignDetailType(@Param('id') id: string, @Body() dto: any) { return this.svc.updateDesignDetailType(id, dto); }
  @Delete('design-detail-types/:id') deleteDesignDetailType(@Param('id') id: string) { return this.svc.deleteDesignDetailType(id); }

  // Measurement Definitions
  @Get('measurement-definitions') listMeasurementDefs() { return this.svc.listMeasurementDefs(); }
  @Post('measurement-definitions') createMeasurementDef(@Body() dto: any) { return this.svc.createMeasurementDef(dto); }
  @Get('measurement-definitions/:id') getMeasurementDef(@Param('id') id: string) { return this.svc.getMeasurementDef(id); }
  @Put('measurement-definitions/:id') updateMeasurementDef(@Param('id') id: string, @Body() dto: any) { return this.svc.updateMeasurementDef(id, dto); }
  @Delete('measurement-definitions/:id') deleteMeasurementDef(@Param('id') id: string) { return this.svc.deleteMeasurementDef(id); }

  // Branch-owned masters (Measurement Charts … Route Cards): every route checks the company first —
  // plm-definitions.service.ts assertMasterInCompany / masterListScope / masterCreateData / masterUpdateData.
  // Another company's record answers 404 like a missing one; a branch asked for must be the company's (403);
  // a shared (unbranched) Measurement Chart is readable and linkable by every company, changeable by none.
  // Measurement Charts
  @Get('measurement-charts') async listMeasurementCharts(@CurrentUser() u: any, @Query('branchId') branchId?: string) { return this.svc.listMeasurementCharts(branchId || u.branchId, await this.svc.masterListScope('measurementChart', u, branchId)); }
  @Post('measurement-charts') async createMeasurementChart(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createMeasurementChart(await this.svc.masterCreateData('measurementChart', dto, u)); }
  @Get('measurement-charts/:id') async getMeasurementChart(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('measurementChart', id, u, 'read'); return this.svc.getMeasurementChart(id); }
  @Put('measurement-charts/:id') async updateMeasurementChart(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('measurementChart', id, u, 'write'); return this.svc.updateMeasurementChart(id, await this.svc.masterUpdateData('measurementChart', id, dto, u)); }
  @Delete('measurement-charts/:id') async deleteMeasurementChart(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('measurementChart', id, u, 'write'); return this.svc.deleteMeasurementChart(id); }
  @Put('measurement-charts/:id/lines') async upsertChartLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertMasterInCompany('measurementChart', id, u, 'write'); return this.svc.upsertChartLines(id, lines); }

  // Departments
  @Get('department-cards') async listDepartments(@CurrentUser() u: any, @Query('branchId') b?: string) { return this.svc.listDepartments(b || u.branchId, await this.svc.masterListScope('departmentCard', u, b)); }
  @Post('department-cards') async createDepartment(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createDepartment(await this.svc.masterCreateData('departmentCard', dto, u)); }
  @Get('department-cards/:id') async getDepartment(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('departmentCard', id, u, 'read'); return this.svc.getDepartment(id, u); }
  @Put('department-cards/:id') async updateDepartment(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('departmentCard', id, u, 'write'); return this.svc.updateDepartment(id, await this.svc.masterUpdateData('departmentCard', id, dto, u)); }
  @Delete('department-cards/:id') async deleteDepartment(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('departmentCard', id, u, 'write'); return this.svc.deleteDepartment(id); }
  @Get('department-cards/:id/employees') async getDeptEmployees(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('departmentCard', id, u, 'read'); return this.svc.getDepartmentEmployees(id, u); }

  // Process Cards
  @Get('process-cards') listProcessCards(@Query('departmentId') d?: string) { return this.svc.listProcessCards(d); }
  @Post('process-cards') createProcessCard(@Body() dto: any) { return this.svc.createProcessCard(dto); }
  @Get('process-cards/:id') getProcessCard(@Param('id') id: string) { return this.svc.getProcessCard(id); }
  @Put('process-cards/:id') updateProcessCard(@Param('id') id: string, @Body() dto: any) { return this.svc.updateProcessCard(id, dto); }
  @Delete('process-cards/:id') deleteProcessCard(@Param('id') id: string) { return this.svc.deleteProcessCard(id); }

  // Employee Cards
  @Get('employee-cards') async listEmployees(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('departmentId') d?: string) { return this.svc.listEmployees(b || u.branchId, d, await this.svc.masterListScope('employeeCard', u, b)); }
  @Post('employee-cards') async createEmployee(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createEmployee(await this.svc.masterCreateData('employeeCard', dto, u)); }
  // Login User picker (Task Center): the company's logins — only for those who may edit Employee Cards.
  @Get('employee-cards/login-users') @Permissions({ module: 'plm', action: 'update' }) loginUsers(@CurrentUser() u: any) { return this.svc.loginUsers(u); }
  @Get('employee-cards/:id') async getEmployee(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('employeeCard', id, u, 'read'); return this.svc.getEmployee(id); }
  @Put('employee-cards/:id') async updateEmployee(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('employeeCard', id, u, 'write'); return this.svc.updateEmployee(id, await this.svc.masterUpdateData('employeeCard', id, dto, u)); }
  @Delete('employee-cards/:id') async deleteEmployee(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('employeeCard', id, u, 'write'); return this.svc.deleteEmployee(id); }

  // Resource Cards
  @Get('resource-cards') async listResources(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('type') t?: string) { return this.svc.listResources(b || u.branchId, t, await this.svc.masterListScope('resourceCard', u, b)); }
  @Post('resource-cards') async createResource(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createResource(await this.svc.masterCreateData('resourceCard', dto, u)); }
  @Get('resource-cards/:id') async getResource(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('resourceCard', id, u, 'read'); return this.svc.getResource(id); }
  @Put('resource-cards/:id') async updateResource(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('resourceCard', id, u, 'write'); return this.svc.updateResource(id, await this.svc.masterUpdateData('resourceCard', id, dto, u)); }
  @Delete('resource-cards/:id') async deleteResource(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('resourceCard', id, u, 'write'); return this.svc.deleteResource(id); }

  // Study Templates
  @Get('study-templates') listStudyTemplates(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('styleCardId') s?: string, @Query('sampleCardId') sm?: string) { return this.svc.listStudyTemplates(b || u.branchId, s, sm, u); }
  @Post('study-templates') @ApiOperation({ summary: 'Create study template' }) createStudyTemplate(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createStudyTemplate(dto, u.id, u); }
  @Get('study-templates/:id') async getStudyTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStudyTemplateInCompany(id, u); return this.svc.getStudyTemplate(id); }
  @Put('study-templates/:id') async updateStudyTemplate(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertStudyTemplateInCompany(id, u); return this.svc.updateStudyTemplate(id, dto, u); }
  @Delete('study-templates/:id') async deleteStudyTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStudyTemplateInCompany(id, u); return this.svc.deleteStudyTemplate(id); }
  @Put('study-templates/:id/lines') async upsertTemplateLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertStudyTemplateInCompany(id, u); return this.svc.upsertStudyTemplateLines(id, lines); }
  @Delete('study-templates/:id/lines/:lineId') async deleteTemplateLine(@Param('id') id: string, @Param('lineId') lineId: string, @CurrentUser() u: any) { await this.svc.assertStudyTemplateInCompany(id, u); return this.svc.deleteStudyTemplateLine(id, lineId); }

  // Activity Type Cards
  @Get('activity-type-cards') async listActivityTypes(@CurrentUser() u: any, @Query('branchId') b?: string) { return this.svc.listActivityTypes(b || u.branchId, await this.svc.masterListScope('activityTypeCard', u, b)); }
  @Post('activity-type-cards') async createActivityType(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createActivityType(await this.svc.masterCreateData('activityTypeCard', dto, u)); }
  @Get('activity-type-cards/:id') async getActivityType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('activityTypeCard', id, u, 'read'); return this.svc.getActivityType(id); }
  @Put('activity-type-cards/:id') async updateActivityType(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('activityTypeCard', id, u, 'write'); return this.svc.updateActivityType(id, await this.svc.masterUpdateData('activityTypeCard', id, dto, u)); }
  @Delete('activity-type-cards/:id') async deleteActivityType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('activityTypeCard', id, u, 'write'); return this.svc.deleteActivityType(id); }

  // Color Cards
  @Get('color-cards') async listColors(@CurrentUser() u: any, @Query('branchId') b?: string) { return this.svc.listColors(b || u.branchId, await this.svc.masterListScope('colorCard', u, b)); }
  @Post('color-cards') async createColor(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createColor(await this.svc.masterCreateData('colorCard', dto, u)); }
  @Get('color-cards/:id') async getColor(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('colorCard', id, u, 'read'); return this.svc.getColor(id); }
  @Put('color-cards/:id') async updateColor(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('colorCard', id, u, 'write'); return this.svc.updateColor(id, await this.svc.masterUpdateData('colorCard', id, dto, u)); }
  @Delete('color-cards/:id') async deleteColor(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('colorCard', id, u, 'write'); return this.svc.deleteColor(id); }

  // Brand Cards
  @Get('brand-cards') async listBrands(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('search') search?: string) { return this.svc.listBrands(b || u.branchId, search, await this.svc.masterListScope('brandCard', u, b)); }
  @Post('brand-cards') async createBrand(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createBrand(await this.svc.masterCreateData('brandCard', dto, u)); }
  @Get('brand-cards/:id') async getBrand(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('brandCard', id, u, 'read'); return this.svc.getBrand(id); }
  @Put('brand-cards/:id') async updateBrand(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('brandCard', id, u, 'write'); return this.svc.updateBrand(id, await this.svc.masterUpdateData('brandCard', id, dto, u)); }
  @Delete('brand-cards/:id') async deleteBrand(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('brandCard', id, u, 'write'); return this.svc.deleteBrand(id); }

  // Season Cards
  @Get('season-cards') async listSeasons(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('search') search?: string) { return this.svc.listSeasons(b || u.branchId, search, await this.svc.masterListScope('seasonCard', u, b)); }
  @Post('season-cards') async createSeason(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createSeason(await this.svc.masterCreateData('seasonCard', dto, u)); }
  @Get('season-cards/:id') async getSeason(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('seasonCard', id, u, 'read'); return this.svc.getSeason(id); }
  @Put('season-cards/:id') async updateSeason(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('seasonCard', id, u, 'write'); return this.svc.updateSeason(id, await this.svc.masterUpdateData('seasonCard', id, dto, u)); }
  @Delete('season-cards/:id') async deleteSeason(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('seasonCard', id, u, 'write'); return this.svc.deleteSeason(id); }

  // Gender Cards
  @Get('gender-cards') async listGenders(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('search') search?: string) { return this.svc.listGenders(b || u.branchId, search, await this.svc.masterListScope('genderCard', u, b)); }
  @Post('gender-cards') async createGender(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createGender(await this.svc.masterCreateData('genderCard', dto, u)); }
  @Get('gender-cards/:id') async getGender(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('genderCard', id, u, 'read'); return this.svc.getGender(id); }
  @Put('gender-cards/:id') async updateGender(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('genderCard', id, u, 'write'); return this.svc.updateGender(id, await this.svc.masterUpdateData('genderCard', id, dto, u)); }
  @Delete('gender-cards/:id') async deleteGender(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('genderCard', id, u, 'write'); return this.svc.deleteGender(id); }

  // Size Cards
  @Get('size-cards') async listSizes(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('search') search?: string) { return this.svc.listSizes(b || u.branchId, search, await this.svc.masterListScope('sizeCard', u, b)); }
  @Post('size-cards') async createSize(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createSize(await this.svc.masterCreateData('sizeCard', dto, u)); }
  @Get('size-cards/:id') async getSize(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sizeCard', id, u, 'read'); return this.svc.getSize(id); }
  @Put('size-cards/:id') async updateSize(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sizeCard', id, u, 'write'); return this.svc.updateSize(id, await this.svc.masterUpdateData('sizeCard', id, dto, u)); }
  @Delete('size-cards/:id') async deleteSize(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sizeCard', id, u, 'write'); return this.svc.deleteSize(id); }

  // Company Cards
  @Get('company-cards') listCompanyCards() { return this.svc.listCompanyCards(); }
  @Post('company-cards') createCompanyCard(@Body() dto: any) { return this.svc.createCompanyCard(dto); }
  @Get('company-cards/:id') getCompanyCard(@Param('id') id: string) { return this.svc.getCompanyCard(id); }
  @Put('company-cards/:id') updateCompanyCard(@Param('id') id: string, @Body() dto: any) { return this.svc.updateCompanyCard(id, dto); }
  @Delete('company-cards/:id') deleteCompanyCard(@Param('id') id: string) { return this.svc.deleteCompanyCard(id); }

  // Sample Task Types
  @Get('sample-task-types') async listSampleTaskTypes(@CurrentUser() u: any, @Query('branchId') b?: string) { return this.svc.listSampleTaskTypes(b || u.branchId, await this.svc.masterListScope('sampleTaskType', u, b)); }
  @Post('sample-task-types') async createSampleTaskType(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createSampleTaskType(await this.svc.masterCreateData('sampleTaskType', dto, u)); }
  @Get('sample-task-types/:id') async getSampleTaskType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sampleTaskType', id, u, 'read'); return this.svc.getSampleTaskType(id); }
  @Put('sample-task-types/:id') async updateSampleTaskType(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sampleTaskType', id, u, 'write'); return this.svc.updateSampleTaskType(id, await this.svc.masterUpdateData('sampleTaskType', id, dto, u)); }
  @Delete('sample-task-types/:id') async deleteSampleTaskType(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('sampleTaskType', id, u, 'write'); return this.svc.deleteSampleTaskType(id); }

  // Route Cards
  @Get('route-cards') async listRouteCards(@CurrentUser() u: any, @Query('branchId') b?: string) { return this.svc.listRouteCards(b || u.branchId, await this.svc.masterListScope('routeCard', u, b)); }
  @Post('route-cards') async createRouteCard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createRouteCard(await this.svc.masterCreateData('routeCard', dto, u)); }
  @Get('route-cards/:id') async getRouteCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'read'); return this.svc.getRouteCard(id); }
  @Put('route-cards/:id') async updateRouteCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'write'); return this.svc.updateRouteCard(id, await this.svc.masterUpdateData('routeCard', id, dto, u)); }
  @Delete('route-cards/:id') async deleteRouteCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'write'); return this.svc.deleteRouteCard(id); }
  @Post('route-cards/:id/lines') async addRouteCardLine(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'write'); return this.svc.addRouteCardLine(id, dto); }
  @Put('route-cards/:id/lines/:lineId') async updateRouteCardLine(@Param('id') id: string, @Param('lineId') lineId: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'write'); return this.svc.updateRouteCardLine(lineId, dto, id); }
  @Delete('route-cards/:id/lines/:lineId') async deleteRouteCardLine(@Param('id') id: string, @Param('lineId') lineId: string, @CurrentUser() u: any) { await this.svc.assertMasterInCompany('routeCard', id, u, 'write'); return this.svc.deleteRouteCardLine(lineId, id); }

  // PLM Templates
  // PLM Templates are scoped to the signed-in user's company (PlmDefinitionsService.templateCompanyScope):
  // the list, and every by-id route below checks the template is the company's first (404 otherwise).
  @Get('templates') listTemplates(@CurrentUser() u: any, @Query('branchId') b?: string, @Query('type') t?: string) { return this.svc.listTemplates(u, b, t); }
  @Post('templates') createTemplate(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createTemplate(dto, u.id, u.branchId); }
  // Whether this database can keep a Process on a template line (staged migration — plm-template-line-process.ts).
  @Get('templates/line-process-status') templateLineProcessStatus() { return this.svc.templateLineProcessStatus(); }
  @Get('templates/resource-link-status') templateResourceLinkStatus() { return this.svc.templateResourceLinkStatus(); }
  @Get('templates/:id') async getTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.getTemplate(id); }
  @Put('templates/:id') async updateTemplate(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.updateTemplate(id, dto); }
  @Delete('templates/:id') async deleteTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.deleteTemplate(id); }
  @Post('templates/:id/duplicate') async duplicateTemplate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.duplicateTemplate(id, u.id); }
  @Put('templates/:id/lines') async upsertTemplateDetailLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.upsertTemplateLines(id, lines); }
  @Delete('templates/:id/lines/:lineId') async deleteTemplateDetailLine(@Param('id') id: string, @Param('lineId') lineId: string, @CurrentUser() u: any) { await this.svc.assertTemplateInCompany(id, u); return this.svc.deleteTemplateLine(id, lineId); }
}
