/**
 * Production-only Service Worker registration and SKIP_WAITING update coordinator.
 * Surfaces a waiting worker callback so the UI can offer a keyboard-accessible Update button.
 */
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { initialSwUpdateState, swUpdateReducer } from './state';

export function useServiceWorkerUpdate(): {
  updateAvailable: boolean;
  updating: boolean;
  applyUpdate: () => void;
} {
  const [state, dispatch] = useReducer(swUpdateReducer, initialSwUpdateState);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    let active = true;
    let hasController = Boolean(navigator.serviceWorker.controller);

    const markWaiting = (worker: ServiceWorker | null): void => {
      if (!worker || !active) return;
      waitingWorkerRef.current = worker;
      dispatch({ type: 'waiting_detected' });
    };

    const onControllerChange = (): void => {
      dispatch({ type: 'controller_changed' });
      const prevController = hasController;
      hasController = Boolean(navigator.serviceWorker.controller);
      // Only reload when replacing an existing controller (explicit SKIP_WAITING update);
      // first-install clients.claim() must not interrupt the user's current form or focus.
      if (prevController && !reloadingRef.current) {
        reloadingRef.current = true;
        window.location.reload();
      }
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        if (!active) return;
        if (reg.waiting) {
          markWaiting(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              markWaiting(reg.waiting ?? installing);
            }
          });
        });
      })
      .catch(() => {
        // Ignore registration errors cleanly so offline/restricted contexts never break app boot.
      });

    return () => {
      active = false;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  const applyUpdate = useCallback(() => {
    const waiting = waitingWorkerRef.current;
    if (!waiting) return;
    dispatch({ type: 'apply_clicked' });
    waiting.postMessage({ type: 'SKIP_WAITING' });
  }, []);

  return {
    updateAvailable: state.hasWaitingWorker,
    updating: state.updating,
    applyUpdate
  };
}
