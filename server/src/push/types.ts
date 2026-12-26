/**
 * Types, payload builder, and injectable sender contracts for Web Push wicket notifications.
 * Keeps notification payloads strictly derived from BallDto fields with no invented commentary or stats.
 */
import * as webpush from 'web-push';
import { BallDto } from '../domain/types';

export interface PushKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: PushKeys;
}

export interface StoredPushSubscription {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  matchId: string;
  userId: string | null;
  lastSentAt: Date | null;
  sentToday: number;
  sentDay: string | null;
  failures: number;
}

export interface WicketPushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface PushSendOptions {
  TTL: number;
  urgency: 'high';
  topic: string;
}

export interface PushSender {
  send(
    subscription: PushSubscriptionInput,
    payloadJson: string,
    options: PushSendOptions
  ): Promise<void>;
}

export class PushSendError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = 'PushSendError';
  }
}

export function buildWicketPayload(dto: BallDto): WicketPushPayload {
  const outName = dto.playerOut ?? dto.batter;
  const kind = dto.wicketKind ?? 'out';
  return {
    title: 'Wicket!',
    body: `${outName} out (${kind}), bowler ${dto.bowler}. ${dto.score.runs}/${dto.score.wickets} after ${dto.score.overs} overs`,
    url: `/#/match/${dto.matchId}`,
    tag: `wicket-${dto.matchId}`
  };
}

export class WebPushSender implements PushSender {
  constructor(subject: string, publicKey: string, privateKey: string) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  }

  async send(
    subscription: PushSubscriptionInput,
    payloadJson: string,
    options: PushSendOptions
  ): Promise<void> {
    try {
      await webpush.sendNotification(subscription, payloadJson, {
        TTL: options.TTL,
        urgency: options.urgency,
        topic: options.topic
      });
    } catch (err) {
      const statusCode =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : undefined;
      throw new PushSendError(
        err instanceof Error ? err.message : 'Web push send failed',
        statusCode
      );
    }
  }
}
