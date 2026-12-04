"use client";

// App-wide "your session has expired" prompt (lib/session-expiry.ts): opens when any API request reports that the
// sign-in token is no longer accepted. "Sign in again" is the existing sign-out (clears the token, the cookie and
// session data) and returns to this page after signing in. "Not now" leaves the screen as it is — every request
// keeps failing with the same clear message until the user signs in again.
import { useEffect, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { logout } from "@/lib/auth";
import { SESSION_EXPIRED_EVENT } from "@/lib/session-expiry";

export function SessionExpiredDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(SESSION_EXPIRED_EVENT, show);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, show);
  }, []);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent data-session-expired>
        <AlertDialogHeader>
          <AlertDialogTitle>Your session has expired</AlertDialogTitle>
          <AlertDialogDescription>
            The server no longer accepts this sign-in, so nothing can be loaded or saved. Sign in again to continue — you&apos;ll come back to this page.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction onClick={() => logout(`${window.location.pathname}${window.location.search}`)}>Sign in again</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
