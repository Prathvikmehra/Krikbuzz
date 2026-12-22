/**
 * Business logic for creating predictions, computing the next open over, and reading leaderboards.
 * Uses SELECT ... FOR SHARE on the match row so predictions cannot race with simulator ball inserts.
 */
import { withTx } from '../db';
import { ballRowToInput } from '../domain/dto';
import { Bucket, isOverOpen } from '../domain/predictions';
import { computeMatchState } from '../domain/score';
import { BallRow, MatchRow } from '../domain/types';
import { AppError } from '../http/errors';
import { findMatchById, getBallsForGame } from '../matches/repo';
import { LeaderboardEntry } from '../rooms/roomBus';
import { battingOrderForGame } from '../sim/squads';
import {
  findPredictionForOver,
  getLeaderboardData,
  insertPredictionInTx,
  listUserPredictions,
  PredictionDto,
  toPredictionDto
} from './repo';

function isPgUniqueError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export interface OpenOverInfo {
  gameNo: number;
  innings: 1 | 2;
  over: number;
}

export async function createPrediction(
  userId: string,
  matchId: string,
  input: { innings: 1 | 2; over: number; bucket: Bucket }
): Promise<PredictionDto> {
  try {
    const row = await withTx(async (client) => {
      // FOR SHARE conflicts with the simulator's FOR UPDATE, closing the race between
      // checking whether an over has started and inserting the first ball of that over.
      const matchRes = await client.query<MatchRow>(
        'SELECT * FROM matches WHERE id = $1 FOR SHARE',
        [matchId]
      );
      if (matchRes.rows.length === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      const match = matchRes.rows[0];
      if (!match.is_simulated && match.status !== 'live') {
        throw new AppError(409, 'NOT_OPEN', 'Match is not open for predictions');
      }

      const ballsRes = await client.query<BallRow>(
        'SELECT * FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq ASC',
        [matchId, match.current_game_no]
      );
      const order = battingOrderForGame(match.team_a, match.team_b, match.current_game_no);
      const state = computeMatchState(ballsRes.rows.map(ballRowToInput), {
        oversLimit: match.overs_limit,
        ...order
      });

      if (state.gameComplete) {
        throw new AppError(409, 'NO_OPEN_OVER', 'Current game has finished; next game starting soon');
      }

      if (input.innings === 1 && state.innings1.status !== 'in_progress') {
        throw new AppError(409, 'OVER_LOCKED', 'This over has already started');
      }

      const lastBall = ballsRes.rows.length > 0 ? ballsRes.rows[ballsRes.rows.length - 1] : null;
      const lastRef = lastBall ? { innings: lastBall.innings, over: lastBall.over_no } : null;

      if (
        !isOverOpen(
          lastRef,
          { innings: input.innings, over: input.over },
          match.overs_limit,
          state.gameComplete
        )
      ) {
        throw new AppError(409, 'OVER_LOCKED', 'This over has already started');
      }

      return insertPredictionInTx(client, {
        userId,
        matchId,
        gameNo: match.current_game_no,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket
      });
    });

    return toPredictionDto(row);
  } catch (err) {
    if (isPgUniqueError(err)) {
      throw new AppError(409, 'ALREADY_PREDICTED', 'You have already predicted this over');
    }
    throw err;
  }
}

export async function getOpenPrediction(
  matchId: string,
  userId?: string
): Promise<{ open: OpenOverInfo | null; myPrediction: PredictionDto | null }> {
  const match = await findMatchById(matchId);
  if (!match) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }

  if (!match.is_simulated && match.status !== 'live') {
    return { open: null, myPrediction: null };
  }

  const balls = await getBallsForGame(match.id, match.current_game_no);
  const order = battingOrderForGame(match.team_a, match.team_b, match.current_game_no);
  const state = computeMatchState(balls.map(ballRowToInput), {
    oversLimit: match.overs_limit,
    ...order
  });

  let open: OpenOverInfo | null = null;
  if (!state.gameComplete) {
    if (balls.length === 0) {
      open = { gameNo: match.current_game_no, innings: 1, over: 1 };
    } else {
      const last = balls[balls.length - 1];
      if (state.innings1.status !== 'in_progress' && last.innings === 1) {
        open = { gameNo: match.current_game_no, innings: 2, over: 1 };
      } else if (last.over_no + 1 <= match.overs_limit) {
        open = {
          gameNo: match.current_game_no,
          innings: last.innings,
          over: last.over_no + 1
        };
      } else if (last.innings === 1) {
        open = { gameNo: match.current_game_no, innings: 2, over: 1 };
      }
    }
  }

  let myPrediction: PredictionDto | null = null;
  if (userId && open) {
    const existing = await findPredictionForOver(
      userId,
      match.id,
      open.gameNo,
      open.innings,
      open.over
    );
    if (existing) {
      myPrediction = toPredictionDto(existing);
    }
  }

  return { open, myPrediction };
}

export async function getMyPredictions(
  userId: string,
  matchId: string,
  limit: number
): Promise<PredictionDto[]> {
  const match = await findMatchById(matchId);
  if (!match) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }
  const rows = await listUserPredictions(userId, matchId, limit);
  return rows.map(toPredictionDto);
}

export async function getMatchLeaderboard(
  matchId: string,
  limit: number,
  userId?: string
): Promise<{
  leaderboard: LeaderboardEntry[];
  me: LeaderboardEntry | null;
  updatedAt: string;
}> {
  const match = await findMatchById(matchId);
  if (!match) {
    throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
  }
  return getLeaderboardData(matchId, limit, userId);
}
