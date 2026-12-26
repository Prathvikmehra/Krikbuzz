/**
 * Grouped newest-first ball-by-ball FeedTimeline capped at 200 deliveries.
 * Renders over headers computed from shared scoring helpers and highlights innings summaries above.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { BallDto, MatchState } from '@domain/types';
import { InningsSummaryItem } from '../api';
import { formatOverGroupHeader, groupBallsByOver } from '../feed/overGroups';
import { ConnectionStatus } from '../net/socket';
import { BallRow } from './BallRow';
import { EmptyState } from './EmptyState';
import { SummaryCard } from './SummaryCard';

interface FeedProps {
  balls: BallDto[];
  matchState?: MatchState | null;
  summaries?: InningsSummaryItem[];
  connectionStatus?: ConnectionStatus;
  caughtUpCount?: number;
}

const MAX_RENDERED_ROWS = 200;

export function Feed({
  balls,
  matchState = null,
  summaries = [],
  connectionStatus = 'connecting',
  caughtUpCount = 0
}: FeedProps) {
  const newestFirstSummaries = useMemo(() => [...summaries].reverse(), [summaries]);
  const groups = useMemo(
    () => groupBallsByOver(balls, matchState, MAX_RENDERED_ROWS),
    [balls, matchState]
  );

  const [freshSeqSet, setFreshSeqSet] = useState<Set<number>>(() => new Set());
  const readyRef = useRef(false);
  const lastSeenSeqRef = useRef<number>(balls.length > 0 ? balls[balls.length - 1].seq : 0);

  useEffect(() => {
    const newestSeq = balls.length > 0 ? balls[balls.length - 1].seq : 0;
    if (connectionStatus !== 'live' || caughtUpCount === 0) {
      lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, newestSeq);
      return;
    }
    if (!readyRef.current) {
      readyRef.current = true;
      lastSeenSeqRef.current = newestSeq;
      return;
    }
    if (newestSeq > lastSeenSeqRef.current) {
      const added: number[] = [];
      for (const b of balls) {
        if (b.seq > lastSeenSeqRef.current) added.push(b.seq);
      }
      lastSeenSeqRef.current = newestSeq;
      if (added.length > 0) {
        setFreshSeqSet((prev) => {
          const next = new Set(prev);
          for (const s of added) next.add(s);
          return next;
        });
      }
    }
  }, [balls, connectionStatus, caughtUpCount]);

  if (balls.length === 0) {
    return (
      <>
        {newestFirstSummaries.map((s) => (
          <SummaryCard key={`${s.gameNo}-${s.innings}`} summary={s} />
        ))}
        <EmptyState message="Waiting for the first ball..." />
      </>
    );
  }

  return (
    <div aria-label="Ball by ball feed">
      {newestFirstSummaries.map((s) => (
        <SummaryCard key={`${s.gameNo}-${s.innings}`} summary={s} />
      ))}
      {groups.map((group) => (
        <section key={group.key} className="over-group" aria-label={`Over ${group.over}`}>
          <header className="over-group-header tabular">
            <strong>{formatOverGroupHeader(group)}</strong>
            {group.inProgress ? (
              <span className="label-caps" style={{ color: 'var(--brand)' }}>
                Live over
              </span>
            ) : null}
          </header>
          <ul className="feed-list">
            {group.balls.map((ball) => (
              <BallRow key={ball.seq} ball={ball} isNewLive={freshSeqSet.has(ball.seq)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
