/**
 * Pure PWA state helpers for x-sw-cache header parsing, offline timestamp formatting, SW updates, and iOS detection.
 * Tested in Node Vitest without requiring a browser runtime.
 */
export interface SwCacheMeta {
  stale: boolean;
  savedAt?: string;
}

export interface SwUpdateState {
  hasWaitingWorker: boolean;
  updating: boolean;
}

export type SwUpdateAction =
  | { type: 'waiting_detected' }
  | { type: 'apply_clicked' }
  | { type: 'controller_changed' }
  | { type: 'reset' };

export const initialSwUpdateState: SwUpdateState = {
  hasWaitingWorker: false,
  updating: false
};

export function swUpdateReducer(state: SwUpdateState, action: SwUpdateAction): SwUpdateState {
  switch (action.type) {
    case 'waiting_detected':
      return { hasWaitingWorker: true, updating: false };
    case 'apply_clicked':
      if (!state.hasWaitingWorker) return state;
      return { hasWaitingWorker: true, updating: true };
    case 'controller_changed':
    case 'reset':
      return initialSwUpdateState;
  }
}

export function parseSwCacheHeaders(
  headers: { get(name: string): string | null } | null | undefined
): SwCacheMeta {
  if (!headers) return { stale: false };
  const cacheHeader = headers.get('x-sw-cache');
  const savedAtRaw = headers.get('x-sw-cached-at');
  const savedAt = savedAtRaw && savedAtRaw.trim().length > 0 ? savedAtRaw.trim() : undefined;
  if (cacheHeader === 'hit') {
    return savedAt ? { stale: true, savedAt } : { stale: true };
  }
  return { stale: false };
}

export function formatOfflineSavedTime(savedAt?: string): string {
  if (!savedAt) return '--:--';
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function isIosSafariBrowser(userAgent: string, standalone: boolean): boolean {
  if (standalone) return false;
  const isIos = /iPad|iPhone|iPod/i.test(userAgent);
  if (!isIos) return false;
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
  return !isOtherIosBrowser && /Safari/i.test(userAgent);
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  return typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
}
