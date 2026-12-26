/**
 * Computes grounded match facts from stored PostgreSQL balls and leaderboard tables across all 33 intents.
 * Builds exact allowedNumbers/allowedNames sets so output validators reject any LLM hallucination.
 */
import { query } from '../db';
import { formatOvers, isLegal, runRate } from '../domain/ball';
import { ballRowToInput } from '../domain/dto';
import { computeMatchState } from '../domain/score';
import { BallRow, MatchRow, MatchState } from '../domain/types';
import { getLeaderboardData } from '../predictions/repo';
import { reconstructCrease } from '../sim/generator';
import { battingOrderForGame } from '../sim/squads';
import { computeInningsFacts } from '../summary/facts';
import { resolvePlayerName } from './playerResolver';
import { normalizeQuestion } from './ruleMatcher';
import { AskClassification, AskScope, Facts } from './types';

const RATE_KEYS = new Set(['runRate', 'requiredRate', 'strikeRate', 'economy']);

function addNumbersFromValue(val: unknown, target: Set<string>, keyHint?: string): void {
  if (typeof val === 'number' && Number.isFinite(val)) {
    target.add(String(val));
    if (!Number.isInteger(val) || (keyHint && RATE_KEYS.has(keyHint))) {
      target.add(val.toFixed(1));
      target.add(val.toFixed(2));
    }
    return;
  }
  if (typeof val === 'string') {
    const matches = val.match(/\d+(?:\.\d+)?/g) ?? [];
    for (const m of matches) target.add(m);
    const parts = val.match(/\d+/g) ?? [];
    for (const p of parts) target.add(p);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) addNumbersFromValue(item, target);
    return;
  }
  if (typeof val === 'object' && val !== null) {
    for (const [k, v] of Object.entries(val)) {
      addNumbersFromValue(v, target, k);
    }
  }
}

export interface FactsBuildContext {
  match: MatchRow;
  gameBalls: BallRow[];
  roster: readonly string[];
  question?: string;
}

function buildMatchStatusPayload(
  match: MatchRow,
  state: MatchState,
  order: { battingFirst: string; battingSecond: string },
  gameBallsCount: number
): { isEmpty: boolean; data: Record<string, unknown> } {
  if (gameBallsCount === 0) {
    return {
      isEmpty: true,
      data: { phase: 'not_started', teamA: match.team_a, teamB: match.team_b }
    };
  }

  if (state.gameComplete && state.result) {
    return {
      isEmpty: false,
      data: {
        phase: 'complete',
        resultText: state.result.text,
        winner: state.result.winner
      }
    };
  }

  if (state.innings2 !== null) {
    const inn2 = state.innings2;
    const needed = Math.max(0, (state.target ?? state.innings1.runs + 1) - inn2.runs);
    const ballsLeft = Math.max(0, match.overs_limit * 6 - inn2.legalBalls);
    return {
      isEmpty: false,
      data: {
        phase: 'chase',
        battingFirst: order.battingFirst,
        firstRuns: state.innings1.runs,
        battingSecond: order.battingSecond,
        runs: inn2.runs,
        wickets: inn2.wickets,
        overs: inn2.overs,
        needed,
        ballsLeft,
        requiredRate: ballsLeft === 0 ? 0 : runRate(needed, ballsLeft)
      }
    };
  }

  if (state.innings1.status !== 'in_progress') {
    return {
      isEmpty: false,
      data: {
        phase: 'innings_break',
        battingFirst: order.battingFirst,
        battingSecond: order.battingSecond,
        firstRuns: state.innings1.runs,
        firstWickets: state.innings1.wickets,
        firstOvers: state.innings1.overs,
        target: state.target ?? state.innings1.runs + 1
      }
    };
  }

  return {
    isEmpty: false,
    data: {
      phase: 'innings1',
      battingFirst: order.battingFirst,
      battingSecond: order.battingSecond,
      runs: state.innings1.runs,
      wickets: state.innings1.wickets,
      overs: state.innings1.overs,
      runRate: state.innings1.runRate
    }
  };
}

export async function buildFactsForIntent(
  classification: AskClassification,
  ctx: FactsBuildContext
): Promise<Facts> {
  const { match, gameBalls, roster, question = '' } = ctx;
  const gameNo = match.current_game_no;
  const order = battingOrderForGame(match.team_a, match.team_b, gameNo);
  const ballInputs = gameBalls.map(ballRowToInput);
  const state: MatchState = computeMatchState(ballInputs, {
    oversLimit: match.overs_limit,
    ...order
  });
  const activeInnings = state.innings2 ?? state.innings1;
  const basedOn =
    gameBalls.length === 0
      ? `Game ${gameNo} (no balls bowled yet)`
      : `Game ${gameNo} ball data (${activeInnings.overs} overs)`;

  const allowedNames = new Set<string>([
    match.team_a,
    match.team_b,
    order.battingFirst,
    order.battingSecond
  ]);
  const allowedNumbers = new Set<string>([String(gameNo), String(match.overs_limit)]);
  const questionTokens = normalizeQuestion(question).split(' ').filter(Boolean);

  const finish = (
    data: Record<string, unknown>,
    opts: {
      isEmpty?: boolean;
      refusalReason?: string;
      isPredictionRefusal?: boolean;
      ambiguousCandidates?: string[];
      customBasedOn?: string;
    } = {}
  ): Facts => {
    addNumbersFromValue(data, allowedNumbers);
    return {
      intent: classification.intent,
      gameNo,
      basedOn: opts.customBasedOn ?? basedOn,
      isEmpty: opts.isEmpty ?? false,
      refusalReason: opts.refusalReason,
      isPredictionRefusal: opts.isPredictionRefusal,
      questionTokens,
      ambiguousCandidates: opts.ambiguousCandidates,
      data,
      allowedNumbers,
      allowedNames
    };
  };

  const { intent, params } = classification;
  if (intent === 'unsupported') {
    if (classification.isPredictionRefusal) {
      const snap = buildMatchStatusPayload(match, state, order, gameBalls.length);
      return finish(snap.data, {
        isEmpty: snap.isEmpty,
        refusalReason: 'prediction',
        isPredictionRefusal: true
      });
    }
    return finish({}, { isEmpty: true, refusalReason: 'unsupported' });
  }

  if (params.innings !== undefined && params.innings !== 1 && params.innings !== 2) {
    return finish({}, { isEmpty: true, refusalReason: 'Innings must be 1 or 2.' });
  }

  if (intent === 'over_runs') {
    const over = params.over;
    if (over === undefined || !Number.isInteger(over) || over < 1 || over > match.overs_limit) {
      return finish(
        { oversLimit: match.overs_limit },
        {
          isEmpty: true,
          refusalReason: `Please pick an over between 1 and ${match.overs_limit}.`
        }
      );
    }
  }

  const requiresNamedPlayer =
    intent === 'batter_stats' || intent === 'bowler_stats';
  const acceptsOptionalPlayer =
    requiresNamedPlayer ||
    ((intent === 'fours_count' ||
      intent === 'sixes_count' ||
      intent === 'dot_balls' ||
      intent === 'strike_rate' ||
      intent === 'economy') &&
      Boolean(params.player));

  let resolvedPlayer: string | undefined;
  if (requiresNamedPlayer || acceptsOptionalPlayer) {
    const rawName = params.player ?? '';
    if (!rawName && requiresNamedPlayer) {
      return finish({}, { isEmpty: true, refusalReason: 'Please name a player in this match.' });
    }
    if (rawName) {
      const res = resolvePlayerName(rawName, roster);
      if (res.status === 'none') {
        return finish(
          { missingPlayer: res.query },
          { isEmpty: true, refusalReason: `I don't have a player called ${res.query} in this match.` }
        );
      }
      if (res.status === 'ambiguous') {
        for (const c of res.candidates) allowedNames.add(c);
        return finish(
          { candidates: res.candidates },
          { isEmpty: false, ambiguousCandidates: res.candidates }
        );
      }
      resolvedPlayer = res.player;
      allowedNames.add(resolvedPlayer);
    }
  }

  const scope: AskScope = params.scope ?? 'current';

  switch (intent) {
    case 'match_status': {
      const snap = buildMatchStatusPayload(match, state, order, gameBalls.length);
      return finish(snap.data, { isEmpty: snap.isEmpty });
    }

    case 'current_score': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const battingTeam = state.innings2 ? order.battingSecond : order.battingFirst;
      const bowlingTeam = state.innings2 ? order.battingFirst : order.battingSecond;
      return finish({
        battingTeam,
        bowlingTeam,
        innings: state.currentInnings,
        runs: activeInnings.runs,
        wickets: activeInnings.wickets,
        overs: activeInnings.overs,
        oversLimit: match.overs_limit,
        runRate: activeInnings.runRate,
        target: state.target
      });
    }

    case 'who_is_batting': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      if (state.gameComplete || activeInnings.status !== 'in_progress') {
        return finish({ inningsComplete: true }, { isEmpty: true });
      }
      const latest = gameBalls[gameBalls.length - 1];
      const batterLines = new Map(activeInnings.battingCard.map((b) => [b.name, b]));
      const activeBatters = activeInnings.battingCard.filter((b) => !b.out);
      const lastTwoNames = [latest.batter, latest.non_striker].filter(
        (name, idx, arr) => arr.indexOf(name) === idx && !batterLines.get(name)?.out
      );
      const crease =
        activeBatters.length > 0
          ? activeBatters
          : lastTwoNames.map((n) => batterLines.get(n)!).filter(Boolean);
      for (const b of crease) allowedNames.add(b.name);
      return finish({
        battingTeam: state.innings2 ? order.battingSecond : order.battingFirst,
        batters: crease.map((b) => ({ name: b.name, runs: b.runs, ballsFaced: b.ballsFaced }))
      });
    }

    case 'who_is_on_strike': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      if (state.gameComplete || activeInnings.status !== 'in_progress') {
        return finish({ inningsComplete: true }, { isEmpty: true });
      }
      const battingTeam = state.innings2 ? order.battingSecond : order.battingFirst;
      const activeBalls = ballInputs.filter((b) => b.innings === (state.innings2 ? 2 : 1));
      let striker: string;
      let nonStriker: string;
      try {
        const crease = reconstructCrease(activeBalls, battingTeam);
        striker = crease.striker;
        nonStriker = crease.nonStriker;
      } catch {
        const latest = gameBalls[gameBalls.length - 1];
        striker = latest.batter;
        nonStriker = latest.non_striker;
      }
      const cardMap = new Map(activeInnings.battingCard.map((b) => [b.name, b]));
      allowedNames.add(striker);
      allowedNames.add(nonStriker);
      return finish({
        battingTeam,
        striker,
        strikerRuns: cardMap.get(striker)?.runs ?? 0,
        strikerBalls: cardMap.get(striker)?.ballsFaced ?? 0,
        nonStriker
      });
    }

    case 'who_is_bowling': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      if (state.gameComplete || activeInnings.status !== 'in_progress') {
        return finish({ inningsComplete: true }, { isEmpty: true });
      }
      const latest = gameBalls[gameBalls.length - 1];
      const bowler = activeInnings.bowlingCard.find((b) => b.name === latest.bowler);
      allowedNames.add(latest.bowler);
      return finish({
        bowler: latest.bowler,
        overs: bowler?.overs ?? '0.0',
        runs: bowler?.runs ?? 0,
        wickets: bowler?.wickets ?? 0,
        economy: bowler?.economy ?? 0
      });
    }

    case 'best_player': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const batCards = [...state.innings1.battingCard, ...(state.innings2?.battingCard ?? [])];
      const bowlCards = [...state.innings1.bowlingCard, ...(state.innings2?.bowlingCard ?? [])];
      const maxRuns = batCards.length > 0 ? Math.max(...batCards.map((b) => b.runs)) : 0;
      const topBatters = batCards
        .filter((b) => b.runs === maxRuns)
        .map((b) => {
          allowedNames.add(b.name);
          return { name: b.name, runs: b.runs, ballsFaced: b.ballsFaced };
        });

      const maxWkts = bowlCards.length > 0 ? Math.max(...bowlCards.map((b) => b.wickets)) : 0;
      const topBowlers =
        maxWkts > 0
          ? bowlCards
              .filter((b) => b.wickets === maxWkts)
              .map((b) => {
                allowedNames.add(b.name);
                return { name: b.name, wickets: b.wickets, runs: b.runs };
              })
          : [];

      return finish({ topBatters, maxRuns, topBowlers, maxWkts });
    }

    case 'highest_score': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const cards = [...state.innings1.battingCard, ...(state.innings2?.battingCard ?? [])];
      if (cards.length === 0) return finish({}, { isEmpty: true });
      const maxRuns = Math.max(...cards.map((b) => b.runs));
      const leaders = cards
        .filter((b) => b.runs === maxRuns)
        .map((b) => {
          allowedNames.add(b.name);
          return { name: b.name, runs: b.runs, ballsFaced: b.ballsFaced, out: b.out };
        });
      return finish({ topRuns: maxRuns, leaders });
    }

    case 'top_scorer': {
      if (scope === 'all') {
        const res = await query<{
          batter: string;
          runs: string;
          balls_faced: string;
          games: string;
        }>(
          `SELECT batter,
                  SUM(runs_bat) AS runs,
                  COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide') AS balls_faced,
                  (SELECT COUNT(DISTINCT game_no) FROM balls WHERE match_id = $1) AS games
           FROM balls
           WHERE match_id = $1
           GROUP BY batter
           ORDER BY SUM(runs_bat) DESC, batter ASC`,
          [match.id]
        );
        if (res.rows.length === 0) {
          return finish(
            { scope: 'all', storedGames: 0 },
            { isEmpty: true, customBasedOn: 'All stored games (no balls yet)' }
          );
        }
        const storedGames = Number(res.rows[0].games);
        const topRuns = Number(res.rows[0].runs);
        const leaders = res.rows
          .filter((r) => Number(r.runs) === topRuns)
          .map((r) => ({ name: r.batter, runs: Number(r.runs), ballsFaced: Number(r.balls_faced) }));
        for (const l of leaders) allowedNames.add(l.name);
        return finish(
          { scope: 'all', storedGames, topRuns, leaders },
          { customBasedOn: `All ${storedGames} stored game(s)` }
        );
      }

      if (gameBalls.length === 0) return finish({ scope: 'current' }, { isEmpty: true });
      const cards =
        params.innings === 1
          ? state.innings1.battingCard
          : params.innings === 2
            ? (state.innings2?.battingCard ?? [])
            : [...state.innings1.battingCard, ...(state.innings2?.battingCard ?? [])];
      if (cards.length === 0) {
        return finish({ scope: 'current', innings: params.innings }, { isEmpty: true });
      }
      const maxRuns = Math.max(...cards.map((b) => b.runs));
      const leaders = cards
        .filter((b) => b.runs === maxRuns)
        .map((b) => ({ name: b.name, runs: b.runs, ballsFaced: b.ballsFaced }));
      for (const l of leaders) allowedNames.add(l.name);
      return finish({ scope: 'current', innings: params.innings ?? null, topRuns: maxRuns, leaders });
    }

    case 'top_wicket_taker': {
      if (scope === 'all') {
        const res = await query<{
          bowler: string;
          wickets: string;
          runs: string;
          games: string;
        }>(
          `SELECT bowler,
                  COUNT(*) FILTER (WHERE wicket = true AND wicket_kind IS DISTINCT FROM 'runout') AS wickets,
                  SUM(runs_bat + CASE WHEN extra_type IN ('wide','noball') THEN extra_runs ELSE 0 END) AS runs,
                  (SELECT COUNT(DISTINCT game_no) FROM balls WHERE match_id = $1) AS games
           FROM balls
           WHERE match_id = $1
           GROUP BY bowler
           ORDER BY COUNT(*) FILTER (WHERE wicket = true AND wicket_kind IS DISTINCT FROM 'runout') DESC, runs ASC, bowler ASC`,
          [match.id]
        );
        if (res.rows.length === 0 || Number(res.rows[0].wickets) === 0) {
          return finish(
            { scope: 'all', storedGames: 0 },
            { isEmpty: true, customBasedOn: 'All stored games' }
          );
        }
        const storedGames = Number(res.rows[0].games);
        const topWickets = Number(res.rows[0].wickets);
        const leaders = res.rows
          .filter((r) => Number(r.wickets) === topWickets)
          .map((r) => ({ name: r.bowler, wickets: Number(r.wickets), runs: Number(r.runs) }));
        for (const l of leaders) allowedNames.add(l.name);
        return finish(
          { scope: 'all', storedGames, topWickets, leaders },
          { customBasedOn: `All ${storedGames} stored game(s)` }
        );
      }

      if (gameBalls.length === 0) return finish({ scope: 'current' }, { isEmpty: true });
      const cards =
        params.innings === 1
          ? state.innings1.bowlingCard
          : params.innings === 2
            ? (state.innings2?.bowlingCard ?? [])
            : [...state.innings1.bowlingCard, ...(state.innings2?.bowlingCard ?? [])];
      const topWickets = cards.length > 0 ? Math.max(...cards.map((b) => b.wickets)) : 0;
      if (topWickets === 0) {
        return finish({ scope: 'current', innings: params.innings ?? null }, { isEmpty: true });
      }
      const leaders = cards
        .filter((b) => b.wickets === topWickets)
        .map((b) => ({ name: b.name, wickets: b.wickets, runs: b.runs, overs: b.overs }));
      for (const l of leaders) allowedNames.add(l.name);
      return finish({ scope: 'current', innings: params.innings ?? null, topWickets, leaders });
    }

    case 'batter_stats': {
      const player = resolvedPlayer!;
      const allBatters = [...state.innings1.battingCard, ...(state.innings2?.battingCard ?? [])];
      const found = allBatters.find((b) => b.name === player);
      if (!found) return finish({ player, hasBatted: false }, { isEmpty: true });
      return finish({
        player: found.name,
        runs: found.runs,
        ballsFaced: found.ballsFaced,
        fours: found.fours,
        sixes: found.sixes,
        out: found.out,
        wicketKind: found.wicketKind,
        strikeRate: found.strikeRate
      });
    }

    case 'strike_rate': {
      if (gameBalls.length === 0) return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      let targetName = resolvedPlayer;
      if (!targetName) {
        const latest = gameBalls[gameBalls.length - 1];
        targetName = latest.batter;
      }
      allowedNames.add(targetName);
      const found = [...state.innings1.battingCard, ...(state.innings2?.battingCard ?? [])].find(
        (b) => b.name === targetName
      );
      if (!found) return finish({ player: targetName, hasBatted: false }, { isEmpty: true });
      return finish({
        player: found.name,
        runs: found.runs,
        ballsFaced: found.ballsFaced,
        strikeRate: found.strikeRate
      });
    }

    case 'bowler_stats': {
      const player = resolvedPlayer!;
      const allBowlers = [...state.innings1.bowlingCard, ...(state.innings2?.bowlingCard ?? [])];
      const found = allBowlers.find((b) => b.name === player);
      if (!found) return finish({ player, hasBowled: false }, { isEmpty: true });
      return finish({
        player: found.name,
        overs: found.overs,
        legalBalls: found.legalBalls,
        runs: found.runs,
        wickets: found.wickets,
        economy: found.economy
      });
    }

    case 'economy': {
      if (gameBalls.length === 0) return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      let targetName = resolvedPlayer;
      if (!targetName) {
        const latest = gameBalls[gameBalls.length - 1];
        targetName = latest.bowler;
      }
      allowedNames.add(targetName);
      const found = [...state.innings1.bowlingCard, ...(state.innings2?.bowlingCard ?? [])].find(
        (b) => b.name === targetName
      );
      if (!found) return finish({ player: targetName, hasBowled: false }, { isEmpty: true });
      return finish({
        player: found.name,
        overs: found.overs,
        runs: found.runs,
        wickets: found.wickets,
        economy: found.economy
      });
    }

    case 'last_wicket': {
      const wicketBalls = gameBalls.filter((b) => b.wicket);
      if (wicketBalls.length === 0) return finish({}, { isEmpty: true });
      const lastW = wicketBalls[wicketBalls.length - 1];
      const playerOut = lastW.player_out ?? lastW.batter;
      allowedNames.add(playerOut);
      allowedNames.add(lastW.bowler);
      return finish({
        playerOut,
        wicketKind: lastW.wicket_kind ?? 'out',
        bowler: lastW.bowler,
        innings: lastW.innings,
        overLabel: formatOvers(lastW.inn_legal),
        teamRuns: lastW.inn_runs,
        teamWickets: lastW.inn_wickets
      });
    }

    case 'last_ball': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const last = gameBalls[gameBalls.length - 1];
      allowedNames.add(last.batter);
      allowedNames.add(last.bowler);
      if (last.player_out) allowedNames.add(last.player_out);
      return finish({
        overLabel: `${last.over_no}.${last.delivery}`,
        innings: last.innings,
        batter: last.batter,
        bowler: last.bowler,
        totalRuns: last.total_runs,
        runsBat: last.runs_bat,
        extraType: last.extra_type,
        wicket: last.wicket,
        wicketKind: last.wicket_kind,
        playerOut: last.player_out
      });
    }

    case 'over_runs': {
      const targetInnings = params.innings ?? state.currentInnings;
      const targetOver = params.over!;
      const overBalls = gameBalls.filter(
        (b) => b.innings === targetInnings && b.over_no === targetOver
      );
      if (overBalls.length === 0) {
        return finish({ innings: targetInnings, over: targetOver }, { isEmpty: true });
      }
      const runs = overBalls.reduce((sum, b) => sum + b.total_runs, 0);
      const wickets = overBalls.filter((b) => b.wicket).length;
      const bowlers = Array.from(new Set(overBalls.map((b) => b.bowler)));
      for (const bw of bowlers) allowedNames.add(bw);
      return finish({
        innings: targetInnings,
        over: targetOver,
        runs,
        wickets,
        deliveries: overBalls.length,
        bowlers
      });
    }

    case 'run_rate': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const battingTeam = state.innings2 ? order.battingSecond : order.battingFirst;
      return finish({
        battingTeam,
        innings: state.currentInnings,
        runRate: activeInnings.runRate,
        runs: activeInnings.runs,
        overs: activeInnings.overs
      });
    }

    case 'required_rate': {
      if (!state.target) return finish({}, { isEmpty: true });
      const inn2 = state.innings2;
      const runsScored = inn2 ? inn2.runs : 0;
      const legalUsed = inn2 ? inn2.legalBalls : 0;
      const runsNeeded = Math.max(0, state.target - runsScored);
      const ballsRemaining = Math.max(0, match.overs_limit * 6 - legalUsed);
      const reqRate = ballsRemaining === 0 ? 0 : runRate(runsNeeded, ballsRemaining);
      return finish({
        battingTeam: order.battingSecond,
        target: state.target,
        runsNeeded,
        ballsRemaining,
        requiredRate: reqRate,
        gameComplete: state.gameComplete
      });
    }

    case 'target': {
      if (!state.target) return finish({}, { isEmpty: true });
      return finish({
        chasingTeam: order.battingSecond,
        firstInningsRuns: state.innings1.runs,
        target: state.target
      });
    }

    case 'runs_needed': {
      if (!state.target) return finish({}, { isEmpty: true });
      const inn2 = state.innings2;
      const runsScored = inn2 ? inn2.runs : 0;
      const legalUsed = inn2 ? inn2.legalBalls : 0;
      const runsNeeded = Math.max(0, state.target - runsScored);
      const ballsRemaining = Math.max(0, match.overs_limit * 6 - legalUsed);
      return finish({
        chasingTeam: order.battingSecond,
        target: state.target,
        runsNeeded,
        ballsRemaining,
        gameComplete: state.gameComplete
      });
    }

    case 'balls_remaining': {
      if (state.gameComplete) {
        return finish({ gameComplete: true }, { isEmpty: true });
      }
      const battingTeam = state.innings2 ? order.battingSecond : order.battingFirst;
      const totalBalls = match.overs_limit * 6;
      const ballsLeft = Math.max(0, totalBalls - activeInnings.legalBalls);
      return finish({
        battingTeam,
        innings: state.currentInnings,
        ballsRemaining: ballsLeft,
        oversRemaining: formatOvers(ballsLeft),
        oversLimit: match.overs_limit
      });
    }

    case 'wickets_down': {
      const battingTeam = state.innings2 ? order.battingSecond : order.battingFirst;
      return finish({
        battingTeam,
        innings: state.currentInnings,
        wicketsDown: activeInnings.wickets,
        wicketsInHand: Math.max(0, 10 - activeInnings.wickets)
      });
    }

    case 'partnership': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      if (activeInnings.status !== 'in_progress') {
        return finish({ inningsComplete: true }, { isEmpty: true });
      }
      const currentInnNo = state.innings2 ? 2 : 1;
      const innRows = gameBalls.filter((b) => b.innings === currentInnNo);
      let startIdx = 0;
      for (let i = innRows.length - 1; i >= 0; i--) {
        if (innRows[i].wicket) {
          startIdx = i + 1;
          break;
        }
      }
      const standBalls = innRows.slice(startIdx);
      const standRuns = standBalls.reduce((sum, b) => sum + b.total_runs, 0);
      const standLegal = standBalls.filter((b) => isLegal(b.extra_type)).length;
      const latest = innRows[innRows.length - 1];
      const activeBatters = activeInnings.battingCard.filter((b) => !b.out).map((b) => b.name);
      const pair =
        activeBatters.length >= 2
          ? activeBatters.slice(0, 2)
          : [latest.batter, latest.non_striker];
      for (const n of pair) allowedNames.add(n);
      return finish({
        innings: currentInnNo,
        runs: standRuns,
        balls: standLegal,
        batters: pair
      });
    }

    case 'extras': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const innNo =
        params.innings === 2 && state.innings2
          ? 2
          : params.innings === 1
            ? 1
            : state.currentInnings;
      const innObj = innNo === 1 ? state.innings1 : (state.innings2 ?? state.innings1);
      return finish({
        innings: innNo,
        total: innObj.extras.total,
        wides: innObj.extras.wides,
        noBalls: innObj.extras.noBalls,
        byes: innObj.extras.byes,
        legByes: innObj.extras.legByes
      });
    }

    case 'fours_count': {
      if (gameBalls.length === 0) return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      const fours = resolvedPlayer
        ? gameBalls.filter((b) => b.batter === resolvedPlayer && b.runs_bat === 4).length
        : gameBalls.filter((b) => b.runs_bat === 4).length;
      return finish({ player: resolvedPlayer ?? null, fours });
    }

    case 'sixes_count': {
      if (gameBalls.length === 0) return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      const sixes = resolvedPlayer
        ? gameBalls.filter((b) => b.batter === resolvedPlayer && b.runs_bat === 6).length
        : gameBalls.filter((b) => b.runs_bat === 6).length;
      return finish({ player: resolvedPlayer ?? null, sixes });
    }

    case 'boundaries': {
      if (gameBalls.length === 0) return finish({}, { isEmpty: true });
      const subset = params.innings
        ? gameBalls.filter((b) => b.innings === params.innings)
        : gameBalls;
      if (subset.length === 0) return finish({ innings: params.innings }, { isEmpty: true });
      const fours = subset.filter((b) => b.runs_bat === 4).length;
      const sixes = subset.filter((b) => b.runs_bat === 6).length;
      return finish({
        innings: params.innings ?? null,
        fours,
        sixes,
        total: fours + sixes
      });
    }

    case 'dot_balls': {
      if (gameBalls.length === 0) return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      if (resolvedPlayer) {
        const battedDots = gameBalls.filter(
          (b) => b.batter === resolvedPlayer && b.total_runs === 0 && b.extra_type === null
        ).length;
        const bowledDots = gameBalls.filter(
          (b) => b.bowler === resolvedPlayer && b.total_runs === 0 && b.extra_type === null
        ).length;
        const hasBowled = gameBalls.some((b) => b.bowler === resolvedPlayer);
        const hasBatted = gameBalls.some((b) => b.batter === resolvedPlayer);
        return finish({
          player: resolvedPlayer,
          dots: hasBowled && !hasBatted ? bowledDots : battedDots,
          battedDots,
          bowledDots,
          role: hasBowled && !hasBatted ? 'bowler' : 'batter'
        });
      }
      const dots = gameBalls.filter((b) => b.total_runs === 0 && b.extra_type === null).length;
      return finish({ player: null, dots });
    }

    case 'match_result': {
      if (!state.gameComplete || !state.result) return finish({}, { isEmpty: true });
      if (state.result.winner) allowedNames.add(state.result.winner);
      return finish({ resultText: state.result.text, winner: state.result.winner });
    }

    case 'fall_of_wickets': {
      const innNo = params.innings ?? state.currentInnings;
      const innScore = innNo === 1 ? state.innings1 : state.innings2;
      if (!innScore || innScore.fallOfWickets.length === 0) {
        return finish({ innings: innNo }, { isEmpty: true });
      }
      for (const f of innScore.fallOfWickets) allowedNames.add(f.player);
      return finish({ innings: innNo, fallOfWickets: innScore.fallOfWickets });
    }

    case 'innings_summary': {
      const innNo = params.innings ?? state.currentInnings;
      const innScore = innNo === 1 ? state.innings1 : state.innings2;
      if (!innScore || innScore.legalBalls + innScore.extras.total === 0) {
        return finish({ innings: innNo }, { isEmpty: true });
      }
      const teamName = innNo === 1 ? order.battingFirst : order.battingSecond;
      const summaryFacts = computeInningsFacts(innScore, teamName, gameNo, innNo);
      if (summaryFacts.topScorer) allowedNames.add(summaryFacts.topScorer.name);
      if (summaryFacts.bestBowler) allowedNames.add(summaryFacts.bestBowler.name);
      if (summaryFacts.keyWicket) allowedNames.add(summaryFacts.keyWicket.player);
      return finish({
        innings: innNo,
        teamName,
        runs: innScore.runs,
        wickets: innScore.wickets,
        overs: innScore.overs,
        runRate: innScore.runRate,
        topScorer: summaryFacts.topScorer,
        bestBowler: summaryFacts.bestBowler
      });
    }

    case 'prediction_leaderboard_top': {
      const board = await getLeaderboardData(match.id, 3);
      if (board.leaderboard.length === 0) {
        return finish({}, { isEmpty: true, customBasedOn: 'Prediction leaderboard (no scored predictions yet)' });
      }
      const top = board.leaderboard.slice(0, 3).map((e) => {
        allowedNames.add(e.name);
        return { rank: e.rank, name: e.name, points: e.points };
      });
      return finish({ top }, { customBasedOn: 'Match prediction leaderboard (top 3)' });
    }
  }
}
