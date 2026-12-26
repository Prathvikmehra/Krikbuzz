/**
 * Home screen listing live and upcoming matches from GET /api/matches.
 * Handles loading skeleton, empty state, and retryable error state.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchMatchesWithMeta, MatchSummary, SwCacheMeta } from '../api';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { MatchCard } from './MatchCard';
import { OfflineBanner } from './OfflineBanner';
import { Skeleton } from './Skeleton';

export function MatchList() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [cacheMeta, setCacheMeta] = useState<SwCacheMeta>({ stale: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchMatchesWithMeta();
      setMatches(res.matches);
      setCacheMeta(res.cacheMeta);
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

  useEffect(() => {
    const onOnline = (): void => {
      if (cacheMeta.stale || error) {
        void load();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [cacheMeta.stale, error, load]);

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
      {cacheMeta.stale ? <OfflineBanner savedAt={cacheMeta.savedAt} /> : null}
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
