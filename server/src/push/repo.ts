/**
 * PostgreSQL repository for Web Push subscriptions, cooldown/daily-cap eligibility, and failure cleanup.
 * Enforces 30s per-subscription cooldown, 40/day cap per UTC day, and auto-deletes after 404/410 or 5 failures.
 */
import { query } from '../db';
import { PushSubscriptionInput, StoredPushSubscription } from './types';

interface PushSubscriptionRow {
  id: string | number;
  endpoint: string;
  p256dh: string;
  auth: string;
  match_id: string;
  user_id: string | null;
  last_sent_at: Date | string | null;
  sent_today: number;
  sent_day: Date | string | null;
  failures: number;
}

function toStored(row: PushSubscriptionRow): StoredPushSubscription {
  return {
    id: Number(row.id),
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    matchId: row.match_id,
    userId: row.user_id,
    lastSentAt: row.last_sent_at ? new Date(row.last_sent_at) : null,
    sentToday: Number(row.sent_today),
    sentDay:
      row.sent_day instanceof Date
        ? row.sent_day.toISOString().slice(0, 10)
        : row.sent_day
          ? String(row.sent_day).slice(0, 10)
          : null,
    failures: Number(row.failures)
  };
}

export async function upsertPushSubscription(input: {
  matchId: string;
  userId?: string | null;
  userAgent?: string | null;
  subscription: PushSubscriptionInput;
}): Promise<void> {
  await query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, user_id, user_agent, failures)
     VALUES ($1, $2, $3, $4, $5, $6, 0)
     ON CONFLICT (endpoint) DO UPDATE SET
       p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth,
       match_id = EXCLUDED.match_id,
       user_id = COALESCE(EXCLUDED.user_id, push_subscriptions.user_id),
       user_agent = EXCLUDED.user_agent,
       failures = 0`,
    [
      input.subscription.endpoint,
      input.subscription.keys.p256dh,
      input.subscription.keys.auth,
      input.matchId,
      input.userId ?? null,
      input.userAgent ?? null
    ]
  );
}

export async function deletePushSubscriptionByEndpoint(endpoint: string): Promise<void> {
  await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
}

export async function deletePushSubscriptionById(id: number): Promise<void> {
  await query('DELETE FROM push_subscriptions WHERE id = $1', [id]);
}

export async function findPushSubscriptionByEndpoint(
  endpoint: string
): Promise<StoredPushSubscription | null> {
  const res = await query<PushSubscriptionRow>(
    'SELECT * FROM push_subscriptions WHERE endpoint = $1 LIMIT 1',
    [endpoint]
  );
  return res.rows.length > 0 ? toStored(res.rows[0]) : null;
}

export async function findEligibleMatchSubscriptions(
  matchId: string,
  now: Date
): Promise<StoredPushSubscription[]> {
  const cooldownCutoff = new Date(now.getTime() - 30_000);
  const todayUtc = now.toISOString().slice(0, 10);
  const res = await query<PushSubscriptionRow>(
    `SELECT * FROM push_subscriptions
     WHERE match_id = $1
       AND (last_sent_at IS NULL OR last_sent_at <= $2)
       AND (sent_day IS NULL OR sent_day < $3::date OR sent_today < 40)
     ORDER BY id ASC`,
    [matchId, cooldownCutoff, todayUtc]
  );
  return res.rows.map(toStored);
}

export async function markPushSentSuccess(id: number, now: Date): Promise<void> {
  const todayUtc = now.toISOString().slice(0, 10);
  await query(
    `UPDATE push_subscriptions
     SET last_sent_at = $2,
         sent_today = CASE WHEN sent_day = $3::date THEN sent_today + 1 ELSE 1 END,
         sent_day = $3::date,
         failures = 0
     WHERE id = $1`,
    [id, now, todayUtc]
  );
}

export async function markPushSendFailure(id: number): Promise<number> {
  const res = await query<{ failures: number }>(
    `UPDATE push_subscriptions
     SET failures = failures + 1
     WHERE id = $1
     RETURNING failures`,
    [id]
  );
  if (res.rows.length === 0) return 0;
  const failures = Number(res.rows[0].failures);
  if (failures >= 5) {
    await deletePushSubscriptionById(id);
  }
  return failures;
}
