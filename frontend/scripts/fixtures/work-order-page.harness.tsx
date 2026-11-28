// Browser-test harness: the REAL Work Order page, rendered inside React.StrictMode exactly as `next dev`
// (App Router) renders every page — so mount effects run twice, as they do for users in development.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import WorkOrderPage from "@/app/[company]/(auth)/legacy-erp/work-orders/page";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div id="screen"><WorkOrderPage /></div>
  </StrictMode>,
);
