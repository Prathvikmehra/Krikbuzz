/**
 * Unit tests verifying curated Scorebook monogram swatches, deterministic mapping, and >= 4.5:1 AA contrast.
 */
import { describe, expect, it } from 'vitest';
import {
  hashSwatchIndex,
  MONOGRAM_SWATCHES,
  monogramColorsForName,
  monogramColorsForSwatch,
  teamInitials
} from '../src/ui/kit/monogramColor';
import { contrastRatio } from './wcagHelper';

describe('ui/kit/monogramColor', () => {
  it('computes clean team initials and deterministic case-insensitive swatch selection', () => {
    expect(teamInitials('Kalol Kings')).toBe('KK');
    expect(teamInitials('Surat Strikers')).toBe('SS');
    expect(teamInitials('Mumbai')).toBe('MU');
    expect(teamInitials('  ')).toBe('?');

    expect(hashSwatchIndex('Kalol Kings')).toBe(hashSwatchIndex('  kalol kings '));
    expect(monogramColorsForName('Kalol Kings', 'light')).toEqual(
      monogramColorsForName('Kalol Kings', 'light')
    );
  });

  it('passes 4.5:1 WCAG AA foreground/background contrast across all 8 swatches in both themes', () => {
    expect(MONOGRAM_SWATCHES).toHaveLength(8);
    for (const theme of ['light', 'dark'] as const) {
      for (const swatch of MONOGRAM_SWATCHES) {
        const colors = monogramColorsForSwatch(swatch, theme);
        const ratio = contrastRatio(colors.foregroundHex, colors.backgroundHex);
        expect(
          ratio,
          `${theme} ${swatch.name}: ${colors.foregroundHex} on ${colors.backgroundHex} = ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
