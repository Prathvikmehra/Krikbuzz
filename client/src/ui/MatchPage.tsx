/**
 * Live match centre page displaying scoreboard, current over strip, crease crew, and Live/Scorecard tabs.
 * Handles loading skeletons, 404 match-not-found, upcoming fixtures, and retryable errors.
 */
import { useState } from 'react';
import { UseMatchFeedResult } from '../feed/useMatchFeed';
import { formatStartTime } from '../format';
import { CrewCard } from './CrewCard';
import { ErrorState } from './ErrorState';
import { Feed } from './Feed';
import { LiveAnnouncer } from './LiveAnnouncer';
import { OverStrip } from './OverStrip';
import { Scoreboard } from './Scoreboard';
import { Scorecard } from './Scorecard';
import { Skeleton } from './Skeleton';
import { MatchTab, Tabs } from './Tabs';

interface MatchPageProps {
  matchId: string;
  feed: UseMatchFeedResult;
}

export function MatchPage({ matchId, feed }: MatchPageProps) {
  const { loading, error, match, gameNo, battingFirst, battingSecond, balls, matchState, retry } =
    feed;
  const [activeTab, setActiveTab] = useState<MatchTab>('live');

  return (
    <div>
      <nav className="nav-bar" aria-label="Breadcrumb">
        <a className="back-link" href="#/">
          ← All matches
        </a>
      </nav>

      {loading ? (
        <>
          <Skeleton label="Loading scoreboard" />
          <Skeleton label="Loading deliveries" />
        </>
      ) : error ? (
        error.status === 404 ? (
          <ErrorState
            title="Match not found"
            message={`No match exists with id "${matchId}".`}
            showHomeLink
          />
        ) : (
          <ErrorState message={error.message} onRetry={retry} showHomeLink />
        )
      ) : !match || !matchState ? (
        <ErrorState message="Could not load match state" onRetry={retry} showHomeLink />
      ) : match.status === 'upcoming' ? (
        <section className="card">
          <span className="badge">UPCOMING</span>
          <h1 style={{ marginBottom: '0.35rem' }}>
            {match.teamA} vs {match.teamB}
          </h1>
          <p className="muted" style={{ marginTop: 0 }}>
            {match.title}
          </p>
          <p>Starts at {formatStartTime(match.startsAt)}</p>
        </section>
      ) : (
        <>
          <Scoreboard
            title={match.title}
            oversLimit={match.oversLimit}
            battingFirst={battingFirst}
            battingSecond={battingSecond}
            matchState={matchState}
            gameNo={gameNo}
            isSimulated={match.isSimulated}
          />

          <OverStrip balls={balls} matchState={matchState} />
          <CrewCard balls={balls} matchState={matchState} />

          <Tabs activeTab={activeTab} onChange={setActiveTab} />

          <div
            id="panel-live"
            role="tabpanel"
            aria-labelledby="tab-live"
            hidden={activeTab !== 'live'}
          >
            {activeTab === 'live' ? <Feed balls={balls} /> : null}
          </div>

          <div
            id="panel-scorecard"
            role="tabpanel"
            aria-labelledby="tab-scorecard"
            hidden={activeTab !== 'scorecard'}
          >
            {activeTab === 'scorecard' ? (
              <Scorecard
                battingFirst={battingFirst}
                battingSecond={battingSecond}
                matchState={matchState}
              />
            ) : null}
          </div>

          <LiveAnnouncer
            balls={balls}
            matchState={matchState}
            battingFirst={battingFirst}
            battingSecond={battingSecond}
          />
        </>
      )}
    </div>
  );
}
