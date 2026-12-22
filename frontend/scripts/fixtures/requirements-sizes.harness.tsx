// Browser harness for scripts/requirements-sizes.browser.test.mjs: mounts the REAL Fabric / Yarn /
// Trim Requirements page (legacy-erp/fabric-yarn-requirements/page.tsx) for one Work Order. The data
// API and the workspace hooks are stubbed by the test (window.__req holds the server's answers).
import { createRoot } from "react-dom/client";
import Page from "@/app/[company]/(auth)/legacy-erp/fabric-yarn-requirements/page";

createRoot(document.getElementById("root")!).render(<div id="screen" style={{ width: 1400 }}><Page /></div>);
