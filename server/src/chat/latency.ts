/**
 * Rolling 50-sample latency tracker for POST /chat sends exposed in GET /api/status.
 * Computes nearest-rank p50 and p95 in milliseconds without unbounded memory growth.
 */
export interface ChatLatencySummary {
  count: number;
  p50Ms: number;
  p95Ms: number;
}

const WINDOW_MAX = 50;

export class ChatLatencyTracker {
  private readonly samples: number[] = [];

  record(ms: number): void {
    this.samples.push(Math.max(0, Math.round(ms)));
    if (this.samples.length > WINDOW_MAX) {
      this.samples.shift();
    }
  }

  summary(): ChatLatencySummary {
    const count = this.samples.length;
    if (count === 0) {
      return { count: 0, p50Ms: 0, p95Ms: 0 };
    }
    const sorted = [...this.samples].sort((a, b) => a - b);
    const p50Idx = Math.min(count - 1, Math.max(0, Math.ceil(0.5 * count) - 1));
    const p95Idx = Math.min(count - 1, Math.max(0, Math.ceil(0.95 * count) - 1));
    return {
      count,
      p50Ms: sorted[p50Idx],
      p95Ms: sorted[p95Idx]
    };
  }
}
