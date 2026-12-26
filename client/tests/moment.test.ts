/**
 * Unit tests for momentFor() delivery burst classification (wickets, boundaries, and routine balls).
 */
import { describe, expect, it } from 'vitest';
import { momentFor } from '../src/feed/moment';

describe('feed/momentFor', () => {
  it('returns null for nullish or routine balls and distinguishes 4, 6, and wicket', () => {
    expect(momentFor(null)).toBeNull();
    expect(momentFor(undefined)).toBeNull();
    expect(momentFor({ wicket: false, extraType: null, runsBat: 0 })).toBeNull();
    expect(momentFor({ wicket: false, extraType: null, runsBat: 1 })).toBeNull();
    expect(momentFor({ wicket: false, extraType: 'wide', runsBat: 0 })).toBeNull();
    expect(momentFor({ wicket: false, extraType: 'bye', runsBat: 0 })).toBeNull();
    expect(momentFor({ wicket: false, extraType: 'noball', runsBat: 4 })).toBeNull();

    expect(momentFor({ wicket: false, extraType: null, runsBat: 4 })).toBe('four');
    expect(momentFor({ wicket: false, extraType: null, runsBat: 6 })).toBe('six');
    expect(momentFor({ wicket: true, extraType: null, runsBat: 0 })).toBe('wicket');
    expect(momentFor({ wicket: true, extraType: 'noball', runsBat: 4 })).toBe('wicket');
  });
});
