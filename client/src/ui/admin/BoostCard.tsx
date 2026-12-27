/**
 * Admin commentary boost control card with 1..20 minute selector, live countdown, and Start/Cancel actions.
 */
import { useState } from 'react';
import {
  adminCancelCommentaryBoost,
  adminStartCommentaryBoost,
  ApiError
} from '../../api';
import { formatCountdownToIso } from '../../admin/adminLogic';
import { Badge, Button, Card } from '../kit';

interface BoostCardProps {
  boost: { active: boolean; until: string | null } | undefined;
  token: string;
  serverNowMs: number;
  onActionDone: () => Promise<void>;
}

const MINUTE_OPTIONS = [1, 3, 5, 10, 15, 20];

export function BoostCard({ boost, token, serverNowMs, onActionDone }: BoostCardProps) {
  const [minutes, setMinutes] = useState<number>(5);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const remaining = boost?.active ? formatCountdownToIso(boost.until, serverNowMs) : null;

  const handleStart = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    try {
      await adminStartCommentaryBoost(token, minutes);
      setFeedback(`Commentary boost started for ${minutes} min.`);
      await onActionDone();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Could not start commentary boost.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    try {
      await adminCancelCommentaryBoost(token);
      setFeedback('Commentary boost cancelled.');
      await onActionDone();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Could not cancel commentary boost.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="admin-card" aria-labelledby="admin-boost-heading">
      <div className="admin-card-head">
        <h2 id="admin-boost-heading">Commentary boost</h2>
        <Badge tone={boost?.active ? 'warn' : 'neutral'}>
          {boost?.active ? (remaining ? `Active · ${remaining}` : 'Active') : 'Inactive'}
        </Badge>
      </div>

      <p className="admin-note">
        Temporarily forces live LLM commentary for every delivery in the demo match (1 to 20 min).
      </p>

      <div className="admin-boost-form">
        <div className="admin-boost-field">
          <label htmlFor="admin-boost-minutes" className="label-caps muted">
            Minutes
          </label>
          <select
            id="admin-boost-minutes"
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {MINUTE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </div>

        <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleStart()}>
          Start
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || !boost?.active}
          onClick={() => void handleCancel()}
        >
          Cancel boost
        </Button>
      </div>

      <p className="admin-live-msg" role="status" aria-live="polite">
        {feedback}
      </p>
    </Card>
  );
}
