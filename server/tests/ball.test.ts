/**
 * Unit tests for pure cricket delivery validation and over/delivery positioning.
 * Covers every positive and negative rule in validateBallInput and nextPosition.
 */
import { describe, expect, it } from 'vitest';
import { formatOvers, isLegal, nextPosition, runRate, totalRuns, validateBallInput } from '../src/domain/ball';
import { BallInput } from '../src/domain/types';

function makeBall(overrides: Partial<BallInput> = {}): BallInput {
  return {
    innings: 1,
    over: 1,
    delivery: 1,
    batter: 'Batter A',
    nonStriker: 'Batter B',
    bowler: 'Bowler 1',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    ...overrides
  };
}

describe('domain/ball helpers', () => {
  it('computes legality, totals, overs, and run rate', () => {
    expect(isLegal(null)).toBe(true);
    expect(isLegal('bye')).toBe(true);
    expect(isLegal('legbye')).toBe(true);
    expect(isLegal('wide')).toBe(false);
    expect(isLegal('noball')).toBe(false);

    expect(totalRuns(makeBall({ runsBat: 4, extraType: 'noball', extraRuns: 1 }))).toBe(5);
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(24)).toBe('4.0');
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(45, 26)).toBe(10.38);
  });
});

describe('validateBallInput', () => {
  it('accepts valid normal, boundary, extra, and wicket deliveries', () => {
    expect(validateBallInput(makeBall())).toBeNull();
    expect(validateBallInput(makeBall({ runsBat: 4 }))).toBeNull();
    expect(validateBallInput(makeBall({ runsBat: 7 }))).toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'wide', extraRuns: 1 }))).toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'wide', extraRuns: 2 }))).toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'noball', extraRuns: 1, runsBat: 6 }))).toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'bye', extraRuns: 4 }))).toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'legbye', extraRuns: 1 }))).toBeNull();
    expect(
      validateBallInput(makeBall({ wicket: true, wicketKind: 'bowled', playerOut: 'Batter A' }))
    ).toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'wide',
          extraRuns: 1,
          wicket: true,
          wicketKind: 'stumped',
          playerOut: 'Batter A'
        })
      )
    ).toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'noball',
          extraRuns: 1,
          runsBat: 1,
          wicket: true,
          wicketKind: 'runout',
          playerOut: 'Batter B'
        })
      )
    ).toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'bye',
          extraRuns: 1,
          wicket: true,
          wicketKind: 'runout',
          playerOut: 'Batter A'
        })
      )
    ).toBeNull();
  });

  it('rejects out-of-range bat runs and invalid extras', () => {
    expect(validateBallInput(makeBall({ runsBat: -1 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ runsBat: 8 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ runsBat: 1.5 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraRuns: 1 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'wide', extraRuns: 0 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'wide', extraRuns: 1, runsBat: 1 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'noball', extraRuns: 2 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'noball', extraRuns: 0 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'bye', extraRuns: 0 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'bye', extraRuns: 5 }))).not.toBeNull();
    expect(validateBallInput(makeBall({ extraType: 'legbye', extraRuns: 1, runsBat: 1 }))).not.toBeNull();
  });

  it('rejects invalid wicket combinations', () => {
    expect(validateBallInput(makeBall({ wicket: true }))).not.toBeNull();
    expect(validateBallInput(makeBall({ wicket: true, wicketKind: 'caught' }))).not.toBeNull();
    expect(validateBallInput(makeBall({ wicket: false, wicketKind: 'caught' }))).not.toBeNull();
    expect(validateBallInput(makeBall({ wicket: false, playerOut: 'Batter A' }))).not.toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'wide',
          extraRuns: 1,
          wicket: true,
          wicketKind: 'caught',
          playerOut: 'Batter A'
        })
      )
    ).not.toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'noball',
          extraRuns: 1,
          wicket: true,
          wicketKind: 'bowled',
          playerOut: 'Batter A'
        })
      )
    ).not.toBeNull();
    expect(
      validateBallInput(
        makeBall({
          extraType: 'legbye',
          extraRuns: 1,
          wicket: true,
          wicketKind: 'lbw',
          playerOut: 'Batter A'
        })
      )
    ).not.toBeNull();
  });
});

describe('nextPosition', () => {
  it('keeps wide at start of an over on over 1 and increments delivery', () => {
    expect(nextPosition([])).toEqual({ over: 1, delivery: 1 });
    expect(nextPosition([{ over: 1, delivery: 1, legal: false }])).toEqual({
      over: 1,
      delivery: 2
    });
  });

  it('rolls to the next over after the 6th legal ball', () => {
    const prev = [
      { over: 1, delivery: 1, legal: false },
      { over: 1, delivery: 2, legal: true },
      { over: 1, delivery: 3, legal: true },
      { over: 1, delivery: 4, legal: true },
      { over: 1, delivery: 5, legal: true },
      { over: 1, delivery: 6, legal: true },
      { over: 1, delivery: 7, legal: true }
    ];
    expect(nextPosition(prev)).toEqual({ over: 2, delivery: 1 });
  });
});
