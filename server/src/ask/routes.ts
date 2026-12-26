/**
 * Express routes for Ask-the-match: POST /api/matches/:id/ask and GET /api/matches/:id/ask/suggestions.
 * Optional auth, per-user/per-IP sliding-window limit (10/min), warm-match tracking, and zod validation.
 */
import Redis from 'ioredis';
import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth } from '../auth/middleware';
import { WarmTracker } from '../commentary/warm';
import { AppConfig } from '../config';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import { createLlmRouterFromConfig } from '../llm/router';
import { findMatchById } from '../matches/repo';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import { AskService } from './service';

export interface AskRouterDeps {
  askService?: AskService;
  askLimiter?: SlidingWindowLimiter;
  warmTracker?: WarmTracker;
  redisClient?: Redis;
}

const askBodySchema = z.object({
  question: z
    .string({ required_error: 'Question is required' })
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(1, 'Question must be 1 to 300 characters')
        .max(300, 'Question must be 1 to 300 characters')
    )
});

export function createAskRouter(config: AppConfig, deps: AskRouterDeps = {}): Router {
  const router = Router();
  const askService = deps.askService ?? new AskService(createLlmRouterFromConfig(config));
  const askLimiter =
    deps.askLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'ask', 10, 60_000)
      : new InMemorySlidingWindowLimiter(10, 60_000));

  router.get('/:id/ask/suggestions', async (req, res, next) => {
    try {
      const match = await findMatchById(String(req.params.id));
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${req.params.id}' not found`);
      }
      res.json({ suggestions: askService.getSuggestions() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/ask', optionalAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const parsed = parseWithSchema(askBodySchema, req.body);
      const matchId = String(req.params.id);
      const match = await findMatchById(matchId);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      deps.warmTracker?.markHttpRead(matchId);

      const rateKey = req.user ? `user:${req.user.id}` : `ip:${req.ip ?? 'unknown'}`;
      const reserved = await askLimiter.tryReserve(rateKey);
      if (!reserved.ok) {
        res.setHeader('Retry-After', String(Math.ceil(reserved.retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many questions. Please wait a moment before asking again.',
            details: { retryAfterMs: reserved.retryAfterMs }
          }
        });
        return;
      }

      const result = await askService.answerQuestion(matchId, parsed.question);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
