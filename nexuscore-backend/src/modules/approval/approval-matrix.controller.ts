import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApprovalMatrixService } from './approval-matrix.service';

// Managed from Users & Access Control, with the same roles permissions as the rest of that screen.
@ApiTags('Approval Matrix')
@Controller('approval-matrix')
export class ApprovalMatrixController {
  constructor(private readonly svc: ApprovalMatrixService) {}

  @Get() @Permissions({ module: 'roles', action: 'read' })
  list() { return this.svc.list(); }

  /** screenKey travels in the body: it contains "/" and its own "?receiptType=…". */
  @Put() @Permissions({ module: 'roles', action: 'manage' })
  save(@Body() body: any, @CurrentUser() user: any) { return this.svc.save(body, user); }
}
