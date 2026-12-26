/**
 * Pure validator for AI-written commentary phrasebook templates.
 * Enforces allowed placeholders, length/word bounds, claim/number/casing guards, and cricketer deny list.
 */
import { BankCategory } from './categories';
import { FAMOUS_CRICKET_DENY_NAMES } from './denylist';
import { BANNED_CLAIM_PHRASES, containsUrl } from './validate';

export type BankValidationResult = { ok: true } | { ok: false; reason: string };

const BASE_PLACEHOLDERS = new Set(['batter', 'bowler', 'over']);
const WICKET_PLACEHOLDERS = new Set(['batter', 'bowler', 'over', 'out']);

const NUMBER_WORD_LIST = [
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten'
] as const;

const ALLOWED_CATEGORY_NUMBER_WORD: Partial<Record<BankCategory, string>> = {
  two: 'two',
  three: 'three',
  four: 'four',
  six: 'six'
};

const WICKET_WORDS = [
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
] as const;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CLAIM_RE = new RegExp(
  `\\b(?:${BANNED_CLAIM_PHRASES.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
);

const WICKET_RE = new RegExp(
  `\\b(?:${WICKET_WORDS.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
);

const EMOJI_RE = /\p{Extended_Pictographic}/gu;

export function validateBankLine(line: string, category: BankCategory): BankValidationResult {
  if (typeof line !== 'string' || line.length === 0 || line !== line.trim()) {
    return { ok: false, reason: 'not_trimmed' };
  }
  if (/[\r\n]/.test(line)) {
    return { ok: false, reason: 'multiline' };
  }
  if (line.includes('#')) {
    return { ok: false, reason: 'hashtag' };
  }
  if (containsUrl(line)) {
    return { ok: false, reason: 'contains_url' };
  }
  if (/\d/.test(line)) {
    return { ok: false, reason: 'contains_digit' };
  }

  const emojis = line.match(EMOJI_RE) ?? [];
  if (emojis.length > 1) {
    return { ok: false, reason: 'too_many_emojis' };
  }

  // Validate balanced placeholders cleanly.
  const withoutValidPlaceholders = line.replace(/\{(batter|bowler|over|out)\}/g, '');
  if (/[{}]/.test(withoutValidPlaceholders)) {
    return { ok: false, reason: 'invalid_or_unbalanced_placeholder' };
  }

  const placeholders = Array.from(line.matchAll(/\{([a-z]+)\}/g)).map((m) => m[1]);
  const isWicket = category.startsWith('wicket_');
  const allowedSet = isWicket ? WICKET_PLACEHOLDERS : BASE_PLACEHOLDERS;

  for (const ph of placeholders) {
    if (!allowedSet.has(ph)) {
      return { ok: false, reason: `disallowed_placeholder:${ph}` };
    }
  }

  if (!placeholders.some((p) => p === 'batter' || p === 'bowler' || p === 'out')) {
    return { ok: false, reason: 'missing_actor_placeholder' };
  }
  if (isWicket && !placeholders.some((p) => p === 'out' || p === 'batter')) {
    return { ok: false, reason: 'missing_wicket_batter_or_out' };
  }

  // Word count (strip emojis/punctuation, count words including placeholder tokens).
  const wordMatches = line.replace(EMOJI_RE, '').trim().split(/\s+/).filter(Boolean);
  if (wordMatches.length < 4 || wordMatches.length > 18) {
    return { ok: false, reason: 'word_count_out_of_range' };
  }

  const claimHit = CLAIM_RE.exec(line);
  if (claimHit) {
    return { ok: false, reason: `claim_word:${claimHit[0].toLowerCase()}` };
  }

  const allowedWord = ALLOWED_CATEGORY_NUMBER_WORD[category];
  for (const nw of NUMBER_WORD_LIST) {
    if (nw === allowedWord) continue;
    if (new RegExp(`\\b${nw}\\b`, 'i').test(line)) {
      return { ok: false, reason: `disallowed_number_word:${nw}` };
    }
  }

  const hasWicketWord = WICKET_RE.test(line);
  if (isWicket && !hasWicketWord) {
    return { ok: false, reason: 'missing_wicket_word' };
  }
  if (!isWicket && hasWicketWord) {
    return { ok: false, reason: 'unexpected_wicket_word' };
  }

  for (const deny of FAMOUS_CRICKET_DENY_NAMES) {
    const re = new RegExp(`\\b${escapeRegex(deny).replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (re.test(line)) {
      return { ok: false, reason: `deny_name:${deny}` };
    }
  }

  // Reject any mid-sentence capitalized word other than placeholders or sentence-start words.
  const sentences = line
    .replace(EMOJI_RE, '')
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    const tokens = sentence.split(/\s+/).filter(Boolean);
    for (let i = 1; i < tokens.length; i++) {
      const cleaned = tokens[i].replace(/^["'(]+|["'),;:]+$/g, '');
      if (!cleaned || /^\{[a-z]+\}(?:'s|’s)?$/.test(cleaned)) continue;
      if (/^[A-Z]/.test(cleaned)) {
        return { ok: false, reason: `mid_sentence_capital:${cleaned}` };
      }
    }
  }

  return { ok: true };
}
