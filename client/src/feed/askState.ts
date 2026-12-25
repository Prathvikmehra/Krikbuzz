/**
 * Pure Ask-the-match UI state helpers for question validation, Q&A list ordering, and cooldown parsing.
 * Keeps AskTab logic concise and testable in a pure Node Vitest environment.
 */
import { ApiError, AskResponse } from '../api';

export const MAX_QUESTION_LEN = 300;
export const MAX_QA_ITEMS = 50;

export interface AskQaEntry {
  id: number;
  question: string;
  response: AskResponse;
}

export function validateQuestionInput(raw: string): {
  trimmed: string;
  length: number;
  canSubmit: boolean;
  overLimit: boolean;
} {
  const trimmed = raw.trim();
  const length = [...raw].length;
  const trimmedLen = [...trimmed].length;
  return {
    trimmed,
    length,
    canSubmit: trimmedLen >= 1 && trimmedLen <= MAX_QUESTION_LEN && length <= MAX_QUESTION_LEN,
    overLimit: length > MAX_QUESTION_LEN
  };
}

export function prependQaEntry(
  list: readonly AskQaEntry[],
  entry: AskQaEntry
): AskQaEntry[] {
  return [entry, ...list].slice(0, MAX_QA_ITEMS);
}

export function parseAskRetrySeconds(err: ApiError): number {
  const ms = err.details?.retryAfterMs;
  if (typeof ms === 'number' && ms > 0) {
    return Math.max(1, Math.ceil(ms / 1000));
  }
  const hdr = err.retryAfterHeader ? Number(err.retryAfterHeader) : NaN;
  if (!Number.isNaN(hdr) && hdr > 0) {
    return Math.max(1, Math.ceil(hdr));
  }
  return 10;
}
