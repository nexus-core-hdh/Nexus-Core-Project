"use client";

// Production Tracking → Order Lifecycle Details: pick one order (search by order no, customer or
// style) and see its complete journey — the same lifecycle the Multi-Order Progress row expands.
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, type OrderSnapshot } from "@/lib/production-tracking/types";
import { ErrorState, PageHeader, StatusBadge, usePrint, useReport } from "./shared";
import { OrderLifecycle } from "./order-lifecycle";
import { Button } from "@/components/ui/button";
import { Printer, Route, Search } from "lucide-react";

export function LifecyclePage() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    const v = Number(sessionStorage.getItem("pt-lifecycle-order"));
    return Number.isInteger(v) && v > 0 ? v : null;
  });
  const { ref, print } = usePrint();
  useEffect(() => { const t = setTimeout(() => setQ(search), 350); return () => clearTimeout(t); }, [search]);
  useEffect(() => { if (selected) sessionStorage.setItem("pt-lifecycle-order", String(selected)); }, [selected]);
  // Another screen (Production TNA → TNA vs Actual → Lifecycle) asks an already-open Lifecycle tab to show an order.
  useEffect(() => {
    const pick = (e: Event) => { const id = Number((e as CustomEvent).detail); if (Number.isInteger(id) && id > 0) setSelected(id); };
    window.addEventListener("pt-lifecycle-select", pick);
    return () => window.removeEventListener("pt-lifecycle-select", pick);
  }, []);
  const { data, loading, error, reload } = useReport<{ rows: OrderSnapshot[]; total: number }>(
    () => productionTrackingApi.orders({ search: q, pageSize: 30, sort: "orderDate", dir: "desc" }) as any, [q],
  );
  return (
    <div ref={ref} className="flex flex-col gap-3 p-4 lg:p-6" data-pt-page="lifecycle">
      <PageHeader icon={Route} title="Order Lifecycle Details" subtitle="One order's journey through every stage — planned and actual quantities and dates.">
        <Button size="sm" variant="outline" className="pt-no-print h-8 text-xs" onClick={print} disabled={!selected}><Printer className="mr-1 h-3.5 w-3.5" />Print</Button>
      </PageHeader>
      <div className="grid gap-3 lg:grid-cols-[280px_1fr]">
        <aside className="pt-no-print rounded-xl border bg-card p-2 shadow-sm">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 pl-7 text-xs" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Order, customer or style…" aria-label="Find an order" data-lifecycle-search />
          </div>
          {!data && loading ? <Skeleton className="h-40" /> : !data ? <ErrorState error={error} onRetry={reload} /> : data.rows.length === 0 ? (
            <p className="p-3 text-center text-xs text-muted-foreground">No orders found.</p>
          ) : (
            <ul className="max-h-[70vh] space-y-1 overflow-auto" data-lifecycle-orders>
              {data.rows.map((o) => (
                <li key={o.id}>
                  <button type="button" onClick={() => setSelected(o.id)} className={cn("w-full rounded-lg border px-2 py-1.5 text-left text-xs hover:bg-muted/50", selected === o.id && "border-blue-600 bg-blue-50 dark:bg-blue-950/30")} data-lifecycle-order={o.id}>
                    <div className="flex items-center justify-between gap-2"><span className="font-semibold">{o.workOrderNo ?? `#${o.id}`}</span><StatusBadge status={o.status} /></div>
                    <div className="truncate text-muted-foreground">{o.customer.name ?? "—"} · {o.style.code ?? o.style.name ?? "—"}</div>
                    <div className="text-[11px] text-muted-foreground">Target {fmtDate(o.deliveryDate)} · {o.completion != null ? `${o.completion}%` : "—"}</div>
                  </button>
                </li>
              ))}
              {data.total > data.rows.length && <li className="px-2 py-1 text-[11px] text-muted-foreground">Showing the newest {data.rows.length} of {data.total} — search to narrow.</li>}
            </ul>
          )}
        </aside>
        <main className="min-w-0 rounded-xl border bg-card p-3 shadow-sm">
          {selected ? <OrderLifecycle key={selected} orderId={selected} /> : <p className="py-16 text-center text-sm text-muted-foreground" data-lifecycle-none>Choose an order on the left.</p>}
        </main>
      </div>
    </div>
  );
}
