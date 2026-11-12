import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { sendStoredFile } from '../../common/security/file-safety';
import { ListPaging, Paging } from './list-paging.util';
import { GlReceiptActor, GlReceiptService } from './gl-receipt.service';
import { GlReceiptAttachmentsService } from './gl-receipt-attachments.service';

// GL Receipts (GL_Receipt / GL_ReceiptItem / GL_ReceiptAttachment). Writes use the existing
// 'financial-receipts' permission module — the same one as the other legacy finance voucher
// (Financial Receipts) — so no new permission rows or role grants are needed. Reads are open to
// any signed-in user of the company, like every other legacy-erp screen; the global
// LegacyCompanyGuard plus the service's own CompanyId filters keep companies apart.
@ApiTags('Legacy ERP - GL Receipts')
@PermissionModule('financial-receipts', 'Financial receipts')
@Controller('legacy-erp/gl-receipts')
export class GlReceiptController {
  constructor(
    private readonly svc: GlReceiptService,
    private readonly attachments: GlReceiptAttachmentsService,
  ) {}

  private actor(userId: string, companyId: string): GlReceiptActor {
    return { userId: Number(userId) || 1, auditUserId: userId, auditCompanyId: companyId };
  }

  @Get() list(@Query('search') search?: string, @Paging() paging?: ListPaging | null) {
    return this.svc.list(search, paging ?? null);
  }

  @Get('next-receipt-no') async nextReceiptNo() {
    return { receiptNo: await this.svc.nextReceiptNo() };
  }

  @Get('by-receipt-no/:receiptNo') getByReceiptNo(@Param('receiptNo') receiptNo: string) {
    return this.svc.getByReceiptNo(receiptNo);
  }

  @Get('account-balance/:accountId') accountBalance(@Param('accountId', ParseIntPipe) accountId: number) {
    return this.svc.accountBalance(accountId);
  }

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.create(dto, this.actor(userId, companyId));
  }

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.update(id, dto, this.actor(userId, companyId));
  }

  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.remove(id, this.actor(userId, companyId));
  }

  /** Post a draft voucher (validated, then locked; party lines enter the supplier/customer ledger).
   *  Needs financial-receipts:update (it changes the voucher) AND approval:approve (it makes it final
   *  — the same permission that finalises other documents). */
  @Post(':id/post')
  @Permissions({ module: 'financial-receipts', action: 'update' }, { module: 'approval', action: 'approve' })
  post(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.post(id, this.actor(userId, companyId));
  }

  /** Reverse a posted manual voucher (a new posted voucher with sides swapped). Same permissions as
   *  reversing an invoice JV: approval:approve AND financial-receipts:create. */
  @Post(':id/reverse')
  @Permissions({ module: 'approval', action: 'approve' }, { module: 'financial-receipts', action: 'create' })
  reverse(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.reverse(id, this.actor(userId, companyId));
  }

  /** Party of a draft line ({ currentAccountId, role } or { currentAccountId: null } to clear). */
  @Put(':id/items/:itemId/party')
  setItemParty(@Param('id', ParseIntPipe) id: number, @Param('itemId', ParseIntPipe) itemId: number, @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.setItemParty(id, itemId, dto ?? {}, this.actor(userId, companyId));
  }

  // Detail lines
  @Get(':id/items') listItems(@Param('id', ParseIntPipe) id: number) {
    return this.svc.listItems(id);
  }

  @Post(':id/items') createItem(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.createItem(id, dto, this.actor(userId, companyId));
  }

  @Put(':id/items/:itemId') updateItem(
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string,
    @CurrentUser('companyId') companyId: string,
  ) {
    return this.svc.updateItem(id, itemId, dto, this.actor(userId, companyId));
  }

  @Delete(':id/items/:itemId') removeItem(
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @CurrentUser('id') userId: string,
    @CurrentUser('companyId') companyId: string,
  ) {
    return this.svc.removeItem(id, itemId, this.actor(userId, companyId));
  }

  // Attachments
  @Get(':id/attachments') listAttachments(@Param('id', ParseIntPipe) id: number, @Query('kind') kind: 'document' | 'picture') {
    return this.attachments.list(id, kind === 'picture' ? 'picture' : 'document');
  }

  @Post(':id/attachments') uploadAttachment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { kind: 'document' | 'picture'; fileName: string; dataUrl: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.attachments.upload(id, dto, Number(userId) || 1);
  }

  @Get(':id/attachments/:attId/content') async attachmentContent(
    @Param('id', ParseIntPipe) id: number,
    @Param('attId', ParseIntPipe) attId: number,
    @Res() res: Response,
  ) {
    const { fileName, buffer } = await this.attachments.content(id, attId);
    sendStoredFile(res, { fileName, buffer });
  }

  @Delete(':id/attachments/:attId') removeAttachment(@Param('id', ParseIntPipe) id: number, @Param('attId', ParseIntPipe) attId: number, @CurrentUser('id') userId: string) {
    return this.attachments.remove(id, attId, Number(userId) || 1);
  }
}
