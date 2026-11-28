// Browser harness for scripts/requirements-shared-record.browser.test.mjs: the REAL Requirements
// ReportGrid (fabric-yarn-requirements/_components/report-grid.tsx) wired the way the Requirements
// screen wires it (selectedId / onRowClick by row id), fed window.__rows (getSavedRequirements' rows).
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ReportGrid } from "@/app/[company]/(auth)/legacy-erp/fabric-yarn-requirements/_components/report-grid";

const w = window as any;
const columns = [
  { key: "inventoryCode", label: "Code", render: (r: any) => r.inventoryCode },
  { key: "colorName", label: "Material Color", render: (r: any) => r.colorName },
  { key: "variant2", label: "Production Color", render: (r: any) => r.variant2 },
  { key: "quantity", label: "Requirement", render: (r: any) => String(r.quantity) },
];

function App() {
  const [selectedId, setSelectedId] = useState<string | number | null>(null);
  w.__selected = selectedId;
  return (
    <div id="screen">
      <ReportGrid storageKey="requirementsGridTest" columns={columns as any} rows={w.__rows} selectedId={selectedId}
        onRowClick={(r: any) => setSelectedId(r.id)} emptyLabel="none" />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
