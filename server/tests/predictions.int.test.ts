/**
 * Integration tests for predictions, atomic over scoring, idempotency, expiration, and leaderboards.
 * Exercises concurrency races, FOR SHARE vs FOR UPDATE locking, and leaderboard cache invalidation.
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { query, withTx } from '../src/db';
import { BallInput } from '../src/domain/types';
import { scoreOverPredictionsInTx } from '../src/predictions/repo';
import { insertBallForMatch } from '../src/sim/advance';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;
let app: ReturnType<typeof createApp>;

function craftedBall(overrides: Partial<BallInput> = {}): BallInput {
  return {
    innings: 1,
    over: 1,
    delivery: 1,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    ...overrides
  };
}

async function createFan(email: string, name: string): Promise<{ token: string; userId: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    email,
    password: 'password123',
    name
  });
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

beforeAll(async () => {
  cfg = await setupTestDb();
  app = createApp(cfg);
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  await teardownTestDb();
});

describe('predictions API & concurrency', () => {
  it('allows one prediction per fan per over, blocks duplicates under 10 parallel POSTs, and locks on ball 1', async () => {
    const fanA = await createFan('fana@example.com', 'Fan A');
    const fanB = await createFan('fanb@example.com', 'Fan B');

    // 10 parallel POSTs by fanA for over 1 -> exactly one 201 and nine 409 ALREADY_PREDICTED
    const parallel = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 1, bucket: '6-10' })
      )
    );
    const created = parallel.filter((r) => r.status === 201);
    const dupes = parallel.filter((r) => r.status === 409 && r.body.error.code === 'ALREADY_PREDICTED');
    expect(created).toHaveLength(1);
    expect(dupes).toHaveLength(9);

    // Different fan can predict the same over
    const fanBRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(fanBRes.status).toBe(201);

    // Insert first ball of over 1 through production path -> over 1 now locks
    await insertBallForMatch('demo', craftedBall({ over: 1, delivery: 1, runsBat: 1 }));

    const fanC = await createFan('fanc@example.com', 'Fan C');
    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(lockedRes.status).toBe(409);
    expect(lockedRes.body.error.code).toBe('OVER_LOCKED');

    // Validation & auth errors
    expect(
      (await request(app).post('/api/matches/demo/predictions').send({ innings: 1, over: 2, bucket: '0-5' })).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/matches/missing/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 2, bucket: '0-5' })
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 2, bucket: 5 })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 3, over: 2, bucket: '0-5' })
      ).status
    ).toBe(400);
  });

  it('serializes concurrent predict and first-ball insert without ever accepting an already-started over', async () => {
    const fan = await createFan('racer@example.com', 'Racer');

    const [predRes] = await Promise.all([
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
      insertBallForMatch('demo', craftedBall({ over: 1, delivery: 1, runsBat: 2 }))
    ]);

    expect([201, 409]).toContain(predRes.status);
    if (predRes.status === 409) {
      expect(predRes.body.error.code).toBe('OVER_LOCKED');
      const mine = await request(app)
        .get('/api/matches/demo/predictions/mine')
        .set('Authorization', `Bearer ${fan.token}`);
      expect(mine.body.predictions).toHaveLength(0);
    } else {
      // Prediction won the lock before ball 1; complete over 1 and confirm it scores cleanly.
      for (let d = 2; d <= 6; d++) {
        await insertBallForMatch('demo', craftedBall({ over: 1, delivery: d, runsBat: 1 }));
      }
      const mine = await request(app)
        .get('/api/matches/demo/predictions/mine')
        .set('Authorization', `Bearer ${fan.token}`);
      expect(mine.body.predictions[0].status).toBe('scored');
      expect(mine.body.predictions[0].actualRuns).toBe(7);
      expect(mine.body.predictions[0].points).toBe(10);
    }
  });
});

describe('over scoring, extras, idempotency, and expiration', () => {
  it('scores 10/3/0 on wide-containing overs only after the 6th legal ball and is idempotent', async () => {
    const fanExact = await createFan('exact@example.com', 'Exact');
    const fanAdj = await createFan('adj@example.com', 'Adjacent');
    const fanFar = await createFan('far@example.com', 'Far');

    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanExact.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanAdj.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanFar.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    // Delivery 1: wide (+1), deliveries 2..6: 5 legal dots (+0) -> 6 deliveries, 5 legal -> still pending!
    await insertBallForMatch(
      'demo',
      craftedBall({ over: 1, delivery: 1, extraType: 'wide', extraRuns: 1 })
    );
    for (let d = 2; d <= 6; d++) {
      await insertBallForMatch('demo', craftedBall({ over: 1, delivery: d, runsBat: 0 }));
    }

    const beforeSixthLegal = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanExact.token}`);
    expect(beforeSixthLegal.body.predictions[0].status).toBe('pending');

    // Delivery 7 (6th legal ball): 2 runs -> total 3 runs (bucket 0-5) -> exact 10, adj 3, far 0!
    await insertBallForMatch('demo', craftedBall({ over: 1, delivery: 7, runsBat: 2 }));

    const exactMine = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanExact.token}`);
    const adjMine = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanAdj.token}`);
    const farMine = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanFar.token}`);

    expect(exactMine.body.predictions[0]).toMatchObject({ status: 'scored', actualRuns: 3, points: 10 });
    expect(adjMine.body.predictions[0]).toMatchObject({ status: 'scored', actualRuns: 3, points: 3 });
    expect(farMine.body.predictions[0]).toMatchObject({ status: 'scored', actualRuns: 3, points: 0 });

    // Re-running scoring on the same over is idempotent
    await withTx(async (client) => {
      await scoreOverPredictionsInTx(client, {
        matchId: 'demo',
        gameNo: 1,
        innings: 1,
        over: 1,
        inningsEnded: false,
        gameComplete: false
      });
    });
    const afterRescore = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanExact.token}`);
    expect(afterRescore.body.predictions[0].points).toBe(10);
  });

  it('scores a partial mid-over all-out innings and expires later overs and game-end leftovers', async () => {
    await query("UPDATE matches SET overs_limit = 3 WHERE id = 'demo'");
    const fan = await createFan('allout@example.com', 'AllOut');

    // Predict over 2 (will end mid-over), over 3 (will expire when innings 1 ends), and inn 2 over 3 (expires when inn 2 ends early)
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 3, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 3, bucket: '11+' });

    // 6 wickets in over 1 (0 runs)
    for (let d = 1; d <= 6; d++) {
      await insertBallForMatch(
        'demo',
        craftedBall({
          innings: 1,
          over: 1,
          delivery: d,
          batter: `Bat${d}`,
          nonStriker: 'Partner',
          wicket: true,
          wicketKind: 'bowled',
          playerOut: `Bat${d}`
        })
      );
    }

    // 4 wickets in over 2 (3 runs on first ball, then 4 wickets -> 10 wickets total mid-over!)
    await insertBallForMatch('demo', craftedBall({ innings: 1, over: 2, delivery: 1, runsBat: 3 }));
    for (let d = 2; d <= 5; d++) {
      await insertBallForMatch(
        'demo',
        craftedBall({
          innings: 1,
          over: 2,
          delivery: d,
          batter: `Tail${d}`,
          nonStriker: 'Partner',
          wicket: true,
          wicketKind: 'caught',
          playerOut: `Tail${d}`
        })
      );
    }

    // Innings 2 reaches target (4 runs) on ball 1 of over 1 -> game complete!
    await insertBallForMatch(
      'demo',
      craftedBall({ innings: 2, over: 1, delivery: 1, runsBat: 4 })
    );

    const mine = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fan.token}`);
    const byKey = new Map<string, { status: string; actualRuns: number | null; points: number }>();
    for (const p of mine.body.predictions) {
      byKey.set(`${p.innings}-${p.over}`, p);
    }

    expect(byKey.get('1-2')).toMatchObject({ status: 'scored', actualRuns: 3, points: 10 });
    expect(byKey.get('1-3')).toMatchObject({ status: 'expired', actualRuns: null, points: 0 });
    expect(byKey.get('2-3')).toMatchObject({ status: 'expired', actualRuns: null, points: 0 });
  });
});

describe('leaderboard ranking, cache, and limits', () => {
  it('ranks with 1,2,2,4 competition ties, exposes me outside top N, and invalidates cache on scoring', async () => {
    const u1 = await createFan('u1@example.com', 'Zara');
    const u2 = await createFan('u2@example.com', 'Alpha');
    const u3 = await createFan('u3@example.com', 'Beta');
    const u4 = await createFan('u4@example.com', 'Gamma');

    // Over 1 will score 3 runs (0-5): u1 predicts 0-5 (10), u2 & u3 predict 6-10 (3), u4 predicts 11+ (0)
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${u3.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${u4.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    // Also add a pending prediction on over 2 for u4 to prove pending predictions are excluded
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${u4.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });

    // Warm the 1s cache before scoring -> empty
    const emptyBoard = await request(app).get('/api/matches/demo/leaderboard');
    expect(emptyBoard.body.leaderboard).toEqual([]);

    // Score over 1 with 3 runs (bucket 0-5) -> cache must invalidate immediately!
    for (let d = 1; d <= 5; d++) {
      await insertBallForMatch('demo', craftedBall({ over: 1, delivery: d, runsBat: 0 }));
    }
    await insertBallForMatch('demo', craftedBall({ over: 1, delivery: 6, runsBat: 3 }));

    const boardRes = await request(app)
      .get('/api/matches/demo/leaderboard?limit=2')
      .set('Authorization', `Bearer ${u4.token}`);
    expect(boardRes.status).toBe(200);
    expect(boardRes.body.leaderboard).toHaveLength(2);
    expect(boardRes.body.me).toMatchObject({ rank: 4, userId: u4.userId, points: 0, score: 0 });

    const fullBoard = await request(app).get('/api/matches/demo/leaderboard?limit=500');
    expect(fullBoard.body.leaderboard.map((e: { rank: number; name: string; points: number }) => ({
      rank: e.rank,
      name: e.name,
      points: e.points
    }))).toEqual([
      { rank: 1, name: 'Zara', points: 10 },
      { rank: 2, name: 'Alpha', points: 3 },
      { rank: 2, name: 'Beta', points: 3 },
      { rank: 4, name: 'Gamma', points: 0 }
    ]);

    const badLimit = await request(app).get('/api/matches/demo/leaderboard?limit=abc');
    expect(badLimit.status).toBe(400);
  });
});
