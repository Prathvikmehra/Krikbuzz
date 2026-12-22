/**
 * Pure helpers for chat input code-point counting, send eligibility, and Retry-After parsing.
 */
export const MAX_CHAT_CHARS = 280;

export function countChatChars(raw: string): number {
  return [...raw.trim()].length;
}

export function canSendChat(raw: string, sending: boolean, cooldownSeconds: number): boolean {
  if (sending || cooldownSeconds > 0) return false;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  return [...trimmed].length <= MAX_CHAT_CHARS;
}

export function parseRetryAfterSeconds(
  retryAfterHeader: string | null | undefined,
  retryAfterMs?: number
): number {
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.max(1, Math.ceil(retryAfterMs / 1000));
  }
  if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
    return Math.max(1, Number(retryAfterHeader.trim()));
  }
  return 5;
}
