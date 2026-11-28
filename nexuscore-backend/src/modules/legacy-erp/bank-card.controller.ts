import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ListPaging, Paging } from './list-paging.util';
import { BankCardService } from './bank-card.service';

// Bank Cards / Bank Account Cards (FI_Bank / FI_BankAccount masters). Writes need the existing
// 'master-data' permissions (same as Chart of Accounts / VAT Accounts); reads are open to signed-in
// users of the company. Integration mappings are editable (confirmed / stored types only); totals are
// read-only. Not an approval screen.
@ApiTags('Legacy ERP - Bank Cards')
@PermissionModule('master-data', 'Master data')
@Controller('legacy-erp/bank-cards')
export class BankCardController {
  constructor(private readonly svc: BankCardService) {}

  @Get() list(@Query('search') search?: string, @Paging() paging?: ListPaging | null) { return this.svc.listBanks(search, paging ?? null); }
  @Get('refs/:kind') refs(@Param('kind') kind: string, @Query('search') search?: string, @Query('parentId') parentId?: string) {
    return this.svc.refs(kind, search, parentId ? Number(parentId) || undefined : undefined);
  }
  @Get('by-code/:code') byCode(@Param('code') code: string) { return this.svc.getBankByCode(code); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.getBank(id); }
  @Get(':id/forex-breakdown') forexBreakdown(@Param('id', ParseIntPipe) id: number, @Query('type') type?: string, @Query('yearBased') yearBased?: string) {
    return this.svc.forexBreakdown({ bankId: id }, { type, yearBased });
  }
  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.createBank(dto, Number(userId) || 1); }
  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.updateBank(id, dto, Number(userId) || 1); }
  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.removeBank(id, Number(userId) || 1); }
}

@ApiTags('Legacy ERP - Bank Account Cards')
@PermissionModule('master-data', 'Master data')
@Controller('legacy-erp/bank-account-cards')
export class BankAccountCardController {
  constructor(private readonly svc: BankCardService) {}

  @Get() list(@Query('search') search?: string, @Query('bankId') bankId?: string, @Paging() paging?: ListPaging | null) {
    return this.svc.listAccounts(search, bankId ? Number(bankId) || undefined : undefined, paging ?? null);
  }
  @Get('by-code/:code') byCode(@Param('code') code: string) { return this.svc.getAccountByCode(code); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.svc.getAccount(id); }
  @Get(':id/integration') integration(@Param('id', ParseIntPipe) id: number) { return this.svc.integration(id); }
  @Put(':id/integration/:typeNo') updateIntegration(@Param('id', ParseIntPipe) id: number, @Param('typeNo', ParseIntPipe) typeNo: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) {
    return this.svc.updateIntegration(id, typeNo, dto, Number(userId) || 1);
  }
  @Get(':id/totals-meta') totalsMeta(@Param('id', ParseIntPipe) id: number) { return this.svc.totalsMeta(id); }
  @Get(':id/status') status(@Param('id', ParseIntPipe) id: number, @Query('year') year?: string, @Query('forexId') forexId?: string) {
    return this.svc.status(id, { year, forexId });
  }
  // Monthly = posted General Ledger of the Integration-mapped GL account(s); its own filter metadata.
  @Get(':id/monthly-meta') monthlyMeta(@Param('id', ParseIntPipe) id: number) { return this.svc.monthlyMeta(id); }
  @Get(':id/monthly') monthly(@Param('id', ParseIntPipe) id: number, @Query('year') year?: string, @Query('forexId') forexId?: string, @Query('type') type?: string) {
    return this.svc.monthly(id, { year, forexId, type });
  }
  @Get(':id/forex-breakdown') forexBreakdown(@Param('id', ParseIntPipe) id: number, @Query('type') type?: string, @Query('yearBased') yearBased?: string) {
    return this.svc.forexBreakdown({ accountId: id }, { type, yearBased });
  }
  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.createAccount(dto, Number(userId) || 1); }
  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string) { return this.svc.updateAccount(id, dto, Number(userId) || 1); }
  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string) { return this.svc.removeAccount(id, Number(userId) || 1); }
}
