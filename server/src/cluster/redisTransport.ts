/**
 * Dual-connection ioredis pub/sub ClusterTransport on channel krik:v1:events.
 * Fails fast on publish outages, reconnects with capped jittered backoff, and triggers heal on reconnect.
 */
import Redis, { RedisOptions } from 'ioredis';
import { logger } from '../logger';
import { ClusterEnvelope, parseClusterEnvelope } from './envelope';
import { ClusterTransport, TransportStatus } from './transport';

export const CLUSTER_CHANNEL = 'krik:v1:events';

function buildRedisOptions(redisUrl: string, enableOfflineQueue: boolean): RedisOptions {
  const isTls = redisUrl.toLowerCase().startsWith('rediss://');
  return {
    lazyConnect: true,
    enableOfflineQueue,
    maxRetriesPerRequest: 1,
    ...(isTls ? { tls: {} } : {}),
    retryStrategy(times: number): number {
      const cap = Math.min(10_000, 200 * 2 ** Math.min(times, 6));
      return Math.max(100, Math.round(Math.random() * cap));
    }
  };
}

export class RedisTransport implements ClusterTransport {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly handlers = new Set<(env: ClusterEnvelope) => void>();
  private readonly reconnectCbs = new Set<() => void>();
  private readonly statusCbs = new Set<(status: TransportStatus) => void>();
  private lastKnownStatus: TransportStatus = 'down';
  private closing = false;
  private subConnectedOnce = false;
  private publishErrorCount = 0;
  private lastErrorWarnAt = 0;

  constructor(redisUrl: string) {
    this.pub = new Redis(redisUrl, buildRedisOptions(redisUrl, false));
    this.sub = new Redis(redisUrl, buildRedisOptions(redisUrl, true));

    this.pub.on('error', (err) => {
      this.warnThrottled('Redis publisher error', err);
      this.notifyStatusChange();
    });
    this.pub.on('ready', () => {
      this.notifyStatusChange();
    });
    this.pub.on('close', () => {
      this.notifyStatusChange();
    });
    this.sub.on('error', (err) => {
      this.warnThrottled('Redis subscriber error', err);
      this.notifyStatusChange();
    });
    this.sub.on('close', () => {
      this.notifyStatusChange();
    });

    this.sub.on('ready', () => {
      void this.handleSubReady();
    });

    this.sub.on('message', (channel, raw) => {
      if (channel !== CLUSTER_CHANNEL) return;
      const env = parseClusterEnvelope(raw);
      if (!env) return;
      for (const h of Array.from(this.handlers)) {
        h(env);
      }
    });
  }

  private warnThrottled(message: string, err: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorWarnAt >= 30_000) {
      this.lastErrorWarnAt = now;
      logger.warn({ err, publishFailures: this.publishErrorCount }, message);
    }
  }

  private notifyStatusChange(): void {
    const next = this.status();
    if (next === this.lastKnownStatus) return;
    this.lastKnownStatus = next;
    for (const cb of Array.from(this.statusCbs)) {
      cb(next);
    }
  }

  private async handleSubReady(): Promise<void> {
    if (this.closing) return;
    try {
      await this.sub.subscribe(CLUSTER_CHANNEL);
      const isReconnect = this.subConnectedOnce;
      this.subConnectedOnce = true;
      this.notifyStatusChange();
      if (isReconnect) {
        logger.info({ channel: CLUSTER_CHANNEL }, 'Redis subscriber reconnected; triggering heal');
        for (const cb of Array.from(this.reconnectCbs)) {
          cb();
        }
      }
    } catch (err) {
      this.warnThrottled('Failed to subscribe on Redis ready', err);
    }
  }

  async connect(): Promise<void> {
    // Allow boot to continue even when Redis is unreachable; ioredis keeps retrying in background.
    await Promise.allSettled([this.pub.connect(), this.sub.connect()]);
  }

  async publish(env: ClusterEnvelope): Promise<void> {
    if (this.closing) return;
    try {
      await this.pub.publish(CLUSTER_CHANNEL, JSON.stringify(env));
    } catch (err) {
      this.publishErrorCount += 1;
      this.warnThrottled('Redis publish failed (fast drop)', err);
    }
  }

  subscribe(handler: (env: ClusterEnvelope) => void): void {
    this.handlers.add(handler);
  }

  onReconnect(cb: () => void): void {
    this.reconnectCbs.add(cb);
  }

  onStatusChange(cb: (status: TransportStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => {
      this.statusCbs.delete(cb);
    };
  }

  status(): TransportStatus {
    if (this.closing) return 'down';
    return this.pub.status === 'ready' && this.sub.status === 'ready' ? 'connected' : 'down';
  }

  async close(): Promise<void> {
    this.closing = true;
    await Promise.allSettled([
      this.sub.quit().catch(() => this.sub.disconnect()),
      this.pub.quit().catch(() => this.pub.disconnect())
    ]);
  }
}
