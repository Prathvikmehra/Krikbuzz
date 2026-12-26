/**
 * Unit tests verifying team monogram determinism, initial formatting, and >= 4.5:1 WCAG contrast
 * across all 360 possible HSL hues in both dark and light themes.
 */
import { describe, expect, it } from 'vitest';
import {
  hashTeamHue,
  monogramColorsForHue,
  monogramColorsForName,
  teamInitials
} from '../src/ui/kit/monogramColor';
import { contrastRatio } from './wcagHelper';

describe('ui/kit/monogramColor', () => {
  it('computes clean team initials and deterministic case-insensitive hues', () => {
    expect(teamInitials('Kalol Kings')).toBe('KK');
    expect(teamInitials('Surat Strikers')).toBe('SS');
    expect(teamInitials('Mumbai')).toBe('MU');
    expect(teamInitials('  ')).toBe('?');

    expect(hashTeamHue('Kalol Kings')).toBe(hashTeamHue('  kalol kings '));
    expect(monogramColorsForName('Kalol Kings', 'dark')).toEqual(
      monogramColorsForName('Kalol Kings', 'dark')
    );
  });

  it('passes 4.5:1 WCAG AA foreground/background contrast across every hue (0..359) in both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      for (let hue = 0; hue < 360; hue++) {
        const colors = monogramColorsForHue(hue, theme);
        const ratio = contrastRatio(colors.foregroundHex, colors.backgroundHex);
        expect(
          ratio,
          `${theme} hue ${hue}: ${colors.foregroundHex} on ${colors.backgroundHex} = ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
