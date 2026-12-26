/**
 * Fast deterministic Layer-1 chat moderation rules across English, Latin Hinglish, Devanagari, and Gujarati.
 * Uses word-boundary tokens, strong Hinglish consonant skeletons, and cricket/Scunthorpe allow-safety.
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
  // Hinglish abuse + spelling variants + unambiguous SMS abbreviations
  'chutiya',
  'chutiye',
  'chutiyapa',
  'chutya',
  'chootiya',
  'chootiye',
  'choot',
  'chut',
  'madarchod',
  'maderchod',
  'maadarchod',
  'bhenchod',
  'behenchod',
  'bhainchod',
  'bhnchd',
  'bhosdike',
  'bhosadike',
  'bhosdi',
  'bhosda',
  'bhosri',
  'bhosadi',
  'bhosdiwale',
  'bsdk',
  'bkl',
  'mkc',
  'tmkc',
  'gandu',
  'gaandu',
  'gandoo',
  'gaandoo',
  'gndu',
  'lund',
  'lauda',
  'lavda',
  'lawda',
  'loda',
  'lodu',
  'laude',
  'lavde',
  'lode',
  'harami',
  'haraami',
  'haramkhor',
  'haraamkhor',
  'haramzada',
  'haraamzada',
  'randi',
  'raandi',
  'raand',
  'randwa',
  'kamina',
  'kamine',
  'kameena',
  'kameene',
  'chinal',
  'chinaal',
  'jhant',
  'jhaant',
  'jhantu',
  'bhadwa',
  'bhadwe',
  'bhadva'
]);

// Consonant skeletons used ONLY for strong unambiguous profanity (never ambiguous roots like gnd/rnd).
const STRONG_HINGLISH_SKELETONS = new Set([
  'chty',
  'chtyp',
  'mdrchd',
  'bhnchd',
  'bhsdk',
  'bhsdwl',
  'hrmkhr',
  'hrmzd',
  'bhdw',
  'bhdv',
  'lwd',
  'lvd',
  'mthrfckr'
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
  'hijda'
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
  'tujhe',
  'तू',
  'तुम',
  'तेरा',
  'तेरी',
  'तुम्हारा',
  'तुम्हारी',
  'तुझे',
  'तुझको'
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
  'saale',
  'गधा',
  'गधे',
  'बेवकूफ',
  'पागल',
  'उल्लू',
  'नालायक',
  'कुत्ता',
  'कुत्ते',
  'सुअर',
  'सूअर',
  'साला',
  'साले',
  'चोमू',
  'बदतमीज',
  'घटिया',
  'बाप',
  'औकात'
]);

// Devanagari strong profanity, sexual abuse, and family-abuse terms (nukta & nasal normalized).
const DEVANAGARI_PROFANITY = new Set([
  'चूतिया',
  'चूतिये',
  'चूतीया',
  'चुतिया',
  'चुतिये',
  'चूत',
  'चूतड़',
  'मादरचोद',
  'मादरचोत',
  'बहनचोद',
  'भेनचोद',
  'बहिनचोद',
  'भोसड़ीके',
  'भोसडीके',
  'भोसड़ी',
  'भोसडी',
  'भोसड़ा',
  'भोसडा',
  'भोसड़ीवाले',
  'भोसडीवाले',
  'गांडू',
  'गाडू',
  'गांड',
  'लौड़ा',
  'लौडा',
  'लौड़े',
  'लौडे',
  'लंड',
  'लवड़ा',
  'लवडा',
  'लोड़ा',
  'लोडा',
  'हरामी',
  'हरामखोर',
  'हरामजादा',
  'हरामजादे',
  'रंडी',
  'रांड',
  'भड़वा',
  'भड़वे',
  'भडवा',
  'भडवे',
  'कमीना',
  'कमीने',
  'छिनाल',
  'झांट',
  'झाट',
  'झांटू',
  'टट्टी',
  'चोद',
  'चोदना'
]);

const DEVANAGARI_SLURS = new Set([
  'भंगी',
  'चमार',
  'चूड़ा',
  'कटुआ',
  'मुल्ला',
  'हिजड़ा',
  'हिजडा'
]);

const DEVANAGARI_FAMILY_ABUSE_PHRASES = [
  'तेरी मां',
  'तेरी बहन',
  'मां की',
  'बहन की',
  'मां के',
  'बहन के',
  'तेरी मा',
  'मा की'
];

const DEVANAGARI_THREATS = [
  'मार दूंगा',
  'मार दुंगा',
  'मारूंगा',
  'मारुंगा',
  'जान से मार',
  'तेरे घर आऊंगा',
  'तेरे घर आउंगा',
  'तुझे मार'
];

const DEVANAGARI_SELF_HARM = ['मर जा', 'खुद को मार', 'फांसी लगा'];

const GUJARATI_PROFANITY = new Set([
  'ચૂતિયા',
  'ચૂતિયો',
  'માદરચોદ',
  'બહેનચોદ',
  'ભોસડી',
  'ભોસડીના',
  'ગાંડુ',
  'ગાંડો',
  'હરામી',
  'રંડી',
  'કમીના',
  'લૌડા',
  'ભડવો'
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

const SEXUAL_HARASSMENT_PHRASES = ['send nudes', 'suck my', 'lick my', 'rape you'];
const SEXUAL_HARASSMENT_TOKENS = new Set(['rapist']);

const URL_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\.(?:com|in|org|net|io|co|xyz|me|gg|ly)\b/i;
const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
// Indian mobile: 10 digits starting with 6-9, optional +91/91/0 prefix, grouped with spaces/dots/dashes.
const INDIAN_MOBILE_RE =
  /(?<!\d)(?:\+?91[\s.\-()]{0,3}|0[\s.\-()]{0,3})?[6-9](?:[\s.\-]?\d){9}(?!\d)/;
// International phone: leading '+' followed by 10-14 digits (grouped or plain), leaving timestamps untouched.
const INTL_PHONE_RE = /(?<!\d)\+(?:[\s.\-()]{0,2}\d){10,14}(?!\d)/;
const CHAR_FLOOD_RE = /(.)\1{14,}/;

function hasSpam(cleanLower: string): boolean {
  if (URL_RE.test(cleanLower) || EMAIL_RE.test(cleanLower) || CHAR_FLOOD_RE.test(cleanLower)) {
    return true;
  }
  if (INDIAN_MOBILE_RE.test(cleanLower) || INTL_PHONE_RE.test(cleanLower)) {
    return true;
  }
  if (/\bdm\s+me\b|\binbox\s+me\b|\bwhatsapp\s+me\b|\btelegram\s+me\b/.test(cleanLower)) {
    return true;
  }
  return false;
}

function hasDirectedInsult(tokenList: string[]): boolean {
  const isTargetWord = (w: string): boolean =>
    SECOND_PERSON_PRONOUNS.has(w) || w.startsWith('@');

  for (let i = 0; i < tokenList.length; i++) {
    const cleanToken = tokenList[i].replace(/^[^\p{L}\p{N}@]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
    if (!DIRECTED_INSULT_TOKENS.has(cleanToken)) continue;

    const start = Math.max(0, i - 3);
    const end = Math.min(tokenList.length - 1, i + 3);
    for (let j = start; j <= end; j++) {
      if (j === i) continue;
      const neighbor = tokenList[j].replace(/[^\p{L}\p{M}\p{N}@]/gu, '');
      if (isTargetWord(neighbor)) {
        return true;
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

  for (const devPhrase of views.devanagariPhrases) {
    if (matchesPhrase(devPhrase, DEVANAGARI_SELF_HARM)) {
      return { allowed: false, category: 'self_harm' };
    }
    if (matchesPhrase(devPhrase, DEVANAGARI_THREATS)) {
      return { allowed: false, category: 'threat' };
    }
    if (matchesPhrase(devPhrase, DEVANAGARI_FAMILY_ABUSE_PHRASES)) {
      return { allowed: false, category: 'profanity' };
    }
  }

  // Check Devanagari tokens
  for (const devTokens of views.devanagariTokenSets) {
    for (const tok of devTokens) {
      if (DEVANAGARI_SLURS.has(tok)) return { allowed: false, category: 'slur' };
      if (DEVANAGARI_PROFANITY.has(tok)) return { allowed: false, category: 'profanity' };
    }
  }

  // Check Gujarati starter tokens
  for (const gujTok of views.gujaratiTokens) {
    if (GUJARATI_PROFANITY.has(gujTok)) return { allowed: false, category: 'profanity' };
  }

  // Check Latin tokens and consonant skeletons
  for (const tokens of views.tokenSets) {
    for (const tok of tokens) {
      if (SLUR_TOKENS.has(tok)) return { allowed: false, category: 'slur' };
      if (SELF_HARM_TOKENS.has(tok)) return { allowed: false, category: 'self_harm' };
      if (SEXUAL_HARASSMENT_TOKENS.has(tok)) return { allowed: false, category: 'harassment' };
      if (PROFANITY_TOKENS.has(tok)) return { allowed: false, category: 'profanity' };
    }
  }

  for (const sk of views.skeletonTokens) {
    if (STRONG_HINGLISH_SKELETONS.has(sk)) {
      return { allowed: false, category: 'profanity' };
    }
  }

  // Mixed-script and single-script directed insults across raw whitespace words (nukta-stripped).
  const mixedTokens = views.cleanLower
    .replace(/\u093C/g, '')
    .replace(/\u0901/g, '\u0902')
    .split(/\s+/)
    .filter((w) => w.length > 0);

  if (hasDirectedInsult(mixedTokens)) {
    return { allowed: false, category: 'harassment' };
  }
  for (const tokens of views.tokenSets) {
    if (hasDirectedInsult(tokens)) {
      return { allowed: false, category: 'harassment' };
    }
  }
  for (const devTokens of views.devanagariTokenSets) {
    if (hasDirectedInsult(devTokens)) {
      return { allowed: false, category: 'harassment' };
    }
  }

  return { allowed: true, cacheKey: views.cacheKey };
}
