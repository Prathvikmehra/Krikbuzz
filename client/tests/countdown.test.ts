/**
 * Unit tests for upcoming match countdown formatting across days, hours, minutes, and invalid dates.
 */
import { describe, expect, it } from 'vitest';
import { formatCountdown } from '../src/ui/countdown';

describe('ui/countdown', () => {
  const base = Date.UTC(2026, 11, 26, 12, 0, 0);

  it('formats days+hours, hours+minutes, minutes, and sub-minute edge cases cleanly', () => {
    const plus1d3h = new Date(base + (27 * 60 + 15) * 60_000).toISOString();
    expect(formatCountdown(plus1d3h, base)).toBe('Starts in 1d 3h');

    const plus2dExact = new Date(base + 48 * 60 * 60_000).toISOString();
    expect(formatCountdown(plus2dExact, base)).toBe('Starts in 2d');

    const plus4h20m = new Date(base + (4 * 60 + 20) * 60_000).toISOString();
    expect(formatCountdown(plus4h20m, base)).toBe('Starts in 4h 20m');

    const plus18m = new Date(base + 18 * 60_000).toISOString();
    expect(formatCountdown(plus18m, base)).toBe('Starts in 18m');

    const plus20s = new Date(base + 20_000).toISOString();
    expect(formatCountdown(plus20s, base)).toBe('Starts in <1m');

    const past = new Date(base - 10_000).toISOString();
    expect(formatCountdown(past, base)).toBe('Starting soon');
  });

  it('returns null for missing or invalid timestamps', () => {
    expect(formatCountdown(null, base)).toBeNull();
    expect(formatCountdown('invalid-date', base)).toBeNull();
  });
});
