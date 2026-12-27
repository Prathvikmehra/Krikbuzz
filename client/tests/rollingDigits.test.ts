/**
 * Unit tests for RollingNumber digit column offsets and separator decomposition.
 */
import { describe, expect, it } from 'vitest';
import { buildRollingTokens, digitTranslatePct } from '../src/ui/rollingDigits';

describe('ui/rollingDigits', () => {
  it('computes 0..-90% vertical strip offsets cleanly for 0-9 and clamps out-of-range', () => {
    expect(digitTranslatePct(0)).toBe(-0);
    expect(digitTranslatePct(5)).toBe(-50);
    expect(digitTranslatePct(9)).toBe(-90);
    expect(digitTranslatePct(-2)).toBe(-0);
    expect(digitTranslatePct(14)).toBe(-90);
  });

  it('decomposes cricket scores like 142/7 into stable right-aligned digit columns and separators', () => {
    const tokens = buildRollingTokens('142/7');
    expect(tokens.map((t) => (t.kind === 'digit' ? `${t.digit}:${t.offsetPct}` : t.char))).toEqual([
      '1:-10',
      '4:-40',
      '2:-20',
      '/',
      '7:-70'
    ]);
  });
});
