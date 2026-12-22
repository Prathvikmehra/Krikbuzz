/**
 * Unit tests for WebSocket leaderboard merge logic.
 */
import { describe, expect, it } from 'vitest';
import { mergeLeaderboardUpdate } from '../src/feed/leaderboardMerge';

describe('mergeLeaderboardUpdate', () => {
  it('replaces leaderboard entries and updates me when present in incoming top list', () => {
    const prev = {
      leaderboard: [
        { rank: 1, userId: 'u1', name: 'Alice', points: 10, score: 10, predictions: 1, correct: 1 }
      ],
      me: { rank: 5, userId: 'u5', name: 'Bob', points: 3, score: 3, predictions: 1, correct: 0 },
      updatedAt: '2026-12-22T00:00:00.000Z'
    };

    const nextTop = [
      { rank: 1, userId: 'u5', name: 'Bob', points: 13, score: 13, predictions: 2, correct: 1 },
      { rank: 2, userId: 'u1', name: 'Alice', points: 10, score: 10, predictions: 1, correct: 1 }
    ];

    const merged = mergeLeaderboardUpdate(prev, nextTop, '2026-12-22T00:01:00.000Z', 'u5');
    expect(merged.leaderboard).toEqual(nextTop);
    expect(merged.me).toEqual(nextTop[0]);
    expect(merged.updatedAt).toBe('2026-12-22T00:01:00.000Z');
  });

  it('preserves outside-top-N me rank when user is not in incoming top 10', () => {
    const me = { rank: 25, userId: 'u25', name: 'Cara', points: 3, score: 3, predictions: 1, correct: 0 };
    const merged = mergeLeaderboardUpdate(
      { leaderboard: [], me, updatedAt: 't0' },
      [{ rank: 1, userId: 'u1', name: 'Alice', points: 20, score: 20, predictions: 2, correct: 2 }],
      't1',
      'u25'
    );
    expect(merged.me).toEqual(me);
  });
});
