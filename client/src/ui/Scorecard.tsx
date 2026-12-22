/**
 * Full batting, bowling, extras, and fall-of-wickets scorecard for one or both innings.
 * Powered directly by the shared MatchState computed by the domain scoring engine.
 */
import { InningsScore, MatchState } from '@domain/types';

interface ScorecardProps {
  battingFirst: string;
  battingSecond: string;
  matchState: MatchState;
}

function InningsTable({
  teamName,
  innings
}: {
  teamName: string;
  innings: InningsScore;
}) {
  return (
    <section className="card" aria-label={`${teamName} scorecard`}>
      <div className="scoreboard-head" style={{ marginBottom: '0.75rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>{teamName}</h2>
        <span className="tabular" style={{ fontWeight: 700 }}>
          {innings.runs}/{innings.wickets} ({innings.overs} ov)
        </span>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Batter</th>
              <th>Status</th>
              <th className="num">R</th>
              <th className="num">B</th>
              <th className="num">4s</th>
              <th className="num">6s</th>
              <th className="num">SR</th>
            </tr>
          </thead>
          <tbody>
            {innings.battingCard.map((b) => (
              <tr key={b.name}>
                <td>{b.name}</td>
                <td className="muted">{b.out ? b.wicketKind ?? 'out' : 'not out'}</td>
                <td className="num">
                  <strong>{b.runs}</strong>
                </td>
                <td className="num">{b.ballsFaced}</td>
                <td className="num">{b.fours}</td>
                <td className="num">{b.sixes}</td>
                <td className="num">{b.strikeRate.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted tabular" style={{ marginTop: '0.75rem' }}>
        Extras: <strong>{innings.extras.total}</strong> (wd {innings.extras.wides}, nb{' '}
        {innings.extras.noBalls}, b {innings.extras.byes}, lb {innings.extras.legByes})
      </p>

      {innings.fallOfWickets.length > 0 ? (
        <p className="muted tabular">
          Fall of wickets:{' '}
          {innings.fallOfWickets
            .map((f) => `${f.wicket}-${f.runs} (${f.player}, ${f.over} ov)`)
            .join(', ')}
        </p>
      ) : null}

      <div className="table-wrap" style={{ marginTop: '0.75rem' }}>
        <table>
          <thead>
            <tr>
              <th>Bowler</th>
              <th className="num">O</th>
              <th className="num">R</th>
              <th className="num">W</th>
              <th className="num">Econ</th>
            </tr>
          </thead>
          <tbody>
            {innings.bowlingCard.map((bw) => (
              <tr key={bw.name}>
                <td>{bw.name}</td>
                <td className="num">{bw.overs}</td>
                <td className="num">{bw.runs}</td>
                <td className="num">
                  <strong>{bw.wickets}</strong>
                </td>
                <td className="num">{bw.economy.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Scorecard({ battingFirst, battingSecond, matchState }: ScorecardProps) {
  return (
    <div>
      <InningsTable teamName={battingFirst} innings={matchState.innings1} />
      {matchState.innings2 ? (
        <InningsTable teamName={battingSecond} innings={matchState.innings2} />
      ) : null}
    </div>
  );
}
