/**
 * Unit tests for LlmRouter: provider ordering, fallback, missing keys, token buckets, circuit breaker, timeout, and concurrency cap.
 */
import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../src/llm/fake';
import { LlmRouter } from '../src/llm/router';
import { LlmCallError, LlmRequest } from '../src/llm/types';

const sampleReq: LlmRequest = {
  system: 'Classify',
  user: 'hello world',
  json: true,
  maxTokens: 32,
  timeoutMs: 100
};

describe('llm/router', () => {
  it('routes by purpose order, skips missing providers, and falls back on error', async () => {
    const gemini = new FakeProvider('gemini', [new LlmCallError('down', 500)]);
    const groq = new FakeProvider('groq', ['{"verdict":"allow","category":"other"}']);

    const router = new LlmRouter({
      providers: { gemini, groq },
      rpm: { gemini: 10, groq: 10 },
      orders: {
        moderation: ['missing_provider', 'gemini', 'groq'],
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

  it('enforces per-provider token-bucket RPM limits and refills over time', async () => {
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
    expect(throttled).toMatchObject({ ok: false, reason: 'groq:rate_limited' });

    // Advance 30s -> 1 token refilled (at 2 RPM = 1 token / 30s)
    clock += 30_000;
    const refilled = await router.complete('moderation', sampleReq);
    expect(refilled).toMatchObject({ ok: true, text: 'ok-3', provider: 'groq' });
  });

  it('opens circuit breaker on 3 failures or 429 (honouring Retry-After) and recovers after cooldown', async () => {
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
      orders: { moderation: ['gemini'], commentary: ['gemini'], ask: ['gemini'] },
      breakerCooldownMs: 30_000,
      now: () => clock
    });

    await router.complete('moderation', sampleReq);
    await router.complete('moderation', sampleReq);
    await router.complete('moderation', sampleReq);

    // 4th call immediately skips due to open breaker
    const openRes = await router.complete('moderation', sampleReq);
    expect(openRes).toMatchObject({ ok: false, reason: 'gemini:circuit_open' });
    expect(gemini.calls).toHaveLength(3);

    // After 30s cooldown, half-open probe succeeds and closes breaker
    clock += 30_000;
    const probe = await router.complete('moderation', sampleReq);
    expect(probe).toMatchObject({ ok: true, text: 'recovered', provider: 'gemini' });

    // Test single 429 with Retry-After: 45s
    const groq = new FakeProvider('groq', [
      new LlmCallError('rate', 429, 45_000),
      'groq-ok'
    ]);
    const r2 = new LlmRouter({
      providers: { groq },
      rpm: { groq: 50 },
      orders: { moderation: ['groq'], commentary: ['groq'], ask: ['groq'] },
      breakerCooldownMs: 30_000,
      now: () => clock
    });

    const first429 = await r2.complete('moderation', sampleReq);
    expect(first429.ok).toBe(false);
    clock += 35_000; // < 45s Retry-After -> still open
    expect(await r2.complete('moderation', sampleReq)).toMatchObject({
      ok: false,
      reason: 'groq:circuit_open'
    });
    clock += 10_000; // 45s total -> closed
    expect(await r2.complete('moderation', sampleReq)).toMatchObject({
      ok: true,
      text: 'groq-ok',
      provider: 'groq'
    });
  });

  it('handles provider timeouts and enforces per-purpose concurrency caps', async () => {
    const slow = new FakeProvider('gemini', ['late'], 150);
    const router = new LlmRouter({
      providers: { gemini: slow },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'], commentary: ['gemini'], ask: ['gemini'] },
      concurrencyCaps: { moderation: 4 }
    });

    // Timeout test (delay 150ms > timeoutMs 30ms)
    const timedOut = await router.complete('moderation', { ...sampleReq, timeoutMs: 30 });
    expect(timedOut.ok).toBe(false);

    // Concurrency cap = 4 -> 5th concurrent call returns concurrency_cap immediately
    const hold = new FakeProvider('gemini', ['ok'], 80);
    const cappedRouter = new LlmRouter({
      providers: { gemini: hold },
      rpm: { gemini: 50 },
      orders: { moderation: ['gemini'], commentary: ['gemini'], ask: ['gemini'] },
      concurrencyCaps: { moderation: 4 }
    });

    const batch = await Promise.all(
      Array.from({ length: 5 }, () =>
        cappedRouter.complete('moderation', { ...sampleReq, timeoutMs: 500 })
      )
    );
    const successes = batch.filter((r) => r.ok);
    const capped = batch.filter((r) => !r.ok && r.reason === 'concurrency_cap');
    expect(successes).toHaveLength(4);
    expect(capped).toHaveLength(1);
  });

  it('splits a 2500ms budget across primary and fallback providers without exceeding the deadline', async () => {
    let clock = 1_000_000;
    const primary = new FakeProvider('gemini', [
      async (req) => {
        // Simulate primary using its allocated 1500ms slice and timing out.
        clock += req.timeoutMs;
        throw new LlmCallError('timeout');
      }
    ]);
    const secondary = new FakeProvider('groq', ['{"verdict":"allow","category":"other"}']);

    const router = new LlmRouter({
      providers: { gemini: primary, groq: secondary },
      rpm: { gemini: 20, groq: 20 },
      orders: { moderation: ['gemini', 'groq'], commentary: ['groq'], ask: ['groq'] },
      now: () => clock
    });

    const res = await router.complete('moderation', { ...sampleReq, timeoutMs: 2500 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.provider).toBe('groq');
    }
    expect(primary.calls[0].timeoutMs).toBe(1500);
    expect(secondary.calls[0].timeoutMs).toBe(1000);
  });
});
