/**
 * Home screen listing live and upcoming matches from GET /api/matches.
 * Handles loading skeleton, empty state, and retryable error state.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchMatches, MatchSummary } from '../api';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { MatchCard } from './MatchCard';
import { Skeleton } from './Skeleton';

export function MatchList() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchMatches();
      setMatches(list);
    } catch (err) {
      setError(
        err instanceof ApiError ? err : new ApiError(0, 'NETWORK_ERROR', 'Could not reach server')
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Matches</h1>
        <Skeleton label="Loading matches" />
        <Skeleton label="Loading matches" />
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <h1 style={{ marginTop: 0 }}>Matches</h1>
        <ErrorState message={error.message} onRetry={() => void load()} />
      </div>
    );
  }

  return (
    <section aria-label="Matches">
      <h1 style={{ marginTop: 0 }}>Matches</h1>
      {matches.length === 0 ? (
        <EmptyState message="No matches right now" />
      ) : (
        <div className="match-grid">
          {matches.map((m) => (
            <MatchCard key={m.id} match={m} />
          ))}
        </div>
      )}
    </section>
  );
}
