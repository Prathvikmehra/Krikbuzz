/**
 * Express routes for Web Push VAPID config, subscription management, and test alerts.
 * Rate-limits subscribe/test by IP and keeps push disabled cleanly when VAPID keys are absent.
 */
import Redis from 'ioredis';
import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth } from '../auth/middleware';
import { AppConfig } from '../config';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import { findMatchById } from '../matches/repo';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import { deletePushSubscriptionByEndpoint, upsertPushSubscription } from './repo';
import { PushService } from './service';

export interface PushRouterDeps {
  pushService?: PushService;
  pushLimiter?: SlidingWindowLimiter;
  redisClient?: Redis;
}

const endpointSchema = z
  .string()
  .trim()
  .min(1, 'endpoint is required')
  .max(500, 'endpoint must be at most 500 characters')
  .refine((val) => {
    try {
      const u = new URL(val);
      return u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'endpoint must be a valid https URL');

const base64UrlSchema = (minLen: number, maxLen: number, label: string) =>
  z
    .string()
    .trim()
    .min(minLen, `${label} is too short`)
    .max(maxLen, `${label} is too long`)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/, `${label} must be base64url encoded`);

const subscribeSchema = z.object({
  matchId: z.string().trim().min(1).max(64).default('demo'),
  subscription: z.object({
    endpoint: endpointSchema,
    keys: z.object({
      p256dh: base64UrlSchema(16, 256, 'keys.p256dh'),
      auth: base64UrlSchema(8, 128, 'keys.auth')
    })
  })
});

const endpointBodySchema = z.object({
  endpoint: endpointSchema
});

export function createPushRouter(config: AppConfig, deps: PushRouterDeps = {}): Router {
  const router = Router();
  const pushService = deps.pushService ?? new PushService(config);
  const limiter =
    deps.pushLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'push', 10, 60_000)
      : new InMemorySlidingWindowLimiter(10, 60_000));

  router.get('/config', (_req, res) => {
    res.json(pushService.getConfig());
  });

  router.post('/subscribe', optionalAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const ipKey = req.ip || 'unknown';
      const rl = await limiter.tryReserve(ipKey);
      if (!rl.ok) {
        res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many push subscription requests. Please slow down.',
            details: { retryAfterMs: rl.retryAfterMs }
          }
        });
        return;
      }

      const parsed = parseWithSchema(subscribeSchema, req.body);
      const matchId = parsed.matchId ?? 'demo';
      const match = await findMatchById(matchId);
      if (!match) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      const uaRaw = req.headers['user-agent'];
      const userAgent = typeof uaRaw === 'string' ? uaRaw.slice(0, 200) : null;

      await upsertPushSubscription({
        matchId: match.id,
        userId: req.user?.id ?? null,
        userAgent,
        subscription: parsed.subscription
      });

      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/subscribe', async (req, res, next) => {
    try {
      const parsed = parseWithSchema(endpointBodySchema, req.body);
      await deletePushSubscriptionByEndpoint(parsed.endpoint);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/test', async (req, res, next) => {
    try {
      const ipKey = req.ip || 'unknown';
      const rl = await limiter.tryReserve(ipKey);
      if (!rl.ok) {
        res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many test alert requests. Please wait.',
            details: { retryAfterMs: rl.retryAfterMs }
          }
        });
        return;
      }

      const parsed = parseWithSchema(endpointBodySchema, req.body);
      const result = await pushService.sendTestNotification(parsed.endpoint);
      if (!result.ok) {
        if (result.code === 'DISABLED') {
          throw new AppError(503, 'PUSH_DISABLED', 'Push notifications are not configured');
        }
        if (result.code === 'NOT_FOUND') {
          throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Push subscription not found');
        }
        if (result.code === 'COOLDOWN') {
          res.setHeader('Retry-After', String(result.retryAfterSec ?? 20));
          throw new AppError(
            429,
            'PUSH_COOLDOWN',
            `Please wait ${result.retryAfterSec ?? 20} s before sending another test alert.`
          );
        }
        throw new AppError(502, 'PUSH_FAILED', 'Push notification delivery failed');
      }

      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
