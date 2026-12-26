/**
 * Pure unit tests for wormSeries() ensuring cumulative over totals, wicket markers, chase target, and summary.
 */
import { describe, expect, it } from 'vitest';
import { computeMatchState } from '@domain/score';
import { BallDto } from '@domain/types';
import { dtoToBallInput } from '../src/format';
import { wormSeries } from '../src/ui/wormSeries';

function makeDto(
  seq: number,
  innings: 1 | 2,
  over: number,
  delivery: number,
  runs: number,
  wicket = false
): BallDto {
  return {
    type: 'ball',
    seq,
    matchId: 'demo',
    gameNo: 1,
    innings,
    over,
    delivery,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: runs,
    extraType: null,
    extraRuns: 0,
    totalRuns: runs,
    wicket,
    wicketKind: wicket ? 'bowled' : null,
    playerOut: wicket ? 'Aarav Patel' : null,
    commentary: null,
    commentarySource: null,
    ts: '2026-12-26T00:00:00.000Z',
    score: { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 }
  };
}

describe('ui/wormSeries', () => {
  it('computes cumulative runs per over, wicket markers, chase target, and accessible summary', () => {
    const balls: BallDto[] = [];
    let seq = 1;
    // Innings 1 over 1: 8 runs, 1 wicket
    for (let d = 1; d <= 6; d++) {
      balls.push(makeDto(seq++, 1, 1, d, d === 1 ? 4 : d === 2 ? 4 : 0, d === 6));
    }
    // Innings 1 over 2: 12 runs, 0 wickets
    for (let d = 1; d <= 6; d++) {
      balls.push(makeDto(seq++, 1, 2, d, d <= 2 ? 6 : 0, false));
    }
    // Innings 2 over 1: 5 runs, 1 wicket
    for (let d = 1; d <= 6; d++) {
      balls.push(makeDto(seq++, 2, 1, d, d === 1 ? 4 : d === 3 ? 1 : 0, d === 5));
    }

    const matchState = computeMatchState(balls.map(dtoToBallInput), {
      oversLimit: 2,
      battingFirst: 'Kalol Kings',
      battingSecond: 'Surat Strikers'
    });

    const series = wormSeries({
      balls,
      oversLimit: 2,
      matchState,
      battingFirst: 'Kalol Kings',
      battingSecond: 'Surat Strikers'
    });

    expect(series.target).toBe(21);
    expect(series.maxRuns).toBe(21);
    expect(series.innings1.points).toEqual([
      { over: 0, runs: 0 },
      { over: 1, runs: 8 },
      { over: 2, runs: 20 }
    ]);
    expect(series.innings1.wicketMarkers).toEqual([
      { over: 1, wickets: 1, inOver: 1, runs: 8 }
    ]);

    expect(series.innings2?.points).toEqual([
      { over: 0, runs: 0 },
      { over: 1, runs: 5 }
    ]);
    expect(series.innings2?.wicketMarkers).toEqual([
      { over: 1, wickets: 1, inOver: 1, runs: 5 }
    ]);

    expect(series.summaryText).toBe(
      'Innings 1: 20 runs after 2.0 overs; innings 2: 5 runs after 1.0 over'
    );
  });
});
