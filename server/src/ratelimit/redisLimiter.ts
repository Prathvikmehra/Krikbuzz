/**
 * Redis-backed sliding-window rate limiter using a single atomic Lua EVAL script with Redis TIME.
 * Keyed by krik:v1:rl:<name>:<key>; falls back softly to InMemorySlidingWindowLimiter on outages.
 */
import crypto from 'crypto';
import Redis from 'ioredis';
import { logger } from '../logger';
import {
  InMemorySlidingWindowLimiter,
  ReserveResult,
  SlidingWindowLimiter
} from './slidingWindow';

const SLIDING_WINDOW_LUA = `
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local windowMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = ARGV[3]
local cutoff = nowMs - windowMs
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', cutoff)
local count = redis.call('ZCARD', KEYS[1])
if count < limit then
  redis.call('ZADD', KEYS[1], nowMs, member)
  redis.call('PEXPIRE', KEYS[1], windowMs)
  return {1, 0}
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local retryMs = windowMs
if oldest[2] then
  retryMs = math.max(1, tonumber(oldest[2]) + windowMs - nowMs)
end
return {0, retryMs}
`;

export interface RedisEvalClient {
  eval(
    script: string,
    numkeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
  zrem(key: string, member: string): Promise<number>;
}

export class RedisSlidingWindowLimiter implements SlidingWindowLimiter {
  private readonly fallback: InMemorySlidingWindowLimiter;
  private lastWarnAt = 0;

  constructor(
    private readonly redis: Redis | RedisEvalClient,
    private readonly name: string,
    private readonly limit: number,
    private readonly windowMs: number,
    fallback?: InMemorySlidingWindowLimiter
  ) {
    this.fallback = fallback ?? new InMemorySlidingWindowLimiter(limit, windowMs);
  }

  private warnThrottled(err: unknown): void {
    const now = Date.now();
    if (now - this.lastWarnAt >= 30_000) {
      this.lastWarnAt = now;
      logger.warn(
        { err, limiter: this.name },
        'Redis rate limiter unavailable; falling back to per-instance in-memory limiter'
      );
    }
  }

  async tryReserve(key: string): Promise<ReserveResult> {
    const redisKey = `krik:v1:rl:${this.name}:${key}`;
    const member = `${Date.now()}:${crypto.randomUUID()}`;

    try {
      const raw = (await this.redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        redisKey,
        this.windowMs,
        this.limit,
        member
      )) as [number | string, number | string];

      const allowed = Number(raw[0]) === 1;
      if (!allowed) {
        const retryAfterMs = Math.max(1, Number(raw[1]) || this.windowMs);
        return { ok: false, retryAfterMs };
      }

      let released = false;
      return {
        ok: true,
        release: async () => {
          if (released) return;
          released = true;
          try {
            await this.redis.zrem(redisKey, member);
          } catch (err) {
            this.warnThrottled(err);
          }
        }
      };
    } catch (err) {
      this.warnThrottled(err);
      return this.fallback.tryReserve(key);
    }
  }
}
