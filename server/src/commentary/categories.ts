/**
 * Maps any cricket BallDto to one of the 19 commentary phrasebook categories.
 * Returns null only for rare non-boundary bat runs (5 or 7) so callers fall back cleanly to templates.
 */
import { BallDto } from '../domain/types';

export const BANK_CATEGORIES = [
  'dot',
  'single',
  'two',
  'three',
  'four',
  'six',
  'wide',
  'wide_runs',
  'noball',
  'noball_runs',
  'bye',
  'legbye',
  'wicket_bowled',
  'wicket_caught',
  'wicket_lbw',
  'wicket_runout',
  'wicket_stumped',
  'wicket_runout_noball',
  'wicket_stumped_wide'
] as const;

export type BankCategory = (typeof BANK_CATEGORIES)[number];

export function ballToBankCategory(
  ball: Pick<BallDto, 'runsBat' | 'extraType' | 'extraRuns' | 'wicket' | 'wicketKind'>
): BankCategory | null {
  if (ball.wicket) {
    if (ball.wicketKind === 'stumped' && ball.extraType === 'wide') {
      return 'wicket_stumped_wide';
    }
    if (ball.wicketKind === 'runout' && ball.extraType === 'noball') {
      return 'wicket_runout_noball';
    }
    switch (ball.wicketKind) {
      case 'bowled':
        return 'wicket_bowled';
      case 'caught':
        return 'wicket_caught';
      case 'lbw':
        return 'wicket_lbw';
      case 'runout':
        return 'wicket_runout';
      case 'stumped':
        return 'wicket_stumped';
      default:
        return 'wicket_caught';
    }
  }

  if (ball.extraType !== null) {
    switch (ball.extraType) {
      case 'wide':
        return ball.extraRuns > 1 ? 'wide_runs' : 'wide';
      case 'noball':
        return ball.runsBat > 0 ? 'noball_runs' : 'noball';
      case 'bye':
        return 'bye';
      case 'legbye':
        return 'legbye';
    }
  }

  switch (ball.runsBat) {
    case 0:
      return 'dot';
    case 1:
      return 'single';
    case 2:
      return 'two';
    case 3:
      return 'three';
    case 4:
      return 'four';
    case 6:
      return 'six';
    default:
      return null;
  }
}
