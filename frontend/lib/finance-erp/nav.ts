import type { NavGroup } from "@/components/layout/sidebar/nav-main";
import {
  LayoutDashboardIcon, ClipboardList, ArrowDownToLine, ArrowUpFromLine,
  ShoppingCart, FileText, Receipt, FileMinus, Wallet, BookUser, HandCoins, Percent,
  ClipboardCheck, FileSpreadsheet, FileX2, Landmark, Users2, ScrollText, ReceiptText,
  Boxes, Tags, CalendarClock, ArrowRightLeft, TrendingUp, Wrench,
  BookOpen, BookText, Scale, Building2, Network, LineChart, PiggyBank, Waves, FileBarChart,
  UsersRound, Building, SlidersHorizontal, ListOrdered, GitBranch,
  CreditCard,
} from "lucide-react";

const BASE = "/finance-erp";

/** Finance menu entries that open an existing, functional Legacy ERP screen instead of the
 *  Finance demo screen (Finance menu migration, Phase A). Each href is EXACTLY the href of that
 *  screen's own MenuItem row ("1 - Purchase Order"; "Inventory Receipts › 2 - Purchase Receipt"),
 *  so the screen index (de-duplicated by href), permission checks (by href) and tab titles all
 *  resolve to the one legacy screen. The demo routes (/finance-erp/payable/purchase-orders(-list),
 *  /finance-erp/inventory/receipt(-list)) stay in place, just no longer linked from this menu. */
export const FINANCE_LEGACY_DESTINATIONS = {
  purchaseOrder: "/legacy-erp/purchase-orders-list",
  /** Inventory Receipts list, receipt type 2 = Purchase Receipt (purchase GRN). */
  purchaseReceipt: "/legacy-erp/inventory-receipts-list?receiptType=2",
  /** Phase B — Receipt Invoices list, type 2 = Purchase Receipt Invoice ("Invoices › 2 - Purchase
   *  Receipt Invoice"). Labelled "Purchase Invoice" in this menu: PO → receipt quantities are
   *  checked (Pending Orders import), but no PO / GRN / invoice price, amount, tax or tolerance
   *  matching exists, so the menu doesn't promise "GRN Matching". */
  purchaseInvoice: "/legacy-erp/receipt-invoices-list?receiptType=2",
} as const;

/** The complete Finance module navigation tree (spec section 11). Merged additively into the
 *  sidebar's nav groups in nav-main.tsx — see mergeFinanceErpModule — so it appears regardless of
 *  what the backend's own menu-items API returns (this module has no backend entries yet). */
export const FINANCE_ERP_NAV_GROUP: NavGroup = {
  title: "Finance",
  items: [
    { title: "Dashboard", href: BASE, icon: LayoutDashboardIcon },
    {
      title: "Inventory Management",
      href: "#",
      icon: Boxes,
      items: [
        { title: "Demand", href: `${BASE}/inventory/demand-list`, icon: ClipboardList },
        { title: "Receipt", href: FINANCE_LEGACY_DESTINATIONS.purchaseReceipt, icon: ArrowDownToLine },
        { title: "Issuance", href: `${BASE}/inventory/issuance-list`, icon: ArrowUpFromLine },
      ],
    },
    {
      title: "Payable",
      href: "#",
      icon: HandCoins,
      items: [
        { title: "Purchase Order", href: FINANCE_LEGACY_DESTINATIONS.purchaseOrder, icon: ShoppingCart },
        { title: "Purchase Invoice", href: FINANCE_LEGACY_DESTINATIONS.purchaseInvoice, icon: FileText },
        { title: "Vendor Bills", href: `${BASE}/payable/vendor-bills-list`, icon: Receipt },
        { title: "Debit Note", href: `${BASE}/payable/debit-notes-list`, icon: FileMinus },
        { title: "Vendor Payments", href: `${BASE}/payable/vendor-payments-list`, icon: Wallet },
        { title: "Vendor Ledger", href: `${BASE}/payable/vendor-ledger`, icon: BookUser },
        { title: "Advance to Suppliers", href: `${BASE}/payable/advances`, icon: HandCoins },
        { title: "WHT on Purchases", href: `${BASE}/payable/wht`, icon: Percent },
      ],
    },
    {
      title: "Receivable",
      href: "#",
      icon: TrendingUp,
      items: [
        { title: "Sales Order", href: `${BASE}/receivable/sales-orders-list`, icon: ClipboardCheck },
        { title: "Sales Invoice", href: `${BASE}/receivable/sales-invoices-list`, icon: FileSpreadsheet },
        { title: "Credit Note", href: `${BASE}/receivable/credit-notes-list`, icon: FileX2 },
        { title: "Customer Payments / Receipts", href: `${BASE}/receivable/customer-receipts-list`, icon: Landmark },
        { title: "Customer Ledger", href: `${BASE}/receivable/customer-ledger`, icon: Users2 },
        { title: "Aging Report", href: `${BASE}/receivable/aging-report`, icon: CalendarClock },
        { title: "Advance from Customers", href: `${BASE}/receivable/advances`, icon: PiggyBank },
        { title: "Sales Tax Invoice", href: `${BASE}/receivable/sales-tax-invoice-list`, icon: ReceiptText },
      ],
    },
    {
      title: "Fixed Assets",
      href: "#",
      icon: Building2,
      items: [
        { title: "Asset Register", href: `${BASE}/fixed-assets/register-list`, icon: ScrollText },
        { title: "Asset Categories", href: `${BASE}/fixed-assets/categories`, icon: Tags },
        { title: "Depreciation Schedule", href: `${BASE}/fixed-assets/depreciation-schedule`, icon: LineChart },
        { title: "Asset Transfer / Disposal", href: `${BASE}/fixed-assets/transfer-disposal`, icon: ArrowRightLeft },
        { title: "Asset Revaluation", href: `${BASE}/fixed-assets/revaluation`, icon: Scale },
        { title: "Maintenance Log", href: `${BASE}/fixed-assets/maintenance-log`, icon: Wrench },
      ],
    },
    {
      title: "General Ledger",
      href: "#",
      icon: BookOpen,
      items: [
        { title: "Chart of Accounts", href: `${BASE}/general-ledger/chart-of-accounts`, icon: Network },
        // GL Receipts (journal vouchers) — the real GL_Receipt tables; replaced the former
        // frontend-only "Journal Entries" mock screens.
        { title: "GL Receipts", href: `${BASE}/general-ledger/gl-receipts-list`, icon: BookText },
        // Bank Receipts — the real FI_BankReceipt tables (all receipt types in one list).
        { title: "Bank Receipts", href: `${BASE}/general-ledger/bank-receipts-list`, icon: Landmark },
        // Current Account Receipts — the real FI_Receipt tables (all configured receipt types in one list).
        { title: "Current Account Receipts", href: `${BASE}/general-ledger/current-account-receipts-list`, icon: Wallet },
        // Bank Cards / Bank Account Cards — the real FI_Bank / FI_BankAccount masters.
        { title: "Bank Cards", href: `${BASE}/general-ledger/bank-cards-list`, icon: Building2 },
        { title: "Bank Account Cards", href: `${BASE}/general-ledger/bank-account-cards-list`, icon: CreditCard },
        { title: "Ledger / Trial Balance", href: `${BASE}/general-ledger/ledger-trial-balance`, icon: Scale },
        { title: "Bank Reconciliation", href: `${BASE}/general-ledger/bank-reconciliation`, icon: Waves },
        { title: "Cost Centers", href: `${BASE}/general-ledger/cost-centers`, icon: GitBranch },
        {
          title: "Financial Statements",
          href: "#",
          icon: FileBarChart,
          items: [
            { title: "Profit & Loss", href: `${BASE}/general-ledger/financial-statements/profit-loss` },
            { title: "Balance Sheet", href: `${BASE}/general-ledger/financial-statements/balance-sheet` },
            { title: "Cash Flow", href: `${BASE}/general-ledger/financial-statements/cash-flow` },
          ],
        },
        {
          title: "Tax Reports",
          href: "#",
          icon: Percent,
          items: [
            { title: "Sales Tax", href: `${BASE}/general-ledger/tax-reports/sales-tax` },
            { title: "WHT", href: `${BASE}/general-ledger/tax-reports/wht` },
          ],
        },
      ],
    },
    {
      title: "Finance Settings",
      href: "#",
      icon: SlidersHorizontal,
      items: [
        // The ERP-wide Users & Roles (Administration) — the old Finance mock screen is no longer linked.
        { title: "Users & Roles", href: "/administration/users-roles", icon: UsersRound },
        { title: "Company Profile / Multi-Branch", href: `${BASE}/settings/company-profile`, icon: Building },
        { title: "Tax Configuration", href: `${BASE}/settings/tax-configuration`, icon: Percent },
        { title: "Numbering Series", href: `${BASE}/settings/numbering-series`, icon: ListOrdered },
        { title: "Approval Workflows", href: `${BASE}/settings/approval-workflows`, icon: GitBranch },
      ],
    },
  ],
};

/** Additive merge, same pattern as mergeAdministrationExtras in nav-main.tsx: folds the complete
 *  Finance ERP tree into the sidebar's "Finance" group. Runs on both the API-loaded menu tree and
 *  the static defaultNavItems fallback, since the backend has no menu-items rows for most of this
 *  module yet (frontend-only phase — see spec section 20).
 *
 *  IMPORTANT: this appends into an existing "Finance" group rather than skipping when one is
 *  found. The live backend already seeds a real "Finance" menu group (confirmed via `GET
 *  /menu-items`, independent of the smaller placeholder in prisma/seed.ts which is stale/unused
 *  here) containing 5 legacy items — Finance Overview (/finance), Payment Dashboard
 *  (/payment), Transactions, Customer Payments and Supplier Payments
 *  (/payment/*). An earlier version of this function returned early whenever ANY group
 *  named "Finance" existed, which silently dropped this entire 40+ screen tree for every real
 *  (DB-backed) menu load — the module only ever appeared when the backend menu API returned
 *  nothing at all, which is never true for a real logged-in session. Appending instead of
 *  skipping, and de-duplicating by href (favoring our own tree, which happens to have no href
 *  collisions with those 5 legacy items), fixes that while keeping every existing item intact
 *  and already correctly labeled — no relabeling needed. */
export function mergeFinanceErpModule(groups: NavGroup[]): NavGroup[] {
  const existing = groups.find((g) => g.title === "Finance");
  if (!existing) return [...groups, FINANCE_ERP_NAV_GROUP];

  const existingHrefs = new Set(existing.items.map((i) => i.href));
  const newItems = FINANCE_ERP_NAV_GROUP.items.filter((i) => !existingHrefs.has(i.href));

  // Our own items lead (so the module button's icon — findModuleIcon takes the first icon found
  // in the tree — resolves to our Dashboard icon, not whatever a legacy item happens to carry);
  // the pre-existing legacy items are appended after, unchanged.
  return groups.map((g) =>
    g.title === "Finance" ? { ...g, items: [...newItems, ...existing.items] } : g,
  );
}
