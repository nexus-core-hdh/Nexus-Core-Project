import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { WarehouseController } from './warehouse.controller';
import { WarehouseService } from './warehouse.service';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { GlAccountController } from './gl-account.controller';
import { GlAccountService } from './gl-account.service';
import { GlVatAccountController, GlVatAccountService } from './gl-vat-account.service';
import { GlBalanceService } from './gl-balance.service';
import { PartyLedgerService } from './party-ledger.service';
import { FiReceiptPostingService } from './fi-receipt-posting.service';
import { AccountingReconciliationService } from './accounting-reconciliation.service';
import { AccountingController } from './accounting.controller';
import { GlReceiptController } from './gl-receipt.controller';
import { GlReceiptService } from './gl-receipt.service';
import { GlReceiptAttachmentsService } from './gl-receipt-attachments.service';
import { BankReceiptController } from './bank-receipt.controller';
import { BankReceiptService } from './bank-receipt.service';
import { BankReceiptAttachmentsService } from './bank-receipt-attachments.service';
import { BankReceiptPostingService } from './bank-receipt-posting.service';
import { CurrentAccountReceiptController } from './current-account-receipt.controller';
import { CurrentAccountReceiptService } from './current-account-receipt.service';
import { BankAccountCardController, BankCardController } from './bank-card.controller';
import { BankCardService } from './bank-card.service';
import { ResourceCardController } from './resource-card.controller';
import { ResourceCardService } from './resource-card.service';
import { AccountSatellitesService } from './account-satellites.service';
import { AccountAttachmentsService } from './account-attachments.service';
import { TrimCardController } from './trim-card.controller';
import { TrimCardService } from './trim-card.service';
import { UnitSetController } from './unit-set.controller';
import { UnitSetService } from './unit-set.service';
import { LookupController } from './lookup.controller';
import { ParameterLookupService } from './parameter-lookup.service';
import { YarnCardController } from './yarn-card.controller';
import { YarnCardService } from './yarn-card.service';
import { YarnCardSatellitesService } from './yarn-card-satellites.service';
import { YarnCardAttachmentsService } from './yarn-card-attachments.service';
import { LegacyMasterLookupController } from './legacy-master-lookup.controller';
import { LegacyMasterLookupService } from './legacy-master-lookup.service';
import { FabricCardController } from './fabric-card.controller';
import { FabricCardService } from './fabric-card.service';
import { FabricYarnRecipeService } from './fabric-yarn-recipe.service';
import { MasterLookupController } from './master-lookup.controller';
import { TrimInventoryCardController } from './trim-inventory-card.controller';
import { TrimInventoryCardService } from './trim-inventory-card.service';
import { InventoryCardController } from './inventory-card.controller';
import { InventoryCardService } from './inventory-card.service';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseOrderAttachmentsService } from './purchase-order-attachments.service';
import { OrderTypeController } from './order-type.controller';
import { WarehouseParameterController } from './warehouse-parameter.controller';
import { WarehouseParameterService } from './warehouse-parameter.service';
import { InventoryReceiptController } from './inventory-receipt.controller';
import { InventoryReceiptService } from './inventory-receipt.service';
import { InventoryReceiptAttachmentsService } from './inventory-receipt-attachments.service';
import { SizeSetController } from './size-set.controller';
import { SizeSetService } from './size-set.service';
import { UnifiedGridController } from './unified-grid.controller';
import { UnifiedGridService } from './unified-grid.service';
import { WorklistFieldsController } from './worklist-fields.controller';
import { WorklistFieldsService } from './worklist-fields.service';
import { WorklistRowsService } from './worklist-rows.service';
import { ReceiptTypeController } from './receipt-type.controller';
import { FiReceiptController } from './fi-receipt.controller';
import { FiReceiptService } from './fi-receipt.service';
import { FiReceiptAttachmentsService } from './fi-receipt-attachments.service';
import { ContractController } from './contract.controller';
import { ContractService } from './contract.service';
import { ContractAttachmentsService } from './contract-attachments.service';
import { ItemStatementController } from './item-statement.controller';
import { ItemStatementService } from './item-statement.service';
import { WorkOrderController } from './work-order.controller';
import { WorkOrderService } from './work-order.service';
import { FabricYarnRequirementsController } from './fabric-yarn-requirements.controller';
import { FabricYarnRequirementsService } from './fabric-yarn-requirements.service';
import { FabricPlanningController } from './fabric-planning.controller';
import { FabricPlanningService } from './fabric-planning.service';
import { YarnPlanningController } from './yarn-planning.controller';
import { YarnPlanningService } from './yarn-planning.service';
import { TrimPlanningController } from './trim-planning.controller';
import { TrimPlanningService } from './trim-planning.service';
import { CuttingCardController } from './cutting-card.controller';
import { CuttingCardService } from './cutting-card.service';
import { WorkOrderOrderFormService } from './work-order-order-form.service';
import { WorkOrderSummaryService } from './work-order-summary.service';
import { ProductionTrackingController } from './production-tracking.controller';
import { ProductionTrackingService } from './production-tracking.service';
import { ProductionTrackingExportService } from './production-tracking-export.service';
import { ProductionPlanService } from './production-plan.service';
import { ProductionTrackingReportsService } from './production-tracking-reports.service';
import { ProductionTnaController } from './production-tna.controller';
import { ProductionTnaService } from './production-tna.service';
import { ProductionTnaExportService } from './production-tna-export.service';
import { LineTnaController } from './line-tna.controller';
import { LineTnaService } from './line-tna.service';
import { TaskCenterController } from './task-center.controller';
import { TaskCenterService } from './task-center.service';
import { LineTnaExportService } from './line-tna-export.service';
import { LineTnaDailyController } from './line-tna-daily.controller';
import { LineTnaDailyService } from './line-tna-daily.service';
import { LineTnaReportsController } from './line-tna-reports.controller';
import { LineTnaReportsService } from './line-tna-reports.service';
import { CompanyCalendarService } from '../company/company-calendar.service';
import { WorkOrderHistoryService } from './work-order-history.service';
import { InventoryReceiptGatePassService } from './inventory-receipt-gate-pass.service';
import { PackingListReportService } from './packing-list-report.service';
import { YarnRequirementReportService } from './yarn-requirement-report.service';
import { DyeingFollowUpService } from './dyeing-follow-up.service';
import { ProcessFollowUpService } from './process-follow-up.service';
import { PackingListController } from './packing-list.controller';
import { PackingListService } from './packing-list.service';
import { InvoiceController } from './invoice.controller';
import { InvoiceService } from './invoice.service';
import { InvoiceAttachmentsService } from './invoice-attachments.service';
import { InvoiceJournalService } from './invoice-journal.service';
import { InvoiceLineService } from './invoice-line.service';
import { LegacyCompanyContextService } from './legacy-company-context.service';
import { OrderManufacturingController } from './order-manufacturing.controller';
import { OrderManufacturingService } from './order-manufacturing.service';
import { DeleteDependencyService } from './delete-dependency.service';
import { ReceiptTraceabilityService } from './receipt-traceability.service';
import { RecipeUsageController } from './recipe-usage.controller';
import { RecipeUsageService } from './recipe-usage.service';
import { ItemAllocationController } from './item-allocation.controller';
import { ItemAllocationService } from './item-allocation.service';
import { SerialCardController, SerialCardListController } from './serial-card.controller';
import { SerialCardService } from './serial-card.service';
import { ApprovalModule } from '../approval/approval.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    // Needed for the attachment "View" route's manual token check (query-param auth for real
    // browser navigation) — same registerAs pattern NotificationsModule already uses.
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('jwt.secret'),
      }),
      inject: [ConfigService],
    }),
    // Centralized approval policy engine — InventoryReceiptService (Purchase Receipt) consumes
    // ApprovalService rather than having its own hardcoded approval rules.
    ApprovalModule,
    // Centralized Audit / Log Tracking — WorkOrderService/PurchaseOrderService/
    // InventoryReceiptService/FabricYarnRequirementsService call AuditService.record() at their
    // own existing create/update/delete points instead of each writing AuditLog rows by hand.
    AuditModule,
  ],
  controllers: [
    WarehouseController,
    AccountController,
    GlAccountController,
    GlVatAccountController,
    AccountingController,
    GlReceiptController,
    BankReceiptController,
    CurrentAccountReceiptController,
    BankCardController,
    ResourceCardController,
    BankAccountCardController,
    TrimCardController,
    PackingListController,
    InvoiceController,
    UnitSetController,
    LookupController,
    YarnCardController,
    LegacyMasterLookupController,
    FabricCardController,
    MasterLookupController,
    TrimInventoryCardController,
    InventoryCardController,
    PurchaseOrderController,
    OrderTypeController,
    WarehouseParameterController,
    InventoryReceiptController,
    SizeSetController,
    UnifiedGridController,
    WorklistFieldsController,
    ReceiptTypeController,
    FiReceiptController,
    ContractController,
    ItemStatementController,
    // Registered before WorkOrderController — its own '/:id/:tab' catch-all (Explanation/
    // Activities/Expenses satellites) would otherwise swallow '/:id/requirements' first, since
    // Nest/Express match same-specificity routes in controller registration order.
    FabricYarnRequirementsController,
    // Same reasoning — '/:id/cutting-card' would otherwise be swallowed by the same catch-all.
    CuttingCardController,
    ProductionTrackingController,
    ProductionTnaController,
    LineTnaController,
    LineTnaDailyController,
    LineTnaReportsController,
    TaskCenterController,
    OrderManufacturingController,
    WorkOrderController,
    FabricPlanningController,
    YarnPlanningController,
    TrimPlanningController,
    RecipeUsageController,
    ItemAllocationController,
    SerialCardController,
    SerialCardListController,
  ],
  providers: [
    WarehouseService,
    AccountService,
    GlAccountService,
    GlVatAccountService,
    GlBalanceService,
    PartyLedgerService,
    FiReceiptPostingService,
    AccountingReconciliationService,
    GlReceiptService,
    GlReceiptAttachmentsService,
    BankReceiptService,
    BankReceiptAttachmentsService,
    BankReceiptPostingService,
    CurrentAccountReceiptService,
    BankCardService,
    ResourceCardService,
    AccountSatellitesService,
    AccountAttachmentsService,
    TrimCardService,
    UnitSetService,
    ParameterLookupService,
    YarnCardService,
    YarnCardSatellitesService,
    YarnCardAttachmentsService,
    LegacyMasterLookupService,
    FabricCardService,
    FabricYarnRecipeService,
    TrimInventoryCardService,
    InventoryCardService,
    PurchaseOrderService,
    PurchaseOrderAttachmentsService,
    WarehouseParameterService,
    InventoryReceiptService,
    InventoryReceiptAttachmentsService,
    SizeSetService,
    UnifiedGridService,
    WorklistFieldsService,
    WorklistRowsService,
    FiReceiptService,
    FiReceiptAttachmentsService,
    ContractService,
    ContractAttachmentsService,
    ItemStatementService,
    WorkOrderService,
    FabricYarnRequirementsService,
    CuttingCardService,
    WorkOrderOrderFormService,
    WorkOrderSummaryService,
    ProductionTrackingService,
    ProductionTrackingExportService,
    ProductionPlanService,
    ProductionTrackingReportsService,
    ProductionTnaService,
    ProductionTnaExportService,
    LineTnaService,
    LineTnaExportService,
    TaskCenterService,
    LineTnaDailyService,
    LineTnaReportsService,
    CompanyCalendarService,
    WorkOrderHistoryService,
    InventoryReceiptGatePassService,
    PackingListReportService,
    YarnRequirementReportService,
    DyeingFollowUpService,
    ProcessFollowUpService,
    PackingListService,
    InvoiceService,
    InvoiceAttachmentsService,
    InvoiceJournalService,
    InvoiceLineService,
    LegacyCompanyContextService,
    OrderManufacturingService,
    DeleteDependencyService,
    ReceiptTraceabilityService,
    FabricPlanningService,
    YarnPlanningService,
    TrimPlanningService,
    RecipeUsageService,
    ItemAllocationService,
    SerialCardService,
  ],
  // LegacyMasterLookupService.listItemUnits is the same per-item configured-Unit source Purchase
  // Order/Purchase Receipt already resolve Unit through (unit-conversion.util.ts's
  // resolveLineUnitId/assertValidItemUnit) — exported so StyleExtrasModule (PLM BOM) can reuse the
  // exact same resolution/validation for its own Fabric/Trim Card -> Unit binding instead of a
  // second copy of it. PurchaseOrderService/FiReceiptService/InventoryReceiptService are exported so
  // the Dashboard's Recent Transactions card reads Purchase Orders / Financial Receipts / IM_Receipt
  // receipts (Purchase, Subcontract, ...) through their own list() (same filters, approval status
  // and paging) instead of a second query of those tables.
  // WorkOrderOrderFormService / InventoryReceiptGatePassService build the Report Builder's Order Form
  // and Inward Gate Pass document sources (reports/work-order-order-form.report.ts, inward-gate-pass.report.ts).
  exports: [LegacyMasterLookupService, PurchaseOrderService, FiReceiptService, InventoryReceiptService, WorkOrderOrderFormService, WorkOrderSummaryService, InventoryReceiptGatePassService, PackingListReportService, YarnRequirementReportService, DyeingFollowUpService, ProcessFollowUpService, OrderManufacturingService, LegacyCompanyContextService],
})
export class LegacyErpModule {}
