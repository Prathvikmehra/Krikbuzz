/**
 * PostgreSQL queries and leaderboard caching for fan over-run predictions.
 * Executes atomic over scoring inside the simulator's transaction and caches top-100 boards for 1s.
 */
import { PoolClient } from 'pg';
import { query } from '../db';
import { Bucket, BUCKETS, bucketOf, pointsFor, PredictionStatus } from '../domain/predictions';
import { LeaderboardEntry } from '../rooms/roomBus';

export interface PredictionRow {
  id: string | number;
  user_id: string;
  match_id: string;
  game_no: number;
  innings: 1 | 2;
  over_no: number;
  bucket: Bucket;
  status: PredictionStatus;
  actual_runs: number | null;
  points: number;
  created_at: Date | string;
  scored_at: Date | string | null;
}

export interface PredictionDto {
  id: number;
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  bucket: Bucket;
  status: PredictionStatus;
  actualRuns: number | null;
  points: number;
  createdAt: string;
  scoredAt: string | null;
}

export interface ScoredOverSummary {
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  runs: number;
  bucket: Bucket;
}

export function toPredictionDto(row: PredictionRow): PredictionDto {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    over: row.over_no,
    bucket: row.bucket,
    status: row.status,
    actualRuns: row.actual_runs,
    points: row.points,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    scoredAt:
      row.scored_at === null
        ? null
        : row.scored_at instanceof Date
        ? row.scored_at.toISOString()
        : String(row.scored_at)
  };
}

interface LeaderboardCacheItem {
  top100: LeaderboardEntry[];
  updatedAt: string;
  expiresAt: number;
}

const LEADERBOARD_TTL_MS = 1000;
const leaderboardCache = new Map<string, LeaderboardCacheItem>();

export function invalidateLeaderboardCache(matchId: string): void {
  leaderboardCache.delete(matchId);
}

export async function insertPredictionInTx(
  client: PoolClient,
  input: {
    userId: string;
    matchId: string;
    gameNo: number;
    innings: 1 | 2;
    over: number;
    bucket: Bucket;
  }
): Promise<PredictionRow> {
  const res = await client.query<PredictionRow>(
    `INSERT INTO predictions (user_id, match_id, game_no, innings, over_no, bucket)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [input.userId, input.matchId, input.gameNo, input.innings, input.over, input.bucket]
  );
  return res.rows[0];
}

export async function findPredictionForOver(
  userId: string,
  matchId: string,
  gameNo: number,
  innings: 1 | 2,
  over: number
): Promise<PredictionRow | null> {
  const res = await query<PredictionRow>(
    `SELECT * FROM predictions
     WHERE user_id = $1 AND match_id = $2 AND game_no = $3 AND innings = $4 AND over_no = $5`,
    [userId, matchId, gameNo, innings, over]
  );
  return res.rows[0] ?? null;
}

export async function listUserPredictions(
  userId: string,
  matchId: string,
  limit: number
): Promise<PredictionRow[]> {
  const res = await query<PredictionRow>(
    `SELECT * FROM predictions
     WHERE user_id = $1 AND match_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [userId, matchId, limit]
  );
  return res.rows;
}

// Scores pending predictions for a completed/ended over inside the simulator's transaction.
export async function scoreOverPredictionsInTx(
  client: PoolClient,
  params: {
    matchId: string;
    gameNo: number;
    innings: 1 | 2;
    over: number;
    inningsEnded: boolean;
    gameComplete: boolean;
  }
): Promise<ScoredOverSummary> {
  const runsRes = await client.query<{ runs: number }>(
    `SELECT COALESCE(SUM(total_runs), 0)::int AS runs
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4`,
    [params.matchId, params.gameNo, params.innings, params.over]
  );
  const runs = runsRes.rows[0]?.runs ?? 0;
  const actual = bucketOf(runs);

  // Use status = 'pending' in WHERE so re-running scoring on the same over is strictly idempotent.
  for (const bucket of BUCKETS) {
    const pts = pointsFor(bucket, actual);
    await client.query(
      `UPDATE predictions
       SET status = 'scored', actual_runs = $5, points = $6, scored_at = now()
       WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4
         AND status = 'pending' AND bucket = $7`,
      [params.matchId, params.gameNo, params.innings, params.over, runs, pts, bucket]
    );
  }

  if (params.inningsEnded) {
    await client.query(
      `UPDATE predictions
       SET status = 'expired'
       WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no > $4
         AND status = 'pending'`,
      [params.matchId, params.gameNo, params.innings, params.over]
    );
  }

  if (params.gameComplete) {
    await client.query(
      `UPDATE predictions
       SET status = 'expired'
       WHERE match_id = $1 AND game_no = $2 AND status = 'pending'`,
      [params.matchId, params.gameNo]
    );
  }

  return {
    matchId: params.matchId,
    gameNo: params.gameNo,
    innings: params.innings,
    over: params.over,
    runs,
    bucket: actual
  };
}

interface RawBoardRow {
  rank: string | number;
  user_id: string;
  name: string;
  points: number;
  predictions: number;
  correct: number;
}

function mapBoardRow(r: RawBoardRow): LeaderboardEntry {
  return {
    rank: Number(r.rank),
    userId: r.user_id,
    name: r.name,
    points: r.points,
    score: r.points,
    predictions: r.predictions,
    correct: r.correct
  };
}

const RANKED_BOARD_CTE = `
  WITH agg AS (
    SELECT
      p.user_id,
      u.name,
      SUM(p.points)::int AS points,
      COUNT(*)::int AS predictions,
      COUNT(*) FILTER (WHERE p.points = 10)::int AS correct
    FROM predictions p
    JOIN users u ON u.id = p.user_id
    WHERE p.match_id = $1 AND p.status = 'scored'
    GROUP BY p.user_id, u.name
  ),
  ranked AS (
    SELECT
      RANK() OVER (ORDER BY points DESC, correct DESC) AS rank,
      user_id,
      name,
      points,
      predictions,
      correct
    FROM agg
  )
`;

export async function getLeaderboardData(
  matchId: string,
  limit: number,
  userId?: string
): Promise<{
  leaderboard: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  updatedAt: string;
}> {
  const now = Date.now();
  let cached = leaderboardCache.get(matchId);

  if (!cached || cached.expiresAt <= now) {
    const res = await query<RawBoardRow>(
      `${RANKED_BOARD_CTE}
       SELECT rank, user_id, name, points, predictions, correct
       FROM ranked
       ORDER BY points DESC, correct DESC, name ASC, user_id ASC
       LIMIT 100`,
      [matchId]
    );
    cached = {
      top100: res.rows.map(mapBoardRow),
      updatedAt: new Date(now).toISOString(),
      expiresAt: now + LEADERBOARD_TTL_MS
    };
    leaderboardCache.set(matchId, cached);
  }

  let me: LeaderboardEntry | null = null;
  if (userId) {
    me = cached.top100.find((entry) => entry.userId === userId) ?? null;
    if (!me && cached.top100.length === 100) {
      const meRes = await query<RawBoardRow>(
        `${RANKED_BOARD_CTE}
         SELECT rank, user_id, name, points, predictions, correct
         FROM ranked
         WHERE user_id = $2`,
        [matchId, userId]
      );
      if (meRes.rows.length > 0) {
        me = mapBoardRow(meRes.rows[0]);
      }
    }
  }

  return {
    leaderboard: cached.top100.slice(0, limit),
    me,
    updatedAt: cached.updatedAt
  };
}
