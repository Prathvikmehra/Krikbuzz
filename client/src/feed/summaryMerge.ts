/**
 * Pure helper functions for merging REST and live WebSocket innings summaries by (gameNo, innings).
 * Ensures LLM upgrades cleanly overwrite template summaries while keeping order deterministic.
 */
import { InningsSummaryItem } from '../api';

export function mergeInningsSummary(
  existing: readonly InningsSummaryItem[],
  incoming: InningsSummaryItem
): InningsSummaryItem[] {
  const next = existing.filter(
    (s) => !(s.gameNo === incoming.gameNo && s.innings === incoming.innings)
  );
  next.push(incoming);
  return next.sort((a, b) => a.gameNo - b.gameNo || a.innings - b.innings);
}

export function mergeSummaryList(
  existing: readonly InningsSummaryItem[],
  incomingList: readonly InningsSummaryItem[]
): InningsSummaryItem[] {
  let acc = [...existing];
  for (const item of incomingList) {
    acc = mergeInningsSummary(acc, item);
  }
  return acc;
}
