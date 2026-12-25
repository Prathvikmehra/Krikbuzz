/**
 * Pure unit tests for commentary templates, commentary output validator, and warm-match tracking.
 * Covers every cricket outcome, seq variant rotation, number/name/claim/URL/wicket rejection, and warm expiry.
 */
import { describe, expect, it } from 'vitest';
import { templateCommentary } from '../src/commentary/template';
import { validateCommentary } from '../src/commentary/validate';
import { WarmMatchTracker } from '../src/commentary/warm';
import { BallDto } from '../src/domain/types';
import { getSquad } from '../src/sim/squads';

const ROSTER = [
  ...getSquad('Kalol Kings').players.map((p) => p.name),
  ...getSquad('Surat Strikers').players.map((p) => p.name)
];

function makeBall(overrides: Partial<BallDto> = {}): BallDto {
  return {
    type: 'ball',
    seq: 1,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 4,
    delivery: 3,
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
    ts: '2026-12-25T00:00:00.000Z',
    score: { runs: 45, wickets: 2, legalBalls: 26, overs: '4.2', runRate: 10.38 },
    ...overrides
  };
}

describe('commentary/templateCommentary', () => {
  it('covers every outcome across >=3 seq variants and always passes validateCommentary', () => {
    const cases: BallDto[] = [
      makeBall({ runsBat: 0, totalRuns: 0 }),
      makeBall({ runsBat: 1, totalRuns: 1 }),
      makeBall({ runsBat: 2, totalRuns: 2 }),
      makeBall({ runsBat: 3, totalRuns: 3 }),
      makeBall({ runsBat: 4, totalRuns: 4 }),
      makeBall({ runsBat: 6, totalRuns: 6 }),
      makeBall({ legal: false, extraType: 'wide', extraRuns: 1, totalRuns: 1 }),
      makeBall({ legal: false, extraType: 'wide', extraRuns: 2, totalRuns: 2 }),
      makeBall({ legal: false, extraType: 'noball', extraRuns: 1, totalRuns: 1 }),
      makeBall({ legal: false, runsBat: 4, extraType: 'noball', extraRuns: 1, totalRuns: 5 }),
      makeBall({ legal: false, runsBat: 6, extraType: 'noball', extraRuns: 1, totalRuns: 7 }),
      makeBall({ legal: false, runsBat: 1, extraType: 'noball', extraRuns: 1, totalRuns: 2 }),
      makeBall({ extraType: 'bye', extraRuns: 2, totalRuns: 2 }),
      makeBall({ extraType: 'legbye', extraRuns: 1, totalRuns: 1 }),
      makeBall({ wicket: true, wicketKind: 'bowled', playerOut: 'Aarav Patel' }),
      makeBall({ wicket: true, wicketKind: 'caught', playerOut: 'Aarav Patel' }),
      makeBall({ wicket: true, wicketKind: 'lbw', playerOut: 'Aarav Patel' }),
      makeBall({ wicket: true, wicketKind: 'stumped', playerOut: 'Aarav Patel' }),
      makeBall({
        legal: false,
        extraType: 'wide',
        extraRuns: 1,
        totalRuns: 1,
        wicket: true,
        wicketKind: 'stumped',
        playerOut: 'Aarav Patel'
      }),
      makeBall({ wicket: true, wicketKind: 'runout', playerOut: 'Devansh Shah' }),
      makeBall({
        legal: false,
        extraType: 'noball',
        extraRuns: 1,
        totalRuns: 1,
        wicket: true,
        wicketKind: 'runout',
        playerOut: 'Devansh Shah'
      })
    ];

    for (const c of cases) {
      const variants = new Set<string>();
      for (let seq = 1; seq <= 3; seq++) {
        const b = { ...c, seq };
        const line = templateCommentary(b, ROSTER);
        expect(line.length).toBeGreaterThanOrEqual(8);
        expect(line.length).toBeLessThanOrEqual(160);
        expect(validateCommentary(line, b, ROSTER)).toEqual({ ok: true });
        variants.add(line);
      }
      expect(variants.size).toBe(3);
    }
  });
});

describe('commentary/validateCommentary', () => {
  const fourBall = makeBall({ runsBat: 4, totalRuns: 4 });
  const wicketBall = makeBall({ wicket: true, wicketKind: 'bowled', playerOut: 'Aarav Patel' });

  it('accepts grounded commentary lines and rejects invalid format, numbers, players, claims, URLs, or wicket mismatches', () => {
    expect(
      validateCommentary('Cracking shot! Aarav Patel drives Meet Pandya for 4 on 4.3.', fourBall, ROSTER)
    ).toEqual({ ok: true });

    expect(validateCommentary('  leading space  ', fourBall, ROSTER).ok).toBe(false);
    expect(validateCommentary('Line 1\nLine 2', fourBall, ROSTER).ok).toBe(false);
    expect(validateCommentary('Short', fourBall, ROSTER).ok).toBe(false);
    expect(validateCommentary('A'.repeat(161), fourBall, ROSTER).ok).toBe(false);
    expect(validateCommentary('Aarav Patel hits 4 to take score to 49!', fourBall, ROSTER)).toEqual({
      ok: false,
      reason: 'invented_number:49'
    });
    expect(
      validateCommentary('Aarav Patel hits five runs cleanly off Meet Pandya.', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'invented_number_word:five' });
    expect(
      validateCommentary('Ishaan Modi watches Aarav Patel hit FOUR off Meet Pandya.', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'uninvolved_player:Ishaan Modi' });
    expect(
      validateCommentary('Rana applauds as Aarav Patel hits FOUR off Meet Pandya.', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'uninvolved_player:rana' });
    expect(
      validateCommentary('Aarav Patel reaches his fifty with a lovely four!', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'claim_word:fifty' });
    expect(
      validateCommentary('Watch at https://example.com as Aarav Patel hits 4!', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'contains_url' });
    expect(
      validateCommentary('Meet Pandya bowls Aarav Patel on a non wicket delivery!', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'unexpected_wicket_word' });
    expect(
      validateCommentary('Meet Pandya hits the pads cleanly at 4.3.', wicketBall, ROSTER)
    ).toEqual({ ok: false, reason: 'missing_wicket_word' });
    expect(
      validateCommentary('BOWLED HIM! Aarav Patel is clean bowled by Meet Pandya.', wicketBall, ROSTER)
    ).toEqual({ ok: true });
  });
});

describe('commentary/WarmMatchTracker', () => {
  it('marks matches warm from live WebSockets or recent HTTP reads within TTL', () => {
    let clock = 1_000_000;
    const tracker = new WarmMatchTracker(120, () => clock);

    expect(tracker.isWarm('demo')).toBe(false);

    tracker.markHttpRead('demo');
    expect(tracker.isWarm('demo')).toBe(true);

    clock += 119_000;
    expect(tracker.isWarm('demo')).toBe(true);

    clock += 2_000;
    expect(tracker.isWarm('demo')).toBe(false);

    tracker.setRoomCount('demo', 2);
    expect(tracker.isWarm('demo')).toBe(true);

    tracker.setRoomCount('demo', 0);
    expect(tracker.isWarm('demo')).toBe(false);
  });
});
