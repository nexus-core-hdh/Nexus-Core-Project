// Browser harness for the "lines grid layout" tests in scripts/invoice.browser.test.mjs: mounts the
// REAL Invoice screen inside the REAL app shell components (SidebarProvider → SidebarInset →
// ContentContainer, the app's single page scroller) with the app layout's own CSS variables, so the
// test page (styled with the app's compiled globals.css) has the same scroll containers and heights
// as the running app. The site header and workspace tab bar are stand-ins of their real heights
// (h-(--header-height), h-10); the sidebar is a zero-width peer so the inset keeps its real margins.
import type { CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { ContentContainer } from "@/app/[company]/(auth)/components/contentContainer";
import InvoicePage from "@/app/[company]/(auth)/legacy-erp/receipt-invoices/page";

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

createRoot(document.getElementById("root")!).render(
  <SidebarProvider style={LAYOUT_VARS}>
    <div className="peer w-0" data-variant="inset" data-state="expanded" />
    <SidebarInset>
      <header data-testid="site-header" className="flex h-(--header-height) shrink-0 border-b" />
      <div data-testid="tab-bar" className="h-10 border-b" />
      <div className="flex min-w-0 min-h-0 flex-1 flex-col">
        <ContentContainer>
          <div id="screen"><InvoicePage /></div>
        </ContentContainer>
      </div>
    </SidebarInset>
  </SidebarProvider>,
);
