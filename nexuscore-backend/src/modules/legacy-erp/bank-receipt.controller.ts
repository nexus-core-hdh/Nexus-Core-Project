import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { sendStoredFile } from '../../common/security/file-safety';
import { ListPaging, Paging } from './list-paging.util';
import { BankReceiptActor, BankReceiptService } from './bank-receipt.service';
import { BankReceiptAttachmentsService } from './bank-receipt-attachments.service';

// Bank Receipts (FI_BankReceipt / FI_BankReceiptItem / FI_BankReceiptAttachment). Writes use the
// existing 'financial-receipts' permission module — like GL Receipts, the other legacy finance
// vouchers — so no new permission rows or role grants are needed. Reads are open to any signed-in
// user of the company; the global LegacyCompanyGuard plus the service's CompanyId filters keep
// companies apart. There is no post / approve / reverse route.
@ApiTags('Legacy ERP - Bank Receipts')
@PermissionModule('financial-receipts', 'Financial receipts')
@Controller('legacy-erp/bank-receipts')
export class BankReceiptController {
  constructor(
    private readonly svc: BankReceiptService,
    private readonly attachments: BankReceiptAttachmentsService,
  ) {}

  private actor(userId: string, companyId: string): BankReceiptActor {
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

  @Get('types') types() {
    return this.svc.types();
  }

  @Get('next-receipt-no') async nextReceiptNo(@Query('receiptType', ParseIntPipe) receiptType: number) {
    return { receiptNo: await this.svc.nextReceiptNo(receiptType) };
  }

  @Get('bank-accounts') bankAccounts(@Query('search') search?: string, @Query('id') id?: string) {
    return this.svc.bankAccounts(search, id ? Number(id) || undefined : undefined);
  }

  @Get('by-receipt-no/:receiptType/:receiptNo') getByReceiptNo(@Param('receiptType', ParseIntPipe) receiptType: number, @Param('receiptNo') receiptNo: string) {
    return this.svc.getByReceiptNo(receiptType, receiptNo);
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

  // Lines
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

  @Delete(':id/items/:itemId') removeItem(@Param('id', ParseIntPipe) id: number, @Param('itemId', ParseIntPipe) itemId: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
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

  @Get(':id/attachments/:attId/content') async getAttachmentContent(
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
