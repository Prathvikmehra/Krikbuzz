/**
 * Newest-first ball-by-ball commentary feed with innings summary cards when available.
 * Caps rendered DOM rows at 200 and keys rows by monotonic seq for smooth updates.
 */
import { BallDto } from '@domain/types';
import { InningsSummaryItem } from '../api';
import { BallRow } from './BallRow';
import { EmptyState } from './EmptyState';
import { SummaryCard } from './SummaryCard';

interface FeedProps {
  balls: BallDto[];
  summaries?: InningsSummaryItem[];
}

const MAX_RENDERED_ROWS = 200;

export function Feed({ balls, summaries = [] }: FeedProps) {
  const newestFirstSummaries = [...summaries].reverse();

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

  const newestFirst = balls.slice(-MAX_RENDERED_ROWS).reverse();

  return (
    <>
      {newestFirstSummaries.map((s) => (
        <SummaryCard key={`${s.gameNo}-${s.innings}`} summary={s} />
      ))}
      <section className="card" aria-label="Ball by ball feed">
        <ul className="feed-list">
          {newestFirst.map((ball) => (
            <BallRow key={ball.seq} ball={ball} />
          ))}
        </ul>
      </section>
    </>
  );
}
