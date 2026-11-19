"use client";

// Copy Line — the row action placed beside a grid's existing Delete action (TexERP-wide).
//
// The button only asks the grid to copy; each grid builds the copy with ITS OWN rule (which fields are
// business data, a fresh client-side row identity, never a database id / audit field / posting state),
// so incompatible row models are never forced through one generic algorithm. The copy is inserted right
// below the original with insertCopyAfter and is unsaved until the grid's existing Save workflow runs —
// copying never saves, posts or approves anything. Grids show it exactly where (and only when) their
// Delete action is available, so read-only / posted documents get neither.

import { Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CopyLineButton({
  onCopy,
  disabled,
  className,
  iconClassName,
  label = "Copy Line",
}: {
  onCopy: () => void;
  disabled?: boolean;
  className?: string;
  iconClassName?: string;
  label?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      aria-label={label}
      data-row-action="copy-line"
      disabled={disabled}
      className={cn("h-7 w-7", className)}
      // A row click often selects / starts editing the row: copying must not trigger that too.
      onClick={(e) => { e.stopPropagation(); onCopy(); }}
    >
      <Copy className={cn("h-3.5 w-3.5 text-muted-foreground", iconClassName)} />
    </Button>
  );
}

/** `rows` with `copy` inserted immediately after `rows[index]` (order of every other row unchanged). */
export function insertCopyAfter<T>(rows: readonly T[], index: number, copy: T): T[] {
  if (index < 0 || index >= rows.length) return [...rows, copy];
  return [...rows.slice(0, index + 1), copy, ...rows.slice(index + 1)];
}
