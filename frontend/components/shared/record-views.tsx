"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ImageOff, LayoutGrid, List } from "lucide-react";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { StoredImage } from "@/components/legacy-erp/stored-image";
import { RowActionsMenu, RowContextMenu, type RowAction } from "@/components/legacy-erp/row-actions";

// List / Card views shared by the Style Cards, Sample Cards and Work Orders lists: a toggle that
// remembers the user's choice per screen, a picture cell for the List view and a card grid.

export type RecordView = "list" | "card";

/** The screen's view (List / Card), remembered in this browser under `storageKey`. */
export function useRecordView(storageKey: string, fallback: RecordView = "list") {
  const key = `recordView:${storageKey}`;
  const [view, setView] = useState<RecordView>(fallback);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === "list" || saved === "card") setView(saved);
    } catch { /* storage unavailable: keep the default */ }
  }, [key]);
  const change = (next: RecordView) => {
    setView(next);
    try { localStorage.setItem(key, next); } catch { /* ignore */ }
  };
  return [view, change] as const;
}

export function RecordViewToggle({ value, onChange }: { value: RecordView; onChange: (v: RecordView) => void }) {
  const item = (v: RecordView, label: string, Icon: typeof List) => (
    <button
      type="button"
      data-record-view={v}
      aria-pressed={value === v}
      title={`${label} view`}
      onClick={() => onChange(v)}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-xs font-medium transition-colors",
        value === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="h-3.5 w-3.5" />{label}
    </button>
  );
  return (
    <div className="inline-flex h-9 items-center gap-0.5 rounded-md border bg-muted p-0.5" role="group" aria-label="View">
      {item("list", "List", List)}
      {item("card", "Card", LayoutGrid)}
    </div>
  );
}

const NoPicture = ({ small }: { small?: boolean }) => (
  <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground/60">
    <ImageOff className={small ? "h-4 w-4" : "h-6 w-6"} />
    {!small && <span className="text-[11px]">No picture</span>}
  </div>
);

/** The List view's picture cell: a thumbnail that shows the picture larger on hover. */
export function RecordThumb({ url, alt }: { url: string | null | undefined; alt?: string }) {
  const thumb = (
    <div data-record-thumb className="h-16 w-16 overflow-hidden rounded-md border bg-white">
      <StoredImage url={url} alt={alt} className="h-full w-full object-contain" placeholder={<NoPicture small />} />
    </div>
  );
  if (!url) return thumb;
  return (
    <HoverCard openDelay={250} closeDelay={50}>
      <HoverCardTrigger asChild>{thumb}</HoverCardTrigger>
      <HoverCardContent side="right" className="w-72 p-2">
        <div className="aspect-square overflow-hidden rounded bg-white">
          <StoredImage url={url} alt={alt} className="h-full w-full object-contain" placeholder={<NoPicture />} />
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

export interface RecordCardItem {
  id: string | number;
  imageUrl?: string | null;
  code: string;
  title?: string | null;
  /** Top-right badge (status). */
  badge?: ReactNode;
  /** Label/value lines under the title; empty values show "—". */
  fields?: { label: string; value: ReactNode }[];
  actions?: RowAction[];
  onOpen?: () => void;
}

/** The Card view: one card per record, its picture on top. */
export function RecordCardGrid({ items, loading, empty }: { items: RecordCardItem[]; loading?: boolean; empty?: ReactNode }) {
  if (loading) {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="overflow-hidden rounded-xl border">
            <Skeleton className="aspect-[4/3] w-full rounded-none" />
            <div className="space-y-2 p-3"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-3/4" /><Skeleton className="h-3 w-2/3" /></div>
          </div>
        ))}
      </div>
    );
  }
  if (!items.length) return <div className="rounded-xl border py-12">{empty}</div>;
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
      {items.map((it) => {
        const card = (
          <div
            data-record-card={it.code}
            role="button"
            tabIndex={0}
            onClick={it.onOpen}
            onKeyDown={(e) => { if (e.key === "Enter") it.onOpen?.(); }}
            className="group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card shadow-sm transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="relative aspect-[4/3] overflow-hidden border-b bg-white">
              <StoredImage url={it.imageUrl} alt={it.title || it.code} className="h-full w-full object-contain p-1" placeholder={<NoPicture />} />
              {it.badge && <div className="absolute left-2 top-2">{it.badge}</div>}
            </div>
            <div className="flex flex-1 flex-col gap-1.5 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs font-semibold text-primary">{it.code}</div>
                  <div className="truncate text-sm font-medium" title={it.title || undefined}>{it.title || "—"}</div>
                </div>
                {it.actions && (
                  <div className="shrink-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <RowActionsMenu actions={it.actions} className="-mr-1 -mt-1 h-7 w-7 opacity-60 transition-opacity group-hover:opacity-100" />
                  </div>
                )}
              </div>
              {it.fields && it.fields.length > 0 && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
                  {it.fields.map((f) => (
                    <div key={f.label} className="contents">
                      <dt className="text-muted-foreground">{f.label}</dt>
                      <dd className="truncate text-right">{f.value === null || f.value === undefined || f.value === "" ? "—" : f.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </div>
        );
        return it.actions ? <RowContextMenu key={it.id} actions={it.actions}>{card}</RowContextMenu> : <div key={it.id} className="contents">{card}</div>;
      })}
    </div>
  );
}
