/**
 * Pure unit tests for Ask tab state helpers: length limits, Q&A prepending, and retry-after parsing.
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api';
import { parseAskRetrySeconds, prependQaEntry, validateQuestionInput } from '../src/feed/askState';

describe('askState helpers', () => {
  it('validates question lengths (1..300) cleanly', () => {
    expect(validateQuestionInput('   ').canSubmit).toBe(false);
    expect(validateQuestionInput('Who is batting?').canSubmit).toBe(true);
    expect(validateQuestionInput('a'.repeat(300)).canSubmit).toBe(true);
    expect(validateQuestionInput('a'.repeat(301)).canSubmit).toBe(false);
    expect(validateQuestionInput('a'.repeat(301)).overLimit).toBe(true);
  });

  it('prepends newest Q&A entries first and parses Retry-After seconds cleanly', () => {
    const first = {
      id: 1,
      question: 'Score?',
      response: {
        answer: 'Kalol Kings 45/2.',
        intent: 'current_score',
        grounded: true,
        refused: false,
        basedOn: 'Game 1'
      }
    };
    const second = {
      id: 2,
      question: 'Top scorer?',
      response: {
        answer: 'Aarav Patel leads with 22.',
        intent: 'top_scorer',
        grounded: true,
        refused: false,
        basedOn: 'Game 1'
      }
    };

    const list = prependQaEntry([first], second);
    expect(list.map((q) => q.id)).toEqual([2, 1]);

    const errMs = new ApiError(429, 'RATE_LIMITED', 'slow', '12', { retryAfterMs: 14_200 });
    expect(parseAskRetrySeconds(errMs)).toBe(15);

    const errHeader = new ApiError(429, 'RATE_LIMITED', 'slow', '9');
    expect(parseAskRetrySeconds(errHeader)).toBe(9);
  });
});
