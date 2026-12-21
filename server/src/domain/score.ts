/**
 * Pure single-pass cricket scoring engine for one innings and for a full two-innings match.
 * Reconstructs scorecards, fall of wickets, and match results deterministically from stored balls.
 */
import { formatOvers, inningsStatus, isLegal, runRate, totalRuns } from './ball';
import {
  BallInput,
  BatterLine,
  BowlerLine,
  ExtrasSummary,
  FallOfWicket,
  InningsScore,
  MatchResult,
  MatchState,
  OverSummary
} from './types';

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function getOrCreateBatter(map: Map<string, BatterLine>, name: string): BatterLine {
  let line = map.get(name);
  if (!line) {
    line = {
      name,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      out: false,
      wicketKind: null,
      strikeRate: 0
    };
    map.set(name, line);
  }
  return line;
}

function getOrCreateBowler(map: Map<string, BowlerLine>, name: string): BowlerLine {
  let line = map.get(name);
  if (!line) {
    line = {
      name,
      legalBalls: 0,
      overs: '0.0',
      runs: 0,
      wickets: 0,
      economy: 0
    };
    map.set(name, line);
  }
  return line;
}

export function scoreInnings(
  balls: BallInput[],
  oversLimit: number,
  innings: 1 | 2,
  target?: number
): InningsScore {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  const extras: ExtrasSummary = {
    wides: 0,
    noBalls: 0,
    byes: 0,
    legByes: 0,
    total: 0
  };

  const batters = new Map<string, BatterLine>();
  const bowlers = new Map<string, BowlerLine>();
  const fallOfWickets: FallOfWicket[] = [];

  let activeOver = 1;
  let overBalls = 0;
  let overLegal = 0;
  let overRuns = 0;
  let status = inningsStatus(0, 0, 0, oversLimit, innings, target);

  for (const ball of balls) {
    if (ball.innings !== innings) {
      continue;
    }
    if (status !== 'in_progress') {
      throw new Error(`Ball supplied after innings ${innings} is already complete (${status})`);
    }

    const legal = isLegal(ball.extraType);
    const ballRuns = totalRuns(ball);

    runs += ballRuns;
    if (legal) {
      legalBalls += 1;
    }

    // Track current over statistics; reset counters when a new over begins.
    if (ball.over !== activeOver) {
      activeOver = ball.over;
      overBalls = 0;
      overLegal = 0;
      overRuns = 0;
    }
    overBalls += 1;
    if (legal) {
      overLegal += 1;
    }
    overRuns += ballRuns;

    switch (ball.extraType) {
      case 'wide':
        extras.wides += ball.extraRuns;
        break;
      case 'noball':
        extras.noBalls += ball.extraRuns;
        break;
      case 'bye':
        extras.byes += ball.extraRuns;
        break;
      case 'legbye':
        extras.legByes += ball.extraRuns;
        break;
      case null:
        break;
    }
    extras.total += ball.extraRuns;

    const striker = getOrCreateBatter(batters, ball.batter);
    getOrCreateBatter(batters, ball.nonStriker);

    striker.runs += ball.runsBat;
    if (ball.extraType !== 'wide') {
      striker.ballsFaced += 1;
    }
    if (ball.runsBat === 4) striker.fours += 1;
    if (ball.runsBat === 6) striker.sixes += 1;

    const bowler = getOrCreateBowler(bowlers, ball.bowler);
    if (legal) {
      bowler.legalBalls += 1;
    }
    // Byes and leg-byes are team extras and are not charged against the bowler's figures.
    const bowlerExtras =
      ball.extraType === 'wide' || ball.extraType === 'noball' ? ball.extraRuns : 0;
    bowler.runs += ball.runsBat + bowlerExtras;

    if (ball.wicket) {
      wickets += 1;
      if (ball.wicketKind !== 'runout') {
        bowler.wickets += 1;
      }
      if (ball.playerOut) {
        const dismissed = getOrCreateBatter(batters, ball.playerOut);
        dismissed.out = true;
        dismissed.wicketKind = ball.wicketKind;
        fallOfWickets.push({
          wicket: wickets,
          runs,
          player: ball.playerOut,
          over: formatOvers(legalBalls)
        });
      }
    }

    status = inningsStatus(runs, wickets, legalBalls, oversLimit, innings, target);
  }

  const battingCard: BatterLine[] = Array.from(batters.values()).map((b) => ({
    ...b,
    strikeRate: b.ballsFaced === 0 ? 0 : round2((b.runs / b.ballsFaced) * 100)
  }));

  const bowlingCard: BowlerLine[] = Array.from(bowlers.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: runRate(bw.runs, bw.legalBalls)
  }));

  let currentOver: OverSummary;
  if (status === 'in_progress' && overLegal >= 6) {
    currentOver = {
      over: activeOver + 1,
      ballsInOver: 0,
      runsInOver: 0
    };
  } else {
    currentOver = {
      over: activeOver,
      ballsInOver: overBalls,
      runsInOver: overRuns
    };
  }

  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: runRate(runs, legalBalls),
    extras,
    status,
    battingCard,
    bowlingCard,
    fallOfWickets,
    currentOver
  };
}

export function computeMatchState(
  balls: BallInput[],
  opts: { oversLimit: number; battingFirst: string; battingSecond: string }
): MatchState {
  const i1Balls: BallInput[] = [];
  const i2Balls: BallInput[] = [];

  for (const ball of balls) {
    if (ball.innings === 1) {
      if (i2Balls.length > 0) {
        throw new Error('Innings 1 ball cannot follow an innings 2 ball');
      }
      i1Balls.push(ball);
    } else {
      i2Balls.push(ball);
    }
  }

  const innings1 = scoreInnings(i1Balls, opts.oversLimit, 1);
  const innings1Done = innings1.status !== 'in_progress';

  if (!innings1Done && i2Balls.length > 0) {
    throw new Error('Innings 2 started before innings 1 was complete');
  }

  const target = innings1Done ? innings1.runs + 1 : null;
  const innings2 =
    i2Balls.length > 0 ? scoreInnings(i2Balls, opts.oversLimit, 2, target ?? undefined) : null;

  const gameComplete = innings2 !== null && innings2.status !== 'in_progress';

  let result: MatchResult | null = null;
  if (gameComplete && innings2 !== null) {
    if (innings2.runs > innings1.runs) {
      const wicketsLeft = 10 - innings2.wickets;
      result = {
        winner: opts.battingSecond,
        text: `${opts.battingSecond} won by ${wicketsLeft} ${wicketsLeft === 1 ? 'wicket' : 'wickets'}`
      };
    } else if (innings1.runs > innings2.runs) {
      const margin = innings1.runs - innings2.runs;
      result = {
        winner: opts.battingFirst,
        text: `${opts.battingFirst} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`
      };
    } else {
      result = {
        winner: null,
        text: 'Match tied'
      };
    }
  }

  return {
    innings1,
    innings2,
    target,
    currentInnings: innings1Done ? 2 : 1,
    gameComplete,
    result
  };
}
