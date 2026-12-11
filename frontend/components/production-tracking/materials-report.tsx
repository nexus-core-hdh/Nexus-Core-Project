"use client";

// Production Tracking → Material Planning & Availability: the Yarn / Fabric / Trim requirement of every
// filtered order (the Requirements screen's own figures — saved, else calculated live from the BOM)
// against what was purchase-ordered and received. Per order × material, and per material across the
// orders; totals per unit (Kg and Bag are never added).
//   To Receive = Required − Received; Not Ordered = Required − Ordered (never below 0)
//   Available = Received ≥ Required; On Order = Ordered ≥ Required; otherwise Short
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { productionTrackingApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";
import { fmtDate, fmtQty } from "@/lib/production-tracking/types";
import { ErrorState, FilterBar, PageHeader, usePrint, useReport, useTrackingFilters } from "./shared";
import { AlertTriangle, CheckCircle2, Clock, PackageSearch } from "lucide-react";

type Availability = "available" | "on-order" | "short";
type Material = "all" | "yarn" | "fabric" | "trim";
const MATERIAL_NAME: Record<"yarn" | "fabric" | "trim", string> = { yarn: "Yarn", fabric: "Fabric", trim: "Trim" };
interface Line {
  workOrderId: number; workOrderNo: string | null; customer: string | null; style: string | null; deliveryDate: string | null;
  material: "yarn" | "fabric" | "trim"; code: string | null; name: string | null; unit: string | null; colors: string | null; source: string | null;
  required: number; ordered: number; received: number; toReceive: number; notOrdered: number; onOrder: number; availability: Availability;
  stock?: number | null; stockUnit?: string | null;
}
interface Item { material: "yarn" | "fabric" | "trim"; code: string | null; name: string | null; unit: string | null; stock?: number | null; stockUnit?: string | null; orders: number; required: number; ordered: number; received: number; toReceive: number; notOrdered: number; short: number }
interface UnitTotal { unit: string; required: number; received: number; ordered: number; notOrdered: number }
interface MaterialsResult {
  today: string; truncated: boolean; warnings: string[];
  summary: { orders: number; lines: number; available: number; onOrder: number; short: number; yarn: UnitTotal[]; fabric: UnitTotal[]; trim?: UnitTotal[] };
  items: Item[]; lines: Line[];
}

const AVAIL: Record<Availability, { label: string; cls: string; icon: typeof CheckCircle2 }> = {
  available: { label: "Available", cls: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/40 dark:text-emerald-300", icon: CheckCircle2 },
  "on-order": { label: "On Order", cls: "bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/40 dark:text-blue-300", icon: Clock },
  short: { label: "Short", cls: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/40 dark:text-red-300", icon: AlertTriangle },
};

/** Available Stock cell: the item's Stock on Hand; its unit is shown only when it isn't the line's unit (no conversion). */
function StockCell({ stock, stockUnit, unit, className }: { stock?: number | null; stockUnit?: string | null; unit: string | null; className: string }) {
  const other = stock != null && stockUnit && stockUnit !== unit;
  return (
    <td className={cn(className, "text-right tabular-nums", stock != null && stock > 0 && "text-emerald-700 dark:text-emerald-300")} data-stock title={other ? `In ${stockUnit} — no conversion to ${unit ?? "this unit"} on the item` : undefined}>
      {stock == null ? "—" : <>{fmtQty(stock)}{other && <span className="ml-1 text-[10px] text-muted-foreground">{stockUnit}</span>}</>}
    </td>
  );
}

function AvailBadge({ a }: { a: Availability }) {
  const t = AVAIL[a];
  return <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", t.cls)} data-availability={a}><t.icon className="h-3 w-3" />{t.label}</span>;
}

export function MaterialsReport() {
  const filters = useTrackingFilters("materials");
  const { ref, print } = usePrint();
  const [material, setMaterial] = useState<Material>("all");
  const [avail, setAvail] = useState<Availability | "all">("all");
  const [view, setView] = useState<"orders" | "items">("orders");
  const { data, loading, error, reload } = useReport<MaterialsResult>(
    () => productionTrackingApi.materials({ ...filters.params, material }) as Promise<MaterialsResult>, [filters.params, material],
  );
  const lines = useMemo(() => (data?.lines ?? []).filter((l) => avail === "all" || l.availability === avail), [data, avail]);
  const th = "sticky top-0 z-10 bg-[#0f2a5c] px-2 py-2 text-left text-[11px] font-semibold text-white whitespace-nowrap";
  const num = cn(th, "text-right");
  const td = "border-b px-2 py-1.5 align-middle";
  const seg = (active: boolean) => cn("h-7 rounded-md px-2.5 text-xs", active ? "bg-blue-700 text-white hover:bg-blue-800" : "bg-transparent text-foreground hover:bg-muted");

  return (
    <div ref={ref} className="flex h-full flex-col gap-3 overflow-y-auto p-4 lg:p-6" data-pt-page="materials">
      <PageHeader icon={PackageSearch} title="Material Planning & Availability" subtitle="Yarn, fabric and trims required by the selected orders against what was purchase-ordered and received.">
        <div className="pt-no-print flex items-center gap-1 rounded-lg border bg-card p-1" role="group" aria-label="Material">
          {(["all", "yarn", "fabric", "trim"] as Material[]).map((m) => (
            <Button key={m} size="sm" variant="ghost" className={seg(material === m)} onClick={() => setMaterial(m)} aria-pressed={material === m} data-material={m}>
              {m === "all" ? "All" : MATERIAL_NAME[m]}
            </Button>
          ))}
        </div>
      </PageHeader>
      <FilterBar filters={filters} stageOptions={[]} onPrint={print} loading={loading} onRefresh={reload} exportExtra={{ report: "materials", material }} />
      {data?.truncated && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="note">More than 2,000 orders match — only the newest 2,000 are included.</div>}
      {!!data?.warnings.length && <div className="rounded border border-amber-300/60 bg-amber-50 px-3 py-1.5 text-xs text-amber-900" role="alert">{data.warnings.join(" · ")}</div>}

      {!data && loading ? (
        <div className="grid gap-3 md:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : !data ? <ErrorState error={error} onRetry={reload} /> : (
        <>
          <div className="grid shrink-0 gap-3 md:grid-cols-3 xl:grid-cols-6" data-pt-material-kpis>
            {(["short", "on-order", "available"] as Availability[]).map((a) => {
              const n = a === "short" ? data.summary.short : a === "on-order" ? data.summary.onOrder : data.summary.available;
              const t = AVAIL[a];
              return (
                <button key={a} type="button" onClick={() => setAvail(avail === a ? "all" : a)} aria-pressed={avail === a}
                  className={cn("flex items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-sm hover:border-blue-400", avail === a && "border-blue-600 ring-2 ring-blue-600/30")} data-kpi={a}>
                  <span className={cn("flex h-9 w-9 items-center justify-center rounded-lg ring-1", t.cls)}><t.icon className="h-4 w-4" /></span>
                  <span><span className="block text-xl font-bold tabular-nums">{n}</span><span className="text-xs text-muted-foreground">{t.label} material line{n === 1 ? "" : "s"}</span></span>
                </button>
              );
            })}
            {(["yarn", "fabric", "trim"] as const).map((m) => (
              <div key={m} className="rounded-xl border bg-card p-3 text-xs shadow-sm" data-kpi={`${m}-totals`}>
                <div className="mb-1 font-semibold">{MATERIAL_NAME[m]} — received / required</div>
                {data.summary[m]?.length ? data.summary[m]!.map((u) => (
                  <div key={u.unit} className="tabular-nums">{fmtQty(u.received)} / {fmtQty(u.required)} {u.unit}{u.notOrdered > 0 && <span className="ml-1 text-red-700 dark:text-red-300">· {fmtQty(u.notOrdered)} not ordered</span>}</div>
                )) : <div className="text-muted-foreground">No requirement</div>}
              </div>
            ))}
          </div>

          <div className="flex min-h-[480px] shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-sm" data-pt-grid>
            <div className="pt-no-print flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <div className="flex items-center gap-1 rounded-lg border p-0.5" role="tablist">
                <Button size="sm" variant="ghost" role="tab" aria-selected={view === "orders"} className={seg(view === "orders")} onClick={() => setView("orders")} data-view="orders">By Order</Button>
                <Button size="sm" variant="ghost" role="tab" aria-selected={view === "items"} className={seg(view === "items")} onClick={() => setView("items")} data-view="items">By Material</Button>
              </div>
              <span className="text-xs text-muted-foreground">{view === "orders" ? `${lines.length} of ${data.lines.length} lines · ${data.summary.orders} orders` : `${data.items.length} materials`}</span>
              {avail !== "all" && <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAvail("all")}>Show all</Button>}
            </div>
            {data.lines.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1 p-10 text-center" data-pt-empty>
                <p className="text-sm font-medium">No material requirement for these orders</p>
                <p className="text-xs text-muted-foreground">Requirements come from each order&apos;s BOM (Requirements screen).</p>
              </div>
            ) : view === "orders" ? (
              <div className="pt-scroll max-h-[70vh] min-h-0 flex-1 overflow-auto">
                <table className="w-full border-separate border-spacing-0 text-xs" data-pt-material-lines>
                  <thead><tr>
                    <th className={th}>Order No</th><th className={th}>Customer</th><th className={th}>Dispatch Target</th><th className={th}>Material</th>
                    <th className={th}>Code / Name</th><th className={th}>Colours</th><th className={th}>Unit</th>
                    <th className={num}>Required</th><th className={num}>Ordered</th><th className={num}>Received</th><th className={num}>To Receive</th><th className={num}>Available Stock</th><th className={num}>Not Ordered</th><th className={th}>Availability</th>
                  </tr></thead>
                  <tbody>
                    {lines.map((l, i) => (
                      <tr key={`${l.workOrderId}-${l.material}-${l.code}-${l.unit}-${i}`} className="hover:bg-muted/40" data-material-line={`${l.workOrderNo}|${l.code ?? l.name}`}>
                        <td className={cn(td, "font-semibold")}>{l.workOrderNo}</td>
                        <td className={cn(td, "max-w-[150px] truncate")} title={l.customer ?? undefined}>{l.customer ?? "—"}</td>
                        <td className={td}>{fmtDate(l.deliveryDate)}</td>
                        <td className={td}>{MATERIAL_NAME[l.material]}{l.source === "calculated" && <span className="ml-1 text-[10px] text-muted-foreground" title="Calculated live from the BOM — not saved on the Requirements screen yet">(BOM)</span>}</td>
                        <td className={cn(td, "max-w-[200px] truncate")} title={[l.code, l.name].filter(Boolean).join(" — ")}>{[l.code, l.name].filter(Boolean).join(" — ") || "—"}</td>
                        <td className={cn(td, "max-w-[120px] truncate")} title={l.colors ?? undefined}>{l.colors ?? "—"}</td>
                        <td className={td}>{l.unit ?? "—"}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(l.required)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(l.ordered)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(l.received)}</td>
                        <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(l.toReceive)}</td>
                        <StockCell stock={l.stock} stockUnit={l.stockUnit} unit={l.unit} className={td} />
                        <td className={cn(td, "text-right tabular-nums", l.notOrdered > 0 && "font-semibold text-red-700 dark:text-red-300")}>{fmtQty(l.notOrdered)}</td>
                        <td className={td}><AvailBadge a={l.availability} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="pt-scroll max-h-[70vh] min-h-0 flex-1 overflow-auto">
                <table className="w-full border-separate border-spacing-0 text-xs" data-pt-material-items>
                  <thead><tr>
                    <th className={th}>Material</th><th className={th}>Code / Name</th><th className={th}>Unit</th><th className={num}>Orders</th>
                    <th className={num}>Required</th><th className={num}>Ordered</th><th className={num}>Received</th><th className={num}>To Receive</th><th className={num}>Available Stock</th><th className={num}>Not Ordered</th><th className={num}>Orders Short</th>
                  </tr></thead>
                  <tbody>
                    {data.items.map((t, i) => (
                      <tr key={`${t.material}-${t.code}-${t.unit}-${i}`} className="hover:bg-muted/40" data-material-item={t.code ?? t.name}>
                        <td className={td}>{MATERIAL_NAME[t.material]}</td>
                        <td className={cn(td, "font-medium")}>{[t.code, t.name].filter(Boolean).join(" — ") || "—"}</td>
                        <td className={td}>{t.unit ?? "—"}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{t.orders}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(t.required)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(t.ordered)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{fmtQty(t.received)}</td>
                        <td className={cn(td, "text-right tabular-nums font-semibold")}>{fmtQty(t.toReceive)}</td>
                        <StockCell stock={t.stock} stockUnit={t.stockUnit} unit={t.unit} className={td} />
                        <td className={cn(td, "text-right tabular-nums", t.notOrdered > 0 && "font-semibold text-red-700 dark:text-red-300")}>{fmtQty(t.notOrdered)}</td>
                        <td className={cn(td, "text-right tabular-nums")}>{t.short}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
              To Receive = Required − Received · Available Stock = the item&apos;s Stock on Hand in the warehouse (as the Inventory Card, not reserved for an order) · Not Ordered = Required − Purchase Ordered · Available: received ≥ required · On Order: ordered ≥ required · Short: ordered below required.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
