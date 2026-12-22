/**
 * Live scoreboard card showing batting team, score, overs, run rate, chase target, and result.
 * Uses tabular numerals so live digits update without horizontal layout shift.
 */
import { MatchState } from '@domain/types';

interface ScoreboardProps {
  title: string;
  oversLimit: number;
  battingFirst: string;
  battingSecond: string;
  matchState: MatchState;
  gameNo: number;
  isSimulated: boolean;
}

export function Scoreboard({
  title,
  oversLimit,
  battingFirst,
  battingSecond,
  matchState,
  gameNo,
  isSimulated
}: ScoreboardProps) {
  const isSecondInnings = matchState.innings2 !== null;
  const active = matchState.innings2 ?? matchState.innings1;
  const battingTeam = isSecondInnings ? battingSecond : battingFirst;

  let chaseLine: string | null = null;
  if (!matchState.gameComplete && isSecondInnings && matchState.target !== null) {
    const runsNeeded = Math.max(0, matchState.target - active.runs);
    const ballsLeft = Math.max(0, oversLimit * 6 - active.legalBalls);
    const rrr = ballsLeft === 0 ? 0 : Math.round((runsNeeded / ballsLeft) * 600) / 100;
    chaseLine = `Need ${runsNeeded} from ${ballsLeft} ${
      ballsLeft === 1 ? 'ball' : 'balls'
    } · RRR ${rrr.toFixed(2)}`;
  } else if (!matchState.gameComplete && !isSecondInnings && matchState.target !== null) {
    chaseLine = `${battingSecond} need ${matchState.target} to win in ${oversLimit} overs`;
  }

  return (
    <section className="card" aria-label="Scoreboard">
      <div className="scoreboard-head">
        <div>
          <div className="muted">
            {title}
            {isSimulated ? ` · Game #${gameNo}` : ''}
          </div>
          <h1 style={{ margin: '0.15rem 0 0', fontSize: '1.25rem' }}>{battingTeam}</h1>
        </div>
        <span className="badge">
          {matchState.gameComplete ? 'Final' : `Innings ${matchState.currentInnings}`}
        </span>
      </div>

      <div className="score-main tabular">
        {active.runs}/{active.wickets}{' '}
        <span className="muted" style={{ fontSize: '1.1rem', fontWeight: 600 }}>
          ({active.overs}/{oversLimit} ov)
        </span>
      </div>

      <div className="score-meta tabular">
        <span>CRR {active.runRate.toFixed(2)}</span>
        {matchState.innings2 ? (
          <span>
            {battingFirst}: {matchState.innings1.runs}/{matchState.innings1.wickets} (
            {matchState.innings1.overs})
          </span>
        ) : null}
      </div>

      {chaseLine ? <div className="chase-banner tabular">{chaseLine}</div> : null}

      {matchState.gameComplete && matchState.result ? (
        <div className="result-banner">{matchState.result.text}</div>
      ) : null}
    </section>
  );
}
