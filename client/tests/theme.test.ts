/**
 * Unit tests for theme preference resolution and localStorage persistence ('krik-theme').
 * Ensures default 'dark' fallback, system media resolution, and storage exception safety.
 */
import { describe, expect, it } from 'vitest';
import {
  readStoredThemePreference,
  resolveTheme,
  THEME_COLOR_HEX,
  THEME_STORAGE_KEY,
  writeStoredThemePreference
} from '../src/theme/preference';

describe('theme/preference', () => {
  it('defaults to dark when missing, invalid, or throwing storage', () => {
    expect(readStoredThemePreference(null)).toBe('dark');
    expect(readStoredThemePreference({ getItem: () => null })).toBe('dark');
    expect(readStoredThemePreference({ getItem: () => 'neon' })).toBe('dark');
    expect(
      readStoredThemePreference({
        getItem: () => {
          throw new Error('blocked');
        }
      })
    ).toBe('dark');
  });

  it('persists and reads light, dark, and system preferences cleanly', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      }
    };

    writeStoredThemePreference(storage, 'light');
    expect(map.get(THEME_STORAGE_KEY)).toBe('light');
    expect(readStoredThemePreference(storage)).toBe('light');

    writeStoredThemePreference(storage, 'system');
    expect(readStoredThemePreference(storage)).toBe('system');
  });

  it('resolves system preference and exports exact theme-color hexes', () => {
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
    expect(THEME_COLOR_HEX.dark).toBe('#070D1A');
    expect(THEME_COLOR_HEX.light).toBe('#F3F6FB');
  });
});
