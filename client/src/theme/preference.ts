/**
 * Pure theme preference resolution and localStorage persistence ('krik-theme', default 'dark').
 * Keeps theme math testable in Node without requiring browser DOM APIs.
 */
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'krik-theme';

export const THEME_COLOR_HEX: Record<ResolvedTheme, string> = {
  dark: '#070D1A',
  light: '#F3F6FB'
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function readStoredThemePreference(storage: Pick<Storage, 'getItem'> | null | undefined): ThemePreference {
  if (!storage) return 'dark';
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'dark';
  } catch {
    return 'dark';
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
