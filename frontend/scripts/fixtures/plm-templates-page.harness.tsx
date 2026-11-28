// Browser-test harness: the REAL PLM Template form (/plm/templates/editor), rendered standalone inside
// React.StrictMode exactly as `next dev` (App Router) renders every page — so mount effects run twice, as
// they do for users in development. `window.__search` is the page's query string (e.g. "id=tpl-1&mode=edit"
// = a saved template opened from the PLM Templates list); the test stubs next/navigation to read it.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import PlmTemplateForm from "@/app/[company]/(auth)/plm/templates/editor/page";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div id="screen"><PlmTemplateForm /></div>
  </StrictMode>,
);
