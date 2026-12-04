/**
 * Authentication utility functions
 */
import { setCompanySlugCookie } from "@/lib/company-path";

export interface User {
  id: number;
  name: string;
  email: string;
  role: string;
  companyId?: number | null;
  branchId?: number | null;
  image?: string;
  /**
   * Some API responses store a nested `company` object in localStorage's `user`.
   * Keep this optional so UI code can update subscription fields without casts.
   */
  company?: {
    plan?: string;
    subscriptionStatus?: string;
    billingCycle?: string;
    [key: string]: any;
  };
}

/**
 * Get current user from localStorage
 */
export function getCurrentUser(): User | null {
  if (typeof window === 'undefined') return null;
  
  const userStr = localStorage.getItem('user');
  if (!userStr) return null;
  
  try {
    return JSON.parse(userStr);
  } catch {
    return null;
  }
}

/**
 * Get authentication token from localStorage
 */
export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('auth_token');
}

/**
 * Check if user is authenticated
 */
export function isAuthenticated(): boolean {
  return !!getAuthToken();
}

/**
 * Logout user - clears all auth data and redirects to login. `next`: a same-origin path to return to after
 * signing in again (an expired session — components/layout/session-expired-dialog.tsx).
 */
export function logout(next?: string): void {
  if (typeof window === 'undefined') return;

  // Clear localStorage
  localStorage.removeItem('auth_token');
  localStorage.removeItem('user');

  // Session-scoped grid preferences ("Save for This Session" column order/visibility/width, set
  // by the shared useGridColumns hook every grid in the app uses â€” hooks/use-grid-columns.ts)
  // must reset on logout, not just on tab close â€” sessionStorage survives a full page
  // navigation/reload within the same tab, which is exactly what this logout() causes, so
  // without this a different user logging into the same tab would inherit the previous user's
  // session-only grid layout. Pattern-matched by suffix (not a hardcoded key per grid) so this
  // stays correct as new grids adopt the hook without needing an edit here every time.
  const gridSessionKeySuffixes = ['-column-order', '-hidden-columns', '-column-widths'];
  // Unsaved record drafts and remembered record positions (lib/drafts/record-drafts.ts) end with the session too.
  const draftPrefixes = ['nexus-draft:', 'nexus-draft-ui:'];
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const key = sessionStorage.key(i);
    if (key && (gridSessionKeySuffixes.some((suffix) => key.endsWith(suffix)) || draftPrefixes.some((prefix) => key.startsWith(prefix)))) {
      sessionStorage.removeItem(key);
    }
  }

  // Clear cookie
  document.cookie = 'auth_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';
  setCompanySlugCookie(null);
  
  // Redirect to login page
  window.location.href = next && next.startsWith('/') && !next.startsWith('//') ? `/login/v1?next=${encodeURIComponent(next)}` : '/login/v1';
}

/**
 * Generate avatar fallback from name
 */
export function getAvatarFallback(name: string): string {
  if (!name) return 'U';
  const parts = name.trim().split(' ');
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.substring(0, 2).toUpperCase();
}

export function getFirstLetter(name: string): string {
  if (!name) return 'U';
  const parts = name.trim().split(' ');
  return parts[0][0].toUpperCase();
}



