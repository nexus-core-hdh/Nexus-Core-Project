import { ListPaging, Paging } from './list-paging.util';
import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, PipeTransform, Post, Put, Delete, Query } from '@nestjs/common';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiTags } from '@nestjs/swagger';
import { WorkOrderService, BomLineType, BOM_LINE_TYPES } from './work-order.service';
import { WorkOrderHistoryService } from './work-order-history.service';

/** ':lineType' must be one of the four BOM line types. */
class BomLineTypePipe implements PipeTransform<string, BomLineType> {
  transform(value: string): BomLineType {
    if (!(BOM_LINE_TYPES as readonly string[]).includes(value)) throw new BadRequestException(`Unknown BOM line type "${value}"`);
    return value as BomLineType;
  }
}
// Entity-agnostic (config-driven table/fkColumn per tab, confirmed by reading its own
// implementation) — already reused across Fabric Card despite its "YarnCard" name (see
// fabric-card.controller.ts's own comment on this). Reused again here for Work Order's
// Explanation/Activities/Expenses tabs instead of three near-identical new CRUD services.
import { YarnCardSatellitesService } from './yarn-card-satellites.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('Legacy ERP - Work Orders')
@PermissionModule('work-orders', 'Work orders')
@Controller('legacy-erp/work-orders')
export class WorkOrderController {
  constructor(
    private readonly svc: WorkOrderService,
    private readonly satellites: YarnCardSatellitesService,
    private readonly history: WorkOrderHistoryService,
  ) {}

  @Get() list(@Query('search') search?: string, @Query('styleCardId') styleCardId?: string, @Paging() paging?: ListPaging | null) {
    return this.svc.list(search, styleCardId, paging ?? null);
  }

  @Get('next-code') async previewNextCode() {
    return { code: await this.svc.nextWorkOrderNo() };
  }

  // Whether each Style row can hold its own Style Card link yet (staged migration
  // 20261127000000_work_order_item_style_card) — the screen checks this BEFORE writing anything.
  @Get('style-row-links') async styleRowLinks() {
    return { supported: await this.svc.hasItemStyleCardColumn() };
  }

  @Get(':id') get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  // Real UUID userId + companyId (@CurrentUser, the same live-Prisma-User-row source every other
  // audited call site in this session uses) threaded through ADDITIONALLY to the pre-existing
  // legacy numeric `Number(userId) || 1` (InsertedBy/UpdatedBy/DeletedBy on MA_WorkOrder itself,
  // unchanged) — AuditLog.changedBy is a real User.id FK, which the legacy numeric id can never
  // satisfy.
  @Post() create(@Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.create(dto, Number(userId) || 1, userId, companyId);
  }

  @Put(':id') update(@Param('id', ParseIntPipe) id: number, @Body() dto: Record<string, any>, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.update(id, dto, Number(userId) || 1, userId, companyId);
  }

  @Delete(':id') remove(@Param('id', ParseIntPipe) id: number, @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.remove(id, Number(userId) || 1, userId, companyId);
  }

  // Style Info lines
  // Order History (the Work Order screen's right-click → Order History): every saved receipt / order
  // line of this Work Order, read only and company scoped — see work-order-history.service.ts.
  @Get(':id/history') orderHistory(@Param('id', ParseIntPipe) id: number) {
    return this.history.build(id);
  }

  @Get(':id/items') listItems(@Param('id', ParseIntPipe) id: number) {
    return this.svc.listItems(id);
  }

  @Put(':id/items') upsertItems(@Param('id', ParseIntPipe) id: number, @Body() lines: any[], @CurrentUser('id') userId: string, @CurrentUser('companyId') companyId: string) {
    return this.svc.upsertItems(id, lines, Number(userId) || 1, userId, companyId);
  }

  // Manufacturing Quantities (Color/Size breakdown) for one Style Info line
  @Get('items/:itemId/variants') listItemVariants(@Param('itemId', ParseIntPipe) itemId: number) {
    return this.svc.listItemVariants(itemId);
  }

  @Put('items/:itemId/variants') upsertItemVariants(
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() lines: any[],
    @CurrentUser('id') userId: string,
    @CurrentUser('companyId') companyId: string,
  ) {
    return this.svc.upsertItemVariants(itemId, lines, Number(userId) || 1, userId, companyId);
  }

  // Transfer from Style Card — read only: returns the Style Card BOM mapped into this Work Order's
  // BOM line shape; nothing is written until the Work Order is saved (see the service method).
  // MUST stay declared before ':id/bom/:lineType' — routes match in declaration order, and after it
  // this URL was served by listBom(id, "style-card-transfer") → [] (test/work-order-bom/route-order.test.ts).
  @Get(':id/bom/style-card-transfer') previewBomTransferFromStyleCard(
    @Param('id', ParseIntPipe) id: number,
    @Query('styleCardId') styleCardId: string,
    @Query('lineType') lineType?: BomLineType,
  ) {
    return this.svc.previewBomTransferFromStyleCard(id, styleCardId, lineType);
  }

  // Read only — per BOM type: initialized (own header) and saved line count. MUST stay declared before
  // ':id/:tab' (routes match in declaration order — test/work-order-bom/route-order.test.ts).
  @Get(':id/bom-status') getBomStatus(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getBomStatus(id);
  }

  // Read only — every (material, Material Color) ever saved with a Production Color (see the service).
  @Get(':id/bom/:lineType/mapping-history') listBomMappingHistory(@Param('id', ParseIntPipe) id: number, @Param('lineType', BomLineTypePipe) lineType: BomLineType) {
    return this.svc.listBomMappingHistory(id, lineType);
  }

  // BOM (Fabric/Trim/Ornament/Process) — MA_Recipe/MA_RecipeItem. An unknown line type is a 400,
  // never an empty BOM.
  @Get(':id/bom/:lineType') listBom(@Param('id', ParseIntPipe) id: number, @Param('lineType', BomLineTypePipe) lineType: BomLineType) {
    return this.svc.listBom(id, lineType);
  }

  @Put(':id/bom/:lineType') upsertBom(
    @Param('id', ParseIntPipe) id: number,
    @Param('lineType', BomLineTypePipe) lineType: BomLineType,
    @Body() lines: any[],
    @CurrentUser('id') userId: string,
    @CurrentUser('companyId') companyId: string,
  ) {
    return this.svc.upsertBom(id, lineType, lines, Number(userId) || 1, userId, companyId);
  }

  // Explanation/Activities/Expenses tabs — generic satellite CRUD, config added in
  // yarn-card-satellites.service.ts (work-order-explanation/work-order-activities/
  // work-order-expenses keys, pointed at MA_WorkOrderExplanation/MA_WorkOrderActivity/
  // MA_WorkOrderExpense with fkColumn "WorkOrderId").
  @Get(':id/:tab') listTab(@Param('id', ParseIntPipe) id: number, @Param('tab') tab: string) {
    return this.satellites.list(tab, id);
  }

  @Post(':id/:tab') createTabRow(
    @Param('id', ParseIntPipe) id: number,
    @Param('tab') tab: string,
    @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string,
  ) {
    return this.satellites.create(tab, id, dto, Number(userId) || 1);
  }

  @Put(':id/:tab/:lineId') updateTabRow(
    @Param('tab') tab: string,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Body() dto: Record<string, any>,
    @CurrentUser('id') userId: string,
  ) {
    return this.satellites.update(tab, lineId, dto, Number(userId) || 1);
  }

  @Delete(':id/:tab/:lineId') removeTabRow(
    @Param('tab') tab: string,
    @Param('lineId', ParseIntPipe) lineId: number,
    @CurrentUser('id') userId: string,
  ) {
    return this.satellites.remove(tab, lineId, Number(userId) || 1);
  }
}
