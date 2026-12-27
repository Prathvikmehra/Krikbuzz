/**
 * Automated WCAG AA contrast ratio verifier reading client/src/styles/tokens.css directly.
 * Checks text/background pairs, slab pairs, and UI border tokens in both light ("Whites") and dark ("Dusk").
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './wcagHelper';

const TOKENS_PATH = path.resolve(__dirname, '..', 'src', 'styles', 'tokens.css');

function parseThemeTokens(css: string, theme: 'light' | 'dark'): Record<string, string> {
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

const TEXT_PAIRS: Array<[string, string, number]> = [
  ['--text', '--bg', 4.5],
  ['--text', '--surface', 4.5],
  ['--text', '--card', 4.5],
  ['--text', '--card-2', 4.5],
  ['--text-dim', '--bg', 4.5],
  ['--text-dim', '--surface', 4.5],
  ['--text-dim', '--card', 4.5],
  ['--text-dim', '--card-2', 4.5],
  ['--on-brand', '--brand', 4.5],
  ['--brand', '--card', 4.5],
  ['--brand', '--bg', 4.5],
  ['--on-live', '--live', 4.5],
  ['--live', '--card', 4.5],
  ['--wicket', '--card', 4.5],
  ['--four', '--card', 4.5],
  ['--six-fg', '--card', 4.5],
  ['--six-text', '--six-bg', 4.5],
  ['--extra', '--card', 4.5],
  ['--gold', '--card', 4.5],
  ['--slab-text', '--slab', 4.5],
  ['--slab-num', '--slab', 4.5],
  ['--slab-dim', '--slab', 4.5],
  ['--slab-chip-text', '--slab-chip-bg', 4.5],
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
  ['--focus-ring', '--card', 3.0],
  ['--slab-num', '--slab', 3.0]
];

describe('styles/tokens.css Scorebook WCAG AA contrast guard', () => {
  const css = fs.readFileSync(TOKENS_PATH, 'utf8');

  for (const theme of ['light', 'dark'] as const) {
    const tokens = parseThemeTokens(css, theme);

    it.each(TEXT_PAIRS)(
      `${theme}: %s on %s meets minimum contrast %s:1`,
      (fgToken, bgToken, minRatio) => {
        const fg = tokens[fgToken];
        const bg = tokens[bgToken];
        expect(fg, `Missing token ${fgToken}`).toBeDefined();
        expect(bg, `Missing token ${bgToken}`).toBeDefined();
        const ratio = contrastRatio(fg, bg);
        expect(
          ratio,
          `${theme} ${fgToken}(${fg}) on ${bgToken}(${bg}) = ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(minRatio);
      }
    );
  }
});
