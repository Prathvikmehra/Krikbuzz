/**
 * Integration tests for match chat, per-user rate limits, moderation fail-open, and WS room delivery.
 * Injects FakeProvider via createApp(cfg, deps) so zero real LLM calls occur.
 */
import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { FakeProvider } from '../src/llm/fake';
import { LlmRouter } from '../src/llm/router';
import { LlmCallError } from '../src/llm/types';
import { ModerationService } from '../src/moderation/service';
import { InMemorySlidingWindowLimiter } from '../src/ratelimit/slidingWindow';
import { startHub } from '../src/ws/hub';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;

async function signupFan(
  app: ReturnType<typeof createApp>,
  email: string,
  name: string
): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'password123',
    name
  });
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  await teardownTestDb();
});

describe('chat integration', () => {
  it('validates auth, text bounds (1..280 code points), and unknown matches', async () => {
    const app = createApp(cfg, {
      moderation: new ModerationService(
        new LlmRouter({
          providers: { gemini: new FakeProvider('gemini', ['{"verdict":"allow","category":"other"}']) },
          rpm: { gemini: 100 },
          orders: { moderation: ['gemini'], commentary: [], ask: [] }
        })
      )
    });

    expect((await request(app).post('/api/matches/demo/chat').send({ text: 'hi' })).status).toBe(401);

    const fan = await signupFan(app, 'chat1@example.com', 'Chat One');

    expect(
      (
        await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: '' })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: '   \n\t  ' })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: 'a'.repeat(281) })
      ).status
    ).toBe(400);

    expect(
      (
        await request(app)
          .post('/api/matches/missing-id/chat')
          .set('Authorization', `Bearer ${fan.token}`)
          .send({ text: 'hello' })
      ).status
    ).toBe(404);

    const valid280 = ('Great match! ').repeat(21) + 'Go팀1234';
    const text280 = [...valid280].slice(0, 280).join('');
    const ok280 = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ text: text280 });
    expect(ok280.status).toBe(201);
    expect([...ok280.body.message.text]).toHaveLength(280);
  });

  it('enforces per-user 5/10s limit, handles 20 parallel bursts, releases on 422, and allows duplicates', async () => {
    let clock = 1_000_000;
    const messageLimiter = new InMemorySlidingWindowLimiter(5, 10_000, () => clock);
    const attemptLimiter = new InMemorySlidingWindowLimiter(50, 10_000, () => clock);
    const moderation = new ModerationService(
      new LlmRouter({
        providers: { gemini: new FakeProvider('gemini', ['{"verdict":"allow","category":"other"}']) },
        rpm: { gemini: 100 },
        orders: { moderation: ['gemini'], commentary: [], ask: [] }
      })
    );
    const app = createApp(cfg, { moderation, messageLimiter, attemptLimiter });

    const fanA = await signupFan(app, 'burst@example.com', 'Burst Fan');
    const fanB = await signupFan(app, 'other@example.com', 'Other Fan');

    // 3 blocked (422) messages do NOT consume the 5-message budget and log to moderation_log
    for (let i = 0; i < 3; i++) {
      const blocked = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanA.token}`)
        .send({ text: 'what the fuck' });
      expect(blocked.status).toBe(422);
      expect(blocked.body.error.code).toBe('MESSAGE_BLOCKED');
      expect(blocked.headers['server-timing']).toMatch(
        /validate;dur=[\d.]+.*ratelimit;dur=[\d.]+.*rules;dur=[\d.]+.*llm;desc="[^"]+";dur=[\d.]+.*db;dur=[\d.]+.*total;dur=[\d.]+/
      );
    }

    const logRows = await query<{ layer: string; category: string }>(
      'SELECT layer, category FROM moderation_log'
    );
    expect(logRows.rows).toHaveLength(3);

    // Identical repeated text still gets 5 x 201 and 15 x 429 across 20 parallel requests
    const burst = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ text: 'Go Kalol Kings!' })
      )
    );
    const ok201 = burst.filter((r) => r.status === 201);
    const limited429 = burst.filter((r) => r.status === 429);
    expect(ok201).toHaveLength(5);
    expect(limited429).toHaveLength(15);
    expect(limited429[0].headers['retry-after']).toBeDefined();
    expect(ok201[0].headers['server-timing']).toMatch(
      /validate;dur=[\d.]+.*ratelimit;dur=[\d.]+.*rules;dur=[\d.]+.*llm;desc="(?:gemini|cache)";dur=[\d.]+.*db;dur=[\d.]+.*total;dur=[\d.]+/
    );
    expect(limited429[0].headers['server-timing']).toMatch(
      /validate;dur=[\d.]+.*ratelimit;dur=[\d.]+.*rules;dur=[\d.]+.*llm;desc="none";dur=[\d.]+.*db;dur=[\d.]+.*total;dur=[\d.]+/
    );

    const statusRes = await request(app).get('/api/status');
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.chat.sendLatency.count).toBeGreaterThanOrEqual(23);
    expect(typeof statusRes.body.chat.sendLatency.p50Ms).toBe('number');
    expect(typeof statusRes.body.chat.sendLatency.p95Ms).toBe('number');

    // Another user on the same IP is completely unaffected
    const fanBRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ text: 'Great match!' });
    expect(fanBRes.status).toBe(201);

    // Advancing clock past 10s lets fanA post again
    clock += 10_001;
    const afterWindow = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ text: 'Back again!' });
    expect(afterWindow.status).toBe(201);

    // Verify GET /chat since filtering, ordering, limit capping, and since=abc -> 400
    const listAll = await request(app).get('/api/matches/demo/chat');
    expect(listAll.status).toBe(200);
    expect(listAll.body.messages).toHaveLength(7);
    const firstId = listAll.body.messages[0].id as number;

    const sinceRes = await request(app).get(`/api/matches/demo/chat?since=${firstId}&limit=500`);
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.messages).toHaveLength(6);
    expect(sinceRes.body.messages[0].id).toBeGreaterThan(firstId);

    expect((await request(app).get('/api/matches/demo/chat?since=abc')).status).toBe(400);
  });

  it('fails open with moderation=rules_only when fake LLM fails and broadcasts chat over WebSocket without seq', async () => {
    const downLlm = new LlmRouter({
      providers: { gemini: new FakeProvider('gemini', [new LlmCallError('down', 503)]) },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'], commentary: [], ask: [] }
    });
    const app = createApp(cfg, { moderation: new ModerationService(downLlm) });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    const hub = await startHub(server, cfg);

    try {
      const fan = await signupFan(app, 'wsfan@example.com', 'WS Fan');
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
      const received: Array<Record<string, unknown>> = [];

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS caught_up timeout')), 10_000);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          received.push(msg);
          if (msg.type === 'caught_up') {
            clearTimeout(timer);
            resolve();
          }
        });
      });

      const postRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'Awesome boundary by Kalol Kings' });
      expect(postRes.status).toBe(201);

      const dbRow = await query<{ moderation: string }>(
        'SELECT moderation FROM chat_messages WHERE id = $1',
        [postRes.body.message.id]
      );
      expect(dbRow.rows[0].moderation).toBe('rules_only');

      // Non-Latin message is held with 503 MODERATION_UNAVAILABLE when LLM is down and NOT stored
      const holdRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ text: 'यह बहुत बढ़िया मैच है' });
      expect(holdRes.status).toBe(503);
      expect(holdRes.body.error.code).toBe('MODERATION_UNAVAILABLE');
      const countRes = await query<{ cnt: string }>(
        "SELECT COUNT(*) AS cnt FROM chat_messages WHERE match_id = 'demo'"
      );
      expect(Number(countRes.rows[0].cnt)).toBe(1);

      await new Promise<void>((resolve, reject) => {
        if (received.some((m) => m.type === 'chat')) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error('WS chat broadcast timeout')), 5000);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (msg.type === 'chat') {
            received.push(msg);
            clearTimeout(timer);
            resolve();
          }
        });
      });

      const chatEvent = received.find((m) => m.type === 'chat')!;
      expect(chatEvent).toMatchObject({
        type: 'chat',
        matchId: 'demo',
        name: 'WS Fan',
        text: 'Awesome boundary by Kalol Kings'
      });
      expect('seq' in chatEvent).toBe(false);

      ws.close();
    } finally {
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
