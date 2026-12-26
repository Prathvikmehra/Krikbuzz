/**
 * Home screen displaying the broadcast intro strip, featured live match card, and upcoming fixture grid.
 * Recomputes upcoming match countdowns every 30 seconds while visible and handles offline cache states.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchMatchesWithMeta, MatchSummary, SwCacheMeta } from '../api';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { Chip, Skeleton } from './kit';
import { MatchCard } from './MatchCard';
import { OfflineBanner } from './OfflineBanner';

export function MatchList() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [cacheMeta, setCacheMeta] = useState<SwCacheMeta>({ stale: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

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

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const featuredLive = matches.find((m) => m.status === 'live') ?? null;
  const otherMatches = featuredLive
    ? matches.filter((m) => m.id !== featuredLive.id)
    : matches;

  return (
    <section aria-label="Matches">
      <div className="home-intro">
        <h1 className="home-headline">Every ball. Every fan. Live.</h1>
        <p className="home-subtext">
          Ball-by-ball updates, grounded AI commentary, live over predictions, and fan chat in one fast match centre.
        </p>
        <div className="home-features" aria-label="Highlights">
          <Chip tone="brand">Ball-by-ball</Chip>
          <Chip tone="neutral">AI commentary</Chip>
          <Chip tone="gold">Predict and win</Chip>
          <Chip tone="four">Ask the match</Chip>
        </div>
      </div>

      {cacheMeta.stale ? <OfflineBanner savedAt={cacheMeta.savedAt} /> : null}

      {loading ? (
        <div>
          <Skeleton label="Loading matches" />
          <Skeleton label="Loading matches" />
        </div>
      ) : error ? (
        <ErrorState message={error.message} onRetry={() => void load()} />
      ) : matches.length === 0 ? (
        <EmptyState message="No matches right now" />
      ) : (
        <>
          {featuredLive ? (
            <div style={{ marginBottom: 'var(--space-4)' }}>
              <MatchCard match={featuredLive} featured nowMs={nowMs} />
            </div>
          ) : null}

          {otherMatches.length > 0 ? (
            <>
              <h2 className="home-section-title label-caps">
                {featuredLive ? 'More matches' : 'Matches'}
              </h2>
              <div className="match-grid">
                {otherMatches.map((m) => (
                  <MatchCard key={m.id} match={m} nowMs={nowMs} />
                ))}
              </div>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
