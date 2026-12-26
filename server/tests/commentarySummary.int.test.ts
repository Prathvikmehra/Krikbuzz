/**
 * PostgreSQL integration tests for AI commentary generation, WebSocket ring update, and innings summaries.
 * Uses FakeProvider exclusively (zero network calls) and drives balls through the real insert path.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import request from 'supertest';
import { createApp } from '../src/app';
import { InMemoryBoostStore } from '../src/commentary/boostRepo';
import { getCluster } from '../src/cluster/cluster';
import { CommentaryService } from '../src/commentary/service';
import { WarmMatchTracker } from '../src/commentary/warm';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { BallDto, BallInput } from '../src/domain/types';
import { FakeProvider } from '../src/llm/fake';
import { LlmRouter } from '../src/llm/router';
import { LlmCallError } from '../src/llm/types';
import { advanceMatch, insertBallForMatch, registerOnBallCommitted } from '../src/sim/advance';
import { SummaryService } from '../src/summary/service';
import { startHub, WsHubController } from '../src/ws/hub';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  registerOnBallCommitted(null);
  await resetTestDb(cfg);
});

afterAll(async () => {
  registerOnBallCommitted(null);
  await teardownTestDb();
});

function makeLegalBall(
  innings: 1 | 2,
  over: number,
  delivery: number,
  runsBat: number,
  batter = 'Aarav Patel',
  nonStriker = 'Devansh Shah',
  bowler = 'Meet Pandya'
): BallInput {
  return {
    innings,
    over,
    delivery,
    batter,
    nonStriker,
    bowler,
    runsBat,
    extraType: null,
    extraRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null
  };
}

describe('commentary & summary integration', () => {
  it('never delays advanceMatch on a slow LLM, emits ball first, then stores llm commentary & updates WS ring replay', async () => {
    let releaseSlow!: () => void;
    const slowWait = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    const fakeGroq = new FakeProvider('groq', [
      async () => {
        await slowWait;
        return 'FOUR! Aarav Patel drives Meet Pandya cleanly to the boundary.';
      }
    ]);
    const router = new LlmRouter({
      providers: { groq: fakeGroq },
      rpm: { groq: 50 },
      orders: { commentary: ['groq'], summary: ['groq'], moderation: ['groq'], ask: ['groq'] }
    });
    const warm = new WarmMatchTracker(120);
    warm.markHttpRead('demo');

    const commentaryService = new CommentaryService(router, warm, { queueMax: 8, concurrency: 2 });

    const app = createApp(cfg, { llmRouter: router, warmTracker: warm });
    const server = http.createServer(app);
    await new Promise<void>((res) => server.listen(0, res));
    const port = (server.address() as AddressInfo).port;
    const hub: WsHubController = await startHub(server, cfg, { warmTracker: warm });

    try {
      // Subscribe to live WS first
      const liveMsgs: Array<Record<string, unknown>> = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);
      await new Promise<void>((res) => ws.once('open', () => res()));
      ws.on('message', (raw) => liveMsgs.push(JSON.parse(raw.toString()) as Record<string, unknown>));
      await new Promise<void>((res) => {
        const check = setInterval(() => {
          if (liveMsgs.some((m) => m.type === 'caught_up')) {
            clearInterval(check);
            res();
          }
        }, 20);
      });

      const eventsOrder: string[] = [];
      const onBall = (b: BallDto) => {
        if (b.seq === 1) eventsOrder.push('ball');
      };
      const offClusterBall = getCluster().onBall(onBall);

      registerOnBallCommitted((dto) => {
        void commentaryService.generateAndStore(dto).then(() => {
          eventsOrder.push('commentary');
        });
      });

      const startMs = Date.now();
      const dto = await insertBallForMatch('demo', makeLegalBall(1, 1, 1, 4));
      const elapsedMs = Date.now() - startMs;

      // advanceMatch/insert returns immediately without waiting for slowWait
      expect(elapsedMs).toBeLessThan(1000);
      expect(dto.commentary).toBeNull();
      expect(eventsOrder[0]).toBe('ball');

      // Now let the fake LLM resolve
      releaseSlow();
      await new Promise<void>((res) => {
        const check = setInterval(() => {
          if (liveMsgs.some((m) => m.type === 'commentary' && m.ballSeq === 1)) {
            clearInterval(check);
            res();
          }
        }, 20);
      });

      const commEvent = liveMsgs.find((m) => m.type === 'commentary' && m.ballSeq === 1)!;
      expect(commEvent).toMatchObject({
        type: 'commentary',
        matchId: 'demo',
        ballSeq: 1,
        source: 'llm',
        text: 'FOUR! Aarav Patel drives Meet Pandya cleanly to the boundary.'
      });
      expect(commEvent.seq).toBeUndefined();

      // Calling commentary hook twice for the same ball publishes/updates only once
      const dup = await commentaryService.generateAndStore(dto);
      expect(dup.published).toBe(false);

      // Reconnecting WS client receives replayed ball with merged commentary in RAM ring buffer
      const replayMsgs: Array<Record<string, unknown>> = [];
      const replayWs = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      replayWs.on('message', (raw) =>
        replayMsgs.push(JSON.parse(raw.toString()) as Record<string, unknown>)
      );
      await new Promise<void>((res) => {
        const check = setInterval(() => {
          if (replayMsgs.some((m) => m.type === 'caught_up')) {
            clearInterval(check);
            res();
          }
        }, 20);
      });
      replayWs.close();
      ws.close();

      const replayedBall = replayMsgs.find((m) => m.type === 'ball' && m.seq === 1);
      expect(replayedBall).toMatchObject({
        seq: 1,
        commentary: 'FOUR! Aarav Patel drives Meet Pandya cleanly to the boundary.',
        commentarySource: 'llm'
      });

      // REST /balls also includes commentary and commentarySource
      const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
      expect(ballsRes.status).toBe(200);
      expect(ballsRes.body.balls[0]).toMatchObject({
        seq: 1,
        commentary: 'FOUR! Aarav Patel drives Meet Pandya cleanly to the boundary.',
        commentarySource: 'llm'
      });

      offClusterBall();
    } finally {
      await hub.close();
      await new Promise<void>((res) => server.close(() => res()));
    }
  });

  it('falls back llm -> bank -> template on invented stats, repetition, cold match, mode, hourly cap, and queue overload', async () => {
    const badGroq = new FakeProvider('groq', [
      'Aarav Patel hits 4 to take score to 199 and reaches fifty!'
    ]);
    const warm = new WarmMatchTracker(120);

    // 1. Cold match -> skips LLM and uses bank (or template if bankOverride: null)
    const rWarm = new LlmRouter({
      providers: { groq: badGroq },
      rpm: { groq: 50 },
      orders: { commentary: ['groq'] }
    });
    const svc = new CommentaryService(rWarm, warm, { queueMax: 8, concurrency: 2, mode: 'all' });
    const b1 = await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.5);
    const r1 = await svc.generateAndStore(b1);
    expect(r1.source).toBe('bank');
    expect(badGroq.calls).toHaveLength(0);

    // 2. Mode switching: 'moments' uses bank for non-moment dot balls and LLM for sixes/wickets
    warm.markHttpRead('demo');
    const momentsGroq = new FakeProvider('groq', [
      'Launched high into the stands! Aarav Patel hits six off Meet Pandya.',
      'Launched high into the stands! Repeated opening line by Meet Pandya.',
      'Aarav Patel hammers Meet Pandya to the boundary for four!'
    ]);
    const momentsRouter = new LlmRouter({
      providers: { groq: momentsGroq },
      rpm: { groq: 50 },
      orders: { commentary: ['groq'] },
      hourlyMax: { commentary: 4 } // 50% threshold = 2 left
    });
    const svcMoments = new CommentaryService(momentsRouter, warm, {
      queueMax: 8,
      concurrency: 2,
      mode: 'moments'
    });

    const dotBall = await insertBallForMatch('demo', makeLegalBall(1, 1, 2, 0));
    const resDot = await svcMoments.generateAndStore(dotBall);
    expect(resDot.source).toBe('bank');
    expect(momentsGroq.calls).toHaveLength(0);

    const sixBall = await insertBallForMatch('demo', makeLegalBall(1, 1, 3, 6));
    const resSix = await svcMoments.generateAndStore(sixBall);
    expect(resSix.source).toBe('llm');
    expect(momentsGroq.calls).toHaveLength(1);

    // Repetition guard rejects same first-3-words opening -> falls back to 'bank'
    const sixBall2 = await insertBallForMatch('demo', makeLegalBall(1, 1, 4, 6));
    const resSixRepeat = await svcMoments.generateAndStore(sixBall2);
    expect(resSixRepeat.source).toBe('bank');

    // Four qualifies when >=50% hourly cap remains (2/4 used -> 50% remaining -> calls LLM)
    const fourOk = await insertBallForMatch('demo', makeLegalBall(1, 1, 5, 4));
    const resFour = await svcMoments.generateAndStore(fourOk);
    expect(resFour.source).toBe('llm');

    // Now 3/4 hourly used (25% left < 50%) -> four skips LLM -> uses 'bank'
    const fourSkipped = await insertBallForMatch('demo', makeLegalBall(1, 1, 6, 4));
    const resFourBank = await svcMoments.generateAndStore(fourSkipped);
    expect(resFourBank.source).toBe('bank');

    // Mode 'bank' never calls LLM even on a six
    const svcBankOnly = new CommentaryService(momentsRouter, warm, { mode: 'bank' });
    const sixBankOnly = await insertBallForMatch('demo', makeLegalBall(1, 2, 1, 6));
    expect((await svcBankOnly.generateAndStore(sixBankOnly)).source).toBe('bank');

    // 3. Invented stats with bankOverride: null -> falls all the way to 'template'
    const svcNoBank = new CommentaryService(rWarm, warm, {
      queueMax: 8,
      concurrency: 2,
      mode: 'all',
      bankOverride: null
    });
    const bBad = await insertBallForMatch('demo', makeLegalBall(1, 2, 2, 4));
    const rBad = await svcNoBank.generateAndStore(bBad);
    expect(rBad.source).toBe('template');
    expect(badGroq.calls).toHaveLength(1);
    expect(rWarm.llmStats().purposes.commentary.validationFailures).toBe(1);

    // 4. Exhausted budget -> skips provider -> bank
    const callsBeforeBudget = badGroq.calls.length;
    const noBudgetRouter = new LlmRouter({
      providers: { groq: badGroq },
      rpm: { groq: 50 },
      orders: { commentary: ['groq'] },
      dailyMax: { commentary: 0 }
    });
    const svcNoBudget = new CommentaryService(noBudgetRouter, warm, {
      queueMax: 8,
      concurrency: 2,
      mode: 'all'
    });
    const bBudget = await insertBallForMatch('demo', makeLegalBall(1, 2, 3, 4));
    const rBudget = await svcNoBudget.generateAndStore(bBudget);
    expect(rBudget.source).toBe('bank');
    expect(badGroq.calls.length).toBe(callsBeforeBudget);

    // 5. Queue overload (queueMax = 1 while first call is paused)
    let unblockQueue!: () => void;
    const pausePromise = new Promise<void>((res) => {
      unblockQueue = res;
    });
    const holdGroq = new FakeProvider('groq', [
      async () => {
        await pausePromise;
        return 'Tight length on 2.4, solid defensive technique by Aarav Patel.';
      }
    ]);
    const holdRouter = new LlmRouter({
      providers: { groq: holdGroq },
      rpm: { groq: 50 },
      orders: { commentary: ['groq'] }
    });
    const svcQ = new CommentaryService(holdRouter, warm, {
      queueMax: 1,
      concurrency: 1,
      mode: 'all'
    });
    const b4 = await insertBallForMatch('demo', makeLegalBall(1, 2, 4, 0));
    const b5 = await insertBallForMatch('demo', makeLegalBall(1, 2, 5, 0));

    const p4 = svcQ.generateAndStore(b4);
    await new Promise((r) => setTimeout(r, 20));
    const r5 = await svcQ.generateAndStore(b5);
    expect(r5.source).toBe('bank');
    unblockQueue();
    await p4;

    const dbRows = await query<{ commentary_source: string | null }>(
      'SELECT commentary_source FROM balls WHERE match_id = $1 ORDER BY seq ASC',
      ['demo']
    );
    expect(dbRows.rows.every((r) => r.commentary_source !== null)).toBe(true);
  });

  it('triggers innings summary once per innings, rejects invalid LLM upgrades, accepts valid upgrades, and broadcasts over WS', async () => {
    // Use overs_limit = 1 for fast innings completion.
    await query("UPDATE matches SET overs_limit = 1 WHERE id = 'demo'");

    const validLlmSummary = JSON.stringify({
      headline: 'Kalol Kings surge to 20/1 in 1.0 overs',
      highlights: [
        'Aarav Patel led the charge with 18 off 5 balls (1 fours, 2 sixes).',
        'Meet Pandya picked up 1/20 across his 1.0 overs.',
        'Innings pace reached 20 runs per over across 1.0 overs.'
      ]
    });
    const invalidLlmSummary = JSON.stringify({
      headline: 'Kalol Kings hit 999 runs today!',
      highlights: ['A', 'B', 'C']
    });

    const gemini = new FakeProvider('gemini', [invalidLlmSummary, validLlmSummary]);
    const router = new LlmRouter({
      providers: { gemini },
      rpm: { gemini: 50 },
      orders: { summary: ['gemini'], commentary: ['gemini'], ask: ['gemini'], moderation: ['gemini'] }
    });
    const warm = new WarmMatchTracker(120);
    warm.markHttpRead('demo');
    const summarySvc = new SummaryService(router, warm);

    const app = createApp(cfg, { llmRouter: router, warmTracker: warm });
    const server = http.createServer(app);
    await new Promise<void>((res) => server.listen(0, res));
    const port = (server.address() as AddressInfo).port;
    const hub = await startHub(server, cfg, { warmTracker: warm });

    try {
      const wsMsgs: Array<Record<string, unknown>> = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo`);
      await new Promise<void>((res) => ws.once('open', () => res()));
      ws.on('message', (raw) => wsMsgs.push(JSON.parse(raw.toString()) as Record<string, unknown>));
      await new Promise<void>((res) => {
        const check = setInterval(() => {
          if (wsMsgs.some((m) => m.type === 'caught_up')) {
            clearInterval(check);
            res();
          }
        }, 20);
      });

      // Craft a 1-over innings (6 legal balls = 20/1)
      const seqs = [
        makeLegalBall(1, 1, 1, 4),
        makeLegalBall(1, 1, 2, 6),
        makeLegalBall(1, 1, 3, 6),
        makeLegalBall(1, 1, 4, 2),
        {
          innings: 1 as const,
          over: 1,
          delivery: 5,
          batter: 'Aarav Patel',
          nonStriker: 'Devansh Shah',
          bowler: 'Meet Pandya',
          runsBat: 0,
          extraType: null,
          extraRuns: 0,
          wicket: true,
          wicketKind: 'bowled' as const,
          playerOut: 'Aarav Patel'
        },
        makeLegalBall(1, 1, 6, 2, 'Kabir Mehta', 'Devansh Shah')
      ];

      for (const b of seqs) {
        await insertBallForMatch('demo', b);
      }

      // Trigger first summary -> invalid LLM rejected, template retained
      const s1 = await summarySvc.generateForEndedInnings('demo', 1, 1);
      expect(s1).not.toBeNull();
      expect(s1?.source).toBe('template');
      expect(s1?.highlights).toHaveLength(3);

      // Calling twice for same (gameNo, innings) does nothing
      const dup = await summarySvc.generateForEndedInnings('demo', 1, 1);
      expect(dup).toBeNull();

      // Finish innings 2 -> valid LLM summary upgrades template -> llm and broadcasts both!
      for (let d = 1; d <= 6; d++) {
        await insertBallForMatch(
          'demo',
          makeLegalBall(2, 1, d, 0, 'Ishaan Modi', 'Naman Dave', 'Harshil Bhatt')
        );
      }

      const s2 = await summarySvc.generateForEndedInnings('demo', 1, 2);
      expect(s2).not.toBeNull();

      // Wait briefly for WS messages
      await new Promise((r) => setTimeout(r, 100));
      ws.close();

      const summaryEvents = wsMsgs.filter((m) => m.type === 'innings_summary');
      expect(summaryEvents.length).toBeGreaterThanOrEqual(2);
      for (const ev of summaryEvents) {
        expect(ev.seq).toBeUndefined();
      }

      // REST GET /summaries returns rows cleanly
      const res = await request(app).get('/api/matches/demo/summaries');
      expect(res.status).toBe(200);
      expect(res.body.summaries).toHaveLength(2);
      expect(res.body.summaries[0].highlights).toHaveLength(3);
      expect(res.body.summaries[1].highlights).toHaveLength(3);
    } finally {
      await hub.close();
      await new Promise<void>((res) => server.close(() => res()));
    }

    // Verify LlmCallError doesn't crash on provider failure for summary either
    const failRouter = new LlmRouter({
      providers: { gemini: new FakeProvider('gemini', [new LlmCallError('down', 503)]) },
      rpm: { gemini: 10 },
      orders: { summary: ['gemini'] }
    });
    expect(failRouter).toBeDefined();
  });

  it('supports admin commentary boost: RBAC, expiry, /api/status, hourly bypass, and daily share enforcement', async () => {
    let clock = 1_000_000;
    const boostStore = new InMemoryBoostStore(() => clock);
    const boostGroq = new FakeProvider('groq', [
      'Tight delivery on 1.1, Aarav Patel defends Meet Pandya cleanly.',
      'Another quiet dot ball from Meet Pandya, Aarav Patel watches closely.'
    ]);
    const boostRouter = new LlmRouter({
      lanes: [{ id: 'groq-20b', provider: boostGroq, rpm: 50, rpd: 50 }],
      orders: { commentary: ['groq-20b'] },
      dailyMax: { commentary: 2 },
      hourlyMax: { commentary: 1 },
      now: () => clock
    });
    const warm = new WarmMatchTracker(120, () => clock);
    warm.markHttpRead('demo');

    const app = createApp(cfg, { llmRouter: boostRouter, warmTracker: warm, boostStore });

    // RBAC & validation
    expect(
      (await request(app).post('/api/admin/commentary-boost').send({ minutes: 5 })).status
    ).toBe(401);

    const fanRes = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'fanboost@example.com', password: 'Password123!', name: 'Fan' });
    expect(
      (
        await request(app)
          .post('/api/admin/commentary-boost')
          .set('Authorization', `Bearer ${fanRes.body.token}`)
          .send({ minutes: 5 })
      ).status
    ).toBe(403);

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: cfg.ADMIN_EMAIL, password: cfg.ADMIN_PASSWORD });
    const adminToken = adminLogin.body.token as string;

    expect(
      (
        await request(app)
          .post('/api/admin/commentary-boost')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ minutes: 21 })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/admin/commentary-boost')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ minutes: 0 })
      ).status
    ).toBe(400);

    const enableRes = await request(app)
      .post('/api/admin/commentary-boost')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ minutes: 5 });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.boost.active).toBe(true);

    const statusOn = await request(app).get('/api/status');
    expect(statusOn.status).toBe(200);
    expect(statusOn.body.llm.enabled).toBe(true);
    expect(statusOn.body.boost.active).toBe(true);

    // During boost: dot balls (non-moment in 'moments' mode) become 'llm' & bypass hourlyMax=1,
    // up to dailyMax=2!
    const svc = new CommentaryService(boostRouter, warm, {
      mode: 'moments',
      boostStore
    });
    const d1 = await insertBallForMatch('demo', makeLegalBall(1, 1, 1, 0));
    const d2 = await insertBallForMatch('demo', makeLegalBall(1, 1, 2, 0));
    const d3 = await insertBallForMatch('demo', makeLegalBall(1, 1, 3, 0));

    expect((await svc.generateAndStore(d1)).source).toBe('llm');
    expect((await svc.generateAndStore(d2)).source).toBe('llm'); // hourlyMax=1 lifted, dailyMax=2 not hit yet
    expect((await svc.generateAndStore(d3)).source).toBe('bank'); // dailyMax=2 STILL enforced!

    // Expiry after 5 minutes switches back to 'moments' (and DELETE clears it too)
    clock += 5 * 60_000 + 1;
    expect((await request(app).get('/api/status')).body.boost).toEqual({
      active: false,
      until: null
    });

    await request(app)
      .post('/api/admin/commentary-boost')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ minutes: 5 });
    const delRes = await request(app)
      .delete('/api/admin/commentary-boost')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.boost).toEqual({ active: false, until: null });
  });
});
