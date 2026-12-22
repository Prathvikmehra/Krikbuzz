/**
 * Full-jitter exponential backoff calculator for WebSocket reconnects.
 * Spreads reconnect attempts across [0, min(15000, 500 * 2^attempt)] to avoid thundering herds.
 */
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 15_000;
export const STABLE_CONNECTION_MS = 10_000;

export function nextBackoffDelay(attempt: number, rng: () => number = Math.random): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * Math.pow(2, safeAttempt));
  return Math.floor(rng() * ceiling);
}
