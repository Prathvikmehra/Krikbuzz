/**
 * Current over delivery strip rendering each delivery as an explicitly labeled text chip.
 * Never relies on colour alone: every chip prints its outcome text (dot, 1, 4, 6, W, wd, nb, lb, b).
 */
import { BallDto, MatchState } from '@domain/types';
import { chipLabel } from '../format';

interface OverStripProps {
  balls: BallDto[];
  matchState: MatchState;
}

function chipClass(ball: BallDto): string {
  if (ball.wicket) return 'chip chip-wicket';
  if (ball.extraType === null && ball.runsBat === 4) return 'chip chip-four';
  if (ball.extraType === null && ball.runsBat === 6) return 'chip chip-six';
  return 'chip';
}

export function OverStrip({ balls, matchState }: OverStripProps) {
  const activeInningsNo = matchState.innings2 ? 2 : 1;
  const active = matchState.innings2 ?? matchState.innings1;
  const currentOverNo = active.currentOver.over;
  const overBalls = balls.filter(
    (b) => b.innings === activeInningsNo && b.over === currentOverNo
  );

  return (
    <section className="card" aria-label={`Over ${currentOverNo}`}>
      <div className="over-strip">
        <strong style={{ marginRight: '0.25rem' }}>Over {currentOverNo}:</strong>
        {overBalls.length === 0 ? (
          <span className="muted">Ready for first ball</span>
        ) : (
          overBalls.map((b) => (
            <span key={b.seq} className={chipClass(b)}>
              {chipLabel(b)}
            </span>
          ))
        )}
      </div>
    </section>
  );
}
