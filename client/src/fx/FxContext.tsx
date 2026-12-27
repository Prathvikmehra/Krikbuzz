/**
 * React context sharing the persisted 'krik-fx' Celebrations toggle and media/data-saver gating.
 */
import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import {
  detectReducedMotion,
  detectSaveData,
  readStoredFxPreference,
  shouldPlayEffects,
  writeStoredFxPreference
} from './fxPreference';

interface FxContextValue {
  fxEnabled: boolean;
  reducedMotion: boolean;
  saveData: boolean;
  canPlayEffects: boolean;
  setFxEnabled: (enabled: boolean) => void;
}

const FxContext = createContext<FxContextValue | null>(null);

export function FxProvider({ children }: { children: ReactNode }) {
  const [fxEnabled, setFxEnabledState] = useState<boolean>(() =>
    typeof window !== 'undefined' ? readStoredFxPreference(window.localStorage) : true
  );
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => detectReducedMotion());
  const [saveData] = useState<boolean>(() => detectSaveData());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent): void => setReducedMotion(e.matches);
    setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setFxEnabled = useCallback((next: boolean) => {
    setFxEnabledState(next);
    if (typeof window !== 'undefined') {
      writeStoredFxPreference(window.localStorage, next);
    }
  }, []);

  const canPlayEffects = shouldPlayEffects({ fxEnabled, reducedMotion, saveData });

  return (
    <FxContext.Provider
      value={{ fxEnabled, reducedMotion, saveData, canPlayEffects, setFxEnabled }}
    >
      {children}
    </FxContext.Provider>
  );
}

export function useFx(): FxContextValue {
  const ctx = useContext(FxContext);
  if (!ctx) {
    throw new Error('useFx must be used inside FxProvider');
  }
  return ctx;
}
