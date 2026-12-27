/**
 * Admin-only REST read endpoints under /api/admin/* (overview, moderation-log, users, audit).
 * Enforces requireAuth, requireRole('admin'), zod query validation, no-store headers, and 60/min limits.
 */
import Redis from 'ioredis';
import { Response, Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware';
import { ClusterFacade } from '../cluster/cluster';
import { BoostStore } from '../commentary/boostRepo';
import { AppConfig } from '../config';
import { parseWithSchema } from '../http/validate';
import { LlmRouter } from '../llm/router';
import { RedisSlidingWindowLimiter } from '../ratelimit/redisLimiter';
import { InMemorySlidingWindowLimiter, SlidingWindowLimiter } from '../ratelimit/slidingWindow';
import { WsHubStats } from '../ws/hub';
import {
  getAdminOverviewCounts,
  listAdminAuditEntries,
  listAdminOverviewMatches,
  listAdminUserSummaries,
  listModerationLogEntries
} from './repo';

export interface AdminConsoleRouterDeps {
  boostStore: BoostStore;
  llmRouter: LlmRouter;
  cluster: ClusterFacade;
  startedAt: string;
  redisClient?: Redis;
  adminConsoleLimiter?: SlidingWindowLimiter;
  isLeader?: () => boolean;
  getHubStats?: () => WsHubStats;
}

const limitQuerySchema = z.object({
  limit: z
    .string()
    .trim()
    .regex(/^[1-9]\d*$/, 'limit must be a positive integer')
    .optional()
});

function parseCappedLimit(rawQuery: unknown, defaultLimit: number, maxLimit: number): number {
  const parsed = parseWithSchema(limitQuerySchema, rawQuery);
  if (parsed.limit === undefined) return defaultLimit;
  return Math.min(Number(parsed.limit), maxLimit);
}

export function createAdminConsoleRouter(
  config: AppConfig,
  deps: AdminConsoleRouterDeps
): Router {
  const router = Router();
  const auth = requireAuth(config.JWT_SECRET);
  const adminOnly = requireRole('admin');
  const limiter =
    deps.adminConsoleLimiter ??
    (deps.redisClient
      ? new RedisSlidingWindowLimiter(deps.redisClient, 'admin_console', 60, 60_000)
      : new InMemorySlidingWindowLimiter(60, 60_000));

  const checkLimit = async (userId: string, res: Response): Promise<boolean> => {
    const rl = await limiter.tryReserve(userId);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many admin console requests. Please slow down.',
          details: { retryAfterMs: rl.retryAfterMs }
        }
      });
      return false;
    }
    return true;
  };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/overview', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkLimit(req.user!.id, res))) return;
      const [matches, counts, boost] = await Promise.all([
        listAdminOverviewMatches(config.SIM_STOP_MAX_SECONDS),
        getAdminOverviewCounts(),
        deps.boostStore.getBoostStatus('demo')
      ]);

      const transportStatus = deps.cluster.status();
      const redisState = transportStatus === 'local' ? 'disabled' : transportStatus;
      const hubStats = deps.getHubStats?.() ?? { wsConnections: 0, rooms: {} };

      res.json({
        generatedAt: new Date().toISOString(),
        matches,
        counts,
        boost,
        llm: deps.llmRouter.getPublicStatus(),
        // Describes the specific server instance that answered this HTTP request.
        instance: {
          id: deps.cluster.instanceId,
          count: config.INSTANCE_COUNT,
          leader: deps.isLeader?.() ?? false,
          redis: redisState,
          wsConnections: hubStats.wsConnections
        },
        build: {
          commit: config.RENDER_GIT_COMMIT ?? 'dev',
          startedAt: deps.startedAt
        }
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/moderation-log', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkLimit(req.user!.id, res))) return;
      const limit = parseCappedLimit(req.query, 50, 200);
      const entries = await listModerationLogEntries(limit);
      res.json({ entries });
    } catch (err) {
      next(err);
    }
  });

  router.get('/users', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkLimit(req.user!.id, res))) return;
      const limit = parseCappedLimit(req.query, 50, 200);
      const users = await listAdminUserSummaries(limit);
      res.json({ users });
    } catch (err) {
      next(err);
    }
  });

  router.get('/audit', auth, adminOnly, async (req, res, next) => {
    try {
      if (!(await checkLimit(req.user!.id, res))) return;
      const limit = parseCappedLimit(req.query, 30, 100);
      const entries = await listAdminAuditEntries(limit);
      res.json({ entries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
