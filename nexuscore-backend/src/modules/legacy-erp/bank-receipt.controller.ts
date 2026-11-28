import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { sendStoredFile } from '../../common/security/file-safety';
import { ListPaging, Paging } from './list-paging.util';
import { BankReceiptActor, BankReceiptService } from './bank-receipt.service';
import { BankReceiptAttachmentsService } from './bank-receipt-attachments.service';
import { BankReceiptPostingService } from './bank-receipt-posting.service';

// Bank Receipts (FI_BankReceipt / FI_BankReceiptItem / FI_BankReceiptAttachment). Writes use the
// existing 'financial-receipts' permission module — like GL Receipts, the other legacy finance
// vouchers — so no new permission rows or role grants are needed. Reads are open to any signed-in
// user of the company; the global LegacyCompanyGuard plus the service's CompanyId filters keep
// companies apart. Approve / Unapprove need approval:approve (as Inventory Receipts); Post / Reverse
// need the same permissions as Financial Receipt posting (bank-receipt-posting.service.ts).
@ApiTags('Legacy ERP - Bank Receipts')
@PermissionModule('financial-receipts', 'Financial receipts')
@Controller('legacy-erp/bank-receipts')
export class BankReceiptController {
  constructor(
    private readonly svc: BankReceiptService,
    private readonly attachments: BankReceiptAttachmentsService,
    private readonly posting: BankReceiptPostingService,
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

  // Approval (shared ApprovalService — General Settings › Approval Configuration)
  @Get(':id/approval-status') approvalStatus(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getApprovalStatus(id);
  }

  @Post(':id/submit-for-approval') submitForApproval(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.submitForApproval(id, userId, companyId);
  }

  @Permissions({ module: 'approval', action: 'approve' })
  @Post(':id/approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body() dto: { remarks?: string }, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.approve(id, userId, dto?.remarks, companyId);
  }

  @Permissions({ module: 'approval', action: 'approve' })
  @Post(':id/unapprove')
  unapprove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.unapprove(id, userId, companyId);
  }

  @Permissions({ module: 'approval', action: 'reject' })
  @Post(':id/reject')
  reject(@Param('id', ParseIntPipe) id: number, @Body() dto: { remarks: string }, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.reject(id, userId, dto?.remarks, companyId);
  }

  // General Ledger posting (Type 4 Bank Payment only — bank-receipt-posting.service.ts)
  /** The voucher posting would create, with every error / warning. Reads only. */
  @Get(':id/posting-preview') postingPreview(@Param('id', ParseIntPipe) id: number) {
    return this.posting.preview(id);
  }

  @Post(':id/post')
  @Permissions({ module: 'financial-receipts', action: 'update' }, { module: 'approval', action: 'approve' })
  post(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.posting.post(id, this.actor(userId, companyId));
  }

  @Post(':id/reverse')
  @Permissions({ module: 'approval', action: 'approve' }, { module: 'financial-receipts', action: 'create' })
  reverse(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.posting.reverse(id, this.actor(userId, companyId));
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
