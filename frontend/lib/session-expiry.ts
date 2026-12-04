// An ended session (expired / invalid / missing sign-in token) as the API reports it, for BOTH API clients
// (lib/api.ts and lib/nexuscore-api.ts).
//
// The app shell only checks that an `auth_token` cookie exists (proxy.ts) — it can't tell that the token inside
// has expired (7 days) or been rejected. A workspace tab left open past that point kept rendering while every
// new request got 401 "Authentication required", shown as a screen-specific failure (e.g. "Couldn't load PLM
// Templates: Authentication required"). Now such a 401 is recognised here: the error says the session has ended
// and the app-wide SessionExpiredDialog offers "Sign in again" (the existing sign-out, then back to this page).
//
// Only the global JWT guard's answers count (JwtAuthGuard / JwtStrategy): another endpoint's own 401 — e.g. a
// wrong password in a confirmation dialog — is not a session ending.

export const SESSION_EXPIRED_EVENT = "nexus:session-expired";
export const SESSION_EXPIRED_MESSAGE = "Your session has expired. Sign in again to continue.";

const SESSION_ENDED_MESSAGES = new Set(["Authentication required", "Invalid token", "User not found or inactive"]);

/** A 401 from the sign-in guard: the request's token is missing, expired, invalid, or its user is gone. */
export function isSessionEndedResponse(status: number, message: unknown): boolean {
  return status === 401 && SESSION_ENDED_MESSAGES.has(String(message ?? "").trim());
}

/** Tells the app (SessionExpiredDialog) that the session has ended. */
export function reportSessionExpired(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT));
}

/** Marks an API error as "session ended" (message for the screen, flag for callers) and reports it. */
export function asSessionExpiredError<E extends Error>(error: E): E {
  error.message = SESSION_EXPIRED_MESSAGE;
  (error as any).sessionExpired = true;
  reportSessionExpired();
  return error;
}

export const isSessionExpiredError = (e: unknown): boolean => !!(e && typeof e === "object" && (e as any).sessionExpired);
