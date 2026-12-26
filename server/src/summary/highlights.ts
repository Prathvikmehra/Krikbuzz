/**
 * Deterministic headline and 3-highlight selector for innings summaries.
 * Guarantees 3 distinct highlight categories via fallback candidates when an innings has few events.
 */
import { InningsSummaryFacts } from './facts';

export interface HighlightCandidate {
  kind:
    | 'top_scorer'
    | 'best_bowler'
    | 'biggest_over'
    | 'economical_over'
    | 'key_wicket'
    | 'run_rate'
    | 'boundaries'
    | 'extras';
  text: string;
}

export function templateHeadline(facts: InningsSummaryFacts): string {
  const verb = facts.innings === 1 ? 'post' : 'finish on';
  return `${facts.matchTeam} ${verb} ${facts.runs}/${facts.wickets} in ${facts.overs} overs`.slice(
    0,
    200
  );
}

const plural = (n: number, s: string, p: string): string => `${n} ${n === 1 ? s : p}`;

export function buildHighlightCandidates(facts: InningsSummaryFacts): HighlightCandidate[] {
  const list: HighlightCandidate[] = [];

  if (facts.topScorer) {
    list.push({
      kind: 'top_scorer',
      text: `Top scorer: ${facts.topScorer.name} made ${facts.topScorer.runs} off ${plural(facts.topScorer.ballsFaced, 'ball', 'balls')} (${plural(facts.topScorer.fours, 'four', 'fours')}, ${plural(facts.topScorer.sixes, 'six', 'sixes')}).`
    });
  }

  if (facts.bestBowler) {
    list.push({
      kind: 'best_bowler',
      text:
        facts.bestBowler.wickets > 0
          ? `Best bowler: ${facts.bestBowler.name} took ${facts.bestBowler.wickets}/${facts.bestBowler.runs} in ${facts.bestBowler.overs} overs.`
          : `Most economical: ${facts.bestBowler.name} conceded ${plural(facts.bestBowler.runs, 'run', 'runs')} in ${facts.bestBowler.overs} overs (economy ${facts.bestBowler.economy.toFixed(2)}).`
    });
  }

  if (facts.biggestOver && facts.biggestOver.runs > 0) {
    list.push({
      kind: 'biggest_over',
      text: `Momentum swing in over ${facts.biggestOver.over}, which yielded ${plural(facts.biggestOver.runs, 'run', 'runs')}.`
    });
  }

  if (facts.keyWicket) {
    list.push({
      kind: 'key_wicket',
      text: `Key breakthrough: ${facts.keyWicket.player} fell at ${facts.keyWicket.runs} for wicket ${facts.keyWicket.wicket} (${facts.keyWicket.over} ov).`
    });
  }

  if (facts.mostEconomicalOver) {
    list.push({
      kind: 'economical_over',
      text: `Tightest spell came in over ${facts.mostEconomicalOver.over}, costing just ${plural(facts.mostEconomicalOver.runs, 'run', 'runs')}.`
    });
  }

  // Always-available fallback candidates guarantee >= 3 distinct kinds.
  list.push({
    kind: 'run_rate',
    text: `Scoring pace finished at ${facts.runRate} runs per over across ${facts.overs} overs.`
  });

  list.push({
    kind: 'boundaries',
    text: `Boundary tally: ${plural(facts.boundaries.total, 'boundary', 'boundaries')} (${plural(facts.boundaries.fours, 'four', 'fours')} and ${plural(facts.boundaries.sixes, 'six', 'sixes')}).`
  });

  list.push({
    kind: 'extras',
    text: `Bowling side conceded ${plural(facts.extrasTotal, 'extra', 'extras')} in the innings.`
  });

  return list;
}

// Always returns exactly 3 items, prioritizing distinct candidate kinds.
export function pickThree(candidates: readonly HighlightCandidate[]): HighlightCandidate[] {
  const chosen: HighlightCandidate[] = [];
  const usedKinds = new Set<string>();

  for (const c of candidates) {
    if (chosen.length >= 3) break;
    if (!usedKinds.has(c.kind)) {
      usedKinds.add(c.kind);
      chosen.push(c);
    }
  }

  for (const c of candidates) {
    if (chosen.length >= 3) break;
    if (!chosen.includes(c)) {
      chosen.push(c);
    }
  }

  while (chosen.length < 3) {
    chosen.push({
      kind: 'run_rate',
      text: 'Innings completed cleanly.'
    });
  }

  return chosen;
}
