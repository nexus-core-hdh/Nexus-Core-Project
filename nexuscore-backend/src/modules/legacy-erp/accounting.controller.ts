import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { GlBalanceService } from './gl-balance.service';
import { PartyLedgerService } from './party-ledger.service';
import { AccountingReconciliationService } from './accounting-reconciliation.service';

// Read-only accounting views, company-scoped. Reads are open to any signed-in user, the same as the
// GL Receipt and Chart of Accounts reads they summarise (no write route here).
//  - GL: trial balance, account ledger — GlBalanceService (posted vouchers only; drafts separate)
//  - Supplier / customer: balances and statement — PartyLedgerService
//  - Reconciliation — AccountingReconciliationService
@ApiTags('Legacy ERP - Accounting')
@Controller('legacy-erp/accounting')
export class AccountingController {
  constructor(
    private readonly gl: GlBalanceService,
    private readonly party: PartyLedgerService,
    private readonly reconciliation: AccountingReconciliationService,
  ) {}

  @Get('trial-balance') trialBalance(@Query('from') from?: string, @Query('to') to?: string) {
    return this.gl.trialBalance({ from, to });
  }

  @Get('account-ledger/:accountId') accountLedger(@Param('accountId', ParseIntPipe) accountId: number, @Query('from') from?: string, @Query('to') to?: string) {
    return this.gl.accountLedger(accountId, { from, to });
  }

  @Get('party-balances') async partyBalances() {
    const map = await this.party.balances();
    return { available: map !== null, rows: map ? [...map.values()] : [] };
  }

  @Get('party-statement/:currentAccountId') partyStatement(@Param('currentAccountId', ParseIntPipe) id: number, @Query('from') from?: string, @Query('to') to?: string) {
    return this.party.statement(id, from, to);
  }

  @Get('reconciliation') run(@Query('from') from?: string, @Query('to') to?: string) {
    return this.reconciliation.run({ from, to });
  }

  @Get('status') async status() {
    return { subledgerInstalled: await this.party.ready() };
  }
}
