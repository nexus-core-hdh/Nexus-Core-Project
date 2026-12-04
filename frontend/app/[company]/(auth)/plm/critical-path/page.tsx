"use client";

// PLM → Critical Path Chart.
//   • Style Card Chart (default): Style Cards × processes from the saved Sampling Flows (read-only; Start =
//     the flow's Request Task for the selected task; Close closes the tab) — _components/style-card-chart.tsx.
//   • Critical Paths: the original one-path Gantt (CriticalPath / CriticalPathTask) — _components/critical-path-gantt.tsx.
import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GanttChartSquare } from "lucide-react";
import { StyleCardChart } from "./_components/style-card-chart";
import { CriticalPathGantt } from "./_components/critical-path-gantt";

export default function CriticalPathPage() {
  const [tab, setTab] = useState("chart");
  return (
    <div className="flex h-full min-h-[640px] flex-col gap-3 p-4 lg:p-6" data-critical-path-page>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-primary/15 to-primary/5 ring-1 ring-primary/10">
            <GanttChartSquare className="h-4.5 w-4.5 text-primary" />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Style Card Critical Path Chart</h1>
            <p className="text-xs text-muted-foreground">Planned and actual dates of every active Sampling Flow, by process.</p>
          </div>
        </div>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-3">
        <TabsList className="w-fit">
          <TabsTrigger value="chart">Style Card Chart</TabsTrigger>
          <TabsTrigger value="paths">Critical Paths</TabsTrigger>
        </TabsList>
        <TabsContent value="chart" className="flex min-h-0 flex-1 flex-col">
          <StyleCardChart />
        </TabsContent>
        <TabsContent value="paths">
          <CriticalPathGantt />
        </TabsContent>
      </Tabs>
    </div>
  );
}
