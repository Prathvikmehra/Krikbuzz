/**
 * Multi-view text normalizer for chat moderation rules and verdict caching.
 * Applies Unicode NFKC, strips zero-width/control chars, maps leetspeak, collapses repeats, and joins spaced letters.
 */
const ZERO_WIDTH_AND_CONTROL_RE = /[\u200B-\u200D\uFEFF\u00AD\u0000-\u001F\u007F-\u009F]/g;

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i'
};

export interface NormalizedViews {
  cleanLower: string;
  cacheKey: string;
  tokenSets: string[][];
  phrases: string[];
}

export function stripControlAndZeroWidth(input: string): string {
  return input.replace(ZERO_WIDTH_AND_CONTROL_RE, '');
}

export function mapLeetspeak(input: string): string {
  let out = '';
  for (const ch of input) {
    out += LEET_MAP[ch] ?? ch;
  }
  return out;
}

function collapseRuns(input: string, maxRun: 1 | 2): string {
  if (maxRun === 1) {
    return input.replace(/(.)\1+/g, '$1');
  }
  return input.replace(/(.)\1{2,}/g, '$1$1');
}

function extractTokens(text: string): string[] {
  return text
    .split(/[^a-z0-9@]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

// Joins consecutive single-letter tokens ("f u c k" -> "fuck") and strips intra-word separators ("f.u.c.k" -> "fuck").
function buildSeparatorStrippedTokens(text: string): string[] {
  const deSep = text.replace(/([a-z0-9])[._*\-]+(?=[a-z0-9])/g, '$1');
  const rawTokens = extractTokens(deSep);
  const result: string[] = [];

  let i = 0;
  while (i < rawTokens.length) {
    if (rawTokens[i].length === 1) {
      let j = i;
      while (j < rawTokens.length && rawTokens[j].length === 1) {
        j += 1;
      }
      if (j - i >= 2) {
        result.push(rawTokens.slice(i, j).join(''));
      } else {
        result.push(rawTokens[i]);
      }
      i = j;
    } else {
      result.push(rawTokens[i]);
      i += 1;
    }
  }

  return result;
}

export function normalizeForModeration(input: string): NormalizedViews {
  const cleanLower = stripControlAndZeroWidth(input.normalize('NFKC')).toLowerCase().trim();
  const leet = mapLeetspeak(cleanLower);

  const viewStrings = [
    collapseRuns(cleanLower, 2),
    collapseRuns(cleanLower, 1),
    collapseRuns(leet, 2),
    collapseRuns(leet, 1)
  ];

  const tokenSets: string[][] = [];
  const phrases: string[] = [];
  const seenPhrases = new Set<string>();

  for (const s of viewStrings) {
    const tokens = extractTokens(s);
    const sepTokens = buildSeparatorStrippedTokens(s);
    for (const list of [tokens, sepTokens]) {
      const joined = list.join(' ');
      if (!seenPhrases.has(joined)) {
        seenPhrases.add(joined);
        tokenSets.push(list);
        phrases.push(joined);
      }
    }
  }

  const cacheKey = collapseRuns(leet, 2).replace(/\s+/g, ' ');
  return { cleanLower, cacheKey, tokenSets, phrases };
}
