/**
 * Grounding validator for LLM-rewritten innings summaries.
 * Ensures headline + 3 highlights contain only verified numbers, facts-present names, and no extra claim words.
 */
import { BANNED_CLAIM_PHRASES, containsUrl, findDisallowedRosterName } from '../commentary/validate';
import { allowedValuesFromSummaryFacts, InningsSummaryFacts } from './facts';

export interface SummaryTextPayload {
  headline: string;
  highlights: [string, string, string];
}

export type SummaryValidation = { ok: true } | { ok: false; reason: string };

function validateLine(
  line: string,
  allowedNumbers: ReadonlySet<string>,
  allowedNames: ReadonlySet<string>,
  allRosterNames: readonly string[],
  baselineLower: string
): SummaryValidation {
  if (typeof line !== 'string' || line.length === 0 || line !== line.trim()) {
    return { ok: false, reason: 'not_trimmed' };
  }
  if (/[\r\n]/.test(line)) {
    return { ok: false, reason: 'multiline' };
  }
  const len = [...line].length;
  if (len < 8 || len > 200) {
    return { ok: false, reason: 'length_out_of_range' };
  }
  if (containsUrl(line)) {
    return { ok: false, reason: 'contains_url' };
  }

  const nums = line.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const n of nums) {
    if (!allowedNumbers.has(n)) {
      return { ok: false, reason: `invented_number:${n}` };
    }
  }

  const badName = findDisallowedRosterName(line, allowedNames, allRosterNames);
  if (badName) {
    return { ok: false, reason: `disallowed_name:${badName}` };
  }

  for (const phrase of BANNED_CLAIM_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    if (re.test(line) && !re.test(baselineLower)) {
      return { ok: false, reason: `claim_word:${phrase}` };
    }
  }

  return { ok: true };
}

export function validateSummary(
  candidate: { headline: string; highlights: string[] },
  facts: InningsSummaryFacts,
  allRosterNames: readonly string[],
  baselineText: string
): SummaryValidation {
  if (!Array.isArray(candidate.highlights) || candidate.highlights.length !== 3) {
    return { ok: false, reason: 'highlights_count' };
  }

  const { numbers, names } = allowedValuesFromSummaryFacts(facts);
  const baselineLower = baselineText.toLowerCase();

  const hCheck = validateLine(candidate.headline, numbers, names, allRosterNames, baselineLower);
  if (!hCheck.ok) return hCheck;

  for (const item of candidate.highlights) {
    const check = validateLine(item, numbers, names, allRosterNames, baselineLower);
    if (!check.ok) return check;
  }

  return { ok: true };
}
