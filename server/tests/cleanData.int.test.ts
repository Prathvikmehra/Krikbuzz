/**
 * Integration tests for db:stats and db:clean safety guards against the real PostgreSQL test DB.
 * Verifies dry-run, missing/wrong host refusal, fan cleanup, and admin/matches/balls preservation.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../src/config';
import { getPool, query } from '../src/db';
import { createOpsPool, executeDbClean, parseDbTarget, readDbStats } from '../src/ops/cleanDb';
import { advanceMatch } from '../src/sim/advance';
import { resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

let cfg: AppConfig;

beforeAll(async () => {
  cfg = await setupTestDb();
});

beforeEach(async () => {
  await resetTestDb(cfg);
});

afterAll(async () => {
  await teardownTestDb();
});

describe('ops/cleanDb & db:stats', () => {
  it('enforces dry run, missing/wrong confirmation refusal, --keep-users, and preserves admin, balls, and matches', async () => {
    // Seed fan user, chat, prediction, push sub, moderation_log, and 1 ball
    const fanInsert = await query<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ('cleanupfan@example.com', 'Cleanup Fan', 'hash', 'fan')
       RETURNING id`
    );
    const fanId = fanInsert.rows[0].id;

    await query(
      "INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES ('demo', $1, 'Cleanup Fan', 'Hello world')",
      [fanId]
    );
    await query(
      `INSERT INTO predictions (user_id, match_id, game_no, innings, over_no, bucket)
       VALUES ($1, 'demo', 1, 1, 2, '6-10')`,
      [fanId]
    );
    await query(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, user_id)
       VALUES ('https://push.example.com/sub/clean-test', 'key123', 'auth123', 'demo', $1)`,
      [fanId]
    );
    await query(
      "INSERT INTO moderation_log (match_id, user_id, layer, category, excerpt) VALUES ('demo', $1, 'rules', 'profanity', 'bad')",
      [fanId]
    );
    await advanceMatch('demo', cfg.RETAIN_GAMES, () => 0.4);

    const target = parseDbTarget(cfg.DATABASE_URL);
    expect(target.host).not.toContain(':');
    expect(JSON.stringify(target)).not.toContain('password');

    const pool = getPool();
    const stats = await readDbStats(pool, cfg.DATABASE_URL);
    expect(stats.usersByRole).toEqual({ admin: 1, fan: 1 });
    expect(stats.chatMessages).toBe(1);
    expect(stats.predictions).toBe(1);
    expect(stats.pushSubscriptions).toBe(1);
    expect(stats.moderationLog).toBe(1);
    expect(stats.balls).toBe(1);
    expect(stats.latestSeq).toBe(1);

    // Dry run deletes nothing
    const dry = await executeDbClean(pool, { connectionUrl: cfg.DATABASE_URL });
    expect(dry.mode).toBe('dry_run');
    if (dry.mode === 'dry_run') {
      expect(dry.wouldDelete.fanUsers).toBe(1);
      expect(dry.preserved.adminUsers).toBe(1);
      expect(dry.preserved.balls).toBe(1);
    }
    expect((await readDbStats(pool, cfg.DATABASE_URL)).chatMessages).toBe(1);

    // Missing --confirm-host refuses
    const missingHost = await executeDbClean(pool, {
      connectionUrl: cfg.DATABASE_URL,
      confirm: true
    });
    expect(missingHost.mode).toBe('refused');
    expect(missingHost.refused).toBe(true);

    // Missing --confirm refuses
    const missingConfirm = await executeDbClean(pool, {
      connectionUrl: cfg.DATABASE_URL,
      confirm: false,
      confirmHost: target.host
    });
    expect(missingConfirm.mode).toBe('refused');

    // Wrong host refuses
    const wrongHost = await executeDbClean(pool, {
      connectionUrl: cfg.DATABASE_URL,
      confirm: true,
      confirmHost: 'wrong.host.example.com'
    });
    expect(wrongHost.mode).toBe('refused');
    expect((await readDbStats(pool, cfg.DATABASE_URL)).usersByRole.fan).toBe(1);

    // --keep-users deletes transient tables but preserves fan & admin & balls
    const keepUsersRes = await executeDbClean(pool, {
      connectionUrl: cfg.DATABASE_URL,
      confirm: true,
      confirmHost: target.host,
      keepUsers: true
    });
    expect(keepUsersRes.mode).toBe('cleaned');
    const afterKeep = await readDbStats(pool, cfg.DATABASE_URL);
    expect(afterKeep.chatMessages).toBe(0);
    expect(afterKeep.predictions).toBe(0);
    expect(afterKeep.pushSubscriptions).toBe(0);
    expect(afterKeep.moderationLog).toBe(0);
    expect(afterKeep.usersByRole).toEqual({ admin: 1, fan: 1 });
    expect(afterKeep.balls).toBe(1);

    // Full clean without --keep-users deletes fan users while keeping admin, matches, and balls
    const cleaned = await executeDbClean(pool, {
      connectionUrl: cfg.DATABASE_URL,
      confirm: true,
      confirmHost: target.host
    });
    expect(cleaned.mode).toBe('cleaned');
    const finalStats = await readDbStats(pool, cfg.DATABASE_URL);
    expect(finalStats.usersByRole).toEqual({ admin: 1, fan: 0 });
    expect(finalStats.balls).toBe(1);
    expect(finalStats.latestSeq).toBe(1);

    // Render-style external URL builds SSL options cleanly
    const sslPool = createOpsPool('postgresql://user:secret@dpg-xyz.oregon-postgres.render.com/krikbuzz');
    await sslPool.end();
  });
});
