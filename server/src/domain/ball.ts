/**
 * Pure cricket delivery rules: legality, run totals, overs formatting, validation, and positioning.
 * Shared by the simulator, scoring engine, and unit tests with zero database dependencies.
 */
import { BallInput, ExtraType, InningsStatus } from './types';

export const isLegal = (t: ExtraType | null): boolean => t !== 'wide' && t !== 'noball';

export const totalRuns = (b: BallInput): number => b.runsBat + b.extraRuns;

// 24 legal balls -> "4.0", never "3.6"
export const formatOvers = (legal: number): string => `${Math.floor(legal / 6)}.${legal % 6}`;

export const runRate = (runs: number, legal: number): number =>
  legal === 0 ? 0 : Math.round((runs / legal) * 600) / 100;

// Returns an error string, or null if the ball is physically possible under cricket rules.
export function validateBallInput(b: BallInput): string | null {
  if (!Number.isInteger(b.runsBat) || b.runsBat < 0 || b.runsBat > 7) {
    return 'runsBat out of range';
  }
  if (!Number.isInteger(b.extraRuns) || b.extraRuns < 0) {
    return 'extraRuns out of range';
  }

  switch (b.extraType) {
    case 'wide':
      if (b.runsBat !== 0 || b.extraRuns < 1) return 'wide: bat runs 0, extraRuns >= 1';
      break;
    case 'noball':
      if (b.extraRuns !== 1) return 'noball: extraRuns must be exactly 1';
      break;
    case 'bye':
    case 'legbye':
      if (b.runsBat !== 0 || b.extraRuns < 1 || b.extraRuns > 4) {
        return 'bye/legbye: bat runs 0, extraRuns 1-4';
      }
      break;
    case null:
      if (b.extraRuns !== 0) return 'extraRuns without extraType';
      break;
  }

  if (b.wicket) {
    if (!b.wicketKind || !b.playerOut) return 'wicket needs wicketKind and playerOut';
    if (b.extraType === 'wide' && b.wicketKind !== 'stumped' && b.wicketKind !== 'runout') {
      return 'on a wide only stumped/runout';
    }
    if (
      (b.extraType === 'noball' || b.extraType === 'bye' || b.extraType === 'legbye') &&
      b.wicketKind !== 'runout'
    ) {
      return 'on noball/bye/legbye only runout';
    }
  } else if (b.wicketKind || b.playerOut) {
    return 'wicketKind/playerOut without wicket';
  }

  return null;
}

// The over number is decided by LEGAL balls bowled, so a wide or no-ball never advances the over.
export function nextPosition(prev: { over: number; delivery: number; legal: boolean }[]): {
  over: number;
  delivery: number;
} {
  const legalSoFar = prev.filter((b) => b.legal).length;
  const over = Math.floor(legalSoFar / 6) + 1;
  return { over, delivery: prev.filter((b) => b.over === over).length + 1 };
}

export function inningsStatus(
  runs: number,
  wickets: number,
  legal: number,
  oversLimit: number,
  innings: 1 | 2,
  target?: number
): InningsStatus {
  if (wickets >= 10) return 'all_out';
  if (innings === 2 && target !== undefined && runs >= target) return 'target_reached';
  if (legal >= oversLimit * 6) return 'overs_done';
  return 'in_progress';
}
