import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiTags } from '@nestjs/swagger';
import { DocketsService } from './dockets.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

// Every route by id checks the record is the signed-in user's company's first (docket-scope.ts): a Docket by its
// branch, a Docket Item / Document through its Docket. Another company's id answers 404 like a missing one.
@ApiTags('Dockets')
@PermissionModule('dockets', 'Dockets')
@Controller()
export class DocketsController {
  constructor(private readonly svc: DocketsService) {}

  // ── Dockets ───────────────────────────────────────────────────────────────────
  @Get('dockets') listDockets(@CurrentUser() u: any, @Query() q: any) { return this.svc.listDockets(u.branchId, q, u); }
  @Post('dockets') createDocket(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createDocket(dto, u.branchId, u.id, u); }
  @Get('dockets/entity/:entityType/:entityId') getDocketByEntity(@Param('entityType') et: string, @Param('entityId') eid: string, @CurrentUser() u: any) { return this.svc.getDocketByEntity(et, eid, u); }
  @Get('dockets/:id') async getDocket(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.getDocket(id); }
  @Patch('dockets/:id/status') async updateDocketStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.updateDocketStatus(id, body.status, body.notes, u.id); }
  @Post('dockets/:id/recalculate') async recalculate(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.recalculateDocketPublic(id); }
  @Delete('dockets/:id') async deleteDocket(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.deleteDocket(id); }

  // ── Docket Items (nested under docket) ───────────────────────────────────────
  @Get('dockets/:id/items') async getDocketItems(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.getDocketItems(id); }
  @Post('dockets/:id/items') async addDocketItem(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertDocketInCompany(id, u); return this.svc.addDocketItem(id, dto, u); }

  // ── Docket Items (standalone) ─────────────────────────────────────────────────
  @Get('docket-items/:id') async getDocketItem(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.getDocketItem(id); }
  @Patch('docket-items/:id') async updateDocketItem(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.updateDocketItem(id, dto, u); }
  @Delete('docket-items/:id') async deleteDocketItem(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.deleteDocketItem(id); }
  @Get('docket-items/:id/history') async getDocketItemHistory(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.getDocketItemHistory(id); }
  @Patch('docket-items/:id/approve') async approveItem(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.approveItem(id, dto, u.id); }
  @Patch('docket-items/:id/reject') async rejectItem(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.rejectItem(id, dto, u.id); }
  @Patch('docket-items/:id/request-revision') async requestRevision(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.requestRevision(id, dto, u.id); }

  // ── Docket Documents ──────────────────────────────────────────────────────────
  @Post('docket-items/:id/documents') async uploadDocument(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.uploadDocument(id, dto, u.id); }
  @Get('docket-items/:id/documents') async getItemDocuments(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertItemInCompany(id, u); return this.svc.getItemDocuments(id); }
  @Get('docket-documents/:id') async getDocument(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.getDocument(id); }
  @Delete('docket-documents/:id') async deleteDocument(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.deleteDocument(id); }
  @Get('docket-documents/:id/download') async downloadDocument(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertDocumentInCompany(id, u); return this.svc.downloadDocument(id, u.id); }
}
