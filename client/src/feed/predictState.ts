/**
 * Pure state-derivation helper for the "Predict runs in over N" panel.
 * Computes UI mode (loading, error, logged_out, between_games, submitted, over_locked, open) and countdown.
 */
import { isOverOpen, OverRef } from '@domain/predictions';
import { OpenOverInfo, PredictionItem } from '../api';

export interface PredictPanelInput {
  loggedIn: boolean;
  loading: boolean;
  error: string | null;
  open: OpenOverInfo | null;
  myPrediction: PredictionItem | null;
  lastBall: OverRef | null;
  activeInningsLegalBalls: number;
  oversLimit: number;
  gameComplete: boolean;
}

export type PredictPanelState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'between_games' }
  | { kind: 'logged_out'; open: OpenOverInfo }
  | { kind: 'submitted'; open: OpenOverInfo; prediction: PredictionItem }
  | { kind: 'over_locked'; open: OpenOverInfo }
  | { kind: 'open'; open: OpenOverInfo; ballsUntilLock: number };

export function computePredictPanelState(input: PredictPanelInput): PredictPanelState {
  if (input.loading) return { kind: 'loading' };
  if (input.error) return { kind: 'error', message: input.error };
  if (input.gameComplete || !input.open) return { kind: 'between_games' };
  if (!input.loggedIn) return { kind: 'logged_out', open: input.open };

  if (
    input.myPrediction &&
    input.myPrediction.gameNo === input.open.gameNo &&
    input.myPrediction.innings === input.open.innings &&
    input.myPrediction.over === input.open.over
  ) {
    return { kind: 'submitted', open: input.open, prediction: input.myPrediction };
  }

  const stillOpen = isOverOpen(
    input.lastBall,
    { innings: input.open.innings, over: input.open.over },
    input.oversLimit,
    input.gameComplete
  );
  if (!stillOpen) {
    return { kind: 'over_locked', open: input.open };
  }

  let ballsUntilLock = 1;
  if (input.lastBall !== null) {
    const mod = input.activeInningsLegalBalls % 6;
    const remInCurrentOver = mod === 0 ? 1 : 6 - mod;
    if (input.open.innings === input.lastBall.innings) {
      const fullOversAhead = Math.max(0, input.open.over - input.lastBall.over - 1);
      ballsUntilLock = remInCurrentOver + fullOversAhead * 6;
    } else {
      const oversLeftInInn1 = Math.max(0, input.oversLimit - input.lastBall.over);
      ballsUntilLock = remInCurrentOver + oversLeftInInn1 * 6;
    }
  }

  return { kind: 'open', open: input.open, ballsUntilLock };
}
