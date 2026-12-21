/**
 * Advances a simulated match by one ball inside a single serializable row-locked transaction.
 * Handles game rollover, old-game pruning, monotonic seq allocation, and post-commit event emission.
 */
import { withTx } from '../db';
import { isLegal, totalRuns } from '../domain/ball';
import { ballRowToInput, toBallDto } from '../domain/dto';
import { ballBus } from '../domain/events';
import { computeMatchState } from '../domain/score';
import { BallDto, BallRow, MatchRow } from '../domain/types';
import { AppError } from '../http/errors';
import { generateBall } from './generator';
import { battingOrderForGame } from './squads';

export async function advanceMatch(matchId: string, retainGames = 5): Promise<BallDto> {
  const dto = await withTx(async (client) => {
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
      }
      order = battingOrderForGame(match.team_a, match.team_b, gameNo);
      ballInputs = [];
      state = computeMatchState(ballInputs, {
        oversLimit: match.overs_limit,
        ...order
      });
    }

    const nextBall = generateBall(
      ballInputs,
      { oversLimit: match.overs_limit, ...order },
      Math.random
    );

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

    return toBallDto(insertRes.rows[0]);
  });

  // Emit only after the database transaction has safely committed.
  ballBus.emitBall(dto);
  return dto;
}
