/**
 * Lane-based LLM router with per-lane RPM/RPD caps, per-purpose daily shares, commentary hourly cap,
 * 30% priority bucket reservation, DB-backed daily usage mirrors, and 429 long-Retry-After exhaustion.
 */
import { AppConfig } from '../config';
import { logger } from '../logger';
import { GeminiProvider } from './gemini';
import { GroqProvider } from './groq';
import { LlmCallError, LlmPriority, LlmProvider, LlmPurpose, LlmRequest } from './types';
import { PgUsageStore, UsageStore } from './usageRepo';

export interface LaneOutcome {
  lane: string;
  outcome: string;
}

export type RouterLlmResult =
  | {
      ok: true;
      text: string;
      provider: string;
      lane: string;
      tokens: number;
      errors: string[];
      laneOutcomes: LaneOutcome[];
    }
  | {
      ok: false;
      reason: 'budget' | 'capacity' | 'disabled' | 'timeout' | 'provider_error' | string;
      errors: string[];
      laneOutcomes: LaneOutcome[];
    };

export interface LaneConfig {
  id: string;
  provider: LlmProvider;
  model?: string;
  rpm: number;
  rpd: number;
}

interface TokenBucket {
  rpm: number;
  tokens: number;
  lastRefillMs: number;
}

interface BreakerState {
  consecutiveFailures: number;
  openUntilMs: number;
  exhaustedUntilMs: number;
}

export interface LaneStats {
  id: string;
  model: string;
  calls: number;
  failures: number;
  tokens: number;
  usedToday: number;
  capToday: number | null;
  circuit: 'closed' | 'open' | 'exhausted';
}

export interface PurposeStats {
  name: LlmPurpose;
  priority: LlmPriority;
  calls: number;
  failures: number;
  validationFailures: number;
  tokens: number;
  avgTokens: number;
  dailyMax: number | null;
  dailyUsed: number;
  budgetLeft: number | null;
  hourlyMax: number | null;
  hourlyUsed: number;
  failureReasons: Record<string, number>;
}

export interface LlmStatsSnapshot {
  dateUtc: string;
  hourUtc: string;
  lanes: Record<string, LaneStats>;
  purposes: Record<LlmPurpose, PurposeStats>;
}

export interface ModerationLatencySummary {
  count: number;
  p50Ms: number;
  p95Ms: number;
  lastLane: string | null;
}

export interface PublicLlmStatus {
  enabled: boolean;
  lanes: Array<{
    id: string;
    usedToday: number;
    capToday: number | null;
    circuit: 'closed' | 'open' | 'exhausted';
  }>;
  purposes: Array<{
    name: LlmPurpose;
    usedToday: number;
    capToday: number | null;
  }>;
  providersEnabledPerPurpose: Record<LlmPurpose, string[]>;
  latency: {
    moderation: ModerationLatencySummary;
  };
}

export interface LlmRouterOptions {
  enabled?: boolean;
  // Either pass explicit lanes OR legacy { providers, rpm } for unit-test convenience.
  lanes?: LaneConfig[];
  providers?: Partial<Record<string, LlmProvider>>;
  rpm?: Record<string, number>;
  orders: Partial<Record<LlmPurpose, string[]>>;
  concurrencyCaps?: Partial<Record<LlmPurpose, number>>;
  dailyMax?: Partial<Record<LlmPurpose, number | null>>;
  hourlyMax?: Partial<Record<LlmPurpose, number | null>>;
  breakerCooldownMs?: number;
  usageStore?: UsageStore;
  now?: () => number;
}

const PURPOSES: readonly LlmPurpose[] = ['moderation', 'commentary', 'ask', 'summary'];

export const PURPOSE_PRIORITY: Record<LlmPurpose, LlmPriority> = {
  moderation: 'high',
  ask: 'high',
  commentary: 'low',
  summary: 'low'
};

const DEFAULT_CONCURRENCY: Record<LlmPurpose, number> = {
  moderation: 4,
  commentary: 2,
  ask: 4,
  summary: 2
};

const DEFAULT_DAILY_MAX: Record<LlmPurpose, number | null> = {
  moderation: 250,
  commentary: 150,
  ask: 150,
  summary: 40
};

const DEFAULT_HOURLY_MAX: Record<LlmPurpose, number | null> = {
  moderation: null,
  commentary: 40,
  ask: null,
  summary: null
};

const RESERVE_RATIO_FOR_HIGH = 0.3;
const DEFAULT_BREAKER_MS = 30_000;
const BREAKER_FAILURE_THRESHOLD = 3;
const LONG_RETRY_EXHAUST_MS = 10 * 60_000;
const LATENCY_WINDOW_MAX = 50;

interface ModerationLatencyEntry {
  ms: number;
  lane: string;
  outcome: string;
}

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcHourKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 13);
}

function resolveLaneAlias(id: string): string {
  if (id === 'gemini') return 'gemini-lite';
  if (id === 'groq') return 'groq-20b';
  return id;
}

export class LlmRouter {
  private readonly laneConfigs = new Map<string, LaneConfig>();
  private readonly laneOrderList: string[] = [];
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly breakers = new Map<string, BreakerState>();
  private readonly inFlight: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly laneTotalCalls = new Map<string, number>();
  private readonly laneTotalFailures = new Map<string, number>();
  private readonly laneTotalTokens = new Map<string, number>();
  private readonly totalCalls: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly totalFailures: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly totalTokens: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly validationFailures: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly failureReasons: Record<LlmPurpose, Map<string, number>> = {
    moderation: new Map(),
    commentary: new Map(),
    ask: new Map(),
    summary: new Map()
  };
  // Key: `${laneId}:${purpose}`
  private readonly dailyUsage = new Map<string, { calls: number; tokens: number }>();
  private readonly hourlyUsed: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly warn80Today = new Set<LlmPurpose>();
  private readonly budgetWarnedToday = new Set<LlmPurpose>();
  private readonly moderationLatencies: ModerationLatencyEntry[] = [];
  private dbWriteErrorLogged = false;
  private currentDateUtc: string;
  private currentHourUtc: string;
  private readonly now: () => number;
  private readonly breakerCooldownMs: number;
  private readonly concurrencyCaps: Record<LlmPurpose, number>;
  private readonly dailyMax: Record<LlmPurpose, number | null>;
  private readonly hourlyMax: Record<LlmPurpose, number | null>;
  private readonly usageStore?: UsageStore;
  private readonly enabled: boolean;

  constructor(private readonly opts: LlmRouterOptions) {
    this.enabled = opts.enabled ?? true;
    this.now = opts.now ?? Date.now;
    this.breakerCooldownMs = opts.breakerCooldownMs ?? DEFAULT_BREAKER_MS;
    this.concurrencyCaps = { ...DEFAULT_CONCURRENCY, ...(opts.concurrencyCaps ?? {}) };
    this.dailyMax = { ...DEFAULT_DAILY_MAX, ...(opts.dailyMax ?? {}) };
    this.hourlyMax = { ...DEFAULT_HOURLY_MAX, ...(opts.hourlyMax ?? {}) };
    this.usageStore = opts.usageStore;
    const t = this.now();
    this.currentDateUtc = utcDateKey(t);
    this.currentHourUtc = utcHourKey(t);

    const lanes: LaneConfig[] =
      opts.lanes ??
      Object.entries(opts.providers ?? {})
        .filter((entry): entry is [string, LlmProvider] => Boolean(entry[1]))
        .map(([id, provider]) => ({
          id,
          provider,
          model: id,
          rpm: Math.max(1, opts.rpm?.[id] ?? 10),
          rpd: Number.POSITIVE_INFINITY
        }));

    for (const lane of lanes) {
      const safeRpm = Math.max(1, lane.rpm);
      this.laneConfigs.set(lane.id, { ...lane, rpm: safeRpm });
      this.laneOrderList.push(lane.id);
      this.buckets.set(lane.id, { rpm: safeRpm, tokens: safeRpm, lastRefillMs: t });
      this.breakers.set(lane.id, {
        consecutiveFailures: 0,
        openUntilMs: 0,
        exhaustedUntilMs: 0
      });
      this.laneTotalCalls.set(lane.id, 0);
      this.laneTotalFailures.set(lane.id, 0);
      this.laneTotalTokens.set(lane.id, 0);
    }
  }

  async initPersistence(): Promise<void> {
    await this.syncFromStore();
  }

  async syncFromStore(): Promise<void> {
    if (!this.usageStore) return;
    this.syncClock();
    try {
      const rows = await this.usageStore.loadDayUsage(this.currentDateUtc);
      for (const row of rows) {
        const key = `${row.lane}:${row.purpose}`;
        const local = this.dailyUsage.get(key);
        if (!local) {
          this.dailyUsage.set(key, { calls: row.calls, tokens: row.tokens });
        } else {
          // Take max so concurrent writes from multiple instances or local attempts never go backward.
          local.calls = Math.max(local.calls, row.calls);
          local.tokens = Math.max(local.tokens, row.tokens);
        }
      }
      this.dbWriteErrorLogged = false;
    } catch (err) {
      if (!this.dbWriteErrorLogged) {
        this.dbWriteErrorLogged = true;
        logger.warn({ err }, 'Failed to read llm_usage from DB; using in-memory usage counters');
      }
    }
  }

  private syncClock(): void {
    const t = this.now();
    const today = utcDateKey(t);
    if (today !== this.currentDateUtc) {
      this.currentDateUtc = today;
      this.dailyUsage.clear();
      this.warn80Today.clear();
      this.budgetWarnedToday.clear();
    }
    const hour = utcHourKey(t);
    if (hour !== this.currentHourUtc) {
      this.currentHourUtc = hour;
      for (const p of PURPOSES) {
        this.hourlyUsed[p] = 0;
      }
    }
  }

  private getConfiguredOrder(purpose: LlmPurpose): string[] {
    const raw = this.opts.orders[purpose] ?? [];
    return raw
      .map((name) => (this.laneConfigs.has(name) ? name : resolveLaneAlias(name)))
      .filter((name) => this.laneConfigs.has(name));
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  hasAvailableProvider(purpose: LlmPurpose): boolean {
    return this.enabled && this.getConfiguredOrder(purpose).length > 0;
  }

  private getLaneUsedToday(laneId: string): number {
    let sum = 0;
    const prefix = `${laneId}:`;
    for (const [k, v] of this.dailyUsage.entries()) {
      if (k.startsWith(prefix)) sum += v.calls;
    }
    return sum;
  }

  private getPurposeUsedToday(purpose: LlmPurpose): number {
    let sum = 0;
    const suffix = `:${purpose}`;
    for (const [k, v] of this.dailyUsage.entries()) {
      if (k.endsWith(suffix)) sum += v.calls;
    }
    return sum;
  }

  hasBudget(purpose: LlmPurpose, bypassHourlyCap = false): boolean {
    if (!this.enabled) return false;
    this.syncClock();
    const dMax = this.dailyMax[purpose];
    if (dMax !== null && this.getPurposeUsedToday(purpose) >= dMax) {
      return false;
    }
    if (!bypassHourlyCap) {
      const hMax = this.hourlyMax[purpose];
      if (hMax !== null && this.hourlyUsed[purpose] >= hMax) {
        return false;
      }
    }
    return true;
  }

  // Returns [0..1] fraction of daily share already used (used by Ask phrasing 60% gate).
  getDailyUsageRatio(purpose: LlmPurpose): number {
    this.syncClock();
    const max = this.dailyMax[purpose];
    if (max === null) return 0;
    if (max <= 0) return 1;
    return this.getPurposeUsedToday(purpose) / max;
  }

  // Returns remaining fraction [0..1] of hourly cap (used by commentary moments four/noball gating).
  getHourlyRemainingRatio(purpose: LlmPurpose): number {
    this.syncClock();
    const hMax = this.hourlyMax[purpose];
    if (hMax === null) return 1;
    if (hMax <= 0) return 0;
    return Math.max(0, (hMax - this.hourlyUsed[purpose]) / hMax);
  }

  recordValidationFailure(purpose: LlmPurpose): void {
    this.validationFailures[purpose] += 1;
    this.bumpReason(purpose, 'validation');
  }

  recordParseFailure(purpose: LlmPurpose): void {
    this.bumpReason(purpose, 'parse');
  }

  private bumpReason(purpose: LlmPurpose, reason: string): void {
    const map = this.failureReasons[purpose];
    map.set(reason, (map.get(reason) ?? 0) + 1);
  }

  private getLaneCircuitState(laneId: string): 'closed' | 'open' | 'exhausted' {
    const state = this.breakers.get(laneId);
    if (!state) return 'closed';
    const t = this.now();
    if (t < state.exhaustedUntilMs) return 'exhausted';
    if (t < state.openUntilMs) return 'open';
    return 'closed';
  }

  llmStats(): LlmStatsSnapshot {
    this.syncClock();
    const lanes: Record<string, LaneStats> = {};
    for (const laneId of this.laneOrderList) {
      const cfg = this.laneConfigs.get(laneId)!;
      lanes[laneId] = {
        id: laneId,
        model: cfg.model ?? laneId,
        calls: this.laneTotalCalls.get(laneId) ?? 0,
        failures: this.laneTotalFailures.get(laneId) ?? 0,
        tokens: this.laneTotalTokens.get(laneId) ?? 0,
        usedToday: this.getLaneUsedToday(laneId),
        capToday: Number.isFinite(cfg.rpd) ? cfg.rpd : null,
        circuit: this.getLaneCircuitState(laneId)
      };
    }

    const purposes = {} as Record<LlmPurpose, PurposeStats>;
    for (const p of PURPOSES) {
      const max = this.dailyMax[p];
      const used = this.getPurposeUsedToday(p);
      const calls = this.totalCalls[p];
      const tokens = this.totalTokens[p];
      const reasons: Record<string, number> = {};
      for (const [k, v] of this.failureReasons[p].entries()) {
        reasons[k] = v;
      }
      purposes[p] = {
        name: p,
        priority: PURPOSE_PRIORITY[p],
        calls,
        failures: this.totalFailures[p],
        validationFailures: this.validationFailures[p],
        tokens,
        avgTokens: calls === 0 ? 0 : Math.round(tokens / calls),
        dailyMax: max,
        dailyUsed: used,
        budgetLeft: max === null ? null : Math.max(0, max - used),
        hourlyMax: this.hourlyMax[p],
        hourlyUsed: this.hourlyUsed[p],
        failureReasons: reasons
      };
    }

    return {
      dateUtc: this.currentDateUtc,
      hourUtc: this.currentHourUtc,
      lanes,
      purposes
    };
  }

  getPublicStatus(): PublicLlmStatus {
    const snap = this.llmStats();
    const providersEnabledPerPurpose = {
      moderation: this.enabled ? this.getConfiguredOrder('moderation') : [],
      commentary: this.enabled ? this.getConfiguredOrder('commentary') : [],
      ask: this.enabled ? this.getConfiguredOrder('ask') : [],
      summary: this.enabled ? this.getConfiguredOrder('summary') : []
    };
    return {
      enabled: this.enabled,
      lanes: this.laneOrderList.map((id) => ({
        id,
        usedToday: snap.lanes[id].usedToday,
        capToday: snap.lanes[id].capToday,
        circuit: snap.lanes[id].circuit
      })),
      purposes: PURPOSES.map((p) => ({
        name: p,
        usedToday: snap.purposes[p].dailyUsed,
        capToday: snap.purposes[p].dailyMax
      })),
      providersEnabledPerPurpose,
      latency: {
        moderation: this.getModerationLatencySummary()
      }
    };
  }

  private recordModerationLatency(ms: number, lane: string, outcome: string): void {
    this.moderationLatencies.push({
      ms: Math.max(0, Math.round(ms)),
      lane,
      outcome
    });
    if (this.moderationLatencies.length > LATENCY_WINDOW_MAX) {
      this.moderationLatencies.shift();
    }
  }

  private getModerationLatencySummary(): ModerationLatencySummary {
    const count = this.moderationLatencies.length;
    if (count === 0) {
      return { count: 0, p50Ms: 0, p95Ms: 0, lastLane: null };
    }
    const sorted = this.moderationLatencies.map((e) => e.ms).sort((a, b) => a - b);
    const p50Idx = Math.min(count - 1, Math.max(0, Math.ceil(0.5 * count) - 1));
    const p95Idx = Math.min(count - 1, Math.max(0, Math.ceil(0.95 * count) - 1));
    return {
      count,
      p50Ms: sorted[p50Idx],
      p95Ms: sorted[p95Idx],
      lastLane: this.moderationLatencies[count - 1].lane
    };
  }

  private refillBucket(bucket: TokenBucket): void {
    const t = this.now();
    const elapsed = Math.max(0, t - bucket.lastRefillMs);
    bucket.tokens = Math.min(bucket.rpm, bucket.tokens + (elapsed * bucket.rpm) / 60_000);
    bucket.lastRefillMs = t;
  }

  private canUseTokenNow(laneId: string, priority: LlmPriority): boolean {
    const bucket = this.buckets.get(laneId);
    if (!bucket) return false;
    this.refillBucket(bucket);
    if (bucket.tokens < 1) return false;
    const reserve = bucket.rpm <= 1 ? 0 : bucket.rpm * RESERVE_RATIO_FOR_HIGH;
    if (priority === 'low' && bucket.tokens - 1 < reserve - 1e-9) {
      return false;
    }
    return true;
  }

  private isLaneLikelyAvailable(laneId: string, priority: LlmPriority): boolean {
    const lane = this.laneConfigs.get(laneId);
    if (!lane) return false;
    if (Number.isFinite(lane.rpd) && this.getLaneUsedToday(laneId) >= lane.rpd) return false;
    if (this.getLaneCircuitState(laneId) !== 'closed') return false;
    return this.canUseTokenNow(laneId, priority);
  }

  private tryConsumeToken(
    laneId: string,
    priority: LlmPriority
  ): 'ok' | 'rpm_reserve' | 'rpm_limit' {
    const bucket = this.buckets.get(laneId);
    if (!bucket) return 'rpm_limit';
    this.refillBucket(bucket);

    if (bucket.tokens < 1) {
      return 'rpm_limit';
    }
    // Keep at least 30% of the bucket reserved for high-priority moderation/ask when rpm > 1.
    const reserve = bucket.rpm <= 1 ? 0 : bucket.rpm * RESERVE_RATIO_FOR_HIGH;
    if (priority === 'low' && bucket.tokens - 1 < reserve - 1e-9) {
      return 'rpm_reserve';
    }
    bucket.tokens -= 1;
    return 'ok';
  }

  private recordSuccess(laneId: string): void {
    const state = this.breakers.get(laneId);
    if (state) {
      state.consecutiveFailures = 0;
      state.openUntilMs = 0;
    }
  }

  private recordFailure(laneId: string, purpose: LlmPurpose, err: unknown): void {
    this.laneTotalFailures.set(laneId, (this.laneTotalFailures.get(laneId) ?? 0) + 1);
    const state = this.breakers.get(laneId);
    if (!state) return;

    const isCallErr = err instanceof LlmCallError;
    const status = isCallErr ? err.status : undefined;
    const retryMs = isCallErr ? err.retryAfterMs : undefined;
    const msg = err instanceof Error ? err.message : '';

    if (status !== undefined) {
      this.bumpReason(purpose, `http_${status}`);
    } else if (/timed out/i.test(msg)) {
      this.bumpReason(purpose, 'timeout');
    } else {
      this.bumpReason(purpose, 'error');
    }

    if (status === 429 && retryMs !== undefined && retryMs > LONG_RETRY_EXHAUST_MS) {
      state.exhaustedUntilMs = this.now() + retryMs;
      logger.warn(
        { lane: laneId, retryAfterMs: retryMs },
        'LLM lane marked exhausted per long provider Retry-After'
      );
      return;
    }

    state.consecutiveFailures += 1;
    if (status === 429 || state.consecutiveFailures >= BREAKER_FAILURE_THRESHOLD) {
      const waitMs =
        retryMs !== undefined && retryMs > 0
          ? Math.max(this.breakerCooldownMs, retryMs)
          : this.breakerCooldownMs;
      state.openUntilMs = this.now() + waitMs;
    }
  }

  private async persistAttempt(
    laneId: string,
    purpose: LlmPurpose,
    tokens: number
  ): Promise<void> {
    const day = this.currentDateUtc;
    const key = `${laneId}:${purpose}`;
    const existing = this.dailyUsage.get(key);
    if (existing) {
      existing.calls += 1;
      existing.tokens += tokens;
    } else {
      this.dailyUsage.set(key, { calls: 1, tokens });
    }
    this.hourlyUsed[purpose] += 1;
    this.totalCalls[purpose] += 1;
    this.totalTokens[purpose] += tokens;
    this.laneTotalCalls.set(laneId, (this.laneTotalCalls.get(laneId) ?? 0) + 1);
    this.laneTotalTokens.set(laneId, (this.laneTotalTokens.get(laneId) ?? 0) + tokens);

    // Emit ONE warning per UTC day when any purpose crosses 80% of its daily share.
    const cap = this.dailyMax[purpose];
    if (cap !== null && cap > 0 && !this.warn80Today.has(purpose)) {
      const used = this.getPurposeUsedToday(purpose);
      if (used / cap >= 0.8) {
        this.warn80Today.add(purpose);
        logger.warn({ purpose, used, cap, dateUtc: day }, 'Purpose exceeded 80% of daily LLM share');
      }
    }

    if (this.usageStore) {
      try {
        await this.usageStore.incrementUsage(day, laneId, purpose, tokens);
      } catch (err) {
        if (!this.dbWriteErrorLogged) {
          this.dbWriteErrorLogged = true;
          logger.warn({ err, lane: laneId, purpose }, 'Failed to persist llm_usage; continuing in memory');
        }
      }
    }
  }

  async complete(
    purpose: LlmPurpose,
    req: LlmRequest,
    completeOpts?: { bypassHourlyCap?: boolean }
  ): Promise<RouterLlmResult> {
    const configuredOrder = this.getConfiguredOrder(purpose);
    try {
      if (!this.enabled) {
        return {
          ok: false,
          reason: 'disabled',
          errors: ['llm_disabled'],
          laneOutcomes: configuredOrder.map((lane) => ({ lane, outcome: 'skipped:disabled' }))
        };
      }

      this.syncClock();

      const dMax = this.dailyMax[purpose];
      if (dMax !== null && this.getPurposeUsedToday(purpose) >= dMax) {
        if (!this.budgetWarnedToday.has(purpose)) {
          this.budgetWarnedToday.add(purpose);
          logger.warn({ purpose, dateUtc: this.currentDateUtc, dailyMax: dMax }, 'Daily LLM share exhausted');
        }
        this.bumpReason(purpose, 'budget');
        return {
          ok: false,
          reason: 'budget',
          errors: [`${purpose}:daily_share_exhausted`],
          laneOutcomes: configuredOrder.map((lane) => ({ lane, outcome: 'skipped:share' }))
        };
      }

      const hMax = this.hourlyMax[purpose];
      if (!completeOpts?.bypassHourlyCap && hMax !== null && this.hourlyUsed[purpose] >= hMax) {
        this.bumpReason(purpose, 'budget');
        return {
          ok: false,
          reason: 'budget',
          errors: [`${purpose}:hourly_cap_exhausted`],
          laneOutcomes: configuredOrder.map((lane) => ({ lane, outcome: 'skipped:share' }))
        };
      }

      const cap = this.concurrencyCaps[purpose];
      if (this.inFlight[purpose] >= cap) {
        this.bumpReason(purpose, 'capacity');
        return {
          ok: false,
          reason: 'capacity',
          errors: ['concurrency_cap'],
          laneOutcomes: configuredOrder.map((lane) => ({ lane, outcome: 'skipped:budget' }))
        };
      }

      if (configuredOrder.length === 0) {
        this.bumpReason(purpose, 'capacity');
        return { ok: false, reason: 'capacity', errors: ['no_lane'], laneOutcomes: [] };
      }

      this.inFlight[purpose] += 1;
      try {
        const deadline = this.now() + req.timeoutMs;
        const errors: string[] = [];
        const laneOutcomes: LaneOutcome[] = [];
        let sawRpdExhausted = false;
        let sawOtherUnavailable = false;
        let attemptedProvider = false;
        let sawTimeout = false;
        const priority = PURPOSE_PRIORITY[purpose];

        for (let idx = 0; idx < configuredOrder.length; idx++) {
          const laneId = configuredOrder[idx];
          const lane = this.laneConfigs.get(laneId);
          if (!lane) continue;

          if (Number.isFinite(lane.rpd) && this.getLaneUsedToday(laneId) >= lane.rpd) {
            sawRpdExhausted = true;
            errors.push(`${laneId}:rpd_exhausted`);
            laneOutcomes.push({ lane: laneId, outcome: 'skipped:budget' });
            continue;
          }

          const circuit = this.getLaneCircuitState(laneId);
          if (circuit === 'exhausted') {
            sawRpdExhausted = true;
            errors.push(`${laneId}:exhausted`);
            laneOutcomes.push({ lane: laneId, outcome: 'skipped:exhausted' });
            continue;
          }
          if (circuit === 'open') {
            sawOtherUnavailable = true;
            this.bumpReason(purpose, 'circuit_open');
            errors.push(`${laneId}:circuit_open`);
            laneOutcomes.push({ lane: laneId, outcome: 'skipped:circuit' });
            continue;
          }

          const tokenCheck = this.tryConsumeToken(laneId, priority);
          if (tokenCheck !== 'ok') {
            sawOtherUnavailable = true;
            errors.push(`${laneId}:rate_limited`);
            laneOutcomes.push({
              lane: laneId,
              outcome: tokenCheck === 'rpm_reserve' ? 'skipped:rpm_reserve' : 'skipped:budget'
            });
            continue;
          }

          const remainingBudget = Math.max(0, deadline - this.now());
          if (remainingBudget <= 0 || (idx > 0 && remainingBudget < 50)) {
            sawOtherUnavailable = true;
            sawTimeout = true;
            this.bumpReason(purpose, 'timeout');
            errors.push(`${laneId}:budget_exhausted`);
            laneOutcomes.push({ lane: laneId, outcome: 'attempted:timeout' });
            break;
          }

          // Only reserve part of the timeout if a downstream lane is actually usable right now.
          const hasUsableFallback = configuredOrder
            .slice(idx + 1)
            .some((nextId) => this.isLaneLikelyAvailable(nextId, priority));
          const perLaneTimeoutMs = hasUsableFallback
            ? Math.max(1, Math.min(Math.floor(req.timeoutMs * 0.65), remainingBudget))
            : remainingBudget;

          attemptedProvider = true;
          const callStarted = this.now();
          try {
            const completion = lane.provider.completeWithUsage
              ? await lane.provider.completeWithUsage({ ...req, timeoutMs: perLaneTimeoutMs })
              : { text: await lane.provider.complete({ ...req, timeoutMs: perLaneTimeoutMs }), tokens: 0 };
            if (purpose === 'moderation') {
              this.recordModerationLatency(this.now() - callStarted, laneId, 'ok');
            }
            const tokens = completion.tokens ?? 0;
            this.recordSuccess(laneId);
            await this.persistAttempt(laneId, purpose, tokens);
            laneOutcomes.push({ lane: laneId, outcome: 'ok' });
            return {
              ok: true,
              text: completion.text,
              provider: lane.provider.name,
              lane: laneId,
              tokens,
              errors,
              laneOutcomes
            };
          } catch (err) {
            this.recordFailure(laneId, purpose, err);
            await this.persistAttempt(laneId, purpose, 0);
            const isCallErr = err instanceof LlmCallError;
            const errMsg = err instanceof Error ? err.message : 'failed';
            let outcome = 'attempted:parse';
            if (isCallErr && err.status !== undefined) {
              outcome = `attempted:http_${err.status}`;
            } else if (/timed out/i.test(errMsg)) {
              outcome = 'attempted:timeout';
              sawTimeout = true;
            }
            if (purpose === 'moderation') {
              this.recordModerationLatency(this.now() - callStarted, laneId, outcome);
            }
            laneOutcomes.push({ lane: laneId, outcome });
            const bodySnippet =
              isCallErr && err.responseBody ? ` ${err.responseBody}` : '';
            errors.push(`${laneId}:${errMsg}${bodySnippet}`);
          }
        }

        if (attemptedProvider) {
          this.totalFailures[purpose] += 1;
          return {
            ok: false,
            reason: sawTimeout && laneOutcomes.some((o) => o.outcome === 'attempted:timeout')
              ? 'timeout'
              : 'provider_error',
            errors,
            laneOutcomes
          };
        }
        if (sawRpdExhausted && !sawOtherUnavailable) {
          this.bumpReason(purpose, 'budget');
          return { ok: false, reason: 'budget', errors, laneOutcomes };
        }
        this.bumpReason(purpose, 'capacity');
        return { ok: false, reason: 'capacity', errors, laneOutcomes };
      } finally {
        this.inFlight[purpose] -= 1;
      }
    } catch (err) {
      logger.warn({ err, purpose }, 'Unexpected LLM router error');
      return {
        ok: false,
        reason: 'capacity',
        errors: ['unexpected_error'],
        laneOutcomes: configuredOrder.map((lane) => ({ lane, outcome: 'attempted:parse' }))
      };
    }
  }
}

function parseOrder(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export function buildLanesFromConfig(config: AppConfig): LaneConfig[] {
  const lanes: LaneConfig[] = [];
  const div = Math.max(1, config.INSTANCE_COUNT);

  if (config.GEMINI_API_KEY) {
    lanes.push({
      id: 'gemini-lite',
      provider: new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL),
      model: config.GEMINI_MODEL,
      rpm: Math.max(1, Math.floor(config.GEMINI_RPM / div)),
      rpd: config.GEMINI_RPD
    });
  }
  if (config.GROQ_API_KEY) {
    lanes.push({
      id: 'groq-20b',
      provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_MODEL),
      model: config.GROQ_MODEL,
      rpm: Math.max(1, Math.floor(config.GROQ_RPM / div)),
      rpd: config.GROQ_20B_RPD
    });
    lanes.push({
      id: 'groq-120b',
      provider: new GroqProvider(config.GROQ_API_KEY, config.GROQ_120B_MODEL),
      model: config.GROQ_120B_MODEL,
      rpm: Math.max(1, Math.floor(config.GROQ_120B_RPM / div)),
      rpd: config.GROQ_120B_RPD
    });
  }
  return lanes;
}

function scaledAskDailyMax(config: AppConfig): number {
  const div = Math.max(1, config.INSTANCE_COUNT);
  if (config.ASK_LLM_DAILY_MAX === 0) return 0;
  return Math.max(1, Math.floor(config.ASK_LLM_DAILY_MAX / div));
}

export function describeLlmConfig(config: AppConfig): Record<string, unknown> {
  const enabledLanes = new Set<string>(buildLanesFromConfig(config).map((l) => l.id));
  const enabledFor = (rawOrder: string) =>
    parseOrder(rawOrder)
      .map(resolveLaneAlias)
      .filter((id) => enabledLanes.has(id));

  return {
    enabled: config.LLM_ENABLED,
    instanceCount: config.INSTANCE_COUNT,
    lanes: {
      'gemini-lite': {
        enabled: Boolean(config.GEMINI_API_KEY),
        model: config.GEMINI_MODEL,
        rpm: Math.max(1, Math.floor(config.GEMINI_RPM / config.INSTANCE_COUNT)),
        rpd: config.GEMINI_RPD
      },
      'groq-20b': {
        enabled: Boolean(config.GROQ_API_KEY),
        model: config.GROQ_MODEL,
        rpm: Math.max(1, Math.floor(config.GROQ_RPM / config.INSTANCE_COUNT)),
        rpd: config.GROQ_20B_RPD
      },
      'groq-120b': {
        enabled: Boolean(config.GROQ_API_KEY),
        model: config.GROQ_120B_MODEL,
        rpm: Math.max(1, Math.floor(config.GROQ_120B_RPM / config.INSTANCE_COUNT)),
        rpd: config.GROQ_120B_RPD
      }
    },
    purposes: {
      moderation: {
        lanes: enabledFor(config.LLM_ORDER_MODERATION),
        priority: PURPOSE_PRIORITY.moderation,
        dailyMax: config.MODERATION_LLM_DAILY_MAX
      },
      commentary: {
        lanes: enabledFor(config.LLM_ORDER_COMMENTARY),
        priority: PURPOSE_PRIORITY.commentary,
        dailyMax: config.COMMENTARY_LLM_DAILY_MAX,
        hourlyMax: config.COMMENTARY_LLM_HOURLY_MAX,
        mode: config.COMMENTARY_MODE
      },
      ask: {
        lanes: enabledFor(config.LLM_ORDER_ASK),
        priority: PURPOSE_PRIORITY.ask,
        dailyMax: scaledAskDailyMax(config)
      },
      summary: {
        lanes: enabledFor(config.LLM_ORDER_SUMMARY),
        priority: PURPOSE_PRIORITY.summary,
        dailyMax: config.SUMMARY_LLM_DAILY_MAX
      }
    }
  };
}

export function createLlmRouterFromConfig(
  config: AppConfig,
  usageStore: UsageStore = new PgUsageStore()
): LlmRouter {
  return new LlmRouter({
    enabled: config.LLM_ENABLED,
    lanes: buildLanesFromConfig(config),
    orders: {
      moderation: parseOrder(config.LLM_ORDER_MODERATION),
      commentary: parseOrder(config.LLM_ORDER_COMMENTARY),
      ask: parseOrder(config.LLM_ORDER_ASK),
      summary: parseOrder(config.LLM_ORDER_SUMMARY)
    },
    dailyMax: {
      moderation: config.MODERATION_LLM_DAILY_MAX,
      commentary: config.COMMENTARY_LLM_DAILY_MAX,
      ask: scaledAskDailyMax(config),
      summary: config.SUMMARY_LLM_DAILY_MAX
    },
    hourlyMax: {
      commentary: config.COMMENTARY_LLM_HOURLY_MAX
    },
    concurrencyCaps: {
      commentary: config.COMMENTARY_CONCURRENCY
    },
    usageStore
  });
}
