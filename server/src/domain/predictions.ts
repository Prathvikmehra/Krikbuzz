/**
 * Pure prediction buckets, scoring rules, and over-open checks shared with the client via @domain.
 * Contains zero Node or PostgreSQL dependencies so client and server share one source of truth.
 */
export type Bucket = '0-5' | '6-10' | '11+';
export type PredictionStatus = 'pending' | 'scored' | 'expired';

export const BUCKETS: readonly Bucket[] = ['0-5', '6-10', '11+'];

export const isBucket = (v: unknown): v is Bucket =>
  typeof v === 'string' && (BUCKETS as readonly string[]).includes(v);

export const bucketOf = (runs: number): Bucket =>
  runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';

// 10 for the right bucket, 3 for an adjacent bucket, else 0 ('0-5' vs '11+' is not adjacent).
export function pointsFor(predicted: Bucket, actual: Bucket): 0 | 3 | 10 {
  const d = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
}

export interface OverRef {
  innings: 1 | 2;
  over: number;
}

export function isOverOpen(
  last: OverRef | null,
  target: OverRef,
  oversLimit: number,
  gameComplete = false
): boolean {
  if (gameComplete) return false;
  if (target.innings !== 1 && target.innings !== 2) return false;
  if (!Number.isInteger(target.over) || target.over < 1 || target.over > oversLimit) {
    return false;
  }
  if (last === null) return true;
  return target.innings > last.innings || (target.innings === last.innings && target.over > last.over);
}
