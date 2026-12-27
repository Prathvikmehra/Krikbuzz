/**
 * Admin Simulator control card for the demo match with live status and auto-resume countdown.
 * Uses inline 4-second two-step confirmation for Stop and Reset without blocking browser modals.
 */
import { useEffect, useState } from 'react';
import { AdminOverviewMatch, adminSimulateAction, ApiError } from '../../api';
import { formatCountdownToIso, formatElapsedSinceIso } from '../../admin/adminLogic';
import { Badge, Button, Card } from '../kit';

interface SimulatorCardProps {
  match: AdminOverviewMatch | undefined;
  token: string;
  serverNowMs: number;
  onActionDone: () => Promise<void>;
}

export function SimulatorCard({ match, token, serverNowMs, onActionDone }: SimulatorCardProps) {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<'stop' | 'reset' | null>(null);
  const [feedback, setFeedback] = useState<string>('');

  useEffect(() => {
    if (!pendingConfirm) return;
    const timer = window.setTimeout(() => {
      setPendingConfirm(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [pendingConfirm]);

  const runAction = async (action: 'tick' | 'start' | 'stop' | 'reset') => {
    if (!match || busyAction) return;
    setBusyAction(action);
    setPendingConfirm(null);
    setFeedback('');
    try {
      const res = await adminSimulateAction(token, match.id, action);
      setFeedback(`Simulator ${res.action} succeeded (seq ${res.latestSeq}).`);
      await onActionDone();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : `Failed to ${action} simulator.`);
    } finally {
      setBusyAction(null);
    }
  };

  const countdown = match && !match.simRunning ? formatCountdownToIso(match.autoResumeAt, serverNowMs) : null;

  return (
    <Card className="admin-card" aria-labelledby="admin-sim-heading">
      <div className="admin-card-head">
        <h2 id="admin-sim-heading">Simulator</h2>
        {match ? (
          <Badge tone={match.simRunning ? 'success' : 'warn'} pulse={match.simRunning}>
            {match.simRunning ? 'Running' : countdown ? `Paused · Resumes ${countdown}` : 'Paused'}
          </Badge>
        ) : null}
      </div>

      {match ? (
        <>
          <div className="admin-kv-grid tabular">
            <div>
              <div className="label-caps muted">Match</div>
              <strong>{match.id}</strong>
            </div>
            <div>
              <div className="label-caps muted">Game #</div>
              <strong>{match.gameNo}</strong>
            </div>
            <div>
              <div className="label-caps muted">Latest seq</div>
              <strong>{match.latestSeq}</strong>
            </div>
            <div>
              <div className="label-caps muted">Last ball</div>
              <strong>{formatElapsedSinceIso(match.lastBallAt, serverNowMs)}</strong>
            </div>
          </div>

          <div className="admin-actions-row">
            <Button
              variant="primary"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void runAction('tick')}
            >
              {busyAction === 'tick' ? 'Ticking...' : 'Tick'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void runAction('start')}
            >
              Start
            </Button>

            {pendingConfirm === 'stop' ? (
              <>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runAction('stop')}
                >
                  Confirm stop
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setPendingConfirm(null)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => setPendingConfirm('stop')}
              >
                Stop
              </Button>
            )}

            {pendingConfirm === 'reset' ? (
              <>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void runAction('reset')}
                >
                  Confirm reset
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setPendingConfirm(null)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => setPendingConfirm('reset')}
              >
                Reset
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="muted">Demo simulated match not found.</p>
      )}

      <p className="admin-live-msg" role="status" aria-live="polite">
        {feedback}
      </p>
    </Card>
  );
}
