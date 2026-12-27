/**
 * PostgreSQL read queries powering the admin console endpoints (/api/admin/*).
 * Aggregates match/entity counts, recent moderation blocks, masked user summaries, and audit logs.
 */
import { query } from '../db';
import { MatchStatus, UserRole } from '../domain/types';
import { maskEmail } from './mask';

export interface AdminOverviewMatch {
  id: string;
  title: string;
  status: MatchStatus;
  isSimulated: boolean;
  simRunning: boolean;
  gameNo: number;
  latestSeq: number;
  lastBallAt: string | null;
  pausedAt: string | null;
  autoResumeAt: string | null;
}

export interface AdminOverviewCounts {
  usersByRole: { fan: number; admin: number };
  chatMessages: number;
  predictions: number;
  scoredPredictions: number;
  pushSubscriptions: number;
  moderationBlocks24h: number;
  balls: number;
}

export interface ModerationLogEntry {
  id: number;
  createdAt: string;
  matchId: string | null;
  layer: 'rules' | 'llm';
  category: string | null;
  excerpt: string;
  userName: string | null;
}

export interface AdminUserSummary {
  id: string;
  name: string;
  emailMasked: string;
  role: UserRole;
  createdAt: string;
  chatCount: number;
  predictionCount: number;
}

export interface AdminAuditEntry {
  id: number;
  createdAt: string;
  adminName: string;
  action: string;
  params: Record<string, unknown>;
}

interface OverviewMatchRow {
  id: string;
  title: string;
  status: MatchStatus;
  is_simulated: boolean;
  sim_running: boolean;
  sim_paused_at: Date | string | null;
  current_game_no: number;
  last_seq: string | number;
  last_ball_at: Date | string | null;
}

export async function listAdminOverviewMatches(
  simStopMaxSeconds: number
): Promise<AdminOverviewMatch[]> {
  const res = await query<OverviewMatchRow>(
    `SELECT
       m.id,
       m.title,
       m.status,
       m.is_simulated,
       m.sim_running,
       m.sim_paused_at,
       m.current_game_no,
       m.last_seq,
       b.last_ball_at
     FROM matches m
     LEFT JOIN (
       SELECT match_id, MAX(created_at) AS last_ball_at
       FROM balls
       GROUP BY match_id
     ) b ON b.match_id = m.id
     ORDER BY
       CASE m.status WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,
       m.id ASC`
  );

  return res.rows.map((row) => {
    const pausedAtDate =
      !row.sim_running && row.is_simulated && row.sim_paused_at
        ? new Date(row.sim_paused_at)
        : null;
    const autoResumeDate = pausedAtDate
      ? new Date(pausedAtDate.getTime() + simStopMaxSeconds * 1000)
      : null;

    return {
      id: row.id,
      title: row.title,
      status: row.status,
      isSimulated: row.is_simulated,
      simRunning: row.sim_running,
      gameNo: Number(row.current_game_no),
      latestSeq: Number(row.last_seq),
      lastBallAt: row.last_ball_at ? new Date(row.last_ball_at).toISOString() : null,
      pausedAt: pausedAtDate ? pausedAtDate.toISOString() : null,
      autoResumeAt: autoResumeDate ? autoResumeDate.toISOString() : null
    };
  });
}

interface CountsRow {
  fan_users: string | number;
  admin_users: string | number;
  chat_messages: string | number;
  predictions: string | number;
  scored_predictions: string | number;
  push_subscriptions: string | number;
  moderation_blocks_24h: string | number;
  balls: string | number;
}

export async function getAdminOverviewCounts(): Promise<AdminOverviewCounts> {
  const res = await query<CountsRow>(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE role = 'fan') AS fan_users,
       (SELECT COUNT(*) FROM users WHERE role = 'admin') AS admin_users,
       (SELECT COUNT(*) FROM chat_messages) AS chat_messages,
       (SELECT COUNT(*) FROM predictions) AS predictions,
       (SELECT COUNT(*) FROM predictions WHERE status = 'scored') AS scored_predictions,
       (SELECT COUNT(*) FROM push_subscriptions) AS push_subscriptions,
       (SELECT COUNT(*) FROM moderation_log WHERE created_at >= now() - interval '24 hours') AS moderation_blocks_24h,
       (SELECT COUNT(*) FROM balls) AS balls`
  );
  const r = res.rows[0];
  return {
    usersByRole: {
      fan: Number(r.fan_users),
      admin: Number(r.admin_users)
    },
    chatMessages: Number(r.chat_messages),
    predictions: Number(r.predictions),
    scoredPredictions: Number(r.scored_predictions),
    pushSubscriptions: Number(r.push_subscriptions),
    moderationBlocks24h: Number(r.moderation_blocks_24h),
    balls: Number(r.balls)
  };
}

interface ModerationLogRow {
  id: string | number;
  created_at: Date | string;
  match_id: string | null;
  layer: 'rules' | 'llm';
  category: string | null;
  excerpt: string;
  user_name: string | null;
}

export async function listModerationLogEntries(limit: number): Promise<ModerationLogEntry[]> {
  const res = await query<ModerationLogRow>(
    `SELECT
       ml.id,
       ml.created_at,
       ml.match_id,
       ml.layer,
       ml.category,
       ml.excerpt,
       u.name AS user_name
     FROM moderation_log ml
     LEFT JOIN users u ON u.id = ml.user_id
     ORDER BY ml.created_at DESC, ml.id DESC
     LIMIT $1`,
    [limit]
  );

  return res.rows.map((row) => ({
    id: Number(row.id),
    createdAt: new Date(row.created_at).toISOString(),
    matchId: row.match_id,
    layer: row.layer,
    category: row.category,
    excerpt: row.excerpt.slice(0, 60),
    userName: row.user_name ?? null
  }));
}

interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  created_at: Date | string;
  chat_count: string | number;
  prediction_count: string | number;
}

export async function listAdminUserSummaries(limit: number): Promise<AdminUserSummary[]> {
  const res = await query<AdminUserRow>(
    `SELECT
       u.id,
       u.name,
       u.email,
       u.role,
       u.created_at,
       COALESCE(c.cnt, 0) AS chat_count,
       COALESCE(p.cnt, 0) AS prediction_count
     FROM users u
     LEFT JOIN (
       SELECT user_id, COUNT(*) AS cnt
       FROM chat_messages
       GROUP BY user_id
     ) c ON c.user_id = u.id
     LEFT JOIN (
       SELECT user_id, COUNT(*) AS cnt
       FROM predictions
       GROUP BY user_id
     ) p ON p.user_id = u.id
     ORDER BY u.created_at DESC, u.id DESC
     LIMIT $1`,
    [limit]
  );

  return res.rows.map((row) => ({
    id: row.id,
    name: row.name,
    emailMasked: maskEmail(row.email),
    role: row.role,
    createdAt: new Date(row.created_at).toISOString(),
    chatCount: Number(row.chat_count),
    predictionCount: Number(row.prediction_count)
  }));
}

interface AdminAuditRow {
  id: string | number;
  created_at: Date | string;
  admin_name: string;
  action: string;
  params: Record<string, unknown> | null;
}

export async function listAdminAuditEntries(limit: number): Promise<AdminAuditEntry[]> {
  const res = await query<AdminAuditRow>(
    `SELECT id, created_at, admin_name, action, params
     FROM admin_audit
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [limit]
  );

  return res.rows.map((row) => ({
    id: Number(row.id),
    createdAt: new Date(row.created_at).toISOString(),
    adminName: row.admin_name,
    action: row.action,
    params: row.params && typeof row.params === 'object' ? row.params : {}
  }));
}
