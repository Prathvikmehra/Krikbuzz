/**
 * Minimal hash router for Home (#/), Match (#/match/:id), Login (#/login), and Signup (#/signup).
 * Avoids external router dependencies while supporting deep links and browser history.
 */
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'match'; matchId: string }
  | { name: 'login' }
  | { name: 'signup' };

export function parseHashRoute(hash: string): Route {
  const clean = hash.replace(/^#/, '');
  if (clean === '/login') return { name: 'login' };
  if (clean === '/signup') return { name: 'signup' };
  const match = /^\/match\/([^/]+)$/.exec(clean);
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
