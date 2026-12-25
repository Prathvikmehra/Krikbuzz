/**
 * Maps raw PostgreSQL ball rows into the canonical BallDto JSON shape.
 * Shared by REST endpoints today and WebSocket broadcasts tomorrow.
 */
import { formatOvers, runRate } from './ball';
import { BallDto, BallInput, BallRow } from './types';

export function toBallDto(row: BallRow): BallDto {
  const ts = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  return {
    type: 'ball',
    seq: Number(row.seq),
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    over: row.over_no,
    delivery: row.delivery,
    legal: row.legal,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsBat: row.runs_bat,
    extraType: row.extra_type,
    extraRuns: row.extra_runs,
    totalRuns: row.total_runs,
    wicket: row.wicket,
    wicketKind: row.wicket_kind,
    playerOut: row.player_out,
    commentary: row.commentary,
    commentarySource: row.commentary_source ?? null,
    ts,
    score: {
      runs: row.inn_runs,
      wickets: row.inn_wickets,
      legalBalls: row.inn_legal,
      overs: formatOvers(row.inn_legal),
      runRate: runRate(row.inn_runs, row.inn_legal)
    }
  };
}

export function ballRowToInput(row: BallRow): BallInput {
  return {
    innings: row.innings,
    over: row.over_no,
    delivery: row.delivery,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsBat: row.runs_bat,
    extraType: row.extra_type,
    extraRuns: row.extra_runs,
    wicket: row.wicket,
    wicketKind: row.wicket_kind,
    playerOut: row.player_out
  };
}
