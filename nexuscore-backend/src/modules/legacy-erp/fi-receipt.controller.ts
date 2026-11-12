import { ListPaging, Paging } from './list-paging.util';
import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { sendStoredFile } from '../../common/security/file-safety';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { FiReceiptService } from './fi-receipt.service';
import { FiReceiptAttachmentsService } from './fi-receipt-attachments.service';
import { FiReceiptPostingService } from './fi-receipt-posting.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Legacy ERP - Financial Receipts')
@PermissionModule('financial-receipts', 'Financial receipts')
@Controller('legacy-erp/financial-receipts')
export class FiReceiptController {
  constructor(
    private readonly svc: FiReceiptService,
    private readonly attachments: FiReceiptAttachmentsService,
    private readonly posting: FiReceiptPostingService,
  ) {}

  @Get() list(@Query('search') search?: string, @Paging() paging?: ListPaging | null) {
    return this.svc.list(search, paging ?? null);
  }

  @Get('by-receipt-no/:receiptNo') getByReceiptNo(@Param('receiptNo') receiptNo: string) {
    return this.svc.getByReceiptNo(receiptNo);
  }

  @Get('next-receipt-no') async previewNextReceiptNo() {
    return { receiptNo: await this.svc.nextReceiptNo() };
  }

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  /** Post to the GL + supplier/customer ledger (fi-receipt-posting.service.ts). Body:
   *  { counterAccountId, roles?: { [currentAccountId]: 'supplier' | 'customer' } }. */
  @Post(':id/post')
  @Permissions({ module: 'financial-receipts', action: 'update' }, { module: 'approval', action: 'approve' })
  post(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.posting.post(id, dto ?? {}, { userId: Number(userId) || 1, auditUserId: userId, auditCompanyId: companyId });
  }

  @Post(':id/reverse')
  @Permissions({ module: 'approval', action: 'approve' }, { module: 'financial-receipts', action: 'create' })
  reverse(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.posting.reverse(id, { userId: Number(userId) || 1, auditUserId: userId, auditCompanyId: companyId });
  }

  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string) {
    return this.svc.create(dto, Number(userId) || 1);
  }

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) {
    return this.svc.update(id, dto, Number(userId) || 1);
  }

  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) {
    return this.svc.remove(id, Number(userId) || 1);
  }

  // Detail lines (the grid)
  @Get(':id/items') listItems(@Param('id', ParseIntPipe) id: number) {
    return this.svc.listItems(id);
  }

  @Post(':id/items') createItem(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) {
    return this.svc.createItem(id, dto, Number(userId) || 1);
  }

  @Put(':id/items/:itemId') updateItem(
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string,
  ) {
    return this.svc.updateItem(itemId, dto, Number(userId) || 1, id);
  }

  @Delete(':id/items/:itemId') removeItem(@Param('id', ParseIntPipe) id: number, @Param('itemId', ParseIntPipe) itemId: number, @CurrentUser('id') userId: string) {
    return this.svc.removeItem(itemId, Number(userId) || 1, id);
  }

  // Attachments
  @Get(':id/attachments') listAttachments(@Param('id', ParseIntPipe) id: number, @Query('kind') kind: 'document' | 'picture') {
    return this.attachments.list(id, kind);
  }

  @Post(':id/attachments') uploadAttachment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { kind: 'document' | 'picture'; fileName: string; dataUrl: string },
    @CurrentUser('id') userId: string,
  ) {
    return this.attachments.upload(id, dto, Number(userId) || 1);
  }

  @Get(':id/attachments/:attId/content') async getAttachmentContent(
    @Param('id', ParseIntPipe) id: number,
    @Param('attId', ParseIntPipe) attId: number,
    @Res() res: Response,
  ) {
    const { fileName, buffer } = await this.attachments.content(id, attId);
    sendStoredFile(res, { fileName, buffer });
  }

  @Delete(':id/attachments/:attId') removeAttachment(
    @Param('id', ParseIntPipe) id: number,
    @Param('attId', ParseIntPipe) attId: number,
    @CurrentUser('id') userId: string,
  ) {
    return this.attachments.remove(id, attId, Number(userId) || 1);
  }
}
