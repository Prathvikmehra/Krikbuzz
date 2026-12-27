/**
 * Node-environment unit tests for pure admin console helpers (route guard, quota math, masking, countdowns, and instance sampling).
 */
import { describe, expect, it } from 'vitest';
import {
  adminRouteState,
  computeServerNowMs,
  formatCountdownToIso,
  formatElapsedSinceIso,
  formatMaskedEmail,
  quotaProgress,
  updateInstanceSamples
} from '../src/admin/adminLogic';

describe('admin/adminRouteState', () => {
  it('returns login when signed out, denied for fans, and ok for admins', () => {
    expect(adminRouteState({ user: null })).toBe('login');
    expect(adminRouteState({ user: { role: 'fan' } })).toBe('denied');
    expect(adminRouteState({ user: { role: 'admin' } })).toBe('ok');
  });
});

describe('admin/quotaProgress', () => {
  it('computes clamped percent, text, and 80%/100% warning thresholds', () => {
    expect(quotaProgress(42, 440)).toEqual({
      used: 42,
      cap: 440,
      percent: 10,
      severity: 'ok',
      text: '42 / 440 calls'
    });
    expect(quotaProgress(80, 100)).toEqual({
      used: 80,
      cap: 100,
      percent: 80,
      severity: 'warn',
      text: '80 / 100 calls'
    });
    expect(quotaProgress(120, 100)).toEqual({
      used: 120,
      cap: 100,
      percent: 100,
      severity: 'exhausted',
      text: '120 / 100 calls'
    });
    expect(quotaProgress(0, 0).severity).toBe('exhausted');
  });
});

describe('admin/formatMaskedEmail', () => {
  it('preserves masked emails, masks raw fallback inputs, and handles empty strings', () => {
    expect(formatMaskedEmail('p***@gmail.com')).toBe('p***@gmail.com');
    expect(formatMaskedEmail('prathvik@gmail.com')).toBe('p***@gmail.com');
    expect(formatMaskedEmail('')).toBe('—');
    expect(formatMaskedEmail('bad-input')).toBe('***');
  });
});

describe('admin/countdown and elapsed formatters', () => {
  it('computes server-skew-safe countdowns and elapsed labels', () => {
    const serverNow = computeServerNowMs('2026-12-27T10:00:00.000Z', 1000, 3500);
    expect(new Date(serverNow).toISOString()).toBe('2026-12-27T10:00:02.500Z');

    expect(formatCountdownToIso('2026-12-27T10:01:32.500Z', serverNow)).toBe('01:30');
    expect(formatCountdownToIso('2026-12-27T09:59:00.000Z', serverNow)).toBe('00:00');
    expect(formatElapsedSinceIso('2026-12-27T09:59:50.000Z', serverNow)).toBe('12s ago');
    expect(formatElapsedSinceIso('2026-12-27T09:57:02.500Z', serverNow)).toBe('3m 0s ago');
  });
});

describe('admin/updateInstanceSamples', () => {
  it('tracks distinct instanceIds seen inside 60s, updates existing entries, and prunes stale nodes', () => {
    const s1 = updateInstanceSamples(
      [],
      {
        instanceId: 'srv-alpha-123456',
        leader: true,
        redis: 'connected',
        wsConnections: 12,
        ringLastSeq: 40,
        uptimeSeconds: 120
      },
      10_000
    );
    expect(s1).toHaveLength(1);
    expect(s1[0].shortId).toBe('123456');

    const s2 = updateInstanceSamples(
      s1,
      {
        instanceId: 'srv-beta-abcdef',
        leader: false,
        redis: 'connected',
        wsConnections: 9,
        ringLastSeq: 40,
        uptimeSeconds: 118
      },
      25_000
    );
    expect(s2.map((x) => x.shortId)).toEqual(['123456', 'abcdef']);

    // At t=75_000, cutoff is 15_000 so srv-alpha (seen at 10_000) is pruned and beta is refreshed
    const s3 = updateInstanceSamples(
      s2,
      {
        instanceId: 'srv-beta-abcdef',
        leader: false,
        redis: 'connected',
        wsConnections: 15,
        ringLastSeq: 44,
        uptimeSeconds: 168
      },
      75_000
    );
    expect(s3).toHaveLength(1);
    expect(s3[0].shortId).toBe('abcdef');
    expect(s3[0].wsConnections).toBe(15);
  });
});
