"use client";

// Work Order filter from a link (Task Center → Materials & Subcontract, 2026-12-29): a list screen opened with
// ?wo=<MA_WorkOrder.RecId>&woNo=<its number> shows only the orders / receipts with a line for that Work Order
// (the list API's `workOrderId`). The chip shows the filter and removes it; a screen opened without the link is
// unchanged. While the filter is on, a custom worklist is not used (its resolver has no Work Order filter).
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useWorkspaceSearchParams } from "@/hooks/use-workspace-search-params";

export type WorkOrderLinkFilter = { id: number; label: string } | null;

export function readWorkOrderLink(p: { get: (k: string) => string | null }): WorkOrderLinkFilter {
  const id = Number(p.get("wo"));
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, label: p.get("woNo") || `#${id}` };
}

/** `onChange` runs (after render) when the filter is removed or the tab is re-pointed at another Work Order link. */
export function useWorkOrderLinkFilter(onChange: () => void) {
  const params = useWorkspaceSearchParams();
  const key = `${params.get("wo") ?? ""}|${params.get("woNo") ?? ""}`;
  const [filter, setFilter] = useState<WorkOrderLinkFilter>(() => readWorkOrderLink(params));
  /** Read by a screen's load function, so a load always uses the current filter. */
  const ref = useRef(filter);
  ref.current = filter;
  const seen = useRef(key);
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    setFilter(readWorkOrderLink(params));
  }, [key, params]);
  const changed = useRef(onChange);
  changed.current = onChange;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    changed.current();
  }, [filter?.id]);
  return { filter, ref, clear: () => setFilter(null) };
}

export function WorkOrderFilterChip({ filter, onClear }: { filter: WorkOrderLinkFilter; onClear: () => void }) {
  if (!filter) return null;
  return (
    <span className="inline-flex h-9 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 pl-3 pr-1 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/50 dark:text-blue-200" data-work-order-filter={filter.id}>
      <span className="text-xs text-blue-700/80 dark:text-blue-300/80">Work Order</span>
      <span className="font-semibold">{filter.label}</span>
      <button type="button" className="ml-0.5 rounded p-1 hover:bg-blue-100 dark:hover:bg-blue-900" onClick={onClear} aria-label="Remove Work Order filter" title="Show all">
        <X className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}
