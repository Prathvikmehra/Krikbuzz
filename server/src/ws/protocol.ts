/**
 * WebSocket wire protocol types shared across the hub, ring buffer, and tests.
 * Only type "ball" messages carry a `seq` field so seq-scanning clients never get confused.
 */
import { BallDto } from '../domain/types';

export interface HelloMessage {
  type: 'hello';
  matchId: string;
  gameNo: number;
  latestSeq: number;
  serverTime: number;
  instanceId: string;
}

export interface LiveBallMessage extends BallDto {
  emittedAt: number;
}

export interface CaughtUpMessage {
  type: 'caught_up';
  latestSeq: number;
}

export interface ResetMessage {
  type: 'reset';
  latestSeq: number;
}

export interface GapMessage {
  type: 'gap';
  fromSeq: number;
  toSeq: number;
}

export interface HbMessage {
  type: 'hb';
  t: number;
}

export interface PongMessage {
  type: 'pong';
  t: number;
}

export type ServerWsMessage =
  | HelloMessage
  | LiveBallMessage
  | CaughtUpMessage
  | ResetMessage
  | GapMessage
  | HbMessage
  | PongMessage;

export interface ClientPingMessage {
  type: 'ping';
}
