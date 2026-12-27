/**
 * Admin endpoints to temporarily turn on COMMENTARY_MODE='all' for the demo match.
 * Enforces admin RBAC, 30/min per-admin rate limiting, strict 1..20 minutes, and DB sync.
 */
import Redis from 'ioredis';
import { Router } from 'express';
import { z } from 'zod';
import { recordAdminAudit } from '../admin/audit';
import { requireAuth, requireRole } from '../auth/middleware';
import { AppConfig } from '../config';
import { parseWithSchema } from '../http/validate';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import { BoostStore } from './boostRepo';

const boostBodySchema = z.object({
  minutes: z.number().int().min(1).max(20)
});

export function createAdminBoostRouter(
  config: AppConfig,
  boostStore: BoostStore,
  deps: { redisClient?: Redis; adminLimiter?: SlidingWindowLimiter } = {}
): Router {
  const router = Router();
  const auth = requireAuth(config.JWT_SECRET);
  const adminOnly = requireRole('admin');
  const adminLimiter =
    deps.adminLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'admin_boost', 30, 60_000)
      : new InMemorySlidingWindowLimiter(30, 60_000));

  const checkAdminRateLimit = async (
    userId: string,
    res: import('express').Response
  ): Promise<boolean> => {
    const rl = await adminLimiter.tryReserve(userId);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many admin boost requests. Please slow down.',
          details: { retryAfterMs: rl.retryAfterMs }
        }
      });
      return false;
    }
    return true;
  };

  router.post('/commentary-boost', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkAdminRateLimit(req.user!.id, res))) return;
      const { minutes } = parseWithSchema(boostBodySchema, req.body);
      const boost = await boostStore.setBoostMinutes('demo', minutes);
      await recordAdminAudit({
        adminId: req.user!.id,
        adminName: req.user!.name,
        action: 'commentary_boost_start',
        params: { minutes }
      });
      res.json({ boost });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/commentary-boost', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkAdminRateLimit(req.user!.id, res))) return;
      const boost = await boostStore.clearBoost('demo');
      await recordAdminAudit({
        adminId: req.user!.id,
        adminName: req.user!.name,
        action: 'commentary_boost_cancel',
        params: { minutes: 0 }
      });
      res.json({ boost });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
