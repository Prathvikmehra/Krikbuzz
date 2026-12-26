/**
 * Versioned cluster pub/sub envelope and zod validator shared across nodes.
 * Drops malformed incoming envelopes safely and throttles warning logs to once per 30s.
 */
import { z } from 'zod';
import { BallDto } from '../domain/types';
import { logger } from '../logger';
import { RoomMessage } from '../rooms/roomBus';

const ballDtoSchema = z.object({
  type: z.literal('ball'),
  seq: z.number().int().nonnegative(),
  matchId: z.string().min(1),
  gameNo: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().positive(),
  delivery: z.number().int().positive(),
  legal: z.boolean(),
  batter: z.string().min(1),
  nonStriker: z.string().min(1),
  bowler: z.string().min(1),
  runsBat: z.number().int().min(0).max(7),
  extraType: z.enum(['wide', 'noball', 'bye', 'legbye']).nullable(),
  extraRuns: z.number().int().min(0),
  totalRuns: z.number().int().min(0),
  wicket: z.boolean(),
  wicketKind: z.enum(['bowled', 'caught', 'lbw', 'runout', 'stumped']).nullable(),
  playerOut: z.string().nullable(),
  commentary: z.string().nullable(),
  commentarySource: z.enum(['template', 'llm', 'bank']).nullable(),
  ts: z.string().min(1),
  score: z.object({
    runs: z.number().int().nonnegative(),
    wickets: z.number().int().nonnegative(),
    legalBalls: z.number().int().nonnegative(),
    overs: z.string(),
    runRate: z.number().nonnegative()
  })
});

const leaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string().min(1),
  name: z.string().min(1),
  points: z.number().int(),
  score: z.number().int(),
  predictions: z.number().int().nonnegative(),
  correct: z.number().int().nonnegative()
});

const roomMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('over_scored'),
    matchId: z.string().min(1),
    gameNo: z.number().int().positive(),
    innings: z.union([z.literal(1), z.literal(2)]),
    over: z.number().int().positive(),
    runs: z.number().int().nonnegative(),
    bucket: z.enum(['0-5', '6-10', '11+'])
  }),
  z.object({
    type: z.literal('leaderboard'),
    matchId: z.string().min(1),
    top: z.array(leaderboardEntrySchema),
    updatedAt: z.string().min(1)
  }),
  z.object({
    type: z.literal('chat'),
    id: z.number().int().nonnegative(),
    matchId: z.string().min(1),
    userId: z.string().min(1),
    name: z.string().min(1),
    text: z.string().min(1),
    createdAt: z.string().min(1)
  }),
  z.object({
    type: z.literal('commentary'),
    matchId: z.string().min(1),
    ballSeq: z.number().int().positive(),
    text: z.string().min(1),
    source: z.enum(['template', 'llm', 'bank'])
  }),
  z.object({
    type: z.literal('innings_summary'),
    matchId: z.string().min(1),
    gameNo: z.number().int().positive(),
    innings: z.union([z.literal(1), z.literal(2)]),
    headline: z.string().min(1),
    highlights: z.tuple([z.string(), z.string(), z.string()]),
    source: z.enum(['template', 'llm'])
  })
]);

const envelopeSchema = z.discriminatedUnion('kind', [
  z.object({
    v: z.literal(1),
    origin: z.string().min(1),
    kind: z.literal('ball'),
    matchId: z.string().min(1),
    payload: ballDtoSchema
  }),
  z.object({
    v: z.literal(1),
    origin: z.string().min(1),
    kind: z.literal('room'),
    matchId: z.string().min(1),
    payload: roomMessageSchema
  })
]);

export type ClusterEnvelope =
  | { v: 1; origin: string; kind: 'ball'; matchId: string; payload: BallDto }
  | { v: 1; origin: string; kind: 'room'; matchId: string; payload: RoomMessage };

let lastMalformedWarnMs = 0;

export function parseClusterEnvelope(raw: string): ClusterEnvelope | null {
  try {
    const parsedJson: unknown = JSON.parse(raw);
    const res = envelopeSchema.safeParse(parsedJson);
    if (res.success) {
      return res.data as ClusterEnvelope;
    }
  } catch {
    // Fall through to throttled warning.
  }

  const now = Date.now();
  if (now - lastMalformedWarnMs >= 30_000) {
    lastMalformedWarnMs = now;
    logger.warn({ excerpt: raw.slice(0, 120) }, 'Dropped malformed cluster envelope');
  }
  return null;
}
