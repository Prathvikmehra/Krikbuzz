/**
 * Deterministic template renderer converting computed Facts into grounded plain-English answers.
 * Handles all 33 intents, ties, empty states, prediction snapshots, and keyword-ranked refusals.
 */
import { Facts } from './types';

const EXAMPLE_POOL: readonly { q: string; keywords: string[] }[] = [
  { q: 'Who is winning?', keywords: ['win', 'winning', 'lead', 'ahead', 'status', 'match', 'team'] },
  { q: 'What is the current score?', keywords: ['score', 'runs', 'current', 'total', 'match', 'kitne'] },
  { q: 'Who is the best player?', keywords: ['best', 'player', 'mvp', 'star', 'top', 'khiladi'] },
  { q: 'Who is the top scorer?', keywords: ['top', 'scorer', 'runs', 'batter', 'batsman'] },
  { q: 'Who took the most wickets?', keywords: ['wicket', 'wickets', 'bowler', 'most', 'top'] },
  { q: 'How many balls left?', keywords: ['balls', 'overs', 'left', 'remaining', 'time'] },
  { q: 'What is the current partnership?', keywords: ['partnership', 'stand', 'batters', 'runs'] },
  { q: 'What happened on the last ball?', keywords: ['last', 'ball', 'delivery', 'previous'] },
  { q: 'What is the target?', keywords: ['target', 'chase', 'win', 'needed', 'runs'] },
  { q: 'Who leads the prediction leaderboard?', keywords: ['prediction', 'leaderboard', 'points', 'rank'] }
];

export function pickClosestExamples(questionTokens: readonly string[] = []): string[] {
  const tokenSet = new Set(questionTokens);
  const scored = EXAMPLE_POOL.map((item, idx) => {
    let overlap = 0;
    for (const kw of item.keywords) {
      if (tokenSet.has(kw)) overlap += 1;
    }
    return { q: item.q, overlap, idx };
  });
  scored.sort((a, b) => b.overlap - a.overlap || a.idx - b.idx);
  return scored.slice(0, 3).map((s) => `"${s.q}"`);
}

function renderMatchStatusSnapshot(d: Record<string, unknown>, isEmpty: boolean, gameNo: number): string {
  if (isEmpty || d.phase === 'not_started') {
    return `No balls have been bowled yet in game ${gameNo}.`;
  }
  if (d.phase === 'complete') {
    return String(d.resultText);
  }
  if (d.phase === 'chase') {
    return `${d.battingFirst} scored ${d.firstRuns}. ${d.battingSecond} are ${d.runs}/${d.wickets} after ${d.overs} overs and need ${d.needed} more from ${d.ballsLeft} balls (required rate ${d.requiredRate}).`;
  }
  if (d.phase === 'innings_break') {
    return `${d.battingFirst} scored ${d.firstRuns}/${d.firstWickets} in ${d.firstOvers} overs. ${d.battingSecond} need ${d.target} to win.`;
  }
  return `${d.battingFirst} are ${d.runs}/${d.wickets} after ${d.overs} overs (run rate ${d.runRate}).`;
}

export function renderAnswer(facts: Facts): string {
  if (facts.refusalReason === 'prediction') {
    const snap = renderMatchStatusSnapshot(facts.data, facts.isEmpty, facts.gameNo);
    return `I can't predict results, but here is where the match stands: ${snap}`;
  }
  if (facts.refusalReason === 'unsupported') {
    const examples = pickClosestExamples(facts.questionTokens);
    return `I can only answer from this match's recorded data, such as scores, batters, bowlers, overs and wickets. Try: ${examples.join(', ')}.`;
  }
  if (facts.refusalReason) {
    return facts.refusalReason;
  }
  if (facts.ambiguousCandidates && facts.ambiguousCandidates.length > 0) {
    return `Did you mean ${facts.ambiguousCandidates.join(' or ')}?`;
  }

  const d = facts.data;

  switch (facts.intent) {
    case 'match_status':
      return renderMatchStatusSnapshot(d, facts.isEmpty, facts.gameNo);

    case 'current_score': {
      if (facts.isEmpty) return `No balls have been bowled yet in game ${facts.gameNo}.`;
      const targetPart = typeof d.target === 'number' ? ` Chasing target ${d.target}.` : '';
      return `${d.battingTeam} are ${d.runs}/${d.wickets} after ${d.overs} overs (run rate ${d.runRate}).${targetPart}`;
    }

    case 'who_is_batting': {
      if (facts.isEmpty) {
        return d.inningsComplete
          ? `The current innings in game ${facts.gameNo} has ended.`
          : `No batters have come to the crease yet in game ${facts.gameNo}.`;
      }
      const batters = d.batters as Array<{ name: string; runs: number; ballsFaced: number }>;
      return `At the crease for ${d.battingTeam}: ${batters
        .map((b) => `${b.name} (${b.runs} off ${b.ballsFaced} balls)`)
        .join(' and ')}.`;
    }

    case 'who_is_on_strike': {
      if (facts.isEmpty) {
        return d.inningsComplete
          ? `No one is on strike because the innings in game ${facts.gameNo} has ended.`
          : `No batters are at the crease yet in game ${facts.gameNo}.`;
      }
      return `${d.striker} is on strike (${d.strikerRuns} off ${d.strikerBalls} balls), with ${d.nonStriker} at the non-striker's end.`;
    }

    case 'who_is_bowling': {
      if (facts.isEmpty) {
        return d.inningsComplete
          ? `No one is currently bowling because the innings in game ${facts.gameNo} has ended.`
          : `No bowler has delivered a ball yet in game ${facts.gameNo}.`;
      }
      return `${d.bowler} is bowling (${d.overs} overs, ${d.runs} runs, ${d.wickets} wickets, economy ${d.economy}).`;
    }

    case 'best_player': {
      if (facts.isEmpty) {
        return `No balls have been bowled yet in game ${facts.gameNo}.`;
      }
      const topBatters = d.topBatters as Array<{ name: string; runs: number; ballsFaced: number }>;
      const topBowlers = d.topBowlers as Array<{ name: string; wickets: number; runs: number }>;
      const batPart =
        topBatters.length === 1
          ? `Top run-scorer: ${topBatters[0].name} (${topBatters[0].runs} off ${topBatters[0].ballsFaced})`
          : `Top run-scorer: ${topBatters.map((b) => b.name).join(' and ')} (${d.maxRuns} each)`;
      const bowlPart =
        topBowlers.length === 0
          ? 'Leading wicket-taker: no bowler wickets yet'
          : topBowlers.length === 1
            ? `Leading wicket-taker: ${topBowlers[0].name} (${topBowlers[0].wickets}/${topBowlers[0].runs})`
            : `Leading wicket-taker: ${topBowlers.map((b) => `${b.name} (${b.wickets}/${b.runs})`).join(' and ')}`;
      return `${batPart}. ${bowlPart}. I don't rate players beyond the numbers.`;
    }

    case 'highest_score': {
      if (facts.isEmpty) return `No runs have been scored yet in game ${facts.gameNo}.`;
      const leaders = d.leaders as Array<{ name: string; runs: number; ballsFaced: number }>;
      return leaders.length === 1
        ? `Highest individual score in game ${facts.gameNo}: ${leaders[0].name} with ${leaders[0].runs} runs off ${leaders[0].ballsFaced} balls.`
        : `Highest individual score in game ${facts.gameNo}: ${leaders.map((l) => l.name).join(' and ')}, ${d.topRuns} runs each.`;
    }

    case 'top_scorer': {
      if (facts.isEmpty) {
        return d.scope === 'all'
          ? 'No runs have been scored yet across the stored games.'
          : `No runs have been scored yet in game ${facts.gameNo}.`;
      }
      const leaders = d.leaders as Array<{ name: string; runs: number; ballsFaced: number }>;
      const namesText =
        leaders.length === 1
          ? `${leaders[0].name} leads with ${d.topRuns} runs (${leaders[0].ballsFaced} balls)`
          : `${leaders.map((l) => l.name).join(' and ')}, ${d.topRuns} runs each`;
      return d.scope === 'all'
        ? `In the ${d.storedGames} stored games, top scorer: ${namesText}.`
        : `Top scorer in game ${facts.gameNo}: ${namesText}.`;
    }

    case 'top_wicket_taker': {
      if (facts.isEmpty) {
        return d.scope === 'all'
          ? 'No bowler wickets have fallen yet across the stored games.'
          : `No bowler wickets have fallen yet in game ${facts.gameNo}.`;
      }
      const leaders = d.leaders as Array<{ name: string; wickets: number }>;
      const unit = Number(d.topWickets) === 1 ? 'wicket' : 'wickets';
      const namesText =
        leaders.length === 1
          ? `${leaders[0].name} leads with ${d.topWickets} ${unit}`
          : `${leaders.map((l) => l.name).join(' and ')}, ${d.topWickets} ${unit} each`;
      return d.scope === 'all'
        ? `In the ${d.storedGames} stored games, top wicket-taker: ${namesText}.`
        : `Top wicket-taker in game ${facts.gameNo}: ${namesText}.`;
    }

    case 'batter_stats': {
      if (facts.isEmpty) return `${d.player} has not batted yet in game ${facts.gameNo}.`;
      const status = d.out ? `out (${d.wicketKind ?? 'out'})` : 'not out';
      return `${d.player}: ${d.runs} runs off ${d.ballsFaced} balls (${d.fours} fours, ${d.sixes} sixes, strike rate ${d.strikeRate}), ${status}.`;
    }

    case 'strike_rate': {
      if (facts.isEmpty) {
        return d.player
          ? `${d.player} has not batted yet in game ${facts.gameNo}.`
          : `No balls have been bowled yet in game ${facts.gameNo}.`;
      }
      return `${d.player} has a strike rate of ${d.strikeRate} (${d.runs} runs off ${d.ballsFaced} balls).`;
    }

    case 'bowler_stats': {
      if (facts.isEmpty) return `${d.player} has not bowled yet in game ${facts.gameNo}.`;
      return `${d.player}: ${d.overs} overs, ${d.runs} runs conceded, ${d.wickets} wickets, economy ${d.economy}.`;
    }

    case 'economy': {
      if (facts.isEmpty) {
        return d.player
          ? `${d.player} has not bowled yet in game ${facts.gameNo}.`
          : `No balls have been bowled yet in game ${facts.gameNo}.`;
      }
      return `${d.player} has an economy rate of ${d.economy} (${d.runs} runs in ${d.overs} overs, ${d.wickets} wickets).`;
    }

    case 'last_wicket': {
      if (facts.isEmpty) return `No wicket has fallen yet in game ${facts.gameNo}.`;
      return `Last wicket in game ${facts.gameNo}: ${d.playerOut} (${d.wicketKind}) off ${d.bowler} at ${d.overLabel} overs (${d.teamRuns}/${d.teamWickets}).`;
    }

    case 'last_ball': {
      if (facts.isEmpty) return `No ball has been bowled yet in game ${facts.gameNo}.`;
      const wicketPart = d.wicket ? ` WICKET: ${d.playerOut} (${d.wicketKind}).` : '';
      const extraPart = d.extraType ? ` (${d.extraType})` : '';
      return `Last ball (${d.overLabel}): ${d.bowler} to ${d.batter}, ${d.totalRuns} runs${extraPart}.${wicketPart}`;
    }

    case 'over_runs': {
      if (facts.isEmpty) {
        return `Over ${d.over} of innings ${d.innings} has not been bowled yet in game ${facts.gameNo}.`;
      }
      return `Innings ${d.innings}, over ${d.over}: ${d.runs} runs and ${d.wickets} wicket(s) (${d.deliveries} deliveries, bowled by ${(d.bowlers as string[]).join(', ')}).`;
    }

    case 'run_rate': {
      if (facts.isEmpty) return `No balls have been bowled yet in game ${facts.gameNo}.`;
      return `${d.battingTeam} current run rate is ${d.runRate} (${d.runs} runs in ${d.overs} overs).`;
    }

    case 'required_rate': {
      if (facts.isEmpty) {
        return `No chase target is set yet in game ${facts.gameNo} (innings 1 is still in progress).`;
      }
      if (d.gameComplete || Number(d.runsNeeded) === 0) {
        return `${d.battingTeam} already reached target ${d.target}.`;
      }
      return `${d.battingTeam} need ${d.runsNeeded} runs from ${d.ballsRemaining} balls (required rate ${d.requiredRate}).`;
    }

    case 'target': {
      if (facts.isEmpty) {
        return `No target has been set yet in game ${facts.gameNo} (innings 1 is still in progress).`;
      }
      return `${d.chasingTeam} need ${d.target} runs to win after ${d.firstInningsRuns} in innings 1.`;
    }

    case 'runs_needed': {
      if (facts.isEmpty) {
        return `No chase target is set yet in game ${facts.gameNo} (innings 1 is still in progress).`;
      }
      if (d.gameComplete || Number(d.runsNeeded) === 0) {
        return `${d.chasingTeam} already reached target ${d.target}.`;
      }
      return `${d.chasingTeam} need ${d.runsNeeded} more runs from ${d.ballsRemaining} balls to reach ${d.target}.`;
    }

    case 'balls_remaining': {
      if (facts.isEmpty) {
        return `Game ${facts.gameNo} is complete with 0 balls remaining.`;
      }
      return `${d.ballsRemaining} legal balls (${d.oversRemaining} overs) remaining in innings ${d.innings} for ${d.battingTeam}.`;
    }

    case 'wickets_down':
      return `${d.battingTeam} have lost ${d.wicketsDown} wicket(s) (${d.wicketsInHand} wickets in hand) in innings ${d.innings}.`;

    case 'partnership': {
      if (facts.isEmpty) {
        return d.inningsComplete
          ? `No active partnership because the innings in game ${facts.gameNo} has ended.`
          : `No balls have been bowled yet in game ${facts.gameNo}.`;
      }
      const batters = d.batters as string[];
      return `Current partnership in innings ${d.innings}: ${d.runs} runs off ${d.balls} balls between ${batters.join(' and ')}.`;
    }

    case 'extras': {
      if (facts.isEmpty) return `No extras conceded yet in game ${facts.gameNo}.`;
      return `Innings ${d.innings} extras: ${d.total} (wides ${d.wides}, no-balls ${d.noBalls}, byes ${d.byes}, leg-byes ${d.legByes}).`;
    }

    case 'fours_count': {
      if (facts.isEmpty) {
        return d.player
          ? `${d.player} has hit 0 fours in game ${facts.gameNo}.`
          : `No fours have been hit yet in game ${facts.gameNo}.`;
      }
      return d.player
        ? `${d.player} has hit ${d.fours} four(s) in game ${facts.gameNo}.`
        : `${d.fours} four(s) have been hit in game ${facts.gameNo}.`;
    }

    case 'sixes_count': {
      if (facts.isEmpty) {
        return d.player
          ? `${d.player} has hit 0 sixes in game ${facts.gameNo}.`
          : `No sixes have been hit yet in game ${facts.gameNo}.`;
      }
      return d.player
        ? `${d.player} has hit ${d.sixes} six(es) in game ${facts.gameNo}.`
        : `${d.sixes} six(es) have been hit in game ${facts.gameNo}.`;
    }

    case 'boundaries': {
      if (facts.isEmpty) return `No boundaries have been hit yet in game ${facts.gameNo}.`;
      const scopeLabel = d.innings ? `innings ${d.innings}` : `game ${facts.gameNo}`;
      return `${d.total} boundaries in ${scopeLabel}: ${d.fours} fours and ${d.sixes} sixes.`;
    }

    case 'dot_balls': {
      if (facts.isEmpty) {
        return d.player
          ? `${d.player} has 0 dot balls in game ${facts.gameNo}.`
          : `No dot balls bowled yet in game ${facts.gameNo}.`;
      }
      return d.player
        ? `${d.player} (${d.role}): ${d.dots} dot ball(s) in game ${facts.gameNo}.`
        : `${d.dots} dot ball(s) have been bowled in game ${facts.gameNo}.`;
    }

    case 'match_result': {
      if (facts.isEmpty) {
        return `Game ${facts.gameNo} is still in progress and does not have a final result yet.`;
      }
      return String(d.resultText);
    }

    case 'fall_of_wickets': {
      if (facts.isEmpty) {
        return `No wickets have fallen yet in innings ${d.innings} of game ${facts.gameNo}.`;
      }
      const fow = d.fallOfWickets as Array<{
        wicket: number;
        runs: number;
        player: string;
        over: string;
      }>;
      return `Innings ${d.innings} fall of wickets: ${fow
        .map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.over} ov)`)
        .join(', ')}.`;
    }

    case 'innings_summary': {
      if (facts.isEmpty) {
        return `Innings ${d.innings} of game ${facts.gameNo} has not started yet.`;
      }
      const parts = [
        `${d.teamName} scored ${d.runs}/${d.wickets} in ${d.overs} overs (RR ${d.runRate})`
      ];
      const topScorer = d.topScorer as { name: string; runs: number; ballsFaced: number } | null;
      if (topScorer) parts.push(`Top scorer: ${topScorer.name} (${topScorer.runs} off ${topScorer.ballsFaced})`);
      const bestBowler = d.bestBowler as { name: string; wickets: number; runs: number } | null;
      if (bestBowler) parts.push(`Best bowler: ${bestBowler.name} (${bestBowler.wickets}/${bestBowler.runs})`);
      return `${parts.join('. ')}.`;
    }

    case 'prediction_leaderboard_top': {
      if (facts.isEmpty) return 'No scored predictions yet on this match leaderboard.';
      const top = d.top as Array<{ rank: number; name: string; points: number }>;
      return `Top prediction leaders: ${top.map((t) => `#${t.rank} ${t.name} (${t.points} pts)`).join(', ')}.`;
    }

    case 'unsupported': {
      const examples = pickClosestExamples(facts.questionTokens);
      return `I can only answer from this match's recorded data, such as scores, batters, bowlers, overs and wickets. Try: ${examples.join(', ')}.`;
    }
  }
}
