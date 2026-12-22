/**
 * Multi-view text normalizer for Latin/Hinglish, Devanagari, and Gujarati chat moderation.
 * Handles Unicode NFKC/NFC, zero-width/variation-selector stripping, nuktas, leetspeak, and consonant skeletons.
 */
const ZERO_WIDTH_AND_CONTROL_RE =
  /[\u200B-\u200D\uFE00-\uFE0F\uFEFF\u00AD\u0000-\u001F\u007F-\u009F]/g;

const DEVANAGARI_NUKTA_RE = /\u093C/g;
const NON_LATIN_LETTER_RE = /\p{L}/gu;
const LATIN_LETTER_RE = /\p{Script=Latin}/u;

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
  skeletonTokens: string[];
  devanagariTokenSets: string[][];
  devanagariPhrases: string[];
  gujaratiTokens: string[];
}

export function stripControlAndZeroWidth(input: string): string {
  return input.replace(ZERO_WIDTH_AND_CONTROL_RE, '');
}

export function hasNonLatinLetters(input: string): boolean {
  const letters = input.match(NON_LATIN_LETTER_RE);
  if (!letters) return false;
  return letters.some((ch) => !LATIN_LETTER_RE.test(ch));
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

function extractLatinTokens(text: string): string[] {
  return text
    .split(/[^a-z0-9@]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

// Joins consecutive single-letter Latin tokens ("f u c k" -> "fuck") and strips intra-word separators.
function buildLatinSeparatorTokens(text: string): string[] {
  const deSep = text.replace(/([a-z0-9])[._*\-]+(?=[a-z0-9])/g, '$1');
  const rawTokens = extractLatinTokens(deSep);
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

// Consonant skeleton (vowels dropped, doubles collapsed) for matching Hinglish spelling variants.
export function toConsonantSkeleton(token: string): string | null {
  if (!/^[a-z]+$/.test(token) || token.length < 4) return null;
  const noVowels = token.replace(/[aeiou]/g, '');
  const collapsed = noVowels.replace(/(.)\1+/g, '$1');
  return collapsed.length >= 3 ? collapsed : null;
}

function extractScriptTokens(text: string, scriptRe: RegExp): string[] {
  return text
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && scriptRe.test(t));
}

function isSingleDevanagariUnit(token: string): boolean {
  const baseLetters = token.match(/[\u0904-\u0939]/g);
  return (baseLetters ? baseLetters.length : 0) <= 1 && [...token].length <= 2;
}

function joinSingleCharRuns(tokens: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (isSingleDevanagariUnit(tokens[i])) {
      let j = i;
      while (j < tokens.length && isSingleDevanagariUnit(tokens[j])) {
        j += 1;
      }
      // Join 3+ consecutive single-akshara/matra fragments ("च ू ति या" -> "चूतिया"), keeping 2-word phrases intact.
      if (j - i >= 3 || (j - i === 2 && [...tokens[i]].length === 1 && [...tokens[i + 1]].length === 1)) {
        out.push(tokens.slice(i, j).join(''));
      } else {
        for (let k = i; k < j; k++) out.push(tokens[k]);
      }
      i = j;
    } else {
      out.push(tokens[i]);
      i += 1;
    }
  }
  return out;
}

function normalizeDevanagariViews(input: string): {
  devanagariTokenSets: string[][];
  devanagariPhrases: string[];
} {
  const stripped = stripControlAndZeroWidth(input.normalize('NFC')).replace(
    DEVANAGARI_NUKTA_RE,
    ''
  );
  // Strip intra-word punctuation separators between Devanagari characters/marks.
  const deSep = stripped.replace(
    /([\p{Script=Devanagari}\p{M}])[._*\-]+(?=[\p{Script=Devanagari}\p{M}])/gu,
    '$1'
  );

  const devCanonical = deSep.replace(/\u0901/g, '\u0902'); // chandrabindu -> anusvara
  const devNoNasal = devCanonical.replace(/\u0902/g, '');

  const devanagariTokenSets: string[][] = [];
  const devanagariPhrases: string[] = [];
  const seen = new Set<string>();

  for (const variant of [stripped, devCanonical, devNoNasal]) {
    const raw = extractScriptTokens(variant, /\p{Script=Devanagari}/u);
    const joined = joinSingleCharRuns(raw);
    for (const list of [raw, joined]) {
      const phrase = list.join(' ');
      if (phrase.length > 0 && !seen.has(phrase)) {
        seen.add(phrase);
        devanagariTokenSets.push(list);
        devanagariPhrases.push(phrase);
      }
    }
  }

  return { devanagariTokenSets, devanagariPhrases };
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
  const skeletonSet = new Set<string>();

  for (const s of viewStrings) {
    const tokens = extractLatinTokens(s);
    const sepTokens = buildLatinSeparatorTokens(s);
    for (const list of [tokens, sepTokens]) {
      const joined = list.join(' ');
      if (!seenPhrases.has(joined)) {
        seenPhrases.add(joined);
        tokenSets.push(list);
        phrases.push(joined);
      }
      for (const tok of list) {
        const sk = toConsonantSkeleton(tok);
        if (sk) skeletonSet.add(sk);
      }
    }
  }

  const { devanagariTokenSets, devanagariPhrases } = normalizeDevanagariViews(input);

  const gujaratiClean = stripControlAndZeroWidth(input.normalize('NFC')).replace(/\u0A81/g, '\u0A82');
  const gujaratiTokens = extractScriptTokens(gujaratiClean, /\p{Script=Gujarati}/u);

  const cacheKey = collapseRuns(leet, 2).replace(/\s+/g, ' ');
  return {
    cleanLower,
    cacheKey,
    tokenSets,
    phrases,
    skeletonTokens: Array.from(skeletonSet),
    devanagariTokenSets,
    devanagariPhrases,
    gujaratiTokens
  };
}
