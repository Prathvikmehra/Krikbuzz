/**
 * Fast deterministic Layer-1 chat moderation rules (profanity, slurs, threats, harassment, self-harm, spam).
 * Uses word-boundary token matching to avoid Scunthorpe false positives and allows cricket banter.
 */
import { normalizeForModeration } from './normalize';

export type RuleCategory =
  | 'profanity'
  | 'slur'
  | 'threat'
  | 'harassment'
  | 'self_harm'
  | 'spam';

const PROFANITY_TOKENS = new Set([
  'fuck',
  'fucking',
  'fucker',
  'fucked',
  'fucks',
  'fuk',
  'fuuck',
  'fck',
  'shit',
  'shitting',
  'bullshit',
  'bitch',
  'bitches',
  'asshole',
  'arsehole',
  'dickhead',
  'motherfucker',
  'cunt',
  'bastard',
  'wanker',
  'twat',
  'whore',
  'slut',
  'prick',
  'cocksucker',
  'ass',
  'dick',
  'cock',
  // Hinglish abuse (Latin script + common variants)
  'chutiya',
  'chutiye',
  'chutiyapa',
  'chut',
  'madarchod',
  'bhenchod',
  'behenchod',
  'bhosdike',
  'bsdk',
  'gandu',
  'gaandu',
  'lund',
  'lauda',
  'lavda',
  'harami',
  'haraami',
  'randi',
  'raand',
  'kamina',
  'kamine',
  'chinal',
  'jhant'
]);

const SLUR_TOKENS = new Set([
  'nigger',
  'nigga',
  'faggot',
  'fag',
  'tranny',
  'chink',
  'paki',
  'kike',
  'spic',
  'wetback',
  'retard',
  'retarded',
  'chamar',
  'bhangi',
  'katua',
  'mulla',
  'mullah',
  'hijra',
  'chakka'
]);

const SECOND_PERSON_PRONOUNS = new Set([
  'you',
  'u',
  'ur',
  'your',
  'youre',
  'tu',
  'tum',
  'tera',
  'teri',
  'tumhara',
  'tumhari',
  'tujhe'
]);

const DIRECTED_INSULT_TOKENS = new Set([
  'idiot',
  'moron',
  'stupid',
  'dumb',
  'dumbass',
  'trash',
  'pathetic',
  'clown',
  'loser',
  'fool',
  'scum',
  'brainless',
  'useless',
  'baap',
  'aukat',
  'gadha',
  'bewakoof',
  'pagal',
  'chomu',
  'kutta',
  'kutte',
  'suar',
  'saala',
  'saale'
]);

const SELF_HARM_PHRASES = [
  'kill yourself',
  'go kill yourself',
  'hang yourself',
  'commit suicide',
  'end your life'
];

const SELF_HARM_TOKENS = new Set(['kys']);

const THREAT_PHRASES = [
  'i will kill you',
  'ill kill you',
  'gonna kill you',
  'going to kill you',
  'kill you',
  'murder you',
  'beat you up',
  'find where you live',
  'dox you',
  'maar dunga',
  'mar dunga',
  'marunga',
  'tujhe maar',
  'tere ghar aaunga',
  'tere ghar aunga',
  'ghar aaunga'
];

const SEXUAL_HARASSMENT_PHRASES = [
  'send nudes',
  'suck my',
  'lick my',
  'rape you'
];

const SEXUAL_HARASSMENT_TOKENS = new Set(['rapist']);

const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\.(?:com|in|org|net|io|co|xyz|me|gg|ly)\b/i;
const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
const PHONE_CANDIDATE_RE = /(?:\+?\d[\d\s\-()]{6,}\d)/g;
const CHAR_FLOOD_RE = /(.)\1{14,}/;

function hasSpam(cleanLower: string): boolean {
  if (URL_RE.test(cleanLower) || EMAIL_RE.test(cleanLower) || CHAR_FLOOD_RE.test(cleanLower)) {
    return true;
  }
  const phoneMatches = cleanLower.match(PHONE_CANDIDATE_RE);
  if (phoneMatches) {
    for (const m of phoneMatches) {
      const digits = m.replace(/\D/g, '');
      if (digits.length >= 7) return true;
    }
  }
  if (/\bdm\s+me\b|\binbox\s+me\b|\bwhatsapp\s+me\b|\btelegram\s+me\b/.test(cleanLower)) {
    return true;
  }
  return false;
}

function hasDirectedInsult(tokens: string[], rawWords: string[]): boolean {
  const isTargetWord = (w: string): boolean =>
    SECOND_PERSON_PRONOUNS.has(w) || w.startsWith('@');

  // Check both normalized tokens and raw whitespace words (to preserve @mentions).
  for (const list of [tokens, rawWords]) {
    for (let i = 0; i < list.length; i++) {
      const cleanToken = list[i].replace(/^[^a-z0-9@]+|[^a-z0-9]+$/g, '');
      if (!DIRECTED_INSULT_TOKENS.has(cleanToken)) continue;

      const start = Math.max(0, i - 3);
      const end = Math.min(list.length - 1, i + 3);
      for (let j = start; j <= end; j++) {
        if (j === i) continue;
        const neighbor = list[j].replace(/[^a-z0-9@]/g, '');
        if (isTargetWord(neighbor)) {
          return true;
        }
      }
    }
  }
  return false;
}

function matchesPhrase(phraseText: string, targets: string[]): boolean {
  const padded = ` ${phraseText} `;
  return targets.some((t) => padded.includes(` ${t} `));
}

export function checkModerationRules(
  text: string
): { allowed: true; cacheKey: string } | { allowed: false; category: RuleCategory } {
  const views = normalizeForModeration(text);

  if (hasSpam(views.cleanLower)) {
    return { allowed: false, category: 'spam' };
  }

  for (const phrase of views.phrases) {
    if (matchesPhrase(phrase, SELF_HARM_PHRASES)) {
      return { allowed: false, category: 'self_harm' };
    }
    if (matchesPhrase(phrase, THREAT_PHRASES)) {
      return { allowed: false, category: 'threat' };
    }
    if (matchesPhrase(phrase, SEXUAL_HARASSMENT_PHRASES)) {
      return { allowed: false, category: 'harassment' };
    }
  }

  const rawWords = views.cleanLower.split(/\s+/).filter((w) => w.length > 0);

  for (const tokens of views.tokenSets) {
    for (const tok of tokens) {
      if (SLUR_TOKENS.has(tok)) return { allowed: false, category: 'slur' };
      if (SELF_HARM_TOKENS.has(tok)) return { allowed: false, category: 'self_harm' };
      if (SEXUAL_HARASSMENT_TOKENS.has(tok)) return { allowed: false, category: 'harassment' };
      if (PROFANITY_TOKENS.has(tok)) return { allowed: false, category: 'profanity' };
    }

    if (hasDirectedInsult(tokens, rawWords)) {
      return { allowed: false, category: 'harassment' };
    }
  }

  return { allowed: true, cacheKey: views.cacheKey };
}
