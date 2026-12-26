/**
 * Postgres and in-memory persistence for the demo commentary boost window.
 * Storing boost expiry in PostgreSQL lets multiple server instances agree on temporary 'all' mode.
 */
import { query } from '../db';

export interface BoostStatus {
  active: boolean;
  until: string | null;
}

export interface BoostStore {
  getBoostStatus(matchId: string, nowMs?: number): Promise<BoostStatus>;
  setBoostMinutes(matchId: string, minutes: number, nowMs?: number): Promise<BoostStatus>;
  clearBoost(matchId: string): Promise<BoostStatus>;
}

export class PgBoostStore implements BoostStore {
  constructor(private readonly now: () => number = Date.now) {}

  async getBoostStatus(matchId: string, nowMs = this.now()): Promise<BoostStatus> {
    const res = await query<{ expires_at: Date }>(
      'SELECT expires_at FROM commentary_boost WHERE match_id = $1',
      [matchId]
    );
    if (res.rows.length === 0) {
      return { active: false, until: null };
    }
    const expiresAt = new Date(res.rows[0].expires_at);
    if (expiresAt.getTime() <= nowMs) {
      return { active: false, until: null };
    }
    return { active: true, until: expiresAt.toISOString() };
  }

  async setBoostMinutes(
    matchId: string,
    minutes: number,
    nowMs = this.now()
  ): Promise<BoostStatus> {
    const expiresAt = new Date(nowMs + minutes * 60_000);
    await query(
      `INSERT INTO commentary_boost (match_id, expires_at, updated_at)
       VALUES ($1, $2::timestamptz, now())
       ON CONFLICT (match_id)
       DO UPDATE SET expires_at = EXCLUDED.expires_at, updated_at = now()`,
      [matchId, expiresAt.toISOString()]
    );
    return { active: true, until: expiresAt.toISOString() };
  }

  async clearBoost(matchId: string): Promise<BoostStatus> {
    await query('DELETE FROM commentary_boost WHERE match_id = $1', [matchId]);
    return { active: false, until: null };
  }
}

export class InMemoryBoostStore implements BoostStore {
  private readonly untilByMatch = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  async getBoostStatus(matchId: string, nowMs = this.now()): Promise<BoostStatus> {
    const until = this.untilByMatch.get(matchId);
    if (until === undefined || until <= nowMs) {
      return { active: false, until: null };
    }
    return { active: true, until: new Date(until).toISOString() };
  }

  async setBoostMinutes(
    matchId: string,
    minutes: number,
    nowMs = this.now()
  ): Promise<BoostStatus> {
    const until = nowMs + minutes * 60_000;
    this.untilByMatch.set(matchId, until);
    return { active: true, until: new Date(until).toISOString() };
  }

  async clearBoost(matchId: string): Promise<BoostStatus> {
    this.untilByMatch.delete(matchId);
    return { active: false, until: null };
  }
}
