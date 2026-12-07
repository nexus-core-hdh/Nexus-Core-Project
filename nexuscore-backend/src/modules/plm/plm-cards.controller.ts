import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { PermissionModule } from '../../common/decorators/permissions.decorator';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlmCardsService } from './plm-cards.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('PLM Cards')
@PermissionModule('plm', 'PLM')
@Controller('plm')
export class PlmCardsController {
  constructor(private readonly svc: PlmCardsService) {}

  // Mood Boards
  // Mood Boards and Swatch Cards belong to the company of their branch (plm-card-scope.ts): every by-id route checks
  // that first (404 for another company's, like a missing one); a save may not move one onto another company's branch.
  @Get('mood-boards') listMoodBoards(@CurrentUser() u: any, @Query() q: any) { return this.svc.listMoodBoards(u.branchId, q, u); }
  @Post('mood-boards') createMoodBoard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createMoodBoard(dto, u.branchId, u.id, u); }
  @Get('mood-boards/:id') async getMoodBoard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMoodBoardInCompany(id, u); return this.svc.getMoodBoard(id, u); }
  @Put('mood-boards/:id') async updateMoodBoard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertMoodBoardInCompany(id, u); return this.svc.updateMoodBoard(id, dto, u); }
  @Delete('mood-boards/:id') async deleteMoodBoard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertMoodBoardInCompany(id, u); return this.svc.deleteMoodBoard(id); }
  @Post('mood-boards/:id/images') async addImages(@Param('id') id: string, @Body('images') images: string[], @CurrentUser() u: any) { await this.svc.assertMoodBoardInCompany(id, u); return this.svc.addMoodBoardImages(id, images); }

  // Style Cards
  // Sample Card Master screen — Code preview, declared before 'style-cards/:id' so it's never
  // shadowed by that dynamic route (same defensive ordering as the other static routes here).
  // Customer lookup (Style / Sample Card → General): the company's eligible Current Accounts (plm-customer-account.ts).
  @Get('customer-accounts') customerAccounts(@Query('search') search?: string) { return this.svc.customerAccounts(search); }
  @Get('style-cards/next-code') async previewNextStyleNumber() { return { code: await this.svc.previewNextStyleNumber() }; }
  @Get('style-cards') @ApiOperation({ summary: 'List style cards' }) listStyleCards(@CurrentUser() u: any, @Query() q: any) { return this.svc.listStyleCards(u.branchId, q); }
  // Every by-id Style / Sample Card route first checks the card is the signed-in user's company's
  // (plm-card-scope.ts) — another company's id answers 404 like a missing card; saves also check the links.
  @Post('style-cards') createStyleCard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createStyleCard(dto, u.branchId, u.id, u); }
  @Get('style-cards/:id') async getStyleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.getStyleCard(id, u); }
  @Put('style-cards/:id') async updateStyleCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.updateStyleCard(id, dto, u); }
  @Delete('style-cards/:id') async deleteStyleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.deleteStyleCard(id); }
  @Patch('style-cards/:id/status') async updateStyleCardStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.updateStyleCardStatus(id, body.status, u.id, u.companyId); }
  @Get('style-cards/:id/details') async getStyleCardDetails(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.getStyleCardDetails(id); }
  @Post('style-cards/:id/details') async addStyleCardDetail(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.addStyleCardDetail(id, dto, u.id); }
  @Put('style-cards/:id/details') async upsertStyleCardDetails(@Param('id') id: string, @Body() details: any[], @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.upsertStyleCardDetails(id, details, u.id); }
  @Get('style-cards/:id/samples') async getStyleCardSamples(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.getStyleCardSamples(id, u); }
  @Get('style-cards/:id/products') async getStyleCardProducts(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.getStyleCardProducts(id, u); }
  @Get('style-cards/:id/orders') async getStyleCardOrders(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.getStyleCardOrders(id, u); }
  @Post('style-cards/:id/duplicate') async duplicateStyleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertStyleCardInCompany(id, u); return this.svc.duplicateStyleCard(id, u.id); }

  // Sample Cards
  @Get('sample-cards') listSampleCards(@CurrentUser() u: any, @Query() q: any) { return this.svc.listSampleCards(u.branchId, q, u); }
  @Post('sample-cards') createSampleCard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createSampleCard(dto, u.branchId, u.id, u); }
  @Get('sample-cards/:id') async getSampleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.getSampleCard(id, u); }
  @Put('sample-cards/:id') async updateSampleCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.updateSampleCard(id, dto, u); }
  @Delete('sample-cards/:id') async deleteSampleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.deleteSampleCard(id); }
  @Patch('sample-cards/:id/status') async updateSampleCardStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.updateSampleCardStatus(id, body.status, body.notes, u.id, u.companyId); }
  @Get('sample-cards/:id/history') async getSampleCardHistory(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.getSampleCardHistory(id); }
  @Post('sample-cards/:id/duplicate') async duplicateSampleCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.duplicateSampleCard(id, u.id, u); }
  @Post('sample-cards/:id/create-style-card') async createStyleCardFromSample(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.createStyleCardFromSample(id, u.id); }
  @Get('sample-cards/:id/details') async getSampleCardDetails(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.getSampleCardDetails(id); }
  @Put('sample-cards/:id/details') async upsertSampleCardDetails(@Param('id') id: string, @Body() details: any[], @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.upsertSampleCardDetails(id, details); }
  @Get('sample-cards/:id/orders') async getSampleCardOrders(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSampleCardInCompany(id, u); return this.svc.getSampleCardOrders(id, u); }

  // Swatch Cards
  @Get('swatch-cards') listSwatchCards(@CurrentUser() u: any, @Query() q: any) { return this.svc.listSwatchCards(u.branchId, q, u); }
  @Post('swatch-cards') createSwatchCard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createSwatchCard(dto, u.branchId, u); }
  @Get('swatch-cards/:id') async getSwatchCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSwatchCardInCompany(id, u); return this.svc.getSwatchCard(id); }
  @Put('swatch-cards/:id') async updateSwatchCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertSwatchCardInCompany(id, u); return this.svc.updateSwatchCard(id, dto, u); }
  @Delete('swatch-cards/:id') async deleteSwatchCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertSwatchCardInCompany(id, u); return this.svc.deleteSwatchCard(id); }
  @Post('swatch-cards/:id/link-product') async linkToProduct(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertSwatchCardInCompany(id, u); return this.svc.linkSwatchToProduct(id, body.productCardId, body.isPrimary, u); }

  // Product Cards
  @Get('product-cards') listProductCards(@CurrentUser() u: any, @Query() q: any) { return this.svc.listProductCards(u.branchId, q); }
  @Post('product-cards') createProductCard(@Body() dto: any, @CurrentUser() u: any) { return this.svc.createProductCard(dto, u.branchId, u.id, u); }
  // By-id Product Card routes: the product must be the signed-in user's company's (404 like a missing one).
  @Get('product-cards/:id') async getProductCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.getProductCard(id, u); }
  @Put('product-cards/:id') async updateProductCard(@Param('id') id: string, @Body() dto: any, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.updateProductCard(id, dto, u); }
  @Delete('product-cards/:id') async deleteProductCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.deleteProductCard(id); }
  @Patch('product-cards/:id/status') async updateProductCardStatus(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.updateProductCardStatus(id, body.status, u.id); }
  @Get('product-cards/:id/measurements') async getProductMeasurements(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.getProductMeasurements(id); }
  @Post('product-cards/:id/measurements') async addProductMeasurement(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.addProductMeasurement(id, body); }
  @Put('product-cards/:id/measurements') async upsertProductMeasurements(@Param('id') id: string, @Body() body: any[], @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.upsertProductMeasurements(id, body); }
  @Get('product-cards/:id/swatches') async getProductSwatches(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.getProductSwatches(id, u); }
  @Post('product-cards/:id/swatches') async addProductSwatch(@Param('id') id: string, @Body() body: any, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.addProductSwatch(id, body.swatchCardId ?? body.swatchCard?.id, body.isPrimary, u); }
  @Delete('product-cards/:id/swatches/:swatchId') async removeProductSwatch(@Param('id') id: string, @Param('swatchId') swId: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.removeProductSwatch(id, swId); }
  @Get('product-cards/:id/samples') async getProductSamples(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.getProductSamples(id, u); }
  @Post('product-cards/:id/duplicate') async duplicateProductCard(@Param('id') id: string, @CurrentUser() u: any) { await this.svc.assertProductCardInCompany(id, u); return this.svc.duplicateProductCard(id, u.id, u); }
}
