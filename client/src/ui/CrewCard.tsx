/**
 * Displays active crease batters (marking the striker with a bat glyph and visible "on strike" label)
 * plus the current bowler's overs-runs-wickets and economy rate in tabular display typography.
 */
import { BallDto, MatchState } from '@domain/types';
import { Card } from './kit';

interface CrewCardProps {
  balls: BallDto[];
  matchState: MatchState;
}

function runsRun(ball: BallDto): number {
  if (ball.extraType === 'wide') return Math.max(0, ball.extraRuns - 1);
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') return ball.extraRuns;
  return ball.runsBat;
}

function CricketBatGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M12.5 2L14 3.5L6.5 11L5 9.5L12.5 2Z"
        fill="var(--brand)"
      />
      <path d="M5 11L2.5 13.5" stroke="var(--brand)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function CrewCard({ balls, matchState }: CrewCardProps) {
  const activeInningsNo = matchState.innings2 ? 2 : 1;
  const active = matchState.innings2 ?? matchState.innings1;
  const inningsBalls = balls.filter((b) => b.innings === activeInningsNo);
  const lastBall = inningsBalls.length > 0 ? inningsBalls[inningsBalls.length - 1] : null;
  const activeBatters = active.battingCard.filter((b) => !b.out);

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
    <Card aria-label="Current batters and bowler">
      <div className="crew-grid">
        <div>
          <span className="label-caps muted">Batters</span>
          <ul className="crew-list">
            {activeBatters.map((b) => {
              const onStrike = b.name === strikerName;
              return (
                <li key={b.name} className="crew-item tabular">
                  <span className="crew-player-name">
                    {b.name}
                    {onStrike ? (
                      <>
                        <CricketBatGlyph />
                        <span className="crew-strike-tag">on strike</span>
                      </>
                    ) : null}
                  </span>
                  <span>
                    <span className="display-num crew-stat-num">{b.runs}</span>
                    <span className="muted">
                      ({b.ballsFaced}) · SR {b.strikeRate.toFixed(1)}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <span className="label-caps muted">Bowler</span>
          {currentBowler ? (
            <ul className="crew-list">
              <li className="crew-item tabular">
                <span className="crew-player-name">{currentBowler.name}</span>
                <span>
                  <span className="display-num crew-stat-num">
                    {currentBowler.wickets}/{currentBowler.runs}
                  </span>
                  <span className="muted">
                    ({currentBowler.overs}) · Econ {currentBowler.economy.toFixed(2)}
                  </span>
                </span>
              </li>
            </ul>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
