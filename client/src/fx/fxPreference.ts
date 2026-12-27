/**
 * Pure preference, environment gating, and optional Vibration API helpers for celebrations ('krik-fx').
 * Automatically disables heavy canvas/haptic effects under reduced-motion or Save-Data settings.
 */
import type { MomentKind } from '../feed/moment';

export const FX_STORAGE_KEY = 'krik-fx';

export interface FxEnvironment {
  fxEnabled: boolean;
  reducedMotion: boolean;
  saveData: boolean;
}

export function readStoredFxPreference(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(FX_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeStoredFxPreference(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  enabled: boolean
): void {
  if (!storage) return;
  try {
    storage.setItem(FX_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore private-mode storage exceptions safely.
  }
}

export function shouldPlayEffects(env: FxEnvironment): boolean {
  return env.fxEnabled && !env.reducedMotion && !env.saveData;
}

interface NavigatorWithConnection extends Navigator {
  connection?: {
    saveData?: boolean;
  };
}

export function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function detectSaveData(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as NavigatorWithConnection;
  return nav.connection?.saveData === true;
}

export function detectHardwareConcurrency(): number {
  if (typeof navigator === 'undefined' || typeof navigator.hardwareConcurrency !== 'number') {
    return 8;
  }
  return navigator.hardwareConcurrency;
}

const VIBRATE_PATTERNS: Record<MomentKind, number | number[]> = {
  four: 30,
  six: [40, 40, 40],
  wicket: 60
};

export function triggerMomentHaptics(kind: MomentKind, canPlay: boolean): void {
  if (!canPlay || typeof document === 'undefined' || document.visibilityState !== 'visible') {
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(VIBRATE_PATTERNS[kind]);
    } catch {
      // Ignore vibration failures in restricted contexts.
    }
  }
}
