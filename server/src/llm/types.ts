/**
 * Shared types for the lane-based multi-provider LLM abstraction used across the server.
 * Keeps provider clients, token usage, routers, and fake test doubles cleanly typed.
 */
export type LlmPurpose = 'moderation' | 'commentary' | 'ask' | 'summary';
export type LlmPriority = 'high' | 'low';

export interface LlmRequest {
  system: string;
  user: string;
  json?: boolean;
  maxTokens: number;
  timeoutMs: number;
}

export interface LlmCompletion {
  text: string;
  tokens?: number;
}

export interface LlmProvider {
  name: string;
  complete(req: LlmRequest): Promise<string>;
  completeWithUsage?(req: LlmRequest): Promise<LlmCompletion>;
}

export type LlmResult =
  | { ok: true; text: string; provider: string; lane?: string; tokens?: number }
  | { ok: false; reason: string };

export class LlmCallError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryAfterMs?: number,
    public readonly responseBody?: string
  ) {
    super(message);
    this.name = 'LlmCallError';
  }
}

export function parseRetryAfterHeader(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return undefined;
}
