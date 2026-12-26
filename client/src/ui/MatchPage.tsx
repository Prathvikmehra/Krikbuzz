/**
 * Live match centre page displaying scoreboard, over strip, crease crew, and all four match tabs.
 * Coordinates Live, Scorecard, Predict, and Leaderboard panels plus live prediction scoring announcements.
 */
import { useCallback, useEffect, useState } from 'react';
import { fetchMyPredictions, PredictionItem } from '../api';
import { useAuth } from '../auth/AuthContext';
import { UseMatchFeedResult } from '../feed/useMatchFeed';
import { formatStartTime } from '../format';
import { AskTab } from './AskTab';
import { CrewCard } from './CrewCard';
import { ChatTab } from './ChatTab';
import { ErrorState } from './ErrorState';
import { Feed } from './Feed';
import { LeaderboardTab } from './LeaderboardTab';
import { LiveAnnouncer } from './LiveAnnouncer';
import { OfflineBanner } from './OfflineBanner';
import { OverStrip } from './OverStrip';
import { PredictTab } from './PredictTab';
import { Scoreboard } from './Scoreboard';
import { Scorecard } from './Scorecard';
import { Skeleton } from './Skeleton';
import { MatchTab, Tabs } from './Tabs';
import { WicketAlertsControl } from './WicketAlertsControl';

interface MatchPageProps {
  matchId: string;
  feed: UseMatchFeedResult;
}

export function MatchPage({ matchId, feed }: MatchPageProps) {
  const {
    loading,
    error,
    match,
    gameNo,
    battingFirst,
    battingSecond,
    balls,
    matchState,
    summaries,
    lastOverScored,
    liveLeaderboard,
    incomingChat,
    caughtUpCount,
    staleMeta,
    status,
    retry
  } = feed;
  const { token } = useAuth();
  const [activeTab, setActiveTab] = useState<MatchTab>('live');
  const [scoredPrediction, setScoredPrediction] = useState<PredictionItem | null>(null);
  const [chatAnnouncement, setChatAnnouncement] = useState<{ text: string; key: number } | null>(
    null
  );

  const handleScoredPrediction = useCallback((pred: PredictionItem) => {
    setScoredPrediction(pred);
  }, []);

  const handleChatAnnouncement = useCallback(
    (text: 'Message sent' | 'Message blocked' | 'Slow down') => {
      setChatAnnouncement((prev) => ({ text, key: (prev?.key ?? 0) + 1 }));
    },
    []
  );

  // Refresh user predictions on over_scored even when viewing another tab so LiveAnnouncer stays accurate.
  useEffect(() => {
    if (!token || !lastOverScored) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetchMyPredictions(matchId, token, 10);
        if (!active) return;
        const matched = res.predictions.find(
          (p) =>
            p.status === 'scored' &&
            p.gameNo === lastOverScored.gameNo &&
            p.innings === lastOverScored.innings &&
            p.over === lastOverScored.over
        );
        if (matched) {
          setScoredPrediction(matched);
        }
      } catch {
        // Ignore background announcement fetch failures.
      }
    })();
    return () => {
      active = false;
    };
  }, [matchId, token, lastOverScored]);

  return (
    <div>
      <nav className="nav-bar match-header-bar" aria-label="Breadcrumb">
        <a className="back-link" href="#/">
          ← All matches
        </a>
        <WicketAlertsControl matchId={matchId} />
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
          {staleMeta.stale || status === 'offline' ? (
            <OfflineBanner savedAt={staleMeta.savedAt} />
          ) : null}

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
            {activeTab === 'live' ? <Feed balls={balls} summaries={summaries} /> : null}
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
                balls={balls}
                oversLimit={match.oversLimit}
                summaries={summaries}
              />
            ) : null}
          </div>

          <div
            id="panel-predict"
            role="tabpanel"
            aria-labelledby="tab-predict"
            hidden={activeTab !== 'predict'}
          >
            {activeTab === 'predict' ? (
              <PredictTab
                matchId={match.id}
                oversLimit={match.oversLimit}
                balls={balls}
                matchState={matchState}
                lastOverScored={lastOverScored}
                onScoredPrediction={handleScoredPrediction}
              />
            ) : null}
          </div>

          <div
            id="panel-leaderboard"
            role="tabpanel"
            aria-labelledby="tab-leaderboard"
            hidden={activeTab !== 'leaderboard'}
          >
            {activeTab === 'leaderboard' ? (
              <LeaderboardTab matchId={match.id} liveLeaderboard={liveLeaderboard} />
            ) : null}
          </div>

          <div
            id="panel-chat"
            role="tabpanel"
            aria-labelledby="tab-chat"
            hidden={activeTab !== 'chat'}
          >
            {activeTab === 'chat' ? (
              <ChatTab
                matchId={match.id}
                incomingChat={incomingChat}
                caughtUpCount={caughtUpCount}
                onChatAnnouncement={handleChatAnnouncement}
              />
            ) : null}
          </div>

          <div
            id="panel-ask"
            role="tabpanel"
            aria-labelledby="tab-ask"
            hidden={activeTab !== 'ask'}
          >
            {activeTab === 'ask' ? <AskTab matchId={match.id} /> : null}
          </div>

          <LiveAnnouncer
            balls={balls}
            matchState={matchState}
            battingFirst={battingFirst}
            battingSecond={battingSecond}
            summaries={summaries}
            scoredPrediction={scoredPrediction}
            chatAnnouncement={chatAnnouncement}
          />
        </>
      )}
    </div>
  );
}
