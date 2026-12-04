// Browser harness for scripts/company-working-days.browser.test.mjs: the REAL Create Company dialog and the REAL
// company-details Working Days panel, in React.StrictMode. The API is stubbed by the test (window.__db keeps what
// is saved; every request is logged in window.__calls). `window.__mount(kind, props)` re-mounts a panel, as
// reopening the dialog does.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { CreateCompanyButton } from "@/app/[company]/(auth)/pages/companies/create-company-form";
import { WorkingDaysPanel } from "@/app/[company]/(auth)/pages/companies/working-days-panel";

const w = window as any;

function Panel({ companyId, own }: { companyId: string; own: boolean }) {
  // What "View company" shows: the company as loaded (its saved workingDays), updated in place after Save.
  const [saved, setSaved] = useState<number[] | undefined>(w.__db.companies[companyId]?.workingDays);
  return <WorkingDaysPanel companyId={companyId} own={own} saved={saved} onSaved={setSaved} />;
}

let root = createRoot(document.getElementById("root")!);
w.__mount = (kind: "create" | "panel", props: any = {}) => {
  root.unmount();
  root = createRoot(document.getElementById("root")!);
  root.render(
    <StrictMode>
      {kind === "create"
        ? <CreateCompanyButton onCreated={(c: any) => (w.__created = c)} trialDefaultDays={null} canInviteAdmin={false} />
        : <Panel key={Math.random()} companyId={props.companyId} own={!!props.own} />}
    </StrictMode>,
  );
};
