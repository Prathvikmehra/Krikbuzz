/**
 * Verifies client scoring parity against server-generated games ball by ball.
 * Feeds generated balls through feedReducer and computeMatchState and compares with server snapshots.
 */
import { describe, expect, it } from 'vitest';
import { formatOvers, isLegal, runRate, totalRuns } from '@domain/ball';
import { computeMatchState } from '@domain/score';
import { BallDto, BallInput } from '@domain/types';
import { generateBall } from '../../server/src/sim/generator';
import { battingOrderForGame } from '../../server/src/sim/squads';
import { feedReducer, initialFeedState } from '../src/feed/reducer';
import { dtoToBallInput } from '../src/format';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('client/server score parity', () => {
  it('matches server ball.score snapshots at every ball across 5 full simulated games', () => {
    const oversLimit = 10;
    let seq = 0;

    for (let gameNo = 1; gameNo <= 5; gameNo++) {
      const rng = mulberry32(500 + gameNo);
      const order = battingOrderForGame('Kalol Kings', 'Surat Strikers', gameNo);
      const serverInputs: BallInput[] = [];
      let clientState = feedReducer(initialFeedState, {
        type: 'init',
        gameNo,
        gameBalls: [],
        latestSeq: seq
      });

      let serverMatch = computeMatchState(serverInputs, { oversLimit, ...order });
      while (!serverMatch.gameComplete) {
        const next = generateBall(serverInputs, { oversLimit, ...order }, rng);
        serverInputs.push(next);
        serverMatch = computeMatchState(serverInputs, { oversLimit, ...order });
        seq += 1;

        const active = serverMatch.innings2 ?? serverMatch.innings1;
        const dto: BallDto = {
          type: 'ball',
          seq,
          matchId: 'demo',
          gameNo,
          innings: next.innings,
          over: next.over,
          delivery: next.delivery,
          legal: isLegal(next.extraType),
          batter: next.batter,
          nonStriker: next.nonStriker,
          bowler: next.bowler,
          runsBat: next.runsBat,
          extraType: next.extraType,
          extraRuns: next.extraRuns,
          totalRuns: totalRuns(next),
          wicket: next.wicket,
          wicketKind: next.wicketKind,
          playerOut: next.playerOut,
          commentary: null,
          commentarySource: null,
          ts: '2026-12-22T00:00:00.000Z',
          score: {
            runs: active.runs,
            wickets: active.wickets,
            legalBalls: active.legalBalls,
            overs: formatOvers(active.legalBalls),
            runRate: runRate(active.runs, active.legalBalls)
          }
        };

        clientState = feedReducer(clientState, { type: 'ball', dto });
        const clientMatch = computeMatchState(clientState.balls.map(dtoToBallInput), {
          oversLimit,
          ...order
        });
        const clientActive = clientMatch.innings2 ?? clientMatch.innings1;

        expect(clientActive.runs).toBe(dto.score.runs);
        expect(clientActive.wickets).toBe(dto.score.wickets);
        expect(clientActive.legalBalls).toBe(dto.score.legalBalls);
        expect(clientActive.overs).toBe(dto.score.overs);
        expect(clientActive.runRate).toBe(dto.score.runRate);
      }
    }
  });
});
