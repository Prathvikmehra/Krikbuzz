/**
 * Cluster-wide warm-match tracker backed by Redis TTL keys (krik:v1:warm:<matchId>).
 * Throttles Redis writes to once per 20s, caches reads for 1s, and falls back to local state on error.
 */
import Redis from 'ioredis';
import { logger } from '../logger';
import { WarmMatchTracker, WarmTracker } from './warm';

const WRITE_THROTTLE_MS = 20_000;
const READ_CACHE_MS = 1000;

export interface WarmKeyValueStore {
  setWarm(key: string, ttlSeconds: number): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class RedisWarmKeyValueStore implements WarmKeyValueStore {
  constructor(private readonly redis: Redis) {}

  async setWarm(key: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, '1', 'EX', Math.max(1, ttlSeconds));
  }

  async exists(key: string): Promise<boolean> {
    const count = await this.redis.exists(key);
    return count > 0;
  }
}

export function warmRedisKey(matchId: string): string {
  return `krik:v1:warm:${matchId}`;
}

export class SharedWarmMatchTracker implements WarmTracker {
  private readonly local: WarmMatchTracker;
  private readonly lastWriteAt = new Map<string, number>();
  private readonly remoteReadCache = new Map<string, { warm: boolean; expiresAt: number }>();
  private lastWarnAt = 0;

  constructor(
    private readonly kv: WarmKeyValueStore,
    private readonly warmSeconds = 120,
    private readonly now: () => number = Date.now
  ) {
    this.local = new WarmMatchTracker(warmSeconds, now);
  }

  private maybeWriteRemote(matchId: string): void {
    const t = this.now();
    const prev = this.lastWriteAt.get(matchId);
    if (prev !== undefined && t - prev < WRITE_THROTTLE_MS) {
      return;
    }
    this.lastWriteAt.set(matchId, t);

    void this.kv
      .setWarm(warmRedisKey(matchId), this.warmSeconds)
      .then(() => {
        this.remoteReadCache.set(matchId, { warm: true, expiresAt: this.now() + READ_CACHE_MS });
      })
      .catch((err) => {
        this.remoteReadCache.delete(matchId);
        this.warnThrottled('Failed to set shared Redis warm marker', err);
      });
  }

  private warnThrottled(message: string, err: unknown): void {
    const t = this.now();
    if (t - this.lastWarnAt >= 30_000) {
      this.lastWarnAt = t;
      logger.warn({ err }, message);
    }
  }

  markHttpRead(matchId: string): void {
    this.local.markHttpRead(matchId);
    this.maybeWriteRemote(matchId);
  }

  setRoomCount(matchId: string, count: number): void {
    this.local.setRoomCount(matchId, count);
    if (count > 0) {
      this.maybeWriteRemote(matchId);
    }
  }

  async isWarm(matchId: string): Promise<boolean> {
    if (this.local.isWarm(matchId)) {
      return true;
    }

    const t = this.now();
    const cached = this.remoteReadCache.get(matchId);
    if (cached && cached.expiresAt > t) {
      return cached.warm;
    }

    try {
      const remoteWarm = await this.kv.exists(warmRedisKey(matchId));
      this.remoteReadCache.set(matchId, { warm: remoteWarm, expiresAt: t + READ_CACHE_MS });
      return remoteWarm;
    } catch (err) {
      this.warnThrottled('Failed to read shared Redis warm marker; falling back to local', err);
      return false;
    }
  }
}
