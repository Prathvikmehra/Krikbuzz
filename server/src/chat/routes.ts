/**
 * Match chat REST routes: POST /api/matches/:id/chat and GET /api/matches/:id/chat.
 * Enforces per-user sliding-window limits, two-layer moderation, reservation release on block, and room broadcast.
 */
import Redis from 'ioredis';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware';
import { ClusterFacade, getCluster } from '../cluster/cluster';
import { AppConfig } from '../config';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import { createLlmRouterFromConfig } from '../llm/router';
import { findMatchById } from '../matches/repo';
import { stripControlAndZeroWidth } from '../moderation/normalize';
import { ModerationService } from '../moderation/service';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import {
  getChatMessagesSince,
  getLatestChatId,
  getLatestChatMessages,
  insertChatMessage
} from './repo';

export interface ChatRouterDeps {
  moderation?: ModerationService;
  attemptLimiter?: SlidingWindowLimiter;
  messageLimiter?: SlidingWindowLimiter;
  cluster?: ClusterFacade;
  redisClient?: Redis;
}

const rawChatBodySchema = z.object({
  text: z.string({ required_error: 'Message text is required' })
});

const DEFAULT_CHAT_LIMIT = 50;
const MAX_CHAT_LIMIT = 200;

export function sanitizeChatText(raw: string): string {
  return stripControlAndZeroWidth(raw.trim().normalize('NFC'));
}

export function createChatRouter(config: AppConfig, deps: ChatRouterDeps = {}): Router {
  const router = Router();
  const moderation =
    deps.moderation ?? new ModerationService(createLlmRouterFromConfig(config));
  const attemptLimiter =
    deps.attemptLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'chat_attempt', 15, 10_000)
      : new InMemorySlidingWindowLimiter(15, 10_000));
  const messageLimiter =
    deps.messageLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'chat_msg', 5, 10_000)
      : new InMemorySlidingWindowLimiter(5, 10_000));

  router.post('/:id/chat', requireAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const parsed = parseWithSchema(rawChatBodySchema, req.body);
      const cleanText = sanitizeChatText(parsed.text);
      const codePoints = [...cleanText].length;

      if (codePoints < 1 || codePoints > 280 || !/\S/.test(cleanText)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Chat message must be 1 to 280 non-whitespace characters'
        );
      }

      const matchId = String(req.params.id);
      const match = await findMatchById(matchId);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      const userId = req.user!.id;
      const attempt = await attemptLimiter.tryReserve(userId);
      if (!attempt.ok) {
        res.setHeader('Retry-After', String(Math.ceil(attempt.retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many chat attempts. Please slow down.',
            details: { retryAfterMs: attempt.retryAfterMs }
          }
        });
        return;
      }

      const msgReserve = await messageLimiter.tryReserve(userId);
      if (!msgReserve.ok) {
        res.setHeader('Retry-After', String(Math.ceil(msgReserve.retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Slow down: max 5 messages per 10 seconds.',
            details: { retryAfterMs: msgReserve.retryAfterMs }
          }
        });
        return;
      }

      let stored;
      try {
        const decision = await moderation.moderate(cleanText, { matchId, userId });
        if (!decision.allowed) {
          // Rejected or held messages must not consume the user's 5-message acceptance budget.
          await msgReserve.release();
          if (decision.layer === 'unavailable') {
            res.status(503).json({
              error: {
                code: 'MODERATION_UNAVAILABLE',
                message: 'Chat is checking messages, please try again in a moment.'
              }
            });
            return;
          }
          res.status(422).json({
            error: {
              code: 'MESSAGE_BLOCKED',
              message: 'Your message was blocked: please keep chat respectful.',
              details: { category: decision.category }
            }
          });
          return;
        }

        stored = await insertChatMessage({
          matchId,
          userId,
          userName: req.user!.name,
          text: cleanText,
          moderation: decision.mode
        });
      } catch (err) {
        await msgReserve.release();
        throw err;
      }

      (deps.cluster ?? getCluster()).publishRoom(matchId, {
        type: 'chat',
        ...stored
      });

      res.status(201).json({ message: stored });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/chat', async (req, res, next) => {
    try {
      let sinceId: number | null = null;
      if (req.query.since !== undefined) {
        const rawSince = req.query.since;
        if (typeof rawSince !== 'string' || !/^\d+$/.test(rawSince)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Query parameter "since" must be a non-negative integer'
          );
        }
        sinceId = Number(rawSince);
      }

      let limit = DEFAULT_CHAT_LIMIT;
      if (req.query.limit !== undefined) {
        const rawLimit = req.query.limit;
        if (typeof rawLimit !== 'string' || !/^[1-9]\d*$/.test(rawLimit)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Query parameter "limit" must be a positive integer'
          );
        }
        limit = Math.min(Number(rawLimit), MAX_CHAT_LIMIT);
      }

      const matchId = String(req.params.id);
      const match = await findMatchById(matchId);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      const messages =
        sinceId !== null
          ? await getChatMessagesSince(matchId, sinceId, limit)
          : await getLatestChatMessages(matchId, limit);
      const latestId = await getLatestChatId(matchId);

      res.json({ messages, latestId });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
