/**
 * Computes typed match facts from stored PostgreSQL balls and leaderboard tables for every Ask intent.
 * Populates exact allowedNumbers and allowedNames sets so downstream validators catch any hallucination.
 */
import { query } from '../db';
import { ballRowToInput } from '../domain/dto';
import { formatOvers, runRate } from '../domain/ball';
import { computeMatchState } from '../domain/score';
import { BallRow, MatchRow, MatchState } from '../domain/types';
import { getLeaderboardData } from '../predictions/repo';
import { battingOrderForGame } from '../sim/squads';
import { computeInningsFacts } from '../summary/facts';
import { resolvePlayerName } from './playerResolver';
import { AskClassification, AskScope, Facts } from './types';

function addNumbersFromValue(val: unknown, target: Set<string>): void {
  if (typeof val === 'number' && Number.isFinite(val)) {
    target.add(String(val));
    if (!Number.isInteger(val)) {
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
    for (const v of Object.values(val)) {
      addNumbersFromValue(v, target);
    }
  }
}

export interface FactsBuildContext {
  match: MatchRow;
  gameBalls: BallRow[];
  roster: readonly string[];
}

export async function buildFactsForIntent(
  classification: AskClassification,
  ctx: FactsBuildContext
): Promise<Facts> {
  const { match, gameBalls, roster } = ctx;
  const gameNo = match.current_game_no;
  const order = battingOrderForGame(match.team_a, match.team_b, gameNo);
  const state: MatchState = computeMatchState(gameBalls.map(ballRowToInput), {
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

  const finish = (
    data: Record<string, unknown>,
    opts: { isEmpty?: boolean; refusalReason?: string; ambiguousCandidates?: string[]; customBasedOn?: string } = {}
  ): Facts => {
    addNumbersFromValue(data, allowedNumbers);
    return {
      intent: classification.intent,
      gameNo,
      basedOn: opts.customBasedOn ?? basedOn,
      isEmpty: opts.isEmpty ?? false,
      refusalReason: opts.refusalReason,
      ambiguousCandidates: opts.ambiguousCandidates,
      data,
      allowedNumbers,
      allowedNames
    };
  };

  const { intent, params } = classification;
  if (intent === 'unsupported') {
    return finish({}, { isEmpty: true, refusalReason: 'unsupported' });
  }

  // Validate innings parameter when given.
  if (params.innings !== undefined && params.innings !== 1 && params.innings !== 2) {
    return finish({}, { isEmpty: true, refusalReason: 'Innings must be 1 or 2.' });
  }

  // Validate over parameter when needed.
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

  // Player-scoped intents resolve player name against roster first.
  let resolvedPlayer: string | undefined;
  if (
    intent === 'batter_stats' ||
    intent === 'bowler_stats' ||
    ((intent === 'fours_count' || intent === 'sixes_count') && params.player)
  ) {
    const rawName = params.player ?? '';
    if (!rawName) {
      return finish({}, { isEmpty: true, refusalReason: 'Please name a player in this match.' });
    }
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

  const scope: AskScope = params.scope ?? 'current';

  switch (intent) {
    case 'current_score': {
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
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
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
      if (state.gameComplete || activeInnings.status !== 'in_progress') {
        return finish({ inningsComplete: true }, { isEmpty: true });
      }
      const latest = gameBalls[gameBalls.length - 1];
      const batterLines = new Map(activeInnings.battingCard.map((b) => [b.name, b]));
      const activeBatters = activeInnings.battingCard.filter((b) => !b.out);
      const lastTwoNames = [latest.batter, latest.non_striker].filter(
        (name, idx, arr) => arr.indexOf(name) === idx && !batterLines.get(name)?.out
      );
      const crease = activeBatters.length > 0 ? activeBatters : lastTwoNames.map((n) => batterLines.get(n)!).filter(Boolean);
      for (const b of crease) allowedNames.add(b.name);
      return finish({
        battingTeam: state.innings2 ? order.battingSecond : order.battingFirst,
        batters: crease.map((b) => ({
          name: b.name,
          runs: b.runs,
          ballsFaced: b.ballsFaced
        }))
      });
    }

    case 'who_is_bowling': {
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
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
          return finish({ scope: 'all', storedGames: 0 }, { isEmpty: true, customBasedOn: 'All stored games (no balls yet)' });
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

      if (gameBalls.length === 0) {
        return finish({ scope: 'current' }, { isEmpty: true });
      }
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
          return finish({ scope: 'all', storedGames: 0 }, { isEmpty: true, customBasedOn: 'All stored games' });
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

      if (gameBalls.length === 0) {
        return finish({ scope: 'current' }, { isEmpty: true });
      }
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
      if (!found) {
        return finish({ player, hasBatted: false }, { isEmpty: true });
      }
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

    case 'bowler_stats': {
      const player = resolvedPlayer!;
      const allBowlers = [...state.innings1.bowlingCard, ...(state.innings2?.bowlingCard ?? [])];
      const found = allBowlers.find((b) => b.name === player);
      if (!found) {
        return finish({ player, hasBowled: false }, { isEmpty: true });
      }
      return finish({
        player: found.name,
        overs: found.overs,
        legalBalls: found.legalBalls,
        runs: found.runs,
        wickets: found.wickets,
        economy: found.economy
      });
    }

    case 'last_wicket': {
      const wicketBalls = gameBalls.filter((b) => b.wicket);
      if (wicketBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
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
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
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
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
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
      if (!state.target) {
        return finish({}, { isEmpty: true });
      }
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
      if (!state.target) {
        return finish({}, { isEmpty: true });
      }
      return finish({
        chasingTeam: order.battingSecond,
        firstInningsRuns: state.innings1.runs,
        target: state.target
      });
    }

    case 'extras': {
      if (gameBalls.length === 0) {
        return finish({}, { isEmpty: true });
      }
      const targetInn = params.innings === 2 && state.innings2 ? state.innings2 : activeInnings;
      const innNo = params.innings === 2 && state.innings2 ? 2 : params.innings === 1 ? 1 : state.currentInnings;
      const innObj = innNo === 1 ? state.innings1 : targetInn;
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
      if (gameBalls.length === 0) {
        return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      }
      if (resolvedPlayer) {
        const fours = gameBalls.filter((b) => b.batter === resolvedPlayer && b.runs_bat === 4).length;
        return finish({ player: resolvedPlayer, fours });
      }
      const fours = gameBalls.filter((b) => b.runs_bat === 4).length;
      return finish({ player: null, fours });
    }

    case 'sixes_count': {
      if (gameBalls.length === 0) {
        return finish({ player: resolvedPlayer ?? null }, { isEmpty: true });
      }
      if (resolvedPlayer) {
        const sixes = gameBalls.filter((b) => b.batter === resolvedPlayer && b.runs_bat === 6).length;
        return finish({ player: resolvedPlayer, sixes });
      }
      const sixes = gameBalls.filter((b) => b.runs_bat === 6).length;
      return finish({ player: null, sixes });
    }

    case 'match_result': {
      if (!state.gameComplete || !state.result) {
        return finish({}, { isEmpty: true });
      }
      if (state.result.winner) allowedNames.add(state.result.winner);
      return finish({
        resultText: state.result.text,
        winner: state.result.winner
      });
    }

    case 'fall_of_wickets': {
      const innNo = params.innings ?? state.currentInnings;
      const innScore = innNo === 1 ? state.innings1 : state.innings2;
      if (!innScore || innScore.fallOfWickets.length === 0) {
        return finish({ innings: innNo }, { isEmpty: true });
      }
      for (const f of innScore.fallOfWickets) allowedNames.add(f.player);
      return finish({
        innings: innNo,
        fallOfWickets: innScore.fallOfWickets
      });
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
        return {
          rank: e.rank,
          name: e.name,
          points: e.points
        };
      });
      return finish(
        { top },
        { customBasedOn: 'Match prediction leaderboard (top 3)' }
      );
    }
  }
}
