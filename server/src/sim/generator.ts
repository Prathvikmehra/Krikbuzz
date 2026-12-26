/**
 * Pure ball-by-ball cricket delivery generator driven by an injected RNG.
 * Rebuilds crease state and bowling quotas from stored balls so no state lives in memory.
 */
import { isLegal, nextPosition, validateBallInput } from '../domain/ball';
import { computeMatchState } from '../domain/score';
import { BallInput, ExtraType, WicketKind } from '../domain/types';
import { getSquad } from './squads';

export interface GeneratorOptions {
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
}

export function runsRunOnBall(b: {
  runsBat: number;
  extraType: ExtraType | null;
  extraRuns: number;
}): number {
  switch (b.extraType) {
    case null:
    case 'noball':
      return b.runsBat;
    case 'wide':
      return Math.max(0, b.extraRuns - 1);
    case 'bye':
    case 'legbye':
      return b.extraRuns;
  }
}

export interface CreaseState {
  striker: string;
  nonStriker: string;
}

export function reconstructCrease(inningsBalls: BallInput[], battingTeam: string): CreaseState {
  const squad = getSquad(battingTeam);
  let striker = squad.players[0].name;
  let nonStriker = squad.players[1].name;
  let nextIdx = 2;
  let legalCount = 0;

  for (const b of inningsBalls) {
    const legal = isLegal(b.extraType);
    if (legal) {
      legalCount += 1;
    }

    if (runsRunOnBall(b) % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (b.wicket && b.playerOut && nextIdx < squad.players.length) {
      const incoming = squad.players[nextIdx].name;
      nextIdx += 1;
      if (b.playerOut === striker) {
        striker = incoming;
      } else if (b.playerOut === nonStriker) {
        nonStriker = incoming;
      }
    }

    if (legal && legalCount % 6 === 0) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  return { striker, nonStriker };
}

function pickBowler(
  inningsBalls: BallInput[],
  over: number,
  oversLimit: number,
  bowlingTeam: string,
  rng: () => number
): string {
  const existingInOver = inningsBalls.find((b) => b.over === over);
  if (existingInOver) {
    return existingInOver.bowler;
  }

  const squad = getSquad(bowlingTeam);
  const maxOversPerBowler = Math.max(1, Math.ceil(oversLimit / 5));

  const oversByBowler = new Map<string, Set<number>>();
  for (const name of squad.bowlers) {
    oversByBowler.set(name, new Set<number>());
  }
  for (const b of inningsBalls) {
    oversByBowler.get(b.bowler)?.add(b.over);
  }

  const prevOverBall = inningsBalls.find((b) => b.over === over - 1);
  const lastBowler = prevOverBall ? prevOverBall.bowler : null;

  const eligible = squad.bowlers.filter((name) => {
    if (name === lastBowler) return false;
    const bowled = oversByBowler.get(name)?.size ?? 0;
    return bowled < maxOversPerBowler;
  });

  // Prefer bowlers with the fewest overs bowled so far so we never trap a single bowler into back-to-back overs at the end.
  const minBowled = Math.min(...eligible.map((name) => oversByBowler.get(name)?.size ?? 0));
  const balanced = eligible.filter((name) => (oversByBowler.get(name)?.size ?? 0) === minBowled);

  const idx = Math.floor(rng() * balanced.length);
  return balanced[idx];
}

function pickWeighted<T>(items: readonly { item: T; weight: number }[], rng: () => number): T {
  const total = items.reduce((sum, entry) => sum + entry.weight, 0);
  let roll = rng() * total;
  for (const entry of items) {
    roll -= entry.weight;
    if (roll < 0) return entry.item;
  }
  return items[items.length - 1].item;
}

type Outcome =
  | 'dot'
  | 'single'
  | 'two'
  | 'three'
  | 'four'
  | 'six'
  | 'wicket'
  | 'wide'
  | 'noball'
  | 'bye_legbye';

const NORMAL_WEIGHTS: readonly { item: Outcome; weight: number }[] = [
  { item: 'dot', weight: 33 },
  { item: 'single', weight: 28 },
  { item: 'two', weight: 7 },
  { item: 'three', weight: 1 },
  { item: 'four', weight: 11 },
  { item: 'six', weight: 7 },
  { item: 'wicket', weight: 5 },
  { item: 'wide', weight: 4 },
  { item: 'noball', weight: 2 },
  { item: 'bye_legbye', weight: 2 }
];

const DEATH_WEIGHTS: readonly { item: Outcome; weight: number }[] = [
  { item: 'dot', weight: 27 },
  { item: 'single', weight: 27 },
  { item: 'two', weight: 8 },
  { item: 'three', weight: 1 },
  { item: 'four', weight: 13 },
  { item: 'six', weight: 10 },
  { item: 'wicket', weight: 6 },
  { item: 'wide', weight: 4 },
  { item: 'noball', weight: 2 },
  { item: 'bye_legbye', weight: 2 }
];

export function generateBall(
  balls: BallInput[],
  opts: GeneratorOptions,
  rng: () => number
): BallInput {
  const state = computeMatchState(balls, opts);
  if (state.gameComplete) {
    throw new Error('Cannot generate ball: current game is already complete');
  }

  const innings = state.currentInnings;
  const battingTeam = innings === 1 ? opts.battingFirst : opts.battingSecond;
  const bowlingTeam = innings === 1 ? opts.battingSecond : opts.battingFirst;
  const inningsBalls = balls.filter((b) => b.innings === innings);

  const pos = nextPosition(
    inningsBalls.map((b) => ({
      over: b.over,
      delivery: b.delivery,
      legal: isLegal(b.extraType)
    }))
  );

  const { striker, nonStriker } = reconstructCrease(inningsBalls, battingTeam);
  const bowler = pickBowler(inningsBalls, pos.over, opts.oversLimit, bowlingTeam, rng);

  const isDeathOver = pos.over > Math.max(0, opts.oversLimit - 2);
  const outcome = pickWeighted(isDeathOver ? DEATH_WEIGHTS : NORMAL_WEIGHTS, rng);

  let runsBat = 0;
  let extraType: ExtraType | null = null;
  let extraRuns = 0;
  let wicket = false;
  let wicketKind: WicketKind | null = null;
  let playerOut: string | null = null;

  switch (outcome) {
    case 'dot':
      break;
    case 'single':
      runsBat = 1;
      break;
    case 'two':
      runsBat = 2;
      break;
    case 'three':
      runsBat = 3;
      break;
    case 'four':
      runsBat = 4;
      break;
    case 'six':
      runsBat = 6;
      break;
    case 'wide':
      extraType = 'wide';
      extraRuns = rng() < 0.9 ? 1 : 2;
      break;
    case 'noball':
      extraType = 'noball';
      extraRuns = 1;
      runsBat = pickWeighted(
        [
          { item: 0, weight: 35 },
          { item: 1, weight: 30 },
          { item: 2, weight: 10 },
          { item: 4, weight: 18 },
          { item: 6, weight: 7 }
        ],
        rng
      );
      break;
    case 'bye_legbye':
      extraType = rng() < 0.4 ? 'bye' : 'legbye';
      extraRuns = pickWeighted(
        [
          { item: 1, weight: 75 },
          { item: 2, weight: 20 },
          { item: 4, weight: 5 }
        ],
        rng
      );
      break;
    case 'wicket':
      wicket = true;
      wicketKind = pickWeighted<WicketKind>(
        [
          { item: 'caught', weight: 50 },
          { item: 'bowled', weight: 22 },
          { item: 'lbw', weight: 13 },
          { item: 'runout', weight: 10 },
          { item: 'stumped', weight: 5 }
        ],
        rng
      );
      if (wicketKind === 'runout') {
        playerOut = rng() < 0.6 ? striker : nonStriker;
        runsBat = rng() < 0.75 ? 0 : 1;
      } else {
        playerOut = striker;
      }
      break;
  }

  const ball: BallInput = {
    innings,
    over: pos.over,
    delivery: pos.delivery,
    batter: striker,
    nonStriker,
    bowler,
    runsBat,
    extraType,
    extraRuns,
    wicket,
    wicketKind,
    playerOut
  };

  const err = validateBallInput(ball);
  if (err) {
    throw new Error(`Generated invalid ball: ${err}`);
  }

  return ball;
}
