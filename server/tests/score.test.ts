/**
 * Unit tests for the pure cricket scoring engine (scoreInnings and computeMatchState).
 * Verifies extras, batter/bowler attribution, innings termination, result text, and guards.
 */
import { describe, expect, it } from 'vitest';
import { computeMatchState, scoreInnings } from '../src/domain/score';
import { BallInput } from '../src/domain/types';

function makeBall(overrides: Partial<BallInput> = {}): BallInput {
  return {
    innings: 1,
    over: 1,
    delivery: 1,
    batter: 'Aarav',
    nonStriker: 'Devansh',
    bowler: 'Meet',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    ...overrides
  };
}

describe('scoreInnings', () => {
  it('scores an empty innings with 0 run rate', () => {
    const score = scoreInnings([], 10, 1);
    expect(score.runs).toBe(0);
    expect(score.wickets).toBe(0);
    expect(score.legalBalls).toBe(0);
    expect(score.overs).toBe('0.0');
    expect(score.runRate).toBe(0);
    expect(score.status).toBe('in_progress');
    expect(score.currentOver).toEqual({ over: 1, ballsInOver: 0, runsInOver: 0 });
  });

  it('scores 6 legal dots as 1.0 over and 24 legal balls as 4.0 overs', () => {
    const sixDots = Array.from({ length: 6 }, (_, i) =>
      makeBall({ over: 1, delivery: i + 1 })
    );
    expect(scoreInnings(sixDots, 10, 1).overs).toBe('1.0');

    const twentyFourDots = Array.from({ length: 24 }, (_, i) =>
      makeBall({ over: Math.floor(i / 6) + 1, delivery: (i % 6) + 1 })
    );
    expect(scoreInnings(twentyFourDots, 10, 1).overs).toBe('4.0');
  });

  it('handles wide, no-ball with four, and byes accurately', () => {
    const balls: BallInput[] = [
      // Wide: +1 team run, not legal, not batter ballsFaced, bowler +1 run
      makeBall({ over: 1, delivery: 1, extraType: 'wide', extraRuns: 1 }),
      // No-ball + four: +5 team runs, not legal, batter +4 & 1 ballFaced & 1 four, bowler +5 runs
      makeBall({ over: 1, delivery: 2, extraType: 'noball', extraRuns: 1, runsBat: 4 }),
      // Bye (2): +2 team runs, legal, batter 0 runs & 1 ballFaced, bowler 0 runs & 1 legalBall
      makeBall({ over: 1, delivery: 3, extraType: 'bye', extraRuns: 2 })
    ];
    const score = scoreInnings(balls, 10, 1);
    expect(score.runs).toBe(8);
    expect(score.legalBalls).toBe(1);
    expect(score.overs).toBe('0.1');
    expect(score.extras).toEqual({ wides: 1, noBalls: 1, byes: 2, legByes: 0, total: 4 });
    expect(score.battingCard[0]).toMatchObject({
      name: 'Aarav',
      runs: 4,
      ballsFaced: 2,
      fours: 1,
      sixes: 0
    });
    expect(score.bowlingCard[0]).toMatchObject({
      name: 'Meet',
      legalBalls: 1,
      overs: '0.1',
      runs: 6,
      wickets: 0
    });
  });

  it('credits runout on a no-ball as a team wicket but not a bowler wicket', () => {
    const balls: BallInput[] = [
      makeBall({
        over: 1,
        delivery: 1,
        extraType: 'noball',
        extraRuns: 1,
        runsBat: 1,
        wicket: true,
        wicketKind: 'runout',
        playerOut: 'Devansh'
      })
    ];
    const score = scoreInnings(balls, 10, 1);
    expect(score.wickets).toBe(1);
    expect(score.legalBalls).toBe(0);
    expect(score.bowlingCard[0].wickets).toBe(0);
    expect(score.battingCard.find((b) => b.name === 'Devansh')).toMatchObject({
      out: true,
      wicketKind: 'runout'
    });
    expect(score.fallOfWickets).toEqual([{ wicket: 1, runs: 2, player: 'Devansh', over: '0.0' }]);
  });

  it('ends innings on 10 wickets, over limit, or target reached and throws on extra balls', () => {
    const tenWickets = Array.from({ length: 10 }, (_, i) =>
      makeBall({
        over: Math.floor(i / 6) + 1,
        delivery: (i % 6) + 1,
        batter: `Bat${i}`,
        nonStriker: `Bat${i + 1}`,
        wicket: true,
        wicketKind: 'bowled',
        playerOut: `Bat${i}`
      })
    );
    expect(scoreInnings(tenWickets, 10, 1).status).toBe('all_out');
    expect(() =>
      scoreInnings([...tenWickets, makeBall({ over: 2, delivery: 5 })], 10, 1)
    ).toThrow();

    const oneOver = Array.from({ length: 6 }, (_, i) => makeBall({ over: 1, delivery: i + 1 }));
    expect(scoreInnings(oneOver, 1, 1).status).toBe('overs_done');
    expect(() =>
      scoreInnings([...oneOver, makeBall({ over: 2, delivery: 1 })], 1, 1)
    ).toThrow();

    const chase = [makeBall({ innings: 2, over: 1, delivery: 1, runsBat: 6 })];
    expect(scoreInnings(chase, 10, 2, 5).status).toBe('target_reached');
    expect(() =>
      scoreInnings([...chase, makeBall({ innings: 2, over: 1, delivery: 2 })], 10, 2, 5)
    ).toThrow();
  });
});

describe('computeMatchState results', () => {
  const makeOver = (innings: 1 | 2, runsPerBall: number, wicketCount = 0): BallInput[] =>
    Array.from({ length: 6 }, (_, i) =>
      makeBall({
        innings,
        over: 1,
        delivery: i + 1,
        batter: i < wicketCount ? `Bat${i}` : 'BatKeep',
        nonStriker: 'Partner',
        runsBat: i < wicketCount ? 0 : runsPerBall,
        wicket: i < wicketCount,
        wicketKind: i < wicketCount ? 'caught' : null,
        playerOut: i < wicketCount ? `Bat${i}` : null
      })
    );

  it('formats win by runs, win by wickets, and tie accurately', () => {
    const winByRuns = computeMatchState([...makeOver(1, 4), ...makeOver(2, 2)], {
      oversLimit: 1,
      battingFirst: 'Kalol Kings',
      battingSecond: 'Surat Strikers'
    });
    expect(winByRuns.gameComplete).toBe(true);
    expect(winByRuns.result).toEqual({
      winner: 'Kalol Kings',
      text: 'Kalol Kings won by 12 runs'
    });

    const i1 = [
      ...makeOver(1, 1),
      ...makeOver(1, 0).map((b) => ({ ...b, over: 2 }))
    ]; // 6 runs across 2 overs, target 7
    const chaseWithWickets: BallInput[] = [
      makeBall({ innings: 2, over: 1, delivery: 1, batter: 'B1', wicket: true, wicketKind: 'bowled', playerOut: 'B1' }),
      makeBall({ innings: 2, over: 1, delivery: 2, batter: 'B2', wicket: true, wicketKind: 'bowled', playerOut: 'B2' }),
      makeBall({ innings: 2, over: 1, delivery: 3, batter: 'B3', wicket: true, wicketKind: 'bowled', playerOut: 'B3' }),
      makeBall({ innings: 2, over: 1, delivery: 4, batter: 'B4', wicket: true, wicketKind: 'bowled', playerOut: 'B4' }),
      makeBall({ innings: 2, over: 1, delivery: 5, batter: 'B5', wicket: true, wicketKind: 'bowled', playerOut: 'B5' }),
      makeBall({ innings: 2, over: 1, delivery: 6, batter: 'B6', wicket: true, wicketKind: 'bowled', playerOut: 'B6' }),
      makeBall({ innings: 2, over: 2, delivery: 1, batter: 'B7', runsBat: 6 }),
      makeBall({ innings: 2, over: 2, delivery: 2, batter: 'B7', runsBat: 1 })
    ];
    const winByWickets = computeMatchState([...i1, ...chaseWithWickets], {
      oversLimit: 2,
      battingFirst: 'Kalol Kings',
      battingSecond: 'Surat Strikers'
    });
    expect(winByWickets.result).toEqual({
      winner: 'Surat Strikers',
      text: 'Surat Strikers won by 4 wickets'
    });

    const tied = computeMatchState([...makeOver(1, 2), ...makeOver(2, 2)], {
      oversLimit: 1,
      battingFirst: 'Kalol Kings',
      battingSecond: 'Surat Strikers'
    });
    expect(tied.result).toEqual({ winner: null, text: 'Match tied' });
  });
});
