// Keeps the screen awake while an AI request is running, so the PC does not go to sleep (Windows
// Modern Standby) in the middle of a minutes-long generation and drop the connection. Uses the
// browser's Screen Wake Lock API only where it exists; unsupported browsers, a denied request or a
// failure are ignored — the AI request never waits for or depends on it.
//
// Lifecycle: acquire() when a request starts, release() when it ends (done, error, Stop) and on
// unmount. Browsers drop the lock when the tab is hidden; while a request is still running it is
// re-acquired when the tab becomes visible again.

type Sentinel = { release: () => Promise<void>; released?: boolean; addEventListener?: (t: "release", f: () => void) => void };

export class ScreenWakeLock {
  private sentinel: Sentinel | null = null;
  private wanted = false;
  private requesting: Promise<void> | null = null;
  private readonly onVisibility = () => {
    if (this.wanted && typeof document !== "undefined" && document.visibilityState === "visible" && !this.sentinel) void this.request();
  };

  static supported(): boolean {
    return typeof navigator !== "undefined" && !!(navigator as any).wakeLock?.request;
  }

  /** Start keeping the screen awake (no-op when unsupported or already held). Never throws. */
  acquire(): void {
    this.wanted = true;
    if (!ScreenWakeLock.supported()) return;
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisibility);
    if (!this.sentinel) void this.request();
  }

  /** Stop keeping the screen awake. Never throws. */
  release(): void {
    this.wanted = false;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisibility);
    const s = this.sentinel;
    this.sentinel = null;
    if (s) void s.release().catch(() => undefined);
  }

  get held(): boolean {
    return !!this.sentinel;
  }

  private request(): Promise<void> {
    if (this.requesting) return this.requesting;
    this.requesting = (async () => {
      try {
        if (typeof document !== "undefined" && document.visibilityState !== "visible") return; // browsers refuse while hidden
        const s: Sentinel = await (navigator as any).wakeLock.request("screen");
        if (!this.wanted) {
          await s.release().catch(() => undefined); // the request finished meanwhile
          return;
        }
        this.sentinel = s;
        s.addEventListener?.("release", () => {
          if (this.sentinel === s) this.sentinel = null; // dropped by the browser (tab hidden)
        });
      } catch {
        /* denied, unsupported or failed: the AI request carries on without it */
      } finally {
        this.requesting = null;
      }
    })();
    return this.requesting;
  }
}
