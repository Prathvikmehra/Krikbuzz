/**
 * Match card link for Home: renders the featured live match as a Scoreboard Slab
 * and upcoming/secondary matches as perforated paper ticket cards with local countdowns.
 */
import { MatchSummary } from '../api';
import { formatStartTime } from '../format';
import { formatCountdown } from './countdown';
import { Badge, Monogram } from './kit';

interface MatchCardProps {
  match: MatchSummary;
  featured?: boolean;
  nowMs?: number;
}

export function MatchCard({ match, featured = false, nowMs }: MatchCardProps) {
  const href = `#/match/${encodeURIComponent(match.id)}`;

  if (featured && match.status === 'live') {
    const score = match.score;
    const statusLine = score
      ? `CRR ${score.runRate.toFixed(2)} · ${match.oversLimit} overs match`
      : `${match.oversLimit} overs match`;

    return (
      <a className="slab featured-match-link" href={href}>
        <div className="featured-match-top">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Badge tone="live" pulse>
              LIVE
            </Badge>
            <span className="muted">{match.title}</span>
          </div>
          <span className="label-caps muted tabular">{match.oversLimit} overs</span>
        </div>

        <div className="featured-match-body">
          <div className="featured-teams">
            <div className="team-row">
              <Monogram name={match.teamA} size="md" decorative />
              <span className="team-row-name">{match.teamA}</span>
            </div>
            <div className="team-row">
              <Monogram name={match.teamB} size="md" decorative />
              <span className="team-row-name">{match.teamB}</span>
            </div>
          </div>

          <div className="featured-score-box">
            {score ? (
              <div className="featured-score-num display-num tabular">
                {score.runs}/{score.wickets}{' '}
                <span className="muted" style={{ fontSize: '1.15rem', fontWeight: 600 }}>
                  ({score.overs} ov)
                </span>
              </div>
            ) : null}
            <div className="muted tabular">{statusLine}</div>
          </div>
        </div>

        <div>
          <span className="ui-btn ui-btn-primary featured-cta">Open match centre</span>
        </div>
      </a>
    );
  }

  const countdown = match.status === 'upcoming' ? formatCountdown(match.startsAt, nowMs) : null;

  return (
    <a className="match-card-link" href={href}>
      <div>
        <div className="match-card-top" style={{ marginBottom: '10px' }}>
          {match.status === 'live' ? (
            <Badge tone="live" pulse>
              LIVE
            </Badge>
          ) : match.status === 'upcoming' ? (
            <Badge tone="neutral">UPCOMING</Badge>
          ) : (
            <Badge tone="neutral">COMPLETED</Badge>
          )}
          <span className="label-caps muted tabular">{match.oversLimit} ov</span>
        </div>

        <div className="match-ticket-teams">
          <div className="team-row">
            <Monogram name={match.teamA} size="sm" decorative />
            <span className="match-title">{match.teamA}</span>
          </div>
          <div className="team-row">
            <Monogram name={match.teamB} size="sm" decorative />
            <span className="match-title">{match.teamB}</span>
          </div>
        </div>
        {match.title && match.title !== `${match.teamA} vs ${match.teamB}` ? (
          <div className="muted" style={{ marginTop: '6px' }}>
            {match.title}
          </div>
        ) : null}
      </div>

      <div className="match-ticket-divider">
        {match.status === 'live' && match.score ? (
          <div className="display-num tabular" style={{ fontWeight: 700, fontSize: '1.4rem' }}>
            {match.score.runs}/{match.score.wickets}{' '}
            <span className="muted" style={{ fontSize: '0.95rem', fontWeight: 600 }}>
              ({match.score.overs} ov)
            </span>
          </div>
        ) : (
          <div className="muted" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <span>Starts {formatStartTime(match.startsAt)}</span>
            {countdown ? <strong style={{ color: 'var(--brand)' }}>{countdown}</strong> : null}
          </div>
        )}
      </div>
    </a>
  );
}
