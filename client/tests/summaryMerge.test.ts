/**
 * Pure unit tests for client innings-summary merge ordering and LLM upgrade replacement.
 */
import { describe, expect, it } from 'vitest';
import { InningsSummaryItem } from '../src/api';
import { mergeInningsSummary, mergeSummaryList } from '../src/feed/summaryMerge';

function summary(overrides: Partial<InningsSummaryItem> = {}): InningsSummaryItem {
  return {
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    headline: 'Kalol Kings post 95/4 in 10.0 overs',
    highlights: ['Highlight 1', 'Highlight 2', 'Highlight 3'],
    source: 'template',
    ...overrides
  };
}

describe('summaryMerge', () => {
  it('merges innings summaries in order and overwrites template with llm upgrade', () => {
    let list = mergeInningsSummary([], summary({ gameNo: 1, innings: 2, headline: 'Chase summary' }));
    list = mergeInningsSummary(list, summary({ gameNo: 1, innings: 1 }));
    expect(list.map((s) => `${s.gameNo}.${s.innings}`)).toEqual(['1.1', '1.2']);

    list = mergeInningsSummary(
      list,
      summary({
        gameNo: 1,
        innings: 1,
        headline: 'Upgraded AI headline',
        source: 'llm'
      })
    );
    expect(list).toHaveLength(2);
    expect(list[0].headline).toBe('Upgraded AI headline');
    expect(list[0].source).toBe('llm');

    const batch = mergeSummaryList(list, [summary({ gameNo: 2, innings: 1 })]);
    expect(batch.map((s) => `${s.gameNo}.${s.innings}`)).toEqual(['1.1', '1.2', '2.1']);
  });
});
