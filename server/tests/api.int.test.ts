/**
 * Supertest HTTP integration tests for health, auth, RBAC, and match/ball endpoints.
 * Runs against real PostgreSQL via TEST_DATABASE_URL without starting the simulator loop.
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { advanceMatch } from '../src/sim/advance';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;
let app: ReturnType<typeof createApp>;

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

describe('GET /api/health', () => {
  it('returns status ok with Cache-Control: no-store', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('Auth endpoints & RBAC', () => {
  it('enforces fan role on signup, rejects duplicate email regardless of case, and validates input', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'FanUser@Example.COM',
      password: 'password123',
      name: 'Fan User',
      role: 'admin'
    });
    expect(signup.status).toBe(201);
    expect(signup.body.token).toEqual(expect.any(String));
    expect(signup.body.user).toMatchObject({
      email: 'fanuser@example.com',
      name: 'Fan User',
      role: 'fan'
    });

    const dup = await request(app).post('/api/auth/signup').send({
      email: 'fanuser@example.com',
      password: 'password123',
      name: 'Another'
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');

    const shortPw = await request(app).post('/api/auth/signup').send({
      email: 'short@example.com',
      password: '123',
      name: 'Short'
    });
    expect(shortPw.status).toBe(400);
    expect(shortPw.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns identical 401 bodies for unknown email and wrong password', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'real@example.com',
      password: 'password123',
      name: 'Real'
    });

    const unknownRes = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'password123'
    });
    const wrongPwRes = await request(app).post('/api/auth/login').send({
      email: 'real@example.com',
      password: 'wrongpassword'
    });

    expect(unknownRes.status).toBe(401);
    expect(wrongPwRes.status).toBe(401);
    expect(unknownRes.body).toEqual(wrongPwRes.body);
  });

  it('rejects tampered tokens and tokens of deleted users', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'temp@example.com',
      password: 'password123',
      name: 'Temp'
    });
    const token: string = signup.body.token;
    const userId: string = signup.body.user.id;

    const okMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(okMe.status).toBe(200);
    expect(okMe.body.user.email).toBe('temp@example.com');

    const tampered = `${token.slice(0, -4)}xxxx`;
    const tamperedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tampered}`);
    expect(tamperedRes.status).toBe(401);

    await query('DELETE FROM users WHERE id = $1', [userId]);
    const deletedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(deletedRes.status).toBe(401);
  });

  it('gates POST /api/matches/:id/simulate by auth and admin role', async () => {
    const unauth = await request(app).post('/api/matches/demo/simulate').send({});
    expect(unauth.status).toBe(401);

    const fanRes = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'password123',
      name: 'Fan'
    });
    const fanSim = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanRes.body.token}`)
      .send({ action: 'tick' });
    expect(fanSim.status).toBe(403);

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: cfg.ADMIN_EMAIL,
      password: cfg.ADMIN_PASSWORD
    });
    expect(adminLogin.status).toBe(200);

    const adminSim = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminLogin.body.token}`)
      .send({ action: 'tick' });
    expect(adminSim.status).toBe(200);
    expect(adminSim.body).toEqual({ ok: true, action: 'tick', latestSeq: 1 });
  });

  it('rate-limits login failures by email+IP without blocking other accounts on the same IP', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'victim@example.com',
      password: 'password123',
      name: 'Victim'
    });
    await request(app).post('/api/auth/signup').send({
      email: 'other@example.com',
      password: 'password123',
      name: 'Other'
    });

    for (let i = 0; i < 10; i++) {
      const failRes = await request(app).post('/api/auth/login').send({
        email: 'victim@example.com',
        password: 'wrong-password'
      });
      expect(failRes.status).toBe(401);
    }

    const blockedRes = await request(app).post('/api/auth/login').send({
      email: 'victim@example.com',
      password: 'wrong-password'
    });
    expect(blockedRes.status).toBe(429);

    const otherUserLogin = await request(app).post('/api/auth/login').send({
      email: 'other@example.com',
      password: 'password123'
    });
    expect(otherUserLogin.status).toBe(200);
  });
});

describe('Match and balls endpoints', () => {
  it('supports listing matches, match state, since filtering, limit capping, and error cases', async () => {
    for (let i = 0; i < 6; i++) {
      await advanceMatch('demo', cfg.RETAIN_GAMES);
    }

    const listRes = await request(app).get('/api/matches');
    expect(listRes.status).toBe(200);
    expect(listRes.body.matches.map((m: { id: string }) => m.id)).toContain('demo');

    const stateRes = await request(app).get('/api/matches/demo/state');
    expect(stateRes.status).toBe(200);
    expect(stateRes.body.latestSeq).toBe(6);
    expect(stateRes.body.recentBalls).toHaveLength(6);
    expect(stateRes.body.gameBalls).toHaveLength(6);
    expect(stateRes.body.battingFirst).toBe('Kalol Kings');
    expect(stateRes.body.battingSecond).toBe('Surat Strikers');

    const spaRes = await request(app)
      .get('/match/demo')
      .set('Accept', 'text/html');
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers['content-type']).toContain('text/html');

    const unknownApiRes = await request(app).get('/api/unknown');
    expect(unknownApiRes.status).toBe(404);
    expect(unknownApiRes.body.error.code).toBe('NOT_FOUND');

    const sinceRes = await request(app).get('/api/matches/demo/balls?since=3');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([4, 5, 6]);
    expect(sinceRes.body.latestSeq).toBe(6);
    expect(sinceRes.body.oldestSeq).toBe(1);
    expect(sinceRes.body.hasMore).toBe(false);

    const limitedRes = await request(app).get('/api/matches/demo/balls?since=0&limit=2');
    expect(limitedRes.status).toBe(200);
    expect(limitedRes.body.balls).toHaveLength(2);
    expect(limitedRes.body.hasMore).toBe(true);

    const cappedRes = await request(app).get('/api/matches/demo/balls?since=0&limit=5000');
    expect(cappedRes.status).toBe(200);
    expect(cappedRes.body.balls).toHaveLength(6);

    const beyondRes = await request(app).get('/api/matches/demo/balls?since=999');
    expect(beyondRes.status).toBe(200);
    expect(beyondRes.body.balls).toEqual([]);
    expect(beyondRes.body.hasMore).toBe(false);

    const badAbc = await request(app).get('/api/matches/demo/balls?since=abc');
    expect(badAbc.status).toBe(400);

    const badNeg = await request(app).get('/api/matches/demo/balls?since=-1');
    expect(badNeg.status).toBe(400);

    const unknownMatch = await request(app).get('/api/matches/does-not-exist/balls');
    expect(unknownMatch.status).toBe(404);
  });
});
