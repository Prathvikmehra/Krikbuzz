/**
 * Multi-provider LLM router with priority bucket reservation, UTC daily budgets, circuit breakers, and caps.
 * Never throws: returns { ok: false, reason } when throttled, out of budget, or all providers fail.
 */
import { AppConfig } from '../config';
import { logger } from '../logger';
import { GeminiProvider } from './gemini';
import { GroqProvider } from './groq';
import { LlmCallError, LlmPriority, LlmProvider, LlmPurpose, LlmRequest } from './types';

export type RouterLlmResult =
  | { ok: true; text: string; provider: string; errors: string[] }
  | { ok: false; reason: string; errors: string[] };

interface TokenBucket {
  rpm: number;
  tokens: number;
  lastRefillMs: number;
}

interface BreakerState {
  consecutiveFailures: number;
  openUntilMs: number;
}

export interface PurposeStats {
  priority: LlmPriority;
  calls: number;
  failures: number;
  validationFailures: number;
  dailyMax: number | null;
  dailyUsed: number;
  budgetLeft: number | null;
}

export interface LlmStatsSnapshot {
  dateUtc: string;
  purposes: Record<LlmPurpose, PurposeStats>;
}

export interface LlmRouterOptions {
  providers: Partial<Record<string, LlmProvider>>;
  rpm: Record<string, number>;
  orders: Partial<Record<LlmPurpose, string[]>>;
  concurrencyCaps?: Partial<Record<LlmPurpose, number>>;
  dailyMax?: Partial<Record<LlmPurpose, number | null>>;
  breakerCooldownMs?: number;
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
  moderation: null,
  commentary: 5000,
  ask: 1500,
  summary: 300
};

const RESERVE_RATIO_FOR_HIGH = 0.3;
const DEFAULT_BREAKER_MS = 30_000;
const BREAKER_FAILURE_THRESHOLD = 3;

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export class LlmRouter {
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly breakers = new Map<string, BreakerState>();
  private readonly inFlight: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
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
  private readonly validationFailures: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly dailyUsed: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0,
    summary: 0
  };
  private readonly budgetWarnedToday = new Set<LlmPurpose>();
  private currentDateUtc: string;
  private readonly now: () => number;
  private readonly breakerCooldownMs: number;
  private readonly concurrencyCaps: Record<LlmPurpose, number>;
  private readonly dailyMax: Record<LlmPurpose, number | null>;

  constructor(private readonly opts: LlmRouterOptions) {
    this.now = opts.now ?? Date.now;
    this.breakerCooldownMs = opts.breakerCooldownMs ?? DEFAULT_BREAKER_MS;
    this.concurrencyCaps = { ...DEFAULT_CONCURRENCY, ...(opts.concurrencyCaps ?? {}) };
    this.dailyMax = { ...DEFAULT_DAILY_MAX, ...(opts.dailyMax ?? {}) };
    this.currentDateUtc = utcDateKey(this.now());

    for (const [name, provider] of Object.entries(opts.providers)) {
      if (!provider) continue;
      const rpm = Math.max(1, opts.rpm[name] ?? 10);
      this.buckets.set(name, { rpm, tokens: rpm, lastRefillMs: this.now() });
      this.breakers.set(name, { consecutiveFailures: 0, openUntilMs: 0 });
    }
  }

  private syncUtcDay(): void {
    const today = utcDateKey(this.now());
    if (today !== this.currentDateUtc) {
      this.currentDateUtc = today;
      for (const p of PURPOSES) {
        this.dailyUsed[p] = 0;
      }
      this.budgetWarnedToday.clear();
    }
  }

  hasAvailableProvider(purpose: LlmPurpose): boolean {
    const order = this.opts.orders[purpose] ?? [];
    return order.some((name) => Boolean(this.opts.providers[name]));
  }

  hasBudget(purpose: LlmPurpose): boolean {
    this.syncUtcDay();
    const max = this.dailyMax[purpose];
    if (max === null) return true;
    return this.dailyUsed[purpose] < max;
  }

  recordValidationFailure(purpose: LlmPurpose): void {
    this.validationFailures[purpose] += 1;
  }

  llmStats(): LlmStatsSnapshot {
    this.syncUtcDay();
    const purposes = {} as Record<LlmPurpose, PurposeStats>;
    for (const p of PURPOSES) {
      const max = this.dailyMax[p];
      const used = this.dailyUsed[p];
      purposes[p] = {
        priority: PURPOSE_PRIORITY[p],
        calls: this.totalCalls[p],
        failures: this.totalFailures[p],
        validationFailures: this.validationFailures[p],
        dailyMax: max,
        dailyUsed: used,
        budgetLeft: max === null ? null : Math.max(0, max - used)
      };
    }
    return { dateUtc: this.currentDateUtc, purposes };
  }

  private tryConsumeToken(providerName: string, priority: LlmPriority): boolean {
    const bucket = this.buckets.get(providerName);
    if (!bucket) return false;
    const t = this.now();
    const elapsed = Math.max(0, t - bucket.lastRefillMs);
    bucket.tokens = Math.min(bucket.rpm, bucket.tokens + (elapsed * bucket.rpm) / 60_000);
    bucket.lastRefillMs = t;

    if (bucket.tokens < 1) {
      return false;
    }
    // Keep 30% of bucket capacity reserved so high-priority moderation/ask can burst over commentary/summary.
    if (priority === 'low' && bucket.tokens - 1 < bucket.rpm * RESERVE_RATIO_FOR_HIGH - 1e-9) {
      return false;
    }
    bucket.tokens -= 1;
    return true;
  }

  private isBreakerOpen(providerName: string): boolean {
    const state = this.breakers.get(providerName);
    if (!state) return false;
    return this.now() < state.openUntilMs;
  }

  private recordSuccess(providerName: string): void {
    const state = this.breakers.get(providerName);
    if (state) {
      state.consecutiveFailures = 0;
      state.openUntilMs = 0;
    }
  }

  private recordFailure(providerName: string, err: unknown): void {
    const state = this.breakers.get(providerName);
    if (!state) return;

    state.consecutiveFailures += 1;
    const is429 = err instanceof LlmCallError && err.status === 429;
    const retryMs = err instanceof LlmCallError ? err.retryAfterMs : undefined;

    if (is429 || state.consecutiveFailures >= BREAKER_FAILURE_THRESHOLD) {
      const waitMs =
        retryMs !== undefined && retryMs > 0
          ? Math.max(this.breakerCooldownMs, retryMs)
          : this.breakerCooldownMs;
      state.openUntilMs = this.now() + waitMs;
    }
  }

  async complete(purpose: LlmPurpose, req: LlmRequest): Promise<RouterLlmResult> {
    this.syncUtcDay();

    const max = this.dailyMax[purpose];
    if (max !== null && this.dailyUsed[purpose] >= max) {
      if (!this.budgetWarnedToday.has(purpose)) {
        this.budgetWarnedToday.add(purpose);
        logger.warn(
          { purpose, dateUtc: this.currentDateUtc, dailyMax: max },
          'Daily LLM budget exhausted'
        );
      }
      return { ok: false, reason: 'budget', errors: [] };
    }

    const cap = this.concurrencyCaps[purpose];
    if (this.inFlight[purpose] >= cap) {
      return { ok: false, reason: 'concurrency_cap', errors: [] };
    }

    const priority = PURPOSE_PRIORITY[purpose];
    this.inFlight[purpose] += 1;
    let invokedProvider = false;
    try {
      const order = (this.opts.orders[purpose] ?? []).filter((n) =>
        Boolean(this.opts.providers[n])
      );
      if (order.length === 0) {
        return { ok: false, reason: 'no_key', errors: [] };
      }

      const deadline = this.now() + req.timeoutMs;
      let lastReason = 'no_key';
      const errors: string[] = [];

      for (let idx = 0; idx < order.length; idx++) {
        const name = order[idx];
        const provider = this.opts.providers[name];
        if (!provider) continue;

        if (this.isBreakerOpen(name)) {
          lastReason = `${name}:circuit_open`;
          errors.push(lastReason);
          continue;
        }
        if (!this.tryConsumeToken(name, priority)) {
          lastReason = `${name}:rate_limited`;
          errors.push(lastReason);
          continue;
        }

        const remainingBudget = Math.max(0, deadline - this.now());
        if (remainingBudget < 50) {
          lastReason = 'timeout';
          errors.push(`${name}:budget_exhausted`);
          break;
        }

        // Split total timeout budget across remaining providers (e.g., 1.5s first, then remaining 1s).
        const hasMore = idx < order.length - 1;
        const perProviderTimeoutMs = hasMore
          ? Math.max(1, Math.min(Math.floor(req.timeoutMs * 0.6), remainingBudget))
          : remainingBudget;

        if (!invokedProvider) {
          invokedProvider = true;
          this.totalCalls[purpose] += 1;
          this.dailyUsed[purpose] += 1;
        }

        try {
          const text = await provider.complete({ ...req, timeoutMs: perProviderTimeoutMs });
          this.recordSuccess(name);
          return { ok: true, text, provider: name, errors };
        } catch (err) {
          this.recordFailure(name, err);
          const bodySnippet =
            err instanceof LlmCallError && err.responseBody ? ` ${err.responseBody}` : '';
          lastReason =
            err instanceof Error ? `${name}:${err.message}${bodySnippet}` : `${name}:failed`;
          errors.push(lastReason);
        }
      }

      if (invokedProvider) {
        this.totalFailures[purpose] += 1;
      }
      return { ok: false, reason: lastReason, errors };
    } finally {
      this.inFlight[purpose] -= 1;
    }
  }
}

function parseOrder(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export function describeLlmConfig(config: AppConfig): Record<string, unknown> {
  const enabledSet = new Set<string>();
  if (config.GROQ_API_KEY) enabledSet.add('groq');
  if (config.GEMINI_API_KEY) enabledSet.add('gemini');

  const enabledFor = (rawOrder: string) =>
    parseOrder(rawOrder).filter((p) => enabledSet.has(p));

  return {
    providers: {
      groq: { enabled: Boolean(config.GROQ_API_KEY), model: config.GROQ_MODEL, rpm: config.GROQ_RPM },
      gemini: {
        enabled: Boolean(config.GEMINI_API_KEY),
        model: config.GEMINI_MODEL,
        rpm: config.GEMINI_RPM
      }
    },
    purposes: {
      moderation: {
        providers: enabledFor(config.LLM_ORDER_MODERATION),
        priority: PURPOSE_PRIORITY.moderation,
        dailyMax: null
      },
      commentary: {
        providers: enabledFor(config.LLM_ORDER_COMMENTARY),
        priority: PURPOSE_PRIORITY.commentary,
        dailyMax: config.COMMENTARY_LLM_DAILY_MAX
      },
      ask: {
        providers: enabledFor(config.LLM_ORDER_ASK),
        priority: PURPOSE_PRIORITY.ask,
        dailyMax: config.ASK_LLM_DAILY_MAX
      },
      summary: {
        providers: enabledFor(config.LLM_ORDER_SUMMARY),
        priority: PURPOSE_PRIORITY.summary,
        dailyMax: config.SUMMARY_LLM_DAILY_MAX
      }
    }
  };
}

export function createLlmRouterFromConfig(config: AppConfig): LlmRouter {
  const providers: Partial<Record<string, LlmProvider>> = {};
  if (config.GROQ_API_KEY) {
    providers.groq = new GroqProvider(config.GROQ_API_KEY, config.GROQ_MODEL);
  }
  if (config.GEMINI_API_KEY) {
    providers.gemini = new GeminiProvider(config.GEMINI_API_KEY, config.GEMINI_MODEL);
  }

  return new LlmRouter({
    providers,
    rpm: {
      groq: config.GROQ_RPM,
      gemini: config.GEMINI_RPM
    },
    orders: {
      moderation: parseOrder(config.LLM_ORDER_MODERATION),
      commentary: parseOrder(config.LLM_ORDER_COMMENTARY),
      ask: parseOrder(config.LLM_ORDER_ASK),
      summary: parseOrder(config.LLM_ORDER_SUMMARY)
    },
    dailyMax: {
      commentary: config.COMMENTARY_LLM_DAILY_MAX,
      ask: config.ASK_LLM_DAILY_MAX,
      summary: config.SUMMARY_LLM_DAILY_MAX
    },
    concurrencyCaps: {
      commentary: config.COMMENTARY_CONCURRENCY
    }
  });
}
