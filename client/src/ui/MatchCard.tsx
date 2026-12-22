/**
 * Match card link rendered on the home match list screen.
 * Shows LIVE badge and score for live matches, or local start time for upcoming fixtures.
 */
import { MatchSummary } from '../api';
import { formatStartTime } from '../format';

interface MatchCardProps {
  match: MatchSummary;
}

export function MatchCard({ match }: MatchCardProps) {
  return (
    <a className="match-card-link" href={`#/match/${encodeURIComponent(match.id)}`}>
      <div className="match-card-top">
        {match.status === 'live' ? (
          <span className="badge badge-live">LIVE</span>
        ) : match.status === 'upcoming' ? (
          <span className="badge">UPCOMING</span>
        ) : (
          <span className="badge">COMPLETED</span>
        )}
        <span className="muted tabular">{match.oversLimit} overs</span>
      </div>

      <div>
        <h2 className="match-title">
          {match.teamA} vs {match.teamB}
        </h2>
        <div className="muted">{match.title}</div>
      </div>

      {match.status === 'live' && match.score ? (
        <div className="tabular" style={{ fontWeight: 700, fontSize: '1.1rem' }}>
          {match.score.runs}/{match.score.wickets}{' '}
          <span className="muted">({match.score.overs} ov)</span>
        </div>
      ) : (
        <div className="muted">Starts at {formatStartTime(match.startsAt)}</div>
      )}
    </a>
  );
}
