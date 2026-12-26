/**
 * Pure unit tests for Commentary v2: categories, templates, phrasebook validator, repetition guard, and committed bank.
 * Loads bank.generated.json and asserts every committed line across all 19 categories passes validateBankLine.
 */
import { describe, expect, it } from 'vitest';
import {
  BANK_CATEGORIES,
  bankCommentary,
  fillBankPlaceholders,
  loadCommentaryBank
} from '../src/commentary/bank';
import { checkRenderedEndGrammar, validateBankLine } from '../src/commentary/bankValidate';
import { ballToBankCategory } from '../src/commentary/categories';
import { firstThreeWordsKey } from '../src/commentary/service';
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

describe('commentary/categories & bankValidate & repetition', () => {
  it('maps every ball outcome to the expected bank category', () => {
    expect(ballToBankCategory(makeBall({ runsBat: 0 }))).toBe('dot');
    expect(ballToBankCategory(makeBall({ runsBat: 1 }))).toBe('single');
    expect(ballToBankCategory(makeBall({ runsBat: 2 }))).toBe('two');
    expect(ballToBankCategory(makeBall({ runsBat: 3 }))).toBe('three');
    expect(ballToBankCategory(makeBall({ runsBat: 4 }))).toBe('four');
    expect(ballToBankCategory(makeBall({ runsBat: 6 }))).toBe('six');
    expect(ballToBankCategory(makeBall({ runsBat: 5 }))).toBeNull();
    expect(ballToBankCategory(makeBall({ extraType: 'wide', extraRuns: 1 }))).toBe('wide');
    expect(ballToBankCategory(makeBall({ extraType: 'wide', extraRuns: 2 }))).toBe('wide_runs');
    expect(ballToBankCategory(makeBall({ extraType: 'noball', extraRuns: 1 }))).toBe('noball');
    expect(ballToBankCategory(makeBall({ extraType: 'noball', runsBat: 4, extraRuns: 1 }))).toBe(
      'noball_runs'
    );
    expect(ballToBankCategory(makeBall({ extraType: 'bye', extraRuns: 2 }))).toBe('bye');
    expect(ballToBankCategory(makeBall({ extraType: 'legbye', extraRuns: 1 }))).toBe('legbye');
    expect(ballToBankCategory(makeBall({ wicket: true, wicketKind: 'bowled' }))).toBe(
      'wicket_bowled'
    );
    expect(ballToBankCategory(makeBall({ wicket: true, wicketKind: 'caught' }))).toBe(
      'wicket_caught'
    );
    expect(ballToBankCategory(makeBall({ wicket: true, wicketKind: 'lbw' }))).toBe('wicket_lbw');
    expect(ballToBankCategory(makeBall({ wicket: true, wicketKind: 'runout' }))).toBe(
      'wicket_runout'
    );
    expect(ballToBankCategory(makeBall({ wicket: true, wicketKind: 'stumped' }))).toBe(
      'wicket_stumped'
    );
    expect(
      ballToBankCategory(makeBall({ extraType: 'noball', wicket: true, wicketKind: 'runout' }))
    ).toBe('wicket_runout_noball');
    expect(
      ballToBankCategory(makeBall({ extraType: 'wide', wicket: true, wicketKind: 'stumped' }))
    ).toBe('wicket_stumped_wide');
  });

  it('enforces validateBankLine rules strictly across placeholders, banned details, exceptions, duplicates, and deny list', () => {
    expect(
      validateBankLine('{batter} punches a crisp four to the boundary off {bowler} on {over}.', 'four')
    ).toEqual({ ok: true });
    expect(
      validateBankLine('Timber! {bowler} bowls {dismissed} right on the stumps!', 'wicket_bowled')
    ).toEqual({ ok: true });

    // Category exceptions for BANNED_DETAIL terms
    expect(validateBankLine('{batter} launches {bowler} high into the stands for six!', 'six').ok).toBe(true);
    expect(validateBankLine('{batter} smacks {bowler} into the stands for runs!', 'two').ok).toBe(false);
    expect(validateBankLine('Past the keeper steals {batter} a bye off {bowler} cleanly.', 'bye').ok).toBe(true);
    expect(validateBankLine('Past the keeper steals {batter} a legbye off {bowler}.', 'legbye').ok).toBe(false);
    expect(validateBankLine('The umpire signals wide as {bowler} strays past {batter}.', 'wide').ok).toBe(true);
    expect(validateBankLine('The umpire watches {bowler} deceive {batter} tightly.', 'dot').ok).toBe(false);
    expect(validateBankLine('{batter} cracks {bowler} through mid-wicket for four!', 'four').ok).toBe(false);

    // Extended BANNED_DETAIL_TERMS & "stumped by" / "caught by" / "run out by" / "bowled by" patterns
    expect(validateBankLine('{batter} sweeps {bowler} away for runs!', 'two').ok).toBe(false);
    expect(validateBankLine('{batter} beats the gloves off {bowler} for a bye.', 'bye').ok).toBe(false);
    expect(validateBankLine('{dismissed} loses his wicket off {bowler}!', 'wicket_bowled').ok).toBe(false);
    expect(validateBankLine('{dismissed} is stumped by {bowler} cleanly.', 'wicket_stumped').ok).toBe(false);
    expect(validateBankLine('{dismissed} is caught by {bowler} sharply.', 'wicket_caught').ok).toBe(false);
    expect(validateBankLine('{dismissed} is run out by {bowler} quickly.', 'wicket_runout').ok).toBe(false);
    expect(validateBankLine('Timber! {dismissed} is bowled by {bowler}!', 'wicket_bowled').ok).toBe(true);
    expect(validateBankLine('{dismissed} is bowled by a beauty from {bowler}!', 'wicket_bowled').ok).toBe(false);
    expect(validateBankLine('{dismissed} is bowled by {bowler} today!', 'wicket_caught').ok).toBe(false);

    // validateCommentary enforces the exact same detail & "by" pattern bans on live LLM text
    expect(
      validateCommentary('Aarav Patel sweeps Meet Pandya cleanly on 4.3!', makeBall({ runsBat: 4 }), ROSTER).ok
    ).toBe(false);
    expect(
      validateCommentary(
        'WICKET! Aarav Patel is stumped by Meet Pandya on 4.3!',
        makeBall({ wicket: true, wicketKind: 'stumped', playerOut: 'Aarav Patel' }),
        ROSTER
      ).ok
    ).toBe(false);
    expect(
      validateCommentary(
        'WICKET! Aarav Patel is bowled by Meet Pandya on 4.3!',
        makeBall({ wicket: true, wicketKind: 'bowled', playerOut: 'Aarav Patel' }),
        ROSTER
      )
    ).toEqual({ ok: true });

    // {out} rejected, {batter} disallowed on wickets, duplicate placeholder rejected, missing actor/dismissed rejected
    expect(validateBankLine('{out} watches {bowler} bowl a tight line.', 'dot').ok).toBe(false);
    expect(validateBankLine('Timber! {batter} is bowled cleanly by {bowler}!', 'wicket_bowled').ok).toBe(false);
    expect(validateBankLine('{batter} drives {batter} cleanly off {bowler}.', 'single').ok).toBe(false);
    expect(validateBankLine('Timber! {bowler} knocks down middle stump for a wicket.', 'wicket_bowled').ok).toBe(false);
    expect(validateBankLine('Tight line delivered cleanly at {over} right now.', 'dot').ok).toBe(
      false
    );
    expect(validateBankLine('{batter} hits 4 off {bowler} cleanly.', 'four').ok).toBe(false);
    expect(validateBankLine('{batter} takes four off {bowler} cleanly.', 'single').ok).toBe(false);
    expect(validateBankLine('{batter} drives {bowler} like Kohli on {over}.', 'four').ok).toBe(
      false
    );
    expect(validateBankLine('{batter} drives {bowler} through Mumbai.', 'four').ok).toBe(false);
    expect(validateBankLine('{batter} brings up a fifty off {bowler}.', 'four').ok).toBe(false);
    expect(validateBankLine('{batter} hits {foo} cleanly off {bowler}.', 'four').ok).toBe(false);
    expect(
      validateBankLine('{dismissed} goes for a clean swing off {bowler} today.', 'wicket_caught').ok
    ).toBe(false);
    expect(validateBankLine('Mix-up in the middle and {dismissed}', 'wicket_runout').ok).toBe(false);
  });

  it('picks non-repeating bank variants and fills placeholders without leaking braces', () => {
    const fakeBank = {
      version: 1,
      generatedAt: '2026-12-26T00:00:00Z',
      model: 'test',
      categories: {
        dot: Array.from({ length: 12 }, (_, i) => {
          const letters = 'abcdefghijkl'[i];
          return `Tight spell variant ${letters} from {bowler} keeps {batter} quiet on {over}.`;
        })
      }
    };

    const pickedIndices: number[] = [];
    for (let seq = 1; seq <= 8; seq++) {
      const hit = bankCommentary(makeBall({ seq, runsBat: 0 }), ROSTER, pickedIndices, fakeBank);
      expect(hit).not.toBeNull();
      expect(pickedIndices).not.toContain(hit!.index);
      expect(hit!.text).not.toMatch(/[{}]/);
      expect(hit!.text).toContain('Aarav Patel');
      pickedIndices.push(hit!.index);
    }

    expect(firstThreeWordsKey('Thread the covers! Aarav drives.')).toBe('thread the covers');
  });

  it('validates every line of bank.generated.json and verifies safe rendering with fake names', () => {
    const bank = loadCommentaryBank(true);
    expect(bank).not.toBeNull();

    for (const cat of BANK_CATEGORIES) {
      const lines = bank!.categories[cat];
      expect(Array.isArray(lines), `Missing category ${cat}`).toBe(true);
      expect(lines!.length, `Category ${cat} below 12 lines`).toBeGreaterThanOrEqual(12);

      const seen = new Set<string>();
      const sampleBall = makeBall({
        bowler: 'Moe Beta',
        batter: 'Zed Alpha',
        wicket: cat.startsWith('wicket_'),
        wicketKind: cat.startsWith('wicket_') ? 'bowled' : null,
        playerOut: cat.startsWith('wicket_') ? 'Zed Alpha' : null,
        runsBat: cat === 'four' ? 4 : cat === 'six' ? 6 : 1,
        extraType: cat.startsWith('wide') || cat === 'wicket_stumped_wide'
          ? 'wide'
          : cat.startsWith('noball') || cat === 'wicket_runout_noball'
            ? 'noball'
            : null,
        extraRuns: cat.startsWith('wide') || cat.startsWith('noball') ? 1 : 0
      });

      for (const line of lines!) {
        expect(validateBankLine(line, cat), `${cat}: ${line}`).toEqual({ ok: true });
        const key = line.toLowerCase();
        expect(seen.has(key), `Duplicate in ${cat}: ${line}`).toBe(false);
        seen.add(key);

        const rendered = fillBankPlaceholders(line, sampleBall);
        expect(rendered, `Leftover braces in ${cat}: ${rendered}`).not.toMatch(/[{}]/);
        expect(rendered.split('Zed Alpha').length - 1, `Duplicate actor in ${cat}: ${rendered}`).toBeLessThanOrEqual(1);
        expect(rendered.split('Moe Beta').length - 1, `Duplicate bowler in ${cat}: ${rendered}`).toBeLessThanOrEqual(1);
        expect(
          checkRenderedEndGrammar(rendered, ['Zed Alpha', 'Moe Beta']),
          `Awkward trailing name in ${cat}: ${rendered}`
        ).toBe(true);
      }
    }
  });
});

describe('commentary/validateCommentary', () => {
  const fourBall = makeBall({ runsBat: 4, totalRuns: 4 });
  const wicketBall = makeBall({ wicket: true, wicketKind: 'bowled', playerOut: 'Aarav Patel' });

  it('accepts grounded commentary lines and rejects invalid format, numbers, players, claims, URLs, or wicket mismatches', () => {
    expect(
      validateCommentary('Cracking shot! Aarav Patel smashes Meet Pandya for 4 on 4.3.', fourBall, ROSTER)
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
      validateCommentary('Aarav Patel hits four through the covers off Meet Pandya!', fourBall, ROSTER)
    ).toEqual({ ok: false, reason: 'banned_detail:covers' });
    expect(
      validateCommentary('Aarav Patel clears the boundary with a massive hit!', fourBall, ROSTER)
    ).toEqual({ ok: true });
    expect(
      validateCommentary('BOWLED! Aarav Patel is clean bowled by Meet Pandya.', wicketBall, ROSTER)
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
