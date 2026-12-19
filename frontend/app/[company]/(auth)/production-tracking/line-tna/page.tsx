"use client";

// Production Tracking → Line-wise TNA: allocate a Production Order to lines and approve each line's schedule.
import { Suspense } from "react";
import { LineTnaScreen } from "@/components/production-tracking/line-tna/allocation-screen";

export default function Page() {
  // The open order is read from ?wo= (useSearchParams needs a Suspense boundary in the App Router).
  return (
    <Suspense fallback={null}>
      <LineTnaScreen />
    </Suspense>
  );
}
