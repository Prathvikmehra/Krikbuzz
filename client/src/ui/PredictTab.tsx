/**
 * Predict tab combining the "Predict runs in over N" card and the user's prediction history.
 * Refetches open over and user history whenever the over advances or an over_scored message arrives.
 */
import { useCallback, useEffect, useState } from 'react';
import { Bucket, BUCKETS } from '@domain/predictions';
import { BallDto, MatchState } from '@domain/types';
import {
  ApiError,
  fetchMyPredictions,
  fetchOpenPrediction,
  OpenOverInfo,
  PredictionItem,
  submitPrediction
} from '../api';
import { useAuth } from '../auth/AuthContext';
import { computePredictPanelState } from '../feed/predictState';
import { OverScoredMessage } from '../net/socket';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { Skeleton } from './Skeleton';

interface PredictTabProps {
  matchId: string;
  oversLimit: number;
  balls: BallDto[];
  matchState: MatchState;
  lastOverScored: (OverScoredMessage & { eventKey: number }) | null;
  onScoredPrediction?: (pred: PredictionItem) => void;
}

export function PredictTab({
  matchId,
  oversLimit,
  balls,
  matchState,
  lastOverScored,
  onScoredPrediction
}: PredictTabProps) {
  const { user, token } = useAuth();
  const [openInfo, setOpenInfo] = useState<OpenOverInfo | null>(null);
  const [myPrediction, setMyPrediction] = useState<PredictionItem | null>(null);
  const [history, setHistory] = useState<PredictionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;
  const lastBallKey = lastBall ? `${lastBall.gameNo}-${lastBall.innings}-${lastBall.over}` : 'empty';
  const scoredEventKey = lastOverScored?.eventKey ?? 0;

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const openRes = await fetchOpenPrediction(matchId, token);
      setOpenInfo(openRes.open);
      setMyPrediction(openRes.myPrediction);

      if (token) {
        const mineRes = await fetchMyPredictions(matchId, token, 20);
        setHistory(mineRes.predictions);
        if (lastOverScored && onScoredPrediction) {
          const matched = mineRes.predictions.find(
            (p) =>
              p.status === 'scored' &&
              p.gameNo === lastOverScored.gameNo &&
              p.innings === lastOverScored.innings &&
              p.over === lastOverScored.over
          );
          if (matched) {
            onScoredPrediction(matched);
          }
        }
      } else {
        setHistory([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load predictions');
    } finally {
      setLoading(false);
    }
  }, [matchId, token, lastOverScored, onScoredPrediction]);

  useEffect(() => {
    setLoading((prev) => (openInfo === null && history.length === 0 ? true : prev));
    void loadData();
  }, [matchId, token, lastBallKey, scoredEventKey, loadData]);

  const active = matchState.innings2 ?? matchState.innings1;
  const panel = computePredictPanelState({
    loggedIn: Boolean(user && token),
    loading,
    error,
    open: openInfo,
    myPrediction,
    lastBall: lastBall ? { innings: lastBall.innings, over: lastBall.over } : null,
    activeInningsLegalBalls: active.legalBalls,
    oversLimit,
    gameComplete: matchState.gameComplete
  });

  const handlePick = async (bucket: Bucket) => {
    if (!token || !openInfo || submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await submitPrediction(matchId, token, {
        innings: openInfo.innings,
        over: openInfo.over,
        bucket
      });
      setMyPrediction(res.prediction);
      setHistory((prev) => [res.prediction, ...prev.filter((p) => p.id !== res.prediction.id)]);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_PREDICTED') {
        setFeedback('You already predicted this over.');
        await loadData();
      } else if (err instanceof ApiError && err.code === 'OVER_LOCKED') {
        setFeedback('Too late — this over just started!');
        await loadData();
      } else {
        setFeedback(err instanceof ApiError ? err.message : 'Failed to submit prediction');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      {panel.kind === 'loading' ? (
        <Skeleton label="Loading prediction card" />
      ) : panel.kind === 'error' ? (
        <ErrorState message={panel.message} onRetry={() => void loadData()} />
      ) : panel.kind === 'between_games' ? (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Next game starting...</h2>
          <p className="muted" style={{ marginBottom: 0 }}>
            Predictions will open automatically as soon as the next game begins.
          </p>
        </section>
      ) : (
        <section className="card" aria-label={`Predict runs in over ${panel.open.over}`}>
          <div className="scoreboard-head">
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
              Predict runs in over {panel.open.over}
            </h2>
            <span className="badge">Innings {panel.open.innings}</span>
          </div>

          {panel.kind === 'logged_out' ? (
            <div style={{ marginTop: '0.75rem' }}>
              <p className="muted">
                Log in to predict runs for over {panel.open.over} (10 pts exact, 3 pts adjacent).
              </p>
              <a className="btn" href="#/login">
                Log in to predict
              </a>
            </div>
          ) : panel.kind === 'submitted' ? (
            <div style={{ marginTop: '0.75rem' }}>
              <p className="muted">
                Your pick: <strong>{panel.prediction.bucket} runs</strong> ·{' '}
                <span className="badge badge-accent">Locked in</span>
              </p>
              <div className="predict-grid">
                {BUCKETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className={`btn predict-btn${
                      panel.prediction.bucket === b ? '' : ' btn-secondary'
                    }`}
                    disabled
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
          ) : panel.kind === 'over_locked' ? (
            <p className="muted" style={{ marginBottom: 0 }}>
              Over {panel.open.over} is locked because play has already started.
            </p>
          ) : (
            <div style={{ marginTop: '0.75rem' }}>
              <p className="muted tabular">
                Locks when over {panel.open.over} starts, in about {panel.ballsUntilLock}{' '}
                {panel.ballsUntilLock === 1 ? 'ball' : 'balls'}
              </p>
              {feedback ? (
                <div className="form-error" role="status">
                  {feedback}
                </div>
              ) : null}
              <div className="predict-grid">
                {BUCKETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className="btn predict-btn"
                    disabled={submitting}
                    onClick={() => void handlePick(b)}
                  >
                    {b}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {user && token ? (
        <section className="card" aria-label="Your predictions">
          <h2 style={{ marginTop: 0, fontSize: '1.1rem' }}>Your predictions</h2>
          {history.length === 0 ? (
            <EmptyState message="No predictions yet. Pick a bucket for the next over above!" />
          ) : (
            <ul className="crew-list">
              {history.map((p) => (
                <li key={p.id} className="crew-item tabular">
                  <span>
                    Game #{p.gameNo} · Inn {p.innings} Over {p.over} · Pick{' '}
                    <strong>{p.bucket}</strong>
                  </span>
                  <span>
                    {p.status === 'scored' ? (
                      <>
                        {p.actualRuns} runs · <strong>+{p.points}</strong>
                      </>
                    ) : p.status === 'expired' ? (
                      <span className="muted">expired</span>
                    ) : (
                      <span className="muted">pending</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
