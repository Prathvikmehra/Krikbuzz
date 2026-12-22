/**
 * Unit tests for pure predictPanelState computation across all UI states and lock countdowns.
 */
import { describe, expect, it } from 'vitest';
import { computePredictPanelState } from '../src/feed/predictState';

describe('computePredictPanelState', () => {
  const openOver = { gameNo: 1, innings: 1 as const, over: 4 };

  it('handles loading, error, between_games, logged_out, submitted, and over_locked', () => {
    expect(
      computePredictPanelState({
        loggedIn: true,
        loading: true,
        error: null,
        open: openOver,
        myPrediction: null,
        lastBall: null,
        activeInningsLegalBalls: 0,
        oversLimit: 10,
        gameComplete: false
      }).kind
    ).toBe('loading');

    expect(
      computePredictPanelState({
        loggedIn: true,
        loading: false,
        error: 'Network error',
        open: openOver,
        myPrediction: null,
        lastBall: null,
        activeInningsLegalBalls: 0,
        oversLimit: 10,
        gameComplete: false
      })
    ).toEqual({ kind: 'error', message: 'Network error' });

    expect(
      computePredictPanelState({
        loggedIn: true,
        loading: false,
        error: null,
        open: null,
        myPrediction: null,
        lastBall: { innings: 2, over: 10 },
        activeInningsLegalBalls: 60,
        oversLimit: 10,
        gameComplete: true
      }).kind
    ).toBe('between_games');

    expect(
      computePredictPanelState({
        loggedIn: false,
        loading: false,
        error: null,
        open: openOver,
        myPrediction: null,
        lastBall: { innings: 1, over: 3 },
        activeInningsLegalBalls: 14,
        oversLimit: 10,
        gameComplete: false
      }).kind
    ).toBe('logged_out');

    expect(
      computePredictPanelState({
        loggedIn: true,
        loading: false,
        error: null,
        open: openOver,
        myPrediction: {
          id: 1,
          matchId: 'demo',
          gameNo: 1,
          innings: 1,
          over: 4,
          bucket: '6-10',
          status: 'pending',
          actualRuns: null,
          points: 0,
          createdAt: '2026-12-22T00:00:00.000Z',
          scoredAt: null
        },
        lastBall: { innings: 1, over: 3 },
        activeInningsLegalBalls: 14,
        oversLimit: 10,
        gameComplete: false
      }).kind
    ).toBe('submitted');

    expect(
      computePredictPanelState({
        loggedIn: true,
        loading: false,
        error: null,
        open: openOver,
        myPrediction: null,
        lastBall: { innings: 1, over: 4 },
        activeInningsLegalBalls: 19,
        oversLimit: 10,
        gameComplete: false
      }).kind
    ).toBe('over_locked');
  });

  it('computes open state with accurate ballsUntilLock countdown', () => {
    const state = computePredictPanelState({
      loggedIn: true,
      loading: false,
      error: null,
      open: openOver,
      myPrediction: null,
      lastBall: { innings: 1, over: 3 },
      activeInningsLegalBalls: 14,
      oversLimit: 10,
      gameComplete: false
    });
    expect(state).toEqual({ kind: 'open', open: openOver, ballsUntilLock: 4 });
  });
});
