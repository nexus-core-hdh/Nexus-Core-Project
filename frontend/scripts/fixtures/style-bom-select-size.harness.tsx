// Browser harness for scripts/style-bom-select-size.browser.test.mjs: mounts the REAL Style Card BOM
// tab (bom-tab.tsx) with a card whose sizes are window.__card.sizes, against an in-memory StyleBomLine
// store (window.__db.lines; @/lib/nexuscore-api is stubbed by the test). window.__open() remounts it,
// i.e. a reload from what was last saved.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BomTab } from "@/app/[company]/(auth)/plm/style-cards/[id]/_components/bom-tab";

const w = window as any;

function App() {
  const [n, setN] = useState(1);
  w.__open = () => { setN(0); setTimeout(() => setN((x) => x + 1 || 1), 30); };
  return (
    <div id="screen" data-n={n}>
      {n > 0 && <BomTab key={n} styleCardId="sc-1" card={{ id: "sc-1", bomRouteCardId: null, routeCode: "", embroideryRoute: "", cmtPrice: 0, runningQuantity: 0, sizes: w.__card.sizes }} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
