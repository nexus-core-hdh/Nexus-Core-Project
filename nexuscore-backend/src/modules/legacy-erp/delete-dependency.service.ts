import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

// Centralized "can this legacy-erp record be deleted" validator (Strict Hierarchical Deletion
// Dependency Requirements). Every remove()/removeItem() across purchase-order.service.ts,
// inventory-receipt.service.ts (the same service backs Purchase Receipt, Purchase Return, Sale,
// Sale Return, Stock Adjustment/Transfer/In/Out — all differentiated only by IM_Receipt.ReceiptType,
// see that file's own header comment), warehouse.service.ts, yarn-card/fabric-card/
// trim-inventory-card.service.ts (all three are IM_Item, scoped by AccessCode), and
// fi-receipt.service.ts calls this ONE service instead of each hand-rolling its own dependency
// check. Real FK targets below were confirmed live against nexuscore_db via
// information_schema.referential_constraints (every one is ON DELETE NO ACTION — but every
// remove() here is a soft delete, "IsDeleted" = 1, which never trips a DB FK check at all, so
// this app-level EXISTS gate is the only thing enforcing the hierarchy). "Purchase Shift" /
// "Sale Return Shift" / "Purchase Return Shift" named in the original requirement do not exist
// anywhere in this codebase or database (confirmed) — the equivalent protection is provided here
// by the real chain (a Return's own IM_ReceiptItem row still points back at its originating
// Receipt/Order line via PurchaseReceiptItemId/OrderReceiptItemId, so blocking deletion of
// whichever record still has that live reference protects the whole chain transitively; no
// separate "Shift" entity is needed).
export type DeleteEntityType =
  | 'IM_Item'
  | 'IM_Warehouse'
  | 'IM_OrderReceipt'
  | 'IM_OrderReceiptItem'
  | 'IM_Receipt'
  | 'IM_ReceiptItem'
  | 'FI_Receipt'
  | 'FI_ReceiptItem'
  | 'StyleCard'
  | 'GL_Account'
  | 'GL_Receipt'
  | 'GL_ReceiptItem'
  | 'FI_CostCenter'
  | 'FI_BankReceipt'
  | 'FI_BankReceiptItem';

export interface DeleteDependencyCheck {
  label: string;
  blocked: boolean;
}

export interface DeleteDependencyResult {
  entityType: DeleteEntityType;
  entityId: number | string;
  blocked: boolean;
  dependencies: DeleteDependencyCheck[];
}

type QueryClient = Pick<PrismaService, '$queryRaw'>;

interface CheckSpec {
  label: string;
  existsSql: (id: number | string) => Prisma.Sql;
  /** A table created by a staged migration: the check runs only once that table exists (it can't
   *  reference anything before then), so this guard keeps working on a database without it. */
  requiresTable?: string;
}

const ENTITY_LABELS: Record<DeleteEntityType, string> = {
  IM_Item: 'Inventory Item',
  IM_Warehouse: 'Warehouse',
  IM_OrderReceipt: 'Purchase Order',
  IM_OrderReceiptItem: 'Purchase Order line',
  IM_Receipt: 'Receipt',
  IM_ReceiptItem: 'Receipt line',
  FI_Receipt: 'Receipt/Payment Voucher',
  FI_ReceiptItem: 'Voucher line',
  StyleCard: 'Sample/Style Card',
  GL_Account: 'Account',
  GL_Receipt: 'GL Receipt',
  GL_ReceiptItem: 'GL Receipt line',
  FI_CostCenter: 'Cost Center',
  FI_BankReceipt: 'Bank Receipt',
  FI_BankReceiptItem: 'Bank Receipt line',
};

// FI_CostCenter (Cost Centers) — every column with a live FK into FI_CostCenter.RecId, read from
// pg_constraint (35 tables, all carrying IsDeleted except FI_CostCenterTotal, whose balance rows
// block regardless), plus three integer CostCenterId columns with no FK (FI_Account,
// IM_InvoiceCCDistribution, SM_ServiceCCDistribution) counted conservatively — they can only ever
// block a delete — and GL_Integration.CostCenterCode (by CODE, same company). IM_Mark.CostCenters /
// MA_Process.CostCenters are free-text lists of undocumented format and are not matched.
// Exported so the test suite can assert it still covers every live FK into FI_CostCenter.
export const COST_CENTER_REFERENCES: Array<[label: string, table: string]> = [
  ['Bank Account integration', 'FI_BankAccountIA'],
  ['Bank Receipt', 'FI_BankReceipt'],
  ['Bank Receipt line', 'FI_BankReceiptItem'],
  ['Budget', 'FI_Budget'],
  ['Budget line', 'FI_BudgetItem'],
  ['Cash', 'FI_Cash'],
  ['Cash integration', 'FI_CashIA'],
  ['Cheque Receipt', 'FI_ChequeReceipt'],
  ['Expense', 'FI_Expense'],
  ['Financial Receipt', 'FI_Receipt'],
  ['Financial Receipt line', 'FI_ReceiptItem'],
  ['Tax integration', 'FI_TaxIA'],
  ['GL Receipt line', 'GL_ReceiptItem'],
  ['Employee', 'HR_Employee'],
  ['Employee cost distribution', 'HR_EmployeeCCDistribution'],
  ['Demand Receipt', 'IM_DemandReceipt'],
  ['Demand Receipt line', 'IM_DemandReceiptItem'],
  ['Invoice', 'IM_Invoice'],
  ['Inventory Item integration', 'IM_ItemIA'],
  ['Purchase Order', 'IM_OrderReceipt'],
  ['Purchase Order line', 'IM_OrderReceiptItem'],
  ['Quotation', 'IM_QuotationReceipt'],
  ['Quotation line', 'IM_QuotationReceiptItem'],
  ['Inventory Receipt', 'IM_Receipt'],
  ['Inventory Receipt line', 'IM_ReceiptItem'],
  ['Work Order', 'MA_WorkOrder'],
  ['Company integration', 'MD_CompanyIA'],
  ['Department', 'MD_Department'],
  ['User', 'MD_User'],
  ['Booking line', 'SM_BookingItem'],
  ['Contract', 'SM_Contract'],
  ['Contract line', 'SM_ContractItem'],
  ['Discount', 'SM_Discount'],
  ['POS', 'SM_Pos'],
  ['Service integration', 'SM_ServiceIA'],
  // No FK, integer id columns — conservative.
  ['Current Account', 'FI_Account'],
  ['Invoice cost distribution', 'IM_InvoiceCCDistribution'],
  ['Service cost distribution', 'SM_ServiceCCDistribution'],
];

const costCenterChecks: CheckSpec[] = [
  ...COST_CENTER_REFERENCES.map(([label, table]) => ({
    label,
    existsSql: (id: number | string) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "CostCenterId" = ${id} AND "IsDeleted" = 0)`,
  })),
  { label: 'Cost center balance', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "FI_CostCenterTotal" WHERE "CostCenterId" = ${id})` },
  {
    label: 'GL Integration rule',
    existsSql: (id) => Prisma.sql`EXISTS (
      SELECT 1 FROM "GL_Integration" gi JOIN "FI_CostCenter" c ON c."RecId" = ${id}
      WHERE gi."IsDeleted" = 0 AND gi."CompanyId" IS NOT DISTINCT FROM c."CompanyId"
        AND LOWER(gi."CostCenterCode") = LOWER(c."CostCenterCode")
    )`,
  },
];

// GL_Receipt — every column with a live FK into GL_Receipt.RecId (read from pg_constraint; all of
// these tables carry IsDeleted). A source document (invoice, receipt, voucher, ...) still pointing
// at the GL receipt blocks deleting it. GL_ReceiptAttachment / GL_ReceiptItem are its own children
// and are not listed: the GL receipt's remove() soft-deletes its lines with it.
// FI_BankReceipt (Bank Receipts) — tables with a live FK "BankReceiptId" -> FI_BankReceipt.RecId that
// carry IsDeleted (pg_constraint); FI_BankTransfer (no IsDeleted) is checked separately in CHECKS.
export const BANK_RECEIPT_REFERENCES: Array<[label: string, table: string]> = [
  ['Bank Credit', 'FI_BankCredit'],
  ['Cheque Receipt', 'FI_ChequeReceipt'],
  ['Cheque Receipt line', 'FI_ChequeReceiptItem'],
  ['Debit Payment Plan line', 'FI_DebitPaymentPlanItem'],
  ['Exim Credit', 'FI_EximCredit'],
  ['Invoice', 'IM_Invoice'],
];

export const GL_RECEIPT_REFERENCES: Array<[label: string, table: string]> = [
  ['Bank Credit', 'FI_BankCredit'],
  ['Bank Receipt', 'FI_BankReceipt'],
  ['Cheque Receipt', 'FI_ChequeReceipt'],
  ['Cheque Receipt line', 'FI_ChequeReceiptItem'],
  ['Import warehouse line', 'FI_EximImportWarehouseItem'],
  ['Financial Receipt', 'FI_Receipt'],
  ['Financial Receipt line', 'FI_ReceiptItem'],
  ['Demand Receipt', 'IM_DemandReceipt'],
  ['Invoice', 'IM_Invoice'],
  ['Purchase Order', 'IM_OrderReceipt'],
  ['Quotation', 'IM_QuotationReceipt'],
  ['Inventory Receipt', 'IM_Receipt'],
  ['Contract', 'SM_Contract'],
];

// GL_Account (Chart of Accounts) — every column that references GL_Account.RecId, read live from
// pg_constraint (31 FK columns, all ON DELETE NO ACTION / NOT VALID), plus columns with no FK that
// may hold a GL account reference: GL_Integration.GLAccountCode/GLAccountCode2 (by account CODE,
// same company) and four undocumented integer account-id columns (IM_InvoiceCCDistribution/
// SM_ServiceCCDistribution.AccountId, FI_ReceiptItem/SM_Pos.FOAccountId) — those four are counted
// conservatively: they can only ever block a delete, never allow one. GL_AccountTotal has no
// IsDeleted column, so any balance row blocks. Live (IsDeleted = 0) rows only elsewhere, matching
// every other check in this file.
// Exported so the test suite can assert it still covers every live FK into GL_Account.
export const GL_ACCOUNT_REFERENCES: Array<[label: string, table: string, columns: string[]]> = [
  ['Current Account (Customer/Supplier GL)', 'FI_Account', ['CustomerGLAccountId', 'SupplierGLAccountId']],
  ['Bank Account integration', 'FI_BankAccountIA', ['GLAccountId']],
  ['Bank Credit', 'FI_BankCredit', ['CreditGLAccountId', 'DebitGLAccountId']],
  ['Bank Credit line', 'FI_BankCreditItem', ['GLAccountId']],
  ['Bank Receipt line', 'FI_BankReceiptItem', ['GLAccountId']],
  ['Cash integration', 'FI_CashIA', ['GLAccountId']],
  ['Export/Import record', 'FI_EximImport', ['GLAccountId']],
  ['Expense', 'FI_Expense', ['GLAccountId']],
  ['Incentive', 'FI_Incentive', ['GLAccountId']],
  ['Payment Card', 'FI_PaymentCard', ['GLAccountId']],
  ['Financial Receipt line', 'FI_ReceiptItem', ['GLAccountId', 'FOAccountId']],
  ['Tax integration', 'FI_TaxIA', ['GLAccountId']],
  ['Counter Account', 'GL_CounterAccount', ['AccountId', 'OwnerAccountId']],
  ['Financial Table line', 'GL_FinancialTableItem', ['StartAccountId', 'EndAccountId']],
  ['Journal (GL Receipt) line', 'GL_ReceiptItem', ['AccountId', 'GLCashAccountId']],
  ['Reflection', 'GL_Reflection', ['AccountId', 'FirstAccountId', 'LastAccountId']],
  ['Employee', 'HR_Employee', ['GLAccountId']],
  ['Invoice', 'IM_Invoice', ['IncentiveGLAccountId']],
  ['Invoice cost distribution', 'IM_InvoiceCCDistribution', ['AccountId']],
  ['Inventory Item integration', 'IM_ItemIA', ['GLAccountId']],
  ['Inventory Receipt line', 'IM_ReceiptItem', ['GLAccountId']],
  ['Company integration', 'MD_CompanyIA', ['GLAccountId']],
  ['Discount', 'SM_Discount', ['GLAccountId']],
  ['POS', 'SM_Pos', ['FOAccountId']],
  ['Service cost distribution', 'SM_ServiceCCDistribution', ['AccountId']],
  ['Service integration', 'SM_ServiceIA', ['GLAccountId']],
];

const glAccountChecks: CheckSpec[] = [
  ...GL_ACCOUNT_REFERENCES.map(([label, table, columns]) => ({
    label,
    existsSql: (id: number | string) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "IsDeleted" = 0 AND (${Prisma.join(
      columns.map((c) => Prisma.sql`${Prisma.raw(`"${c}"`)} = ${id}`), ' OR ',
    )}))`,
  })),
  { label: 'Account balance', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "GL_AccountTotal" WHERE "AccountId" = ${id})` },
  // A company's Input / Output VAT account (GL_VatAccountSetting, gl-vat-account.service.ts).
  {
    label: 'VAT account setting',
    existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "GL_VatAccountSetting" WHERE "inputVatAccountId" = ${id} OR "outputVatAccountId" = ${id})`,
  },
  // An invoice's own line values (IM_InvoiceLine, invoice-line.service.ts — no IsDeleted column of
  // its own): blocks while the invoice is live.
  {
    label: 'Invoice line',
    existsSql: (id) => Prisma.sql`EXISTS (
      SELECT 1 FROM "IM_InvoiceLine" il JOIN "IM_Invoice" v ON v."RecId" = il."invoiceId" AND COALESCE(v."IsDeleted", 0) = 0
      WHERE il."glAccountId" = ${id})`,
  },
  // Supplier / customer subledger (FI_PartyLedgerEntry, party-ledger.service.ts): posted history,
  // never deleted, so any entry on the account blocks.
  {
    label: 'Supplier/customer ledger entry',
    requiresTable: 'FI_PartyLedgerEntry',
    existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "FI_PartyLedgerEntry" WHERE "glAccountId" = ${id})`,
  },
  {
    label: 'GL Integration rule',
    existsSql: (id) => Prisma.sql`EXISTS (
      SELECT 1 FROM "GL_Integration" gi JOIN "GL_Account" g ON g."RecId" = ${id}
      WHERE gi."IsDeleted" = 0 AND gi."CompanyId" IS NOT DISTINCT FROM g."CompanyId"
        AND (LOWER(gi."GLAccountCode") = LOWER(g."AccountCode") OR LOWER(gi."GLAccountCode2") = LOWER(g."AccountCode"))
    )`,
  },
];

// Every check is a single `EXISTS (...)` correlated to the record being deleted — combined below
// into ONE round-trip query per validate call, never a per-child SELECT * (no N+1).
const CHECKS: Record<DeleteEntityType, CheckSpec[]> = {
  IM_Item: [
    {
      label: 'Purchase or Sales Order',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_OrderReceiptItem" WHERE "InventoryId" = ${id} AND "IsDeleted" = 0)`,
    },
    {
      // Same IM_ReceiptItem table backs Purchase Receipt / Purchase Return / Sale / Sale Return /
      // Stock Adjustment / Stock Transfer / Stock In / Stock Out / Opening Stock — one EXISTS
      // covers all of them, differentiated only by IM_Receipt.ReceiptType on the header.
      label: 'Purchase Receipt, Sale, Return, or Stock Movement',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_ReceiptItem" WHERE "InventoryId" = ${id} AND "IsDeleted" = 0)`,
    },
  ],
  IM_Warehouse: [
    { label: 'Inventory Item', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_Item" WHERE "WarehouseId" = ${id} AND "IsDeleted" = 0)` },
    {
      label: 'Purchase or Sales Order',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_OrderReceiptItem" WHERE "WarehouseId" = ${id} AND "IsDeleted" = 0)`,
    },
    {
      label: 'Stock Movement',
      existsSql: (id) =>
        Prisma.sql`EXISTS (SELECT 1 FROM "IM_ReceiptItem" WHERE ("InWarehouseId" = ${id} OR "OutWarehouseId" = ${id}) AND "IsDeleted" = 0)`,
    },
  ],
  IM_OrderReceipt: [
    {
      // Covers "PO + Receive" directly, and "PO + Return" transitively: a Return can only exist
      // once a Receipt exists, and that Receipt is itself blocked from deletion (see IM_Receipt
      // checks below) while the Return references it — so the PO stays protected either way.
      label: 'Purchase Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" ri
        JOIN "IM_OrderReceiptItem" oi ON oi."RecId" = ri."OrderReceiptItemId"
        WHERE oi."OrderReceiptId" = ${id} AND oi."IsDeleted" = 0 AND ri."IsDeleted" = 0
      )`,
    },
    {
      label: 'Linked Order',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_OrderReceipt" WHERE "SourceReceiptId" = ${id} AND "IsDeleted" = 0)`,
    },
  ],
  IM_OrderReceiptItem: [
    {
      label: 'Purchase Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_ReceiptItem" WHERE "OrderReceiptItemId" = ${id} AND "IsDeleted" = 0)`,
    },
  ],
  IM_Receipt: [
    {
      label: 'Return',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" child
        WHERE child."IsDeleted" = 0
          AND child."PurchaseReceiptItemId" IN (SELECT "RecId" FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${id} AND "IsDeleted" = 0)
      )`,
    },
    {
      label: 'Linked Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" child
        WHERE child."IsDeleted" = 0
          AND child."ReturnReceiptItemId" IN (SELECT "RecId" FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${id} AND "IsDeleted" = 0)
      )`,
    },
    {
      label: 'Stock Transfer Inflow',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" child
        WHERE child."IsDeleted" = 0
          AND child."TransferOutReceiptItemId" IN (SELECT "RecId" FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${id} AND "IsDeleted" = 0)
      )`,
    },
    {
      label: 'Manufacture Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" child
        WHERE child."IsDeleted" = 0
          AND child."ManufactureReceiptItemId" IN (SELECT "RecId" FROM "IM_ReceiptItem" WHERE "InventoryReceiptId" = ${id} AND "IsDeleted" = 0)
      )`,
    },
    {
      label: 'Linked Receipt (Source)',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_Receipt" WHERE "SourceReceiptId" = ${id} AND "IsDeleted" = 0)`,
    },
    {
      // Real column direction is IM_Receipt.CurrentAccountReceiptId -> FI_ReceiptItem.RecId (this
      // Sale/Receipt points AT its settling payment line, not the other way round) — so this is a
      // business rule read off the record's own column, not a child-table EXISTS: a Sale that has
      // been reconciled against a Receive/Payment voucher stays blocked from deletion.
      label: 'Receive/Payment',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_Receipt" WHERE "RecId" = ${id} AND "CurrentAccountReceiptId" IS NOT NULL)`,
    },
  ],
  IM_ReceiptItem: [
    {
      label: 'Return, Transfer, or Manufacture Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_ReceiptItem" WHERE "IsDeleted" = 0 AND (
          "PurchaseReceiptItemId" = ${id} OR "ReturnReceiptItemId" = ${id} OR "TransferOutReceiptItemId" = ${id} OR "ManufactureReceiptItemId" = ${id}
        )
      )`,
    },
  ],
  FI_Receipt: [
    {
      // Reverse of the IM_Receipt "Receive/Payment" check above: this is the real FK-driven
      // direction — a Sale/Purchase Receipt or Order still referencing one of this voucher's
      // lines blocks deleting the voucher itself.
      label: 'Sale, Purchase Receipt, or Order referencing this voucher',
      existsSql: (id) => Prisma.sql`EXISTS (
        SELECT 1 FROM "IM_Receipt" WHERE "IsDeleted" = 0 AND "CurrentAccountReceiptId" IN (
          SELECT "RecId" FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0
        )
      ) OR EXISTS (
        SELECT 1 FROM "IM_OrderReceipt" WHERE "IsDeleted" = 0 AND "CurrentAccountReceiptId" IN (
          SELECT "RecId" FROM "FI_ReceiptItem" WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0
        )
      )`,
    },
  ],
  FI_ReceiptItem: [
    {
      label: 'Sale or Purchase Receipt',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_Receipt" WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0)`,
    },
    {
      label: 'Purchase or Sales Order',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "IM_OrderReceipt" WHERE "CurrentAccountReceiptId" = ${id} AND "IsDeleted" = 0)`,
    },
  ],
  // StyleCard is the Prisma/UUID-backed record behind the PLM Sample/Style Card Master screen
  // (plm-cards.service.ts). Unlike the legacy tables above, PlmOrder/CriticalPath hold this as a
  // REQUIRED FK (default Prisma referential action: Restrict — a raw delete would already throw
  // a bare P2003), while SampleCard/ProductCard/CostingSheet/StudyTemplateCard/PlmTask hold it as
  // an OPTIONAL FK (default action: SetNull — a raw delete would silently sever those records'
  // link back to this style, not delete them). Blocking on either kind here gives one clean,
  // consistent ConflictException instead of a raw DB error for the first case and silent data
  // loss for the second. Verified against schema.prisma directly (no live-DB introspection
  // needed — these are the current, unmigrated Prisma models, not legacy raw-SQL tables).
  StyleCard: [
    { label: 'Sample Card', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "SampleCard" WHERE "styleCardId" = ${id})` },
    { label: 'Product Card', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "ProductCard" WHERE "styleCardId" = ${id})` },
    { label: 'PLM Order', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "PlmOrder" WHERE "styleCardId" = ${id})` },
    { label: 'PLM Task', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "PlmTask" WHERE "styleCardId" = ${id})` },
    { label: 'Critical Path', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "CriticalPath" WHERE "styleCardId" = ${id})` },
    { label: 'Costing Sheet', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "CostingSheet" WHERE "styleCardId" = ${id})` },
    { label: 'Study Template', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "StudyTemplateCard" WHERE "styleCardId" = ${id})` },
  ],
  GL_Account: glAccountChecks,
  GL_Receipt: [
    ...GL_RECEIPT_REFERENCES.map(([label, table]): CheckSpec => ({
      label,
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "GLReceiptId" = ${id} AND "IsDeleted" = 0)`,
    })),
    // Subledger tables (migration 20261116000000_accounting_subledger; checked once installed). Posted vouchers are
    // read-only anyway — these keep the guard complete.
    { label: 'Supplier/customer ledger entry', requiresTable: 'FI_PartyLedgerEntry',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "FI_PartyLedgerEntry" WHERE "glReceiptId" = ${id})` },
    { label: 'Voucher reversal link', requiresTable: 'GL_ReceiptReversal',
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "GL_ReceiptReversal" WHERE "originalGlReceiptId" = ${id} OR "reversalGlReceiptId" = ${id})` },
  ],
  // GL_ReceiptItem's own FKs in: another GL line's ParentItemId, and GL_ReceiptItemInv (invoice detail).
  GL_ReceiptItem: [
    { label: 'GL Receipt line (parent link)', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "GL_ReceiptItem" WHERE "ParentItemId" = ${id} AND "IsDeleted" = 0)` },
    { label: 'GL Receipt line invoice detail', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "GL_ReceiptItemInv" WHERE "GLReceiptItemId" = ${id} AND "IsDeleted" = 0)` },
  ],
  FI_CostCenter: costCenterChecks,
  // Every live FK into FI_BankReceipt.RecId (pg_constraint), except its own lines/attachments, which
  // are deleted with it. FI_BankTransfer has no IsDeleted column, so any row of it blocks.
  FI_BankReceipt: [
    ...BANK_RECEIPT_REFERENCES.map(([label, table]): CheckSpec => ({
      label,
      existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${table}"`)} WHERE "BankReceiptId" = ${id} AND "IsDeleted" = 0)`,
    })),
    { label: 'Bank Transfer', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "FI_BankTransfer" WHERE "BankReceiptId" = ${id})` },
  ],
  // FI_BankReceiptItem's only FK in: FI_BankIntegration.BankReceiptItemId.
  FI_BankReceiptItem: [
    { label: 'Bank Integration', existsSql: (id) => Prisma.sql`EXISTS (SELECT 1 FROM "FI_BankIntegration" WHERE "BankReceiptItemId" = ${id} AND "IsDeleted" = 0)` },
  ],
};

// Lets a generic, config-driven delete path (legacy-master-lookup.service.ts's remove()) find out
// — by table name alone, no second table list to maintain — whether the record it's about to
// soft-delete is one this service actually knows how to protect, without hardcoding entity names
// at the call site.
export function isProtectedEntityType(table: string): table is DeleteEntityType {
  return Object.prototype.hasOwnProperty.call(CHECKS, table);
}

@Injectable()
export class DeleteDependencyService {
  constructor(private readonly prisma: PrismaService) {}

  // `tx` lets a caller run the check inside the same $transaction as its own UPDATE ... IsDeleted
  // = 1 write (same optional-tx pattern as approval.service.ts) so nothing can insert a new
  // dependency between the check and the delete.
  async checkDependencies(entityType: DeleteEntityType, id: number | string, tx?: Prisma.TransactionClient): Promise<DeleteDependencyResult> {
    const client: QueryClient = tx ?? this.prisma;
    let checks = CHECKS[entityType];
    const needed = [...new Set(checks.map((c) => c.requiresTable).filter((t): t is string => !!t))];
    if (needed.length) {
      const present = await client.$queryRaw<{ t: string }[]>(Prisma.sql`
        SELECT t FROM unnest(${needed}::text[]) t WHERE to_regclass('"' || t || '"') IS NOT NULL`);
      const ok = new Set(present.map((r) => r.t));
      checks = checks.filter((c) => !c.requiresTable || ok.has(c.requiresTable));
    }
    if (!checks.length) {
      return { entityType, entityId: id, blocked: false, dependencies: [] };
    }

    const selects = checks.map((c, i) => Prisma.sql`(${c.existsSql(id)}) as "c${Prisma.raw(String(i))}"`);
    const rows = await client.$queryRaw<Record<string, boolean>[]>(Prisma.sql`SELECT ${Prisma.join(selects)}`);
    const row = rows[0] ?? {};
    const dependencies = checks.map((c, i) => ({ label: c.label, blocked: Boolean(row[`c${i}`]) }));
    return { entityType, entityId: id, blocked: dependencies.some((d) => d.blocked), dependencies };
  }

  // Throws ConflictException (matches the app-wide convention — see roles.service.ts's
  // "Cannot delete system role" — reshaped by GlobalExceptionFilter into a clean 409 response,
  // never a raw SQL/Prisma error) when any dependency exists. No-op otherwise.
  async assertDeletable(entityType: DeleteEntityType, id: number | string, tx?: Prisma.TransactionClient): Promise<void> {
    const result = await this.checkDependencies(entityType, id, tx);
    if (!result.blocked) return;
    const blockingLabels = result.dependencies.filter((d) => d.blocked).map((d) => d.label);
    throw new ConflictException(
      `${ENTITY_LABELS[entityType]} cannot be deleted because related ${blockingLabels.join(', ')} records exist. ` +
        'Please delete all dependent transactions first.',
    );
  }
}
