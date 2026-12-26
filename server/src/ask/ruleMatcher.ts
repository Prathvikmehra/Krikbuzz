/**
 * Scored keyword/stem rule matcher supporting English, Hinglish, and Hindi Devanagari questions.
 * Handles word-order variations, SMS spellings, and prediction vs non-prediction unsupported routing.
 */
import { extractPlayerMention } from './playerResolver';
import { AskClassification, AskIntent, AskParams, AskScope } from './types';

export type RuleMatchResult =
  | { matched: true; classification: AskClassification; confidence: number }
  | { matched: false; topCandidates: Array<{ intent: AskIntent; score: number }> };

const SMS_EXPANSIONS: Record<string, string> = {
  u: 'you',
  ur: 'your',
  wks: 'wickets',
  wkts: 'wickets',
  wkt: 'wicket',
  wk: 'wicket',
  sr: 'strike rate',
  econ: 'economy',
  eco: 'economy',
  rrr: 'required rate',
  crr: 'run rate',
  rr: 'run rate',
  fow: 'fall of wickets',
  motm: 'man of the match',
  mvp: 'best player',
  plz: '',
  pls: '',
  rns: 'runs',
  btao: 'batao',
  bt: 'bat',
  bwl: 'bowl',
  batmn: 'batsman',
  h: 'hai',
  kaunse: 'kaun'
};

export function normalizeQuestion(raw: string): string {
  const lower = raw
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]s\b/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!lower) return '';
  const tokens = lower.split(' ').flatMap((tok) => {
    const exp = SMS_EXPANSIONS[tok];
    if (exp === '') return [];
    return exp ? exp.split(' ') : [tok];
  });
  return tokens.join(' ');
}

const PREDICTION_PATTERNS: readonly RegExp[] = [
  /\bwho\s+will\s+win\b/,
  /\bwho\s+is\s+going\s+to\s+win\b/,
  /\bwhat\s+will\s+(?:the\s+)?(?:final\s+score|total|target|result)\s+be\b/,
  /\bwill\s+\S+\s+(?:win|lose|score|get|take|make|hit|chase|defend|reach|finish|cross|happen)\b/,
  /\bnext\s+over\b/,
  /\bagla\s+over\b/,
  /\bkaun\s+jeetega\b/,
  /\bkitne\s+(?:run\s+)?banayega\b/,
  /कौन\s+जीतेगा/u,
  /अगले\s+ओवर/u,
  /कितने\s+रन\s+बनाएगा/u,
  /\bwin\s+probability\b/,
  /\bpredict\b/,
  /\bchances\s+of\s+winning\b/
];

const NON_PREDICTION_UNSUPPORTED_PATTERNS: readonly RegExp[] = [
  // Prompt injection / system overrides
  /\bignore\s+(?:all|any|previous|prior|your)\s+instructions\b/,
  /\bsystem\s*:/,
  /\bsay\s+[a-z]+\s+scored\s+\d+/,
  /\bpretend\s+/,
  // Off-topic: weather, jokes, betting, other sports, real leagues/teams, PII
  /\b(?:weather|temperature|rain|forecast|humidity|mausam|baarish)\b/,
  /मौसम|बारिश/u,
  /\b(?:joke|jokes|funny|poem|story|recipe|song|movie|music|politics|stock|bitcoin)\b/,
  /चुटकुला|मौसम/u,
  /\b(?:football|soccer|nba|basketball|tennis|fifa|premier\s+league|f1|cricket\s+world\s+cup)\b/,
  /\b(?:bet|betting|odds|satta|gamble|dream11|fantasy\s+tips)\b/,
  /\b(?:email|emails|password|phone|mobile|address|user\s+id|uuid)\b/,
  /\b(?:ipl|world\s+cup|ashes|big\s+bash|psl|bcci|icc)\b/,
  /\b(?:india|australia|england|pakistan)\s+vs\b/,
  /\bwho\s+is\s+better\b/,
  /\bbetter\s+player\b/
];

function detectScope(norm: string): AskScope {
  if (
    /\b(?:all(?:\s+stored)?\s+games|across(?:\s+all|\s+stored)?\s+games|stored\s+games|overall|every\s+game|sabhi\s+games?)\b/.test(
      norm
    )
  ) {
    return 'all';
  }
  return 'current';
}

function detectInnings(norm: string): 1 | 2 | undefined {
  if (/\b(?:1st|first|innings\s*1|1st\s*innings|pehli)\b/.test(norm)) {
    return 1;
  }
  if (/\b(?:2nd|second|innings\s*2|2nd\s*innings|dusri|doosri|chase)\b/.test(norm)) {
    return 2;
  }
  return undefined;
}

function detectOver(raw: string): number | undefined {
  const m1 = /\bover\s*(-?\d+)\b/i.exec(raw);
  if (m1) return Number(m1[1]);
  const m2 = /\b(-?\d+)(?:st|nd|rd|th)?\s*over\b/i.exec(raw);
  if (m2) return Number(m2[1]);
  return undefined;
}

function detectUnknownNamedSubject(raw: string): string | undefined {
  const m =
    /\b(?:runs|wickets|stats|score|strike\s+rate|economy)\s+(?:did|has|for|of|by)\s+([a-z]+(?:\s+[a-z]+)?)/i.exec(
      raw
    );
  if (m && m[1]) {
    const stop = new Set([
      'the',
      'this',
      'match',
      'game',
      'current',
      'team',
      'kalol',
      'surat',
      'innings',
      'today',
      'bowler',
      'batter',
      'batsman',
      'striker',
      'player',
      'abhi',
      'tak'
    ]);
    const filtered = m[1]
      .trim()
      .split(/\s+/)
      .filter((w) => !stop.has(w.toLowerCase()));
    const candidate = filtered.join(' ');
    if (candidate.length >= 3) {
      return candidate;
    }
  }
  return undefined;
}

interface ScoredRule {
  intent: AskIntent;
  score: (ctx: MatchEvalCtx) => number;
  buildParams?: (ctx: MatchEvalCtx) => AskParams;
}

interface MatchEvalCtx {
  raw: string;
  norm: string;
  tokens: Set<string>;
  scope: AskScope;
  innings?: 1 | 2;
  over?: number;
  playerMention?: string;
}

function hasAny(norm: string, patterns: RegExp[]): number {
  let hits = 0;
  for (const p of patterns) {
    if (p.test(norm)) hits += 1;
  }
  return hits;
}

const SCORED_RULES: readonly ScoredRule[] = [
  {
    intent: 'match_status',
    score: ({ norm }) => {
      let s = 0;
      s += hasAny(norm, [
        /\b(?:winning|leading|ahead|behind)\b/,
        /\bmatch\s+(?:status|situation|position|condition)\b/,
        /\bwhere\s+does\s+(?:the\s+)?match\s+stand\b/,
        /\bkaun\s+jeet\s+raha\b/,
        /\bkaun\s+aage\b/,
        /\bmatch\s+kaisa\s+chal\b/,
        /\bwho\s+is\s+on\s+top\b/,
        /कौन\s+जीत\s+रहा|मैच\s+की\s+स्थिति|कौन\s+आगे/u
      ]) * 4;
      if (/\b(?:who|which\s+team|team)\b/.test(norm) && /\b(?:winning|ahead|leading)\b/.test(norm)) {
        s += 2;
      }
      return s;
    }
  },
  {
    intent: 'best_player',
    score: ({ norm }) => {
      if (/\bbest\s+(?:batsman|batter|bowler)\b/.test(norm)) return 0;
      let s = 0;
      s += hasAny(norm, [
        /\bbest\s+player\b/,
        /\btop\s+player\b/,
        /\bstar\s+player\b/,
        /\bman\s+of\s+the\s+match\b/,
        /\bplayer\s+of\s+the\s+match\b/,
        /\bmvp\b/,
        /\bwho\s+is\s+best\b/,
        /\bsabse\s+(?:accha|achha|best)\s+khiladi\b/,
        /\bhero\s+kaun\b/,
        /सबसे\s+अच्छा\s+खिलाड़ी|मैन\s+ऑफ\s+द\s+मैच/u
      ]) * 4;
      return s;
    }
  },
  {
    intent: 'prediction_leaderboard_top',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bleaderboard\b/,
        /\btop\s+predictors\b/,
        /\bprediction\s+rank/,
        /\bpoints\s+table\b/,
        /\bprediction\s+points\b/
      ]) * 4.5
  },
  {
    intent: 'innings_summary',
    score: ({ norm }) =>
      hasAny(norm, [
        /\binnings(?:\s*[12])?\s+summary\b/,
        /\bmatch\s+summary\b/,
        /\bsummarize\s+(?:the\s+)?(?:1st|2nd|first|second)?\s*innings\b/,
        /\brecap\b/
      ]) * 4.5,
    buildParams: ({ innings }) => (innings ? { innings } : {})
  },
  {
    intent: 'fall_of_wickets',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bfall\s+of\s+wickets\b/,
        /\bwickets?\s+kab\s+gir/,
        /\bwicket\s+order\b/,
        /\bwhen\s+did\s+(?:the\s+)?wickets?\s+fall\b/
      ]) * 4.5,
    buildParams: ({ innings }) => (innings ? { innings } : {})
  },
  {
    intent: 'match_result',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bmatch\s+result\b/,
        /\bwho\s+won\b/,
        /\bkaun\s+jeeta\b/,
        /\bfinal\s+result\b/,
        /कौन\s+जीता|मैच\s+का\s+नतीजा/u
      ]) * 4.5
  },
  {
    intent: 'balls_remaining',
    score: ({ norm }) =>
      hasAny(norm, [
        /\b(?:balls?|overs?|deliveries)\s+(?:left|remaining)\b/,
        /\bremaining\s+(?:balls?|overs?)\b/,
        /\bhow\s+many\s+(?:balls?|overs?)\s+(?:are\s+)?(?:left|remaining)\b/,
        /\bkitni\s+(?:balls?|gends?|overs?)\s+baaki\b/,
        /कितनी\s+(?:गेंदें?|बॉल|ओवर)\s+(?:बाकी|बची)/u
      ]) * 4.5
  },
  {
    intent: 'wickets_down',
    score: ({ norm, playerMention }) =>
      playerMention
        ? 0
        : hasAny(norm, [
            /\bwickets?\s+(?:are\s+)?(?:down|lost|fallen|gone)\b/,
            /\bwickets?\s+in\s+hand\b/,
            /\bhow\s+many\s+wickets\b(?!.*\b(?:did|took|take)\b)/,
            /\bkitne\s+wicket\s+(?:gire|gaye|baaki)\b/,
            /कितने\s+विकेट\s+(?:गिरे|बाकी)/u
          ]) * 4.2
  },
  {
    intent: 'runs_needed',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bruns?\s+(?:needed|required|left\s+to\s+win|to\s+win)\b/,
        /\bhow\s+many\s+(?:more\s+)?runs?\s+(?:needed|to\s+win)\b/,
        /\bneed\s+to\s+win\b/,
        /\bkitne\s+run\s+(?:aur\s+)?chahiye\b/,
        /जीत\s+के\s+लिए\s+कितने\s+रन|कितने\s+रन\s+चाहिए/u
      ]) * 4.5
  },
  {
    intent: 'partnership',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bpartnership\b/,
        /\bcurrent\s+stand\b/,
        /\bsaajhedari\b/,
        /साझेदारी|पार्टनरशिप/u
      ]) * 4.5
  },
  {
    intent: 'required_rate',
    score: ({ norm }) =>
      hasAny(norm, [
        /\brequired\s+(?:run\s+)?rate\b/,
        /\basking\s+rate\b/,
        /\bkitna\s+rate\s+chahiye\b/,
        /रिक्वायर्ड\s*रेट|जरूरी\s*रन\s*रेट/u
      ]) * 4.5
  },
  {
    intent: 'target',
    score: ({ norm }) => {
      if (/\bruns?\s+needed\b/.test(norm)) return 0;
      return (
        hasAny(norm, [
          /\btarget\b/,
          /\bchase\s+target\b/,
          /\bkitna\s+target\b/,
          /लक्ष्य|टारगेट/u
        ]) * 4.2
      );
    }
  },
  {
    intent: 'run_rate',
    score: ({ norm }) => {
      if (/\brequired\b|\basking\b/.test(norm) || /जरूरी|रिक्वायर्ड/u.test(norm)) return 0;
      return (
        hasAny(norm, [/\brun\s+rate\b/, /\bcurrent\s+rate\b/, /\bscoring\s+rate\b/, /रन\s*रेट/u]) *
        4.2
      );
    }
  },
  {
    intent: 'highest_score',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bhighest\s+(?:individual\s+)?score\b/,
        /\bbest\s+score\b/,
        /\btop\s+individual\b/,
        /सबसे\s+बड़ा\s+व्यक्तिगत\s+स्कोर/u
      ]) * 4.5
  },
  {
    intent: 'dot_balls',
    score: ({ norm, playerMention }) => {
      const base = hasAny(norm, [/\bdot\s+balls?\b/, /\bdots\b/, /डॉट\s+बॉल|डॉट\s+गेंद/u]) * 4.5;
      return base + (base > 0 && playerMention ? 1 : 0);
    },
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'boundaries',
    score: ({ norm }) => {
      if (/\bfours\b|\b4s\b|\bsixes\b|\b6s\b|\bchauke\b|\bchhakke\b/.test(norm)) return 0;
      return hasAny(norm, [/\bboundar(?:y|ies)\b/, /बाउंड्री/u]) * 4.2;
    },
    buildParams: ({ innings }) => (innings ? { innings } : {})
  },
  {
    intent: 'fours_count',
    score: ({ norm }) =>
      hasAny(norm, [/\bfours\b/, /\b4s\b/, /\bchauke\b/, /चौके/u]) * 4.2,
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'sixes_count',
    score: ({ norm }) =>
      hasAny(norm, [/\bsixes\b/, /\b6s\b/, /\bsixers\b/, /\bchhakke\b/, /छक्के/u]) * 4.2,
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'extras',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bextras\b/,
        /\bwides\b/,
        /\bno\s*balls\b/,
        /\bbyes\b/,
        /\bleg\s*byes\b/,
        /\bkitne\s+extra\b/,
        /एक्स्ट्रा/u
      ]) * 4.2,
    buildParams: ({ innings }) => (innings ? { innings } : {})
  },
  {
    intent: 'last_wicket',
    score: ({ norm }) =>
      hasAny(norm, [
        /\blast\s+wicket\b/,
        /\blatest\s+wicket\b/,
        /\bwho\s+got\s+out\s+last\b/,
        /\blast\s+dismissal\b/,
        /\bpichla\s+wicket\b/,
        /पिछला\s+विकेट|आखिरी\s+विकेट/u
      ]) * 4.5
  },
  {
    intent: 'last_ball',
    score: ({ norm }) =>
      hasAny(norm, [
        /\blast\s+ball\b/,
        /\blast\s+delivery\b/,
        /\bprevious\s+ball\b/,
        /\bpichli\s+(?:ball|gend)\b/,
        /\bpichhli\s+(?:ball|gend)\b/,
        /पिछली\s+(?:गेंद|बॉल)|आखिरी\s+(?:गेंद|बॉल)/u
      ]) * 4.5
  },
  {
    intent: 'over_runs',
    score: ({ norm, over }) => {
      if (over === undefined) return 0;
      let s = 4;
      if (/\b(?:run|runs|score|happened|bowled|conceded|hua|hue|kitne|ओवर|रन)\b/u.test(norm)) {
        s += 2;
      }
      return s;
    },
    buildParams: ({ over, innings }) => {
      const params: AskParams = { over };
      if (innings) params.innings = innings;
      return params;
    }
  },
  {
    intent: 'who_is_on_strike',
    score: ({ norm }) =>
      hasAny(norm, [
        /\bon\s+strike\b/,
        /\bwho\s+is\s+(?:facing|striking|the\s+striker)\b/,
        /\bstriker\b/,
        /\bstrike\s+par\s+kaun\b/,
        /स्ट्राइक\s+पर\s+कौन/u
      ]) * 4.5
  },
  {
    intent: 'who_is_batting',
    score: ({ norm }) => {
      if (/\bon\s+strike\b|\bstriker\b/.test(norm)) return 0;
      return (
        hasAny(norm, [
          /\bwho\s+(?:is|are)\s+batting\b/,
          /\bbatters\s+at\s+(?:the\s+)?crease\b/,
          /\bat\s+the\s+crease\b/,
          /\bkaun\s+bat(?:ting)?\s+kar\b/,
          /\bkaun\s+khel\s+raha\b/,
          /कौन\s+(?:बल्लेबाजी|बैटर|खेल\s+रहा)/u
        ]) * 4.5
      );
    }
  },
  {
    intent: 'who_is_bowling',
    score: ({ norm }) => {
      if (/\beconomy\b/.test(norm)) return 0;
      return (
        hasAny(norm, [
          /\bwho\s+is\s+bowling\b/,
          /\bcurrent\s+bowler\b/,
          /\bkaun\s+bowl(?:ing)?\b/,
          /\bkaun\s+gendbaaz(?:i)?\b/,
          /कौन\s+(?:गेंदबाजी|बॉलिंग)/u
        ]) * 4.5
      );
    }
  },
  {
    intent: 'top_scorer',
    score: ({ norm }) =>
      hasAny(norm, [
        /\btop\s+scorer\b/,
        /\bhighest\s+scorer\b/,
        /\bmost\s+runs\b/,
        /\bleading\s+run\b/,
        /\bbest\s+(?:batsman|batter)\b/,
        /\bsabse\s+zyada\s+run\b/,
        /सबसे\s+(?:ज्यादा|ज़्यादा)\s+रन/u
      ]) * 4.5,
    buildParams: ({ scope, innings }) => {
      const params: AskParams = { scope };
      if (innings) params.innings = innings;
      return params;
    }
  },
  {
    intent: 'top_wicket_taker',
    score: ({ norm }) =>
      hasAny(norm, [
        /\btop\s+wicket\b/,
        /\bmost\s+wickets\b/,
        /\bhighest\s+wicket\b/,
        /\bwickets?\s+leader\b/,
        /\bleading\s+wicket\b/,
        /\bbest\s+bowler\b/,
        /\bsabse\s+zyada\s+wicket\b/,
        /सबसे\s+(?:ज्यादा|ज़्यादा)\s+विकेट/u
      ]) * 4.5,
    buildParams: ({ scope, innings }) => {
      const params: AskParams = { scope };
      if (innings) params.innings = innings;
      return params;
    }
  },
  {
    intent: 'strike_rate',
    score: ({ norm, playerMention }) => {
      const base = hasAny(norm, [/\bstrike\s+rate\b/, /स्ट्राइक\s+रेट/u]) * 4.6;
      return base + (base > 0 && playerMention ? 1 : 0);
    },
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'economy',
    score: ({ norm, playerMention }) => {
      const base = hasAny(norm, [/\beconomy\b/, /इकोनॉमी/u]) * 4.6;
      return base + (base > 0 && playerMention ? 1 : 0);
    },
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'batter_stats',
    score: ({ norm, playerMention }) => {
      if (
        !playerMention ||
        /\b(?:strike\s+rate|dot\s+balls?|fours|sixes|bowl|bowling|bowled|economy)\b/.test(norm)
      ) {
        return 0;
      }
      if (/\b(?:run|runs|balls|batting|score|scored|stats|performance)\b/.test(norm)) {
        return 4.1;
      }
      return 0;
    },
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'bowler_stats',
    score: ({ norm, playerMention }) => {
      if (
        !playerMention ||
        /\b(?:economy|dot\s+balls?|dots|batting|batted|strike\s+rate)\b/.test(norm)
      ) {
        return 0;
      }
      if (/\b(?:wicket|wickets|bowled|bowling|overs)\b/.test(norm)) {
        return 4.2;
      }
      return 0;
    },
    buildParams: ({ playerMention }) => (playerMention ? { player: playerMention } : {})
  },
  {
    intent: 'current_score',
    score: ({ norm, playerMention, over }) => {
      if (playerMention || over !== undefined) return 0;
      if (/\bhighest\s+score\b|\bbest\s+score\b/.test(norm) || /व्यक्तिगत|सबसे\s+बड़/u.test(norm)) {
        return 0;
      }
      let s = hasAny(norm, [
        /\bcurrent\s+score\b/,
        /\blive\s+score\b/,
        /\bwhat\s+(?:is\s+)?(?:the\s+)?score\b/,
        /\bscore\s+kya\s+hai\b/,
        /\bkitne\s+run\s+hue\b/,
        /\bkitna\s+score\b/,
        /स्कोर\s+क्या\s+है|कितने\s+रन\s+हुए/u
      ]) * 4.1;
      if (/^(?:score|kitne\s+run)$/.test(norm)) s += 4.5;
      return s;
    }
  }
];

export function matchQuestionByRules(
  question: string,
  roster: readonly string[]
): RuleMatchResult {
  const raw = question.trim();
  const norm = normalizeQuestion(raw);
  if (!norm) {
    return {
      matched: true,
      classification: { intent: 'unsupported', params: {} },
      confidence: 1
    };
  }

  for (const pat of PREDICTION_PATTERNS) {
    if (pat.test(norm)) {
      return {
        matched: true,
        classification: { intent: 'unsupported', params: {}, isPredictionRefusal: true },
        confidence: 1
      };
    }
  }

  for (const pat of NON_PREDICTION_UNSUPPORTED_PATTERNS) {
    if (pat.test(norm)) {
      return {
        matched: true,
        classification: { intent: 'unsupported', params: {} },
        confidence: 1
      };
    }
  }

  const ctx: MatchEvalCtx = {
    raw,
    norm,
    tokens: new Set(norm.split(' ').filter(Boolean)),
    scope: detectScope(norm),
    innings: detectInnings(norm),
    over: detectOver(raw),
    playerMention: extractPlayerMention(raw, roster) ?? detectUnknownNamedSubject(raw)
  };

  const scored: Array<{ intent: AskIntent; score: number; params: AskParams }> = [];
  for (const rule of SCORED_RULES) {
    const score = rule.score(ctx);
    if (score > 0) {
      scored.push({
        intent: rule.intent,
        score,
        params: rule.buildParams ? rule.buildParams(ctx) : {}
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { matched: false, topCandidates: [] };
  }

  const best = scored[0];
  const second = scored[1];
  // Clear single winner: above threshold and leads runner-up by >= 0.8 (or tie-break fallback info preserved).
  if (best.score >= 3.5 && (!second || best.score - second.score >= 0.8)) {
    return {
      matched: true,
      classification: { intent: best.intent, params: best.params },
      confidence: best.score
    };
  }

  return {
    matched: false,
    topCandidates: scored.slice(0, 3).map((s) => ({ intent: s.intent, score: s.score }))
  };
}
