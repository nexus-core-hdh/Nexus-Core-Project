import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { ApiTags } from '@nestjs/swagger';
import { CostingService } from './costing.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

// Costing sheets are kept per branch (CostingSheet.branchId is required). A user account with no
// branch assigned gets a clear 400 instead of a raw Prisma validation error — never another branch's
// sheets and never a guessed default branch.
export function requireBranch(user: { branchId?: string | null } | undefined): string {
  if (user?.branchId) return user.branchId;
  throw new BadRequestException({
    message: 'Your user account has no branch assigned. Costing sheets are kept per branch — ask an administrator to assign you a branch.',
    errors: { code: 'BRANCH_REQUIRED' },
  });
}

@ApiTags('PLM Costing')
@PermissionModule('costing', 'Costing sheets')
@Controller('plm')
export class CostingController {
  constructor(private readonly svc: CostingService) {}

  @Get('costing-sheets') list(@CurrentUser() u: any, @Query() q: any) { return this.svc.list(requireBranch(u), q); }
  // Whether the current user may Lock / Unlock (screens use it to enable those actions). Declared
  // before costing-sheets/:id so "lock-permissions" is never read as an id.
  @Get('costing-sheets/lock-permissions') lockPermissions(@CurrentUser() u: any) { return this.svc.lockPermissions(u.id); }
  // Picker data (Work Order → Detail → Initial Cost): ?search= / ?id= / ?take= — see CostingService.lookup.
  @Get('costing-sheets/lookup') lookup(@CurrentUser() u: any, @Query() q: any) { return this.svc.lookup(u, q); }
  @Post('costing-sheets') create(@Body() dto: any, @CurrentUser() u: any) { return this.svc.create(dto, requireBranch(u), u.id, u.companyId, u); }
  // Every by-id route checks the sheet is the signed-in user's company's first (404 like a missing sheet).
  @Get('costing-sheets/:id') async get(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.get(id); }
  @Put('costing-sheets/:id') async update(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.update(id, dto, u); }
  @Delete('costing-sheets/:id') async remove(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.delete(id); }

  @Put('costing-sheets/:id/raw-material-lines') async upsertRawMaterialLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.upsertRawMaterialLines(id, lines); }
  @Put('costing-sheets/:id/labor-lines') async upsertLaborLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.upsertLaborLines(id, lines); }
  @Put('costing-sheets/:id/other-lines') async upsertOtherLines(@Param('id') id: string, @Body() lines: any[], @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.upsertOtherLines(id, lines); }

  // Lock / Unlock — explicit permissions (synced into the permission catalog at startup and granted
  // to the Admin role; other roles get them from the Role/Permission screen). While locked, every
  // write route above is refused by the service (409), for every user.
  @Post('costing-sheets/:id/lock')
  @Permissions({ module: 'costing', action: 'lock' })
  lock(@Param('id') id: string, @CurrentUser() u: any) { return this.svc.lock(id, u, requireBranch(u)); }

  @Post('costing-sheets/:id/unlock')
  @Permissions({ module: 'costing', action: 'unlock' })
  unlock(@Param('id') id: string, @CurrentUser() u: any) { return this.svc.unlock(id, u, requireBranch(u)); }

  @Get('costing-sheets/:id/profit-breakdown') async getProfitBreakdown(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSheetInCompany(id, u); return this.svc.getProfitBreakdown(id); }

  @Get('style-cards/:id/costing-sheets') async listForStyleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertCardInCompany('styleCard', id, u); return this.svc.listForStyleCard(id, u); }
  @Post('style-cards/:id/issue-costing-sheet') async issueForStyleCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertCardInCompany('styleCard', id, u); return this.svc.issueForStyleCard(id, dto, requireBranch(u), u.id, u.companyId, u); }

  @Get('sample-cards/:id/costing-sheets') async listForSampleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertCardInCompany('sampleCard', id, u); return this.svc.listForSampleCard(id, u); }
  @Post('sample-cards/:id/issue-costing-sheet') async issueForSampleCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertCardInCompany('sampleCard', id, u); return this.svc.issueForSampleCard(id, dto, requireBranch(u), u.id, u.companyId, u); }
}
