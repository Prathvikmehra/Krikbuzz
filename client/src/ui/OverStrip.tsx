/**
 * Current over delivery strip rendering circular outcome chips and the running over total.
 * Dot balls display "•" alongside visually hidden text so meaning never depends on shape/colour alone.
 */
import { totalRuns } from '@domain/ball';
import { BallDto, MatchState } from '@domain/types';
import { chipLabel, dtoToBallInput } from '../format';
import { Card, Chip, ChipTone, VisuallyHidden } from './kit';

interface OverStripProps {
  balls: BallDto[];
  matchState: MatchState;
}

function overChipTone(ball: BallDto): ChipTone {
  if (ball.wicket) return 'wicket';
  if (ball.extraType !== null) return 'extra';
  if (ball.runsBat === 4) return 'four';
  if (ball.runsBat === 6) return 'six';
  return 'neutral';
}

export function OverStrip({ balls, matchState }: OverStripProps) {
  const activeInningsNo = matchState.innings2 ? 2 : 1;
  const active = matchState.innings2 ?? matchState.innings1;
  const currentOverNo = active.currentOver.over;
  const overBalls = balls.filter(
    (b) => b.innings === activeInningsNo && b.over === currentOverNo
  );
  const overRunsTotal = overBalls.reduce((sum, b) => sum + totalRuns(dtoToBallInput(b)), 0);

  return (
    <Card aria-label={`Over ${currentOverNo}`}>
      <div className="over-strip-row">
        <div className="over-strip-chips">
          <span className="label-caps muted" style={{ marginRight: '4px' }}>
            This over
          </span>
          {overBalls.length === 0 ? (
            <span className="muted">Ready for first ball</span>
          ) : (
            overBalls.map((b) => {
              const label = chipLabel(b);
              const isDot = label === 'dot';
              return (
                <Chip key={b.seq} round tone={overChipTone(b)}>
                  {isDot ? (
                    <>
                      •<VisuallyHidden>dot ball</VisuallyHidden>
                    </>
                  ) : (
                    label
                  )}
                </Chip>
              );
            })
          )}
        </div>
        {overBalls.length > 0 ? (
          <span className="over-strip-total tabular">
            {overRunsTotal} {overRunsTotal === 1 ? 'run' : 'runs'}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
