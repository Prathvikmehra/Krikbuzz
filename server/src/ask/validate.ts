/**
 * Strict output validator for LLM-rephrased Ask-the-match responses.
 * Rejects any invented number, disallowed player/roster name, claim word, URL, email, or UUID.
 */
import { BANNED_CLAIM_PHRASES, containsUrl, findDisallowedRosterName } from '../commentary/validate';
import { Facts } from './types';

export type AnswerValidation = { ok: true } | { ok: false; reason: string };

const EMAIL_OR_UUID_RE =
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function validateAnswer(
  text: string,
  facts: Facts,
  allRosterNames: readonly string[],
  templateAnswer: string
): AnswerValidation {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'not_string' };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0 || [...trimmed].length > 300) {
    return { ok: false, reason: 'length_out_of_range' };
  }
  if (/[\r\n]/.test(trimmed)) {
    return { ok: false, reason: 'multiline' };
  }
  if (containsUrl(trimmed)) {
    return { ok: false, reason: 'contains_url' };
  }
  if (EMAIL_OR_UUID_RE.test(trimmed)) {
    return { ok: false, reason: 'pii_or_id' };
  }

  const numberTokens = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const num of numberTokens) {
    if (!facts.allowedNumbers.has(num)) {
      return { ok: false, reason: `invented_number:${num}` };
    }
  }

  const badRosterName = findDisallowedRosterName(trimmed, facts.allowedNames, allRosterNames);
  if (badRosterName) {
    return { ok: false, reason: `disallowed_name:${badRosterName}` };
  }

  const baselineLower = templateAnswer.toLowerCase();
  for (const phrase of BANNED_CLAIM_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(trimmed) && !re.test(baselineLower)) {
      return { ok: false, reason: `claim_word:${phrase}` };
    }
  }

  return { ok: true };
}
