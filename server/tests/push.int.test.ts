/**
 * PostgreSQL integration tests for Web Push endpoints and PushService wicket alerts using FakeSender.
 * Covers validation, upserts, cooldowns, 40/day caps, 410 pruning, wicket-only gating, and non-blocking advanceMatch.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { BallDto } from '../src/domain/types';
import { PushService } from '../src/push/service';
import { PushSendError, PushSender, PushSendOptions, PushSubscriptionInput } from '../src/push/types';
import { InMemorySlidingWindowLimiter } from '../src/ratelimit/slidingWindow';
import { advanceMatch, registerOnBallCommitted } from '../src/sim/advance';
import { getTestConfig, resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  registerOnBallCommitted(null);
  await teardownTestDb();
});

class FakePushSender implements PushSender {
  readonly calls: Array<{ endpoint: string; payload: string; options: PushSendOptions }> = [];
  nextError: Error | null = null;
  delayMs = 0;

  async send(
    sub: PushSubscriptionInput,
    payloadJson: string,
    options: PushSendOptions
  ): Promise<void> {
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
    this.calls.push({ endpoint: sub.endpoint, payload: payloadJson, options });
  }
}

const VALID_KEYS = {
  p256dh: 'BOr7fakePublicKeyDataForTesting1234567890abcdef',
  auth: 'authSecretToken12345'
};

function makeBallDto(wicket: boolean, seq = 1): BallDto {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 1,
    delivery: seq,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    totalRuns: 0,
    wicket,
    wicketKind: wicket ? 'bowled' : null,
    playerOut: wicket ? 'Aarav Patel' : null,
    commentary: null,
    commentarySource: null,
    ts: '2026-12-26T00:00:00.000Z',
    score: { runs: 12, wickets: wicket ? 1 : 0, legalBalls: seq, overs: `0.${seq}`, runRate: 12 }
  };
}

describe('push integration', () => {
  it('supports disabled mode cleanly without VAPID keys', async () => {
    const disabledCfg = getTestConfig({
      VAPID_PUBLIC_KEY: '',
      VAPID_PRIVATE_KEY: '',
      VAPID_SUBJECT: ''
    });
    const app = createApp(disabledCfg);

    const confRes = await request(app).get('/api/push/config');
    expect(confRes.status).toBe(200);
    expect(confRes.body).toEqual({ enabled: false, publicKey: null });

    const testRes = await request(app)
      .post('/api/push/test')
      .send({ endpoint: 'https://push.example.com/sub/disabled' });
    expect(testRes.status).toBe(503);
  });

  it('validates https/length on subscribe, upserts, deletes, and enforces /test cooldown', async () => {
    let clock = 1_000_000;
    const sender = new FakePushSender();
    const pushCfg = getTestConfig({
      VAPID_PUBLIC_KEY: 'BPublicTestKey123456',
      VAPID_PRIVATE_KEY: 'PrivateTestKey123456',
      VAPID_SUBJECT: 'mailto:test@krikbuzz.local'
    });
    const pushService = new PushService(pushCfg, { sender, now: () => clock });
    const app = createApp(pushCfg, {
      push: { pushService, pushLimiter: new InMemorySlidingWindowLimiter(20, 60_000) }
    });

    const conf = await request(app).get('/api/push/config');
    expect(conf.status).toBe(200);
    expect(conf.body).toEqual({ enabled: true, publicKey: 'BPublicTestKey123456' });

    // Reject http URL and >500-char endpoint
    expect(
      (
        await request(app)
          .post('/api/push/subscribe')
          .send({
            matchId: 'demo',
            subscription: { endpoint: 'http://insecure.example.com/sub', keys: VALID_KEYS }
          })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/push/subscribe')
          .send({
            matchId: 'demo',
            subscription: {
              endpoint: `https://push.example.com/${'a'.repeat(490)}`,
              keys: VALID_KEYS
            }
          })
      ).status
    ).toBe(400);

    // Unknown match -> 404
    expect(
      (
        await request(app)
          .post('/api/push/subscribe')
          .send({
            matchId: 'no-such-match',
            subscription: { endpoint: 'https://push.example.com/sub/1', keys: VALID_KEYS }
          })
      ).status
    ).toBe(404);

    // Upsert twice on same endpoint keeps 1 row and updates keys cleanly
    const ep = 'https://push.example.com/sub/upsert';
    expect(
      (
        await request(app)
          .post('/api/push/subscribe')
          .send({ matchId: 'demo', subscription: { endpoint: ep, keys: VALID_KEYS } })
      ).status
    ).toBe(201);

    const updatedKeys = { ...VALID_KEYS, auth: 'updatedAuthSecret99' };
    expect(
      (
        await request(app)
          .post('/api/push/subscribe')
          .send({ matchId: 'demo', subscription: { endpoint: ep, keys: updatedKeys } })
      ).status
    ).toBe(201);

    const rows = await query<{ auth: string }>('SELECT auth FROM push_subscriptions WHERE endpoint = $1', [
      ep
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].auth).toBe('updatedAuthSecret99');

    // Unknown test endpoint -> 404
    expect(
      (await request(app).post('/api/push/test').send({ endpoint: 'https://push.example.com/missing' }))
        .status
    ).toBe(404);

    // First test sends ok, immediate repeat hits 20s cooldown -> 429, after 20s succeeds again
    const test1 = await request(app).post('/api/push/test').send({ endpoint: ep });
    expect(test1.status).toBe(200);
    expect(sender.calls).toHaveLength(1);

    const test2 = await request(app).post('/api/push/test').send({ endpoint: ep });
    expect(test2.status).toBe(429);

    clock += 20_500;
    const test3 = await request(app).post('/api/push/test').send({ endpoint: ep });
    expect(test3.status).toBe(200);
    expect(sender.calls).toHaveLength(2);

    // Delete endpoint removes row cleanly
    const delRes = await request(app).delete('/api/push/subscribe').send({ endpoint: ep });
    expect(delRes.status).toBe(200);
    expect(
      (await query('SELECT id FROM push_subscriptions WHERE endpoint = $1', [ep])).rows
    ).toHaveLength(0);
  });

  it('triggers only on wicket balls, enforces 30s cooldown & 40/day cap, prunes 410, and never delays advanceMatch', async () => {
    let clock = Date.UTC(2026, 11, 26, 10, 0, 0);
    const sender = new FakePushSender();
    const pushCfg = getTestConfig({
      VAPID_PUBLIC_KEY: 'BPublicTestKey123456',
      VAPID_PRIVATE_KEY: 'PrivateTestKey123456',
      VAPID_SUBJECT: 'mailto:test@krikbuzz.local'
    });
    const pushService = new PushService(pushCfg, { sender, now: () => clock });
    const app = createApp(pushCfg, {
      push: { pushService, pushLimiter: new InMemorySlidingWindowLimiter(20, 60_000) }
    });

    const epA = 'https://push.example.com/sub/a';
    const epB = 'https://push.example.com/sub/b';
    await request(app)
      .post('/api/push/subscribe')
      .send({ matchId: 'demo', subscription: { endpoint: epA, keys: VALID_KEYS } });
    await request(app)
      .post('/api/push/subscribe')
      .send({ matchId: 'demo', subscription: { endpoint: epB, keys: VALID_KEYS } });

    // Non-wicket ball does not send
    const nonWicket = await pushService.pushWicket(makeBallDto(false, 1));
    expect(nonWicket).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(sender.calls).toHaveLength(0);

    // Wicket ball sends to both A and B with expected options
    const first = await pushService.pushWicket(makeBallDto(true, 2));
    expect(first).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(sender.calls[0].options).toEqual({ TTL: 60, urgency: 'high', topic: 'wicket' });

    // Wicket 10s later respects 30s cooldown (0 sent)
    clock += 10_000;
    const cooled = await pushService.pushWicket(makeBallDto(true, 3));
    expect(cooled).toEqual({ sent: 0, removed: 0, failed: 0 });

    // Advance past 30s, set epB sent_today=40 for today -> only epA receives!
    clock += 25_000;
    const todayStr = new Date(clock).toISOString().slice(0, 10);
    await query('UPDATE push_subscriptions SET sent_today = 40, sent_day = $2::date WHERE endpoint = $1', [
      epB,
      todayStr
    ]);
    const capped = await pushService.pushWicket(makeBallDto(true, 4));
    expect(capped).toEqual({ sent: 1, removed: 0, failed: 0 });

    // HTTP 410 Gone deletes epA cleanly
    clock += 35_000;
    sender.nextError = new PushSendError('Gone', 410);
    const gone = await pushService.pushWicket(makeBallDto(true, 5));
    expect(gone).toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(
      (await query('SELECT id FROM push_subscriptions WHERE endpoint = $1', [epA])).rows
    ).toHaveLength(0);

    // Re-subscribe epA and test that a 10s-hanging sender NEVER delays advanceMatch!
    await request(app)
      .post('/api/push/subscribe')
      .send({ matchId: 'demo', subscription: { endpoint: epA, keys: VALID_KEYS } });
    const hangingSender = new FakePushSender();
    hangingSender.delayMs = 10_000;
    const slowPushService = new PushService(pushCfg, { sender: hangingSender, now: () => clock });
    registerOnBallCommitted((ball) => {
      slowPushService.onWicketBall(ball);
    });

    const t0 = Date.now();
    // rng=0.89 lands in NORMAL_WEIGHTS 'wicket' band (0.87..0.92).
    const slowBall = await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.89);
    const elapsedMs = Date.now() - t0;
    expect(slowBall.wicket).toBe(true);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
