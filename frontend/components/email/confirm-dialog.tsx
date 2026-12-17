"use client";

import * as React from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export interface ConfirmRequest {
  title: string;
  description: React.ReactNode;
  action: string;
  destructive?: boolean;
  run: () => Promise<unknown> | unknown;
}

/** One confirmation dialog per screen: `ask({...})` opens it; the action runs only after the user confirms. */
export function useConfirm() {
  const [req, setReq] = React.useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = React.useState(false);
  const dialog = (
    <AlertDialog open={!!req} onOpenChange={(o) => { if (!o && !busy) setReq(null); }}>
      <AlertDialogContent data-confirm-dialog>
        <AlertDialogHeader>
          <AlertDialogTitle>{req?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild><div>{req?.description}</div></AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-confirm-action
            disabled={busy}
            className={req?.destructive ? "bg-destructive text-white hover:bg-destructive/90" : undefined}
            onClick={async (e) => {
              e.preventDefault();
              if (!req) return;
              setBusy(true);
              try { await req.run(); } finally { setBusy(false); setReq(null); }
            }}
          >
            {req?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask: setReq, dialog };
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

export function fmtDateTime(v: string | null | undefined, timeZone?: string) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toLocaleString();
  }
}
