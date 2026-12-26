/**
 * Pure newest-first grouping of delivery rows by (innings, over) capped at 200 rows.
 * Uses the shared domain scoring helpers so over run totals match the official scorecard.
 */
import { isLegal, totalRuns } from '@domain/ball';
import type { BallDto, MatchState } from '@domain/types';
import { dtoToBallInput } from '../format';

export interface OverGroup {
  key: string;
  innings: 1 | 2;
  over: number;
  runs: number;
  legalBalls: number;
  inProgress: boolean;
  endScore: { runs: number; wickets: number };
  balls: BallDto[];
}

export function groupBallsByOver(
  balls: readonly BallDto[],
  matchState: MatchState | null,
  maxRows = 200
): OverGroup[] {
  if (balls.length === 0) return [];
  const sliced = balls.slice(-maxRows);

  // Build map in chronological order first so each group's latest ball supplies endScore.
  const groups = new Map<string, OverGroup>();
  for (const ball of sliced) {
    const key = `${ball.innings}-${ball.over}`;
    const input = dtoToBallInput(ball);
    const ballRuns = totalRuns(input);
    const legalInc = isLegal(ball.extraType) ? 1 : 0;

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        innings: ball.innings,
        over: ball.over,
        runs: 0,
        legalBalls: 0,
        inProgress: false,
        endScore: { runs: ball.score.runs, wickets: ball.score.wickets },
        balls: []
      };
      groups.set(key, group);
    }

    group.runs += ballRuns;
    group.legalBalls += legalInc;
    group.endScore = { runs: ball.score.runs, wickets: ball.score.wickets };
    group.balls.push(ball);
  }

  const ordered = Array.from(groups.values()).reverse();
  for (let i = 0; i < ordered.length; i++) {
    const g = ordered[i];
    // Reverse balls within each over so newest delivery appears at the top of its group.
    g.balls.reverse();
    const innScore = g.innings === 2 ? matchState?.innings2 : matchState?.innings1;
    const inningsEnded = innScore ? innScore.status !== 'in_progress' : false;
    g.inProgress = g.legalBalls < 6 && !inningsEnded && i === 0;
  }

  return ordered;
}

export function formatOverGroupHeader(group: OverGroup): string {
  const runsWord = group.runs === 1 ? '1 run' : `${group.runs} runs`;
  const score = `${group.endScore.runs}/${group.endScore.wickets}`;
  return group.inProgress
    ? `Over ${group.over} · ${runsWord} · ${score} · In progress`
    : `Over ${group.over} · ${runsWord} · ${score}`;
}
