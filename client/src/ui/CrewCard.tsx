/**
 * Displays the batters currently at the crease (striker marked) and the active bowler's figures.
 * Reads player lines directly from the shared MatchState computed by the client scoring engine.
 */
import { BallDto, MatchState } from '@domain/types';

interface CrewCardProps {
  balls: BallDto[];
  matchState: MatchState;
}

function runsRun(ball: BallDto): number {
  if (ball.extraType === 'wide') return Math.max(0, ball.extraRuns - 1);
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') return ball.extraRuns;
  return ball.runsBat;
}

export function CrewCard({ balls, matchState }: CrewCardProps) {
  const activeInningsNo = matchState.innings2 ? 2 : 1;
  const active = matchState.innings2 ?? matchState.innings1;
  const inningsBalls = balls.filter((b) => b.innings === activeInningsNo);
  const lastBall = inningsBalls.length > 0 ? inningsBalls[inningsBalls.length - 1] : null;

  const activeBatters = active.battingCard.filter((b) => !b.out);

  // Determine who holds strike after the last ball unless the innings is complete.
  let strikerName: string | null = null;
  if (lastBall && activeBatters.length > 0) {
    let s = lastBall.batter;
    let ns = lastBall.nonStriker;
    if (runsRun(lastBall) % 2 === 1) {
      [s, ns] = [ns, s];
    }
    if (lastBall.legal && active.legalBalls % 6 === 0) {
      [s, ns] = [ns, s];
    }
    strikerName = activeBatters.some((b) => b.name === s) ? s : activeBatters[0].name;
  }

  const currentBowler = lastBall
    ? active.bowlingCard.find((bw) => bw.name === lastBall.bowler) ?? null
    : null;

  if (!lastBall) {
    return null;
  }

  return (
    <section className="card" aria-label="Current batters and bowler">
      <div className="crew-grid">
        <div>
          <strong>Batters</strong>
          <ul className="crew-list">
            {activeBatters.map((b) => (
              <li key={b.name} className="crew-item tabular">
                <span>
                  {b.name}
                  {b.name === strikerName ? ' *' : ''}
                </span>
                <span>
                  <strong>{b.runs}</strong> ({b.ballsFaced}) · SR {b.strikeRate.toFixed(1)}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <strong>Bowler</strong>
          {currentBowler ? (
            <ul className="crew-list">
              <li className="crew-item tabular">
                <span>{currentBowler.name}</span>
                <span>
                  {currentBowler.overs}-{currentBowler.runs}-{currentBowler.wickets} · Econ{' '}
                  {currentBowler.economy.toFixed(2)}
                </span>
              </li>
            </ul>
          ) : null}
        </div>
      </div>
    </section>
  );
}
