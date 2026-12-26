/**
 * React hook managing initial /state fetch, WebSocket streaming, resyncs, and shared scoring.
 * Keeps browser document.title synced with the live score and verifies parity in development.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { computeMatchState } from '@domain/score';
import { BallDto, MatchState } from '@domain/types';
import {
  ApiError,
  fetchMatchStateWithMeta,
  fetchMatchSummaries,
  InningsSummaryItem,
  MatchDetail,
  SwCacheMeta
} from '../api';
import { dtoToBallInput } from '../format';
import {
  ConnectionStatus,
  LeaderboardMessage,
  MatchSocket,
  OverScoredMessage
} from '../net/socket';
import { ChatMessage } from './chatReducer';
import { feedReducer, initialFeedState } from './reducer';
import { mergeInningsSummary, mergeSummaryList } from './summaryMerge';

export interface UseMatchFeedResult {
  loading: boolean;
  error: ApiError | null;
  match: MatchDetail | null;
  gameNo: number;
  battingFirst: string;
  battingSecond: string;
  balls: BallDto[];
  matchState: MatchState | null;
  status: ConnectionStatus;
  summaries: InningsSummaryItem[];
  lastOverScored: (OverScoredMessage & { eventKey: number }) | null;
  liveLeaderboard: LeaderboardMessage | null;
  incomingChat: ChatMessage | null;
  caughtUpCount: number;
  staleMeta: SwCacheMeta;
  retry: () => void;
}

export function useMatchFeed(matchId: string): UseMatchFeedResult {
  const [feed, dispatch] = useReducer(feedReducer, initialFeedState);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [teams, setTeams] = useState<{ battingFirst: string; battingSecond: string }>({
    battingFirst: '',
    battingSecond: ''
  });
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [resyncNonce, setResyncNonce] = useState(0);
  const [lastOverScored, setLastOverScored] = useState<(OverScoredMessage & { eventKey: number }) | null>(
    null
  );
  const [liveLeaderboard, setLiveLeaderboard] = useState<LeaderboardMessage | null>(null);
  const [incomingChat, setIncomingChat] = useState<ChatMessage | null>(null);
  const [summaries, setSummaries] = useState<InningsSummaryItem[]>([]);
  const [caughtUpCount, setCaughtUpCount] = useState(0);
  const [staleMeta, setStaleMeta] = useState<SwCacheMeta>({ stale: false });
  const lastFetchedAtRef = useRef<string | undefined>(undefined);
  const needsFreshReloadRef = useRef(false);
  const overEventCounterRef = useRef(0);

  const lastSeqRef = useRef(0);
  lastSeqRef.current = feed.lastSeq;
  const socketRef = useRef<MatchSocket | null>(null);

  const loadSnapshot = useCallback(async (): Promise<boolean> => {
    setLoading((prev) => (match ? prev : true));
    setError(null);
    try {
      const { data: snap, cacheMeta } = await fetchMatchStateWithMeta(matchId);
      setMatch(snap.match);
      setTeams({
        battingFirst: snap.battingFirst,
        battingSecond: snap.battingSecond
      });
      if (cacheMeta.stale) {
        setStaleMeta(cacheMeta);
        needsFreshReloadRef.current = true;
      } else {
        const nowIso = new Date().toISOString();
        lastFetchedAtRef.current = nowIso;
        setStaleMeta({ stale: false, savedAt: nowIso });
        needsFreshReloadRef.current = false;
      }
      dispatch({
        type: 'init',
        gameNo: snap.gameNo,
        gameBalls: snap.gameBalls,
        latestSeq: snap.latestSeq
      });
      lastSeqRef.current = snap.latestSeq;
      setLoading(false);
      void fetchMatchSummaries(matchId, snap.gameNo)
        .then((res) => {
          setSummaries((prev) => mergeSummaryList(prev, res.summaries));
        })
        .catch(() => {
          // Non-critical initial summary fetch; live summaries still stream over WebSocket.
        });
      return true;
    } catch (err) {
      const apiErr =
        err instanceof ApiError ? err : new ApiError(0, 'NETWORK_ERROR', 'Could not reach server');
      setError(apiErr);
      setLoading(false);
      return false;
    }
  }, [matchId]);

  useEffect(() => {
    let active = true;
    socketRef.current?.dispose();
    socketRef.current = null;
    setMatch(null);
    setSummaries([]);
    setLoading(true);
    setError(null);
    dispatch({ type: 'init', gameNo: 1, gameBalls: [], latestSeq: 0 });
    lastSeqRef.current = 0;

    void (async () => {
      const ok = await loadSnapshot();
      if (!active || !ok) return;

      const sock = new MatchSocket({
        matchId,
        getSince: () => lastSeqRef.current,
        onBall: (dto) => {
          dispatch({ type: 'ball', dto });
        },
        onRoomMessage: (msg) => {
          if (!active) return;
          if (msg.type === 'over_scored') {
            overEventCounterRef.current += 1;
            setLastOverScored({ ...msg, eventKey: overEventCounterRef.current });
          } else if (msg.type === 'leaderboard') {
            setLiveLeaderboard(msg);
          } else if (msg.type === 'chat') {
            setIncomingChat({
              id: msg.id,
              matchId: msg.matchId,
              userId: msg.userId,
              name: msg.name,
              text: msg.text,
              createdAt: msg.createdAt
            });
          } else if (msg.type === 'commentary') {
            dispatch({
              type: 'commentary',
              ballSeq: msg.ballSeq,
              text: msg.text,
              source: msg.source
            });
          } else if (msg.type === 'innings_summary') {
            setSummaries((prev) =>
              mergeInningsSummary(prev, {
                matchId: msg.matchId,
                gameNo: msg.gameNo,
                innings: msg.innings,
                headline: msg.headline,
                highlights: msg.highlights,
                source: msg.source
              })
            );
          }
        },
        onCaughtUp: () => {
          if (active) {
            setCaughtUpCount((c) => c + 1);
          }
        },
        onNeedsResync: () => {
          void (async () => {
            const refreshed = await loadSnapshot();
            if (refreshed && active) {
              sock.reconnectNow();
            }
          })();
        },
        onStatus: (nextStatus) => {
          if (active) setStatus(nextStatus);
        }
      });
      socketRef.current = sock;
    })();

    return () => {
      active = false;
      socketRef.current?.dispose();
      socketRef.current = null;
    };
  }, [matchId, resyncNonce, loadSnapshot]);

  // Clear stale cached state as soon as network/socket recovers.
  useEffect(() => {
    if (status === 'offline') {
      needsFreshReloadRef.current = true;
      setStaleMeta((prev) => ({
        stale: true,
        savedAt: prev.savedAt ?? lastFetchedAtRef.current
      }));
      return;
    }
    if (status === 'live' && needsFreshReloadRef.current) {
      needsFreshReloadRef.current = false;
      void loadSnapshot();
    }
  }, [status, loadSnapshot]);

  useEffect(() => {
    const onOnline = (): void => {
      if (needsFreshReloadRef.current) {
        void loadSnapshot().then((ok) => {
          if (ok) socketRef.current?.reconnectNow();
        });
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [loadSnapshot]);

  // If the reducer flagged a sequence gap on a live message, refetch /state and reconnect cleanly.
  useEffect(() => {
    if (!feed.needsResync) return;
    let active = true;
    void (async () => {
      const ok = await loadSnapshot();
      if (ok && active) {
        socketRef.current?.reconnectNow();
      }
    })();
    return () => {
      active = false;
    };
  }, [feed.needsResync, loadSnapshot]);

  const effectiveTeams = useMemo(() => {
    if (!match) return teams;
    if (!match.isSimulated) return teams;
    return feed.gameNo % 2 === 1
      ? { battingFirst: match.teamA, battingSecond: match.teamB }
      : { battingFirst: match.teamB, battingSecond: match.teamA };
  }, [match, teams, feed.gameNo]);

  const matchState = useMemo<MatchState | null>(() => {
    if (!match || !effectiveTeams.battingFirst || !effectiveTeams.battingSecond) return null;
    const computed = computeMatchState(feed.balls.map(dtoToBallInput), {
      oversLimit: match.oversLimit,
      ...effectiveTeams
    });

    if (import.meta.env.DEV && feed.balls.length > 0) {
      const latestBall = feed.balls[feed.balls.length - 1];
      const active = computed.innings2 ?? computed.innings1;
      if (
        active.runs !== latestBall.score.runs ||
        active.wickets !== latestBall.score.wickets ||
        active.overs !== latestBall.score.overs
      ) {
        console.warn('Client/server score mismatch detected', {
          computed: { runs: active.runs, wickets: active.wickets, overs: active.overs },
          server: latestBall.score
        });
      }
    }

    return computed;
  }, [match, effectiveTeams, feed.balls]);

  useEffect(() => {
    if (!match || !matchState) {
      document.title = 'Krikbuzz Live';
      return;
    }
    if (match.status === 'upcoming') {
      document.title = `${match.teamA} vs ${match.teamB} · Krikbuzz Live`;
      return;
    }
    const active = matchState.innings2 ?? matchState.innings1;
    document.title = `${active.runs}/${active.wickets} (${active.overs}) · Krikbuzz Live`;
  }, [match, matchState]);

  const retry = useCallback(() => {
    setResyncNonce((n) => n + 1);
  }, []);

  const currentSummaries = useMemo(
    () => summaries.filter((s) => s.gameNo === feed.gameNo),
    [summaries, feed.gameNo]
  );

  return {
    loading,
    error,
    match,
    gameNo: feed.gameNo,
    battingFirst: effectiveTeams.battingFirst,
    battingSecond: effectiveTeams.battingSecond,
    balls: feed.balls,
    matchState,
    status,
    summaries: currentSummaries,
    lastOverScored,
    liveLeaderboard,
    incomingChat,
    caughtUpCount,
    staleMeta,
    retry
  };
}
