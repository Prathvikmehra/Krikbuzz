/**
 * Newest-first ball-by-ball commentary feed capped at 200 DOM rows for smooth mobile rendering.
 * Keys rows by monotonic seq so React reuses DOM nodes as new deliveries arrive.
 */
import { BallDto } from '@domain/types';
import { BallRow } from './BallRow';
import { EmptyState } from './EmptyState';

interface FeedProps {
  balls: BallDto[];
}

const MAX_RENDERED_ROWS = 200;

export function Feed({ balls }: FeedProps) {
  if (balls.length === 0) {
    return <EmptyState message="Waiting for the first ball..." />;
  }

  const newestFirst = balls.slice(-MAX_RENDERED_ROWS).reverse();

  return (
    <section className="card" aria-label="Ball by ball feed">
      <ul className="feed-list">
        {newestFirst.map((ball) => (
          <BallRow key={ball.seq} ball={ball} />
        ))}
      </ul>
    </section>
  );
}
