/**
 * Pure unit tests for prediction buckets, scoring matrix, and over-open rules.
 */
import { describe, expect, it } from 'vitest';
import { Bucket, bucketOf, isOverOpen, pointsFor } from '../src/domain/predictions';

describe('domain/predictions', () => {
  it('maps runs to buckets at every boundary', () => {
    expect(bucketOf(0)).toBe('0-5');
    expect(bucketOf(5)).toBe('0-5');
    expect(bucketOf(6)).toBe('6-10');
    expect(bucketOf(10)).toBe('6-10');
    expect(bucketOf(11)).toBe('11+');
    expect(bucketOf(36)).toBe('11+');
  });

  it('computes pointsFor across all 9 bucket combinations', () => {
    const cases: Array<[Bucket, Bucket, 0 | 3 | 10]> = [
      ['0-5', '0-5', 10],
      ['0-5', '6-10', 3],
      ['0-5', '11+', 0],
      ['6-10', '0-5', 3],
      ['6-10', '6-10', 10],
      ['6-10', '11+', 3],
      ['11+', '0-5', 0],
      ['11+', '6-10', 3],
      ['11+', '11+', 10]
    ];
    for (const [pred, actual, expected] of cases) {
      expect(pointsFor(pred, actual)).toBe(expected);
    }
  });

  it('evaluates isOverOpen for null, current, next, wrong innings, limits, and complete games', () => {
    expect(isOverOpen(null, { innings: 1, over: 1 }, 10)).toBe(true);
    expect(isOverOpen(null, { innings: 2, over: 1 }, 10)).toBe(true);

    // Current over is locked
    expect(isOverOpen({ innings: 1, over: 3 }, { innings: 1, over: 3 }, 10)).toBe(false);
    // Next over is open
    expect(isOverOpen({ innings: 1, over: 3 }, { innings: 1, over: 4 }, 10)).toBe(true);
    // Wrong (earlier) innings is locked
    expect(isOverOpen({ innings: 2, over: 1 }, { innings: 1, over: 5 }, 10)).toBe(false);
    // Beyond oversLimit or < 1 is closed
    expect(isOverOpen({ innings: 1, over: 10 }, { innings: 1, over: 11 }, 10)).toBe(false);
    expect(isOverOpen(null, { innings: 1, over: 0 }, 10)).toBe(false);
    // Complete game has no open overs
    expect(isOverOpen({ innings: 2, over: 5 }, { innings: 2, over: 6 }, 10, true)).toBe(false);
  });
});
