/**
 * Pure validator for AI-written commentary phrasebook templates and shared grounding word lists.
 * Enforces {dismissed}/{batter}/{bowler}/{over} rules, uniqueness, BANNED_DETAIL exclusions, and grammar.
 */
import { BankCategory } from './categories';
import { FAMOUS_CRICKET_DENY_NAMES } from './denylist';

export type BankValidationResult = { ok: true } | { ok: false; reason: string };

const BASE_PLACEHOLDERS = new Set(['batter', 'bowler', 'over']);
const WICKET_PLACEHOLDERS = new Set(['dismissed', 'bowler', 'over']);

export const BANNED_CLAIM_PHRASES: readonly string[] = [
  'century',
  'centuries',
  'fifty',
  'fifties',
  'half-century',
  'half century',
  'hundred',
  'record',
  'career',
  'average',
  'so far',
  'tally',
  'total',
  'target',
  'need',
  'needs',
  'needed',
  'required',
  'equation',
  'milestone',
  'partnership',
  'win',
  'won',
  'lose',
  'lost',
  'series',
  'tournament',
  'world cup'
];

export const BANNED_DETAIL_TERMS: readonly string[] = [
  'cover',
  'covers',
  'point',
  'midwicket',
  'mid-wicket',
  'mid off',
  'mid on',
  'square leg',
  'fine leg',
  'third man',
  'long on',
  'long off',
  'deep',
  'slip',
  'slips',
  'gully',
  'silly',
  'yorker',
  'bouncer',
  'googly',
  'doosra',
  'spin',
  'spinner',
  'pace',
  'swing',
  'seam',
  'full toss',
  'free hit',
  'crowd',
  'stadium',
  'pitch',
  'weather',
  'rain',
  'floodlights',
  'rope',
  'ropes',
  'boundary',
  'stands',
  'keeper',
  'gloves',
  'umpire',
  'signals',
  'leg side',
  'off side',
  'outside off',
  'outside the',
  'tramlines',
  'down the ground',
  'straight down',
  'edge',
  'edges',
  'edged',
  'flight',
  'flighted',
  'throw',
  'thrown',
  'direct hit',
  'siren',
  'outfield',
  'gate',
  'plays and misses',
  'defends',
  'defended',
  'straight bat',
  'nudges',
  'nudged',
  'pushes',
  'pushed',
  'taps',
  'tapped',
  'drives',
  'driven',
  'sweeps',
  'swept',
  'cuts',
  'pulled',
  'hooked',
  'lofts',
  'lofted',
  'slog',
  'gathered',
  'his',
  'her',
  'he',
  'she',
  'him',
  'hers'
];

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

export function containsUrl(text: string): boolean {
  return /https?:\/\/|www\./i.test(text);
}

const CLAIM_RE = new RegExp(
  `\\b(?:${BANNED_CLAIM_PHRASES.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
);

const WICKET_RE = new RegExp(
  `\\b(?:${WICKET_WORDS.map((p) => escapeRegex(p).replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i'
);

const BANNED_DETAIL_ENTRIES = BANNED_DETAIL_TERMS.map((raw) => {
  const normalized = raw.replace(/-/g, ' ').toLowerCase();
  const regex = new RegExp(`\\b${escapeRegex(normalized).replace(/\s+/g, '\\s+')}\\b`, 'i');
  return { raw, normalized, regex };
});

function isDetailAllowedForCategory(term: string, category: BankCategory | null): boolean {
  if (!category) return false;
  if (term === 'boundary' || term === 'stands') {
    return category === 'four' || category === 'six';
  }
  if (term === 'keeper') {
    return category === 'bye';
  }
  if (term === 'umpire' || term === 'signals') {
    return (
      category === 'wide' ||
      category === 'wide_runs' ||
      category === 'noball' ||
      category === 'noball_runs'
    );
  }
  return false;
}

const DISALLOWED_BY_RE = /\b(?:stumped|caught|run[\s-]+out)\s+by\b/i;
const BOWLED_BY_RE = /\bbowled\s+by\b/i;

export function findDisallowedByPhrase(
  text: string,
  options: { isBowledCategory: boolean; allowedBowler?: string; requirePlaceholder?: boolean }
): string | null {
  const hit = DISALLOWED_BY_RE.exec(text);
  if (hit) {
    return hit[0].toLowerCase();
  }
  const bowledGlobal = new RegExp(BOWLED_BY_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = bowledGlobal.exec(text)) !== null) {
    if (!options.isBowledCategory) {
      return 'bowled by (wrong category)';
    }
    const after = text.slice(m.index + m[0].length);
    if (options.requirePlaceholder) {
      if (!/^\s+\{bowler\}(?=$|[\s.,!?;:])/i.test(after)) {
        return 'bowled by (must be {bowler})';
      }
    } else if (options.allowedBowler) {
      const bowlerEsc = escapeRegex(options.allowedBowler.trim()).replace(/\s+/g, '\\s+');
      const okRe = new RegExp(`^\\s+${bowlerEsc}(?=$|[\\s.,!?;:])`, 'i');
      if (!okRe.test(after)) {
        return 'bowled by (must be bowler)';
      }
    } else {
      return 'bowled by';
    }
  }
  return null;
}

export function findBannedDetail(text: string, category: BankCategory | null): string | null {
  const normalizedText = text.replace(/-/g, ' ');
  for (const entry of BANNED_DETAIL_ENTRIES) {
    if (isDetailAllowedForCategory(entry.raw, category)) continue;
    if (entry.regex.test(normalizedText)) {
      return entry.raw;
    }
  }
  return null;
}

const EMOJI_RE = /\p{Extended_Pictographic}/gu;

export function checkRenderedEndGrammar(rendered: string, actorNames: readonly string[]): boolean {
  if (actorNames.length === 0) return true;
  const alts = actorNames.map((n) => escapeRegex(n)).join('|');
  const badEndRe = new RegExp(`(?:\\band|\\brun|\\bshort)\\s+(?:${alts})[.!?]*$`, 'i');
  return !badEndRe.test(rendered.trim());
}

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

  const isWicket = category.startsWith('wicket_');
  const allowedSet = isWicket ? WICKET_PLACEHOLDERS : BASE_PLACEHOLDERS;

  // Validate balanced placeholders cleanly and ensure only allowed names exist.
  const withoutAnyAllowed = isWicket
    ? line.replace(/\{(dismissed|bowler|over)\}/g, '')
    : line.replace(/\{(batter|bowler|over)\}/g, '');
  if (/[{}]/.test(withoutAnyAllowed)) {
    return { ok: false, reason: 'invalid_or_disallowed_placeholder' };
  }

  const placeholders = Array.from(line.matchAll(/\{([a-z]+)\}/g)).map((m) => m[1]);
  const counts = new Map<string, number>();
  for (const ph of placeholders) {
    if (!allowedSet.has(ph)) {
      return { ok: false, reason: `disallowed_placeholder:${ph}` };
    }
    const next = (counts.get(ph) ?? 0) + 1;
    if (next > 1) {
      return { ok: false, reason: `duplicate_placeholder:${ph}` };
    }
    counts.set(ph, next);
  }

  if (!placeholders.some((p) => p === 'batter' || p === 'bowler' || p === 'dismissed')) {
    return { ok: false, reason: 'missing_actor_placeholder' };
  }
  if (isWicket && !placeholders.includes('dismissed')) {
    return { ok: false, reason: 'missing_dismissed_placeholder' };
  }

  if (/(?:\band|\brun|\bshort)\s+\{(?:batter|bowler|dismissed)\}[.!?]*$/i.test(line)) {
    return { ok: false, reason: 'bad_end_grammar' };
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

  const detailHit = findBannedDetail(line, category);
  if (detailHit) {
    return { ok: false, reason: `banned_detail:${detailHit}` };
  }

  const byHit = findDisallowedByPhrase(line, {
    isBowledCategory: category === 'wicket_bowled',
    requirePlaceholder: true
  });
  if (byHit) {
    return { ok: false, reason: `banned_by_phrase:${byHit}` };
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
