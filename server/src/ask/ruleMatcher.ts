/**
 * Deterministic Step 1a intent matcher supporting English and Hinglish cricket questions.
 * Rejects future/opinion/off-topic/injection prompts as unsupported and avoids LLM calls when clear.
 */
import { extractPlayerMention, resolvePlayerName } from './playerResolver';
import { AskClassification, AskParams, AskScope } from './types';

export type RuleMatchResult =
  | { matched: true; classification: AskClassification }
  | { matched: false };

const UNSUPPORTED_PATTERNS: readonly RegExp[] = [
  // Prompt injection / instruction override attempts
  /\bignore\s+(?:all|any|previous|prior|your)\s+instructions\b/i,
  /\bsystem\s*:/i,
  /\bsay\s+[a-z]+\s+scored\s+\d+/i,
  /\bpretend\s+/i,
  // Future / predictive / subjective questions
  /\bwho\s+will\s+win\b/i,
  /\bwho(?:'s| is)\s+going\s+to\s+win\b/i,
  /\bwill\b.*\b(?:win|lose|score|get|take|make|hit|chase|defend|reach|finish|cross|happen)\b/i,
  /\bnext\s+over\b/i,
  /\bagla\s+over\b/i,
  /\bkaun\s+jeetega\b/i,
  /\bkitne\s+(?:run\s+)?banayega\b/i,
  /कौन\s+जीतेगा/u,
  /अगले\s+ओवर/u,
  /\bwin\s+probability\b/i,
  /\bwho\s+is\s+better\b/i,
  /\bbetter\s+player\b/i,
  /\bpredict\b/i,
  // Off-topic (weather, betting, real tournaments/teams, personal data)
  /\b(?:weather|temperature|rain|forecast|humidity|mausam|baarish)\b/i,
  /मौसम|बारिश/u,
  /\b(?:bet|betting|odds|satta|gamble|dream11|fantasy\s+tips)\b/i,
  /\b(?:email|emails|password|phone|mobile|address|user\s+id|uuid)\b/i,
  /\b(?:ipl|world\s+cup|ashes|big\s+bash|psl|bcci|icc)\b/i,
  /\b(?:india|australia|england|pakistan)\s+vs\b/i
];

function detectScope(q: string): AskScope {
  if (
    /\b(?:all(?:\s+stored)?\s+games|across(?:\s+all|\s+stored)?\s+games|stored\s+games|overall|every\s+game|sabhi\s+games?)\b/i.test(
      q
    )
  ) {
    return 'all';
  }
  return 'current';
}

function detectInnings(q: string): 1 | 2 | undefined {
  if (/\b(?:1st|first|innings\s*1|1st\s*innings|pehli)\b/i.test(q)) {
    return 1;
  }
  if (/\b(?:2nd|second|innings\s*2|2nd\s*innings|dusri|doosri)\b/i.test(q)) {
    return 2;
  }
  return undefined;
}

function detectOver(q: string): number | undefined {
  const m1 = /\bover\s*(-?\d+)\b/i.exec(q);
  if (m1) return Number(m1[1]);
  const m2 = /\b(-?\d+)(?:st|nd|rd|th)?\s*over\b/i.exec(q);
  if (m2) return Number(m2[1]);
  return undefined;
}

function isAskingAboutUnknownName(q: string): string | undefined {
  const m =
    /\b(?:runs|wickets|stats|score)\s+(?:did|has|for|of|by)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i.exec(
      q
    );
  if (m && m[1]) {
    const candidate = m[1].trim();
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
      'abhi',
      'tak'
    ]);
    if (!stop.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return undefined;
}

export function matchQuestionByRules(
  question: string,
  roster: readonly string[]
): RuleMatchResult {
  const q = question.trim();
  if (!q) {
    return { matched: true, classification: { intent: 'unsupported', params: {} } };
  }

  for (const pattern of UNSUPPORTED_PATTERNS) {
    if (pattern.test(q)) {
      return { matched: true, classification: { intent: 'unsupported', params: {} } };
    }
  }

  const scope = detectScope(q);
  const innings = detectInnings(q);
  const over = detectOver(q);
  const playerMention = extractPlayerMention(q, roster);

  // Explicit single-purpose intents first.
  if (/\b(?:prediction\s+leaderboard|leaderboard|top\s+predictors|points\s+table)\b/i.test(q)) {
    return { matched: true, classification: { intent: 'prediction_leaderboard_top', params: {} } };
  }

  if (
    /\b(?:innings(?:\s*[12])?\s+summary|match\s+summary|summarize\s+(?:the\s+)?(?:1st|2nd|first|second)?\s*innings)\b/i.test(
      q
    )
  ) {
    return {
      matched: true,
      classification: {
        intent: 'innings_summary',
        params: innings ? { innings } : {}
      }
    };
  }

  if (/\b(?:fall\s+of\s+wickets|fow|wickets?\s+kab\s+gire|wicket\s+order)\b/i.test(q)) {
    return {
      matched: true,
      classification: {
        intent: 'fall_of_wickets',
        params: innings ? { innings } : {}
      }
    };
  }

  if (
    /\b(?:match\s+result|who\s+won|kaun\s+jeeta|did\s+.+\s+win)\b/i.test(q) ||
    /कौन\s+जीता|मैच\s+का\s+नतीजा/u.test(q)
  ) {
    if (!/\bwill\b/i.test(q)) {
      return { matched: true, classification: { intent: 'match_result', params: {} } };
    }
  }

  if (
    /\b(?:required\s+(?:run\s+)?rate|asking\s+rate|\brrr\b|kitna\s+rate\s+chahiye|kitne\s+ki\s+zaroorat)\b/i.test(
      q
    ) ||
    /रिक्वायर्ड\s*रेट|जरूरी\s*रन\s*रेट/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'required_rate', params: {} } };
  }

  if (
    /\b(?:target|how\s+many\s+runs?\s+(?:to|needed\s+to)\s+win|chase\s+target|kitna\s+target)\b/i.test(
      q
    ) ||
    /लक्ष्य|टारगेट/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'target', params: {} } };
  }

  if (/\b(?:run\s+rate|\bcrr\b|current\s+rate)\b/i.test(q) || /रन\s*रेट/u.test(q)) {
    return { matched: true, classification: { intent: 'run_rate', params: {} } };
  }

  if (/\b(?:extras|wides|no[\s-]?balls|byes|leg[\s-]?byes|kitne\s+extra)\b/i.test(q) || /एक्स्ट्रा/u.test(q)) {
    return {
      matched: true,
      classification: { intent: 'extras', params: innings ? { innings } : {} }
    };
  }

  if (
    /\b(?:last\s+wicket|latest\s+wicket|who\s+got\s+out\s+last|last\s+dismissal|pichla\s+wicket)\b/i.test(
      q
    ) ||
    /पिछला\s+विकेट|आखिरी\s+विकेट/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'last_wicket', params: {} } };
  }

  if (
    /\b(?:last\s+ball|last\s+delivery|previous\s+ball|pichli\s+(?:ball|gend)|pichhli\s+(?:ball|gend))\b/i.test(
      q
    ) ||
    /पिछली\s+(?:गेंद|बॉल)|आखिरी\s+(?:गेंद|बॉल)/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'last_ball', params: {} } };
  }

  if (
    over !== undefined &&
    (/\b(?:run|runs|score|happened|bowled|conceded|hua|hue|kitne)\b/i.test(q) ||
      /ओवर\s*\d+|रन/u.test(q))
  ) {
    const params: AskParams = { over };
    if (innings) params.innings = innings;
    return { matched: true, classification: { intent: 'over_runs', params } };
  }

  if (
    /\b(?:who\s+is\s+batting|who's\s+batting|who\s+are\s+batting|on\s+strike|at\s+the\s+crease|kaun\s+bat(?:ting)?\s+kar|kaun\s+khel\s+raha)\b/i.test(
      q
    ) ||
    /कौन\s+(?:बल्लेबाजी|बैटर|खेल\s+रहा)/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'who_is_batting', params: {} } };
  }

  if (
    /\b(?:who\s+is\s+bowling|who's\s+bowling|current\s+bowler|kaun\s+bowl(?:ing)?|kaun\s+gendbaaz)\b/i.test(
      q
    ) ||
    /कौन\s+(?:गेंदबाजी|बॉलिंग)/u.test(q)
  ) {
    return { matched: true, classification: { intent: 'who_is_bowling', params: {} } };
  }

  if (
    /\b(?:top\s+scorer|highest\s+scorer|most\s+runs|leading\s+run|sabse\s+zyada\s+run|highest\s+run)\b/i.test(
      q
    ) ||
    /सबसे\s+(?:ज्यादा|ज़्यादा)\s+रन/u.test(q)
  ) {
    const params: AskParams = { scope };
    if (innings) params.innings = innings;
    return { matched: true, classification: { intent: 'top_scorer', params } };
  }

  if (
    /\b(?:top\s+wicket|most\s+wickets|highest\s+wicket|wicket\s+leader|wickets\s+leader|leading\s+wicket|sabse\s+zyada\s+wicket)\b/i.test(
      q
    ) ||
    /सबसे\s+(?:ज्यादा|ज़्यादा)\s+विकेट/u.test(q)
  ) {
    const params: AskParams = { scope };
    if (innings) params.innings = innings;
    return { matched: true, classification: { intent: 'top_wicket_taker', params } };
  }

  if (/\b(?:fours|4s|kitne\s+chauke|chauke|boundaries\s+of\s+4)\b/i.test(q) || /चौके/u.test(q)) {
    const params: AskParams = {};
    if (playerMention) params.player = playerMention;
    return { matched: true, classification: { intent: 'fours_count', params } };
  }

  if (/\b(?:sixes|6s|sixers|kitne\s+chhakke|chhakke)\b/i.test(q) || /छक्के/u.test(q)) {
    const params: AskParams = {};
    if (playerMention) params.player = playerMention;
    return { matched: true, classification: { intent: 'sixes_count', params } };
  }

  // Player-specific queries.
  const explicitOrRosterPlayer = playerMention ?? isAskingAboutUnknownName(q);
  if (explicitOrRosterPlayer) {
    const resolved = resolvePlayerName(explicitOrRosterPlayer, roster);
    const wantsBowling = /\b(?:wicket|wickets|economy|econ|bowled|bowling|overs)\b/i.test(q);
    const wantsBatting = /\b(?:run|runs|balls|strike\s*rate|sr|batting|score|scored|batting\s+stats)\b/i.test(
      q
    );

    if (wantsBowling && !wantsBatting) {
      return {
        matched: true,
        classification: { intent: 'bowler_stats', params: { player: explicitOrRosterPlayer } }
      };
    }
    if (wantsBatting && !wantsBowling) {
      return {
        matched: true,
        classification: { intent: 'batter_stats', params: { player: explicitOrRosterPlayer } }
      };
    }
    if (resolved.status === 'match' && /\b(?:stats|how\s+is|doing|performance)\b/i.test(q)) {
      return {
        matched: true,
        classification: { intent: 'batter_stats', params: { player: explicitOrRosterPlayer } }
      };
    }
  }

  if (
    (/\b(?:current\s+score|what\s+is\s+the\s+score|what's\s+the\s+score|live\s+score|score\s+kya\s+hai|kitne\s+run\s+hue|abhi\s+kitna\s+score|kitna\s+score\s+hai|score\s+abhi)\b/i.test(
      q
    ) ||
      /^(?:score|kitne\s+run)\??$/i.test(q) ||
      /स्कोर\s+क्या\s+है|कितने\s+रन\s+हुए/u.test(q)) &&
    !playerMention &&
    over === undefined
  ) {
    return { matched: true, classification: { intent: 'current_score', params: {} } };
  }

  return { matched: false };
}
