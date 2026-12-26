/**
 * Bounded fire-and-forget Web Push service for wicket alerts and test notifications.
 * Sends in chunks of 25 via Promise.allSettled, enforces cooldowns/caps, and cleans up 404/410/5x failures.
 */
import { AppConfig } from '../config';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import {
  deletePushSubscriptionById,
  findEligibleMatchSubscriptions,
  findPushSubscriptionByEndpoint,
  markPushSendFailure,
  markPushSentSuccess
} from './repo';
import {
  buildWicketPayload,
  PushSendError,
  PushSender,
  StoredPushSubscription,
  WebPushSender
} from './types';

const CHUNK_SIZE = 25;
const MAX_QUEUED_TASKS = 20;
const TEST_COOLDOWN_MS = 20_000;

export function isPushConfigured(config: AppConfig): boolean {
  return Boolean(
    config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY && config.VAPID_SUBJECT
  );
}

export function createPushSenderFromConfig(config: AppConfig): PushSender | null {
  if (!isPushConfigured(config)) return null;
  return new WebPushSender(
    config.VAPID_SUBJECT!,
    config.VAPID_PUBLIC_KEY!,
    config.VAPID_PRIVATE_KEY!
  );
}

export class PushService {
  private readonly sender: PushSender | null;
  private readonly publicKey: string | null;
  private readonly now: () => number;
  private readonly lastTestByEndpoint = new Map<string, number>();
  private queue: Array<() => Promise<void>> = [];
  private processing = false;

  constructor(
    config: AppConfig,
    options: {
      sender?: PushSender | null;
      now?: () => number;
    } = {}
  ) {
    this.now = options.now ?? Date.now;
    if (options.sender !== undefined) {
      this.sender = options.sender;
      this.publicKey = config.VAPID_PUBLIC_KEY ?? 'test-public-key';
    } else {
      this.sender = createPushSenderFromConfig(config);
      this.publicKey = this.sender ? config.VAPID_PUBLIC_KEY! : null;
    }
  }

  getConfig(): { enabled: boolean; publicKey: string | null } {
    return {
      enabled: Boolean(this.sender && this.publicKey),
      publicKey: this.sender ? this.publicKey : null
    };
  }

  onWicketBall(dto: BallDto): void {
    if (!dto.wicket || !this.sender) return;
    if (this.queue.length >= MAX_QUEUED_TASKS) {
      logger.warn({ matchId: dto.matchId, seq: dto.seq }, 'Push queue full; dropping wicket alert');
      return;
    }
    this.queue.push(async () => {
      await this.pushWicket(dto);
    });
    void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        try {
          await task();
        } catch (err) {
          logger.warn({ err }, 'Push background task failed');
        }
      }
    } finally {
      this.processing = false;
    }
  }

  async pushWicket(dto: BallDto): Promise<{ sent: number; removed: number; failed: number }> {
    if (!dto.wicket || !this.sender) {
      return { sent: 0, removed: 0, failed: 0 };
    }

    const nowDate = new Date(this.now());
    const subs = await findEligibleMatchSubscriptions(dto.matchId, nowDate);
    if (subs.length === 0) {
      return { sent: 0, removed: 0, failed: 0 };
    }

    const payloadJson = JSON.stringify(buildWicketPayload(dto));
    let sent = 0;
    let removed = 0;
    let failed = 0;

    for (let i = 0; i < subs.length; i += CHUNK_SIZE) {
      const chunk = subs.slice(i, i + CHUNK_SIZE);
      const results = await Promise.allSettled(
        chunk.map((sub) => this.sendSingle(sub, payloadJson, nowDate))
      );
      for (const r of results) {
        if (r.status === 'fulfilled') {
          if (r.value === 'sent') sent += 1;
          else if (r.value === 'removed') removed += 1;
          else failed += 1;
        } else {
          failed += 1;
        }
      }
    }

    return { sent, removed, failed };
  }

  private async sendSingle(
    sub: StoredPushSubscription,
    payloadJson: string,
    nowDate: Date
  ): Promise<'sent' | 'removed' | 'failed'> {
    if (!this.sender) return 'failed';
    try {
      await this.sender.send(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth }
        },
        payloadJson,
        { TTL: 60, urgency: 'high', topic: 'wicket' }
      );
      await markPushSentSuccess(sub.id, nowDate);
      return 'sent';
    } catch (err) {
      const status = err instanceof PushSendError ? err.statusCode : undefined;
      if (status === 404 || status === 410) {
        await deletePushSubscriptionById(sub.id);
        return 'removed';
      }
      const nextFailures = await markPushSendFailure(sub.id);
      return nextFailures >= 5 ? 'removed' : 'failed';
    }
  }

  async sendTestNotification(endpoint: string): Promise<
    | { ok: true }
    | { ok: false; code: 'DISABLED' | 'NOT_FOUND' | 'COOLDOWN' | 'FAILED'; retryAfterSec?: number }
  > {
    if (!this.sender) {
      return { ok: false, code: 'DISABLED' };
    }
    const sub = await findPushSubscriptionByEndpoint(endpoint);
    if (!sub) {
      return { ok: false, code: 'NOT_FOUND' };
    }

    const nowMs = this.now();
    const lastMem = this.lastTestByEndpoint.get(endpoint) ?? 0;
    const lastDb = sub.lastSentAt ? sub.lastSentAt.getTime() : 0;
    const lastAt = Math.max(lastMem, lastDb);
    const elapsed = nowMs - lastAt;
    if (lastAt > 0 && elapsed < TEST_COOLDOWN_MS) {
      return {
        ok: false,
        code: 'COOLDOWN',
        retryAfterSec: Math.ceil((TEST_COOLDOWN_MS - elapsed) / 1000)
      };
    }

    const payloadJson = JSON.stringify({
      title: 'Krikbuzz Live',
      body: 'Wicket alerts are turned on for this match.',
      url: `/#/match/${sub.matchId}`,
      tag: `test-${sub.matchId}`
    });

    this.lastTestByEndpoint.set(endpoint, nowMs);
    const res = await this.sendSingle(sub, payloadJson, new Date(nowMs));
    if (res === 'sent') {
      return { ok: true };
    }
    return { ok: false, code: 'FAILED' };
  }
}
