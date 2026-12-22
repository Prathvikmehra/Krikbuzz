/**
 * Multi-provider LLM router with per-purpose ordering, token-bucket rate limits, circuit breakers, and concurrency caps.
 * Never throws: returns { ok: false, reason } when every configured provider fails or is throttled.
 */
import { AppConfig } from '../config';
import { GeminiProvider } from './gemini';
import { GroqProvider } from './groq';
import { LlmCallError, LlmProvider, LlmPurpose, LlmRequest } from './types';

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

export interface LlmRouterOptions {
  providers: Partial<Record<string, LlmProvider>>;
  rpm: Record<string, number>;
  orders: Record<LlmPurpose, string[]>;
  concurrencyCaps?: Partial<Record<LlmPurpose, number>>;
  breakerCooldownMs?: number;
  now?: () => number;
}

const DEFAULT_CONCURRENCY: Record<LlmPurpose, number> = {
  moderation: 4,
  commentary: 2,
  ask: 4
};

const DEFAULT_BREAKER_MS = 30_000;
const BREAKER_FAILURE_THRESHOLD = 3;

export class LlmRouter {
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly breakers = new Map<string, BreakerState>();
  private readonly inFlight: Record<LlmPurpose, number> = {
    moderation: 0,
    commentary: 0,
    ask: 0
  };
  private readonly now: () => number;
  private readonly breakerCooldownMs: number;
  private readonly concurrencyCaps: Record<LlmPurpose, number>;

  constructor(private readonly opts: LlmRouterOptions) {
    this.now = opts.now ?? Date.now;
    this.breakerCooldownMs = opts.breakerCooldownMs ?? DEFAULT_BREAKER_MS;
    this.concurrencyCaps = { ...DEFAULT_CONCURRENCY, ...(opts.concurrencyCaps ?? {}) };

    for (const [name, provider] of Object.entries(opts.providers)) {
      if (!provider) continue;
      const rpm = Math.max(1, opts.rpm[name] ?? 10);
      this.buckets.set(name, { rpm, tokens: rpm, lastRefillMs: this.now() });
      this.breakers.set(name, { consecutiveFailures: 0, openUntilMs: 0 });
    }
  }

  hasAvailableProvider(purpose: LlmPurpose): boolean {
    const order = this.opts.orders[purpose] ?? [];
    return order.some((name) => Boolean(this.opts.providers[name]));
  }

  private tryConsumeToken(providerName: string): boolean {
    const bucket = this.buckets.get(providerName);
    if (!bucket) return false;
    const t = this.now();
    const elapsed = Math.max(0, t - bucket.lastRefillMs);
    bucket.tokens = Math.min(bucket.rpm, bucket.tokens + (elapsed * bucket.rpm) / 60_000);
    bucket.lastRefillMs = t;

    if (bucket.tokens < 1) {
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
    const cap = this.concurrencyCaps[purpose];
    if (this.inFlight[purpose] >= cap) {
      return { ok: false, reason: 'concurrency_cap', errors: [] };
    }

    this.inFlight[purpose] += 1;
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
        if (!this.tryConsumeToken(name)) {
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
      moderation: enabledFor(config.LLM_ORDER_MODERATION),
      commentary: enabledFor(config.LLM_ORDER_COMMENTARY),
      ask: enabledFor(config.LLM_ORDER_ASK)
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
      ask: parseOrder(config.LLM_ORDER_ASK)
    }
  });
}
