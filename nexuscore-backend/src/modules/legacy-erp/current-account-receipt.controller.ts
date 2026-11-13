import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { sendStoredFile } from '../../common/security/file-safety';
import { ListPaging, Paging } from './list-paging.util';
import { CurrentAccountReceiptActor, CurrentAccountReceiptService } from './current-account-receipt.service';
import { FiReceiptAttachmentsService } from './fi-receipt-attachments.service';

// Current Account Receipts (FI_Receipt / FI_ReceiptItem / FI_ReceiptAttachment). Writes use the existing
// 'financial-receipts' permission module (same tables as the Financial Receipt screen), so no new
// permission rows are needed. Attachments reuse FiReceiptAttachmentsService (same table), with an
// added read-only check before uploads / deletes. No post / approve / reverse route.
@ApiTags('Legacy ERP - Current Account Receipts')
@PermissionModule('financial-receipts', 'Financial receipts')
@Controller('legacy-erp/current-account-receipts')
export class CurrentAccountReceiptController {
  constructor(
    private readonly svc: CurrentAccountReceiptService,
    private readonly attachments: FiReceiptAttachmentsService,
  ) {}

  private actor(userId: string, companyId: string): CurrentAccountReceiptActor {
    return { userId: Number(userId) || 1, auditUserId: userId, auditCompanyId: companyId };
  }

  @Get() list(
    @Query('search') search?: string,
    @Query('receiptType') receiptType?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Paging() paging?: ListPaging | null,
  ) {
    return this.svc.list(search, { receiptType, dateFrom, dateTo }, paging ?? null);
  }

  @Get('types') types() { return this.svc.types(); }

  @Get('next-receipt-no') async nextReceiptNo(@Query('receiptType', ParseIntPipe) receiptType: number) {
    return { receiptNo: await this.svc.nextReceiptNo(receiptType) };
  }

  @Get('payment-cards') paymentCards() { return this.svc.paymentCards(); }

  @Get('account-balance/:currentAccountId') accountBalance(@Param('currentAccountId', ParseIntPipe) id: number) {
    return this.svc.accountBalance(id);
  }

  @Get('by-receipt-no/:receiptType/:receiptNo') getByReceiptNo(@Param('receiptType', ParseIntPipe) receiptType: number, @Param('receiptNo') receiptNo: string) {
    return this.svc.getByReceiptNo(receiptType, receiptNo);
  }

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.get(id); }

  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.create(dto, this.actor(userId, companyId));
  }

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.update(id, dto, this.actor(userId, companyId));
  }

  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.remove(id, this.actor(userId, companyId));
  }

  @Get(':id/items') listItems(@Param('id', ParseIntPipe) id: number) { return this.svc.listItems(id); }

  @Post(':id/items') createItem(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.createItem(id, dto, this.actor(userId, companyId));
  }

  @Put(':id/items/:itemId') updateItem(
    @Param('id', ParseIntPipe) id: number, @Param('itemId', ParseIntPipe) itemId: number, @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string,
  ) {
    return this.svc.updateItem(id, itemId, dto, this.actor(userId, companyId));
  }

  @Delete(':id/items/:itemId') removeItem(@Param('id', ParseIntPipe) id: number, @Param('itemId', ParseIntPipe) itemId: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.removeItem(id, itemId, this.actor(userId, companyId));
  }

  @Get(':id/attachments') async listAttachments(@Param('id', ParseIntPipe) id: number, @Query('kind') kind: 'document' | 'picture') {
    await this.svc.get(id);
    return this.attachments.list(id, kind === 'picture' ? 'picture' : 'document');
  }

  @Post(':id/attachments') async uploadAttachment(@Param('id', ParseIntPipe) id: number, @Body() dto: { kind: 'document' | 'picture'; fileName: string; dataUrl: string }, @CurrentUser('id') userId: string) {
    await this.svc.assertWritable(id);
    return this.attachments.upload(id, dto, Number(userId) || 1);
  }

  @Get(':id/attachments/:attId/content') async getAttachmentContent(@Param('id', ParseIntPipe) id: number, @Param('attId', ParseIntPipe) attId: number, @Res() res: Response) {
    await this.svc.get(id);
    const { fileName, buffer } = await this.attachments.content(id, attId);
    sendStoredFile(res, { fileName, buffer });
  }

  @Delete(':id/attachments/:attId') async removeAttachment(@Param('id', ParseIntPipe) id: number, @Param('attId', ParseIntPipe) attId: number, @CurrentUser('id') userId: string) {
    await this.svc.assertWritable(id);
    return this.attachments.remove(id, attId, Number(userId) || 1);
  }
}
