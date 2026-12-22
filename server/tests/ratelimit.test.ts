/**
 * Unit tests for InMemorySlidingWindowLimiter: reserve/release, expiry, atomicity, and cleanup.
 */
import { describe, expect, it } from 'vitest';
import { InMemorySlidingWindowLimiter } from '../src/ratelimit/slidingWindow';

describe('ratelimit/InMemorySlidingWindowLimiter', () => {
  it('enforces limit, supports release(), and expires timestamps with fake clock', () => {
    let clock = 100_000;
    const limiter = new InMemorySlidingWindowLimiter(2, 10_000, () => clock);

    const r1 = limiter.tryReserve('u1');
    const r2 = limiter.tryReserve('u1');
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    const r3 = limiter.tryReserve('u1');
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.retryAfterMs).toBe(10_000);
    }

    // Releasing r2 frees one slot immediately
    if (r2.ok) r2.release();
    const r4 = limiter.tryReserve('u1');
    expect(r4.ok).toBe(true);

    // Advancing past window expires older entries
    clock += 10_001;
    expect(limiter.tryReserve('u1').ok).toBe(true);
    expect(limiter.tryReserve('u1').ok).toBe(true);
    expect(limiter.tryReserve('u1').ok).toBe(false);
  });

  it('cleans up stale keys periodically so memory remains bounded', () => {
    let clock = 100_000;
    const limiter = new InMemorySlidingWindowLimiter(5, 1000, () => clock);

    for (let i = 0; i < 199; i++) {
      limiter.tryReserve(`user-${i}`);
    }
    expect(limiter.keyCount).toBe(199);

    clock += 5000;
    // 200th op triggers periodic cleanup of expired keys
    limiter.tryReserve('fresh-user');
    expect(limiter.keyCount).toBe(1);
  });
});
