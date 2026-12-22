/**
 * Pure feed state reducer for deduplicating, ordering, and rolling over live cricket balls.
 * Flags needsResync whenever a sequence gap is detected so the hook can refetch /state.
 */
import { BallDto } from '@domain/types';

export interface FeedState {
  gameNo: number;
  balls: BallDto[];
  lastSeq: number;
  needsResync: boolean;
}

export type FeedAction =
  | { type: 'init'; gameNo: number; gameBalls: BallDto[]; latestSeq: number }
  | { type: 'ball'; dto: BallDto };

export const initialFeedState: FeedState = {
  gameNo: 1,
  balls: [],
  lastSeq: 0,
  needsResync: false
};

export function feedReducer(state: FeedState, action: FeedAction): FeedState {
  if (action.type === 'init') {
    const tailSeq =
      action.gameBalls.length > 0 ? action.gameBalls[action.gameBalls.length - 1].seq : 0;
    return {
      gameNo: action.gameNo,
      balls: action.gameBalls,
      lastSeq: Math.max(action.latestSeq, tailSeq),
      needsResync: false
    };
  }

  const dto = action.dto;

  if (dto.seq <= state.lastSeq) {
    return state;
  }

  if (state.lastSeq > 0 && dto.seq > state.lastSeq + 1) {
    return { ...state, needsResync: true };
  }

  if (
    dto.gameNo > state.gameNo &&
    dto.innings === 1 &&
    dto.over === 1 &&
    dto.delivery === 1
  ) {
    return {
      gameNo: dto.gameNo,
      balls: [dto],
      lastSeq: dto.seq,
      needsResync: false
    };
  }

  return {
    gameNo: Math.max(state.gameNo, dto.gameNo),
    balls: [...state.balls, dto],
    lastSeq: dto.seq,
    needsResync: false
  };
}
