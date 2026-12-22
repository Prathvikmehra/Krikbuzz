/**
 * Unit tests for full-jitter exponential backoff bounds, cap, and stable-connection reset constant.
 */
import { describe, expect, it } from 'vitest';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  nextBackoffDelay,
  STABLE_CONNECTION_MS
} from '../src/net/backoff';

describe('net/backoff', () => {
  it('bounds delays within [0, min(15000, 500 * 2^attempt))', () => {
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_CAP_MS).toBe(15_000);
    expect(STABLE_CONNECTION_MS).toBe(10_000);

    expect(nextBackoffDelay(0, () => 0)).toBe(0);
    expect(nextBackoffDelay(0, () => 0.999)).toBe(499);
    expect(nextBackoffDelay(2, () => 0.5)).toBe(1000);
    // Attempt 10 caps at 15000
    expect(nextBackoffDelay(10, () => 0.9999)).toBeLessThan(15_000);
    expect(nextBackoffDelay(10, () => 0.9999)).toBeGreaterThanOrEqual(14_990);
  });
});
