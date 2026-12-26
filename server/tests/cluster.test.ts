/**
 * Pure offline unit tests for cluster envelope parsing, SharedWarmMatchTracker, /api/status, and INSTANCE_COUNT scaling.
 * Runs completely without Redis or external network access.
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { LocalTransport } from '../src/cluster/localTransport';
import { ClusterFacade } from '../src/cluster/cluster';
import { parseClusterEnvelope } from '../src/cluster/envelope';
import { SharedWarmMatchTracker, WarmKeyValueStore } from '../src/commentary/warmShared';
import { loadConfig } from '../src/config';
import { createLlmRouterFromConfig, describeLlmConfig } from '../src/llm/router';

class FakeWarmKv implements WarmKeyValueStore {
  readonly store = new Map<string, number>();
  setCalls = 0;
  throwErrors = false;

  constructor(private readonly now: () => number) {}

  async setWarm(key: string, ttlSeconds: number): Promise<void> {
    this.setCalls += 1;
    if (this.throwErrors) throw new Error('redis down');
    this.store.set(key, this.now() + ttlSeconds * 1000);
  }

  async exists(key: string): Promise<boolean> {
    if (this.throwErrors) throw new Error('redis down');
    const exp = this.store.get(key);
    if (exp === undefined || exp <= this.now()) {
      this.store.delete(key);
      return false;
    }
    return true;
  }
}

describe('cluster/envelope', () => {
  it('validates ball and room envelopes and drops malformed inputs cleanly', () => {
    const validBall = JSON.stringify({
      v: 1,
      origin: 'inst-a',
      kind: 'ball',
      matchId: 'demo',
      payload: {
        type: 'ball',
        seq: 1,
        matchId: 'demo',
        gameNo: 1,
        innings: 1,
        over: 1,
        delivery: 1,
        legal: true,
        batter: 'Aarav Patel',
        nonStriker: 'Devansh Shah',
        bowler: 'Meet Pandya',
        runsBat: 4,
        extraType: null,
        extraRuns: 0,
        totalRuns: 4,
        wicket: false,
        wicketKind: null,
        playerOut: null,
        commentary: null,
        commentarySource: null,
        ts: '2026-12-26T00:00:00.000Z',
        score: { runs: 4, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 24 }
      }
    });
    expect(parseClusterEnvelope(validBall)?.kind).toBe('ball');

    const validChat = JSON.stringify({
      v: 1,
      origin: 'inst-b',
      kind: 'room',
      matchId: 'demo',
      payload: {
        type: 'chat',
        id: 1,
        matchId: 'demo',
        userId: 'u-1',
        name: 'Fan',
        text: 'Nice shot',
        createdAt: '2026-12-26T00:00:00.000Z'
      }
    });
    expect(parseClusterEnvelope(validChat)?.kind).toBe('room');

    expect(parseClusterEnvelope('not json')).toBeNull();
    expect(parseClusterEnvelope(JSON.stringify({ v: 2, origin: 'a', kind: 'ball' }))).toBeNull();
    expect(
      parseClusterEnvelope(
        JSON.stringify({
          v: 1,
          origin: 'a',
          kind: 'room',
          matchId: 'demo',
          payload: { type: 'unknown' }
        })
      )
    ).toBeNull();
  });
});

describe('commentary/SharedWarmMatchTracker', () => {
  it('shares warm state across instances, enforces 20s write throttle & TTL expiry, and falls back locally on error', async () => {
    let clock = 1_000_000;
    const kv = new FakeWarmKv(() => clock);
    const instB = new SharedWarmMatchTracker(kv, 60, () => clock);
    const instA = new SharedWarmMatchTracker(kv, 60, () => clock);

    expect(await instA.isWarm('demo')).toBe(false);

    instB.markHttpRead('demo');
    instB.markHttpRead('demo'); // Throttled within 20s
    await new Promise((r) => setTimeout(r, 10));
    expect(kv.setCalls).toBe(1);

    // Advance past 1s negative read cache so Instance A queries shared KV and sees warm state!
    clock += 1_001;
    expect(await instA.isWarm('demo')).toBe(true);

    // Expire TTL past 60s and 1s read cache
    clock += 62_000;
    expect(await instA.isWarm('demo')).toBe(false);

    // When KV throws, instance falls back cleanly to local marker
    kv.throwErrors = true;
    instA.setRoomCount('demo', 2);
    expect(await instA.isWarm('demo')).toBe(true);
    instA.setRoomCount('demo', 0);
    expect(await instA.isWarm('demo')).toBe(false);
  });
});

describe('cluster/config & app observability', () => {
  it('divides RPM and ASK_LLM_DAILY_MAX by INSTANCE_COUNT while leaving commentary/summary budgets intact', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/dev',
      JWT_SECRET: 'secret-key-with-more-than-32-characters',
      GEMINI_API_KEY: 'fake-gem-key',
      GROQ_API_KEY: 'fake-groq-key',
      GEMINI_RPM: '12',
      GROQ_RPM: '8',
      GROQ_120B_RPM: '8',
      ASK_LLM_DAILY_MAX: '150',
      COMMENTARY_LLM_DAILY_MAX: '150',
      SUMMARY_LLM_DAILY_MAX: '40',
      INSTANCE_COUNT: '3'
    });

    const desc = describeLlmConfig(cfg) as {
      lanes: Record<string, { rpm: number }>;
      purposes: Record<string, { dailyMax: number }>;
    };
    expect(desc.lanes['gemini-lite'].rpm).toBe(4);
    expect(desc.lanes['groq-20b'].rpm).toBe(2);
    expect(desc.lanes['groq-120b'].rpm).toBe(2);
    expect(desc.purposes.ask.dailyMax).toBe(50);
    expect(desc.purposes.commentary.dailyMax).toBe(150);
    expect(desc.purposes.summary.dailyMax).toBe(40);

    const router = createLlmRouterFromConfig(cfg);
    expect(router.llmStats().purposes.ask.dailyMax).toBe(50);
    expect(router.llmStats().purposes.commentary.dailyMax).toBe(150);
  });

  it('adds X-Instance-Id header, keeps /api/health minimal, and serves cluster fields in /api/status', async () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/dev',
      JWT_SECRET: 'secret-key-with-more-than-32-characters',
      INSTANCE_ID: 'node-alpha',
      INSTANCE_COUNT: '2'
    });
    const cluster = new ClusterFacade('node-alpha', new LocalTransport());
    const app = createApp(cfg, {
      cluster,
      isLeader: () => true,
      getHubStats: () => ({ wsConnections: 3, rooms: { demo: { clients: 3, ringLastSeq: 19 } } })
    });

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.headers['x-instance-id']).toBe('node-alpha');
    expect(health.body).toEqual({ status: 'ok' });

    const status = await request(app).get('/api/status');
    expect(status.status).toBe(200);
    expect(status.headers['x-instance-id']).toBe('node-alpha');
    expect(status.body).toMatchObject({
      status: 'ok',
      build: { commit: 'dev' },
      instanceId: 'node-alpha',
      instanceCount: 2,
      redis: 'disabled',
      leader: true,
      wsConnections: 3,
      rooms: { demo: { clients: 3, ringLastSeq: 19 } },
      llm: { enabled: true },
      chat: { sendLatency: { count: 0, p50Ms: 0, p95Ms: 0 } }
    });
    expect(typeof status.body.build.startedAt).toBe('string');
    expect(typeof status.body.uptimeSeconds).toBe('number');
    expect(status.body.llm.providersEnabledPerPurpose).toBeDefined();
    expect(status.body.llm.latency).toEqual({
      moderation: { count: 0, p50Ms: 0, p95Ms: 0, lastLane: null }
    });
  });
});
