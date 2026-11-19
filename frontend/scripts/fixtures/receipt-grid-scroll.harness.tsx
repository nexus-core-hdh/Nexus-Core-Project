// Browser harness for scripts/receipt-grid-scroll.browser.test.mjs: mounts ONE Finance receipt /
// invoice form screen (window.__screen) inside the REAL app shell components (SidebarProvider →
// SidebarInset → ContentContainer, the app's single page scroller) with the app layout's own CSS
// variables — the same shell as invoice-grid-layout.harness.tsx — so the grid's scroll containers and
// heights are the running app's. Screens whose lines come from other records (Customer Receipt's
// outstanding invoices, Vendor Payment's outstanding bills) get 30 of them seeded into the screens'
// own in-memory mock stores first; the rest start as a new document and the test adds the lines.
import type { CSSProperties, ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { ContentContainer } from "@/app/[company]/(auth)/components/contentContainer";
import SalesInvoicePage from "@/app/[company]/(auth)/finance-erp/receivable/sales-invoices/page";
import CreditNotePage from "@/app/[company]/(auth)/finance-erp/receivable/credit-notes/page";
import SalesTaxInvoicePage from "@/app/[company]/(auth)/finance-erp/receivable/sales-tax-invoice/page";
import CustomerReceiptPage from "@/app/[company]/(auth)/finance-erp/receivable/customer-receipts/page";
import VendorPaymentPage from "@/app/[company]/(auth)/finance-erp/payable/vendor-payments/page";
import InventoryReceiptPage from "@/app/[company]/(auth)/finance-erp/inventory/receipt/page";
import SalesOrderPage from "@/app/[company]/(auth)/finance-erp/receivable/sales-orders/page";
import { createSalesInvoice, listSalesInvoicesSync } from "@/lib/finance-erp/receivable/sales-invoices";
import { createCustomerReceipt, newCustomerReceiptDraft } from "@/lib/finance-erp/receivable/customer-receipts";
import { createVendorBill } from "@/lib/finance-erp/payable/vendor-bills";
import { createVendorPayment } from "@/lib/finance-erp/payable/vendor-payments";
import { BANK_ACCOUNTS, VENDORS } from "@/lib/finance-erp/mock/master-data";

const SCREENS: Record<string, ComponentType> = {
  "sales-invoices": SalesInvoicePage,
  "credit-notes": CreditNotePage,
  "sales-tax-invoice": SalesTaxInvoicePage,
  "customer-receipts": CustomerReceiptPage,
  "vendor-payments": VendorPaymentPage,
  "inventory-receipt": InventoryReceiptPage,
  "sales-orders": SalesOrderPage, // control: not opted in
};

async function seed(screen: string): Promise<Record<string, string>> {
  const n = Array.from({ length: 30 }, (_, i) => i);
  if (screen === "customer-receipts") {
    const t = listSalesInvoicesSync()[0];
    await Promise.all(n.map(() => createSalesInvoice({ ...t, customerId: "c-1", paidAmount: 0, status: "Unpaid" })));
    const r = await createCustomerReceipt({ ...newCustomerReceiptDraft(), customerId: "c-1", amount: 1 });
    return { id: r.id };
  }
  if (screen === "vendor-payments") {
    const vendorId = VENDORS[0].id;
    await Promise.all(n.map((i) => createVendorBill({ vendorId, billDate: "2026-09-01", dueDate: "2026-10-01", referenceInvoice: `REF-${i}`, amount: 1000 + i, paidAmount: 0, approvalStatus: "Approved" } as never)));
    const p = await createVendorPayment({ date: "2026-09-02", vendorId, accountId: BANK_ACCOUNTS[0].id, amount: 1, paymentMethod: "Bank Transfer", reference: "", notes: "", allocations: [] });
    return { id: p.id };
  }
  return {};
}

// As WorkspaceTabBar sets it while tabs are open.
document.documentElement.style.setProperty("--workspace-tab-bar-height", "2.5rem");

// The same variables as app/[company]/(auth)/layout.tsx.
const LAYOUT_VARS = {
  "--sidebar-width": "calc(var(--spacing) * 68)",
  "--header-height": "calc(var(--spacing) * 14)",
  "--content-padding": "calc(var(--spacing) * 4)",
  "--content-margin": "calc(var(--spacing) * 2)",
  "--content-full-height":
    "calc(100vh - var(--header-height) - var(--workspace-tab-bar-height, 0px) - (var(--content-padding) * 2) - (var(--content-margin) * 2))",
} as CSSProperties;

const w = window as unknown as { __screen: string; __params: Record<string, string>; __ready: boolean };
const Screen = SCREENS[w.__screen];
seed(w.__screen).then((params) => {
  w.__params = params;
  createRoot(document.getElementById("root")!).render(
    <SidebarProvider style={LAYOUT_VARS}>
      <div className="peer w-0" data-variant="inset" data-state="expanded" />
      <SidebarInset>
        <header data-testid="site-header" className="flex h-(--header-height) shrink-0 border-b" />
        <div data-testid="tab-bar" className="h-10 border-b" />
        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          <ContentContainer>
            <div id="screen"><Screen /></div>
          </ContentContainer>
        </div>
      </SidebarInset>
    </SidebarProvider>,
  );
  w.__ready = true;
});
