/**
 * PostgreSQL queries for reading and updating matches and balls.
 * Keeps all SQL in one place and maps snake_case database rows to camelCase API objects.
 */
import { query, withTx } from '../db';
import { BallRow, MatchRow, MatchStatus } from '../domain/types';
import { AppError } from '../http/errors';

export interface MatchSummaryDto {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  oversLimit: number;
  startsAt: string | null;
  score?: {
    runs: number;
    wickets: number;
    legalBalls: number;
    overs: string;
    runRate: number;
  };
}

export interface MatchDetailDto {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  status: MatchStatus;
  oversLimit: number;
  isSimulated: boolean;
  simRunning: boolean;
  currentGameNo: number;
  lastSeq: number;
  startsAt: string | null;
}

export function toMatchDetailDto(row: MatchRow): MatchDetailDto {
  return {
    id: row.id,
    title: row.title,
    teamA: row.team_a,
    teamB: row.team_b,
    status: row.status,
    oversLimit: row.overs_limit,
    isSimulated: row.is_simulated,
    simRunning: row.sim_running,
    currentGameNo: row.current_game_no,
    lastSeq: Number(row.last_seq),
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null
  };
}

export async function listAllMatches(): Promise<MatchRow[]> {
  const res = await query<MatchRow>(
    `SELECT * FROM matches
     ORDER BY
       CASE status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,
       starts_at ASC NULLS FIRST,
       id ASC`
  );
  return res.rows;
}

export async function findMatchById(id: string): Promise<MatchRow | null> {
  const res = await query<MatchRow>('SELECT * FROM matches WHERE id = $1', [id]);
  return res.rows[0] ?? null;
}

export async function getBallsForGame(matchId: string, gameNo: number): Promise<BallRow[]> {
  const res = await query<BallRow>(
    'SELECT * FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq ASC',
    [matchId, gameNo]
  );
  return res.rows;
}

export async function getBallsSince(
  matchId: string,
  sinceSeq: number,
  limit: number
): Promise<{ rows: BallRow[]; hasMore: boolean; oldestSeq: number }> {
  const rowsRes = await query<BallRow>(
    'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3',
    [matchId, sinceSeq, limit + 1]
  );
  const hasMore = rowsRes.rows.length > limit;
  const rows = hasMore ? rowsRes.rows.slice(0, limit) : rowsRes.rows;

  const oldestRes = await query<{ oldest_seq: string | null }>(
    'SELECT MIN(seq) AS oldest_seq FROM balls WHERE match_id = $1',
    [matchId]
  );
  const oldestRaw = oldestRes.rows[0]?.oldest_seq;
  const oldestSeq = oldestRaw === null || oldestRaw === undefined ? 0 : Number(oldestRaw);

  return { rows, hasMore, oldestSeq };
}

export async function setMatchSimRunning(matchId: string, running: boolean): Promise<MatchRow> {
  const res = await query<MatchRow>(
    `UPDATE matches
     SET sim_running = $2,
         sim_paused_at = CASE WHEN $2 THEN NULL ELSE COALESCE(sim_paused_at, now()) END
     WHERE id = $1
     RETURNING *`,
    [matchId, running]
  );
  if (res.rows.length === 0) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }
  return res.rows[0];
}

export async function resetSimulatedGame(matchId: string): Promise<MatchRow> {
  return withTx(async (client) => {
    const existing = await client.query<MatchRow>(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (existing.rows.length === 0) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }
    if (!existing.rows[0].is_simulated) {
      throw new AppError(400, 'NOT_SIMULATED', `Match '${matchId}' is not simulated`);
    }
    const updated = await client.query<MatchRow>(
      'UPDATE matches SET current_game_no = current_game_no + 1 WHERE id = $1 RETURNING *',
      [matchId]
    );
    return updated.rows[0];
  });
}
