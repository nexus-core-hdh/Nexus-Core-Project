"use client";

// Page guard of the Users & Roles matrix: a route that belongs to a governed screen the user has no View on shows
// "no access" instead of the screen (a link, a bookmark or a typed URL). The server refuses its data writes anyway.
import type { ReactNode } from "react";
import { ShieldX } from "lucide-react";
import { canOpen, useAccessSettled, useMyAccess } from "@/lib/access/access";

export function NoScreenAccess() {
  return (
    <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-2 p-6 text-center" role="alert" data-no-screen-access>
      <ShieldX className="h-9 w-9 text-muted-foreground" />
      <p className="text-sm font-semibold">You don&apos;t have access to this screen</p>
      <p className="max-w-sm text-xs text-muted-foreground">Ask your administrator to give your role View on it in Administration → Users &amp; Roles.</p>
    </div>
  );
}

export function ScreenGate({ href, children }: { href: string; children: ReactNode }) {
  const me = useMyAccess();
  const settled = useAccessSettled();
  if (!settled) return <div className="h-full min-h-[120px]" aria-busy="true" data-access-pending />;
  if (!canOpen(me, href)) return <NoScreenAccess />;
  return <>{children}</>;
}
