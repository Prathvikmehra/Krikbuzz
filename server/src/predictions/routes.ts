/**
 * REST endpoints for match over predictions and cumulative match leaderboards.
 * Mounts under /api/matches alongside the core match routes.
 */
import { Router } from 'express';
import { z } from 'zod';
import { optionalAuth, requireAuth } from '../auth/middleware';
import { AppConfig } from '../config';
import { AppError } from '../http/errors';
import { parseWithSchema } from '../http/validate';
import {
  createPrediction,
  getMatchLeaderboard,
  getMyPredictions,
  getOpenPrediction
} from './service';

const createPredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+'])
});

function parsePositiveLimit(raw: unknown, defaultVal: number, maxVal: number): number {
  if (raw === undefined) return defaultVal;
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Query parameter "limit" must be a positive integer');
  }
  return Math.min(Number(raw), maxVal);
}

export function createPredictionRouter(config: AppConfig): Router {
  const router = Router();

  router.post('/:id/predictions', requireAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const body = parseWithSchema(createPredictionSchema, req.body);
      const prediction = await createPrediction(req.user!.id, String(req.params.id), body);
      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/predictions/open', optionalAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const data = await getOpenPrediction(String(req.params.id), req.user?.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/predictions/mine', requireAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const limit = parsePositiveLimit(req.query.limit, 20, 100);
      const predictions = await getMyPredictions(req.user!.id, String(req.params.id), limit);
      res.json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/leaderboard', optionalAuth(config.JWT_SECRET), async (req, res, next) => {
    try {
      const limit = parsePositiveLimit(req.query.limit, 20, 100);
      const board = await getMatchLeaderboard(String(req.params.id), limit, req.user?.id);
      res.json(board);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
