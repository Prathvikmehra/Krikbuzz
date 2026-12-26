/**
 * Unit tests for the lane-based LlmRouter: lane selection, daily/hourly caps, DB persistence, 429 exhaustion, and stats.
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { FakeProvider } from '../src/llm/fake';
import { describeLlmConfig, LlmRouter } from '../src/llm/router';
import { LlmCallError, LlmRequest } from '../src/llm/types';
import { InMemoryUsageStore } from '../src/llm/usageRepo';

const sampleReq: LlmRequest = {
  system: 'Classify',
  user: 'hello world',
  json: true,
  maxTokens: 32,
  timeoutMs: 100
};

describe('llm/router', () => {
  it('routes by purpose order, skips missing lanes, and falls back on error without throwing', async () => {
    const gemini = new FakeProvider('gemini', [new LlmCallError('down', 500)]);
    const groq = new FakeProvider('groq', ['{"verdict":"allow","category":"other"}']);

    const router = new LlmRouter({
      providers: { gemini, groq },
      rpm: { gemini: 10, groq: 10 },
      orders: {
        moderation: ['missing_lane', 'gemini', 'groq'],
        commentary: ['groq', 'gemini'],
        ask: ['groq', 'gemini']
      }
    });

    const res = await router.complete('moderation', sampleReq);
    expect(res).toMatchObject({
      ok: true,
      text: '{"verdict":"allow","category":"other"}',
      provider: 'groq'
    });
    expect(gemini.calls).toHaveLength(1);
    expect(groq.calls).toHaveLength(1);
  });

  it('enforces per-lane token-bucket RPM limits and refills over time', async () => {
    let clock = 1_000_000;
    const groq = new FakeProvider('groq', ['ok-1', 'ok-2', 'ok-3']);
    const router = new LlmRouter({
      providers: { groq },
      rpm: { groq: 2 },
      orders: { moderation: ['groq'], commentary: ['groq'], ask: ['groq'] },
      now: () => clock
    });

    expect((await router.complete('moderation', sampleReq)).ok).toBe(true);
    expect((await router.complete('moderation', sampleReq)).ok).toBe(true);

    const throttled = await router.complete('moderation', sampleReq);
    expect(throttled).toMatchObject({ ok: false, reason: 'capacity', errors: ['groq:rate_limited'] });

    // Advance 30s -> 1 token refilled (at 2 RPM = 1 token / 30s)
    clock += 30_000;
    const refilled = await router.complete('moderation', sampleReq);
    expect(refilled).toMatchObject({ ok: true, text: 'ok-3', provider: 'groq' });
  });

  it('opens circuit breaker on 3 failures or short 429 and marks lane exhausted on >10m Retry-After', async () => {
    let clock = 1_000_000;
    const gemini = new FakeProvider('gemini', [
      new LlmCallError('err1', 500),
      new LlmCallError('err2', 500),
      new LlmCallError('err3', 500),
      'recovered'
    ]);
    const router = new LlmRouter({
      providers: { gemini },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'] },
      breakerCooldownMs: 30_000,
      now: () => clock
    });

    await router.complete('moderation', sampleReq);
    await router.complete('moderation', sampleReq);
    await router.complete('moderation', sampleReq);

    const openRes = await router.complete('moderation', sampleReq);
    expect(openRes).toMatchObject({ ok: false, reason: 'capacity', errors: ['gemini:circuit_open'] });
    expect(gemini.calls).toHaveLength(3);

    clock += 30_000;
    const probe = await router.complete('moderation', sampleReq);
    expect(probe).toMatchObject({ ok: true, text: 'recovered', provider: 'gemini' });

    // Long Retry-After (>10m) marks the lane exhausted until that timestamp.
    const groq = new FakeProvider('groq', [
      new LlmCallError('daily quota exhausted', 429, 20 * 60_000),
      'back-online'
    ]);
    const r2 = new LlmRouter({
      lanes: [{ id: 'groq-20b', provider: groq, rpm: 50, rpd: 85 }],
      orders: { moderation: ['groq-20b'] },
      breakerCooldownMs: 30_000,
      now: () => clock
    });

    expect((await r2.complete('moderation', sampleReq)).ok).toBe(false);
    expect(r2.getPublicStatus().lanes[0].circuit).toBe('exhausted');

    clock += 10 * 60_000;
    expect(await r2.complete('moderation', sampleReq)).toMatchObject({
      ok: false,
      reason: 'budget',
      errors: ['groq-20b:exhausted']
    });

    clock += 10 * 60_000;
    expect(await r2.complete('moderation', sampleReq)).toMatchObject({
      ok: true,
      text: 'back-online',
      lane: 'groq-20b'
    });
  });

  it('handles timeouts and concurrency caps returning capacity cleanly', async () => {
    const slow = new FakeProvider('gemini', ['late'], 150);
    const router = new LlmRouter({
      providers: { gemini: slow },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'] },
      concurrencyCaps: { moderation: 4 }
    });

    const timedOut = await router.complete('moderation', { ...sampleReq, timeoutMs: 30 });
    expect(timedOut.ok).toBe(false);

    const hold = new FakeProvider('gemini', ['ok'], 80);
    const cappedRouter = new LlmRouter({
      providers: { gemini: hold },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'] },
      concurrencyCaps: { moderation: 4 }
    });

    const batch = await Promise.all(
      Array.from({ length: 5 }, () =>
        cappedRouter.complete('moderation', { ...sampleReq, timeoutMs: 500 })
      )
    );
    expect(batch.filter((r) => r.ok)).toHaveLength(4);
    expect(batch.filter((r) => !r.ok && r.reason === 'capacity')).toHaveLength(1);
  });

  it('reserves 30% of bucket tokens for high-priority moderation/ask over commentary/summary', async () => {
    const groq = new FakeProvider('groq', ['ok']);
    const gemini = new FakeProvider('gemini', ['fallback']);
    const router = new LlmRouter({
      lanes: [
        { id: 'groq-20b', provider: groq, rpm: 10, rpd: 100 },
        { id: 'gemini-lite', provider: gemini, rpm: 10, rpd: 100 }
      ],
      orders: {
        commentary: ['groq-20b'],
        summary: ['groq-20b'],
        moderation: ['groq-20b'],
        ask: ['groq-20b']
      }
    });

    for (let i = 0; i < 7; i++) {
      expect((await router.complete('commentary', sampleReq)).ok).toBe(true);
    }

    expect(await router.complete('commentary', sampleReq)).toMatchObject({ ok: false, reason: 'capacity' });
    expect(await router.complete('summary', sampleReq)).toMatchObject({ ok: false, reason: 'capacity' });

    expect((await router.complete('moderation', sampleReq)).ok).toBe(true);
    expect((await router.complete('ask', sampleReq)).ok).toBe(true);
    expect((await router.complete('ask', sampleReq)).ok).toBe(true);
    expect((await router.complete('ask', sampleReq)).ok).toBe(false);

    const r2 = new LlmRouter({
      lanes: [
        { id: 'groq-20b', provider: groq, rpm: 10, rpd: 100 },
        { id: 'gemini-lite', provider: gemini, rpm: 10, rpd: 100 }
      ],
      orders: { commentary: ['groq-20b', 'gemini-lite'], moderation: ['groq-20b'] }
    });
    for (let i = 0; i < 7; i++) {
      await r2.complete('moderation', sampleReq);
    }
    const lowFallback = await r2.complete('commentary', sampleReq);
    expect(lowFallback).toMatchObject({ ok: true, lane: 'gemini-lite' });
  });

  it('enforces per-lane RPD, per-purpose daily shares, commentary hourly cap, and persistence across simulated restarts', async () => {
    let clock = Date.UTC(2026, 11, 26, 10, 0, 0);
    const store = new InMemoryUsageStore();

    const makeRouter = () =>
      new LlmRouter({
        lanes: [
          { id: 'gemini-lite', provider: new FakeProvider('gemini', ['ok-g']), rpm: 100, rpd: 3 },
          { id: 'groq-20b', provider: new FakeProvider('groq', ['ok-20b']), rpm: 100, rpd: 5 }
        ],
        orders: {
          commentary: ['gemini-lite', 'groq-20b'],
          moderation: ['gemini-lite', 'groq-20b'],
          ask: ['groq-20b', 'gemini-lite']
        },
        dailyMax: { commentary: 3, moderation: 4, ask: 2 },
        hourlyMax: { commentary: 2 },
        usageStore: store,
        now: () => clock
      });

    const r1 = makeRouter();
    await r1.initPersistence();

    // Commentary hits hourly cap = 2 even though daily share = 3.
    expect((await r1.complete('commentary', sampleReq)).ok).toBe(true);
    expect((await r1.complete('commentary', sampleReq)).ok).toBe(true);
    expect(await r1.complete('commentary', sampleReq)).toMatchObject({ ok: false, reason: 'budget' });

    // Moderation share is independent and still succeeds on gemini-lite (hits lane RPD 3 on gemini-lite), then falls over to groq-20b!
    const m1 = await r1.complete('moderation', sampleReq);
    expect(m1).toMatchObject({ ok: true, lane: 'gemini-lite' }); // gemini-lite now 3/3 today
    const m2 = await r1.complete('moderation', sampleReq);
    expect(m2).toMatchObject({ ok: true, lane: 'groq-20b' }); // gemini-lite skipped -> groq-20b!

    // Simulate process restart with new router reading the same store.
    const r2 = makeRouter();
    await r2.initPersistence();
    const pub = r2.getPublicStatus();
    expect(pub.lanes.find((l) => l.id === 'gemini-lite')?.usedToday).toBe(3);
    expect(pub.lanes.find((l) => l.id === 'groq-20b')?.usedToday).toBe(1);
    expect(pub.purposes.find((p) => p.name === 'commentary')?.usedToday).toBe(2);
    expect(pub.purposes.find((p) => p.name === 'moderation')?.usedToday).toBe(2);

    // Advance 1 hour -> commentary hourly cap resets and hits daily share on 3rd call!
    clock += 60 * 60_000;
    expect((await r2.complete('commentary', sampleReq)).ok).toBe(true);
    expect(await r2.complete('commentary', sampleReq)).toMatchObject({ ok: false, reason: 'budget' });

    // Cross UTC midnight -> daily shares & lane RPD reset cleanly.
    clock = Date.UTC(2026, 11, 27, 0, 1, 0);
    expect(r2.hasBudget('commentary')).toBe(true);
    expect((await r2.complete('commentary', sampleReq)).ok).toBe(true);
  });

  it('short-circuits all purposes when enabled=false and exposes enabled + per-lane outcomes', async () => {
    const groq = new FakeProvider('groq', ['should-not-run']);
    const disabledRouter = new LlmRouter({
      enabled: false,
      lanes: [{ id: 'groq-20b', provider: groq, rpm: 10, rpd: 50 }],
      orders: { moderation: ['groq-20b'], commentary: ['groq-20b'], ask: ['groq-20b'] }
    });

    expect(disabledRouter.isEnabled()).toBe(false);
    expect(disabledRouter.hasAvailableProvider('moderation')).toBe(false);
    expect(disabledRouter.getPublicStatus().enabled).toBe(false);

    const res = await disabledRouter.complete('commentary', sampleReq);
    expect(res).toMatchObject({
      ok: false,
      reason: 'disabled',
      laneOutcomes: [{ lane: 'groq-20b', outcome: 'skipped:disabled' }]
    });
    expect(groq.calls).toHaveLength(0);
  });

  it('does not starve healthy first lane when fallback lane is exhausted and reports laneOutcomes cleanly', async () => {
    let seenTimeoutMs = 0;
    const gemini = {
      name: 'gemini',
      async complete(req: LlmRequest) {
        seenTimeoutMs = req.timeoutMs;
        return 'Cracking hit! Aarav Patel smacks it for six off Meet Pandya.';
      }
    };
    const exhaustedGroq = new FakeProvider('groq', [
      new LlmCallError('quota done', 429, 20 * 60_000)
    ]);

    const router = new LlmRouter({
      lanes: [
        { id: 'gemini-lite', provider: gemini, rpm: 12, rpd: 440 },
        { id: 'groq-20b', provider: exhaustedGroq, rpm: 8, rpd: 85 }
      ],
      orders: { commentary: ['gemini-lite', 'groq-20b'], ask: ['groq-20b'] }
    });

    // Exhaust groq-20b first
    await router.complete('ask', sampleReq);
    expect(router.getPublicStatus().lanes.find((l) => l.id === 'groq-20b')?.circuit).toBe(
      'exhausted'
    );

    // Commentary moment should give gemini-lite the FULL 3000ms budget since groq-20b is unusable.
    const liveRes = await router.complete('commentary', { ...sampleReq, timeoutMs: 3000 });
    expect(liveRes.ok).toBe(true);
    expect(seenTimeoutMs).toBe(3000);
    expect(liveRes.laneOutcomes).toEqual([{ lane: 'gemini-lite', outcome: 'ok' }]);

    // Exhaust gemini-lite low-priority 30% reserve (12 RPM -> 8 low calls allowed; 9th skipped:rpm_reserve)
    for (let i = 0; i < 7; i++) {
      expect((await router.complete('commentary', sampleReq)).ok).toBe(true);
    }
    const ninth = await router.complete('commentary', sampleReq);
    expect(ninth).toMatchObject({
      ok: false,
      reason: 'capacity',
      laneOutcomes: [
        { lane: 'gemini-lite', outcome: 'skipped:rpm_reserve' },
        { lane: 'groq-20b', outcome: 'skipped:exhausted' }
      ]
    });
  });

  it('defaults moderation lane order to [groq-20b, gemini-lite, groq-120b] and tracks rolling 50-call moderation latency', async () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/dev',
      JWT_SECRET: 'secret-key-with-more-than-32-characters',
      GROQ_API_KEY: 'fake-groq',
      GEMINI_API_KEY: 'fake-gemini'
    });
    const desc = describeLlmConfig(cfg) as {
      purposes: { moderation: { lanes: string[] } };
    };
    expect(desc.purposes.moderation.lanes).toEqual(['groq-20b', 'gemini-lite', 'groq-120b']);

    let clock = 1_000_000;
    const durations = Array.from({ length: 55 }, (_, idx) => (idx + 1) * 10);
    let callIdx = 0;
    const makeTimedProvider = (name: string, durationMs: number) => ({
      name,
      async complete() {
        clock += durationMs;
        return '{"verdict":"allow","category":"other"}';
      }
    });

    const seqRouter = new LlmRouter({
      lanes: [
        {
          id: 'groq-20b',
          provider: {
            name: 'groq',
            async complete() {
              const ms = durations[callIdx++];
              clock += ms;
              return 'ok';
            }
          },
          rpm: 200,
          rpd: 500
        },
        {
          id: 'gemini-lite',
          provider: makeTimedProvider('gemini', 800),
          rpm: 200,
          rpd: 500
        }
      ],
      orders: {
        moderation: ['groq-20b', 'gemini-lite'],
        ask: ['gemini-lite']
      },
      now: () => clock
    });

    expect(seqRouter.getPublicStatus().latency.moderation).toEqual({
      count: 0,
      p50Ms: 0,
      p95Ms: 0,
      lastLane: null
    });

    await seqRouter.complete('ask', sampleReq);
    expect(seqRouter.getPublicStatus().latency.moderation.count).toBe(0);

    for (let i = 0; i < 55; i++) {
      await seqRouter.complete('moderation', sampleReq);
    }

    // Window holds 60, 70, ..., 550 (50 items). p50 (idx 24) = 300, p95 (idx 47) = 530.
    expect(seqRouter.getPublicStatus().latency.moderation).toEqual({
      count: 50,
      p50Ms: 300,
      p95Ms: 530,
      lastLane: 'groq-20b'
    });
  });
});
