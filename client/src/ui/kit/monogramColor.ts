/**
 * Deterministic team monogram helper deriving initials and HSL palettes per theme from team names.
 * Saturation and lightness bounds guarantee >= 4.5:1 WCAG AA contrast across every possible hue (0..359).
 */
import type { ResolvedTheme } from '../../theme/preference';

export function teamInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
}

export function hashTeamHue(name: string): number {
  const clean = name.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 360);
}

export interface MonogramStyleValues {
  hue: number;
  backgroundHex: string;
  foregroundHex: string;
  borderHex: string;
}

export function hslToHex(h: number, sPct: number, lPct: number): string {
  const s = sPct / 100;
  const l = lPct / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;

  if (h < 60) {
    [r, g, b] = [c, x, 0];
  } else if (h < 120) {
    [r, g, b] = [x, c, 0];
  } else if (h < 180) {
    [r, g, b] = [0, c, x];
  } else if (h < 240) {
    [r, g, b] = [0, x, c];
  } else if (h < 300) {
    [r, g, b] = [x, 0, c];
  } else {
    [r, g, b] = [c, 0, x];
  }

  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * In dark mode: deep rich badge fill (S=60%, L=24%) with crisp white initials (#FFFFFF).
 * In light mode: soft tinted fill (S=65%, L=88%) with deep ink initials (#0B1220).
 * Both ranges pass >= 4.5:1 across all 360 hues (verified by client/tests/monogram.test.ts).
 */
export function monogramColorsForHue(hue: number, theme: ResolvedTheme): MonogramStyleValues {
  const normHue = ((Math.round(hue) % 360) + 360) % 360;
  if (theme === 'dark') {
    return {
      hue: normHue,
      backgroundHex: hslToHex(normHue, 60, 24),
      foregroundHex: '#FFFFFF',
      borderHex: hslToHex(normHue, 60, 38)
    };
  }
  return {
    hue: normHue,
    backgroundHex: hslToHex(normHue, 65, 88),
    foregroundHex: '#0B1220',
    borderHex: hslToHex(normHue, 50, 72)
  };
}

export function monogramColorsForName(name: string, theme: ResolvedTheme): MonogramStyleValues {
  return monogramColorsForHue(hashTeamHue(name), theme);
}
