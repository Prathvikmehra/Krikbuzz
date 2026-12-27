/**
 * Curated 8-swatch earthy Scorebook palette for team monograms in dark ("Dusk") and light ("Whites").
 * Picks one swatch deterministically from the team name while ensuring >= 4.5:1 text contrast.
 */
import type { ResolvedTheme } from '../../theme/preference';

export interface MonogramSwatch {
  name: string;
  light: { bg: string; fg: string; border: string };
  dark: { bg: string; fg: string; border: string };
}

export const MONOGRAM_SWATCHES: readonly MonogramSwatch[] = [
  {
    name: 'terracotta',
    light: { bg: '#FCE4DC', fg: '#7A2714', border: '#D49A86' },
    dark: { bg: '#5E2417', fg: '#FFF2ED', border: '#8E4331' }
  },
  {
    name: 'teal',
    light: { bg: '#D8F0EA', fg: '#0B4D42', border: '#7FC2B3' },
    dark: { bg: '#11443B', fg: '#E6FBF6', border: '#2D6E62' }
  },
  {
    name: 'mustard',
    light: { bg: '#F7E7B7', fg: '#573B00', border: '#C9A84C' },
    dark: { bg: '#4E3907', fg: '#FFF4D6', border: '#7B5C15' }
  },
  {
    name: 'olive',
    light: { bg: '#E3ECD1', fg: '#324413', border: '#9AB272' },
    dark: { bg: '#2C3B15', fg: '#F0F7E2', border: '#4E6528' }
  },
  {
    name: 'maroon',
    light: { bg: '#F7DCE2', fg: '#6E1327', border: '#CF8A98' },
    dark: { bg: '#541423', fg: '#FFEDF1', border: '#822C40' }
  },
  {
    name: 'slate',
    light: { bg: '#E1E6EE', fg: '#273142', border: '#9DA9BC' },
    dark: { bg: '#2B3444', fg: '#F0F4FA', border: '#4B586E' }
  },
  {
    name: 'rust',
    light: { bg: '#F8E3D0', fg: '#6B2F08', border: '#D19C70' },
    dark: { bg: '#52270B', fg: '#FFF0E3', border: '#7E431B' }
  },
  {
    name: 'inkBlue',
    light: { bg: '#DCE7F6', fg: '#15325B', border: '#8AA8D4' },
    dark: { bg: '#162F54', fg: '#EAF2FF', border: '#2F5285' }
  }
];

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

export function hashSwatchIndex(name: string): number {
  const clean = name.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % MONOGRAM_SWATCHES.length;
}

export interface MonogramStyleValues {
  swatchName: string;
  backgroundHex: string;
  foregroundHex: string;
  borderHex: string;
}

export function monogramColorsForSwatch(
  swatch: MonogramSwatch,
  theme: ResolvedTheme
): MonogramStyleValues {
  const v = theme === 'dark' ? swatch.dark : swatch.light;
  return {
    swatchName: swatch.name,
    backgroundHex: v.bg,
    foregroundHex: v.fg,
    borderHex: v.border
  };
}

export function monogramColorsForName(name: string, theme: ResolvedTheme): MonogramStyleValues {
  const idx = hashSwatchIndex(name);
  return monogramColorsForSwatch(MONOGRAM_SWATCHES[idx], theme);
}
