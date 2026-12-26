/**
 * Pure delivery classifier identifying broadcast moment bursts ('four', 'six', or 'wicket').
 * Used by MatchHero to show brief non-interactive visual overlays only on live visible deliveries.
 */
import type { BallDto } from '@domain/types';

export type MomentKind = 'four' | 'six' | 'wicket';

export function momentFor(
  ball: Pick<BallDto, 'wicket' | 'extraType' | 'runsBat'> | null | undefined
): MomentKind | null {
  if (!ball) return null;
  if (ball.wicket) return 'wicket';
  if (ball.extraType === null && ball.runsBat === 6) return 'six';
  if (ball.extraType === null && ball.runsBat === 4) return 'four';
  return null;
}
