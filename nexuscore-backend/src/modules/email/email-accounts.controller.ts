import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AllowAuthenticated, PermissionModule, Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessInput, EmailAccountInput, EmailAccountsService } from './email-accounts.service';

// Communication → Email Accounts. Rights are per mailbox (EmailAccountAccess) plus email-accounts:view / create /
// update (mailbox administrator) / delete — checked in EmailAccountsService for every route, because a mailbox right
// cannot be expressed by a route decorator. Connect / make default / disconnect also require their permission at
// the route. email-accounts:view is seeded into the permission catalog in main.ts (no route needs it on its own).
@ApiTags('Email Accounts')
@PermissionModule('email-accounts', 'Email Accounts')
@Controller('email-accounts')
export class EmailAccountsController {
  constructor(private readonly accounts: EmailAccountsService) {}

  @Get()
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Email accounts the user can see (never credentials), with the user\'s rights on each' })
  list(@CurrentUser() u: any, @Query('includeDisconnected') inc?: string) {
    return this.accounts.list(u, { includeDisconnected: inc === 'true' });
  }

  @Get('senders')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Connected accounts the user may send from' })
  senders(@CurrentUser() u: any) {
    return this.accounts.senders(u);
  }

  @Get(':id')
  @AllowAuthenticated()
  get(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.get(id, u);
  }

  @Post()
  @Permissions({ module: 'email-accounts', action: 'create' })
  @ApiOperation({ summary: 'Connect an SMTP account (needs email-accounts:create); the password is stored encrypted' })
  create(@Body() dto: EmailAccountInput, @CurrentUser() u: any) {
    return this.accounts.create(dto, u);
  }

  @Patch(':id')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Edit an account (mailbox manager); a new password replaces the stored one' })
  update(@Param('id') id: string, @Body() dto: EmailAccountInput, @CurrentUser() u: any) {
    return this.accounts.update(id, dto, u);
  }

  @Post(':id/test')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Sign in to the mail server (no message is sent) and record the result' })
  test(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.test(id, u);
  }

  @Get(':id/certificate')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'The TLS certificate the mail server presents now (no sign-in, nothing sent); mailbox managers' })
  certificate(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.inspectCertificate(id, u);
  }

  @Post(':id/certificate/trust')
  @Permissions({ module: 'email-accounts', action: 'update' })
  @ApiOperation({ summary: 'Trust exactly this server certificate (SHA-256 the administrator reviewed) for this mailbox' })
  trustCertificate(@Param('id') id: string, @Body() body: { sha256: string; sameServer?: boolean }, @CurrentUser() u: any) {
    return this.accounts.trustCertificate(id, body?.sha256, u, { sameServer: body?.sameServer === true });
  }

  @Delete(':id/certificate/trust')
  @Permissions({ module: 'email-accounts', action: 'update' })
  @ApiOperation({ summary: 'Forget the trusted certificate of this mailbox' })
  untrustCertificate(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.untrustCertificate(id, u);
  }

  @Post(':id/default')
  @Permissions({ module: 'email-accounts', action: 'update' })
  @ApiOperation({ summary: 'Make this the company\'s default sending account (mailbox administrator)' })
  setDefault(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.setDefault(id, u);
  }

  @Delete(':id')
  @Permissions({ module: 'email-accounts', action: 'delete' })
  @ApiOperation({ summary: 'Disconnect: wipes the credential, keeps the history (needs email-accounts:delete)' })
  disconnect(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.disconnect(id, u);
  }

  @Get(':id/access')
  @AllowAuthenticated()
  listAccess(@Param('id') id: string, @CurrentUser() u: any) {
    return this.accounts.listAccess(id, u);
  }

  @Put(':id/access')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Grant / change one user\'s or role\'s rights on this mailbox' })
  setAccess(@Param('id') id: string, @Body() dto: AccessInput, @CurrentUser() u: any) {
    return this.accounts.setAccess(id, dto, u);
  }

  @Delete(':id/access/:accessId')
  @AllowAuthenticated()
  removeAccess(@Param('id') id: string, @Param('accessId') accessId: string, @CurrentUser() u: any) {
    return this.accounts.removeAccess(id, accessId, u);
  }
}
