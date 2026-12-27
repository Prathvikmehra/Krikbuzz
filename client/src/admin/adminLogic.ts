/**
 * Pure framework-free helpers for the #/admin route guard, quota thresholds, countdowns, and instance sampling.
 * Keeps business rules and formatting deterministic and unit-testable in Node without DOM dependencies.
 */

export type AdminRouteState = 'login' | 'denied' | 'ok';

export interface MinimalAuthState {
  user: { role: string } | null;
}

export function adminRouteState(auth: MinimalAuthState): AdminRouteState {
  if (!auth.user) return 'login';
  if (auth.user.role !== 'admin') return 'denied';
  return 'ok';
}

export type QuotaSeverity = 'ok' | 'warn' | 'exhausted';

export interface QuotaSummary {
  used: number;
  cap: number;
  percent: number;
  severity: QuotaSeverity;
  text: string;
}

export function quotaProgress(used: number, cap: number): QuotaSummary {
  const safeUsed = Math.max(0, Math.round(used));
  const safeCap = Math.max(0, Math.round(cap));
  if (safeCap === 0) {
    return {
      used: safeUsed,
      cap: 0,
      percent: 100,
      severity: 'exhausted',
      text: `${safeUsed} / 0 calls`
    };
  }
  const ratio = safeUsed / safeCap;
  const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  const severity: QuotaSeverity = ratio >= 1 ? 'exhausted' : ratio >= 0.8 ? 'warn' : 'ok';
  return {
    used: safeUsed,
    cap: safeCap,
    percent,
    severity,
    text: `${safeUsed} / ${safeCap} calls`
  };
}

export function formatMaskedEmail(value: string | null | undefined): string {
  if (!value) return '—';
  const trimmed = value.trim();
  if (!trimmed) return '—';
  if (/^[^@\s]\*\*\*@[^@\s]+$/.test(trimmed)) {
    return trimmed;
  }
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) {
    return '***';
  }
  return `${trimmed[0]}***@${trimmed.slice(atIdx + 1)}`;
}

export function formatCountdownMs(remainingMs: number): string {
  const clamped = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function computeServerNowMs(
  serverNowIso: string | null,
  sampledAtClientMs: number,
  clientNowMs: number
): number {
  const parsed = serverNowIso ? Date.parse(serverNowIso) : Number.NaN;
  if (Number.isNaN(parsed)) return clientNowMs;
  const elapsedSinceFetch = Math.max(0, clientNowMs - sampledAtClientMs);
  return parsed + elapsedSinceFetch;
}

export function formatCountdownToIso(targetIso: string | null, serverNowMs: number): string | null {
  if (!targetIso) return null;
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return null;
  return formatCountdownMs(targetMs - serverNowMs);
}

export function formatElapsedSinceIso(pastIso: string | null, serverNowMs: number): string {
  if (!pastIso) return '—';
  const pastMs = Date.parse(pastIso);
  if (Number.isNaN(pastMs)) return '—';
  const diffSec = Math.max(0, Math.floor((serverNowMs - pastMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs}s ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m ago`;
}

export function formatUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export interface StatusInstanceInput {
  instanceId: string;
  leader: boolean;
  redis: 'connected' | 'down' | 'disabled';
  wsConnections: number;
  ringLastSeq: number | null;
  uptimeSeconds: number;
}

export interface DiscoveredInstance {
  id: string;
  shortId: string;
  leader: boolean;
  redis: 'connected' | 'down' | 'disabled';
  wsConnections: number;
  ringLastSeq: number | null;
  uptimeSeconds: number;
  lastSeenMs: number;
}

export function updateInstanceSamples(
  prev: readonly DiscoveredInstance[],
  sample: StatusInstanceInput,
  nowMs: number,
  windowMs = 60_000
): DiscoveredInstance[] {
  const cutoff = nowMs - windowMs;
  const byId = new Map<string, DiscoveredInstance>();

  for (const item of prev) {
    if (item.lastSeenMs >= cutoff) {
      byId.set(item.id, item);
    }
  }

  byId.set(sample.instanceId, {
    id: sample.instanceId,
    shortId: sample.instanceId.slice(-6),
    leader: sample.leader,
    redis: sample.redis,
    wsConnections: sample.wsConnections,
    ringLastSeq: sample.ringLastSeq,
    uptimeSeconds: sample.uptimeSeconds,
    lastSeenMs: nowMs
  });

  return Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
}
