/**
 * PostgreSQL and in-memory persistence adapters for daily per-lane, per-purpose LLM usage counters.
 * Prevents server restarts and multi-instance deployments from exceeding free-tier daily quotas.
 */
import { query } from '../db';

export interface LlmUsageRow {
  lane: string;
  purpose: string;
  calls: number;
  tokens: number;
}

export interface UsageStore {
  loadDayUsage(dayUtc: string): Promise<LlmUsageRow[]>;
  incrementUsage(dayUtc: string, lane: string, purpose: string, tokens: number): Promise<void>;
}

export class PgUsageStore implements UsageStore {
  async loadDayUsage(dayUtc: string): Promise<LlmUsageRow[]> {
    const res = await query<{ lane: string; purpose: string; calls: number; tokens: number }>(
      'SELECT lane, purpose, calls, tokens FROM llm_usage WHERE day = $1::date',
      [dayUtc]
    );
    return res.rows.map((r) => ({
      lane: r.lane,
      purpose: r.purpose,
      calls: Number(r.calls),
      tokens: Number(r.tokens)
    }));
  }

  async incrementUsage(dayUtc: string, lane: string, purpose: string, tokens: number): Promise<void> {
    await query(
      `INSERT INTO llm_usage (day, lane, purpose, calls, tokens)
       VALUES ($1::date, $2, $3, 1, $4)
       ON CONFLICT (day, lane, purpose)
       DO UPDATE SET calls = llm_usage.calls + 1, tokens = llm_usage.tokens + EXCLUDED.tokens`,
      [dayUtc, lane, purpose, Math.max(0, Math.round(tokens))]
    );
  }
}

export class InMemoryUsageStore implements UsageStore {
  private readonly rows = new Map<string, LlmUsageRow & { day: string }>();

  async loadDayUsage(dayUtc: string): Promise<LlmUsageRow[]> {
    const out: LlmUsageRow[] = [];
    for (const r of this.rows.values()) {
      if (r.day === dayUtc) {
        out.push({ lane: r.lane, purpose: r.purpose, calls: r.calls, tokens: r.tokens });
      }
    }
    return out;
  }

  async incrementUsage(dayUtc: string, lane: string, purpose: string, tokens: number): Promise<void> {
    const key = `${dayUtc}:${lane}:${purpose}`;
    const existing = this.rows.get(key);
    if (existing) {
      existing.calls += 1;
      existing.tokens += Math.max(0, Math.round(tokens));
    } else {
      this.rows.set(key, {
        day: dayUtc,
        lane,
        purpose,
        calls: 1,
        tokens: Math.max(0, Math.round(tokens))
      });
    }
  }
}
