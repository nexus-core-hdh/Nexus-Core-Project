import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ListPaging, Paging } from './list-paging.util';
import { ResourceCardService } from './resource-card.service';

// Resource Cards (MA_Resource master) — list, card (General), Work Days and Attributes. Same 'master-data'
// permission module as the other legacy master cards (Bank Cards, Chart of Accounts). Static routes are
// declared before ':id' so they are never read as an id.
@ApiTags('Legacy ERP - Resource Cards')
@PermissionModule('master-data', 'Master data')
@Controller('legacy-erp/resource-cards')
export class ResourceCardController {
  constructor(private readonly svc: ResourceCardService) {}

  @Get() list(@Query('search') search?: string, @Query('type') type?: string, @Query('inUse') inUse?: string, @Paging() paging?: ListPaging | null) {
    return this.svc.list(search, paging ?? null, { type, inUse });
  }
  @Get('refs/:kind') refs(@Param('kind') kind: string, @Query('search') search?: string) { return this.svc.refs(kind, search); }
  @Get('by-code/:code') byCode(@Param('code') code: string) { return this.svc.getByCode(code); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }
  @Get(':id/attributes') attributes(@Param('id', ParseIntPipe) id: number) { return this.svc.attributes(id); }
  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.create(dto, Number(userId) || 1); }
  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.update(id, dto, Number(userId) || 1); }
  @Put(':id/work-days') workDays(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.updateWorkDays(id, dto, Number(userId) || 1); }
  @Put(':id/attributes') updateAttributes(@Param('id', ParseIntPipe) id: number, @Body() list: any[], @CurrentUser('id') userId: string) { return this.svc.updateAttributes(id, list, Number(userId) || 1); }
  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.remove(id, Number(userId) || 1); }
}
