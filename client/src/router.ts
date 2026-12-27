/**
 * Minimal hash router for Home (#/), Match (#/match/:id), Login (#/login), Signup (#/signup), and Admin (#/admin).
 * Avoids external router dependencies while supporting safe return-to redirects and browser history.
 */
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'match'; matchId: string }
  | { name: 'login'; nextHash: string | null }
  | { name: 'signup' }
  | { name: 'admin' };

function sanitizeNextHash(rawNext: string | null): string | null {
  if (!rawNext) return null;
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/')) return null;
  return `#${trimmed}`;
}

export function parseHashRoute(hash: string): Route {
  const withoutHash = hash.replace(/^#/, '');
  const qIdx = withoutHash.indexOf('?');
  const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const queryPart = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';

  if (pathPart === '/login') {
    const params = new URLSearchParams(queryPart);
    return { name: 'login', nextHash: sanitizeNextHash(params.get('next')) };
  }
  if (pathPart === '/signup') return { name: 'signup' };
  if (pathPart === '/admin') return { name: 'admin' };
  const match = /^\/match\/([^/]+)$/.exec(pathPart);
  if (match) {
    return { name: 'match', matchId: decodeURIComponent(match[1]) };
  }
  return { name: 'home' };
}

export function useHashRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHashRoute(window.location.hash));

  useEffect(() => {
    const onChange = (): void => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  return route;
}
