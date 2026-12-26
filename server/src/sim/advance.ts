/**
 * Advances a simulated match by one ball inside a single row-locked transaction.
 * Also scores completed/ended overs atomically, invalidates leaderboard cache, and publishes post-commit events.
 */
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { withTx } from '../db';
import { inningsStatus, isLegal, totalRuns } from '../domain/ball';
import { ballRowToInput, toBallDto } from '../domain/dto';
import { computeMatchState } from '../domain/score';
import { BallDto, BallInput, BallRow, MatchRow } from '../domain/types';
import { AppError } from '../http/errors';
import { logger } from '../logger';
import {
  getLeaderboardData,
  invalidateLeaderboardCache,
  ScoredOverSummary,
  scoreOverPredictionsInTx
} from '../predictions/repo';
import { generateBall } from './generator';
import { battingOrderForGame } from './squads';

export interface BallCommitMeta {
  inningsEnded: boolean;
  gameComplete: boolean;
}

export type OnBallCommittedHook = (dto: BallDto, meta: BallCommitMeta) => void;

let registeredOnBallCommitted: OnBallCommittedHook | null = null;

export function registerOnBallCommitted(fn: OnBallCommittedHook | null): void {
  registeredOnBallCommitted = fn;
}

type BallPicker = (ctx: {
  ballInputs: BallInput[];
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
}) => BallInput;

async function commitBallAndScore(
  matchId: string,
  retainGames: number,
  pickBall: BallPicker,
  cluster: ClusterFacade = getCluster()
): Promise<BallDto> {
  const { dto, scoredOver, inningsEnded, gameComplete } = await withTx(async (client) => {
    const matchRes = await client.query<MatchRow>(
      'SELECT * FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (matchRes.rows.length === 0) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
    }

    const match = matchRes.rows[0];
    if (!match.is_simulated) {
      throw new AppError(400, 'NOT_SIMULATED', `Match '${matchId}' is not simulated`);
    }

    let gameNo = match.current_game_no;
    let order = battingOrderForGame(match.team_a, match.team_b, gameNo);

    const ballsRes = await client.query<BallRow>(
      'SELECT * FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq ASC',
      [matchId, gameNo]
    );
    let ballInputs = ballsRes.rows.map(ballRowToInput);
    let state = computeMatchState(ballInputs, {
      oversLimit: match.overs_limit,
      ...order
    });

    // Roll immediately into the next game with zero dead air, pruning games older than RETAIN_GAMES.
    if (state.gameComplete) {
      gameNo += 1;
      await client.query('UPDATE matches SET current_game_no = $2 WHERE id = $1', [
        matchId,
        gameNo
      ]);
      const pruneBefore = gameNo - retainGames;
      if (pruneBefore > 0) {
        await client.query('DELETE FROM balls WHERE match_id = $1 AND game_no <= $2', [
          matchId,
          pruneBefore
        ]);
        await client.query('DELETE FROM innings_summaries WHERE match_id = $1 AND game_no <= $2', [
          matchId,
          pruneBefore
        ]);
      }
      order = battingOrderForGame(match.team_a, match.team_b, gameNo);
      ballInputs = [];
      state = computeMatchState(ballInputs, {
        oversLimit: match.overs_limit,
        ...order
      });
    }

    const nextBall = pickBall({
      ballInputs,
      oversLimit: match.overs_limit,
      ...order
    });

    const prevInnings = nextBall.innings === 1 ? state.innings1 : state.innings2;
    const legal = isLegal(nextBall.extraType);
    const ballTotal = totalRuns(nextBall);
    const innRuns = (prevInnings ? prevInnings.runs : 0) + ballTotal;
    const innWickets = (prevInnings ? prevInnings.wickets : 0) + (nextBall.wicket ? 1 : 0);
    const innLegal = (prevInnings ? prevInnings.legalBalls : 0) + (legal ? 1 : 0);

    const seqRes = await client.query<{ last_seq: string }>(
      'UPDATE matches SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq',
      [matchId]
    );
    const seq = Number(seqRes.rows[0].last_seq);

    const insertRes = await client.query<BallRow>(
      `INSERT INTO balls (
         match_id, seq, game_no, innings, over_no, delivery, legal,
         batter, non_striker, bowler,
         runs_bat, extra_type, extra_runs, total_runs,
         wicket, wicket_kind, player_out,
         inn_runs, inn_wickets, inn_legal
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17,
         $18, $19, $20
       ) RETURNING *`,
      [
        matchId,
        seq,
        gameNo,
        nextBall.innings,
        nextBall.over,
        nextBall.delivery,
        legal,
        nextBall.batter,
        nextBall.nonStriker,
        nextBall.bowler,
        nextBall.runsBat,
        nextBall.extraType,
        nextBall.extraRuns,
        ballTotal,
        nextBall.wicket,
        nextBall.wicketKind,
        nextBall.playerOut,
        innRuns,
        innWickets,
        innLegal
      ]
    );

    const legalInOver =
      ballInputs.filter(
        (b) => b.innings === nextBall.innings && b.over === nextBall.over && isLegal(b.extraType)
      ).length + (legal ? 1 : 0);

    const target = nextBall.innings === 2 ? state.target ?? undefined : undefined;
    const newStatus = inningsStatus(
      innRuns,
      innWickets,
      innLegal,
      match.overs_limit,
      nextBall.innings,
      target
    );
    const inningsEnded = newStatus !== 'in_progress';
    const gameComplete = nextBall.innings === 2 && inningsEnded;

    let scored: ScoredOverSummary | null = null;
    if (legalInOver === 6 || inningsEnded) {
      scored = await scoreOverPredictionsInTx(client, {
        matchId,
        gameNo,
        innings: nextBall.innings,
        over: nextBall.over,
        inningsEnded,
        gameComplete
      });
    }

    return { dto: toBallDto(insertRes.rows[0]), scoredOver: scored, inningsEnded, gameComplete };
  });

  // Emit and publish only AFTER the database transaction has safely committed.
  cluster.publishBall(dto);

  // Fire-and-forget post-commit hook for commentary and innings summaries (must never delay/block the feed).
  if (registeredOnBallCommitted) {
    try {
      registeredOnBallCommitted(dto, { inningsEnded, gameComplete });
    } catch (err) {
      logger.warn({ err, matchId, seq: dto.seq }, 'Post-commit hook failed synchronously');
    }
  }

  if (scoredOver) {
    invalidateLeaderboardCache(matchId);
    cluster.publishRoom(matchId, {
      type: 'over_scored',
      ...scoredOver
    });

    try {
      const board = await getLeaderboardData(matchId, 10);
      cluster.publishRoom(matchId, {
        type: 'leaderboard',
        matchId,
        top: board.leaderboard,
        updatedAt: board.updatedAt
      });
    } catch (err) {
      logger.warn({ err, matchId }, 'Failed to publish leaderboard room update');
    }
  }

  return dto;
}

export async function advanceMatch(
  matchId: string,
  retainGames = 5,
  rng: () => number = Math.random,
  cluster: ClusterFacade = getCluster()
): Promise<BallDto> {
  return commitBallAndScore(
    matchId,
    retainGames,
    ({ ballInputs, oversLimit, battingFirst, battingSecond }) =>
      generateBall(ballInputs, { oversLimit, battingFirst, battingSecond }, rng),
    cluster
  );
}

// Shared production insert+score entry point for deterministic integration tests.
export async function insertBallForMatch(
  matchId: string,
  ball: BallInput,
  retainGames = 5,
  cluster: ClusterFacade = getCluster()
): Promise<BallDto> {
  return commitBallAndScore(matchId, retainGames, () => ball, cluster);
}
