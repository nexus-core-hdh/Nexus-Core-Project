// Browser-test harness for scripts/sample-card-flow.browser.test.mjs: the REAL Sample Card page
// (app/[company]/(auth)/plm/sample-cards/page.tsx — General tab, schedule sidebar, Start Sampling Flow wizard)
// in React.StrictMode, as `next dev` renders it. The test's fake backend schedules with the REAL shared
// scheduler (lib/plm/sample-flow-schedule.ts, exposed below) — the same rules the server applies on save.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import SampleCardPage from "@/app/[company]/(auth)/plm/sample-cards/page";
import { computeSchedule } from "@/lib/plm/sample-flow-schedule";

(window as any).__computeSchedule = computeSchedule;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div id="screen"><SampleCardPage /></div>
  </StrictMode>,
);
