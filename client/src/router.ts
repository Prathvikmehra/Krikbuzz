/**
 * Minimal hash router for Home (#/) and Match (#/match/:id) screens.
 * Avoids external router dependencies while supporting deep links and browser back/forward.
 */
import { useEffect, useState } from 'react';

export type Route = { name: 'home' } | { name: 'match'; matchId: string };

export function parseHashRoute(hash: string): Route {
  const clean = hash.replace(/^#/, '');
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
