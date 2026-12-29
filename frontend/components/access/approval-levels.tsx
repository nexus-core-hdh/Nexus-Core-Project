"use client";

// Approval Matrix on a document screen: where the document is in its approval levels (from the approval-status
// endpoint's `progress`), e.g. "Level 2 of 2 — waiting for Finance Manager · Level 1: sam". Renders nothing on a
// screen without levels (single-step approval).
import { CheckCircle2, Clock } from "lucide-react";
import type { ApprovalProgressInfo } from "@/lib/nexuscore-api";
import { cn } from "@/lib/utils";

export function ApprovalLevelsNote({ status, className }: {
  status: { status: string; progress?: ApprovalProgressInfo | null; levelBlocked?: string | null } | null | undefined; className?: string;
}) {
  const p = status?.progress;
  if (!p || !p.levels?.length) return null;
  const pending = status?.status === "pending_approval";
  const current = p.levels[p.currentLevel - 1];
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1.5 text-[11px]", className)} data-approval-levels>
      {pending && current ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          <Clock className="h-3 w-3" />Level {current.level} of {p.levels.length} — waiting for {current.roleNames.join(" or ")}
        </span>
      ) : status?.status === "approved" ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />All {p.levels.length} level{p.levels.length === 1 ? "" : "s"} approved
        </span>
      ) : null}
      {p.steps.map((s) => (
        <span key={s.level} className="text-muted-foreground" title={`${new Date(s.at).toLocaleString()}${s.remarks ? ` · ${s.remarks}` : ""}`}>
          L{s.level}: {s.userName ?? "—"}
        </span>
      ))}
      {pending && status?.levelBlocked && <span className="text-muted-foreground" data-level-blocked>· {status.levelBlocked}</span>}
    </span>
  );
}
