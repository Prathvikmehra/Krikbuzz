/**
 * Pure feed state reducer for deduplicating, ordering, rolling over balls, and merging commentary.
 * Buffers out-of-order commentary events in a small map until their matching ball arrives.
 */
import { BallDto, CommentarySource } from '@domain/types';

export interface PendingCommentary {
  text: string;
  source: CommentarySource;
}

export interface FeedState {
  gameNo: number;
  balls: BallDto[];
  lastSeq: number;
  needsResync: boolean;
  pendingCommentary: Record<number, PendingCommentary>;
}

export type FeedAction =
  | { type: 'init'; gameNo: number; gameBalls: BallDto[]; latestSeq: number }
  | { type: 'ball'; dto: BallDto }
  | { type: 'commentary'; ballSeq: number; text: string; source: CommentarySource };

export const initialFeedState: FeedState = {
  gameNo: 1,
  balls: [],
  lastSeq: 0,
  needsResync: false,
  pendingCommentary: {}
};

function attachPendingCommentary(
  dto: BallDto,
  pendingMap: Record<number, PendingCommentary>
): { ball: BallDto; nextPending: Record<number, PendingCommentary> } {
  const pending = pendingMap[dto.seq];
  if (!pending) {
    return { ball: dto, nextPending: pendingMap };
  }
  const rest = { ...pendingMap };
  delete rest[dto.seq];
  if (dto.commentary) {
    return { ball: dto, nextPending: rest };
  }
  return {
    ball: { ...dto, commentary: pending.text, commentarySource: pending.source },
    nextPending: rest
  };
}

export function feedReducer(state: FeedState, action: FeedAction): FeedState {
  if (action.type === 'init') {
    const tailSeq =
      action.gameBalls.length > 0 ? action.gameBalls[action.gameBalls.length - 1].seq : 0;
    return {
      gameNo: action.gameNo,
      balls: action.gameBalls,
      lastSeq: Math.max(action.latestSeq, tailSeq),
      needsResync: false,
      pendingCommentary: {}
    };
  }

  if (action.type === 'commentary') {
    const idx = state.balls.findIndex((b) => b.seq === action.ballSeq);
    if (idx === -1) {
      const entries = Object.entries(state.pendingCommentary);
      const nextPending =
        entries.length >= 200
          ? Object.fromEntries(entries.slice(-199))
          : { ...state.pendingCommentary };
      nextPending[action.ballSeq] = { text: action.text, source: action.source };
      return { ...state, pendingCommentary: nextPending };
    }

    const existing = state.balls[idx];
    if (existing.commentary === action.text && existing.commentarySource === action.source) {
      return state;
    }
    const nextBalls = [...state.balls];
    nextBalls[idx] = {
      ...existing,
      commentary: action.text,
      commentarySource: action.source
    };
    return { ...state, balls: nextBalls };
  }

  const rawDto = action.dto;
  if (rawDto.seq <= state.lastSeq) {
    return state;
  }

  if (state.lastSeq > 0 && rawDto.seq > state.lastSeq + 1) {
    return { ...state, needsResync: true };
  }

  const { ball: dto, nextPending } = attachPendingCommentary(rawDto, state.pendingCommentary);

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
      needsResync: false,
      pendingCommentary: nextPending
    };
  }

  return {
    gameNo: Math.max(state.gameNo, dto.gameNo),
    balls: [...state.balls, dto],
    lastSeq: dto.seq,
    needsResync: false,
    pendingCommentary: nextPending
  };
}
