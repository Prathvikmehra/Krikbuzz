/**
 * Atomic per-key sliding-window rate limiter with reservation release and periodic memory cleanup.
 * Synchronous reservation guarantees concurrency safety in Node; Day 4 swaps in Redis behind this interface.
 */
export type ReserveResult =
  | { ok: true; release(): void }
  | { ok: false; retryAfterMs: number };

export interface SlidingWindowLimiter {
  tryReserve(key: string): ReserveResult;
}

interface Stamp {
  id: number;
  ts: number;
}

export class InMemorySlidingWindowLimiter implements SlidingWindowLimiter {
  private readonly buckets = new Map<string, Stamp[]>();
  private nextId = 1;
  private opsSinceCleanup = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now
  ) {}

  tryReserve(key: string): ReserveResult {
    const current = this.now();
    const cutoff = current - this.windowMs;

    let list = this.buckets.get(key);
    if (list) {
      // Drop timestamps outside the active sliding window.
      let firstValid = 0;
      while (firstValid < list.length && list[firstValid].ts <= cutoff) {
        firstValid += 1;
      }
      if (firstValid > 0) {
        const sliced = list.slice(firstValid);
        if (sliced.length === 0) {
          this.buckets.delete(key);
          list = undefined;
        } else {
          list = sliced;
          this.buckets.set(key, list);
        }
      }
    }

    const activeCount = list ? list.length : 0;
    if (activeCount >= this.limit && list && list.length > 0) {
      const retryAfterMs = Math.max(1, list[0].ts + this.windowMs - current);
      this.maybeCleanup(cutoff);
      return { ok: false, retryAfterMs };
    }

    const id = this.nextId++;
    const entry: Stamp = { id, ts: current };
    if (!list) {
      list = [entry];
      this.buckets.set(key, list);
    } else {
      list.push(entry);
    }

    this.maybeCleanup(cutoff);

    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        const arr = this.buckets.get(key);
        if (!arr) return;
        const idx = arr.findIndex((s) => s.id === id);
        if (idx !== -1) {
          arr.splice(idx, 1);
          if (arr.length === 0) {
            this.buckets.delete(key);
          }
        }
      }
    };
  }

  get keyCount(): number {
    return this.buckets.size;
  }

  private maybeCleanup(cutoff: number): void {
    this.opsSinceCleanup += 1;
    if (this.opsSinceCleanup < 200) return;
    this.opsSinceCleanup = 0;

    for (const [k, arr] of this.buckets.entries()) {
      const fresh = arr.filter((s) => s.ts > cutoff);
      if (fresh.length === 0) {
        this.buckets.delete(k);
      } else if (fresh.length !== arr.length) {
        this.buckets.set(k, fresh);
      }
    }
  }
}
