// Browser-test harness: the REAL Work Orders list page, inside React.StrictMode as `next dev` renders it.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import WorkOrdersListPage from "@/app/[company]/(auth)/legacy-erp/work-orders-list/page";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div id="screen"><WorkOrdersListPage /></div>
  </StrictMode>,
);
