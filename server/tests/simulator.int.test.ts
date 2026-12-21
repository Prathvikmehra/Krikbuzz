/**
 * Integration tests for database-backed simulator concurrency, rollover, pruning, and leader election.
 * Runs sequentially against TEST_DATABASE_URL with SIM_AUTOSTART disabled.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../src/config';
import { query } from '../src/db';
import { advanceMatch } from '../src/sim/advance';
import { LeaderElector } from '../src/sim/leader';
import { getTestConfig, resetTestDb, setupTestDb, teardownTestDb } from './helpers/dbTest';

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

describe('sim integration', () => {
  it('handles 20 parallel advanceMatch calls with seq 1..20, no gaps, and <= 6 legal balls per over', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => advanceMatch('demo', cfg.RETAIN_GAMES))
    );

    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    const legalCounts = await query<{ over_no: number; legal_count: string }>(
      `SELECT over_no, COUNT(*) FILTER (WHERE legal) AS legal_count
       FROM balls WHERE match_id = 'demo'
       GROUP BY over_no`
    );
    for (const row of legalCounts.rows) {
      expect(Number(row.legal_count)).toBeLessThanOrEqual(6);
    }
  });

  it('rolls over completed games seamlessly and prunes beyond RETAIN_GAMES', async () => {
    // Use a 1-over match with RETAIN_GAMES=2 so 4 games complete quickly.
    await query("UPDATE matches SET overs_limit = 1 WHERE id = 'demo'");
    const retainGames = 2;

    let seenGameNo = 1;
    for (let step = 0; step < 120; step++) {
      const dto = await advanceMatch('demo', retainGames);
      seenGameNo = Math.max(seenGameNo, dto.gameNo);
      if (seenGameNo >= 4) {
        break;
      }
    }

    expect(seenGameNo).toBeGreaterThanOrEqual(4);

    const gamesRes = await query<{ game_no: number }>(
      "SELECT DISTINCT game_no FROM balls WHERE match_id = 'demo' ORDER BY game_no ASC"
    );
    const retained = gamesRes.rows.map((r) => r.game_no);
    expect(retained.length).toBeLessThanOrEqual(retainGames);
    expect(Math.min(...retained)).toBeGreaterThanOrEqual(seenGameNo - retainGames + 1);
  });

  it('elects exactly one leader and allows another instance to acquire after release', async () => {
    const testCfg = getTestConfig();
    const electorA = new LeaderElector(testCfg.DATABASE_URL);
    const electorB = new LeaderElector(testCfg.DATABASE_URL);

    try {
      const acquiredA = await electorA.tryAcquire();
      const acquiredB = await electorB.tryAcquire();
      expect(acquiredA).toBe(true);
      expect(acquiredB).toBe(false);

      await electorA.release();

      const acquiredBAfterRelease = await electorB.tryAcquire();
      expect(acquiredBAfterRelease).toBe(true);
    } finally {
      await electorA.release();
      await electorB.release();
    }
  });
});
