/**
 * Unit tests for InMemorySlidingWindowLimiter and RedisSlidingWindowLimiter fail-soft + optional live Redis tests.
 * Live Redis tests run only when REDIS_TEST_URL is configured; default runs stay completely offline.
 */
import Redis from 'ioredis';
import { describe, expect, it } from 'vitest';
import { RedisEvalClient, RedisSlidingWindowLimiter } from '../src/ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter } from '../src/ratelimit/slidingWindow';

describe('ratelimit/InMemorySlidingWindowLimiter', () => {
  it('enforces limit, supports release(), and expires timestamps with fake clock', async () => {
    let clock = 100_000;
    const limiter = new InMemorySlidingWindowLimiter(2, 10_000, () => clock);

    const r1 = await limiter.tryReserve('u1');
    const r2 = await limiter.tryReserve('u1');
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    const r3 = await limiter.tryReserve('u1');
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.retryAfterMs).toBe(10_000);
    }

    if (r2.ok) await r2.release();
    const r4 = await limiter.tryReserve('u1');
    expect(r4.ok).toBe(true);

    clock += 10_001;
    expect((await limiter.tryReserve('u1')).ok).toBe(true);
    expect((await limiter.tryReserve('u1')).ok).toBe(true);
    expect((await limiter.tryReserve('u1')).ok).toBe(false);
  });

  it('cleans up stale keys periodically so memory remains bounded', async () => {
    let clock = 100_000;
    const limiter = new InMemorySlidingWindowLimiter(5, 1000, () => clock);

    for (let i = 0; i < 199; i++) {
      await limiter.tryReserve(`user-${i}`);
    }
    expect(limiter.keyCount).toBe(199);

    clock += 5000;
    await limiter.tryReserve('fresh-user');
    expect(limiter.keyCount).toBe(1);
  });
});

describe('ratelimit/RedisSlidingWindowLimiter (fail-soft & contract)', () => {
  it('falls back softly to per-instance in-memory limiting when Redis throws', async () => {
    const brokenRedis: RedisEvalClient = {
      async eval() {
        throw new Error('ECONNREFUSED');
      },
      async zrem() {
        throw new Error('ECONNREFUSED');
      }
    };

    let clock = 200_000;
    const fallback = new InMemorySlidingWindowLimiter(2, 10_000, () => clock);
    const limiter = new RedisSlidingWindowLimiter(brokenRedis, 'chat_msg', 2, 10_000, fallback);

    const a = await limiter.tryReserve('user-1');
    const b = await limiter.tryReserve('user-1');
    const c = await limiter.tryReserve('user-1');
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(c.ok).toBe(false);

    if (b.ok) await b.release(); // Swallow release error safely cleanly
    expect((await limiter.tryReserve('user-1')).ok).toBe(true);
  });

  const redisTestUrl = process.env.REDIS_TEST_URL;
  const itRedis = redisTestUrl ? it : it.skip;

  itRedis(
    'shares Lua atomic limit across two RedisSlidingWindowLimiter instances (requires REDIS_TEST_URL)',
    async () => {
      const r1 = new Redis(redisTestUrl!);
      const r2 = new Redis(redisTestUrl!);
      const keyName = `test_shared_${Date.now()}`;
      try {
        const l1 = new RedisSlidingWindowLimiter(r1, keyName, 5, 10_000);
        const l2 = new RedisSlidingWindowLimiter(r2, keyName, 5, 10_000);

        const attempts = await Promise.all(
          Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? l1 : l2).tryReserve('u-parallel'))
        );
        const accepted = attempts.filter((a) => a.ok);
        expect(accepted).toHaveLength(5);

        if (accepted[0].ok) {
          await accepted[0].release();
        }
        const retry = await l2.tryReserve('u-parallel');
        expect(retry.ok).toBe(true);
      } finally {
        await r1.del(`krik:v1:rl:${keyName}:u-parallel`);
        await r1.quit();
        await r2.quit();
      }
    }
  );
});
