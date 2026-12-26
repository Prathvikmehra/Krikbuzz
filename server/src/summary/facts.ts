/**
 * Computes structured facts for an innings summary from scored innings data and deliveries.
 * Provides exact figures (top scorer, best bowler, key wicket, biggest/economical overs, boundaries).
 */
import { isLegal, totalRuns } from '../domain/ball';
import { BallInput, InningsScore } from '../domain/types';

export interface OverAggregate {
  over: number;
  runs: number;
  legalBalls: number;
}

export interface InningsSummaryFacts {
  matchTeam: string;
  gameNo: number;
  innings: 1 | 2;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  extrasTotal: number;
  boundaries: { fours: number; sixes: number; total: number };
  topScorer: {
    name: string;
    runs: number;
    ballsFaced: number;
    fours: number;
    sixes: number;
  } | null;
  bestBowler: {
    name: string;
    wickets: number;
    runs: number;
    overs: string;
    economy: number;
  } | null;
  keyWicket: {
    wicket: number;
    player: string;
    runs: number;
    over: string;
  } | null;
  biggestOver: OverAggregate | null;
  mostEconomicalOver: OverAggregate | null;
  worstOver: OverAggregate | null;
}

function summarizeOvers(balls: readonly BallInput[]): OverAggregate[] {
  const byOver = new Map<number, OverAggregate>();
  for (const b of balls) {
    let agg = byOver.get(b.over);
    if (!agg) {
      agg = { over: b.over, runs: 0, legalBalls: 0 };
      byOver.set(b.over, agg);
    }
    agg.runs += totalRuns(b);
    if (isLegal(b.extraType)) {
      agg.legalBalls += 1;
    }
  }
  return Array.from(byOver.values()).sort((a, b) => a.over - b.over);
}

export function computeInningsFacts(
  inningsScore: InningsScore,
  matchTeam: string,
  gameNo: number,
  innings: 1 | 2,
  inningsBalls: readonly BallInput[] = []
): InningsSummaryFacts {
  const fours = inningsScore.battingCard.reduce((sum, b) => sum + b.fours, 0);
  const sixes = inningsScore.battingCard.reduce((sum, b) => sum + b.sixes, 0);

  const sortedBatters = [...inningsScore.battingCard].sort(
    (a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced || a.name.localeCompare(b.name)
  );
  const topScorerRaw = sortedBatters[0] ?? null;
  const topScorer = topScorerRaw
    ? {
        name: topScorerRaw.name,
        runs: topScorerRaw.runs,
        ballsFaced: topScorerRaw.ballsFaced,
        fours: topScorerRaw.fours,
        sixes: topScorerRaw.sixes
      }
    : null;

  const maxBowlerWickets =
    inningsScore.bowlingCard.length > 0
      ? Math.max(...inningsScore.bowlingCard.map((b) => b.wickets))
      : 0;
  const sortedBowlers = [...inningsScore.bowlingCard].sort((a, b) =>
    maxBowlerWickets > 0
      ? b.wickets - a.wickets || a.runs - b.runs || a.name.localeCompare(b.name)
      : a.economy - b.economy || a.runs - b.runs || b.legalBalls - a.legalBalls || a.name.localeCompare(b.name)
  );
  const bestBowlerRaw = sortedBowlers[0] ?? null;
  const bestBowler = bestBowlerRaw
    ? {
        name: bestBowlerRaw.name,
        wickets: bestBowlerRaw.wickets,
        runs: bestBowlerRaw.runs,
        overs: bestBowlerRaw.overs,
        economy: bestBowlerRaw.economy
      }
    : null;

  // Key wicket prefers the dismissal of the top scorer, falling back to first wicket down.
  let keyWicket = inningsScore.fallOfWickets[0] ?? null;
  if (topScorer && inningsScore.fallOfWickets.length > 0) {
    const topDismissal = inningsScore.fallOfWickets.find((f) => f.player === topScorer.name);
    if (topDismissal) {
      keyWicket = topDismissal;
    }
  }

  const oversAgg = summarizeOvers(inningsBalls);
  let biggestOver: OverAggregate | null = null;
  let worstOver: OverAggregate | null = null;
  let mostEconomicalOver: OverAggregate | null = null;

  if (oversAgg.length > 0) {
    biggestOver = oversAgg.reduce((best, cur) =>
      cur.runs > best.runs || (cur.runs === best.runs && cur.over < best.over) ? cur : best
    );
    worstOver = biggestOver;
    const completedOvers = oversAgg.filter((o) => o.legalBalls >= 6);
    const econPool = completedOvers.length > 0 ? completedOvers : oversAgg;
    mostEconomicalOver = econPool.reduce((best, cur) =>
      cur.runs < best.runs || (cur.runs === best.runs && cur.over < best.over) ? cur : best
    );
  }

  return {
    matchTeam,
    gameNo,
    innings,
    runs: inningsScore.runs,
    wickets: inningsScore.wickets,
    overs: inningsScore.overs,
    runRate: inningsScore.runRate,
    extrasTotal: inningsScore.extras.total,
    boundaries: { fours, sixes, total: fours + sixes },
    topScorer,
    bestBowler,
    keyWicket,
    biggestOver,
    mostEconomicalOver,
    worstOver
  };
}

export function allowedValuesFromSummaryFacts(facts: InningsSummaryFacts): {
  numbers: Set<string>;
  names: Set<string>;
} {
  const numbers = new Set<string>([
    String(facts.gameNo),
    String(facts.innings),
    String(facts.runs),
    String(facts.wickets),
    facts.overs,
    String(facts.runRate),
    facts.runRate.toFixed(2),
    facts.runRate.toFixed(1),
    String(facts.extrasTotal),
    String(facts.boundaries.fours),
    String(facts.boundaries.sixes),
    String(facts.boundaries.total)
  ]);
  for (const part of facts.overs.split('.')) {
    if (part) numbers.add(part);
  }

  const names = new Set<string>([facts.matchTeam]);

  if (facts.topScorer) {
    names.add(facts.topScorer.name);
    numbers.add(String(facts.topScorer.runs));
    numbers.add(String(facts.topScorer.ballsFaced));
    numbers.add(String(facts.topScorer.fours));
    numbers.add(String(facts.topScorer.sixes));
  }
  if (facts.bestBowler) {
    names.add(facts.bestBowler.name);
    numbers.add(String(facts.bestBowler.wickets));
    numbers.add(String(facts.bestBowler.runs));
    numbers.add(facts.bestBowler.overs);
    for (const part of facts.bestBowler.overs.split('.')) {
      if (part) numbers.add(part);
    }
    numbers.add(String(facts.bestBowler.economy));
    numbers.add(facts.bestBowler.economy.toFixed(2));
  }
  if (facts.keyWicket) {
    names.add(facts.keyWicket.player);
    numbers.add(String(facts.keyWicket.wicket));
    numbers.add(String(facts.keyWicket.runs));
    numbers.add(facts.keyWicket.over);
    for (const part of facts.keyWicket.over.split('.')) {
      if (part) numbers.add(part);
    }
  }
  for (const o of [facts.biggestOver, facts.mostEconomicalOver, facts.worstOver]) {
    if (o) {
      numbers.add(String(o.over));
      numbers.add(String(o.runs));
    }
  }

  return { numbers, names };
}
