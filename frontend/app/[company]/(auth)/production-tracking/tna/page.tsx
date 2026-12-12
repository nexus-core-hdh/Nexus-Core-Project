"use client";

// Production Tracking → Production TNA (Time & Action).
import { Suspense } from "react";
import { ProductionTnaScreen } from "@/components/production-tracking/tna/tna-screen";

export default function Page() {
  // useSearchParams (the open TNA is kept in ?id=) needs a Suspense boundary in the App Router.
  return (
    <Suspense fallback={null}>
      <ProductionTnaScreen />
    </Suspense>
  );
}
