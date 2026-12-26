/**
 * Automated WCAG AA contrast ratio verifier reading client/src/styles/tokens.css directly.
 * Fails if any dark or light text/background or chip pair drops below 4.5:1 (or 3:1 UI borders).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TOKENS_PATH = path.resolve(__dirname, '..', 'src', 'styles', 'tokens.css');

function parseThemeTokens(css: string, theme: 'dark' | 'light'): Record<string, string> {
  const marker = `:root[data-theme='${theme}']`;
  const start = css.indexOf(marker);
  if (start === -1) throw new Error(`Missing block ${marker} in tokens.css`);
  const braceStart = css.indexOf('{', start);
  const braceEnd = css.indexOf('}', braceStart);
  const block = css.slice(braceStart + 1, braceEnd);

  const raw: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (m) {
      raw[m[1]] = m[2].trim();
    }
  }

  // Resolve simple var(--other) references cleanly.
  const resolved: Record<string, string> = {};
  for (const key of Object.keys(raw)) {
    let cur = raw[key];
    for (let depth = 0; depth < 5; depth++) {
      const ref = cur.match(/^var\((--[a-z0-9-]+)\)$/);
      if (!ref || !raw[ref[1]]) break;
      cur = raw[ref[1]];
    }
    resolved[key] = cur;
  }
  return resolved;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) {
    throw new Error(`Expected 6-digit hex color, received "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const TEXT_PAIRS: Array<[string, string, number]> = [
  ['--text', '--bg', 4.5],
  ['--text', '--surface', 4.5],
  ['--text', '--card', 4.5],
  ['--text', '--card-2', 4.5],
  ['--text-dim', '--card', 4.5],
  ['--text-dim', '--card-2', 4.5],
  ['--on-brand', '--brand', 4.5],
  ['--brand', '--card', 4.5],
  ['--live', '--card', 4.5],
  ['--gold', '--card', 4.5],
  ['--four', '--card', 4.5],
  ['--six', '--card', 4.5],
  ['--extra', '--card', 4.5],
  ['--chip-neutral-text', '--chip-neutral-bg', 4.5],
  ['--chip-brand-text', '--chip-brand-bg', 4.5],
  ['--chip-live-text', '--chip-live-bg', 4.5],
  ['--chip-wicket-text', '--chip-wicket-bg', 4.5],
  ['--chip-four-text', '--chip-four-bg', 4.5],
  ['--chip-six-text', '--chip-six-bg', 4.5],
  ['--chip-extra-text', '--chip-extra-bg', 4.5],
  ['--chip-gold-text', '--chip-gold-bg', 4.5],
  ['--warn-text', '--warn-bg', 4.5],
  ['--text', '--row-wicket-bg', 4.5],
  ['--text', '--row-four-bg', 4.5],
  ['--text', '--row-six-bg', 4.5],
  ['--text', '--row-extra-bg', 4.5],
  ['--line-strong', '--card', 3.0],
  ['--focus-ring', '--bg', 3.0],
  ['--focus-ring', '--card', 3.0]
];

describe('styles/tokens.css WCAG AA contrast guard', () => {
  const css = fs.readFileSync(TOKENS_PATH, 'utf8');

  for (const theme of ['dark', 'light'] as const) {
    const tokens = parseThemeTokens(css, theme);

    it.each(TEXT_PAIRS)(
      `${theme}: %s on %s meets minimum contrast %s:1`,
      (fgToken, bgToken, minRatio) => {
        const fg = tokens[fgToken];
        const bg = tokens[bgToken];
        expect(fg, `Missing token ${fgToken}`).toBeDefined();
        expect(bg, `Missing token ${bgToken}`).toBeDefined();
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${theme} ${fgToken}(${fg}) on ${bgToken}(${bg}) = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
          minRatio
        );
      }
    );
  }
});
