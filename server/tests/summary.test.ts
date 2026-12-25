/**
 * Pure unit tests for innings summary facts, highlight selection (pickThree), and validation.
 * Runs offline without database or external LLM calls.
 */
import { describe, expect, it } from 'vitest';
import { scoreInnings } from '../src/domain/score';
import { BallInput } from '../src/domain/types';
import { getSquad } from '../src/sim/squads';
import { computeInningsFacts } from '../src/summary/facts';
import { buildHighlightCandidates, pickThree, templateHeadline } from '../src/summary/highlights';
import { validateSummary } from '../src/summary/validate';

const ROSTER = [
  ...getSquad('Kalol Kings').players.map((p) => p.name),
  ...getSquad('Surat Strikers').players.map((p) => p.name)
];

function makeSixDotBall(over: number, delivery: number, runsBat = 0): BallInput {
  return {
    innings: 1,
    over,
    delivery,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat,
    extraType: null,
    extraRuns: 0,
    wicket: false,
    wicketKind: null,
    playerOut: null
  };
}

describe('summary/facts & pickThree & validateSummary', () => {
  it('always picks exactly 3 distinct-kind highlights even for minimal innings', () => {
    const balls: BallInput[] = [
      makeSixDotBall(1, 1, 0),
      makeSixDotBall(1, 2, 0),
      makeSixDotBall(1, 3, 0),
      makeSixDotBall(1, 4, 0),
      makeSixDotBall(1, 5, 0),
      makeSixDotBall(1, 6, 0)
    ];
    const score = scoreInnings(balls, 1, 1);
    const facts = computeInningsFacts(score, 'Kalol Kings', 1, 1, balls);
    const candidates = buildHighlightCandidates(facts);
    const picked = pickThree(candidates);

    expect(picked).toHaveLength(3);
    expect(new Set(picked.map((p) => p.kind)).size).toBe(3);

    const headline = templateHeadline(facts);
    const highlights = picked.map((p) => p.text);
    const valid = validateSummary(
      { headline, highlights },
      facts,
      ROSTER,
      `${headline} ${highlights.join(' ')}`
    );
    expect(valid).toEqual({ ok: true });
  });

  it('rejects invented numbers, unknown roster players, and wrong highlight count in validateSummary', () => {
    const balls: BallInput[] = [
      makeSixDotBall(1, 1, 4),
      makeSixDotBall(1, 2, 6),
      makeSixDotBall(1, 3, 1),
      makeSixDotBall(1, 4, 0),
      makeSixDotBall(1, 5, 0),
      {
        ...makeSixDotBall(1, 6, 0),
        wicket: true,
        wicketKind: 'bowled',
        playerOut: 'Aarav Patel'
      }
    ];
    const score = scoreInnings(balls, 1, 1);
    const facts = computeInningsFacts(score, 'Kalol Kings', 1, 1, balls);
    const headline = templateHeadline(facts);
    const highlights = pickThree(buildHighlightCandidates(facts)).map((p) => p.text);
    const baseline = `${headline} ${highlights.join(' ')}`;

    expect(validateSummary({ headline, highlights: highlights.slice(0, 2) }, facts, ROSTER, baseline)).toEqual({
      ok: false,
      reason: 'highlights_count'
    });

    expect(
      validateSummary(
        {
          headline: 'Kalol Kings hit 99/1 in 1.0 overs',
          highlights
        },
        facts,
        ROSTER,
        baseline
      )
    ).toEqual({ ok: false, reason: 'invented_number:99' });

    expect(
      validateSummary(
        {
          headline,
          highlights: [
            'Ishaan Modi smashed 11 off 6 balls.',
            highlights[1],
            highlights[2]
          ]
        },
        facts,
        ROSTER,
        baseline
      )
    ).toEqual({ ok: false, reason: 'disallowed_name:Ishaan Modi' });
  });
});
