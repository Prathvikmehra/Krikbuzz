/**
 * Pure Service Worker interception and caching-strategy decision helpers shared with unit tests.
 * Keeps auth/admin/push/ws/cross-origin/live-stream routes safely bypassed and selects cache tiers.
 */
export function shouldIntercept(reqInfo, selfOrigin) {
  if (!reqInfo || reqInfo.method !== 'GET') {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(reqInfo.url, selfOrigin);
  } catch {
    return false;
  }

  if (parsed.origin !== selfOrigin) {
    return false;
  }

  const hasAuth =
    Boolean(reqInfo.hasAuthorization) ||
    Boolean(
      reqInfo.headers &&
        typeof reqInfo.headers.get === 'function' &&
        reqInfo.headers.get('authorization')
    );
  if (hasAuth) {
    return false;
  }

  const p = parsed.pathname;
  if (p === '/ws' || p.startsWith('/ws/')) {
    return false;
  }
  if (p === '/api/auth' || p.startsWith('/api/auth/')) {
    return false;
  }
  if (p === '/api/admin' || p.startsWith('/api/admin/')) {
    return false;
  }
  if (p === '/api/push' || p.startsWith('/api/push/')) {
    return false;
  }

  return true;
}

export function strategyFor(urlOrPath, mode) {
  let pathname = urlOrPath;
  try {
    pathname = new URL(urlOrPath, 'http://localhost').pathname;
  } catch {
    pathname = String(urlOrPath);
  }

  if (mode === 'navigate') {
    return 'navigate-app-shell';
  }
  if (pathname === '/sw.js') {
    return 'network-only';
  }
  if (pathname.startsWith('/assets/')) {
    return 'cache-first';
  }
  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/manifest.webmanifest' ||
    pathname.startsWith('/icons/')
  ) {
    return 'cache-first';
  }
  if (
    pathname === '/api/matches' ||
    /^\/api\/matches\/[^/]+\/(?:state|summaries|leaderboard)$/.test(pathname)
  ) {
    return 'api-network-first';
  }
  return 'network-only';
}
