/**
 * Case-insensitive, accent-stripped player name resolver with surname and edit-distance tolerance.
 * Returns either a single resolved roster player, ambiguous candidates, or none.
 */
export type PlayerResolution =
  | { status: 'match'; player: string }
  | { status: 'ambiguous'; candidates: string[] }
  | { status: 'none'; query: string };

function normalizeName(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

export function resolvePlayerName(
  rawQuery: string,
  roster: readonly string[]
): PlayerResolution {
  const q = normalizeName(rawQuery);
  if (!q) {
    return { status: 'none', query: rawQuery.trim() };
  }

  const entries = roster.map((full) => {
    const norm = normalizeName(full);
    return { full, norm, parts: norm.split(' ').filter(Boolean) };
  });

  // 1. Exact full-name match.
  const exactFull = entries.filter((e) => e.norm === q);
  if (exactFull.length === 1) {
    return { status: 'match', player: exactFull[0].full };
  }
  if (exactFull.length > 1) {
    return { status: 'ambiguous', candidates: exactFull.map((e) => e.full) };
  }

  // 2. Exact first-name or surname match (if query is a single token or matches a part).
  const exactPart = entries.filter((e) => e.parts.some((p) => p === q));
  if (exactPart.length === 1) {
    return { status: 'match', player: exactPart[0].full };
  }
  if (exactPart.length > 1) {
    return { status: 'ambiguous', candidates: exactPart.map((e) => e.full) };
  }

  // 3. Prefix match for queries >= 3 characters.
  if (q.length >= 3) {
    const prefixHits = entries.filter(
      (e) => e.norm.startsWith(q) || e.parts.some((p) => p.startsWith(q))
    );
    if (prefixHits.length === 1) {
      return { status: 'match', player: prefixHits[0].full };
    }
    if (prefixHits.length > 1) {
      return { status: 'ambiguous', candidates: prefixHits.map((e) => e.full) };
    }
  }

  // 4. Typo tolerance using bounded Levenshtein distance on full names and tokens.
  const maxDist = q.length >= 5 ? 2 : 1;
  if (q.length >= 3) {
    let bestDist = Infinity;
    let bestMatches: string[] = [];

    for (const e of entries) {
      let d = levenshtein(q, e.norm);
      for (const part of e.parts) {
        d = Math.min(d, levenshtein(q, part));
      }
      if (d <= maxDist) {
        if (d < bestDist) {
          bestDist = d;
          bestMatches = [e.full];
        } else if (d === bestDist && !bestMatches.includes(e.full)) {
          bestMatches.push(e.full);
        }
      }
    }

    if (bestMatches.length === 1) {
      return { status: 'match', player: bestMatches[0] };
    }
    if (bestMatches.length > 1) {
      return { status: 'ambiguous', candidates: bestMatches };
    }
  }

  return { status: 'none', query: rawQuery.trim() };
}

// Finds if a roster token or possessive/named reference appears inside a free-form question.
export function extractPlayerMention(
  question: string,
  roster: readonly string[]
): string | undefined {
  const normQuestion = normalizeName(question);
  if (!normQuestion) return undefined;

  // Prefer full name occurrence first.
  for (const full of roster) {
    const normFull = normalizeName(full);
    if (normFull && new RegExp(`\\b${normFull.replace(/\s+/g, '\\s+')}\\b`, 'i').test(normQuestion)) {
      return full;
    }
  }

  // Next look for exact token match from the roster.
  const qWords = normQuestion.split(' ').filter((w) => w.length >= 3);
  const rosterTokens = new Set<string>();
  for (const full of roster) {
    for (const part of normalizeName(full).split(' ')) {
      if (part.length >= 3) rosterTokens.add(part);
    }
  }
  const exactTokenHits = qWords.filter((w) => rosterTokens.has(w));
  if (exactTokenHits.length === 1) {
    return exactTokenHits[0];
  }

  // Look for explicit player-stat phrasings carrying misspelled or unknown names.
  const patterns: RegExp[] = [
    /(?:how many (?:runs|wickets|fours|sixes|balls|overs) (?:did|has|have) )([a-z][a-z\s]{1,30}?)(?: score| hit| take| bowl| face|\?|$)/i,
    /(?:stats|batting|bowling|runs|wickets|economy|strike rate) (?:(?:scored|taken|conceded|hit) )?(?:for|of|by) ([a-z][a-z\s]{1,30}?)(?:\?|$)/i,
    /^([a-z]{3,20})(?:'s|’s)? (?:runs|wickets|stats|score|economy|strike rate|batting|bowling|fours|sixes)\b/i
  ];
  const stop = new Set([
    'the',
    'match',
    'team',
    'innings',
    'current',
    'this',
    'today',
    'live',
    'final',
    'present',
    'first',
    'second',
    'latest',
    'total',
    'what',
    'fallen',
    'lost',
    'down',
    'left',
    'remaining',
    'conceded',
    'been',
    'scored',
    'played',
    'bowled',
    'bowler',
    'batter',
    'batsman',
    'striker',
    'player',
    'who',
    'highest',
    'best',
    'top',
    'most',
    'more',
    'many',
    'all',
    'any',
    'some',
    'few',
    'which',
    'whose',
    'individual',
    'final',
    'previous',
    'last',
    'winning',
    'kaun',
    'kya',
    'kitne',
    'kitna',
    'kaisa',
    'kaise',
    'sabse',
    'abhi',
    'show',
    'get'
  ]);
  for (const p of patterns) {
    const m = p.exec(question.trim());
    if (m && m[1]) {
      const candidate = m[1].trim();
      const tokens = candidate.toLowerCase().split(/\s+/).filter(Boolean);
      const filtered = tokens.filter((t) => !stop.has(t));
      if (filtered.length > 0 && filtered.join(' ').length >= 3) {
        return filtered.join(' ');
      }
    }
  }

  return undefined;
}
