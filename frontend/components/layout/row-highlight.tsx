"use client";

import { useEffect } from "react";

// ERP-wide row highlight (user request 2026-12-29): in ANY table, the row the user clicks stays highlighted, so it is
// clear which record they are working on. One listener for the whole app instead of per-screen state:
//   - marks the clicked <tbody> row with data-row-highlight and clears it from the other rows of that table body
//     (each table keeps its own highlight, e.g. a header grid and its detail grid);
//   - the look is one global CSS rule (app/globals.css "Row highlight"), layered over the row's own colour (a red
//     overdue row stays red-tinted while highlighted);
//   - skipped: header rows, date-picker calendars, a lone "No data" row, rows a screen highlights itself
//     (aria-selected), and anything inside [data-no-row-highlight] (opt-out for a screen that does not want it).
export const ROW_HIGHLIGHT_ATTR = "data-row-highlight";

export function rowToHighlight(target: EventTarget | null): HTMLTableRowElement | null {
  if (!(target instanceof Element)) return null;
  const tr = target.closest("tr");
  if (!tr || tr.parentElement?.tagName !== "TBODY") return null;
  if (tr.hasAttribute("aria-selected")) return null;
  if (tr.closest('[data-no-row-highlight], [class*="rdp"]')) return null;
  const cells = tr.cells;
  if (cells.length === 1 && cells[0].colSpan > 1) return null;
  return tr;
}

export function highlightRow(tr: HTMLTableRowElement) {
  const body = tr.parentElement!;
  for (const other of Array.from(body.children)) {
    if (other !== tr && other.hasAttribute(ROW_HIGHLIGHT_ATTR)) other.removeAttribute(ROW_HIGHLIGHT_ATTR);
  }
  if (!tr.hasAttribute(ROW_HIGHLIGHT_ATTR)) tr.setAttribute(ROW_HIGHLIGHT_ATTR, "");
}

export function RowHighlight() {
  useEffect(() => {
    // Capture phase: still runs when a screen's own click handler stops propagation.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const tr = rowToHighlight(e.target);
      if (tr) highlightRow(tr);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
