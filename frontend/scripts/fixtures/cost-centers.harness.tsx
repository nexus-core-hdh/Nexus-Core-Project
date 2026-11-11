// Browser harness for scripts/cost-centers.browser.test.mjs: mounts the REAL Cost Centers screen
// (finance-erp/general-ledger/cost-centers/page.tsx) against an in-memory API shaped like the
// generic Master Lookup endpoints for "cost-center" (legacy-master-lookup.service.ts: list /
// create / update / delete; see the test's STUBS). window.__open(params) remounts it with those
// search params (e.g. { mode: "lookup", requestId: "r1" } — opened from a GL Receipt line). No database.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import CostCentersPage from "@/app/[company]/(auth)/finance-erp/general-ledger/cost-centers/page";

const w = window as any;
let generation = 0;

function App() {
  const [n, setN] = useState(0);
  w.__open = (params: Record<string, string> = {}) => {
    const gen = ++generation;
    w.__params = params;
    setN(0);
    setTimeout(() => setN(gen), 30);
    return gen;
  };
  return <div id="screen" data-gen={n}>{n > 0 && <CostCentersPage key={n} />}</div>;
}

createRoot(document.getElementById("root")!).render(<App />);
