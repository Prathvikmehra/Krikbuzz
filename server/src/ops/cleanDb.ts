/**
 * Database stats and safe pre-submission cleanup helpers for chat, predictions, push, moderation, and fan accounts.
 * Enforces dry-run by default and requires both --confirm and --confirm-host=<host> before deleting rows.
 */
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

export interface DbTargetInfo {
  host: string;
  database: string;
}

export interface DbStatsReport {
  target: DbTargetInfo;
  usersByRole: { admin: number; fan: number };
  chatMessages: number;
  predictions: number;
  pushSubscriptions: number;
  moderationLog: number;
  balls: number;
  latestSeq: number;
}

export interface CleanDbOptions {
  connectionUrl: string;
  confirm?: boolean;
  confirmHost?: string;
  keepUsers?: boolean;
}

export type CleanDbResult =
  | {
      mode: 'dry_run';
      refused: false;
      target: DbTargetInfo;
      wouldDelete: {
        chatMessages: number;
        predictions: number;
        pushSubscriptions: number;
        moderationLog: number;
        fanUsers: number;
      };
      preserved: {
        adminUsers: number;
        balls: number;
        latestSeq: number;
      };
    }
  | {
      mode: 'refused';
      refused: true;
      target: DbTargetInfo;
      reason: string;
    }
  | {
      mode: 'cleaned';
      refused: false;
      target: DbTargetInfo;
      deleted: {
        chatMessages: number;
        predictions: number;
        pushSubscriptions: number;
        moderationLog: number;
        fanUsers: number;
      };
      preserved: {
        adminUsers: number;
        balls: number;
        latestSeq: number;
      };
    };

export interface QueryRunner {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export function parseDbTarget(connectionUrl: string): DbTargetInfo {
  const parsed = new URL(connectionUrl);
  return {
    host: parsed.hostname || 'unknown',
    database: parsed.pathname.replace(/^\//, '') || '(default)'
  };
}

export function createOpsPool(connectionUrl: string): Pool {
  const { host } = parseDbTarget(connectionUrl);
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const hasExplicitSslMode = /[?&]sslmode=/i.test(connectionUrl);
  return new Pool({
    connectionString: connectionUrl,
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 30_000,
    ...(!isLocal && !hasExplicitSslMode ? { ssl: { rejectUnauthorized: false } } : {})
  });
}

async function readCount(runner: QueryRunner, sql: string): Promise<number> {
  const res = await runner.query<{ c: string }>(sql);
  return Number(res.rows[0]?.c ?? 0);
}

export async function readDbStats(runner: QueryRunner, connectionUrl: string): Promise<DbStatsReport> {
  const target = parseDbTarget(connectionUrl);
  const roleRes = await runner.query<{ role: string; c: string }>(
    'SELECT role, COUNT(*)::text AS c FROM users GROUP BY role'
  );
  let admin = 0;
  let fan = 0;
  for (const r of roleRes.rows) {
    if (r.role === 'admin') admin = Number(r.c);
    else if (r.role === 'fan') fan = Number(r.c);
  }

  const [chatMessages, predictions, pushSubscriptions, moderationLog, balls, latestSeq] =
    await Promise.all([
      readCount(runner, 'SELECT COUNT(*)::text AS c FROM chat_messages'),
      readCount(runner, 'SELECT COUNT(*)::text AS c FROM predictions'),
      readCount(runner, 'SELECT COUNT(*)::text AS c FROM push_subscriptions'),
      readCount(runner, 'SELECT COUNT(*)::text AS c FROM moderation_log'),
      readCount(runner, 'SELECT COUNT(*)::text AS c FROM balls'),
      readCount(runner, 'SELECT COALESCE(MAX(last_seq), 0)::text AS c FROM matches')
    ]);

  return {
    target,
    usersByRole: { admin, fan },
    chatMessages,
    predictions,
    pushSubscriptions,
    moderationLog,
    balls,
    latestSeq
  };
}

export async function executeDbClean(
  pool: Pool,
  options: CleanDbOptions
): Promise<CleanDbResult> {
  const target = parseDbTarget(options.connectionUrl);
  const hasConfirm = Boolean(options.confirm);
  const hasConfirmHost = options.confirmHost !== undefined;

  if (hasConfirm !== hasConfirmHost) {
    return {
      mode: 'refused',
      refused: true,
      target,
      reason: `Refusing to clean: both --confirm and --confirm-host=${target.host} are required.`
    };
  }

  if (hasConfirm && options.confirmHost?.trim() !== target.host) {
    return {
      mode: 'refused',
      refused: true,
      target,
      reason: `Refusing to clean: --confirm-host (${options.confirmHost ?? ''}) does not match DATABASE_URL host (${target.host}).`
    };
  }

  if (!hasConfirm) {
    const stats = await readDbStats(pool, options.connectionUrl);
    return {
      mode: 'dry_run',
      refused: false,
      target,
      wouldDelete: {
        chatMessages: stats.chatMessages,
        predictions: stats.predictions,
        pushSubscriptions: stats.pushSubscriptions,
        moderationLog: stats.moderationLog,
        fanUsers: options.keepUsers ? 0 : stats.usersByRole.fan
      },
      preserved: {
        adminUsers: stats.usersByRole.admin,
        balls: stats.balls,
        latestSeq: stats.latestSeq
      }
    };
  }

  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');
    const delChat = await client.query('DELETE FROM chat_messages');
    const delPred = await client.query('DELETE FROM predictions');
    const delPush = await client.query('DELETE FROM push_subscriptions');
    const delMod = await client.query('DELETE FROM moderation_log');
    const delFans = options.keepUsers
      ? { rowCount: 0 }
      : await client.query("DELETE FROM users WHERE role = 'fan'");
    await client.query('COMMIT');

    const postStats = await readDbStats(pool, options.connectionUrl);
    return {
      mode: 'cleaned',
      refused: false,
      target,
      deleted: {
        chatMessages: delChat.rowCount ?? 0,
        predictions: delPred.rowCount ?? 0,
        pushSubscriptions: delPush.rowCount ?? 0,
        moderationLog: delMod.rowCount ?? 0,
        fanUsers: delFans.rowCount ?? 0
      },
      preserved: {
        adminUsers: postStats.usersByRole.admin,
        balls: postStats.balls,
        latestSeq: postStats.latestSeq
      }
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
