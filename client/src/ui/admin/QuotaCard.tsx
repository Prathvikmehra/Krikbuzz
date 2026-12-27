/**
 * Admin AI quota and latency card rendering accessible progress bars and p50/p95 timing summaries.
 */
import { AdminLlmStatus, PublicStatusResponse } from '../../api';
import { quotaProgress } from '../../admin/adminLogic';
import { Badge, Card } from '../kit';

interface QuotaCardProps {
  llm: AdminLlmStatus | undefined;
  status: PublicStatusResponse | null;
}

function QuotaBar({ id, label, used, cap }: { id: string; label: string; used: number; cap: number }) {
  const q = quotaProgress(used, cap);
  const fillClass =
    q.severity === 'exhausted'
      ? 'admin-quota-fill admin-quota-fill-exhausted'
      : q.severity === 'warn'
        ? 'admin-quota-fill admin-quota-fill-warn'
        : 'admin-quota-fill';

  return (
    <div className="admin-quota-row">
      <div className="admin-quota-label">
        <span id={id} style={{ fontWeight: 600 }}>
          {label}
        </span>
        <span className="tabular" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span>{q.text}</span>
          {q.severity === 'exhausted' ? <Badge tone="live">Exhausted</Badge> : null}
          {q.severity === 'warn' ? <Badge tone="warn">80%+</Badge> : null}
        </span>
      </div>
      <div
        className="admin-quota-track"
        role="progressbar"
        aria-labelledby={id}
        aria-valuenow={q.used}
        aria-valuemin={0}
        aria-valuemax={Math.max(1, q.cap)}
        aria-valuetext={q.text}
      >
        <div className={fillClass} style={{ width: `${q.percent}%` }} />
      </div>
    </div>
  );
}

export function QuotaCard({ llm, status }: QuotaCardProps) {
  const modLatency = status?.llm?.latency?.moderation ?? llm?.latency?.moderation;
  const chatLatency = status?.chat?.sendLatency;

  return (
    <Card className="admin-card" aria-labelledby="admin-quota-heading">
      <div className="admin-card-head">
        <h2 id="admin-quota-heading">AI quota &amp; latency</h2>
        <Badge tone={llm?.enabled ? 'success' : 'neutral'}>
          {llm?.enabled ? 'LLM enabled' : 'LLM off'}
        </Badge>
      </div>

      {llm ? (
        <>
          <div className="admin-quota-section">
            <div className="label-caps muted">Lanes</div>
            {llm.lanes.map((lane) => (
              <QuotaBar
                key={lane.id}
                id={`quota-lane-${lane.id}`}
                label={`${lane.id} (${lane.circuit})`}
                used={lane.usedToday}
                cap={lane.capToday}
              />
            ))}
          </div>

          <div className="admin-quota-section">
            <div className="label-caps muted">Purposes</div>
            {llm.purposes.map((purpose) => (
              <QuotaBar
                key={purpose.name}
                id={`quota-purpose-${purpose.name}`}
                label={purpose.name}
                used={purpose.usedToday}
                cap={purpose.capToday}
              />
            ))}
          </div>
        </>
      ) : null}

      <div className="admin-kv-grid tabular">
        <div>
          <div className="label-caps muted">Moderation LLM latency</div>
          <strong>
            {modLatency && modLatency.count > 0
              ? `p50 ${modLatency.p50Ms}ms · p95 ${modLatency.p95Ms}ms`
              : 'No samples'}
          </strong>
          {modLatency?.lastLane ? <div className="admin-note">Last: {modLatency.lastLane}</div> : null}
        </div>
        <div>
          <div className="label-caps muted">Chat send latency</div>
          <strong>
            {chatLatency && chatLatency.count > 0
              ? `p50 ${chatLatency.p50Ms}ms · p95 ${chatLatency.p95Ms}ms`
              : 'No samples'}
          </strong>
        </div>
      </div>
    </Card>
  );
}
