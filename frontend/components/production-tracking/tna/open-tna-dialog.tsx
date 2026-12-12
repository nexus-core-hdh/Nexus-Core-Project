"use client";

// Production TNA → Search: the company's TNAs, searched by TNA No., explanation, customer, style, style group or
// brand (server-side, paged). Used to open a TNA and as the source list of Copy From Template.
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { productionTnaApi } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";

interface Row { id: number; tnaNo: string; explanation: string; customer: string | null; styleCode: string | null; styleGroup: string | null; brand: string | null; lines: number; orders: number; inUse: boolean }

export function OpenTnaDialog({ open, onOpenChange, title, description, onPick, excludeId }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  onPick: (row: Row) => void;
  excludeId?: number | null;
}) {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ rows: Row[]; total: number; pageSize: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (open) { setSearch(""); setQ(""); setPage(1); } }, [open]);
  useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    productionTnaApi.list({ search: q || undefined, page, pageSize: 15 })
      .then((r: any) => { if (live) { setData(r); setError(null); } })
      .catch((e) => { if (live) setError(e?.message ?? "Couldn't load TNAs"); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [open, q, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const rows = (data?.rows ?? []).filter((r) => r.id !== excludeId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl" data-tna-open>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input autoFocus className="pl-8" placeholder="TNA No., explanation, customer, style, style group, brand…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search TNAs" />
        </div>
        <div className="max-h-[55vh] overflow-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted/80 text-[11px] backdrop-blur">
              <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:text-left [&>th]:font-semibold">
                <th>TNA No.</th><th>Explanation</th><th>Customer</th><th>Style</th><th>Style Group / Brand</th><th className="!text-center">Rows</th><th className="!text-center">Orders</th><th className="!text-center">In Use</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} tabIndex={0} className={cn("cursor-pointer border-t hover:bg-primary/5 focus:bg-primary/5 focus:outline-none [&>td]:px-3 [&>td]:py-2", !r.inUse && "text-muted-foreground")}
                  onClick={() => onPick(r)} onKeyDown={(e) => e.key === "Enter" && onPick(r)}>
                  <td className="font-medium tabular-nums">{r.tnaNo}</td>
                  <td className="max-w-64 truncate" title={r.explanation}>{r.explanation}</td>
                  <td className="max-w-40 truncate">{r.customer ?? "—"}</td>
                  <td>{r.styleCode ?? "—"}</td>
                  <td className="max-w-40 truncate">{[r.styleGroup, r.brand].filter(Boolean).join(" / ") || "—"}</td>
                  <td className="text-center tabular-nums">{r.lines}</td>
                  <td className="text-center tabular-nums">{r.orders}</td>
                  <td className="text-center">{r.inUse ? "Yes" : "No"}</td>
                </tr>
              ))}
              {!loading && !error && !rows.length && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">{q ? "No TNA matches the search." : "No TNA saved yet."}</td></tr>}
              {error && <tr><td colSpan={8} className="px-3 py-6 text-center text-destructive">{error}</td></tr>}
              {loading && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Loading…</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{data ? `${data.total} TNA${data.total === 1 ? "" : "s"}` : ""}</span>
          <span className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="h-7 w-7" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
            Page {page} of {pages}
            <Button size="icon" variant="outline" className="h-7 w-7" disabled={page >= pages || loading} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
