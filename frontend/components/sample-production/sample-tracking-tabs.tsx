"use client";

// PLM → Sample Management → Sample Production Tracking, with three views (user decision 2026-12-14: the new tabs are
// ADDED; the Sample Tracking Dashboard stays exactly as it was):
//   • Dashboard — the existing Sample Tracking Dashboard (sample-tracking.tsx).
//   • TNA Sheet — one row per sample, a column group per process, Excel export (sample-tna-sheet.tsx).
//   • Gantt Chart — planned vs actual bars per process (sample-gantt.tsx).
// Each tab mounts on first visit and stays mounted, so switching back keeps its filters. A Re-plan on the Sheet / Gantt
// reloads the others.
import { useEffect, useState } from "react";
import { CalendarRange, LayoutDashboard, Table2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { loadSampleProductionAccess } from "@/lib/sample-production/nav";
import type { SampleProductionAccess } from "@/lib/sample-production/api";
import { SampleTracking } from "./sample-tracking";
import { SampleTnaSheet } from "./sample-tna-sheet";
import { SampleGantt } from "./sample-gantt";

type View = "dashboard" | "sheet" | "gantt";
const VIEWS: { key: View; label: string; icon: typeof Table2 }[] = [
  { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { key: "sheet", label: "TNA Sheet", icon: Table2 },
  { key: "gantt", label: "Gantt Chart", icon: CalendarRange },
];

export function SampleTrackingTabs() {
  const [access, setAccess] = useState<SampleProductionAccess | null>(null);
  const [view, setView] = useState<View>("dashboard");
  const [seen, setSeen] = useState<Set<View>>(new Set(["dashboard"]));
  const [focus, setFocus] = useState<{ flowId: string; n: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { let live = true; void loadSampleProductionAccess().then((a) => { if (live) setAccess(a); }); return () => { live = false; }; }, []);

  const go = (v: View) => { setView(v); setSeen((s) => (s.has(v) ? s : new Set([...s, v]))); };
  const openSample = (flowId: string) => { setFocus((f) => ({ flowId, n: (f?.n ?? 0) + 1 })); go("dashboard"); };
  const changed = () => setReloadKey((k) => k + 1);

  // Without read access the Dashboard shows its own "no access" message and there are no tabs. The Dashboard keeps
  // one position in the tree, so it is never remounted when access arrives.
  const tabs = !!access?.read;
  return (
    <div className="flex flex-col bg-muted/30" data-sample-tracking-tabs>
      {tabs && <div className="px-4 pt-4">
        <div className="inline-flex rounded-lg border bg-card p-1 shadow-sm" role="tablist" aria-label="Sample tracking views">
          {VIEWS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => go(key)} data-sp-view={key}
              className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                view === key ? "bg-blue-600 text-white shadow-sm" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              <Icon className="h-4 w-4" />{label}
            </button>
          ))}
        </div>
      </div>}
      <div hidden={view !== "dashboard"}><SampleTracking focus={focus} reloadKey={reloadKey} /></div>
      {tabs && access && seen.has("sheet") && (
        <div hidden={view !== "sheet"} className="p-4">
          <SampleTnaSheet access={access} reloadKey={reloadKey} onOpenSample={openSample} onChanged={changed} />
        </div>
      )}
      {tabs && access && seen.has("gantt") && (
        <div hidden={view !== "gantt"} className="p-4">
          <SampleGantt access={access} reloadKey={reloadKey} onOpenSample={openSample} onChanged={changed} />
        </div>
      )}
    </div>
  );
}
