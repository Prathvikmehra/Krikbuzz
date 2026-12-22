/**
 * Formatting helpers for ball-by-ball commentary lines, over chips, local times, and BallInput mapping.
 * Ensures every delivery type (extras and wickets) renders clear human-readable text.
 */
import { BallDto, BallInput } from '@domain/types';

export function dtoToBallInput(dto: BallDto): BallInput {
  return {
    innings: dto.innings,
    over: dto.over,
    delivery: dto.delivery,
    batter: dto.batter,
    nonStriker: dto.nonStriker,
    bowler: dto.bowler,
    runsBat: dto.runsBat,
    extraType: dto.extraType,
    extraRuns: dto.extraRuns,
    wicket: dto.wicket,
    wicketKind: dto.wicketKind,
    playerOut: dto.playerOut
  };
}

export function describeBall(ball: BallDto): string {
  const matchup = `${ball.bowler} to ${ball.batter}`;

  if (ball.wicket) {
    const kind = ball.wicketKind ?? 'out';
    const outDetail =
      kind === 'runout' && ball.playerOut ? `${kind} (${ball.playerOut})` : kind;
    const extraPrefix =
      ball.extraType === 'wide'
        ? 'wide, '
        : ball.extraType === 'noball'
        ? 'no ball, '
        : ball.extraType === 'bye'
        ? 'bye, '
        : ball.extraType === 'legbye'
        ? 'leg bye, '
        : '';
    return `WICKET — ${matchup}, ${extraPrefix}${outDetail}`;
  }

  switch (ball.extraType) {
    case 'wide':
      return ball.extraRuns === 1
        ? `${matchup}, wide`
        : `${matchup}, ${ball.extraRuns} wides`;
    case 'noball':
      return ball.runsBat > 0
        ? `${matchup}, no ball + ${ball.runsBat} ${ball.runsBat === 1 ? 'run' : 'runs'}`
        : `${matchup}, no ball`;
    case 'bye':
      return `${matchup}, ${ball.extraRuns} ${ball.extraRuns === 1 ? 'bye' : 'byes'}`;
    case 'legbye':
      return `${matchup}, ${ball.extraRuns} ${ball.extraRuns === 1 ? 'leg bye' : 'leg byes'}`;
    case null:
      break;
  }

  if (ball.runsBat === 0) return `${matchup}, no run`;
  if (ball.runsBat === 1) return `${matchup}, 1 run`;
  if (ball.runsBat === 4) return `${matchup}, FOUR`;
  if (ball.runsBat === 6) return `${matchup}, SIX`;
  return `${matchup}, ${ball.runsBat} runs`;
}

export function chipLabel(ball: BallDto): string {
  if (ball.wicket) return 'W';
  switch (ball.extraType) {
    case 'wide':
      return 'wd';
    case 'noball':
      return 'nb';
    case 'legbye':
      return 'lb';
    case 'bye':
      return 'b';
    case null:
      return ball.runsBat === 0 ? 'dot' : String(ball.runsBat);
  }
}

export function formatStartTime(iso: string | null): string {
  if (!iso) return 'Time TBA';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Time TBA';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date);
}
