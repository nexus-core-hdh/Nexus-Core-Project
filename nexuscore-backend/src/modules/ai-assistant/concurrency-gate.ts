// Bounded concurrency with a bounded wait queue. Used to keep the model runtime and the document
// extraction workers from being overloaded: at most `limit` jobs run, at most `maxQueue` wait, and
// anything beyond that is refused immediately (GateFullError -> 503 "busy") instead of piling up.

export class GateFullError extends Error {
  constructor() {
    super('busy');
    this.name = 'GateFullError';
  }
}

export class GateAbortedError extends Error {
  constructor() {
    super('aborted');
    this.name = 'GateAbortedError';
  }
}

export class ConcurrencyGate {
  private running = 0;
  private readonly waiting: Array<{ resolve: () => void; reject: (e: Error) => void; cleanup: () => void; onPosition?: (position: number) => void }> = [];

  constructor(
    private readonly limit: () => number,
    private readonly maxQueue: () => number,
  ) {}

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }

  /**
   * Waits for a slot; resolves with a release function that must be called exactly once.
   * `onPosition` (optional) is told the caller's real place in the queue (1 = next) when it starts
   * waiting and whenever someone ahead leaves; it is never called when a slot is free at once.
   */
  async acquire(signal?: AbortSignal, onPosition?: (position: number) => void): Promise<() => void> {
    if (signal?.aborted) throw new GateAbortedError();
    if (this.running < this.limit()) {
      this.running++;
      return this.releaser();
    }
    if (this.waiting.length >= this.maxQueue()) throw new GateFullError();
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(new GateAbortedError());
        this.announcePositions();
      };
      const entry = { resolve, reject, onPosition, cleanup: () => signal?.removeEventListener('abort', onAbort) };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
      this.notify(entry, this.waiting.length);
    });
    return this.releaser();
  }

  private notify(entry: { onPosition?: (position: number) => void }, position: number) {
    try {
      entry.onPosition?.(position);
    } catch {
      /* a listener's failure must never break the queue */
    }
  }

  private announcePositions() {
    this.waiting.forEach((w, i) => this.notify(w, i + 1));
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) {
        // Hand the slot straight to the next waiter (running count unchanged).
        next.cleanup();
        next.resolve();
        this.announcePositions();
      } else {
        this.running--;
      }
    };
  }
}
