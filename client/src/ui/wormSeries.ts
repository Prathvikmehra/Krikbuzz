/**
 * Pure run-rate worm chart series builder transforming current-game balls and MatchState into SVG/table data.
 * Computes cumulative runs per over (0..oversLimit), wicket markers, chase target, and screen-reader summary.
 */
import { BallDto, MatchState } from '@domain/types';

export interface WormPoint {
  over: number;
  runs: number;
}

export interface WormWicketMarker {
  over: number;
  wickets: number;
  inOver: number;
  runs: number;
}

export interface WormInningsSeries {
  innings: 1 | 2;
  teamName: string;
  runs: number;
  wickets: number;
  oversLabel: string;
  oversCount: number;
  points: WormPoint[];
  wicketMarkers: WormWicketMarker[];
}

export interface WormChartData {
  oversLimit: number;
  maxRuns: number;
  target: number | null;
  innings1: WormInningsSeries;
  innings2: WormInningsSeries | null;
  summaryText: string;
}

export interface WormSeriesInput {
  balls: readonly BallDto[];
  oversLimit: number;
  matchState: MatchState;
  battingFirst?: string;
  battingSecond?: string;
}

function buildInningsSeries(
  inningsNo: 1 | 2,
  teamName: string,
  balls: readonly BallDto[],
  totalRuns: number,
  totalWickets: number,
  oversLabel: string
): WormInningsSeries {
  const innBalls = balls.filter((b) => b.innings === inningsNo);
  const runsByOver = new Map<number, number>();
  const wicketsByOver = new Map<number, number>();
  let maxOver = 0;

  for (const b of innBalls) {
    if (b.over > maxOver) maxOver = b.over;
    runsByOver.set(b.over, (runsByOver.get(b.over) ?? 0) + b.totalRuns);
    if (b.wicket) {
      wicketsByOver.set(b.over, (wicketsByOver.get(b.over) ?? 0) + 1);
    }
  }

  const points: WormPoint[] = [{ over: 0, runs: 0 }];
  const wicketMarkers: WormWicketMarker[] = [];
  let cumRuns = 0;
  let cumWickets = 0;

  for (let over = 1; over <= maxOver; over++) {
    cumRuns += runsByOver.get(over) ?? 0;
    points.push({ over, runs: cumRuns });
    const wInOver = wicketsByOver.get(over) ?? 0;
    if (wInOver > 0) {
      cumWickets += wInOver;
      wicketMarkers.push({ over, wickets: cumWickets, inOver: wInOver, runs: cumRuns });
    }
  }

  return {
    innings: inningsNo,
    teamName,
    runs: totalRuns,
    wickets: totalWickets,
    oversLabel,
    oversCount: maxOver,
    points,
    wicketMarkers
  };
}

function formatInningsSummary(label: string, s: WormInningsSeries): string {
  const runUnit = s.runs === 1 ? 'run' : 'runs';
  const ovUnit = s.oversLabel === '1.0' ? 'over' : 'overs';
  return `${label}: ${s.runs} ${runUnit} after ${s.oversLabel} ${ovUnit}`;
}

export function wormSeries(input: WormSeriesInput): WormChartData {
  const oversLimit = Math.max(1, input.oversLimit);
  const team1 = input.battingFirst || 'Innings 1';
  const team2 = input.battingSecond || 'Innings 2';

  const i1 = buildInningsSeries(
    1,
    team1,
    input.balls,
    input.matchState.innings1.runs,
    input.matchState.innings1.wickets,
    input.matchState.innings1.overs
  );

  const hasInn2 = input.matchState.innings2 !== null;
  const i2 = hasInn2
    ? buildInningsSeries(
        2,
        team2,
        input.balls,
        input.matchState.innings2!.runs,
        input.matchState.innings2!.wickets,
        input.matchState.innings2!.overs
      )
    : null;

  const target = hasInn2 ? input.matchState.target : null;
  const maxInn1 = i1.points.reduce((m, p) => Math.max(m, p.runs), 0);
  const maxInn2 = i2 ? i2.points.reduce((m, p) => Math.max(m, p.runs), 0) : 0;
  const maxRuns = Math.max(10, maxInn1, maxInn2, target ?? 0);

  const parts = [formatInningsSummary('Innings 1', i1)];
  if (i2) {
    parts.push(formatInningsSummary('innings 2', i2));
  }
  const summaryText = parts.join('; ');

  return {
    oversLimit,
    maxRuns,
    target,
    innings1: i1,
    innings2: i2,
    summaryText
  };
}
