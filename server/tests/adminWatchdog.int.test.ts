/**
 * Integration tests for Day 5 admin/judge credential sync, demo auto-resume watchdog, and admin rate limits.
 * Uses fake timers and the isolated test database without any external LLM or network calls.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { verifyPassword } from '../src/auth/password';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { seedDatabase } from '../src/seed';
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

describe('admin/judge sync & security', () => {
  it('syncs primary admin cleanly (create, no-op, password change, role repair), syncs judge admin, and blocks fan escalation', async () => {
    const email = cfg.ADMIN_EMAIL!.toLowerCase();
    const first = await query<{ password_hash: string; role: string }>(
      'SELECT password_hash, role FROM users WHERE lower(email) = $1',
      [email]
    );
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0].role).toBe('admin');
    expect(await verifyPassword(cfg.ADMIN_PASSWORD!, first.rows[0].password_hash)).toBe(true);

    // No-op when unchanged: exact password_hash stays untouched
    await seedDatabase(cfg);
    const second = await query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE lower(email) = $1',
      [email]
    );
    expect(second.rows[0].password_hash).toBe(first.rows[0].password_hash);

    // Role tampered to 'fan' + password changed in env -> synced back to admin & new password works
    await query("UPDATE users SET role = 'fan' WHERE lower(email) = $1", [email]);
    const rotatedCfg = getTestConfig({ ADMIN_PASSWORD: 'RotatedAdminPassword99!' });
    await seedDatabase(rotatedCfg);

    const third = await query<{ password_hash: string; role: string }>(
      'SELECT password_hash, role FROM users WHERE lower(email) = $1',
      [email]
    );
    expect(third.rows[0].role).toBe('admin');
    expect(await verifyPassword('RotatedAdminPassword99!', third.rows[0].password_hash)).toBe(true);
    expect(await verifyPassword(cfg.ADMIN_PASSWORD!, third.rows[0].password_hash)).toBe(false);

    // Judge admin creation + duplicate email guard
    const judgeCfg = getTestConfig({
      ADMIN_PASSWORD: 'RotatedAdminPassword99!',
      JUDGE_ADMIN_EMAIL: 'judge@krikbuzz.local',
      JUDGE_ADMIN_PASSWORD: 'JudgeAdminPassword123!'
    });
    await seedDatabase(judgeCfg);
    const judgeRow = await query<{ role: string; password_hash: string }>(
      "SELECT role, password_hash FROM users WHERE lower(email) = 'judge@krikbuzz.local'"
    );
    expect(judgeRow.rows).toHaveLength(1);
    expect(judgeRow.rows[0].role).toBe('admin');
    expect(await verifyPassword('JudgeAdminPassword123!', judgeRow.rows[0].password_hash)).toBe(true);

    expect(() =>
      getTestConfig({
        JUDGE_ADMIN_EMAIL: cfg.ADMIN_EMAIL,
        JUDGE_ADMIN_PASSWORD: 'SameEmailRejected123!'
      })
    ).toThrow(/must differ/i);

    // Fan signup still forces role='fan'
    const app = createApp(judgeCfg);
    const fanRes = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'sneaky@example.com', password: 'Password123!', name: 'Fan', role: 'admin' });
    expect(fanRes.status).toBe(201);
    expect(fanRes.body.user.role).toBe('fan');
  });
});

describe('demo watchdog & admin rate limits', () => {
  it('allows admin stop temporarily and auto-resumes after SIM_STOP_MAX_SECONDS using fake timers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));

    const app = createApp(cfg);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: cfg.ADMIN_EMAIL, password: cfg.ADMIN_PASSWORD });
    const adminToken = login.body.token as string;

    const stopRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'stop' });
    expect(stopRes.status).toBe(200);

    const pausedSince = new Map<string, number>();

    // First detection records pause start at t=0
    expect(await runDemoWatchdogStep(pausedSince, Date.now(), 90)).toEqual([]);
    expect(
      (await query<{ sim_running: boolean }>("SELECT sim_running FROM matches WHERE id = 'demo'")).rows[0]
        .sim_running
    ).toBe(false);

    // Within 90s limit -> stays paused
    vi.advanceTimersByTime(89_000);
    expect(await runDemoWatchdogStep(pausedSince, Date.now(), 90)).toEqual([]);
    expect(
      (await query<{ sim_running: boolean }>("SELECT sim_running FROM matches WHERE id = 'demo'")).rows[0]
        .sim_running
    ).toBe(false);

    // Past 90s limit -> auto-resumed
    vi.advanceTimersByTime(2_000);
    expect(await runDemoWatchdogStep(pausedSince, Date.now(), 90)).toEqual(['demo']);
    expect(
      (await query<{ sim_running: boolean }>("SELECT sim_running FROM matches WHERE id = 'demo'")).rows[0]
        .sim_running
    ).toBe(true);
  });

  it('rate-limits /simulate and /admin/commentary-boost at 30/min per admin user', async () => {
    const app = createApp(cfg);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: cfg.ADMIN_EMAIL, password: cfg.ADMIN_PASSWORD });
    const adminToken = login.body.token as string;

    for (let i = 0; i < 30; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'start' });
      expect(ok.status).toBe(200);
    }
    const simBlocked = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'start' });
    expect(simBlocked.status).toBe(429);
    expect(simBlocked.body.error.code).toBe('RATE_LIMITED');

    for (let i = 0; i < 30; i++) {
      const ok = await request(app)
        .post('/api/admin/commentary-boost')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ minutes: 5 });
      expect(ok.status).toBe(200);
    }
    const boostBlocked = await request(app)
      .delete('/api/admin/commentary-boost')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(boostBlocked.status).toBe(429);
    expect(boostBlocked.body.error.code).toBe('RATE_LIMITED');
  });
});
