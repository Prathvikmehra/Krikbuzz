/**
 * Unit tests for delivery formatting (describeBall) and over-strip chip labels across all outcomes.
 */
import { describe, expect, it } from 'vitest';
import { BallDto, ExtraType, WicketKind } from '@domain/types';
import { chipLabel, describeBall } from '../src/format';

function ball(overrides: Partial<BallDto> = {}): BallDto {
  return {
    type: 'ball',
    seq: 1,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 1,
    delivery: 1,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    totalRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    commentary: null,
    commentarySource: null,
    ts: '2026-12-22T00:00:00.000Z',
    score: { runs: 0, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 0 },
    ...overrides
  };
}

describe('format.describeBall & chipLabel', () => {
  it('formats normal deliveries, boundaries, and every extra type', () => {
    expect(describeBall(ball({ runsBat: 0 }))).toBe('Meet Pandya to Aarav Patel, no run');
    expect(chipLabel(ball({ runsBat: 0 }))).toBe('dot');

    expect(describeBall(ball({ runsBat: 4 }))).toBe('Meet Pandya to Aarav Patel, FOUR');
    expect(chipLabel(ball({ runsBat: 4 }))).toBe('4');

    expect(describeBall(ball({ runsBat: 6 }))).toBe('Meet Pandya to Aarav Patel, SIX');
    expect(chipLabel(ball({ runsBat: 6 }))).toBe('6');

    const extraCases: Array<{ extraType: ExtraType; extraRuns: number; runsBat: number; chip: string; textPart: string }> = [
      { extraType: 'wide', extraRuns: 1, runsBat: 0, chip: 'wd', textPart: 'wide' },
      { extraType: 'noball', extraRuns: 1, runsBat: 4, chip: 'nb', textPart: 'no ball + 4 runs' },
      { extraType: 'bye', extraRuns: 2, runsBat: 0, chip: 'b', textPart: '2 byes' },
      { extraType: 'legbye', extraRuns: 1, runsBat: 0, chip: 'lb', textPart: '1 leg bye' }
    ];

    for (const c of extraCases) {
      const b = ball({ extraType: c.extraType, extraRuns: c.extraRuns, runsBat: c.runsBat });
      expect(chipLabel(b)).toBe(c.chip);
      expect(describeBall(b)).toContain(c.textPart);
    }
  });

  it('formats every wicket kind cleanly', () => {
    const kinds: WicketKind[] = ['bowled', 'caught', 'lbw', 'runout', 'stumped'];
    for (const kind of kinds) {
      const b = ball({
        wicket: true,
        wicketKind: kind,
        playerOut: 'Aarav Patel'
      });
      expect(chipLabel(b)).toBe('W');
      expect(describeBall(b)).toContain('WICKET');
      expect(describeBall(b)).toContain(kind);
    }
  });
});
