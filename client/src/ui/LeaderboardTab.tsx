/**
 * Accessible match leaderboard tab displaying the top 20 predictors and live WebSocket updates.
 * Highlights the signed-in user with a "You" badge and shows their rank below when outside top 20.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchLeaderboard, LeaderboardResponse } from '../api';
import { useAuth } from '../auth/AuthContext';
import { mergeLeaderboardUpdate } from '../feed/leaderboardMerge';
import { LeaderboardMessage } from '../net/socket';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { Skeleton } from './Skeleton';

interface LeaderboardTabProps {
  matchId: string;
  liveLeaderboard: LeaderboardMessage | null;
}

export function LeaderboardTab({ matchId, liveLeaderboard }: LeaderboardTabProps) {
  const { user, token } = useAuth();
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchLeaderboard(matchId, token, 20);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load leaderboard');
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    if (!liveLeaderboard || liveLeaderboard.matchId !== matchId) return;
    setData((prev) =>
      mergeLeaderboardUpdate(prev, liveLeaderboard.top, liveLeaderboard.updatedAt, user?.id)
    );
  }, [liveLeaderboard, matchId, user?.id]);

  if (loading) {
    return <Skeleton label="Loading leaderboard" />;
  }

  if (error) {
    return <ErrorState message={error} onRetry={() => void load()} />;
  }

  if (!data || data.leaderboard.length === 0) {
    return <EmptyState message="No scored predictions yet: be the first" />;
  }

  const meInTop = Boolean(user && data.leaderboard.some((entry) => entry.userId === user.id));

  return (
    <section className="card" aria-label="Match leaderboard">
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Leaderboard table">
        <table>
          <caption className="board-caption">Top predictors (cumulative across games)</caption>
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Fan</th>
              <th scope="col" className="num">
                Points
              </th>
              <th scope="col" className="num">
                Exact
              </th>
              <th scope="col" className="num">
                Preds
              </th>
            </tr>
          </thead>
          <tbody>
            {data.leaderboard.slice(0, 20).map((entry) => {
              const isMe = Boolean(user && entry.userId === user.id);
              return (
                <tr key={entry.userId} className={isMe ? 'row-me' : undefined}>
                  <td className="tabular">{entry.rank}</td>
                  <td>
                    {entry.name}{' '}
                    {isMe ? (
                      <span className="badge badge-accent" style={{ marginLeft: '0.35rem' }}>
                        You
                      </span>
                    ) : null}
                  </td>
                  <td className="num">
                    <strong>{entry.points}</strong>
                  </td>
                  <td className="num">{entry.correct}</td>
                  <td className="num">{entry.predictions}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {data.me && !meInTop ? (
        <div className="chase-banner tabular" style={{ marginTop: '0.75rem' }}>
          Your rank: <strong>#{data.me.rank}</strong> ({data.me.name} · You) — {data.me.points}{' '}
          pts ({data.me.correct} exact / {data.me.predictions} predictions)
        </div>
      ) : null}
    </section>
  );
}
