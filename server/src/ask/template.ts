/**
 * Deterministic template renderer converting computed Facts objects into grounded plain-English answers.
 * Used directly for empty/refusal states and as the safe fallback whenever LLM phrasing fails validation.
 */
import { Facts } from './types';

export const REFUSAL_SUFFIX =
  'Try: "What is the current score?", "Who is the top scorer?", "Who took the most wickets?", or "What happened on the last ball?"';

export function renderAnswer(facts: Facts): string {
  if (facts.refusalReason === 'unsupported') {
    return `I can only answer from this match's recorded data, such as scores, batters, bowlers, overs and wickets. ${REFUSAL_SUFFIX}`;
  }
  if (facts.refusalReason) {
    return facts.refusalReason;
  }
  if (facts.ambiguousCandidates && facts.ambiguousCandidates.length > 0) {
    return `Did you mean ${facts.ambiguousCandidates.join(' or ')}?`;
  }

  const d = facts.data;

  switch (facts.intent) {
    case 'current_score': {
      if (facts.isEmpty) return `No balls have been bowled yet in game ${facts.gameNo}.`;
      const targetPart =
        typeof d.target === 'number' ? ` Chasing target ${d.target}.` : '';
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

    case 'who_is_bowling': {
      if (facts.isEmpty) {
        return d.inningsComplete
          ? `No one is currently bowling because the innings in game ${facts.gameNo} has ended.`
          : `No bowler has delivered a ball yet in game ${facts.gameNo}.`;
      }
      return `${d.bowler} is bowling (${d.overs} overs, ${d.runs} runs, ${d.wickets} wickets, economy ${d.economy}).`;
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
      if (d.scope === 'all') {
        return `In the ${d.storedGames} stored games, top scorer: ${namesText}.`;
      }
      return `Top scorer in game ${facts.gameNo}: ${namesText}.`;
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
      if (d.scope === 'all') {
        return `In the ${d.storedGames} stored games, top wicket-taker: ${namesText}.`;
      }
      return `Top wicket-taker in game ${facts.gameNo}: ${namesText}.`;
    }

    case 'batter_stats': {
      if (facts.isEmpty) {
        return `${d.player} has not batted yet in game ${facts.gameNo}.`;
      }
      const status = d.out ? `out (${d.wicketKind ?? 'out'})` : 'not out';
      return `${d.player}: ${d.runs} runs off ${d.ballsFaced} balls (${d.fours} fours, ${d.sixes} sixes, strike rate ${d.strikeRate}), ${status}.`;
    }

    case 'bowler_stats': {
      if (facts.isEmpty) {
        return `${d.player} has not bowled yet in game ${facts.gameNo}.`;
      }
      return `${d.player}: ${d.overs} overs, ${d.runs} runs conceded, ${d.wickets} wickets, economy ${d.economy}.`;
    }

    case 'last_wicket': {
      if (facts.isEmpty) {
        return `No wicket has fallen yet in game ${facts.gameNo}.`;
      }
      return `Last wicket in game ${facts.gameNo}: ${d.playerOut} (${d.wicketKind}) off ${d.bowler} at ${d.overLabel} overs (${d.teamRuns}/${d.teamWickets}).`;
    }

    case 'last_ball': {
      if (facts.isEmpty) {
        return `No ball has been bowled yet in game ${facts.gameNo}.`;
      }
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
      if (topScorer) {
        parts.push(`Top scorer: ${topScorer.name} (${topScorer.runs} off ${topScorer.ballsFaced})`);
      }
      const bestBowler = d.bestBowler as { name: string; wickets: number; runs: number } | null;
      if (bestBowler) {
        parts.push(`Best bowler: ${bestBowler.name} (${bestBowler.wickets}/${bestBowler.runs})`);
      }
      return `${parts.join('. ')}.`;
    }

    case 'prediction_leaderboard_top': {
      if (facts.isEmpty) {
        return 'No scored predictions yet on this match leaderboard.';
      }
      const top = d.top as Array<{ rank: number; name: string; points: number }>;
      return `Top prediction leaders: ${top
        .map((t) => `#${t.rank} ${t.name} (${t.points} pts)`)
        .join(', ')}.`;
    }

    case 'unsupported':
      return `I can only answer from this match's recorded data, such as scores, batters, bowlers, overs and wickets. ${REFUSAL_SUFFIX}`;
  }
}
