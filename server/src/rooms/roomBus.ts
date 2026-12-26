/**
 * Typed in-process event bus for non-ball room messages (over_scored, leaderboard).
 * Keeps non-ball broadcasts out of the ball ring buffer and ready for Day 4 Redis bridging.
 */
import { EventEmitter } from 'events';
import { CommentarySource } from '../domain/types';
import { Bucket } from '../domain/predictions';

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  score: number;
  predictions: number;
  correct: number;
}

export interface OverScoredRoomMessage {
  type: 'over_scored';
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  over: number;
  runs: number;
  bucket: Bucket;
}

export interface LeaderboardRoomMessage {
  type: 'leaderboard';
  matchId: string;
  top: LeaderboardEntry[];
  updatedAt: string;
}

export interface ChatRoomMessage {
  type: 'chat';
  id: number;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface CommentaryRoomMessage {
  type: 'commentary';
  matchId: string;
  ballSeq: number;
  text: string;
  source: CommentarySource;
}

export interface InningsSummaryRoomMessage {
  type: 'innings_summary';
  matchId: string;
  gameNo: number;
  innings: 1 | 2;
  headline: string;
  highlights: [string, string, string];
  source: 'template' | 'llm';
}

export type RoomMessage =
  | OverScoredRoomMessage
  | LeaderboardRoomMessage
  | ChatRoomMessage
  | CommentaryRoomMessage
  | InningsSummaryRoomMessage;

class RoomEventBus extends EventEmitter {
  publishRoom(matchId: string, message: RoomMessage): boolean {
    return this.emit('room', matchId, message);
  }

  onRoom(listener: (matchId: string, message: RoomMessage) => void): this {
    return this.on('room', listener);
  }

  offRoom(listener: (matchId: string, message: RoomMessage) => void): this {
    return this.off('room', listener);
  }
}

export const roomBus = new RoomEventBus();
