"use client";

// Production Tracking → Line-wise Grand Gantt (approved line schedules across orders).
import { Suspense } from "react";
import { LineGanttScreen } from "@/components/production-tracking/line-tna/grand-gantt";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <LineGanttScreen />
    </Suspense>
  );
}
