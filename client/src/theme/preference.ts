/**
 * Pure theme preference resolution and localStorage persistence ('krik-theme', default 'light').
 * Keeps Scorebook theme defaults testable in Node without requiring browser DOM APIs.
 */
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'krik-theme';

export const THEME_COLOR_HEX: Record<ResolvedTheme, string> = {
  light: '#F4EEE1',
  dark: '#14110E'
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function readStoredThemePreference(storage: Pick<Storage, 'getItem'> | null | undefined): ThemePreference {
  if (!storage) return 'light';
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'light';
  } catch {
    return 'light';
  }
}

export function writeStoredThemePreference(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  preference: ThemePreference
): void {
  if (!storage) return;
  try {
    storage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore storage quota / private-browsing exceptions cleanly.
  }
}

export function resolveTheme(preference: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (preference === 'system') {
    return systemPrefersLight ? 'light' : 'dark';
  }
  return preference;
}
