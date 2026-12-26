/**
 * Pure validator guarding every LLM-generated commentary line before storage or broadcast.
 * Rejects invented numbers, uninvolved roster players, claim/detail words, URLs, or wrong wicket wording.
 */
import { BallDto } from '../domain/types';
import {
  BANNED_CLAIM_PHRASES,
  containsUrl,
  findBannedDetail,
  findDisallowedByPhrase
} from './bankValidate';
import { ballToBankCategory } from './categories';

export { BANNED_CLAIM_PHRASES, containsUrl };

export type CommentaryValidation = { ok: true } | { ok: false; reason: string };

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10
};

const WICKET_WORDS: readonly string[] = [
  'out',
  'wicket',
  'wickets',
  'bowled',
  'caught',
  'lbw',
  'stumped',
  'run out',
  'run-out',
  'gone',
  'dismissed',
  'departs',
  'walks'
];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPhraseRegex(phrases: readonly string[]): RegExp {
  const alts = phrases.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|');
  return new RegExp(`\\b(?:${alts})\\b`, 'i');
}

const CLAIM_REGEX = buildPhraseRegex(BANNED_CLAIM_PHRASES);
const WICKET_REGEX = buildPhraseRegex(WICKET_WORDS);
const NUMBER_WORD_REGEX = buildPhraseRegex(Object.keys(NUMBER_WORDS));

export function findDisallowedRosterName(
  text: string,
  allowedNames: ReadonlySet<string>,
  allRosterNames: readonly string[]
): string | null {
  const normalizedAllowed = new Set(Array.from(allowedNames).map((n) => n.trim().toLowerCase()));
  const allowedTokens = new Set<string>();
  for (const name of normalizedAllowed) {
    for (const part of name.split(/\s+/)) {
      if (part) allowedTokens.add(part);
    }
  }

  const firstCounts = new Map<string, number>();
  const lastCounts = new Map<string, number>();
  for (const full of allRosterNames) {
    const parts = full.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (parts.length > 0) {
      firstCounts.set(parts[0], (firstCounts.get(parts[0]) ?? 0) + 1);
      const last = parts[parts.length - 1];
      lastCounts.set(last, (lastCounts.get(last) ?? 0) + 1);
    }
  }

  for (const full of allRosterNames) {
    const cleanFull = full.trim().toLowerCase();
    if (!cleanFull || normalizedAllowed.has(cleanFull)) continue;

    const fullRe = new RegExp(`\\b${escapeRegex(cleanFull).replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (fullRe.test(text)) {
      return full;
    }

    const parts = cleanFull.split(/\s+/).filter(Boolean);
    if (parts.length >= 1) {
      const first = parts[0];
      if ((firstCounts.get(first) ?? 0) === 1 && !allowedTokens.has(first)) {
        if (new RegExp(`\\b${escapeRegex(first)}\\b`, 'i').test(text)) {
          return first;
        }
      }
    }
    if (parts.length >= 2) {
      const last = parts[parts.length - 1];
      if ((lastCounts.get(last) ?? 0) === 1 && !allowedTokens.has(last)) {
        if (new RegExp(`\\b${escapeRegex(last)}\\b`, 'i').test(text)) {
          return last;
        }
      }
    }
  }

  return null;
}

export function validateCommentary(
  text: string,
  ball: BallDto,
  allRosterNames: readonly string[]
): CommentaryValidation {
  if (typeof text !== 'string' || text.length === 0 || text !== text.trim()) {
    return { ok: false, reason: 'not_trimmed' };
  }
  if (/[\r\n]/.test(text)) {
    return { ok: false, reason: 'multiline' };
  }
  const len = [...text].length;
  if (len < 8 || len > 160) {
    return { ok: false, reason: 'length_out_of_range' };
  }
  if (containsUrl(text)) {
    return { ok: false, reason: 'contains_url' };
  }

  const allowedDigits = new Set<string>([
    String(ball.runsBat),
    String(ball.extraRuns),
    String(ball.totalRuns),
    String(ball.over),
    String(ball.delivery)
  ]);

  const digitMatches = text.match(/\d+/g) ?? [];
  for (const digits of digitMatches) {
    if (!allowedDigits.has(digits)) {
      return { ok: false, reason: `invented_number:${digits}` };
    }
  }

  const allowedRunNumbers = new Set<number>([ball.runsBat, ball.extraRuns, ball.totalRuns]);
  const numWordGlobal = new RegExp(NUMBER_WORD_REGEX.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = numWordGlobal.exec(text)) !== null) {
    const word = match[0].toLowerCase();
    const val = NUMBER_WORDS[word];
    if (val !== undefined && !allowedRunNumbers.has(val)) {
      return { ok: false, reason: `invented_number_word:${word}` };
    }
  }

  const allowedPlayers = new Set<string>([ball.batter, ball.nonStriker, ball.bowler]);
  if (ball.playerOut) {
    allowedPlayers.add(ball.playerOut);
  }
  const badName = findDisallowedRosterName(text, allowedPlayers, allRosterNames);
  if (badName) {
    return { ok: false, reason: `uninvolved_player:${badName}` };
  }

  const claimMatch = CLAIM_REGEX.exec(text);
  if (claimMatch) {
    return { ok: false, reason: `claim_word:${claimMatch[0].toLowerCase()}` };
  }

  const category = ballToBankCategory(ball);
  const detailHit = findBannedDetail(text, category);
  if (detailHit) {
    return { ok: false, reason: `banned_detail:${detailHit}` };
  }

  const byHit = findDisallowedByPhrase(text, {
    isBowledCategory: ball.wicket && ball.wicketKind === 'bowled',
    allowedBowler: ball.bowler,
    requirePlaceholder: false
  });
  if (byHit) {
    return { ok: false, reason: `banned_by_phrase:${byHit}` };
  }

  const hasWicketWord = WICKET_REGEX.test(text);
  if (ball.wicket && !hasWicketWord) {
    return { ok: false, reason: 'missing_wicket_word' };
  }
  if (!ball.wicket && hasWicketWord) {
    return { ok: false, reason: 'unexpected_wicket_word' };
  }

  return { ok: true };
}
