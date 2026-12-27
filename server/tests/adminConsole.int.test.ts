/**
 * Integration tests for /api/admin/* read endpoints, RBAC matrix, limit capping, masking, and audit trail.
 * Uses the real PostgreSQL test database without making any real LLM or push network calls.
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { maskEmail } from '../src/admin/mask';
import { createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { advanceMatch } from '../src/sim/advance';
import { runDemoWatchdogStep } from '../src/sim/loop';
import { getTestConfig, resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  vi.useRealTimers();
  await teardownTestDb();
});

describe('admin/maskEmail', () => {
  it('preserves first character and domain without leaking full email', () => {
    expect(maskEmail('prathvik@gmail.com')).toBe('p***@gmail.com');
    expect(maskEmail('a@example.org')).toBe('a***@example.org');
    expect(maskEmail('not-an-email')).toBe('***');
  });
});

describe('admin console API & audit trail', () => {
  it('enforces 401/403/200 RBAC matrix, limit validation/capping, masking, and zero secret leaks', async () => {
    const app = createApp(cfg);

    const fanRes = await request(app).post('/api/auth/signup').send({
      email: 'secretfan@gmail.com',
      password: 'FanPassword123!',
      name: 'Secret Fan'
    });
    expect(fanRes.status).toBe(201);
    const fanToken = fanRes.body.token as string;
    const fanId = fanRes.body.user.id as string;

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: cfg.ADMIN_EMAIL,
      password: cfg.ADMIN_PASSWORD
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token as string;

    // Seed matching domain records
    await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4);
    await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4);

    await query(
      "INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES ('demo', $1, 'Secret Fan', 'Great shot')",
      [fanId]
    );
    await query(
      `INSERT INTO predictions (user_id, match_id, game_no, innings, over_no, bucket, status, points)
       VALUES
         ($1, 'demo', 1, 1, 2, '6-10', 'pending', 0),
         ($1, 'demo', 1, 1, 3, '0-5', 'scored', 10)`,
      [fanId]
    );
    await query(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, user_id)
       VALUES ('https://push.example.com/sub/admin-test', 'key1234567890abcd', 'auth1234', 'demo', $1)`,
      [fanId]
    );
    await query(
      `INSERT INTO moderation_log (match_id, user_id, layer, category, excerpt, created_at)
       VALUES
         ('demo', $1, 'rules', 'profanity', 'recent blocked excerpt', now()),
         ('demo', $1, 'llm', 'harassment', 'old blocked excerpt', now() - interval '3 days')`,
      [fanId]
    );

    const endpoints = [
      '/api/admin/overview',
      '/api/admin/moderation-log',
      '/api/admin/users',
      '/api/admin/audit'
    ];

    for (const ep of endpoints) {
      const unauth = await request(app).get(ep);
      expect(unauth.status).toBe(401);

      const asFan = await request(app).get(ep).set('Authorization', `Bearer ${fanToken}`);
      expect(asFan.status).toBe(403);
    }

    // Exercise admin actions that generate audit rows
    expect(
      (
        await request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ action: 'tick' })
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ action: 'stop' })
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post('/api/admin/commentary-boost')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ minutes: 5 })
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .delete('/api/admin/commentary-boost')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status
    ).toBe(200);

    // 400s for invalid limit query params
    for (const ep of ['/api/admin/moderation-log', '/api/admin/users', '/api/admin/audit']) {
      for (const bad of ['0', '-5', 'abc', '1.5']) {
        const res = await request(app)
          .get(`${ep}?limit=${bad}`)
          .set('Authorization', `Bearer ${adminToken}`);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    }

    // Overview check
    const overviewRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.headers['cache-control']).toBe('no-store');
    expect(overviewRes.body.counts).toEqual({
      usersByRole: { fan: 1, admin: 1 },
      chatMessages: 1,
      predictions: 2,
      scoredPredictions: 1,
      pushSubscriptions: 1,
      moderationBlocks24h: 1,
      balls: 3
    });
    const demo = overviewRes.body.matches.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.simRunning).toBe(false);
    expect(demo.latestSeq).toBe(3);
    expect(demo.pausedAt).toEqual(expect.any(String));
    expect(demo.autoResumeAt).toEqual(expect.any(String));
    expect(overviewRes.body.llm.lanes.length).toBeGreaterThan(0);
    expect(overviewRes.body.instance.id).toEqual(expect.any(String));
    expect(overviewRes.body.build.commit).toEqual(expect.any(String));

    // Moderation log check
    const modRes = await request(app)
      .get('/api/admin/moderation-log?limit=50')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(modRes.status).toBe(200);
    expect(modRes.headers['cache-control']).toBe('no-store');
    expect(modRes.body.entries).toHaveLength(2);
    expect(modRes.body.entries[0].excerpt).toBe('recent blocked excerpt');
    expect(modRes.body.entries[0].userName).toBe('Secret Fan');

    // Users check + email masking
    const usersRes = await request(app)
      .get('/api/admin/users?limit=50')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.users).toHaveLength(2);
    const fanSummary = usersRes.body.users.find((u: { role: string }) => u.role === 'fan');
    expect(fanSummary.emailMasked).toBe('s***@gmail.com');
    expect(fanSummary.chatCount).toBe(1);
    expect(fanSummary.predictionCount).toBe(2);

    // Audit trail check (simulate, boost start, boost cancel)
    const auditRes = await request(app)
      .get('/api/admin/audit?limit=30')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain('simulate');
    expect(actions).toContain('commentary_boost_start');
    expect(actions).toContain('commentary_boost_cancel');

    // Limit capping on audit (?limit=500 capped to 100)
    await query(
      `INSERT INTO admin_audit (admin_id, admin_name, action, params)
       SELECT NULL, 'system', 'bulk_test', '{}'::jsonb FROM generate_series(1, 110)`
    );
    const cappedAudit = await request(app)
      .get('/api/admin/audit?limit=500')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cappedAudit.status).toBe(200);
    expect(cappedAudit.body.entries).toHaveLength(100);

    // Scan JSON responses to ensure no full emails or password hashes appear anywhere
    const allBodiesText = [overviewRes.body, modRes.body, usersRes.body, auditRes.body]
      .map((b) => JSON.stringify(b))
      .join('\n');
    expect(allBodiesText).not.toContain('secretfan@gmail.com');
    expect(allBodiesText).not.toContain(cfg.ADMIN_EMAIL!.toLowerCase());
    expect(allBodiesText).not.toContain('password_hash');
    expect(allBodiesText).not.toContain('$2b$');
    expect(allBodiesText).not.toContain('$2a$');
  });

  it('records a system audit entry when demo watchdog auto-resumes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T10:00:00Z'));

    const app = createApp(cfg);
    const adminLogin = await request(app).post('/api/auth/login').send({
      email: cfg.ADMIN_EMAIL,
      password: cfg.ADMIN_PASSWORD
    });
    const adminToken = adminLogin.body.token as string;

    await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'stop' });

    const pausedSince = new Map<string, number>();
    await runDemoWatchdogStep(pausedSince, Date.now(), 90);
    vi.advanceTimersByTime(91_000);
    const resumed = await runDemoWatchdogStep(pausedSince, Date.now(), 90);
    expect(resumed).toEqual(['demo']);

    const auditRes = await request(app)
      .get('/api/admin/audit?limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const sysEntry = auditRes.body.entries.find(
      (e: { adminName: string; action: string }) =>
        e.adminName === 'system' && e.action === 'watchdog_auto_resume'
    );
    expect(sysEntry).toBeDefined();
    expect(sysEntry.params).toEqual({ matchId: 'demo', maxPausedSeconds: 90 });
  });
});
