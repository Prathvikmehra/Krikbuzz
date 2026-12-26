/**
 * Unit tests for PWA Service Worker routing, stale cache header parsing, iOS detection, and update state.
 * Runs cleanly in Node Vitest without requiring a real browser or ServiceWorkerContainer.
 */
import { describe, expect, it } from 'vitest';
import {
  formatOfflineSavedTime,
  initialSwUpdateState,
  isIosSafariBrowser,
  parseSwCacheHeaders,
  swUpdateReducer
} from '../src/pwa/state';
import { shouldIntercept, strategyFor } from '../sw/routing.js';

const ORIGIN = 'https://krikbuzz.example.com';

describe('pwa/sw routing helpers', () => {
  const interceptCases: Array<{
    name: string;
    req: { method: string; url: string; hasAuthorization?: boolean };
    expected: boolean;
  }> = [
    { name: 'GET same-origin root', req: { method: 'GET', url: `${ORIGIN}/` }, expected: true },
    { name: 'GET same-origin state', req: { method: 'GET', url: `${ORIGIN}/api/matches/demo/state` }, expected: true },
    { name: 'POST request ignored', req: { method: 'POST', url: `${ORIGIN}/api/matches/demo/chat` }, expected: false },
    { name: 'DELETE request ignored', req: { method: 'DELETE', url: `${ORIGIN}/api/push/subscribe` }, expected: false },
    { name: 'WebSocket endpoint ignored', req: { method: 'GET', url: `${ORIGIN}/ws?matchId=demo` }, expected: false },
    { name: 'auth route ignored', req: { method: 'GET', url: `${ORIGIN}/api/auth/me` }, expected: false },
    { name: 'admin route ignored', req: { method: 'GET', url: `${ORIGIN}/api/admin/status` }, expected: false },
    { name: 'push route ignored', req: { method: 'GET', url: `${ORIGIN}/api/push/config` }, expected: false },
    {
      name: 'Authorization header ignored',
      req: { method: 'GET', url: `${ORIGIN}/api/matches/demo/state`, hasAuthorization: true },
      expected: false
    },
    {
      name: 'cross-origin ignored',
      req: { method: 'GET', url: 'https://other.example.net/assets/app.js' },
      expected: false
    }
  ];

  it.each(interceptCases)('shouldIntercept: $name', ({ req, expected }) => {
    expect(shouldIntercept(req, ORIGIN)).toBe(expected);
  });

  const strategyCases: Array<{ url: string; mode?: string; expected: string }> = [
    { url: `${ORIGIN}/#/match/demo`, mode: 'navigate', expected: 'navigate-app-shell' },
    { url: `${ORIGIN}/assets/index-abc123.js`, expected: 'cache-first' },
    { url: `${ORIGIN}/manifest.webmanifest`, expected: 'cache-first' },
    { url: `${ORIGIN}/icons/icon-192.png`, expected: 'cache-first' },
    { url: `${ORIGIN}/sw.js`, expected: 'network-only' },
    { url: `${ORIGIN}/api/matches`, expected: 'api-network-first' },
    { url: `${ORIGIN}/api/matches/demo/state`, expected: 'api-network-first' },
    { url: `${ORIGIN}/api/matches/demo/summaries`, expected: 'api-network-first' },
    { url: `${ORIGIN}/api/matches/demo/leaderboard?limit=20`, expected: 'api-network-first' },
    { url: `${ORIGIN}/api/matches/demo/balls?since=0`, expected: 'network-only' },
    { url: `${ORIGIN}/api/matches/demo/chat`, expected: 'network-only' },
    { url: `${ORIGIN}/api/matches/demo/ask`, expected: 'network-only' },
    { url: `${ORIGIN}/api/status`, expected: 'network-only' }
  ];

  it.each(strategyCases)('strategyFor: $url ($mode) -> $expected', ({ url, mode, expected }) => {
    expect(strategyFor(url, mode)).toBe(expected);
  });
});

describe('pwa/state helpers', () => {
  it('parses x-sw-cache and x-sw-cached-at headers and formats HH:MM cleanly', () => {
    const freshHeaders = new Headers({ 'content-type': 'application/json' });
    expect(parseSwCacheHeaders(freshHeaders)).toEqual({ stale: false });

    const cachedIso = '2026-12-26T10:15:00.000Z';
    const staleHeaders = new Headers({
      'x-sw-cache': 'hit',
      'x-sw-cached-at': cachedIso
    });
    expect(parseSwCacheHeaders(staleHeaders)).toEqual({
      stale: true,
      savedAt: cachedIso
    });

    expect(formatOfflineSavedTime(undefined)).toBe('--:--');
    expect(formatOfflineSavedTime('not-a-date')).toBe('--:--');
    expect(formatOfflineSavedTime(cachedIso)).toMatch(/^\d{2}:\d{2}$/);
  });

  it('transitions SW update state across waiting, apply, controllerchange, and detects iOS Safari', () => {
    expect(swUpdateReducer(initialSwUpdateState, { type: 'apply_clicked' })).toEqual({
      hasWaitingWorker: false,
      updating: false
    });

    const waiting = swUpdateReducer(initialSwUpdateState, { type: 'waiting_detected' });
    expect(waiting).toEqual({ hasWaitingWorker: true, updating: false });

    const applying = swUpdateReducer(waiting, { type: 'apply_clicked' });
    expect(applying).toEqual({ hasWaitingWorker: true, updating: true });

    const done = swUpdateReducer(applying, { type: 'controller_changed' });
    expect(done).toEqual(initialSwUpdateState);

    expect(
      isIosSafariBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        false
      )
    ).toBe(true);
    expect(
      isIosSafariBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1',
        false
      )
    ).toBe(false);
    expect(
      isIosSafariBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        true
      )
    ).toBe(false);
  });
});
