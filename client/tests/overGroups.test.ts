/**
 * Unit tests for newest-first over grouping, shared totalRuns summation, 200-row cap, and headers.
 */
import type { BallDto, MatchState } from '@domain/types';
import { describe, expect, it } from 'vitest';
import { formatOverGroupHeader, groupBallsByOver } from '../src/feed/overGroups';

function makeBall(seq: number, over: number, delivery: number, runsBat: number, totalRunVal?: number): BallDto {
  return {
    matchId: 'demo',
    seq,
    gameNo: 1,
    innings: 1,
    over,
    delivery,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Dev Mehta',
    bowler: 'Rohan Shah',
    runsBat,
    extraType: null,
    extraRuns: 0,
    totalRuns: totalRunVal ?? runsBat,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    score: { runs: seq * 2, wickets: 0, legalBalls: seq, overs: `${Math.floor(seq / 6)}.${seq % 6}` },
    commentary: null,
    commentarySource: null,
    createdAt: '2026-12-26T00:00:00.000Z'
  };
}

const dummyState: MatchState = {
  battingFirst: 'Kalol Kings',
  battingSecond: 'Surat Strikers',
  oversLimit: 10,
  currentInnings: 1,
  target: null,
  gameComplete: false,
  result: null,
  innings2: null,
  innings1: {
    runs: 18,
    wickets: 0,
    legalBalls: 8,
    overs: '1.2',
    runRate: 13.5,
    status: 'in_progress',
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
    battingCard: [],
    bowlingCard: [],
    fallOfWickets: [],
    currentOver: { over: 2, balls: 2, runs: 5 },
    recentOvers: []
  }
};

describe('feed/overGroups', () => {
  it('groups balls newest first by over, computes runs/scores, and marks active incomplete over', () => {
    const balls: BallDto[] = [
      makeBall(1, 1, 1, 1),
      makeBall(2, 1, 2, 2),
      makeBall(3, 1, 3, 4),
      makeBall(4, 1, 4, 0),
      makeBall(5, 1, 5, 6),
      makeBall(6, 1, 6, 0),
      makeBall(7, 2, 1, 1),
      makeBall(8, 2, 2, 4)
    ];

    const groups = groupBallsByOver(balls, dummyState);
    expect(groups).toHaveLength(2);

    expect(groups[0].over).toBe(2);
    expect(groups[0].runs).toBe(5);
    expect(groups[0].legalBalls).toBe(2);
    expect(groups[0].inProgress).toBe(true);
    expect(groups[0].balls.map((b) => b.seq)).toEqual([8, 7]);
    expect(formatOverGroupHeader(groups[0])).toBe('Over 2 · 5 runs · 16/0 · In progress');

    expect(groups[1].over).toBe(1);
    expect(groups[1].runs).toBe(13);
    expect(groups[1].legalBalls).toBe(6);
    expect(groups[1].inProgress).toBe(false);
    expect(formatOverGroupHeader(groups[1])).toBe('Over 1 · 13 runs · 12/0');
  });

  it('caps rendered deliveries cleanly at maxRows (200)', () => {
    const many = Array.from({ length: 240 }, (_, i) =>
      makeBall(i + 1, Math.floor(i / 6) + 1, (i % 6) + 1, 1)
    );
    const groups = groupBallsByOver(many, dummyState, 200);
    const totalBalls = groups.reduce((sum, g) => sum + g.balls.length, 0);
    expect(totalBalls).toBe(200);
    expect(groups[0].balls[0].seq).toBe(240);
  });
});
