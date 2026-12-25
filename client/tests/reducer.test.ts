/**
 * Unit tests for the client ball-feed reducer: dedupe, gap resync flag, rollover, and ordering.
 */
import { describe, expect, it } from 'vitest';
import { BallDto } from '@domain/types';
import { feedReducer, initialFeedState } from '../src/feed/reducer';

function makeDto(overrides: Partial<BallDto> = {}): BallDto {
  return {
    type: 'ball',
    seq: 1,
    matchId: 'demo',
    gameNo: 1,
    innings: 1,
    over: 1,
    delivery: 1,
    legal: true,
    batter: 'Aarav Patel',
    nonStriker: 'Devansh Shah',
    bowler: 'Meet Pandya',
    runsBat: 1,
    extraType: null,
    extraRuns: 0,
    totalRuns: 1,
    wicket: false,
    wicketKind: null,
    playerOut: null,
    commentary: null,
    commentarySource: null,
    ts: '2026-12-22T00:00:00.000Z',
    score: { runs: 1, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 6 },
    ...overrides
  };
}

describe('feedReducer', () => {
  it('initializes, appends contiguous balls, and deduplicates old seqs', () => {
    let state = feedReducer(initialFeedState, {
      type: 'init',
      gameNo: 1,
      gameBalls: [makeDto({ seq: 1 }), makeDto({ seq: 2, delivery: 2 })],
      latestSeq: 2
    });
    expect(state.lastSeq).toBe(2);
    expect(state.balls).toHaveLength(2);

    // Duplicate seq <= lastSeq is ignored
    state = feedReducer(state, { type: 'ball', dto: makeDto({ seq: 2 }) });
    expect(state.balls).toHaveLength(2);

    // Next contiguous ball appends
    state = feedReducer(state, { type: 'ball', dto: makeDto({ seq: 3, delivery: 3 }) });
    expect(state.lastSeq).toBe(3);
    expect(state.balls.map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(state.needsResync).toBe(false);
  });

  it('flags needsResync without applying when a sequence gap is detected', () => {
    const state = feedReducer(initialFeedState, {
      type: 'init',
      gameNo: 1,
      gameBalls: [makeDto({ seq: 1 }), makeDto({ seq: 2, delivery: 2 })],
      latestSeq: 2
    });

    const gapped = feedReducer(state, { type: 'ball', dto: makeDto({ seq: 4, delivery: 4 }) });
    expect(gapped.needsResync).toBe(true);
    expect(gapped.balls).toHaveLength(2);
    expect(gapped.lastSeq).toBe(2);
  });

  it('resets balls cleanly when the first ball of a new game arrives', () => {
    const state = feedReducer(initialFeedState, {
      type: 'init',
      gameNo: 1,
      gameBalls: [makeDto({ seq: 10, gameNo: 1, innings: 2, over: 10, delivery: 6 })],
      latestSeq: 10
    });

    const nextGame = feedReducer(state, {
      type: 'ball',
      dto: makeDto({ seq: 11, gameNo: 2, innings: 1, over: 1, delivery: 1 })
    });
    expect(nextGame.gameNo).toBe(2);
    expect(nextGame.lastSeq).toBe(11);
    expect(nextGame.balls).toHaveLength(1);
    expect(nextGame.balls[0].seq).toBe(11);
  });

  it('applies commentary immediately or buffers out-of-order commentary until the ball arrives', () => {
    let state = feedReducer(initialFeedState, {
      type: 'init',
      gameNo: 1,
      gameBalls: [makeDto({ seq: 1 })],
      latestSeq: 1
    });

    // In-order commentary updates an already-present ball.
    state = feedReducer(state, {
      type: 'commentary',
      ballSeq: 1,
      text: 'Clipped off the pads for a single.',
      source: 'llm'
    });
    expect(state.balls[0].commentary).toBe('Clipped off the pads for a single.');
    expect(state.balls[0].commentarySource).toBe('llm');

    // Out-of-order commentary arriving BEFORE seq=2 is buffered and attached when ball seq=2 arrives.
    state = feedReducer(state, {
      type: 'commentary',
      ballSeq: 2,
      text: 'FOUR! Cracked through the gap.',
      source: 'template'
    });
    expect(state.pendingCommentary[2]).toEqual({
      text: 'FOUR! Cracked through the gap.',
      source: 'template'
    });

    state = feedReducer(state, {
      type: 'ball',
      dto: makeDto({ seq: 2, delivery: 2, runsBat: 4, totalRuns: 4 })
    });
    expect(state.balls[1].commentary).toBe('FOUR! Cracked through the gap.');
    expect(state.balls[1].commentarySource).toBe('template');
    expect(state.pendingCommentary[2]).toBeUndefined();
  });
});
